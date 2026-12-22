import type {
  BundlePublishMetadata,
  PackageCompatibility,
  PackageVerificationSummary,
  PublishSource as SourceInfo,
} from "clawhub-schema";
import { assertManagedMcpUrl } from "clawhub-schema/managedMcpUrls";
import {
  listMissingOpenClawExternalCodePluginFieldPaths,
  normalizeOpenClawExternalPluginCompatibility,
} from "clawhub-schema/openclawContract";
import {
  bundlePluginRuntimeId,
  normalizeBundlePresentation,
  normalizePluginRecommendedPrompts,
  type BundlePresentation,
  type PluginBundleFormat,
} from "clawhub-schema/pluginInput";
import { isSafeTemplatePackagePath } from "clawhub-schema/templatePaths";
import { ConvexError } from "convex/values";
import semver from "semver";
import { tryNormalizePackageName } from "./packageReadName";
import { extractThemePreviews } from "./pluginThemes";
import {
  formatReservedUnscopedPackageNameMessage,
  isReservedUnscopedPackageName,
} from "./publicRouteReservations";
import { getFrontmatterValue } from "./skills/frontmatterValue";
import { parseFrontmatter, sanitizePath } from "./skills/skillMarkdown";

export { PLUGIN_BUNDLE_MANIFESTS as REAL_BUNDLE_MANIFESTS } from "clawhub-schema/pluginInput";

type PublishFile = {
  path: string;
  size: number;
  storageId: string;
  sha256: string;
  contentType?: string;
};

type JsonRecord = Record<string, unknown>;

type PluginManifestSummaryFile = {
  path: string;
  size: number;
  sha256: string;
  text?: string;
};

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeStringList(input: unknown): string[] {
  if (Array.isArray(input)) {
    return input.map((value) => String(value).trim()).filter(Boolean);
  }
  if (typeof input === "string") {
    return input
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
  }
  return [];
}

function normalizeNamedList(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((value) =>
      typeof value === "string"
        ? value.trim()
        : isRecord(value)
          ? optionalString(value.name)
          : undefined,
    )
    .filter(Boolean) as string[];
}

function uniq(items: Array<string | undefined | null>) {
  return [...new Set(items.map((item) => item?.trim()).filter(Boolean) as string[])];
}

function optionalString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function pathDerivedName(path: string) {
  const segment = path.split("/").filter(Boolean).at(-1) ?? path;
  return segment.trim() || path;
}

function normalizeSkillRootPath(value: unknown) {
  const raw =
    typeof value === "string"
      ? value
      : isRecord(value)
        ? (optionalString(value.path) ??
          optionalString(value.root) ??
          optionalString(value.rootPath))
        : undefined;
  if (!raw) return null;
  const normalized = sanitizePath(raw)
    ?.replace(/^(?:\.\/)+/, "")
    .replace(/\/+$/, "");
  return normalized === "" ? "." : (normalized ?? null);
}

function normalizeSkillRootPaths(input: unknown) {
  const values = Array.isArray(input) ? input : input ? [input] : [];
  return uniq(values.map(normalizeSkillRootPath));
}

function findSkillMarkdownFile(files: PluginManifestSummaryFile[], rootPath: string) {
  const expected = rootPath === "." ? "SKILL.md" : `${rootPath}/SKILL.md`;
  const expectedLower = expected.toLowerCase();
  return (
    files.find((file) => file.path.replace(/^(?:\.\/)+/, "") === expected) ??
    files.find((file) => file.path.replace(/^(?:\.\/)+/, "").toLowerCase() === expectedLower) ??
    null
  );
}

function skillRootPathFromMarkdownFile(filePath: string) {
  return (
    filePath
      .replace(/^(?:\.\/)+/, "")
      .split("/")
      .slice(0, -1)
      .join("/") || "."
  );
}

