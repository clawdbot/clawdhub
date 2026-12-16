import "clawhub-schema/arkConfig";
import { type } from "arktype";
import type { TemplateDependencyInventory, TemplateManifest } from "clawhub-schema";
import { useQuery } from "convex/react";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  FileCode,
  Plug,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { api } from "../../convex/_generated/api";
import { sha256Hex } from "../../convex/lib/hash";
import { type fetchPackageFile, fetchTemplateScript } from "../lib/packageApi";
import { parseScopedPackageName } from "../lib/pluginRoutes";
import { publicApiUrl } from "../lib/publicApiUrl";
import type { TemplateWorkspaceContents } from "../lib/templateDetail";
import type { TemplateDisplayInventory } from "../lib/templateDisplayInventory";
import { TemplateFileReader } from "../lib/templateFileReader";
import { usePluginRouteLinks } from "../lib/usePluginRouteLinks";
import { CatalogPreviewContent } from "./CatalogPreviewContent";
import { MarkdownPreview } from "./MarkdownPreview";
import { stripFrontmatter } from "./skillDetailUtils";
import { TemplateDependencyIdentity } from "./TemplateDependencyIdentity";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Skeleton } from "./ui/skeleton";

export function TemplatePersonality({ markdown }: { markdown: string }) {
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const id = useId();
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = body.current;
    if (!element || expanded) return undefined;
    // CSS clamps the rendered document before hydration; measure to show the fade and toggle.
    const measure = () => setOverflowing(element.scrollHeight > element.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, [expanded, markdown]);
  return (
    <section className="template-catalog-personality" aria-label="Personality">
      <div className="template-catalog-label">
        <h2>Personality</h2>
        <Dialog>
          <DialogTrigger asChild>
            <button type="button" className="template-catalog-file">
              SOUL.md
            </button>
          </DialogTrigger>
          <CatalogPreviewContent title="SOUL.md">
            <MarkdownPreview className="template-catalog-document">{markdown}</MarkdownPreview>
          </CatalogPreviewContent>
        </Dialog>
      </div>
      <div className="template-catalog-well">
        <div
          id={id}
          ref={body}
          className="template-catalog-well-body"
          data-expanded={expanded}
          data-overflowing={overflowing}
          onFocusCapture={() => {
            if (overflowing) setExpanded(true);
          }}
        >
          <MarkdownPreview className="template-catalog-document">{markdown}</MarkdownPreview>
        </div>
        {(expanded || overflowing) && (
          <button
            className="template-catalog-toggle"
            type="button"
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Show less" : "Show more"}
            {expanded ? <ChevronUp /> : <ChevronDown />}
          </button>
        )}
      </div>
    </section>
  );
}

type PreviewSource =
  | { package: string; path: string; version: string; script?: boolean }
  | { skill: string; version: string };
type Row = {
  key: string;
  name: string;
  description?: string;
  catalogKind?: "skill" | "plugin";
  details: ReactNode;
  preview?: PreviewSource;
};

const verifiedSource = type({
  slug: "string",
  publisherHandle: "string",
  version: "string",
  resolvedFrom: "'version'",
  artifact: { files: type({ path: "string", sha256: "string" }).array() },
});

