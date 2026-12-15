"use node";

import {
  parseArk,
  PackagePublishMetadataSchema,
  hasTemplateScriptMarker,
  MAX_TEMPLATE_FILE_BYTES,
  MAX_TEMPLATE_DIRECTORY_DEPTH,
  MAX_TEMPLATE_DIRECTORY_ENTRIES,
  templateScriptLayout,
  validateTemplateScriptDirectory,
} from "clawhub-schema";
import { isTemplateDirectoryFile, templateSkillFileLookup } from "clawhub-schema/templatePaths";
import { decodeUtf8Text } from "clawhub-schema/textFiles";
import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalAction } from "./_generated/server";
import { describePortalNpmPack, parseClawPack } from "./lib/clawpack";
import { sha256Hex } from "./lib/hash";
import {
  assertClawPackPublicationIdentity,
  buildPackagePublishRequestFromClawPack,
  readStoredPackageTarball,
  storePackageArchiveFiles,
  storeRequestPackageBlob,
  bytesToArrayBuffer,
} from "./lib/packageClawpackPublish";
import { inspectPluginPortalArchive } from "./lib/pluginPortalArchive";
import { pluginPortalFormat } from "./lib/pluginPortalContract";
import { verifiedTemplatePackage } from "./lib/templateDisplayArchive";
import { templateDisplayBindingValidator } from "./lib/templateDisplayData";

export const preparePluginPortalInternal = internalAction({
  args: { storageId: v.id("_storage"), format: pluginPortalFormat, metadataJson: v.string() },
  handler: async (ctx, { storageId, format, metadataJson }) => {
    const requestStorageIds = new Set<Id<"_storage">>();
    try {
      const metadata = parseArk(
        PackagePublishMetadataSchema,
        JSON.parse(metadataJson),
        "Plugin release metadata",
      );
      const bytes = await readStoredPackageTarball(ctx, storageId);
      const { entries, wrapper, requiresNormalizedZip } = (() => {
        try {
          return inspectPluginPortalArchive(bytes, format);
        } catch (error) {
          throw new ConvexError(error instanceof Error ? error.message : "Invalid plugin archive");
        }
      })();
      // Never hand the expiring ticket's blob to a release. Server-owned copies
      // survive ticket cleanup; failed/duplicate releases reclaim their copies.
      const copyArchive = (type: string) =>
        storeRequestPackageBlob(
          ctx,
          requestStorageIds,
          new Blob([bytesToArrayBuffer(bytes)], { type }),
        );
      // The portal reader has already bounded and validated the whole container. If
      // it is also a supported, real npm-pack tarball, retain the original bytes
      // and npm integrity. Non-npm bundles never acquire synthetic package.json.
      if (
        format === "tgz" &&
        wrapper === "package" &&
        entries.some((entry) => entry.path === "package.json")
      ) {
        const parsed = await describePortalNpmPack(bytes, entries).catch((error) => {
          throw new ConvexError(
            error instanceof Error ? error.message : "Invalid npm-pack archive",
          );
        });
        const payload = await buildPackagePublishRequestFromClawPack(
          ctx,
          metadata,
          parsed,
          bytes,
          await copyArchive("application/gzip"),
          requestStorageIds,
        );
        return { payloadJson: JSON.stringify(payload), requestStorageIds: [...requestStorageIds] };
      }
      // OpenClaw installs ZIPs with root markers or one wrapping directory.
      // Non-npm tarballs publish as the normal compatibility ZIP, not an npm release.
      const verifiedPortalZip =
        format === "zip" && !requiresNormalizedZip
          ? {
              storageId: await copyArchive("application/zip"),
              sha256: await sha256Hex(bytes),
              size: bytes.length,
            }
          : undefined;
      const files = await storePackageArchiveFiles(ctx, entries, requestStorageIds);
      return {
        payloadJson: JSON.stringify({ ...metadata, files }),
        requestStorageIds: [...requestStorageIds],
        ...(verifiedPortalZip ? { verifiedPortalZip } : {}),
      };
    } catch (error) {
      await Promise.allSettled([...requestStorageIds].map((id) => ctx.storage.delete(id)));
      throw error;
    }
  },
});

