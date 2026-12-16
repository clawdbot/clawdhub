import { lstat, readFile, readdir, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import semver from "semver";
import { apiRequest, getHttpErrorDiagnostic, uploadBinary } from "../../http.js";
import {
  ApiRoutes,
  ApiUploadFileResponseSchema,
  ApiV1PublishResponseSchema,
  ApiV1SkillUploadUrlResponseSchema,
  ApiV1WhoamiResponseSchema,
  isAgentPluginManifest,
} from "../../schema/index.js";
import { hashSkillFiles, listSkillFiles, sortSkillFilesByPath } from "../../skills.js";
import { getOptionalAuthToken, requireAuthToken } from "../authToken.js";
import { resolveGitHubPublishSource } from "../githubSource.js";
import { getRegistry } from "../registry.js";
import { resolveSkillVersion } from "../skillResolution.js";
import { sanitizeSlug, titleCase } from "../slug.js";
import type { GlobalOpts } from "../types.js";
import { createCrabLoader, fail, formatError, withTransportErrorContext } from "../ui.js";

const MAX_PUBLISH_FILE_BYTES = 10 * 1024 * 1024;
const MAX_PUBLISH_TOTAL_BYTES = 50 * 1024 * 1024;

type SkillPublishResult = {
  ok: true;
  status: "unchanged" | "would-publish" | "submitted" | "published" | "pending-publication";
  slug: string;
  displayName: string;
  folder: string;
  version: string;
  latestVersion: string | null;
  fileCount: number;
  fingerprint: string;
  versionId?: string;
  publicationStatus?: "pending" | "published";
  attemptId?: string;
};

export async function cmdPublish(
  opts: GlobalOpts,
  folderArg: string,
  options: {
    slug?: string;
    name?: string;
    owner?: string;
    sourceOwner?: string;
    version?: string;
    changelog?: string;
    tags?: string;
    categories?: string;
    topics?: string;
    forkOf?: string;
    migrateOwner?: boolean;
    sourceRepo?: string;
    sourceCommit?: string;
    sourceRef?: string;
    sourcePath?: string;
    dryRun?: boolean;
    json?: boolean;
    quiet?: boolean;
  },
): Promise<SkillPublishResult> {
  const folder = folderArg ? resolve(opts.workdir, folderArg) : null;
  if (!folder) fail("Path required");
  const folderStat = await stat(folder).catch(() => null);
  if (!folderStat || !folderStat.isDirectory()) fail("Path must be a folder");
  if (await looksLikePluginFolder(folder)) {
    fail('This looks like a plugin. Use "clawhub package publish <source>" instead.');
  }

  const registry = await getRegistry(opts, { cache: true });

  const slug = options.slug ?? sanitizeSlug(basename(folder));
  const displayName = options.name ?? titleCase(basename(folder));
  const explicitOwnerHandle = options.owner?.trim().replace(/^@+/, "");
  const explicitSourceOwnerHandle = options.sourceOwner?.trim().replace(/^@+/, "");
  const explicitVersion = options.version;
  const changelog = options.changelog ?? "";
  const tagsValue = options.tags ?? "latest";
  const tags = tagsValue
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
  const hasExplicitCatalogMetadata =
    options.categories !== undefined || options.topics !== undefined;
  const categories = parseCsv(options.categories);
  const topics = parseCsv(options.topics);

  const forkOfRaw = options.forkOf?.trim();
  const forkOf = forkOfRaw ? parseForkOf(forkOfRaw) : undefined;
  const source = buildPublishSource(options);

  if (!slug) fail("--slug required");
  if (!displayName) fail("--name required");
  if (explicitVersion && !semver.valid(explicitVersion)) fail("--version must be valid semver");

  const spinner = options.json || options.quiet ? null : createCrabLoader(`Preparing ${slug}`);
  let requestPhase: string | undefined;
  try {
    const filesOnDisk = await prepareSkillFilesForPublish(folder);
    if (filesOnDisk.length === 0) fail("No files found");
    if (
      !filesOnDisk.some((file) => {
        const lower = file.relPath.toLowerCase();
        return lower === "skill.md" || lower === "skills.md";
      })
    ) {
      fail("SKILL.md required");
    }

    const hashed = hashSkillFiles(filesOnDisk);
    const optionalToken = await getOptionalAuthToken(registry);
    let defaultOwnerHandle: string | undefined;
    const getDefaultOwnerHandle = async (token: string) => {
      defaultOwnerHandle ??= await resolveDefaultOwnerHandle(registry, token);
      return defaultOwnerHandle;
    };
    const ownerHandle =
      explicitOwnerHandle ||
      (optionalToken ? await getDefaultOwnerHandle(optionalToken) : undefined);
    const sourceOwnerHandle =
      options.migrateOwner && ownerHandle
        ? explicitSourceOwnerHandle ||
          (optionalToken ? await getDefaultOwnerHandle(optionalToken) : undefined)
        : undefined;
    const params = new URLSearchParams({ slug });
    if (ownerHandle) params.set("ownerHandle", ownerHandle);
    params.set("hash", hashed.fingerprint);
    const resolved = await resolveSkillVersion(registry, params, optionalToken);
    const latestVersion = resolved.latestVersion?.version ?? null;

    if (!explicitVersion && resolved.match && !hasExplicitCatalogMetadata) {
      const result = buildPublishResult({
        status: "unchanged",
        slug,
        displayName,
        folder,
        version: resolved.match.version,
        latestVersion,
        fileCount: filesOnDisk.length,
        fingerprint: hashed.fingerprint,
      });
      spinner?.succeed(`OK. ${slug}@${result.version} is already published`);
      writePublishJsonIfRequested(options.json, result);
      return result;
    }

    const version = explicitVersion ?? resolveAutomaticVersion(latestVersion);
    if (options.dryRun) {
      const result = buildPublishResult({
        status: "would-publish",
        slug,
        displayName,
        folder,
        version,
        latestVersion,
        fileCount: filesOnDisk.length,
        fingerprint: hashed.fingerprint,
      });
      spinner?.succeed(`Would publish ${slug}@${version}`);
      writePublishJsonIfRequested(options.json, result);
      return result;
    }

    const token = optionalToken ?? (await requireAuthToken(registry));
    const publishOwnerHandle = ownerHandle || (await getDefaultOwnerHandle(token));
    const publishSourceOwnerHandle =
      options.migrateOwner && publishOwnerHandle
        ? sourceOwnerHandle || explicitSourceOwnerHandle || (await getDefaultOwnerHandle(token))
        : undefined;
    const fileHashes = new Map(hashed.files.map((file) => [file.path, file]));
    const uploadedFiles = [] as Array<{
      path: string;
      size: number;
      storageId: string;
      sha256: string;
      contentType?: string;
      uploadTicket: string;
    }>;

    let index = 0;
    for (const file of filesOnDisk) {
      index += 1;
      if (spinner) spinner.text = `Uploading ${file.relPath} (${index}/${filesOnDisk.length})`;
      const hash = fileHashes.get(file.relPath);
      if (!hash) fail(`Unable to hash ${file.relPath}`);
      const contentType = file.contentType ?? "application/octet-stream";
      requestPhase = `Upload ticket (file ${index}/${filesOnDisk.length})`;
      const { uploadUrl, uploadTicket } = await apiRequest(
        registry,
        {
          method: "POST",
          path: ApiRoutes.skillUploadUrl,
          token,
          body: {
            path: file.relPath,
            size: hash.size,
            sha256: hash.sha256,
            contentType,
          },
        },
        ApiV1SkillUploadUrlResponseSchema,
      );
      requestPhase = `File body (file ${index}/${filesOnDisk.length})`;
      const { storageId } = await uploadBinary(
        {
          url: uploadUrl,
          bytes: file.bytes,
          contentType,
          token,
        },
        ApiUploadFileResponseSchema,
      );
      requestPhase = undefined;
      uploadedFiles.push({
        path: file.relPath,
        size: hash.size,
        storageId,
        sha256: hash.sha256,
        contentType,
        uploadTicket,
      });
    }

    if (spinner) spinner.text = `Publishing ${slug}@${version}`;
    requestPhase = `Publish (files ${uploadedFiles.length}/${filesOnDisk.length})`;
    const result = await apiRequest(
      registry,
      {
        method: "POST",
        path: ApiRoutes.skills,
        token,
        body: {
          slug,
          displayName,
          ownerHandle: publishOwnerHandle,
          ...(publishSourceOwnerHandle ? { sourceOwnerHandle: publishSourceOwnerHandle } : {}),
          ...(options.migrateOwner ? { migrateOwner: true } : {}),
          version,
          changelog,
          acceptLicenseTerms: true,
          tags,
          ...(options.categories !== undefined ? { categories } : {}),
          ...(options.topics !== undefined ? { topics } : {}),
          ...(source ? { source } : {}),
          ...(forkOf ? { forkOf } : {}),
          files: uploadedFiles,
        },
      },
      ApiV1PublishResponseSchema,
    );
    requestPhase = undefined;

    const publicationStatus = result.publicationStatus;
    const publishResult = buildPublishResult({
      status:
        publicationStatus === "pending"
          ? "pending-publication"
          : publicationStatus === "published"
            ? "published"
            : "submitted",
      slug,
      displayName,
      folder,
      version,
      latestVersion,
      fileCount: filesOnDisk.length,
      fingerprint: hashed.fingerprint,
      versionId: result.versionId,
      publicationStatus: result.publicationStatus,
      attemptId: result.attemptId,
    });
    if (publicationStatus === "pending") {
      spinner?.succeed(
        `Update submitted for ${slug}@${version}; pending security scans before it becomes public.`,
      );
    } else if (publicationStatus === "published") {
      spinner?.succeed(`OK. Published ${slug}@${version} (${result.versionId})`);
    } else {
      spinner?.succeed(
        `Update submitted for ${slug}@${version}; publication status was not reported.`,
      );
    }
    writePublishJsonIfRequested(options.json, publishResult);
    return publishResult;
  } catch (error) {
    if (requestPhase) {
      const diagnostic = getHttpErrorDiagnostic(error);
      const transportError = !diagnostic
        ? withTransportErrorContext(error, requestPhase)
        : undefined;
      if (transportError) {
        spinner?.fail(formatError(transportError));
        throw transportError;
      }
      // Preserve existing HTTP guidance; only typed metadata supplies status/identity.
      // Untyped transport errors can carry signed URLs or raw causes.
      const requestError = diagnostic && error instanceof Error ? error : new Error();
      const detail = diagnostic && error instanceof Error ? formatError(error) : undefined;
      requestError.message = [
        requestPhase,
        diagnostic ?? "Request failed",
        ...(detail && detail !== diagnostic ? [detail] : []),
      ].join(": ");
      spinner?.fail(requestError.message);
      throw requestError;
    }
    spinner?.fail(formatError(error));
    throw error;
  }
}

function parseCsv(value: string | undefined) {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export async function resolveDefaultOwnerHandle(registry: string, token: string) {
  const whoami = await apiRequest(
    registry,
    { method: "GET", path: ApiRoutes.whoami, token },
    ApiV1WhoamiResponseSchema,
  );
  const handle = whoami.user.handle?.trim().replace(/^@+/, "");
  if (!handle) fail("Unable to resolve your publisher handle. Pass --owner explicitly.");
  return handle;
}

function resolveAutomaticVersion(latestVersion: string | null) {
  if (!latestVersion) return "1.0.0";
  const nextVersion = semver.inc(latestVersion, "patch");
  if (!nextVersion) fail(`Latest ClawHub version is not valid semver: ${latestVersion}`);
  return nextVersion;
}

function buildPublishResult(result: Omit<SkillPublishResult, "ok">): SkillPublishResult {
  return { ok: true, ...result };
}

function writePublishJsonIfRequested(json: boolean | undefined, result: SkillPublishResult) {
  if (json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

export async function prepareSkillFilesForPublish(folder: string) {
  const files = stripGeneratedSkillCards(
    await ensureRootManifestFile(
      folder,
      await listSkillFiles(folder, {
        maxFileBytes: MAX_PUBLISH_FILE_BYTES,
        maxTotalBytes: MAX_PUBLISH_TOTAL_BYTES,
      }),
    ),
  );
  // A restored root manifest is appended after the collection-time sort.
  sortSkillFilesByPath(files);
  return files;
}

function stripGeneratedSkillCards(files: Awaited<ReturnType<typeof listSkillFiles>>) {
  return files.filter((file) => file.relPath.trim().toLowerCase() !== "skill-card.md");
}

async function ensureRootManifestFile(
  folder: string,
  files: Awaited<ReturnType<typeof listSkillFiles>>,
) {
  if (
    files.some((file) => {
      const lower = file.relPath.toLowerCase();
      return lower === "skill.md" || lower === "skills.md";
    })
  ) {
    return files;
  }

  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const manifest = entries.find((entry) => {
    const lower = entry.name.toLowerCase();
    return entry.isFile() && (lower === "skill.md" || lower === "skills.md");
  });
  if (!manifest) return files;

  return [
    ...files,
    {
      relPath: manifest.name,
      bytes: new Uint8Array(await readFile(join(folder, manifest.name))),
      contentType: "text/markdown",
    },
  ];
}

async function looksLikePluginFolder(folder: string) {
  const checks = [
    join(folder, "openclaw.plugin.json"),
    join(folder, "package.json"),
    join(folder, ".codex-plugin", "plugin.json"),
    join(folder, ".claude-plugin", "plugin.json"),
    join(folder, ".cursor-plugin", "plugin.json"),
  ];
  const stats = await Promise.all(checks.map((candidate) => stat(candidate).catch(() => null)));
  if (stats[0]?.isFile() || stats[2]?.isFile() || stats[3]?.isFile() || stats[4]?.isFile()) {
    return true;
  }
  // Unlike the host-specific directories, an arbitrary root plugin.json is not a marker.
  const rootManifest = join(folder, "plugin.json");
  const root = await lstat(rootManifest).catch(() => null);
  if (root?.isFile() && root.size <= 256 * 1024) {
    try {
      const json = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(rootManifest));
      if (isAgentPluginManifest(JSON.parse(json))) return true;
    } catch {
      // Non-Agent data may accompany an ordinary skill.
    }
  }
  if (!stats[1]?.isFile()) {
    return false;
  }
  try {
    const raw = JSON.parse(await readFile(checks[1], "utf8")) as { openclaw?: unknown };
    return Boolean(
      raw && typeof raw === "object" && raw.openclaw && typeof raw.openclaw === "object",
    );
  } catch {
    return false;
  }
}

function parseForkOf(value: string) {
  const trimmed = value.trim();
  const ref = parseOwnerQualifiedSkillRef(trimmed);
  const [slugRaw, versionRaw] = splitForkSlugAndVersion(ref.slugAndVersion);
  const slug = (slugRaw ?? "").trim().toLowerCase();
  if (!slug) fail("--fork-of must be <slug> or <slug@version>");
  const version = (versionRaw ?? "").trim();
  if (version && !semver.valid(version)) fail("--fork-of version must be valid semver");
  return {
    slug,
    ...(ref.ownerHandle ? { ownerHandle: ref.ownerHandle } : {}),
    version: version || undefined,
  };
}

function parseOwnerQualifiedSkillRef(value: string) {
  if (!value.startsWith("@")) return { slugAndVersion: value };
  const slashIndex = value.indexOf("/");
  if (slashIndex < 0) fail("--fork-of must be <slug>, <slug@version>, or @<owner>/<slug@version>");
  const ownerHandle = value.slice(1, slashIndex).trim().replace(/^@+/, "");
  const slugAndVersion = value.slice(slashIndex + 1).trim();
  if (!ownerHandle || !slugAndVersion) {
    fail("--fork-of must be <slug>, <slug@version>, or @<owner>/<slug@version>");
  }
  return { ownerHandle, slugAndVersion };
}

function splitForkSlugAndVersion(value: string) {
  const atIndex = value.lastIndexOf("@");
  if (atIndex <= 0) return [value, ""] as const;
  return [value.slice(0, atIndex), value.slice(atIndex + 1)] as const;
}

function buildPublishSource(options: {
  sourceRepo?: string;
  sourceCommit?: string;
  sourceRef?: string;
  sourcePath?: string;
}) {
  const rawRepo = options.sourceRepo?.trim();
  const commit = options.sourceCommit?.trim();
  const ref = options.sourceRef?.trim();
  const path = normalizeSourcePath(options.sourcePath);
  if (!rawRepo && !commit && !ref && !options.sourcePath?.trim()) return undefined;
  if (!rawRepo || !commit) fail("--source-repo and --source-commit must be provided together");
  const source = resolveGitHubPublishSource(rawRepo, commit, ref);
  if (!source) fail("--source-repo must be a GitHub repo or URL");
  return {
    ...source,
    path,
    importedAt: Date.now(),
  };
}

function normalizeSourcePath(value: string | undefined) {
  const normalized = (value?.trim() || ".").replaceAll("\\", "/").replace(/^\.\/+/, "");
  if (!normalized || normalized === ".") return ".";
  return normalized.replace(/\/+$/, "") || ".";
}
