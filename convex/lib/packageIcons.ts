import type { TemplateManifest } from "clawhub-schema";
import { isSafeTemplatePackagePath } from "clawhub-schema/templatePaths";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { sha256Hex } from "./hash";
import { declaredThemeBackgrounds, type ThemePreview } from "./pluginThemes";
import {
  buildSkillPresentationIconPath,
  MAX_SKILL_PRESENTATION_ICON_BYTES,
  validateSkillPresentationIcon,
} from "./skillPresentation";
import {
  isDecodableSkillPresentationRaster,
  storeSkillPresentationAsset,
} from "./skillPresentationAssetStorage";
import { resolveTemplateAvatarArtwork } from "./templateAvatarArtwork";

const PORTABLE_PACKAGE_ICON = "assets/icon.png";
type IconFiles = Array<{ path: string; size: number; sha256: string; storageId: string }>;
type IconContext = Pick<ActionCtx, "storage" | "runAction" | "runQuery" | "runMutation">;
type IconSource = Pick<
  NonNullable<Doc<"packageReleases">["verification"]>,
  "sourceRepo" | "sourceCommit" | "sourcePath"
>;

export function bundledPluginIconSourceUrl(source: IconSource | undefined) {
  if (
    source?.sourceRepo !== "openclaw/openclaw" ||
    !/^[a-f\d]{40}$/i.test(source.sourceCommit ?? "") ||
    !/^extensions\/[a-z0-9][a-z0-9-]*$/.test(source.sourcePath ?? "")
  )
    return undefined;
  return `https://raw.githubusercontent.com/openclaw/openclaw/${source.sourceCommit}/${source.sourcePath}/${PORTABLE_PACKAGE_ICON}`;
}

/** Fixed OpenClaw artwork wins. Bundle fallbacks can only select a PNG already in the upload. */
export async function resolvePackageIcon(
  ctx: IconContext,
  args: {
    files: IconFiles;
    trustedSource?: IconSource;
    dryRun?: boolean;
    bundleIconPaths?: readonly string[];
  },
): Promise<string | undefined> {
  if (!args.bundleIconPaths?.length)
    return resolvePortablePackageIcon(ctx, args, "require-readable");
  const hasFixedAsset = args.files.some((file) => file.path === PORTABLE_PACKAGE_ICON);
  if (hasFixedAsset) {
    const portable = await resolvePortablePackageIcon(ctx, args, "require-readable");
    if (portable) return portable;
  }
  for (const path of args.bundleIconPaths) {
    if (
      path === PORTABLE_PACKAGE_ICON ||
      !path.toLowerCase().endsWith(".png") ||
      !isSafeTemplatePackagePath(path)
    )
      continue;
    const file = args.files.find((entry) => entry.path === path);
    if (!file) continue;
    const icon = await hostPackageRaster(ctx, file, args.dryRun);
    if (icon) return icon;
  }
  // Only the original immutable OpenClaw source convention can recover missing artwork remotely.
  return !hasFixedAsset && args.trustedSource
    ? resolvePortablePackageIcon(ctx, args, "require-readable")
    : undefined;
}

export async function resolveTemplatePackageIcon(
  ctx: IconContext,
  args: { files: IconFiles; manifest?: TemplateManifest; dryRun?: boolean },
): Promise<string | undefined> {
  // No network recovery for Templates. Only attempt the avatar when the fixed PNG is unusable.
  const fixed = await resolvePortablePackageIcon(
    ctx,
    { files: args.files, dryRun: args.dryRun },
    "optional",
  );
  if (fixed || !args.manifest) return fixed;
  return resolveTemplateAvatarArtwork(ctx, { ...args, manifest: args.manifest });
}