async function readReleaseDocument(
  source: PreviewSource,
  signal: AbortSignal,
  readFile: typeof fetchPackageFile,
) {
  if ("package" in source)
    return source.script
      ? fetchTemplateScript(source.package, source.path, source.version, signal)
      : readFile(source.package, source.path, source.version);
  // Bare references lack a publisher pin. Never guess the Template's owner or use latest.
  const ref = /^@([a-z0-9][a-z0-9._-]*)\/([a-z0-9][a-z0-9._-]*)$/.exec(source.skill);
  if (!ref || !source.version.trim()) return null;
  const [, owner, slug] = ref;
  const get = async (route: "verify" | "file") => {
    const url = publicApiUrl("/api/v1/skills/" + encodeURIComponent(slug) + "/" + route);
    url.searchParams.set("ownerHandle", owner);
    url.searchParams.set("version", source.version);
    if (route === "file") {
      url.searchParams.set("path", "SKILL.md");
      url.searchParams.set("preview", "1");
    }
    const response = await fetch(url, { signal, credentials: "omit" });
    if ([403, 404, 409, 410, 413, 415, 423].includes(response.status)) return null;
    if (!response.ok) throw new Error("Skill preview unavailable");
    return response;
  };
  // Scoped registry aliases can resolve across publishers after a merge. Check the
  // canonical release and its source-file digest, not the generated card or its status.
  const metadata = await get("verify");
  if (!metadata) return null;
  const verified = verifiedSource(await metadata.json());
  if (
    verified instanceof type.errors ||
    verified.publisherHandle !== owner ||
    verified.slug !== slug ||
    verified.version !== source.version
  )
    return null;
  const { files } = verified.artifact;
  const file =
    files.find((f) => f.path === "SKILL.md") ??
    files.find((f) => f.path.toLowerCase() === "skill.md");
  if (!file || !/^[a-f0-9]{64}$/.test(file.sha256)) return null;
  const response = await get("file");
  if (!response) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  if ((await sha256Hex(bytes)) !== file.sha256) return null;
  return new TextDecoder().decode(bytes);
}

