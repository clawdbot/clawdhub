import { getPackageScopeOwnerMismatch } from "clawhub-schema/packageNames";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { createPackageListReadCache, hasOfficialPluginClaim } from "./packageCatalogRead";
import {
  hasNoPublishedPackageVersions,
  isPublishedPackageRelease,
} from "./packageReleaseVisibility";
import { isPackageBlockedFromPublic, resolvePublicPackageScanStatus } from "./packageSecurity";
import {
  derivePersonalPublisherHandle,
  getPersonalPublisherForUser,
  isPublisherActive,
} from "./publishers";

// Badge checks must use a live registry identity, not a synthesized personal publisher.
export async function pluginOwnerHandle(ctx: Pick<QueryCtx, "db">, pkg: Doc<"packages">) {
  let publisher = pkg.ownerPublisherId ? await ctx.db.get(pkg.ownerPublisherId) : null;
  if (pkg.ownerPublisherId && !isPublisherActive(publisher)) return null;
  if (!pkg.ownerPublisherId || publisher?.kind === "user") {
    const user = await ctx.db.get(publisher?.linkedUserId ?? pkg.ownerUserId);
    if (!user || user.deletedAt !== undefined || user.deactivatedAt !== undefined) return null;
    if (!pkg.ownerPublisherId) {
      publisher = user.personalPublisherId
        ? await ctx.db.get(user.personalPublisherId)
        : await getPersonalPublisherForUser(ctx, user._id);
      if (!publisher && !user.personalPublisherId) {
        return derivePersonalPublisherHandle(user);
      }
    }
  }
  if (!publisher || !isPublisherActive(publisher)) return null;
  return publisher.handle;
}

async function officialShortlinkTarget(
  ctx: QueryCtx,
  pkg: Doc<"packages">,
  cache: ReturnType<typeof createPackageListReadCache>,
) {
  if (
    (pkg.family !== "code-plugin" && pkg.family !== "bundle-plugin") ||
    (pkg.consolidatedInto &&
      (await ctx.db.get(pkg.consolidatedInto))?.runtimeId === pkg.runtimeId) ||
    pkg.channel === "private" ||
    pkg.softDeletedAt !== undefined ||
    hasNoPublishedPackageVersions(pkg) ||
    !(await hasOfficialPluginClaim(ctx, pkg, cache))
  )
    return null;
  const ownerHandle = await pluginOwnerHandle(ctx, pkg);
  if (!ownerHandle || getPackageScopeOwnerMismatch(pkg.name, ownerHandle)) return null;
  const latest = pkg.latestReleaseId ? await ctx.db.get(pkg.latestReleaseId) : null;
  if (
    (pkg.latestReleaseId && !isPublishedPackageRelease(latest, pkg._id)) ||
    isPackageBlockedFromPublic(resolvePublicPackageScanStatus(pkg, latest))
  )
    return null;
  return { pkg, ownerHandle };
}

// The same runtime ID is legal across community publishers. Never select a
// package by insertion order if pre-existing official claims are ambiguous.
export async function resolveOfficialPluginId(ctx: QueryCtx, runtimeId: string) {
  const cache = createPackageListReadCache();
  const candidates = ctx.db
    .query("packages")
    .withIndex("by_runtime_id", (q) => q.eq("runtimeId", runtimeId));
  let match = null;
  for await (const candidate of candidates) {
    const target = await officialShortlinkTarget(ctx, candidate, cache);
    if (!target) continue;
    if (match) return null;
    match = target;
  }
  return match;
}
