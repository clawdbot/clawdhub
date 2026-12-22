import { createFileRoute, useNavigate, useSearch } from "@tanstack/react-router";
import { DocsLinks } from "clawhub-schema/docsLinks";
import { getPackageScopeOwnerMismatch } from "clawhub-schema/packageNames";
import { useAction, useMutation, useQuery } from "convex/react";
import { ExternalLink, Info, Lock } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import semver from "semver";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { CatalogMetadataFields } from "../../components/CatalogMetadataFields";
import { getCatalogTopicLabels, hasCatalogTopicInput } from "../../components/CatalogTopicInput";
import { EmptyState } from "../../components/EmptyState";
import { Container } from "../../components/layout/Container";
import { PackageSourceChooser } from "../../components/PackageSourceChooser";
import {
  PluginPublishSubmittedDialog,
  type SubmittedPlugin,
} from "../../components/PluginPublishSubmittedDialog";
import {
  PublisherOwnerSelect,
  type PublisherOwnerMembership,
} from "../../components/PublisherOwnerSelect";
import { PublishFormSkeleton } from "../../components/PublishFormSkeleton";
import { SignInButton } from "../../components/SignInButton";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Textarea } from "../../components/ui/textarea";
import { VersionInput } from "../../components/VersionInput";
import { captureAnalyticsOperation, emitAnalytics } from "../../lib/analyticsEvents";
import { copyText } from "../../lib/clipboard";
import {
  detectRelativeReadmeAssets,
  type RelativeReadmeAssetReport,
} from "../../lib/detectRelativeReadmeAssets";
import type { PluginFileEntry } from "../../lib/packageUpload";
import {
  preparePluginPortalSelection,
  uploadPluginArchive,
  type PluginPortalSelection,
  type PackagePickSource,
} from "../../lib/pluginPortalSelection";
import { buildPluginDetailHref, displayPluginPackageName } from "../../lib/pluginRoutes";
import { buildReadmeAssetBaseUrl } from "../../lib/readmeAssetBaseUrl";
import { formatPublishError } from "../../lib/uploadUtils";
import { useAuthStatus } from "../../lib/useAuthStatus";
import { useChangelogPreview } from "../../lib/useChangelogPreview";

export const Route = createFileRoute("/plugins/publish")({
  validateSearch: (search) => ({
    ownerHandle: typeof search.ownerHandle === "string" ? search.ownerHandle : undefined,
    name: typeof search.name === "string" ? search.name : undefined,
    displayName: typeof search.displayName === "string" ? search.displayName : undefined,
    family:
      search.family === "code-plugin" || search.family === "bundle-plugin"
        ? search.family
        : undefined,
    nextVersion: typeof search.nextVersion === "string" ? search.nextVersion : undefined,
    sourceRepo: typeof search.sourceRepo === "string" ? search.sourceRepo : undefined,
  }),
  component: PublishPluginRoute,
});

const apiRefs = api as unknown as {
  packages: {
    generateChangelogPreview: unknown;
  };
};

const PLUGIN_PUBLISHING_GUIDE_URL = "https://docs.openclaw.ai/clawhub/publishing#plugins";

function normalizePublisherHandle(handle: string) {
  return handle.trim().replace(/^@+/, "").toLowerCase();
}

function findPublisherMembership(
  publishers: PublisherOwnerMembership[] | undefined,
  handle: string,
) {
  const normalizedHandle = normalizePublisherHandle(handle);
  if (!normalizedHandle) return null;
  return (
    publishers?.find(
      (membership) => normalizePublisherHandle(membership.publisher.handle) === normalizedHandle,
    ) ?? null
  );
}

function normalizePluginPackageName(name: string) {
  const normalized = name.trim().toLowerCase();
  if (normalized === "publish") return null;
  return /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(normalized) ? normalized : null;
}

