import { Gunzip } from "fflate";
import {
  findTemplatePackagePathHierarchyCollision,
  templateDirectoryMember,
  MAX_TEMPLATE_DIRECTORY_ENTRIES,
  MAX_TEMPLATE_DIRECTORY_DEPTH,
} from "./schema/templatePackage.js";

type ClawPackEntry = {
  executable?: true;
  path: string;
  bytes: Uint8Array;
};

type ParsedClawPack = {
  scriptDirectories?: string[];
  packageName: string;
  packageVersion: string;
  entries: ClawPackEntry[];
  packageJson: Record<string, unknown>;
  pluginManifest?: Record<string, unknown>;
};

const TAR_BLOCK_SIZE = 512;
const MAX_UNPACKED_BYTES = 50 * 1024 * 1024;
const MAX_TAR_BYTES = 64 * 1024 * 1024;
const MAX_FILE_BYTES = MAX_UNPACKED_BYTES;
const MAX_PACKAGE_JSON_BYTES = 256 * 1024;
const MAX_FILE_COUNT = 10_000;
const GZIP_INPUT_CHUNK_BYTES = 16_384;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function textFromBytes(bytes: Uint8Array) {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function readTarString(block: Uint8Array, offset: number, length: number) {
  const slice = block.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return textFromBytes(end === -1 ? slice : slice.subarray(0, end));
}

function readTarSize(block: Uint8Array) {
  const raw = readTarString(block, 124, 12).split("\0").join("").trim();
  if (!raw) return 0;
  const size = Number.parseInt(raw, 8);
  if (!Number.isFinite(size) || size < 0) throw new Error("Invalid tar entry size");
  return size;
}

function normalizeTarPath(path: string) {
  if (
    !path ||
    path !== path.trim() ||
    path.includes("\\") ||
    path.startsWith("/") ||
    /\p{Cc}/u.test(path)
  ) {
    return null;
  }
  const segments = path.split("/");
  if (
    segments.length === 0 ||
    segments.some(
      (segment, index) =>
        segment === "." || segment === ".." || (segment === "" && index !== segments.length - 1),
    )
  ) {
    return null;
  }
  return segments.join("/");
}

export class ClawPackTarLimitError extends Error {}

function gunzipBounded(bytes: Uint8Array, maxTarBytes: number): Uint8Array {
  // Inflate into one buffer: per-chunk copies held about 5x the unpacked size
  // at peak and exhausted the 512 MB publish action on ~24 MB packages. The
  // gzip trailer's size is only a hint; the limit check below stays authoritative.
  const trailer = bytes.byteLength >= 4 ? bytes.byteLength - 4 : 0;
  const sizeHint =
    ((bytes[trailer] ?? 0) |
      ((bytes[trailer + 1] ?? 0) << 8) |
      ((bytes[trailer + 2] ?? 0) << 16) |
      ((bytes[trailer + 3] ?? 0) << 24)) >>>
    0;
  let output = new Uint8Array(Math.min(maxTarBytes, Math.max(sizeHint, TAR_BLOCK_SIZE)));
  let total = 0;
  const gunzip = new Gunzip((chunk) => {
    const next = total + chunk.byteLength;
    if (next > maxTarBytes)
      throw new ClawPackTarLimitError(
        maxTarBytes === MAX_TAR_BYTES
          ? "ClawPack unpacked archive exceeds 64MB limit"
          : "ClawPack unpacked archive exceeds the requested byte limit",
      );
    if (next > output.byteLength) {
      const grown = new Uint8Array(Math.min(maxTarBytes, Math.max(next, output.byteLength * 2)));
      grown.set(output.subarray(0, total));
      output = grown;
    }
    output.set(chunk, total);
    total = next;
  });
  for (let offset = 0; offset < bytes.byteLength; offset += GZIP_INPUT_CHUNK_BYTES) {
    const end = Math.min(offset + GZIP_INPUT_CHUNK_BYTES, bytes.byteLength);
    gunzip.push(bytes.subarray(offset, end), end === bytes.byteLength);
  }
  return output.subarray(0, total);
}

function isZeroBlock(block: Uint8Array) {
  return block.every((byte) => byte === 0);
}

function nextTarOffset(offset: number, size: number) {
  return offset + Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
}

function parseTarEntries(
  bytes: Uint8Array,
  scriptDirectories: Map<string, string>,
): ClawPackEntry[] {
  const entries: ClawPackEntry[] = [];
  const paths = new Set<string>();
  let offset = 0;

  while (offset + TAR_BLOCK_SIZE <= bytes.byteLength) {
    const header = bytes.subarray(offset, offset + TAR_BLOCK_SIZE);
    if (isZeroBlock(header)) break;

    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const path = normalizeTarPath(prefix ? `${prefix}/${name}` : name);
    if (!path) throw new Error("ClawPack contains an unsafe tar path");

    const size = readTarSize(header);
    if (size > MAX_FILE_BYTES) throw new Error("ClawPack file exceeds 50MB limit");
    const payloadOffset = offset + TAR_BLOCK_SIZE;
    const payloadEnd = payloadOffset + size;
    if (payloadEnd > bytes.byteLength) throw new Error("ClawPack tar entry is truncated");

    const typeflag = String.fromCharCode(header[156] ?? 0).replace("\0", "");
    if (typeflag === "" || typeflag === "0") {
      if (!path.startsWith("package/")) {
        throw new Error("ClawPack entries must be rooted under package/");
      }
      const relPath = path.slice("package/".length);
      if (!relPath || relPath.endsWith("/"))
        throw new Error("ClawPack contains an unsafe tar path");
      if (paths.has(relPath)) {
        throw new Error(`ClawPack contains duplicate path: ${relPath}`);
      }
      paths.add(relPath);
      if (entries.length >= MAX_FILE_COUNT) throw new Error("ClawPack exceeds 10000 file limit");
      entries.push({
        path: relPath,
        ...((Number.parseInt(readTarString(header, 100, 8), 8) & 0o111) !== 0
          ? { executable: true as const }
          : {}),
        bytes: bytes.subarray(payloadOffset, payloadEnd),
      });
    } else if (typeflag !== "5") {
      throw new Error("ClawPack may only contain regular files and directories");
    }
    if (scriptDirectories.size <= MAX_TEMPLATE_DIRECTORY_ENTRIES) {
      const member = templateDirectoryMember(path.replace(/\/$/, ""), "package/template-scripts/");
      if (member && (typeflag === "5" || member !== path)) {
        const relative = member.slice("package/".length);
        const visible = relative.split("/", MAX_TEMPLATE_DIRECTORY_DEPTH + 1).join("/");
        if (visible !== relative || !scriptDirectories.has(visible)) {
          scriptDirectories.set(visible, relative);
        }
      }
    }

    offset = nextTarOffset(payloadOffset, size);
  }

  if (entries.length === 0) throw new Error("ClawPack contains no files");
  const hierarchyCollision = findTemplatePackagePathHierarchyCollision(
    entries.map((entry) => entry.path),
  );
  if (hierarchyCollision) {
    throw new Error(
      `ClawPack contains file/ancestor path collision: ${hierarchyCollision.ancestor} and ${hierarchyCollision.descendant}`,
    );
  }
  const unpackedSize = entries.reduce((sum, entry) => sum + entry.bytes.byteLength, 0);
  if (unpackedSize > MAX_UNPACKED_BYTES) throw new Error("ClawPack package exceeds 50MB limit");
  return entries;
}

export function parseClawPack(
  bytes: Uint8Array,
  options?: { maxTarBytes: number },
): ParsedClawPack {
  let tarBytes: Uint8Array;
  try {
    tarBytes = gunzipBounded(bytes, Math.min(MAX_TAR_BYTES, options?.maxTarBytes ?? MAX_TAR_BYTES));
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("ClawPack ")) throw error;
    throw new Error("ClawPack must be a gzip-compressed npm pack tarball", { cause: error });
  }

  const scriptDirectories = new Map<string, string>();
  const pack = readClawPackEnvelope(parseTarEntries(tarBytes, scriptDirectories));
  if (scriptDirectories.size) pack.scriptDirectories = [...scriptDirectories.values()];
  return pack;
}