async function resolvePortablePackageIcon(
  ctx: IconContext,
  args: { files: IconFiles; trustedSource?: IconSource; dryRun?: boolean },
  filePolicy: "require-readable" | "optional",
): Promise<string | undefined> {
  const file = args.files.find((entry) => entry.path === PORTABLE_PACKAGE_ICON);
  let bytes: Uint8Array;
  if (file) {
    if (file.size > MAX_SKILL_PRESENTATION_ICON_BYTES) return undefined;
    const blob = await ctx.storage.get(file.storageId as Id<"_storage">);
    if (!blob) {
      if (filePolicy === "optional") return undefined;
      throw new ConvexError("Package icon could not be read. Please retry.");
    }
    if (blob.size > MAX_SKILL_PRESENTATION_ICON_BYTES) return undefined;
    bytes = new Uint8Array(await blob.arrayBuffer());
    if ((await sha256Hex(bytes)) !== file.sha256.toLowerCase()) {
      if (filePolicy === "optional") return undefined;
      throw new ConvexError("Package icon changed during upload. Please retry.");
    }
  } else {
    // Older official npm archives omitted assets despite recording a source commit that has them.
    const sourceUrl = bundledPluginIconSourceUrl(args.trustedSource);
    if (!sourceUrl) return undefined;
    const downloaded = await fetchBundledIcon(sourceUrl);
    if (!downloaded) return undefined;
    bytes = downloaded;
  }

  try {
    // npm archives commonly label every entry application/octet-stream; validate the bytes.
    validateSkillPresentationIcon({ path: PORTABLE_PACKAGE_ICON, bytes });
  } catch {
    return undefined;
  }
  if (!(await isDecodableSkillPresentationRaster(ctx, { bytes, contentType: "image/png" })))
    return undefined;
  const sha256 = await sha256Hex(bytes);
  if (args.dryRun) return buildSkillPresentationIconPath(sha256);
  // Reuse the content-addressed raster store and serving route already used for catalog icons.
  return storeSkillPresentationAsset(ctx, { bytes, sha256, contentType: "image/png" });
}

async function fetchBundledIcon(url: string): Promise<Uint8Array | undefined> {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`Bundled plugin icon fetch failed (${response.status}).`);
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_SKILL_PRESENTATION_ICON_BYTES) return undefined;
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

type ReleaseImageFile = { path: string; size: number; sha256: string; storageId: string };

/**
 * Hosts each declared theme background through the same content-addressed store and
 * /api/v1/skill-icons route as plugin icons. OpenClaw accepts PNG, JPEG or WebP up to
 * 512 KiB; an unreadable or invalid image is dropped on its own and never drops the theme
 * or blocks publication.
 */
export async function withThemeBackgrounds(
  ctx: IconContext,
  args: {
    pluginManifest: unknown;
    files: ReleaseImageFile[];
    themes: ThemePreview[] | undefined;
    dryRun?: boolean;
  },
): Promise<ThemePreview[] | undefined> {
  if (!args.themes?.length) return args.themes;
  const declared = declaredThemeBackgrounds(args.pluginManifest);
  const themes: ThemePreview[] = [];
  for (const theme of args.themes) {
    const backgrounds: ThemePreview["backgrounds"] = {};
    for (const { mode, path } of declared.filter((entry) => entry.id === theme.id)) {
      const file = args.files.find((candidate) => candidate.path === path);
      const url = file
        ? await hostPackageRaster(ctx, file, args.dryRun).catch(() => undefined)
        : undefined;
      if (url) backgrounds[mode] = url;
    }
    themes.push(Object.keys(backgrounds).length ? { ...theme, backgrounds } : theme);
  }
  return themes;
}

async function hostPackageRaster(ctx: IconContext, file: ReleaseImageFile, dryRun?: boolean) {
  if (file.size > MAX_SKILL_PRESENTATION_ICON_BYTES) return undefined;
  const blob = await ctx.storage.get(file.storageId as Id<"_storage">);
  if (!blob || blob.size > MAX_SKILL_PRESENTATION_ICON_BYTES) return undefined;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const sha256 = await sha256Hex(bytes);
  if (sha256 !== file.sha256.toLowerCase()) return undefined;
  // Checks the 512 KiB cap and the PNG/JPEG/WebP structure named by the extension.
  let contentType: ReturnType<typeof validateSkillPresentationIcon>["contentType"];
  try {
    ({ contentType } = validateSkillPresentationIcon({ path: file.path, bytes }));
  } catch {
    return undefined;
  }
  if (contentType === "image/svg+xml") return undefined;
  if (!(await isDecodableSkillPresentationRaster(ctx, { bytes, contentType }))) return undefined;
  if (dryRun) return buildSkillPresentationIconPath(sha256);
  return storeSkillPresentationAsset(ctx, { bytes, sha256, contentType });
}
