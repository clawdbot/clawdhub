import { PLUGIN_BUNDLE_MANIFESTS, type PluginBundleFormat } from "clawhub-schema/pluginInput";
import { Package, Upload } from "lucide-react";
import { type DragEvent, useRef, useState } from "react";
import {
  MAX_PLUGIN_PORTAL_ARCHIVE_BYTES,
  MAX_PLUGIN_PORTAL_ENTRIES,
} from "../../convex/lib/pluginPortalArchive";
import { MAX_PUBLISH_FILE_BYTES, MAX_PUBLISH_TOTAL_BYTES } from "../../convex/lib/publishLimits";
import type { PackagePickSource } from "../lib/pluginPortalSelection";
import { expandDroppedItems } from "../lib/uploadFiles";
import { formatBytes } from "../lib/uploadUtils";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { UploadDropzoneDecor } from "./UploadDropzoneDecor";

const PACKAGE_FILE_LIST_LIMIT = 8;
function packageBundleMarkers(format?: PluginBundleFormat) {
  return PLUGIN_BUNDLE_MANIFESTS.filter(
    (marker) => marker.format !== "agent" || format === "agent",
  ).map((marker) => marker.path);
}

function sortPackagePaths(paths: string[], bundleMarkers: readonly string[]) {
  const priority = new Map(
    ["package.json", "openclaw.plugin.json", ...bundleMarkers, "readme.md", "readme.mdx"].map(
      (path, index) => [path, index],
    ),
  );
  return [...paths].sort((a, b) => {
    const aPriority = priority.get(a.toLowerCase()) ?? Number.POSITIVE_INFINITY;
    const bPriority = priority.get(b.toLowerCase()) ?? Number.POSITIVE_INFINITY;
    if (aPriority !== bPriority) return aPriority - bPriority;

    const aDepth = a.split("/").length;
    const bDepth = b.split("/").length;
    if (aDepth !== bDepth) return aDepth - bDepth;

    return a.localeCompare(b);
  });
}

function getPackagePathBadges(
  path: string,
  options: {
    hasMetadataIssues: boolean;
    bundleMarkers: readonly string[];
  },
) {
  const lowerPath = path.toLowerCase();
  const badges = [];

  if (lowerPath === "package.json") {
    badges.push(
      <Badge key="package" variant="compact" size="sm">
        Package manifest
      </Badge>,
    );
    if (options.hasMetadataIssues) {
      badges.push(
        <Badge
          key="metadata-missing"
          variant="destructive"
          size="sm"
          title="Missing OpenClaw compatibility metadata"
        >
          Missing metadata
        </Badge>,
      );
    }
    // Do not show a "Compatibility" badge for metadata presence alone.
    // This upload flow does not validate semantic version/range compatibility yet.
  }

  if (lowerPath === "openclaw.plugin.json") {
    badges.push(
      <Badge key="plugin" variant="compact" size="sm">
        Plugin manifest
      </Badge>,
    );
  }

  if (options.bundleMarkers.includes(path)) {
    badges.push(
      <Badge key="agent" variant="compact" size="sm">
        Agent metadata
      </Badge>,
    );
  }

  if (lowerPath === "readme.md" || lowerPath === "readme.mdx") {
    badges.push(
      <Badge key="readme" variant="compact" size="sm">
        README
      </Badge>,
    );
  }

  return badges;
}