// Both tar readers validate paths, sizes and file contents before this step.
// In particular the portal reader can resolve npm's bounded PAX path records.
export function readClawPackEnvelope(entries: ClawPackEntry[]): ParsedClawPack {
  const packageJsonEntry = entries.find((entry) => entry.path === "package.json");
  if (!packageJsonEntry) throw new Error("ClawPack must contain package/package.json");
  if (packageJsonEntry.bytes.byteLength > MAX_PACKAGE_JSON_BYTES) {
    throw new Error("ClawPack package.json exceeds 256KB limit");
  }
  const pluginManifestEntry = entries.find((entry) => entry.path === "openclaw.plugin.json");

  let packageJson: unknown;
  try {
    packageJson = JSON.parse(textFromBytes(packageJsonEntry.bytes));
  } catch {
    throw new Error("ClawPack package.json is invalid JSON");
  }
  if (!isRecord(packageJson)) throw new Error("ClawPack package.json must be an object");

  const packageName = typeof packageJson.name === "string" ? packageJson.name.trim() : "";
  const packageVersion = typeof packageJson.version === "string" ? packageJson.version.trim() : "";
  if (!packageName) throw new Error("ClawPack package.json must declare a name");
  if (!packageVersion) throw new Error("ClawPack package.json must declare a version");

  let pluginManifest: Record<string, unknown> | undefined;
  if (pluginManifestEntry) {
    try {
      const parsed = JSON.parse(textFromBytes(pluginManifestEntry.bytes)) as unknown;
      if (!isRecord(parsed)) throw new Error();
      pluginManifest = parsed;
    } catch {
      throw new Error("ClawPack openclaw.plugin.json is invalid JSON object");
    }
  }

  return {
    packageName,
    packageVersion,
    entries,
    packageJson,
    ...(pluginManifest ? { pluginManifest } : {}),
  };
}
