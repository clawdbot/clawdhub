import { CATALOG_TOPIC_LIMIT, normalizeCatalogTopics } from "./catalogMetadata.js";
import { isSafeTemplatePackagePath } from "./templatePaths.js";

// Match OpenClaw's detectBundleManifestFormat, independent of archive entry order.
export const PLUGIN_BUNDLE_MANIFESTS = [
  { path: ".codex-plugin/plugin.json", format: "codex" },
  { path: ".cursor-plugin/plugin.json", format: "cursor" },
  { path: ".claude-plugin/plugin.json", format: "claude" },
  { path: "plugin.json", format: "agent" },
] as const;

export type PluginBundleFormat = (typeof PLUGIN_BUNDLE_MANIFESTS)[number]["format"];

const AGENT_PLUGIN_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function optionalString(value: unknown) {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

export function isAgentPluginV11(value: unknown) {
  return asRecord(value)?.$schema === "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json";
}

export function isAgentPluginManifest(value: unknown) {
  const manifest = asRecord(value);
  return (
    (manifest?.$schema === AGENT_PLUGIN_SCHEMA || isAgentPluginV11(manifest)) &&
    Boolean(optionalString(manifest?.name))
  );
}

export function findPluginBundleManifest(paths: readonly string[], rootPluginJson?: unknown) {
  return PLUGIN_BUNDLE_MANIFESTS.find(
    (marker) =>
      paths.includes(marker.path) &&
      (marker.format !== "agent" ||
        (!paths.includes("openclaw.plugin.json") && isAgentPluginManifest(rootPluginJson))),
  );
}

export type BundlePresentation = {
  displayName?: string;
  shortDescription?: string;
  longDescription?: string;
  version?: string;
  recommendedPrompts?: string[];
  topics?: string[];
  iconPaths?: string[];
};

// OpenClaw accepts the prompt list as a unit, measured in Unicode code points.
export function normalizePluginRecommendedPrompts(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > 3) return undefined;
  const prompts = value.map((entry) =>
    typeof entry === "string" ? entry.replace(/\s+/gu, " ").trim() : "",
  );
  return prompts.every((prompt) => prompt && Array.from(prompt).length <= 128)
    ? prompts
    : undefined;
}

function keywordTopics(...lists: unknown[]) {
  let topics: string[] = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const keyword of list) {
      if (typeof keyword !== "string") continue;
      try {
        topics = normalizeCatalogTopics([...topics, keyword]);
      } catch {
        // A reserved or unusable keyword is not a publishing error or a trust signal.
        continue;
      }
      if (topics.length === CATALOG_TOPIC_LIMIT) return topics;
    }
  }
  return topics.length ? topics : undefined;
}

function localPngPath(value: unknown) {
  if (typeof value !== "string" || value !== value.trim()) return undefined;
  const path = value.replace(/^\.\//, "");
  return /\.png$/i.test(path) && !/[%#\p{Cf}]/u.test(path) && isSafeTemplatePackagePath(path)
    ? path
    : undefined;
}

/** Read only the selected format's published presentation fields, never identity or permissions. */
export function normalizeBundlePresentation(
  format: PluginBundleFormat,
  manifest: Record<string, unknown>,
): BundlePresentation {
  const openAI =
    format === "agent" ? asRecord(asRecord(manifest.extensions)?.["com.openai"]) : undefined;
  const ui = asRecord(
    format === "agent" ? openAI?.interface : format === "codex" ? manifest.interface : undefined,
  );
  const displayName =
    optionalString(ui?.displayName) ??
    (format === "claude" ||
    format === "cursor" ||
    (format === "agent" && isAgentPluginV11(manifest))
      ? optionalString(manifest.displayName)
      : undefined) ??
    optionalString(manifest.name);
  const shortDescription =
    optionalString(ui?.shortDescription) ?? optionalString(manifest.description);
  const longDescription = optionalString(ui?.longDescription);
  const version = optionalString(manifest.version);
  const defaultPrompt = ui?.defaultPrompt;
  const recommendedPrompts = normalizePluginRecommendedPrompts(
    typeof defaultPrompt === "string" ? [defaultPrompt] : defaultPrompt,
  );
  const topics = keywordTopics(manifest.keywords, format === "cursor" ? manifest.tags : undefined);
  const declaredIcons =
    format === "cursor"
      ? [manifest.logo]
      : format === "claude"
        ? [manifest.icon]
        : [ui?.composerIcon, ui?.logo];
  const iconPaths = [
    ...new Set(declaredIcons.map(localPngPath).filter((path) => path !== undefined)),
  ];
  return {
    ...(displayName && { displayName }),
    ...(shortDescription && { shortDescription }),
    ...(longDescription && { longDescription }),
    ...(version && { version }),
    ...(recommendedPrompts && { recommendedPrompts }),
    ...(topics && { topics }),
    ...(iconPaths.length > 0 && { iconPaths }),
  };
}

export function selectPluginManifest(input: {
  family: unknown;
  paths: readonly string[];
  rootPluginJson?: unknown;
  bundleFormat?: string;
}) {
  if (input.family === "code-plugin") {
    if (input.bundleFormat !== undefined)
      throw new Error("Bundle format requires the bundle-plugin family");
    if (!input.paths.includes("openclaw.plugin.json")) {
      throw new Error("openclaw.plugin.json is required for code-plugin packages");
    }
    return { path: "openclaw.plugin.json", format: undefined };
  }
  if (input.family !== "bundle-plugin") {
    throw new Error("Unsupported plugin input family");
  }
  const marker = findPluginBundleManifest(input.paths, input.rootPluginJson);
  if (!marker) throw new Error("bundle-plugin requires a supported bundle manifest");
  if (input.bundleFormat !== undefined && input.bundleFormat !== marker.format) {
    throw new Error("Claimed bundle format does not match the bundle manifest");
  }
  return marker;
}

export function bundlePluginRuntimeId(manifest: Record<string, unknown> | undefined) {
  const rawName = typeof manifest?.name === "string" ? manifest.name : "";
  const name = rawName.trim();
  if (!name) throw new Error("bundle manifest must declare a name");
  const hasControl = Array.from(rawName).some((character) => {
    const characterCode = character.charCodeAt(0);
    return characterCode < 0x20 || characterCode === 0x7f;
  });
  if (
    rawName.includes("/") ||
    rawName.includes("\\") ||
    hasControl ||
    name === "." ||
    name === ".."
  ) {
    throw new Error("bundle manifest has an unsafe name");
  }
  const runtimeId = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!runtimeId) throw new Error("bundle manifest name has no canonical identity");
  return runtimeId;
}