function ReleaseDocument({ source }: { source: PreviewSource }) {
  const readFile = useContext(TemplateFileReader);
  const [read, setRead] = useState<{ contents?: string | null; failed?: boolean }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void readReleaseDocument(source, controller.signal, readFile).then(
      (contents) => {
        if (!controller.signal.aborted) setRead({ contents });
      },
      () => {
        if (!controller.signal.aborted) setRead({ failed: true });
      },
    );
    return () => controller.abort();
  }, [readFile, source, attempt]);
  const script = "package" in source && source.script;
  if (read.failed)
    return (
      <p role="alert">
        {script ? "Couldn’t load this script." : "Could not load this skill."}{" "}
        <button
          type="button"
          onClick={() => {
            setRead({});
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      </p>
    );
  if (read.contents === undefined)
    return (
      <div
        role="status"
        aria-label={script ? "Loading script" : "Loading skill"}
        className="min-h-0 space-y-7 overflow-hidden"
      >
        {["w-1/3", "w-1/4", "w-2/5", "w-1/5", "w-1/2"].map((width) => (
          <div key={width} aria-hidden="true" className="space-y-3">
            <Skeleton className={`mb-5 h-4 motion-reduce:animate-none ${width}`} />
            <Skeleton className="h-3 w-full motion-reduce:animate-none" />
            <Skeleton className="h-3 w-11/12 motion-reduce:animate-none" />
            <Skeleton className="h-3 w-2/3 motion-reduce:animate-none" />
          </div>
        ))}
      </div>
    );
  if (read.contents === null)
    return (
      <p>
        {script
          ? "This script is unavailable. Close the preview and refresh the page to check again."
          : "Skill preview is unavailable for this release."}
      </p>
    );
  if (script)
    return (
      <pre dir="ltr" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        <code>{read.contents}</code>
      </pre>
    );
  return (
    <MarkdownPreview className="template-catalog-document">
      {stripFrontmatter(read.contents)}
    </MarkdownPreview>
  );
}

function UnscopedPluginDependencyLink({ name }: { name: string }) {
  // A bare dependency is an exact registry package, not an official web shortcut.
  const result = useQuery(api.packages.getByName, { name });
  const pkg = result?.package;
  const ownerHandle =
    pkg?.name === name && (pkg.family === "code-plugin" || pkg.family === "bundle-plugin")
      ? result?.owner?.handle
      : null;
  if (!ownerHandle)
    return (
      <p>{result === undefined ? "Loading plugin listing…" : "Plugin listing unavailable."}</p>
    );
  return <PluginListingLink name={name} ownerHandle={ownerHandle} />;
}

function PluginListingLink(item: { name: string; ownerHandle?: string }) {
  const getPluginHref = usePluginRouteLinks([item]);
  return (
    <p>
      <a href={getPluginHref(item)}>View plugin on ClawHub</a>
    </p>
  );
}

function CapabilitySection({
  label,
  icon: Icon,
  rows,
  dialog,
}: {
  label: string;
  icon: LucideIcon;
  rows: Row[];
  dialog?: "metadata" | "automation";
}) {
  if (!rows.length) return null;
  return (
    <section className="template-catalog-capabilities" aria-label={label}>
      <h2>{label}</h2>
      <div className="template-catalog-group">
        {rows.map((row) => {
          const rowContent = (
            <>
              {row.catalogKind ? (
                <TemplateDependencyIdentity kind={row.catalogKind} packageRef={row.name} />
              ) : (
                <>
                  <span className="template-catalog-row-icon">
                    <Icon aria-hidden="true" />
                  </span>
                  <span className="template-catalog-row-text">
                    <strong>{row.name}</strong>
                    {row.description && <span>{row.description}</span>}
                  </span>
                </>
              )}
              <ChevronRight className="template-catalog-chevron" aria-hidden="true" />
            </>
          );
          return row.preview || dialog ? (
            <Dialog key={row.key}>
              <DialogTrigger asChild>
                <button type="button" className="template-catalog-row">
                  {rowContent}
                </button>
              </DialogTrigger>
              {dialog === "automation" ? (
                <DialogContent
                  className="template-automation-dialog"
                  {...(!row.description && { "aria-describedby": undefined })}
                >
                  <header>
                    <span className="template-automation-dialog-icon">
                      <Icon aria-hidden="true" />
                    </span>
                    <div>
                      <DialogTitle>{row.name}</DialogTitle>
                      {row.description && <DialogDescription>{row.description}</DialogDescription>}
                    </div>
                  </header>
                  <div className="template-automation-dialog-body">{row.details}</div>
                </DialogContent>
              ) : (
                <CatalogPreviewContent title={row.name} fullHeight={Boolean(row.preview)}>
                  {row.preview ? (
                    <ReleaseDocument source={row.preview} />
                  ) : (
                    <div className="template-catalog-plugin-info">{row.details}</div>
                  )}
                </CatalogPreviewContent>
              )}
            </Dialog>
          ) : (
            <details key={row.key}>
              <summary className="template-catalog-row">{rowContent}</summary>
              <div className="template-catalog-row-details">{row.details}</div>
            </details>
          );
        })}
      </div>
    </section>
  );
}

function zoneLabel(timeZone: string) {
  if (timeZone === "UTC") return timeZone;
  try {
    // A recurring schedule needs a generic name, not today's daylight/standard offset.
    const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longGeneric" })
      .formatToParts(Date.UTC(2024, 0, 1))
      .find((part) => part.type === "timeZoneName")?.value;
    return name && !name.startsWith("GMT") ? name : timeZone;
  } catch {
    return timeZone;
  }
}

const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function scheduleLabel(expression: string, timeZone: string) {
  const fields = /^(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+(\*|1-5|[0-7])$/.exec(expression.trim());
  if (!fields || +fields[1] > 59 || +fields[2] > 23) return `${expression} · ${timeZone}`;
  const day = fields[3];
  const cadence = day === "*" ? "Daily" : day === "1-5" ? "Weekdays" : `Every ${days[+day % 7]}`;
  // The cron fields already express wall time in the declared zone. Do not shift them.
  const time = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(Date.UTC(2024, 0, 1, +fields[2], +fields[1]));
  return `${cadence} at ${time} ${zoneLabel(timeZone)}`;
}

/** Named release contents paint even while CLAW.md is loading. */
export function TemplateReleaseInventory({
  display,
  packageName,
  releaseVersion,
  scriptPaths,
  manifest,
  dependencies,
  workspace,
  personality,
  documentLoading,
}: {
  display?: TemplateDisplayInventory;
  packageName: string;
  releaseVersion?: string | null;
  scriptPaths?: string[];
  manifest: TemplateManifest | null;
  dependencies: TemplateDependencyInventory;
  workspace: TemplateWorkspaceContents | null;
  personality: ReactNode;
  documentLoading: boolean;
}) {
  const packages = (kind: "skill" | "plugin"): Row[] =>
    dependencies
      .filter((entry) => entry.kind === kind)
      .map((entry) => ({
        key: entry.source === "bundled" ? entry.path : entry.ref,
        name: entry.source === "bundled" ? entry.name || entry.path : entry.ref,
        catalogKind: entry.source === "clawhub" ? kind : undefined,
        preview:
          kind !== "skill"
            ? undefined
            : entry.source === "clawhub"
              ? { skill: entry.ref, version: entry.version }
              : releaseVersion
                ? { package: packageName, version: releaseVersion, path: entry.path + "/SKILL.md" }
                : undefined,
        details:
          entry.source === "bundled" ? (
            <>
              Bundled · <code>{entry.path}</code>
            </>
          ) : (
            <>
              {kind === "plugin" ? "Plugin" : "Skill"} · {entry.version}
              {kind === "plugin" &&
                (parseScopedPackageName(entry.ref) ? (
                  <PluginListingLink name={entry.ref} />
                ) : (
                  <UnscopedPluginDependencyLink name={entry.ref} />
                ))}
            </>
          ),
      }));
  const workspaceRows = (kind: "skills" | "plugins"): Row[] =>
    (workspace?.[kind] ?? []).map((entry) => {
      const path =
        display?.contents.instructions.find((file) => file.name === entry.path)?.source ??
        manifest?.workspace?.files?.find((file) => file.path === entry.path)?.source;
      return {
        preview:
          kind === "skills" && path && releaseVersion
            ? { package: packageName, path, version: releaseVersion }
            : undefined,
        key: "workspace:" + entry.path,
        name: entry.name,
        details: (
          <>
            Workspace file · <code>{entry.path}</code>
          </>
        ),
      };
    });
  const mcp = display
    ? display.contents.integrations.filter((row) => row.kind === "mcpServer").map((row) => row.name)
    : Object.keys(manifest?.mcpServers ?? {});
  const jobs = display
    ? display.contents.automations
    : (manifest?.automations ?? []).map((job) => ({
        name: job.name || job.id,
        enabled: job.enabled !== false,
        schedule: job.schedule.cron,
        timezone: job.schedule.timezone,
      }));
  const automations: Row[] = jobs.map((job, index) => ({
    key: job.name + ":" + index,
    name: job.name,
    description: [
      scheduleLabel(job.schedule, job.timezone),
      job.enabled ? "Enabled" : "Disabled",
    ].join(" · "),
    details: documentLoading ? (
      <p role="status">Loading instructions…</p>
    ) : (
      <p className="template-catalog-job-message">
        {manifest?.automations?.[index]?.message ||
          "Instructions are unavailable for this release."}
      </p>
    ),
  }));
  if (workspace?.heartbeat)
    automations.push({
      key: "workspace:heartbeat",
      name: "Heartbeat checklist",
      description: workspace.heartbeat.every ? "Every " + workspace.heartbeat.every : undefined,
      details: (
        <>
          Workspace file · <code>{workspace.heartbeat.path}</code>
        </>
      ),
    });
  const skills = [...packages("skill"), ...workspaceRows("skills")];
  const plugins = [
    ...packages("plugin"),
    ...workspaceRows("plugins"),
    ...mcp.map((name) => ({
      key: "mcp:" + name,
      name,
      description: "MCP",
      details: "This Template declares this MCP server as an integration.",
    })),
  ];
  const scripts =
    releaseVersion && scriptPaths
      ? scriptPaths.map((path) => ({
          key: path,
          name: path,
          description: "Off by default",
          preview: {
            package: packageName,
            version: releaseVersion,
            path: "template-scripts/" + path,
            script: true,
          },
          details: null,
        }))
      : [];
  if (!personality && !scripts.length && !skills.length && !plugins.length && !automations.length)
    return null;
  return (
    <section className="template-catalog-panel" aria-label="Included in this release">
      {personality}
      <CapabilitySection label="Skills" icon={Sparkles} rows={skills} />
      <CapabilitySection label="Optional scripts" icon={FileCode} rows={scripts} />
      {scripts.length > 0 && (
        <p>
          These optional scripts stay off when you add this agent. If your version of OpenClaw
          supports optional scripts, review and turn them on in Settings → Agents → Files.
        </p>
      )}
      <CapabilitySection label="Plugins" dialog="metadata" icon={Plug} rows={plugins} />
      <CapabilitySection label="Automations" dialog="automation" icon={Clock} rows={automations} />
    </section>
  );
}
