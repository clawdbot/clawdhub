import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { unzipSync } from "fflate";
import mime from "mime";
import { hashFileInventory } from "./fileInventory.js";
import { forEachPublishFile } from "./publishFiles.js";
import { type Lockfile, LockfileSchema, parseArk } from "./schema/index.js";
import {
  findPortablePathCollision,
  isSafeTemplatePackagePath,
  portablePathKey,
} from "./schema/templatePaths.js";

const DOT_DIR = ".clawhub";
const LEGACY_DOT_DIR = ".clawdhub";

export type SkillOrigin = {
  version: 1;
  registry: string;
  slug: string;
  ownerHandle?: string;
  sourceRef?: string;
  sourceKind?: "skills-sh";
  sourceRepository?: string;
  sourcePath?: string;
  sourceUrl?: string;
  canonicalRef?: string;
  clawhubScan?: "unscanned" | "scanned";
  trustLabel?: string;
  artifactIdentity?: string;
  installedVersion: string;
  installedAt: number;
  fingerprint?: string;
};

type SkillFileEntry = {
  absPath: string;
  relPath: string;
  size: number;
  contentType?: string;
};

type SkillFile = {
  relPath: string;
  bytes: Uint8Array;
  contentType?: string;
};

type SkillFileLimits = {
  maxFileBytes: number;
  maxTotalBytes: number;
};

export async function extractZipToDir(zipBytes: Uint8Array, targetDir: string) {
  const entries = unzipSync(zipBytes);
  await mkdir(targetDir, { recursive: true });
  for (const [rawPath, data] of Object.entries(entries)) {
    const safePath = sanitizeRelPath(rawPath);
    if (!safePath) continue;
    const outPath = join(targetDir, safePath);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, data);
  }
}

export async function extractGitHubZipPathToDir(
  zipBytes: Uint8Array,
  targetDir: string,
  sourcePath: string,
) {
  const seen = new Set<string>();
  const entries = unzipSync(zipBytes, {
    filter: (file) => {
      if (file.name.endsWith("/")) return false;
      const path = sanitizeRelPath(file.name);
      if (!path || path !== file.name || path !== path.trim() || /\p{Cc}/u.test(path)) {
        throw new Error("GitHub zip contains an invalid path");
      }
      if (isMacJunkPath(path)) return false;
      if (seen.has(path)) throw new Error(`GitHub zip contains duplicate path: ${path}`);
      seen.add(path);
      return true;
    },
  });
  const normalizedSourcePath = normalizeGitHubSourcePath(sourcePath);
  const selected: SkillFile[] = [];
  for (const [rawPath, data] of Object.entries(entries)) {
    const safeZipPath = sanitizeRelPath(rawPath);
    if (!safeZipPath) continue;
    const repoRelativePath = stripGitHubZipRoot(safeZipPath);
    if (repoRelativePath === null) continue;
    const targetRelativePath = getGitHubSourceRelativePath(repoRelativePath, normalizedSourcePath);
    if (!targetRelativePath) continue;
    const safeTargetPath = sanitizeRelPath(targetRelativePath);
    if (!safeTargetPath || !isPortableInstallPath(safeTargetPath)) {
      throw new Error(`GitHub zip contains an unsafe skill path: ${targetRelativePath}`);
    }

    selected.push({ relPath: safeTargetPath, bytes: data });
  }

  if (selected.length === 0) {
    throw new Error(`GitHub zip did not contain ${sourcePath}`);
  }
  const collision = findPortablePathCollision(selected.map((file) => file.relPath));
  if (collision) {
    throw new Error(
      `GitHub zip contains colliding paths: ${collision.first} and ${collision.second}`,
    );
  }
  await mkdir(targetDir, { recursive: true });
  for (const file of selected) {
    const outPath = join(targetDir, file.relPath);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, file.bytes, { flag: "wx" });
  }
}

// Publication ignore rules do not apply to a delivered GitHub tree. Only
// ClawHub's own post-install origin metadata is excluded when checking updates.
export async function listInstalledSkillFiles(
  root: string,
  options: { excludeOrigin?: boolean } = {},
): Promise<SkillFile[]> {
  const files: SkillFile[] = [];
  async function walk(directory: string, prefix: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(path, relPath);
      } else if (entry.isFile()) {
        if (
          options.excludeOrigin &&
          (relPath === `${DOT_DIR}/origin.json` || relPath === `${LEGACY_DOT_DIR}/origin.json`)
        ) {
          continue;
        }
        files.push({ relPath, bytes: new Uint8Array(await readFile(path)) });
      } else {
        throw new Error(`Unexpected file type in installed skill: ${relPath}`);
      }
    }
  }
  await walk(root, "");
  return sortSkillFilesByPath(files);
}

