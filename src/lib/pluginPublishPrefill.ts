import type { PackageCompatibility } from "clawhub-schema";
import { parseAgentPluginManifest } from "clawhub-schema/agentPluginManifest";
import {
  normalizeOpenClawExternalPluginCompatibility,
  validateOpenClawExternalCodePluginPackageJson,
} from "clawhub-schema/openclawContract";
import { derivePluginCategoryTags } from "clawhub-schema/pluginCategories";
import {
  bundlePluginRuntimeId,
  findPluginBundleManifest,
  isAgentPluginV11,
  normalizeBundlePresentation,
  type PluginBundleFormat,
  selectPluginManifest,
} from "clawhub-schema/pluginInput";

type JsonRecord = Record<string, unknown>;

type PluginPublishPrefill = {
  family: "code-plugin" | "bundle-plugin";
  name?: string;
  displayName?: string;
  version?: string;
  sourceRepo?: string;
  bundleFormat?: PluginBundleFormat;
  hostTargets?: string;
  compatibility?: PackageCompatibility;
  suggestedCategories?: string[];
  missingRequiredFields?: string[];
};

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function getString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function getStringList(value: unknown) {
  if (Array.isArray(value)) return value.map(getString).filter(Boolean) as string[];
  if (typeof value === "string") {
    return value
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
  return [];
}

async function readJsonUploadFile(
  files: Array<{ file: File; path: string }>,
  expectedPath: string,
  optionalSidecar = false,
): Promise<JsonRecord | null> {
  const entry = files.find((file) => file.path === expectedPath);
  if (!entry) return null;
  if (entry.file.size > 256 * 1024)
    throw new Error(`${expectedPath} exceeds the 256KB manifest limit.`);
  const bytes = new Uint8Array(await entry.file.arrayBuffer());

  try {
    const json = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed: unknown = JSON.parse(json);
    if (
      isRecord(parsed) &&
      !(
        expectedPath === "plugin.json" &&
        isAgentPluginV11(parsed) &&
        !parseAgentPluginManifest(bytes)
      )
    )
      return parsed;
  } catch {
    // The selected manifest must be valid; never fall back to another host's metadata.
  }
  if (optionalSidecar) return null;
  if (expectedPath === "plugin.json")
    throw new Error("plugin.json must match a supported Agent Plugins schema");
  throw new Error(`${expectedPath} must contain a valid JSON object.`);
}

function normalizeGitHubRepo(value: string) {
  const trimmed = value
    .trim()
    .replace(/^git\+/, "")
    .replace(/\.git$/i, "")
    .replace(/^git@github\.com:/i, "https://github.com/");
  if (!trimmed) return undefined;

  const shorthand = trimmed.match(/^([a-z0-9_.-]+)\/([a-z0-9_.-]+)$/i);
  if (shorthand) return `${shorthand[1]}/${shorthand[2]}`;

  try {
    const url = new URL(trimmed);
    if (url.hostname !== "github.com" && url.hostname !== "www.github.com") return undefined;
    const [owner, repo] = url.pathname.replace(/^\/+|\/+$/g, "").split("/");
    if (!owner || !repo) return undefined;
    return `${owner}/${repo}`;
  } catch {
    return undefined;
  }
}

function extractSourceRepo(packageJson: JsonRecord | null) {
  if (!packageJson) return undefined;
  const repository = packageJson.repository;
  if (typeof repository === "string") return normalizeGitHubRepo(repository);
  if (isRecord(repository) && typeof repository.url === "string") {
    return normalizeGitHubRepo(repository.url);
  }
  if (typeof packageJson.homepage === "string") return normalizeGitHubRepo(packageJson.homepage);
  if (isRecord(packageJson.bugs) && typeof packageJson.bugs.url === "string") {
    return normalizeGitHubRepo(packageJson.bugs.url);
  }
  return undefined;
}

export async function derivePluginPrefill(
  files: Array<{ file: File; path: string }>,
): Promise<PluginPublishPrefill> {
  const packageJson = await readJsonUploadFile(files, "package.json");
  const paths = files.map(({ path }) => path);
  const openclaw = isRecord(packageJson?.openclaw) ? packageJson.openclaw : undefined;
  // A native package entrypoint must stay on the code-plugin validation path,
  // even when it ships optional host manifests alongside its OpenClaw manifest.
  const hasEntrypoints = Array.isArray(openclaw?.extensions) && openclaw.extensions.length > 0;
  const hasNativeManifest = paths.includes("openclaw.plugin.json");
  // An unrelated root JSON file need not even parse when a higher-precedence marker wins.
  const rootPluginJson =
    !hasEntrypoints && !hasNativeManifest && !findPluginBundleManifest(paths)
      ? await readJsonUploadFile(files, "plugin.json")
      : null;
  const family =
    hasEntrypoints || !findPluginBundleManifest(paths, rootPluginJson)
      ? "code-plugin"
      : "bundle-plugin";
  if (!hasNativeManifest && family === "code-plugin" && !hasEntrypoints) {
    throw new Error(
      "Choose a plugin with openclaw.plugin.json or a supported bundle manifest at its root (plugin.json requires an Agent Plugins schema).",
    );
  }
  const selected = selectPluginManifest({ family, paths, rootPluginJson });
  const manifest =
    selected.format === "agent" ? rootPluginJson : await readJsonUploadFile(files, selected.path);
  if (!manifest) throw new Error(`Missing manifest: ${selected.path}`);
  if (selected.format) {
    const presentation = normalizeBundlePresentation(selected.format, manifest);
    const nativeSidecar = hasNativeManifest
      ? await readJsonUploadFile(files, "openclaw.plugin.json", true)
      : null;
    const runtimeId = bundlePluginRuntimeId(manifest);
    const hostTargets = [...new Set(getStringList(openclaw?.hostTargets))];
    return {
      family,
      name: getString(packageJson?.name) ?? runtimeId,
      displayName:
        getString(nativeSidecar?.name) ??
        getString(packageJson?.displayName) ??
        presentation.displayName,
      version: presentation.version ?? getString(packageJson?.version),
      sourceRepo: extractSourceRepo(manifest) ?? extractSourceRepo(packageJson),
      bundleFormat: selected.format,
      hostTargets: hostTargets.length > 0 ? hostTargets.join(", ") : undefined,
    };
  }
  return {
    family,
    name: getString(packageJson?.name) ?? getString(manifest.id),
    displayName: getString(manifest.name) ?? getString(packageJson?.displayName),
    version: getString(packageJson?.version),
    sourceRepo: extractSourceRepo(packageJson),
    compatibility: normalizeOpenClawExternalPluginCompatibility(packageJson),
    suggestedCategories: derivePluginCategoryTags({ family, pluginManifest: manifest }),
    missingRequiredFields: validateOpenClawExternalCodePluginPackageJson(packageJson).issues.map(
      (issue) => issue.fieldPath,
    ),
  };
}