export const prepareClawPackInternal = internalAction({
  args: {
    artifactStorageId: v.id("_storage"),
    metadataJson: v.string(),
  },
  returns: v.object({
    payloadJson: v.string(),
    requestStorageIds: v.array(v.id("_storage")),
  }),
  handler: async (ctx, { artifactStorageId, metadataJson }) => {
    const requestStorageIds = new Set<Id<"_storage">>();
    try {
      const metadata = parseArk(
        PackagePublishMetadataSchema,
        JSON.parse(metadataJson),
        "Package publish payload",
      );
      const bytes = await readStoredPackageTarball(ctx, artifactStorageId);
      const parsed = await parseClawPack(bytes);
      assertClawPackPublicationIdentity(metadata, parsed);
      const payload = await buildPackagePublishRequestFromClawPack(
        ctx,
        metadata,
        parsed,
        bytes,
        artifactStorageId,
        requestStorageIds,
      );
      return { payloadJson: JSON.stringify(payload), requestStorageIds: [...requestStorageIds] };
    } catch (error) {
      // The original staged archive remains available; only extracted blobs are ours.
      await Promise.allSettled([...requestStorageIds].map((id) => ctx.storage.delete(id)));
      throw error;
    }
  },
});

export const readTemplateScriptsInternal = internalAction({
  args: {
    binding: templateDisplayBindingValidator,
    manifestPath: v.string(),
    manifestSha256: v.string(),
    files: v.array(v.object({ path: v.string(), sha256: v.string() })),
  },
  returns: v.union(v.null(), v.array(v.string())),
  handler: async (
    ctx,
    { binding, manifestPath, manifestSha256, files },
  ): Promise<string[] | null> => {
    try {
      const bytes = await readStoredPackageTarball(ctx, binding.storageId);
      if (bytes.byteLength !== binding.size) return null;
      const pack = await parseClawPack(bytes, { expected: binding });
      const checked = await verifiedTemplatePackage(pack, binding);
      const entries = new Map(pack.entries.map((entry) => [entry.path, entry]));
      const manifest = entries.get(manifestPath);
      if (
        !manifest ||
        checked.manifestPath !== manifestPath ||
        (await sha256Hex(manifest.bytes)) !== manifestSha256
      )
        return null;
      const { scriptDestination, isBundledSource } = templateScriptLayout(
        checked.manifest,
        manifestPath,
      );
      const occupied = templateSkillFileLookup(
        [...entries.keys()],
        checked.bundledSources.filter((item) => item.kind === "skill"),
      );
      if ((pack.scriptDirectories?.length ?? 0) > MAX_TEMPLATE_DIRECTORY_ENTRIES) return [];
      const directories = new Set<string>();
      const inventory = [];
      const eligible = new Set<string>();
      const limit = MAX_TEMPLATE_DIRECTORY_DEPTH + 1;
      for (const dir of pack.scriptDirectories ?? []) {
        directories.add(dir.split("/", limit).join("/"));
      }
      for (const entry of pack.entries) {
        if (!isTemplateDirectoryFile(entry.path, "template-scripts/")) continue;
        const parts = entry.path.split("/");
        if (parts.length > limit) {
          directories.add(parts.slice(0, limit).join("/"));
          continue;
        }
        const path = entry.path.slice("template-scripts/".length);
        const content = entry.bytes;
        const script =
          !isBundledSource(entry.path) &&
          !parts.some((part) => part.startsWith(".")) &&
          content.length <= MAX_TEMPLATE_FILE_BYTES &&
          hasTemplateScriptMarker(path, content[0] === 35 && content[1] === 33, entry.executable) &&
          !content.includes(0) &&
          decodeUtf8Text(content) !== null;
        if (script) eligible.add(entry.path);
        inventory.push({ path: entry.path, size: script ? content.length : 0 });
      }
      try {
        validateTemplateScriptDirectory(inventory, [...directories]);
      } catch {
        return [];
      }
      const scripts: string[] = [];
      for (const file of files) {
        const entry = entries.get(file.path);
        if (!entry || (await sha256Hex(entry.bytes)) !== file.sha256) return null;
        if (!eligible.has(file.path)) continue;
        const path = scriptDestination(file.path);
        if (path && !occupied(path)) scripts.push(path);
      }
      return scripts;
    } catch {
      return null;
    }
  },
});