function findSkillMarkdownFiles(files: PluginManifestSummaryFile[], rootPath: string) {
  const exact = findSkillMarkdownFile(files, rootPath);
  if (exact) return [{ rootPath, file: exact }];

  const directoryPrefix = rootPath === "." ? "" : `${rootPath.toLowerCase()}/`;
  const seen = new Set<string>();
  return files
    .filter((file) => {
      const lowerPath = file.path.replace(/^(?:\.\/)+/, "").toLowerCase();
      return lowerPath.startsWith(directoryPrefix) && lowerPath.endsWith("/skill.md");
    })
    .map((file) => ({
      rootPath: skillRootPathFromMarkdownFile(file.path),
      file,
    }))
    .filter((entry) => {
      const key = entry.file.path.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function extractCompatibilityFromManifest(
  manifest: JsonRecord,
  fallback?: PackageCompatibility,
): PackageCompatibility | undefined {
  const normalized = normalizeOpenClawExternalPluginCompatibility({ openclaw: manifest.openclaw });
  const compatibility = {
    pluginApiRange: normalized?.pluginApiRange ?? fallback?.pluginApiRange,
    builtWithOpenClawVersion:
      normalized?.builtWithOpenClawVersion ?? fallback?.builtWithOpenClawVersion,
    pluginSdkVersion: normalized?.pluginSdkVersion ?? fallback?.pluginSdkVersion,
    minGatewayVersion: normalized?.minGatewayVersion ?? fallback?.minGatewayVersion,
  };
  const entries = Object.entries(compatibility).filter(
    (entry): entry is [keyof PackageCompatibility, string] =>
      typeof entry[1] === "string" && entry[1].trim().length > 0,
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function extractManifestIdentity(manifest: JsonRecord) {
  const identity = {
    name: optionalString(manifest.name),
    description: optionalString(manifest.description),
    version: optionalString(manifest.version),
    family: optionalString(manifest.family),
  };
  const entries = Object.entries(identity).filter(
    (entry): entry is [keyof typeof identity, string] => Boolean(entry[1]),
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function isSensitiveConfigProperty(name: string, property: JsonRecord) {
  if (property.sensitive === true || property.secret === true || property["x-sensitive"] === true) {
    return true;
  }
  if (isRecord(property.uiHints) && property.uiHints.sensitive === true) {
    return true;
  }
  const loweredName = name.toLowerCase();
  if (/(secret|token|api[_-]?key|password|credential)/.test(loweredName)) return true;
  const format = optionalString(property.format)?.toLowerCase();
  return format === "password" || format === "secret";
}

const CONFIG_SCHEMA_META_KEYS = new Set([
  "$schema",
  "$defs",
  "additionalProperties",
  "definitions",
  "description",
  "dependentSchemas",
  "patternProperties",
  "properties",
  "required",
  "title",
  "type",
  "uiHints",
]);

function isLikelyDirectConfigFieldProperty(value: JsonRecord) {
  return (
    optionalString(value.type) !== undefined ||
    optionalString(value.description) !== undefined ||
    optionalString(value.format) !== undefined ||
    value.required === true ||
    value.required === false ||
    value.sensitive === true ||
    value.secret === true ||
    value["x-sensitive"] === true ||
    isRecord(value.uiHints)
  );
}

function extractConfigFields(manifest: JsonRecord) {
  const openclaw = isRecord(manifest.openclaw) ? manifest.openclaw : undefined;
  const schema = isRecord(manifest.configSchema)
    ? manifest.configSchema
    : isRecord(openclaw?.configSchema)
      ? openclaw.configSchema
      : undefined;
  if (!schema) return [];
  const required = new Set(normalizeStringList(schema.required));
  const shouldReadDirectMap =
    !isRecord(schema.properties) &&
    optionalString(schema.type) === undefined &&
    optionalString(schema["$schema"]) === undefined;
  const properties = isRecord(schema.properties)
    ? schema.properties
    : shouldReadDirectMap
      ? Object.fromEntries(
          Object.entries(schema).filter(
            ([name, value]) =>
              !CONFIG_SCHEMA_META_KEYS.has(name) &&
              isRecord(value) &&
              isLikelyDirectConfigFieldProperty(value),
          ),
        )
      : {};
  return Object.entries(properties)
    .filter((entry): entry is [string, JsonRecord] => isRecord(entry[1]))
    .map(([name, property]) => ({
      name,
      ...(optionalString(property.description)
        ? { description: optionalString(property.description) }
        : {}),
      required: required.has(name) || property.required === true,
      sensitive: isSensitiveConfigProperty(name, property),
    }));
}

function extractMcpServerNames(manifest: JsonRecord) {
  const raw = manifest.mcpServers ?? manifest.mcp;
  if (Array.isArray(raw)) return uniq(normalizeNamedList(raw));
  if (isRecord(raw))
    return Object.keys(raw)
      .map((name) => name.trim())
      .filter(Boolean)
      .sort();
  return [];
}

function extractMcpServerSummaries(manifest: JsonRecord) {
  const raw = manifest.mcpServers ?? manifest.mcp;
  return extractMcpServerNames(manifest).map((name) => {
    const config = isRecord(raw) && isRecord(raw[name]) ? raw[name] : undefined;
    if (!config || (typeof config.url !== "string" && typeof config.command !== "string"))
      return { name };
    const transport =
      typeof config.command === "string"
        ? ("stdio" as const)
        : config.transport === "sse" || config.type === "sse"
          ? ("sse" as const)
          : config.transport === "streamable-http" ||
              config.type === "http" ||
              config.type === "streamable-http"
            ? ("streamable-http" as const)
            : undefined;
    let url: string | undefined;
    let endpointRedacted: boolean | undefined;
    if (typeof config.url === "string") {
      try {
        assertManagedMcpUrl(config.url);
        url = config.url;
      } catch {
        endpointRedacted = true;
      }
    }
    const auth =
      config.auth === "oauth" || isRecord(config.oauth)
        ? ("oauth" as const)
        : isRecord(config.headers) && Object.keys(config.headers).length
          ? ("api-key" as const)
          : ("none" as const);
    const rawScope = isRecord(config.oauth)
      ? (config.oauth.scope ?? config.oauth.scopes)
      : undefined;
    const scope =
      auth === "oauth" && typeof rawScope === "string" ? rawScope.slice(0, 1000) : undefined;
    return {
      name,
      ...(url ? { url } : {}),
      ...(transport ? { transport } : {}),
      auth,
      ...(scope ? { scope } : {}),
      ...(endpointRedacted ? { endpointRedacted } : {}),
      ...(typeof config.description === "string"
        ? { setup: config.description.slice(0, 2000) }
        : {}),
    };
  });
}

function parseSkillMarkdownMetadata(text: string | undefined) {
  if (!text) return {};
  const frontmatter = parseFrontmatter(text);
  return {
    name: optionalString(getFrontmatterValue(frontmatter, "name")),
    description: optionalString(getFrontmatterValue(frontmatter, "description")),
  };
}

function declaredCapabilityNames(value: unknown): string[] {
  return Array.isArray(value)
    ? uniq(value.filter((entry): entry is string => typeof entry === "string")).sort()
    : [];
}

export const MAX_BUNDLE_MCP_INVENTORY_BYTES = 64 * 1024;

// Follow at most one bounded local file, never a URL, environment expansion or command.
export function bundleMcpInventoryPath(format: PluginBundleFormat | undefined, manifest: unknown) {
  if (!format || !isRecord(manifest)) return undefined;
  if (format === "agent") return "mcp.json";
  const reference = manifest.mcpServers;
  const path = typeof reference === "string" ? reference.replace(/^\.\//, "") : ".mcp.json";
  return path.length <= 512 && path.endsWith(".json") && isSafeTemplatePackagePath(path)
    ? path
    : undefined;
}

function referencedMcpServerNames(
  format: PluginBundleFormat,
  manifest: unknown,
  files: PluginManifestSummaryFile[],
) {
  const path = bundleMcpInventoryPath(format, manifest);
  const file = files.find((entry) => entry.path === path);
  if (!file?.text || file.size > MAX_BUNDLE_MCP_INVENTORY_BYTES) return [];
  let config: unknown;
  try {
    config = JSON.parse(file.text);
  } catch {
    return [];
  }
  if (!isRecord(config)) return [];
  if (
    format === "agent" &&
    (config.$schema !== "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json" ||
      Object.keys(config).some((key) => key !== "$schema" && key !== "mcpServers"))
  )
    return [];
  const servers = config.mcpServers ?? (format !== "agent" ? config.servers : undefined);
  if (!isRecord(servers)) return [];
  // Referenced configs may contain credentials in arbitrary fields. Project only server names.
  return Object.entries(servers)
    .filter(
      ([name, server]) =>
        /^[\w.-]{1,128}$/.test(name) && isRecord(server) && server.disabled !== true,
    )
    .map(([name]) => ({ name }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 128);
}

export function resolveBundleReleasePresentation(
  format: PluginBundleFormat | undefined,
  manifest: JsonRecord | undefined,
  nativeManifest?: JsonRecord,
  publisherTitle?: string,
) {
  if (!format || !manifest) return undefined;
  const presentation = normalizeBundlePresentation(format, manifest);
  const displayName = optionalString(publisherTitle) ?? optionalString(nativeManifest?.name);
  const shortDescription = optionalString(nativeManifest?.description);
  return {
    ...presentation,
    ...(displayName ? { displayName } : {}),
    ...(shortDescription ? { shortDescription } : {}),
  };
}

export function derivePluginManifestSummary(params: {
  pluginManifest: JsonRecord;
  skillManifest?: JsonRecord;
  bundleFormat?: PluginBundleFormat;
  bundlePresentation?: BundlePresentation;
  files: PluginManifestSummaryFile[];
  compatibility?: PackageCompatibility;
  categories?: readonly string[];
}) {
  const compatibility = extractCompatibilityFromManifest(
    params.pluginManifest,
    params.compatibility,
  );
  const manifestIdentity = extractManifestIdentity(params.pluginManifest);
  const contracts = Object.fromEntries(
    Object.entries(isRecord(params.pluginManifest.contracts) ? params.pluginManifest.contracts : {})
      // Convex record keys cannot be reserved, empty, non-ASCII, or longer than 1024 characters.
      .filter(([key]) => /^(?![$_])[ -~]{1,1024}$/.test(key))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => [key, declaredCapabilityNames(value)] as const)
      .filter(([, names]) => names.length > 0),
  );
  const skillManifest = params.skillManifest ?? params.pluginManifest;
  const bundle =
    params.bundlePresentation ??
    resolveBundleReleasePresentation(params.bundleFormat, skillManifest);
  const recommendedPrompts =
    normalizePluginRecommendedPrompts(params.pluginManifest.recommendedPrompts) ??
    bundle?.recommendedPrompts;
  const presentation = {
    ...(bundle?.displayName ? { displayName: bundle.displayName } : {}),
    ...(bundle?.shortDescription ? { shortDescription: bundle.shortDescription } : {}),
    ...(bundle?.longDescription ? { longDescription: bundle.longDescription } : {}),
  };
  const themes = extractThemePreviews(params.pluginManifest, params.files);
  const providers = declaredCapabilityNames(params.pluginManifest.providers);
  const channels = declaredCapabilityNames(params.pluginManifest.channels);
  const declaredRoots = uniq([
    ...normalizeSkillRootPaths(skillManifest.skills),
    ...normalizeSkillRootPaths(skillManifest.bundledSkills),
  ]);
  // Agent has only its conventional directory. Codex declarations replace that default;
  // Claude and Cursor add declared directories to it. Native plugins remain declaration-only.
  const skillRoots =
    params.bundleFormat === "agent"
      ? ["skills"]
      : params.bundleFormat && (params.bundleFormat !== "codex" || !declaredRoots.length)
        ? uniq(["skills", ...declaredRoots])
        : declaredRoots;
  const bundledSkills = skillRoots
    .flatMap((rootPath) => findSkillMarkdownFiles(params.files, rootPath))
    .map(({ rootPath, file }) => {
      const metadata = parseSkillMarkdownMetadata(file.text);
      return {
        name: metadata.name ?? pathDerivedName(rootPath),
        ...(metadata.description ? { description: metadata.description } : {}),
        rootPath,
        // Preserve the signed inventory path for exact file reads.
        skillMdPath: file.path,
        sha256: file.sha256,
        size: file.size,
      };
    })
    .filter((entry, index, entries) => {
      const firstIndex = entries.findIndex(
        (candidate) => candidate.skillMdPath.toLowerCase() === entry.skillMdPath.toLowerCase(),
      );
      return firstIndex === index;
    });

  const mcpServers =
    params.bundleFormat === "agent" ? [] : extractMcpServerSummaries(params.pluginManifest);
  if (params.bundleFormat) {
    const inlineNames = new Set(mcpServers.map(({ name }) => name));
    mcpServers.push(
      ...referencedMcpServerNames(params.bundleFormat, skillManifest, params.files).filter(
        ({ name }) => !inlineNames.has(name),
      ),
    );
  }
  return {
    schemaVersion: 1 as const,
    ...(Object.keys(presentation).length ? { presentation } : {}),
    ...(params.categories ? { categories: [...params.categories] } : {}),
    ...(compatibility ? { compatibility } : {}),
    ...(manifestIdentity ? { manifestIdentity } : {}),
    ...(recommendedPrompts ? { recommendedPrompts } : {}),
    ...(themes ? { themes } : {}),
    ...(Object.keys(contracts).length ? { contracts } : {}),
    ...(providers.length ? { providers } : {}),
    ...(channels.length ? { channels } : {}),
    configFields: extractConfigFields(params.pluginManifest),
    mcpServers,
    bundledSkills,
  };
}

export function normalizePackageName(name: string) {
  const trimmed = name.trim();
  if (!trimmed) throw new ConvexError("Package name required");
  const normalized = tryNormalizePackageName(trimmed);
  if (!normalized) {
    throw new ConvexError(
      "Package name must be lowercase and npm-safe (example: @scope/name or plugin-name)",
    );
  }
  if (!normalized.startsWith("@") && isReservedUnscopedPackageName(normalized)) {
    throw new ConvexError(formatReservedUnscopedPackageNameMessage(normalized));
  }
  return normalized;
}

export function normalizePublishFiles(files: PublishFile[]) {
  const normalized = files.map((file) => ({
    ...file,
    path: sanitizePath(file.path),
  }));
  if (normalized.some((file) => !file.path)) throw new ConvexError("Invalid file paths");
  return normalized.map((file) => ({ ...file, path: file.path as string }));
}

export function assertPackageVersion(
  family: "code-plugin" | "bundle-plugin" | "skill" | "template" | "claw",
  version: string,
) {
  const trimmed = version.trim();
  if (!trimmed) throw new ConvexError("Version required");
  if (
    (family === "code-plugin" || family === "template" || family === "claw") &&
    !semver.valid(trimmed)
  ) {
    throw new ConvexError(
      family === "template" || family === "claw"
        ? "Template versions must be valid semver"
        : "Code plugin versions must be valid semver",
    );
  }
  return trimmed;
}

function parseJsonFile(text: string, label: string): JsonRecord {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!isRecord(parsed)) throw new Error();
    return parsed;
  } catch {
    throw new ConvexError(`Invalid ${label}`);
  }
}

function deriveSummary(params: {
  packageName: string;
  packageJson?: JsonRecord;
  bundleManifest?: JsonRecord;
  readmeText?: string | null;
}) {
  const directDescription =
    typeof params.packageJson?.description === "string"
      ? params.packageJson.description.trim()
      : "";
  if (directDescription) return directDescription;
  // A bundle plugin often ships without package.json; its manifest carries the description.
  const bundleDescription = optionalString(params.bundleManifest?.description);
  if (bundleDescription) return bundleDescription;
  const readme = params.readmeText?.trim() ?? "";
  if (!readme) return params.packageName;

  const frontmatter = parseFrontmatter(readme);
  const fmDescription = getFrontmatterValue(frontmatter, "description");
  if (fmDescription?.trim()) return fmDescription.trim();

  const lines = readme
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*/, "").trim())
    .filter(Boolean);
  const candidate = lines.find((line) => line.length > 12 && !line.startsWith("---"));
  return candidate ?? params.packageName;
}

function buildVerification(source: SourceInfo | undefined): PackageVerificationSummary {
  if (!source) {
    return {
      tier: "structural",
      scope: "artifact-only",
      summary: "Validated package structure and extracted metadata.",
      scanStatus: "not-run",
    };
  }
  // `source.path` is the package directory inside the source repo (e.g.
  // "examples/openclaw-plugin"). When the package lives at the repo root the
  // CLI sends "." (or empty), and there's nothing useful to serialize. Only
  // promote real subpaths into `verification.sourcePath` so consumers can
  // build a `raw.githubusercontent.com/<repo>/<sha>/<path>/` base URL for
  // resolving relative README asset references.
  const rawPath = typeof source.path === "string" ? source.path.trim() : "";
  const sourcePath =
    rawPath && rawPath !== "." ? rawPath.replace(/^\/+/, "").replace(/\/+$/, "") : undefined;
  return {
    tier: "source-linked",
    scope: "artifact-only",
    summary: "Validated package structure and linked the release to source metadata.",
    sourceRepo: source.repo || source.url,
    sourceCommit: source.commit,
    sourceTag: source.ref,
    sourcePath: sourcePath || undefined,
    hasProvenance: false,
    scanStatus: "not-run",
  };
}

function extractCompatibility(
  packageJson: JsonRecord | undefined,
): PackageCompatibility | undefined {
  return normalizeOpenClawExternalPluginCompatibility(packageJson);
}

function isValidNativePluginId(id: string) {
  if (
    id.includes("\\") ||
    Array.from(id).some((character) => {
      const characterCode = character.charCodeAt(0);
      return characterCode < 0x20 || characterCode === 0x7f;
    })
  ) {
    return false;
  }
  const segments = id.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return false;
  if (segments.length === 1) return !id.startsWith("@");
  return segments.length === 2 && segments[0].startsWith("@") && segments[0].length > 1;
}

export function extractCodePluginArtifacts(params: {
  packageName: string;
  packageJson: JsonRecord;
  pluginManifest: JsonRecord;
  source?: SourceInfo;
}) {
  if (!params.source?.repo?.trim() || !params.source?.commit?.trim()) {
    throw new ConvexError("Code plugins must include source repo and commit metadata");
  }

  const openclaw = isRecord(params.packageJson.openclaw) ? params.packageJson.openclaw : undefined;
  const extensions = normalizeStringList(openclaw?.extensions);
  if (extensions.length === 0) {
    throw new ConvexError("package.json must declare openclaw.extensions");
  }

  const runtimeId =
    typeof params.pluginManifest.id === "string" ? params.pluginManifest.id.trim() : "";
  if (!runtimeId) throw new ConvexError("openclaw.plugin.json must declare an id");
  if (!isValidNativePluginId(runtimeId)) {
    throw new ConvexError("openclaw.plugin.json has an invalid native plugin id");
  }

  const compatibility = extractCompatibility(params.packageJson);
  const missingOpenClawFields = listMissingOpenClawExternalCodePluginFieldPaths(params.packageJson);
  if (missingOpenClawFields.length > 0) {
    throw new ConvexError(`package.json ${missingOpenClawFields[0]} is required`);
  }

  const hasConfigSchema =
    typeof params.pluginManifest.configSchema === "string" ||
    isRecord(params.pluginManifest.configSchema) ||
    isRecord(openclaw?.configSchema);
  if (!hasConfigSchema) {
    throw new ConvexError("Code plugins must declare a config schema");
  }

  return {
    runtimeId,
    compatibility,
    verification: buildVerification(params.source),
  };
}

export function extractBundlePluginArtifacts(params: {
  packageName: string;
  packageJson?: JsonRecord;
  pluginManifest?: JsonRecord;
  bundleManifest?: JsonRecord;
  bundleMetadata?: BundlePublishMetadata;
  source?: SourceInfo;
}) {
  let runtimeId: string;
  try {
    runtimeId = bundlePluginRuntimeId(params.bundleManifest);
  } catch (error) {
    throw new ConvexError(error instanceof Error ? error.message : "Invalid bundle identity");
  }
  if (params.bundleMetadata?.id !== undefined && params.bundleMetadata.id !== runtimeId) {
    throw new ConvexError("Claimed bundle id does not match the bundle manifest name");
  }
  const openclaw = params.packageJson?.openclaw;
  if (isRecord(openclaw) && Array.isArray(openclaw.extensions) && openclaw.extensions.length > 0) {
    throw new ConvexError("Native package entrypoints require the code-plugin family");
  }

  return {
    runtimeId,
    compatibility: extractCompatibility(params.packageJson),
    verification: buildVerification(params.source),
  };
}

export function summarizePackageForSearch(params: {
  packageName: string;
  packageJson?: JsonRecord;
  bundleManifest?: JsonRecord;
  readmeText?: string | null;
}) {
  return deriveSummary(params);
}

export function ensurePluginNameMatchesPackage(packageName: string, packageJson: JsonRecord) {
  const declaredName = typeof packageJson.name === "string" ? packageJson.name.trim() : "";
  if (!declaredName) throw new ConvexError("package.json must declare a name");
  const normalizedDeclared = normalizePackageName(declaredName);
  const normalizedExpected = normalizePackageName(packageName);
  if (normalizedDeclared !== normalizedExpected) {
    throw new ConvexError(
      `package.json name must match published package name (${normalizedExpected})`,
    );
  }
}

export function maybeParseJson(text: string | null | undefined) {
  if (!text) return undefined;
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  return parseJsonFile(trimmed, "JSON file");
}

export function toConvexSafeJsonValue(
  value: unknown,
  options: { maxDepth?: number } = {},
  depth = 0,
): unknown {
  const maxDepth = options.maxDepth ?? Number.POSITIVE_INFINITY;
  if (depth >= maxDepth) return "[truncated]";
  if (Array.isArray(value)) {
    return value.map((item) => toConvexSafeJsonValue(item, options, depth + 1));
  }
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [
      key.startsWith("$")
        ? `dollar_${key.slice(1)}`
        : key.startsWith("_")
          ? `underscore_${key.slice(1)}`
          : key,
      toConvexSafeJsonValue(nested, options, depth + 1),
    ]),
  );
}