export async function listSkillFiles(root: string, limits?: SkillFileLimits): Promise<SkillFile[]> {
  const entries: SkillFileEntry[] = [];
  await forEachPublishFile(
    root,
    { includeDotfiles: false, respectGitignore: true },
    async (absPath, relPath) => {
      const fileStat = await stat(absPath);
      const contentType = mime.getType(relPath) ?? "application/octet-stream";
      entries.push({ absPath, relPath, size: fileStat.size, contentType });
    },
  );

  // Directory entry order follows the filesystem, so keep the returned list
  // in stable code-unit path order before limits or callers see it.
  sortSkillFilesByPath(entries);

  if (limits) {
    const oversized = entries.find((entry) => entry.size > limits.maxFileBytes);
    if (oversized) {
      throw new Error(
        `File "${oversized.relPath}" exceeds ${formatByteLimit(limits.maxFileBytes)}`,
      );
    }
    const totalBytes = entries.reduce((total, entry) => total + entry.size, 0);
    if (totalBytes > limits.maxTotalBytes) {
      throw new Error(`Skill bundle exceeds ${formatByteLimit(limits.maxTotalBytes)}`);
    }
  }

  return await Promise.all(
    entries.map(async (entry) => ({
      relPath: entry.relPath,
      bytes: new Uint8Array(await readFile(entry.absPath)),
      contentType: entry.contentType,
    })),
  );
}

export function buildSkillFingerprint(files: Array<{ path: string; sha256: string }>) {
  const normalized = files
    .filter((file) => Boolean(file.path) && Boolean(file.sha256))
    .map((file) => ({ path: file.path, sha256: file.sha256 }))
    .sort((a, b) => a.path.localeCompare(b.path));
  const payload = normalized.map((file) => `${file.path}:${file.sha256}`).join("\n");
  return createHash("sha256").update(payload).digest("hex");
}

export function hashSkillFiles(files: Array<{ relPath: string; bytes: Uint8Array }>) {
  const hashed = hashFileInventory(files);
  return { files: hashed, fingerprint: buildSkillFingerprint(hashed) };
}