function findReadmeFile(entries: PluginFileEntry[]): File | null {
  const candidates: Array<{ file: File; depth: number }> = [];
  for (const entry of entries) {
    const lower = entry.path.toLowerCase();
    if (lower === "readme.md" || lower === "readme.mdx") {
      candidates.push({ file: entry.file, depth: 1 });
      continue;
    }
    const segments = lower.split("/").filter(Boolean);
    const last = segments[segments.length - 1];
    if (last === "readme.md" || last === "readme.mdx") {
      candidates.push({ file: entry.file, depth: segments.length });
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.depth - b.depth);
  return candidates[0]?.file ?? null;
}

const EMPTY_README_ASSET_REPORT: RelativeReadmeAssetReport = {
  samples: [],
  total: 0,
  unresolvableSamples: [],
  unresolvableTotal: 0,
};

async function scanReadmeRelativeAssets(
  files: PluginFileEntry[],
): Promise<RelativeReadmeAssetReport> {
  const readme = findReadmeFile(files);
  if (!readme) return EMPTY_README_ASSET_REPORT;
  try {
    const text = await readme.text();
    return detectRelativeReadmeAssets(text);
  } catch {
    return EMPTY_README_ASSET_REPORT;
  }
}

type PluginPublishResult = {
  isPending: boolean;
  hasPluginPage: boolean;
  packageName: string | null;
};

function parsePluginPublishResult(result: unknown): PluginPublishResult {
  if (
    !result ||
    typeof result !== "object" ||
    !("ok" in result) ||
    result.ok !== true ||
    !(
      ("releaseId" in result && typeof result.releaseId === "string") ||
      ("status" in result &&
        result.status === "pending" &&
        "attemptId" in result &&
        typeof result.attemptId === "string")
    )
  ) {
    throw new Error("ClawHub did not return a release receipt.");
  }
  return {
    isPending:
      ("status" in result && result.status === "pending") ||
      ("publicationStatus" in result && result.publicationStatus === "pending"),
    hasPluginPage: "packageId" in result && typeof result.packageId === "string",
    packageName:
      "packageName" in result && typeof result.packageName === "string" ? result.packageName : null,
  };
}

type PortalStage = "Preparation" | "Upload setup" | "Upload" | "Release";
type PortalFailure = { stage: PortalStage; message: string; reference: string };
const EMPTY_ENTRIES: PluginFileEntry[] = [];

function portalFailure(stage: PortalStage, error: unknown, reference: string): PortalFailure {
  // Correlate browser-only failures (including a dropped storage request) without logging URLs or contents.
  console.warn("plugin_portal_upload", { stage, reference, outcome: "failed" });
  return { stage, message: formatPublishError(error), reference };
}

function PluginPublishError({ error }: { error: PortalFailure }) {
  const [copyStatus, setCopyStatus] = useState("");
  return (
    <div className="plugin-publish-error-text" role="alert">
      <p>
        <strong>{error.stage} failed.</strong> {error.message}
      </p>
      <p>
        {error.stage === "Release"
          ? "Your archive is uploaded. For a temporary failure, retry the release without uploading it again."
          : error.stage !== "Preparation"
            ? "Your archive is ready. Retry the upload without selecting it again."
            : "Check the package and choose it again."}
      </p>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span>
          Support reference: <code>{error.reference}</code>
        </span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={async () => {
            const ok = await copyText(error.reference).catch(() => false);
            setCopyStatus(ok ? "Copied" : "Copy failed — select the reference above");
          }}
        >
          {copyStatus || "Copy reference"}
        </Button>
      </div>
    </div>
  );
}

export function PublishPluginRoute() {
  const search = useSearch({ from: "/plugins/publish" });
  const navigate = useNavigate();
  const { isAuthenticated, isLoading: isAuthLoading, me } = useAuthStatus();
  const publishers = useQuery(
    api.publishers.listMine,
    me ? { includePublishedItems: false } : "skip",
  ) as PublisherOwnerMembership[] | undefined;
  const existing = useQuery(
    api.packages.getManageContext,
    me && search.name ? { name: search.name } : "skip",
  );
  const beginUpload = useMutation(api.pluginPortalUploads.begin);
  const publishRelease = useAction(api.pluginPortalUploads.publish);
  const generateChangelogPreview = useAction(
    apiRefs.packages.generateChangelogPreview as never,
  ) as unknown as (args: {
    name: string;
    family: "code-plugin" | "bundle-plugin";
    version: string;
    readmeText: string;
    filePaths?: string[];
  }) => Promise<{ changelog: string }>;
  const [family, setFamily] = useState<"code-plugin" | "bundle-plugin">(
    search.family === "bundle-plugin" ? "bundle-plugin" : "code-plugin",
  );
  const [name, setName] = useState(search.name ?? "");
  const analyticsFormStarted = useRef(false);
  const [displayName, setDisplayName] = useState(search.displayName ?? "");
  const [ownerHandle, setOwnerHandle] = useState(search.ownerHandle ?? "");
  const [version, setVersion] = useState(search.nextVersion ?? "0.1.0");
  const { changelog, editChangelog, invalidateChangelog, startChangelogPreview } =
    useChangelogPreview();
  const [topics, setTopics] = useState<string[]>([]);
  const topicsTouchedRef = useRef(false);
  const [sourceRepo, setSourceRepo] = useState(search.sourceRepo ?? "");
  const [sourceCommit, setSourceCommit] = useState("");
  const [sourceRef, setSourceRef] = useState("");
  const [sourcePath, setSourcePath] = useState(".");
  const [hostTargets, setHostTargets] = useState("");
  const [selection, setSelection] = useState<
    (PluginPortalSelection & { reference: string }) | null
  >(null);
  const [staged, setStaged] = useState<{
    ticket: Id<"pluginPortalUploads">;
    storageId: Id<"_storage">;
  } | null>(null);
  const bundleFormat = selection?.prefill.bundleFormat;
  const entries = selection?.entries ?? EMPTY_ENTRIES;
  const [stage, setStage] = useState<PortalStage | null>(null);
  const busy = useRef(false);
  const received = useRef(false);
  const [readmeAssetReport, setReadmeAssetReport] =
    useState<RelativeReadmeAssetReport>(EMPTY_README_ASSET_REPORT);
  const codePluginFieldIssues = selection?.prefill.missingRequiredFields;
  const [status, setStatus] = useState<string | null>(null);
  const isSubmitting = stage !== null;
  const [error, setError] = useState<PortalFailure | null>(null);
  const [submittedPlugin, setSubmittedPlugin] = useState<SubmittedPlugin | null>(null);
  const showChangelogField = Boolean(search.name);

  const canonicalDraftName = useMemo(() => normalizePluginPackageName(name), [name]);
  const existingPluginPage = useQuery(
    api.packages.getByName,
    me && canonicalDraftName ? { name: canonicalDraftName } : "skip",
  );

  const selectedPublisher = useMemo(() => {
    return findPublisherMembership(publishers, ownerHandle)?.publisher ?? null;
  }, [ownerHandle, publishers]);

  const totalBytes = useMemo(
    () => entries.reduce((sum, { file }) => sum + file.size, 0),
    [entries],
  );
  const normalizedPaths = useMemo(() => entries.map(({ path }) => path), [entries]);
  const isMetadataLocked = entries.length === 0;
  const isNewPluginPublishEmpty = entries.length === 0 && !search.name;
  const metadataDisabled = isMetadataLocked || isSubmitting;
  const sourceFieldsRequired = family === "code-plugin";
  const ownerScopeError = useMemo(() => {
    return (
      getPackageScopeOwnerMismatch(name, selectedPublisher?.handle ?? ownerHandle)?.message ?? null
    );
  }, [name, ownerHandle, selectedPublisher]);
  const submitBlockers = useMemo(() => {
    if (isMetadataLocked) return [];
    const blockers: string[] = [];
    if (!name.trim()) blockers.push("Plugin name is required.");
    if (!version.trim()) blockers.push("Version is required.");
    if (sourceFieldsRequired) {
      if (!sourceRepo.trim()) blockers.push("GitHub repository is required.");
      if (!sourceCommit.trim()) blockers.push("Commit SHA is required.");
    }
    return blockers;
  }, [isMetadataLocked, name, sourceCommit, sourceFieldsRequired, sourceRepo, version]);
  const identityError =
    name.trim() && !canonicalDraftName
      ? "Choose a valid, non-reserved package name (for example @scope/plugin-name)."
      : family === "code-plugin" && version.trim() && !semver.valid(version.trim())
        ? "Code plugin versions must use semantic versioning (for example 1.2.3)."
        : null;
  const hasPackageBlocker = Boolean(
    identityError || ownerScopeError || codePluginFieldIssues?.length,
  );
  const hasPublished =
    status?.startsWith("Published.") || status?.startsWith("Publish received.") || false;
  const isPublisherLoading = me !== null && me !== undefined && publishers === undefined;
  const isExistingContextLoading = Boolean(me && search.name && existing === undefined);
  const isPluginPageLookupLoading = Boolean(
    me && entries.length > 0 && canonicalDraftName && existingPluginPage === undefined,
  );
  const isPublishDisabled =
    !isAuthenticated ||
    isPublisherLoading ||
    isExistingContextLoading ||
    isPluginPageLookupLoading ||
    !ownerHandle ||
    !selectedPublisher ||
    isMetadataLocked ||
    hasPackageBlocker ||
    submitBlockers.length > 0 ||
    isSubmitting ||
    hasPublished;
  const publishBlockerSummary = useMemo(() => {
    if (isSubmitting) return null;
    if (!isAuthenticated) return "Sign in to publish.";
    if (isPublisherLoading) return "Loading publishing identities…";
    if (isExistingContextLoading) return "Loading plugin details…";
    if (isPluginPageLookupLoading) return "Checking plugin page…";
    if (!ownerHandle) return "Select a publisher to publish.";
    if (!selectedPublisher) return "Select an available publisher to publish.";
    if (isMetadataLocked) return "Complete plugin files to publish.";
    if (identityError) return identityError;
    if (ownerScopeError) return `Fix: ${ownerScopeError}`;
    if (codePluginFieldIssues?.length) {
      return `Fix package metadata: ${formatInlineList(codePluginFieldIssues)}.`;
    }
    const missing = submitBlockers.flatMap(missingPluginPublishLabel);
    const uniqueMissing = [...new Set(missing)];
    if (uniqueMissing.length > 0) {
      return `Complete ${formatInlineList(uniqueMissing)} to publish.`;
    }
    return null;
  }, [
    codePluginFieldIssues,
    identityError,
    isAuthenticated,
    isExistingContextLoading,
    isMetadataLocked,
    isPluginPageLookupLoading,
    isPublisherLoading,
    isSubmitting,
    ownerHandle,
    ownerScopeError,
    selectedPublisher,
    submitBlockers,
  ]);

  const readmeAssetWarning = useMemo(() => {
    const { total, unresolvableTotal, samples, unresolvableSamples } = readmeAssetReport;
    if (total === 0) return null;
    const resolvableTotal = total - unresolvableTotal;
    // Single source of truth: only treat the source metadata as "filled" when
    // buildReadmeAssetBaseUrl — the same function the renderer uses — accepts
    // it and produces a real raw.githubusercontent.com URL. This catches the
    // silent-drop trap where the form previously accepted any non-empty Commit
    // SHA (e.g. a 7-char short SHA, a tag like `v1.0.0`, a non-GitHub URL, or
    // a `..`-laden Package path) and reassured the publisher their relative
    // images would be served, while at render time COMMIT_SHA / owner-repo /
    // path validation would silently drop the base URL and the detail page
    // would 404. By gating on resolvedBaseUrl we keep the form's promise and
    // the renderer's behavior in lock-step.
    const resolvedBaseUrl = buildReadmeAssetBaseUrl(sourceRepo, sourceCommit, sourcePath);
    const hasSource = Boolean(resolvedBaseUrl);
    const showResolvableMissingSource = resolvableTotal > 0 && !hasSource;
    const showSourcePathReminder = resolvableTotal > 0 && hasSource;
    const showUnresolvable = unresolvableTotal > 0;
    if (!showResolvableMissingSource && !showSourcePathReminder && !showUnresolvable) {
      return null;
    }
    const resolvableSamples = samples.filter((sample) => !unresolvableSamples.includes(sample));
    return {
      total,
      samples,
      resolvableTotal,
      resolvableSamples,
      unresolvableTotal,
      unresolvableSamples,
      resolvedBaseUrl,
      showResolvableMissingSource,
      showSourcePathReminder,
      showUnresolvable,
    };
  }, [readmeAssetReport, sourceRepo, sourceCommit, sourcePath]);

  const resetSelection = () => {
    setSelection(null);
    setStaged(null);
    received.current = false;
    invalidateChangelog();
    setReadmeAssetReport(EMPTY_README_ASSET_REPORT);
    setError(null);
    setStatus(null);
    setSubmittedPlugin(null);
  };

  const onPickFiles = async (
    selected: File[] | (() => Promise<File[]>),
    sourceKind: PackagePickSource,
  ) => {
    if (busy.current) return;
    busy.current = true;
    resetSelection();
    setStage("Preparation");
    const reference = crypto.randomUUID();
    try {
      const prepared = await preparePluginPortalSelection(
        typeof selected === "function" ? await selected() : selected,
        sourceKind,
      );
      const { prefill } = prepared;
      const report = await scanReadmeRelativeAssets(prepared.entries);
      setSelection({ ...prepared, reference });
      setReadmeAssetReport(report);
      setFamily(prefill.family);
      if (prefill.name) setName(prefill.name);
      if (prefill.displayName) setDisplayName(prefill.displayName);
      if (prefill.version || prefill.family === "bundle-plugin")
        setVersion(prefill.version ?? search.nextVersion ?? "");
      if (prefill.sourceRepo) setSourceRepo(prefill.sourceRepo);
      setHostTargets(prefill.hostTargets ?? "");
    } catch (cause) {
      setError(portalFailure("Preparation", cause, reference));
    } finally {
      busy.current = false;
      setStage(null);
    }
  };

  useEffect(() => {
    const matchingMembership = ownerHandle
      ? findPublisherMembership(publishers, ownerHandle)
      : (publishers?.find((entry) => entry.publisher.kind === "user") ?? publishers?.[0]);
    const canonicalHandle = matchingMembership?.publisher.handle;
    if (canonicalHandle && ownerHandle !== canonicalHandle) {
      setOwnerHandle(canonicalHandle);
    }
  }, [ownerHandle, publishers]);

  useEffect(() => {
    if (!existing?.package) return;
    if (!topicsTouchedRef.current) {
      const nextTopics = existing.package.topics ?? [];
      setTopics((current) =>
        current.length === nextTopics.length &&
        current.every((topic, index) => topic === nextTopics[index])
          ? current
          : nextTopics,
      );
    }
  }, [existing]);

  useEffect(() => {
    invalidateChangelog();
  }, [family, invalidateChangelog, name, normalizedPaths, version]);

  useEffect(() => {
    if (!showChangelogField) return;
    if (isMetadataLocked) return;
    const packageName = name.trim();
    const packageVersion = version.trim();
    if (!packageName || !semver.valid(packageVersion)) return;
    const readmeFile = findReadmeFile(entries);
    if (!readmeFile) return;

    const key = [
      packageName,
      family,
      packageVersion,
      readmeFile.name,
      readmeFile.size,
      readmeFile.lastModified,
      normalizedPaths.join("\0"),
    ].join(":");
    const preview = startChangelogPreview(
      key,
      () => readmeFile.text(),
      (text) =>
        generateChangelogPreview({
          name: packageName,
          family,
          version: packageVersion,
          readmeText: text.slice(0, 20_000),
          filePaths: normalizedPaths,
        }),
    );
    void preview?.promise.catch(() => {});
  }, [
    family,
    entries,
    generateChangelogPreview,
    isMetadataLocked,
    name,
    normalizedPaths,
    showChangelogField,
    startChangelogPreview,
    version,
  ]);

  const submit = async () => {
    if (busy.current || received.current || isPublishDisabled || !selection || !selectedPublisher)
      return;
    busy.current = true;
    let activeStage: PortalStage = staged ? "Release" : "Upload setup";
    const operation = captureAnalyticsOperation("plugin_publish");
    setError(null);
    setStage(activeStage);
    try {
      emitAnalytics("form_attempt", { form_id: "plugin_publish", ui_location: "publish" });
      let upload = staged;
      if (!upload) {
        const binding = await beginUpload({
          format: selection.format,
          size: selection.archive.size,
          sha256: selection.sha256,
          reference: selection.reference,
        });
        activeStage = "Upload";
        setStage(activeStage);
        const storageId = await uploadPluginArchive(
          binding.uploadUrl,
          binding.contentType,
          selection.archive,
        );
        upload = { ticket: binding.ticket, storageId };
        setStaged(upload);
      }
      activeStage = "Release";
      setStage(activeStage);
      const result = await publishRelease({
        ...upload,
        metadata: {
          name: name.trim(),
          displayName: displayName.trim() || undefined,
          ownerHandle: selectedPublisher.handle,
          family,
          version: version.trim(),
          changelog: changelog.trim(),
          ...(hasCatalogTopicInput(topics) || topicsTouchedRef.current
            ? { topics: getCatalogTopicLabels(topics) }
            : {}),
          ...(sourceRepo.trim() && sourceCommit.trim()
            ? {
                source: {
                  kind: "github" as const,
                  repo: sourceRepo.trim(),
                  url: sourceRepo.trim().startsWith("http")
                    ? sourceRepo.trim()
                    : `https://github.com/${sourceRepo.trim().replace(/^\/+|\/+$/g, "")}`,
                  ref: sourceRef.trim() || sourceCommit.trim(),
                  commit: sourceCommit.trim(),
                  path: sourcePath.trim() || ".",
                  importedAt: Date.now(),
                },
              }
            : {}),
          ...(family === "bundle-plugin"
            ? {
                bundle: {
                  format: bundleFormat,
                  hostTargets: hostTargets
                    .split(",")
                    .map((entry) => entry.trim())
                    .filter(Boolean),
                },
              }
            : {}),
        },
      });
      const publishResult = parsePluginPublishResult(result);
      received.current = true;
      // The server has accepted the artifact, not confirmed a public release.
      operation?.emit("resource_action", {
        action: "publish",
        content_type: "plugin",
        action_result: "accepted",
        ui_location: "publish",
      });
      const submittedPackageName = publishResult.packageName ?? canonicalDraftName;
      const existingPluginHasPage = Boolean(
        submittedPackageName &&
        (existingPluginPage?.package?.name === submittedPackageName ||
          existing?.package?.name === submittedPackageName),
      );
      const hasSubmittedPluginPage = publishResult.hasPluginPage || existingPluginHasPage;
      if (publishResult.isPending) {
        if (hasSubmittedPluginPage) {
          setStatus("Publish received. Security checks are running.");
        } else {
          setStatus("Publish received. Security checks are running.");
          void navigate({ to: "/dashboard" });
        }
      } else {
        setStatus("Published. Pending security checks and verification before public listing.");
      }
      if (hasSubmittedPluginPage) {
        setSubmittedPlugin({
          name: displayName.trim() || displayPluginPackageName(submittedPackageName ?? name.trim()),
          path: buildPluginDetailHref(submittedPackageName ?? name.trim(), {
            ownerHandle: selectedPublisher.handle,
          }),
          publisher: {
            displayName: selectedPublisher.displayName,
            handle: selectedPublisher.handle,
          },
        });
      }
    } catch (cause) {
      operation?.emit("resource_action", {
        action: "publish",
        content_type: "plugin",
        action_result: "error",
        ui_location: "publish",
      });
      const failure = portalFailure(activeStage, cause, selection.reference);
      setError(failure);
      toast.error(failure.message);
      setStatus(null);
    } finally {
      busy.current = false;
      setStage(null);
    }
  };

  if (isAuthLoading) {
    return <PublishFormSkeleton />;
  }

  if (!isAuthenticated || !me) {
    return (
      <main
        onFocusCapture={() => {
          if (!analyticsFormStarted.current) {
            analyticsFormStarted.current = true;
            emitAnalytics("form_start", { form_id: "plugin_publish", ui_location: "publish" });
          }
        }}
        className="py-10"
      >
        <Container size="narrow">
          <EmptyState
            title="Sign in to publish a plugin"
            description="You need to be signed in to publish plugins on ClawHub."
          >
            <SignInButton />
          </EmptyState>
        </Container>
      </main>
    );
  }

  return (
    <main className={isNewPluginPublishEmpty ? "publish-empty-main" : "py-10"}>
      <Container
        size="narrow"
        className={isNewPluginPublishEmpty ? "publish-empty-container" : undefined}
      >
        <header
          className={
            isNewPluginPublishEmpty
              ? "publish-empty-header"
              : "mb-7 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between"
          }
        >
          <div className={isNewPluginPublishEmpty ? "publish-empty-heading" : undefined}>
            <h1 className="mb-2 font-display text-2xl font-bold text-[color:var(--ink)]">
              {search.name ? "Publish Plugin Release" : "Publish Plugin"}
            </h1>
            <p className="text-sm text-[color:var(--ink-soft)]">
              {isNewPluginPublishEmpty
                ? "Publish your plugin to ClawHub so others can discover and install it."
                : "Review the detected plugin details before publishing."}
            </p>
            {search.name ? (
              <p className="text-sm text-[color:var(--ink-soft)]">
                Prefilled for {search.displayName ?? search.name}
                {search.nextVersion && semver.valid(search.nextVersion)
                  ? ` \u00b7 suggested ${search.nextVersion}`
                  : ""}
              </p>
            ) : null}
          </div>
          <div
            className={
              isNewPluginPublishEmpty
                ? "publish-empty-actions flex flex-wrap items-center gap-2"
                : "flex flex-wrap items-center gap-2"
            }
          >
            <Button asChild variant="outline" size="sm" className="w-fit">
              <a href={PLUGIN_PUBLISHING_GUIDE_URL} target="_blank" rel="noreferrer">
                Plugin docs
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </Button>
          </div>
        </header>

        <PackageSourceChooser
          fileCount={entries.length}
          disabled={isSubmitting}
          totalBytes={totalBytes}
          normalizedPaths={normalizedPaths}
          bundleFormat={bundleFormat}
          selectedSourceKind={selection?.sourceKind ?? null}
          repackDownload={selection?.repackDownload ?? false}
          ignoredPaths={selection?.ignoredPaths ?? []}
          family={family}
          codePluginFieldIssues={codePluginFieldIssues ?? []}
          onPickFiles={onPickFiles}
          onClearFiles={() => {
            if (!busy.current) resetSelection();
          }}
          emptyStateLayout={isNewPluginPublishEmpty}
        />

        {stage === "Preparation" ? (
          <p role="status">Checking plugin files and preparing the archive…</p>
        ) : null}
        {error?.stage === "Preparation" ? (
          <PluginPublishError key={error.reference} error={error} />
        ) : null}
        {!isNewPluginPublishEmpty ? (
          <div className="contents">
            <Card
              className={`publish-skill-metadata ${
                isMetadataLocked ? "pointer-events-none opacity-60" : ""
              }`}
              aria-disabled={isMetadataLocked}
            >
              <h2 className="font-display text-lg font-bold leading-tight text-[color:var(--ink)]">
                Details
              </h2>
              <div className="flex flex-col gap-5">
                <div className="grid gap-x-4 gap-y-4 md:grid-cols-2">
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="pluginName">
                      Plugin name
                      <RequiredIndicator />
                    </Label>
                    <Input
                      id="pluginName"
                      placeholder="Plugin name"
                      value={name}
                      disabled={metadataDisabled || Boolean(staged)}
                      onChange={(event) => setName(event.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="pluginDisplayName">Display name</Label>
                    <Input
                      id="pluginDisplayName"
                      placeholder="Display name"
                      value={displayName}
                      disabled={metadataDisabled}
                      onChange={(event) => setDisplayName(event.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="pluginVersion">
                      Version
                      <RequiredIndicator />
                    </Label>
                    <VersionInput
                      id="pluginVersion"
                      placeholder="Version"
                      value={version}
                      disabled={metadataDisabled || Boolean(staged)}
                      onValueChange={setVersion}
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="pluginFamily">Package type</Label>
                    <div
                      id="pluginFamily"
                      className="min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[rgba(29,59,78,0.22)] bg-[rgba(255,255,255,0.94)] px-3.5 py-[13px] text-sm text-[color:var(--ink)] dark:border-[rgba(255,255,255,0.12)] dark:bg-[rgba(14,28,37,0.84)]"
                    >
                      {family === "code-plugin" ? "Code plugin" : "Bundle plugin"}
                    </div>
                  </div>
                  <CatalogMetadataFields
                    kind="plugin"
                    presentation="publish"
                    showCategories={false}
                    categories={[]}
                    topics={topics}
                    disabled={metadataDisabled}
                    onTopicsChange={(nextTopics) => {
                      topicsTouchedRef.current = true;
                      setTopics(nextTopics);
                    }}
                  />
                  {family === "bundle-plugin" ? (
                    <>
                      <div className="flex flex-col gap-2">
                        <Label htmlFor="pluginBundleFormat">Bundle format</Label>
                        <Input
                          id="pluginBundleFormat"
                          placeholder="Bundle format"
                          value={bundleFormat ?? ""}
                          readOnly
                        />
                      </div>
                      <div className="flex flex-col gap-2">
                        <Label htmlFor="pluginHostTargets">Host targets</Label>
                        <Input
                          id="pluginHostTargets"
                          placeholder="Host targets (comma separated)"
                          value={hostTargets}
                          disabled={metadataDisabled}
                          onChange={(event) => setHostTargets(event.target.value)}
                        />
                      </div>
                    </>
                  ) : null}
                  {ownerScopeError ? (
                    <Badge variant="warning" className="md:col-span-2">
                      <span>{ownerScopeError}</span>
                      <a
                        href={DocsLinks.clawhub.packageScopeFaq}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline underline-offset-2"
                      >
                        Learn how publishing works
                      </a>
                    </Badge>
                  ) : null}
                  <div className="flex flex-col gap-2 md:col-span-2">
                    <Label htmlFor="pluginOwner">Publishing as</Label>
                    <PublisherOwnerSelect
                      id="pluginOwner"
                      value={ownerHandle}
                      memberships={publishers}
                      disabled={metadataDisabled || Boolean(staged)}
                      onValueChange={setOwnerHandle}
                    />
                  </div>
                </div>
              </div>
            </Card>

            <Card
              className={`mt-5 ${isMetadataLocked ? "pointer-events-none opacity-60" : ""}`}
              aria-disabled={isMetadataLocked}
            >
              <div className="flex flex-col gap-5">
                <div>
                  <h2 className="font-display text-lg font-bold leading-tight text-[color:var(--ink)]">
                    Source
                  </h2>
                </div>
                <div className="grid gap-x-4 gap-y-4 md:grid-cols-2">
                  <div className="flex flex-col gap-2">
                    <FieldLabelWithHelp
                      htmlFor="pluginSourceRepo"
                      help="Use owner/repo, for example openclaw/demo-plugin."
                      required={sourceFieldsRequired}
                    >
                      GitHub repository
                    </FieldLabelWithHelp>
                    <Input
                      id="pluginSourceRepo"
                      placeholder="owner/repo"
                      value={sourceRepo}
                      disabled={metadataDisabled}
                      required={sourceFieldsRequired}
                      onChange={(event) => setSourceRepo(event.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <FieldLabelWithHelp
                      htmlFor="pluginSourceCommit"
                      help="Use the exact Git commit SHA for this release, preferably the full hash."
                      required={sourceFieldsRequired}
                    >
                      Commit SHA
                    </FieldLabelWithHelp>
                    <Input
                      id="pluginSourceCommit"
                      placeholder="Full commit SHA"
                      value={sourceCommit}
                      disabled={metadataDisabled}
                      required={sourceFieldsRequired}
                      onChange={(event) => setSourceCommit(event.target.value)}
                    />
                    {readmeAssetWarning ? (
                      <Badge variant="accent">
                        <span>
                          {readmeAssetWarning.showResolvableMissingSource ? (
                            <>
                              Your README references{" "}
                              {readmeAssetWarning.resolvableTotal === 1
                                ? "a package-relative image path"
                                : `${readmeAssetWarning.resolvableTotal} package-relative image paths`}{" "}
                              ({readmeAssetWarning.resolvableSamples.slice(0, 3).join(", ")}
                              {readmeAssetWarning.resolvableSamples.length > 3 ? ", \u2026" : ""}).
                              Without Source repo + Commit SHA the plugin detail page can't resolve
                              them to your source host, so they will 404. Fill in GitHub repository
                              + Commit SHA (and Package path if the package isn't at the repo root)
                              to serve them from raw.githubusercontent.com, or rewrite them to
                              absolute URLs in the README.
                            </>
                          ) : null}
                          {readmeAssetWarning.showSourcePathReminder &&
                          readmeAssetWarning.resolvedBaseUrl ? (
                            <>
                              Your README references{" "}
                              {readmeAssetWarning.resolvableTotal === 1
                                ? "a package-relative image path"
                                : `${readmeAssetWarning.resolvableTotal} package-relative image paths`}{" "}
                              ({readmeAssetWarning.resolvableSamples.slice(0, 3).join(", ")}
                              {readmeAssetWarning.resolvableSamples.length > 3 ? ", \u2026" : ""}).
                              They will be served from {readmeAssetWarning.resolvedBaseUrl} — make
                              sure Package path matches where this package lives in the repo, or the
                              images will 404.
                            </>
                          ) : null}
                          {(readmeAssetWarning.showResolvableMissingSource ||
                            readmeAssetWarning.showSourcePathReminder) &&
                          readmeAssetWarning.showUnresolvable
                            ? " "
                            : null}
                          {readmeAssetWarning.showUnresolvable ? (
                            <>
                              Your README also references{" "}
                              {readmeAssetWarning.unresolvableTotal === 1
                                ? "a root-absolute image path"
                                : `${readmeAssetWarning.unresolvableTotal} root-absolute image paths`}{" "}
                              ({readmeAssetWarning.unresolvableSamples.slice(0, 3).join(", ")}
                              {readmeAssetWarning.unresolvableSamples.length > 3 ? ", \u2026" : ""}
                              ). These start with "/" and are resolved against the page origin, not
                              the package, so Source repo + Commit SHA cannot rewrite them — please
                              replace them with absolute URLs or package-relative paths in the
                              README.
                            </>
                          ) : null}
                        </span>
                      </Badge>
                    ) : null}
                  </div>
                  <div className="flex flex-col gap-2">
                    <FieldLabelWithHelp
                      htmlFor="pluginSourceRef"
                      help="Optional tag or branch that points at the release source."
                    >
                      Tag or branch
                    </FieldLabelWithHelp>
                    <Input
                      id="pluginSourceRef"
                      placeholder="v1.0.0 or main"
                      value={sourceRef}
                      disabled={metadataDisabled}
                      onChange={(event) => setSourceRef(event.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <FieldLabelWithHelp
                      htmlFor="pluginSourcePath"
                      help="Use . when the package is at the repo root; otherwise use its subfolder path."
                    >
                      Package path
                    </FieldLabelWithHelp>
                    <Input
                      id="pluginSourcePath"
                      placeholder="."
                      value={sourcePath}
                      disabled={metadataDisabled}
                      onChange={(event) => setSourcePath(event.target.value)}
                    />
                  </div>
                </div>
              </div>
            </Card>

            {showChangelogField ? (
              <Card
                className={`mt-5 ${isMetadataLocked ? "pointer-events-none opacity-60" : ""}`}
                aria-disabled={isMetadataLocked}
              >
                <div>
                  <h2 className="font-display text-lg font-bold leading-tight text-[color:var(--ink)]">
                    Changelog
                  </h2>
                  <p className="mt-1 text-sm text-[color:var(--ink-soft)]">
                    Summarize what changed in this release.
                  </p>
                </div>
                <Label htmlFor="pluginChangelog" className="sr-only">
                  Changelog
                </Label>
                <Textarea
                  id="pluginChangelog"
                  placeholder="Describe what changed in this release..."
                  rows={4}
                  value={changelog}
                  disabled={metadataDisabled}
                  onChange={(event) => {
                    editChangelog(event.target.value);
                  }}
                />
              </Card>
            ) : null}

            <div className="mt-5 flex items-center justify-between gap-4">
              <div className="flex flex-col gap-2">
                {error && error.stage !== "Preparation" ? (
                  <PluginPublishError key={error.reference} error={error} />
                ) : null}
                {status ? (
                  <div className="text-sm text-[color:var(--ink-soft)]">{status}</div>
                ) : null}
                {!status ? (
                  <div className="text-sm text-[color:var(--ink-soft)]">
                    New releases stay private until automated security checks and verification
                    finish.
                  </div>
                ) : null}
                {publishBlockerSummary ? (
                  <div className="text-sm font-medium text-status-error-fg">
                    {publishBlockerSummary}
                  </div>
                ) : null}
              </div>
              <Button
                variant="primary"
                size="lg"
                type="button"
                disabled={isPublishDisabled}
                loading={isSubmitting}
                onClick={() => void submit()}
              >
                {isPublishDisabled && !isSubmitting ? (
                  <Lock className="h-4 w-4" aria-hidden="true" />
                ) : null}
                {stage === "Release"
                  ? "Submitting release…"
                  : stage === "Upload" || stage === "Upload setup"
                    ? "Uploading archive…"
                    : error?.stage === "Release"
                      ? "Retry release"
                      : error?.stage === "Upload" || error?.stage === "Upload setup"
                        ? "Retry upload"
                        : "Publish plugin"}
              </Button>
            </div>
          </div>
        ) : null}
      </Container>
      {submittedPlugin ? (
        <PluginPublishSubmittedDialog
          isOpen
          plugin={submittedPlugin}
          onDismiss={() => setSubmittedPlugin(null)}
        />
      ) : null}
    </main>
  );
}

function RequiredIndicator() {
  return (
    <>
      <span className="text-status-error-fg" aria-hidden="true">
        *
      </span>
      <span className="sr-only"> (required)</span>
    </>
  );
}

function FieldLabelWithHelp(props: {
  htmlFor: string;
  help: string;
  children: ReactNode;
  required?: boolean;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <Label htmlFor={props.htmlFor}>
        {props.children}
        {props.required ? <RequiredIndicator /> : null}
      </Label>
      <span
        tabIndex={0}
        role="img"
        aria-label={`Help: ${props.help}`}
        title={props.help}
        className="inline-flex cursor-help text-[color:var(--ink-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent)]/35"
      >
        <Info className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    </div>
  );
}

function formatInlineList(items: string[]) {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}

function missingPluginPublishLabel(issue: string) {
  if (issue === "Plugin name is required.") return ["plugin name"];
  if (issue === "Version is required.") return ["version"];
  if (issue === "GitHub repository is required.") return ["GitHub repository"];
  if (issue === "Commit SHA is required.") return ["commit SHA"];
  return [];
}