export function PackageSourceChooser(props: {
  fileCount: number;
  disabled: boolean;
  totalBytes: number;
  normalizedPaths: string[];
  selectedSourceKind: PackagePickSource | null;
  repackDownload: boolean;
  ignoredPaths: string[];
  family: "code-plugin" | "bundle-plugin";
  codePluginFieldIssues: string[];
  bundleFormat?: PluginBundleFormat;
  onPickFiles: (
    selected: File[] | (() => Promise<File[]>),
    sourceKind: PackagePickSource,
  ) => Promise<void>;
  onClearFiles: () => void;
  emptyStateLayout?: boolean;
}) {
  const [isDragging, setIsDragging] = useState(false);
  const archiveInputRef = useRef<HTMLInputElement | null>(null);
  const directoryInputRef = useRef<HTMLInputElement | null>(null);
  const hasSelectedPackage = props.normalizedPaths.length > 0;
  const fileSummary = `${props.fileCount} files \u00b7 ${formatBytes(props.totalBytes)}`;
  const bundleMarkers = packageBundleMarkers(props.bundleFormat);
  const sortedPackagePaths = sortPackagePaths(props.normalizedPaths, bundleMarkers);
  const visiblePackagePaths = sortedPackagePaths.slice(0, PACKAGE_FILE_LIST_LIMIT);
  const hiddenPackagePathCount = Math.max(
    sortedPackagePaths.length - visiblePackagePaths.length,
    0,
  );
  const replaceSourceKind = props.selectedSourceKind ?? "archive";
  const replaceLabel = replaceSourceKind === "folder" ? "Replace folder" : "Replace package";
  const hasMetadataIssues =
    props.family === "code-plugin" && props.codePluginFieldIssues.length > 0;
  const selectedPackagePanelToneClass = isDragging
    ? "border-[color:var(--oc-border-accent)] bg-[color:var(--oc-surface-accent-soft)]"
    : "border-[color:var(--line)] bg-[color:var(--surface-muted)]";
  const selectedPackagePanelBgClass = isDragging
    ? "bg-[color:var(--oc-surface-accent-soft)]"
    : "bg-[color:var(--surface-muted)]";

  const setDirectoryInputRef = (node: HTMLInputElement | null) => {
    directoryInputRef.current = node;
    if (node) {
      node.setAttribute("webkitdirectory", "");
      node.setAttribute("directory", "");
    }
  };
  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (props.disabled) return;
    const items = event.dataTransfer.items;
    const files = Array.from(event.dataTransfer.files);
    // Decide from the top-level drop, not its contents: a folder can contain ZIP assets.
    const isFolder = items?.length === 1 && items[0].webkitGetAsEntry?.()?.isDirectory;
    if (items?.length === 1) {
      void props.onPickFiles(() => expandDroppedItems(items), isFolder ? "folder" : "archive");
    } else {
      // Some browsers omit directory items from .files; never silently pick the remaining archive.
      void props.onPickFiles(items?.length > 1 ? [] : files, "archive");
    }
  };

  return (
    <>
      <input
        ref={archiveInputRef}
        className="hidden"
        type="file"
        disabled={props.disabled}
        accept=".zip,.tgz,.tar.gz,application/zip,application/gzip,application/x-gzip"
        onChange={(event) => {
          const selected = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (!props.disabled && selected.length) void props.onPickFiles(selected, "archive");
        }}
      />
      <input
        ref={setDirectoryInputRef}
        disabled={props.disabled}
        className="hidden"
        type="file"
        multiple
        onChange={(event) => {
          const selected = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (!props.disabled && selected.length) void props.onPickFiles(selected, "folder");
        }}
      />
      {hasSelectedPackage ? (
        <div
          className={`mb-5 overflow-hidden rounded-[var(--radius-md)] border transition-colors ${selectedPackagePanelToneClass}`}
          onDragOver={(event) => {
            event.preventDefault();
            if (!props.disabled) setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
        >
          <div className="flex flex-col gap-4 px-4 pt-4 pb-2 md:flex-row md:items-center md:justify-between">
            <div className="flex min-w-0 items-center gap-3">
              <div
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[color:var(--line)] bg-[color:var(--surface)]"
                aria-hidden="true"
              >
                <Package size={16} className="text-[color:var(--ink-soft)]" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <strong className="text-sm text-[color:var(--ink)]">Package detected</strong>
                  <span className="text-xs text-[color:var(--ink-soft)]">{fileSummary}</span>
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-4 md:justify-end">
              <Button
                disabled={props.disabled}
                variant="outline"
                size="sm"
                type="button"
                onClick={() => {
                  if (replaceSourceKind === "folder") {
                    directoryInputRef.current?.click();
                    return;
                  }
                  archiveInputRef.current?.click();
                }}
              >
                {replaceLabel}
              </Button>
              <button
                disabled={props.disabled}
                type="button"
                className="cursor-pointer text-xs font-medium text-[color:var(--ink-soft)] transition-colors hover:text-[color:var(--ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent)]/35 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--bg)]"
                onClick={() => {
                  props.onClearFiles();
                }}
              >
                Clear package
              </button>
            </div>
          </div>
          <div className="mt-2 overflow-hidden rounded-t-[calc(var(--radius-md)+8px)] border-t border-[color:var(--line)] bg-[color:var(--surface)]">
            <div className="flex max-h-[300px] flex-col gap-1 overflow-y-auto p-3">
              {visiblePackagePaths.map((path, index) => {
                const badges = getPackagePathBadges(path, {
                  hasMetadataIssues,
                  bundleMarkers,
                });
                return (
                  <div
                    key={`${index}:${path}`}
                    className="flex items-center gap-2 rounded-[var(--radius-sm)] bg-[color:var(--surface-muted)] px-3 py-1.5 text-sm text-[color:var(--ink-soft)]"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono" title={path}>
                      {path}
                    </span>
                    {badges.length > 0 ? (
                      <div className="flex shrink-0 flex-wrap justify-end gap-1.5">{badges}</div>
                    ) : null}
                  </div>
                );
              })}
              {hiddenPackagePathCount > 0 ? (
                <div className="px-3 py-1.5 text-xs text-[color:var(--ink-soft)]">
                  +{hiddenPackagePathCount} more
                </div>
              ) : null}
            </div>
            <div
              className={`border-t border-[color:var(--line)] px-3 py-2 text-xs text-[color:var(--ink-soft)] ${selectedPackagePanelBgClass}`}
            >
              <div className="flex flex-col gap-1">
                <p>
                  {props.selectedSourceKind === "folder"
                    ? "The listed files will upload together as one ZIP."
                    : "Your entire archive will upload unchanged. Check for private or hidden files before publishing."}
                </p>
                {props.repackDownload ? (
                  <p>
                    ClawHub will rebuild the download as a ZIP so the installer uses the detected
                    plugin root. Signatures for the original archive will not apply to that
                    download.
                  </p>
                ) : null}
                {props.ignoredPaths.length > 0 ? (
                  <p>
                    Ignored: {props.ignoredPaths.slice(0, 4).join(", ")}
                    {props.ignoredPaths.length > 4 ? ", ..." : ""}
                  </p>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <Card className={props.emptyStateLayout ? "publish-empty-upload-card" : "mb-5"}>
          <div
            data-dragging={isDragging ? "true" : undefined}
            className={`${
              props.emptyStateLayout ? "publish-empty-dropzone" : "p-8"
            } relative flex flex-col items-center gap-4 overflow-hidden rounded-[var(--oc-radius-inset)] border-2 border-dashed text-center transition-colors ${
              isDragging
                ? "border-[color:var(--oc-border-accent)] bg-[color:var(--oc-surface-accent-soft)]"
                : "border-[color:var(--line)] bg-[color:var(--surface-muted)]"
            }`}
            onDragOver={(event) => {
              event.preventDefault();
              if (!props.disabled) setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
          >
            <UploadDropzoneDecor active={isDragging} kind="plugin" />
            <div className="relative z-[1] flex w-full flex-col items-center gap-3">
              <div className="flex items-center gap-3">
                <Upload className="h-4 w-4 text-[color:var(--ink-soft)]" aria-hidden="true" />
                <strong className="text-[color:var(--ink)]">Upload plugin first</strong>
              </div>
              <span className="max-w-[520px] text-sm text-[color:var(--ink-soft)]">
                Drop one plugin folder or a .zip, .tgz, or .tar.gz archive here.
              </span>
              <span className="text-xs text-[color:var(--ink-soft)]">
                Up to {MAX_PUBLISH_FILE_BYTES / 2 ** 20} MiB per file,{" "}
                {MAX_PUBLISH_TOTAL_BYTES / 2 ** 20} MiB unpacked, and{" "}
                {MAX_PLUGIN_PORTAL_ARCHIVE_BYTES / 2 ** 20} MiB per archive. Maximum{" "}
                {MAX_PLUGIN_PORTAL_ENTRIES.toLocaleString("en-US")} entries, including directories.
              </span>
              <div className="flex gap-3 pt-2">
                <Button
                  disabled={props.disabled}
                  variant="outline"
                  size="sm"
                  onClick={() => archiveInputRef.current?.click()}
                >
                  Choose file
                </Button>
                <Button
                  disabled={props.disabled}
                  variant="ghost"
                  size="sm"
                  onClick={() => directoryInputRef.current?.click()}
                >
                  Choose folder
                </Button>
              </div>
            </div>
          </div>
        </Card>
      )}
    </>
  );
}