export async function readLockfile(workdir: string): Promise<Lockfile> {
  const paths = [join(workdir, DOT_DIR, "lock.json"), join(workdir, LEGACY_DOT_DIR, "lock.json")];
  for (const path of paths) {
    try {
      const raw = await readFile(path, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      return parseArk(LockfileSchema, parsed, "Lockfile");
    } catch {
      // try next
    }
  }
  return { version: 1, skills: {} };
}

export async function writeLockfile(workdir: string, lock: Lockfile) {
  const path = join(workdir, DOT_DIR, "lock.json");
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(lock, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

export async function readSkillOrigin(skillFolder: string): Promise<SkillOrigin | null> {
  const paths = [
    join(skillFolder, DOT_DIR, "origin.json"),
    join(skillFolder, LEGACY_DOT_DIR, "origin.json"),
  ];
  for (const path of paths) {
    try {
      const raw = await readFile(path, "utf8");
      const parsed = JSON.parse(raw) as Partial<SkillOrigin>;
      if (parsed.version !== 1) return null;
      if (!parsed.registry || !parsed.slug || !parsed.installedVersion) return null;
      if (typeof parsed.installedAt !== "number" || !Number.isFinite(parsed.installedAt)) {
        return null;
      }
      return {
        version: 1,
        registry: parsed.registry,
        slug: parsed.slug,
        ownerHandle: typeof parsed.ownerHandle === "string" ? parsed.ownerHandle : undefined,
        sourceRef: typeof parsed.sourceRef === "string" ? parsed.sourceRef : undefined,
        sourceKind: parsed.sourceKind === "skills-sh" ? "skills-sh" : undefined,
        sourceRepository:
          typeof parsed.sourceRepository === "string" ? parsed.sourceRepository : undefined,
        sourcePath: typeof parsed.sourcePath === "string" ? parsed.sourcePath : undefined,
        sourceUrl: typeof parsed.sourceUrl === "string" ? parsed.sourceUrl : undefined,
        canonicalRef: typeof parsed.canonicalRef === "string" ? parsed.canonicalRef : undefined,
        clawhubScan:
          parsed.clawhubScan === "unscanned" || parsed.clawhubScan === "scanned"
            ? parsed.clawhubScan
            : undefined,
        trustLabel: typeof parsed.trustLabel === "string" ? parsed.trustLabel : undefined,
        artifactIdentity:
          typeof parsed.artifactIdentity === "string" ? parsed.artifactIdentity : undefined,
        installedVersion: parsed.installedVersion,
        installedAt: parsed.installedAt,
        fingerprint: typeof parsed.fingerprint === "string" ? parsed.fingerprint : undefined,
      };
    } catch {
      // try next
    }
  }
  return null;
}

export async function writeSkillOrigin(skillFolder: string, origin: SkillOrigin) {
  const path = join(skillFolder, DOT_DIR, "origin.json");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(origin, null, 2)}\n`, "utf8");
}

export function sortSkillFilesByPath<T extends { relPath: string }>(files: T[]): T[] {
  files.sort((left, right) => {
    if (left.relPath < right.relPath) return -1;
    if (left.relPath > right.relPath) return 1;
    return 0;
  });
  return files;
}

function formatByteLimit(bytes: number) {
  if (bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)}MB limit`;
  if (bytes % 1024 === 0) return `${bytes / 1024}KB limit`;
  return `${bytes} byte limit`;
}

function sanitizeRelPath(path: string) {
  const normalized = path.replace(/^\.\/+/, "").replace(/^\/+/, "");
  if (!normalized || normalized.endsWith("/")) return null;
  if (normalized.includes("\\")) return null;
  const segments = normalized.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return null;
  return normalized;
}

function normalizeGitHubSourcePath(path: string) {
  return path.replace(/^\.\/+/, "").replace(/^\/+|\/+$/g, "");
}

function stripGitHubZipRoot(path: string) {
  const slash = path.indexOf("/");
  if (slash < 0) return null;
  return path.slice(slash + 1);
}

function getGitHubSourceRelativePath(repoRelativePath: string, sourcePath: string) {
  // Repo Sync treats a root skill as the repository's top-level files.
  if (!sourcePath) return repoRelativePath.includes("/") ? null : repoRelativePath;
  if (repoRelativePath === sourcePath) return null;
  if (!repoRelativePath.startsWith(`${sourcePath}/`)) return null;
  return repoRelativePath.slice(sourcePath.length + 1);
}

function isMacJunkPath(path: string) {
  const segments = path.toLowerCase().split("/");
  const name = segments.at(-1) ?? "";
  return segments.includes("__macosx") || name === ".ds_store" || name.startsWith("._");
}

function isPortableInstallPath(path: string) {
  const segments = path.split("/");
  return (
    isSafeTemplatePackagePath(path) &&
    ![DOT_DIR, LEGACY_DOT_DIR, ".git"].includes(portablePathKey(segments[0]!)) &&
    segments.every((part) => !/^(?:conin\$|conout\$|(?:com|lpt)[¹²³])(?:\.|$)/i.test(part))
  );
}

export async function listManualSkills(skillsDir: string, lockedSlugs: Set<string>) {
  const manual: string[] = [];
  let entries;
  try {
    entries = await readdir(skillsDir, { withFileTypes: true });
  } catch (error) {
    if (isMissingPathError(error)) return manual;
    throw error;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith(".")) continue;
    if (lockedSlugs.has(entry.name)) continue;
    if (await hasSkillMetadata(join(skillsDir, entry.name))) {
      manual.push(entry.name);
    }
  }
  return manual.sort((a, b) => a.localeCompare(b));
}

async function hasSkillMetadata(skillDir: string) {
  const candidates = [
    join(skillDir, "SKILL.md"),
    join(skillDir, DOT_DIR, "origin.json"),
    join(skillDir, LEGACY_DOT_DIR, "origin.json"),
  ];
  for (const path of candidates) {
    try {
      await access(path);
      return true;
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
    }
  }
  return false;
}

function isMissingPathError(error: unknown) {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}
