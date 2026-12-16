import { ConvexError, type ObjectType, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { isPublishedPackageRelease } from "./packageReleaseVisibility";
import {
  assertOfficialPluginIdAvailable,
  assertPackageRuntimeIdAvailable,
} from "./packageRuntimeIdentity";
import { isPackageBlockedFromPublic, resolvePublicPackageScanStatus } from "./packageSecurity";
import { isPublisherActive } from "./publishers";
import { computeRecommendationScore, RECOMMENDATION_SCORE_VERSION } from "./recommendationScore";

export const consolidationArgs = {
  owner: v.string(),
  target: v.id("packages"),
  sources: v.array(v.id("packages")),
  rollback: v.optional(v.boolean()),
  dryRun: v.optional(v.boolean()),
  confirm: v.optional(v.string()),
};
type Args = ObjectType<typeof consolidationArgs>;

// A distinct legacy ID needs its own compiled maintenance releases; a second
// stream claiming the canonical ID would make update selection ambiguous.
export async function assertConsolidatedRelease(
  ctx: MutationCtx,
  pkg: Doc<"packages">,
  family: Doc<"packages">["family"],
  runtimeId?: string,
) {
  if (!pkg.consolidatedInto && !pkg.pluginConsolidation) return;
  if (family !== "code-plugin" || !runtimeId || runtimeId !== pkg.runtimeId)
    throw new ConvexError("Release must match the consolidated plugin identity");
  if (!pkg.consolidatedInto) return;
  const target = await ctx.db.get(pkg.consolidatedInto);
  if (
    !target?.pluginConsolidation?.sources.includes(pkg._id) ||
    target.ownerPublisherId !== pkg.ownerPublisherId ||
    target.runtimeId === runtimeId
  )
    throw new ConvexError("Publish to the consolidated plugin instead");
}

async function readListing(ctx: MutationCtx, id: Id<"packages">) {
  const pkg = await ctx.db.get(id);
  if (
    !pkg ||
    !pkg.ownerPublisherId ||
    !pkg.runtimeId ||
    pkg.softDeletedAt !== undefined ||
    pkg.channel === "private" ||
    (pkg.family !== "bundle-plugin" && pkg.family !== "code-plugin")
  )
    throw new ConvexError("Expected a live organization plugin");
  const releases = await ctx.db
    .query("packageReleases")
    .withIndex("by_package", (q) => q.eq("packageId", id))
    .take(33);
  if (releases.length > 32 || releases.some((r) => r.publicationStatus === "pending"))
    throw new ConvexError("Too many releases or pending publication");
  const latest = releases.find((r) => r._id === pkg.latestReleaseId);
  if (
    !isPublishedPackageRelease(latest, id) ||
    isPackageBlockedFromPublic(resolvePublicPackageScanStatus(pkg, latest))
  )
    throw new ConvexError("Expected a visible published latest release");
  return { pkg, latest, releases };
}
export function downloadPatch(pkg: Doc<"packages">, downloads: number, now: number) {
  if (!Number.isSafeInteger(downloads) || downloads < 0)
    throw new ConvexError("Invalid consolidated download count");
  const stats = { ...pkg.stats, downloads };
  return {
    stats,
    recommendedScore: computeRecommendationScore(stats, {
      createdAt: pkg.createdAt,
      updatedAt: pkg.updatedAt,
      now,
    }),
    recommendedScoreVersion: RECOMMENDATION_SCORE_VERSION,
  };
}
export async function consolidateListings(ctx: MutationCtx, args: Args) {
  const ids = [...args.sources].sort();
  if (ids.length < 1 || ids.length > 4 || new Set([args.target, ...ids]).size !== ids.length + 1)
    throw new ConvexError("Select a target and one to four distinct predecessors");
  const { pkg: target, latest, releases } = await readListing(ctx, args.target);
  const owner = target.ownerPublisherId && (await ctx.db.get(target.ownerPublisherId));
  if (
    !owner ||
    owner.kind !== "org" ||
    !isPublisherActive(owner) ||
    owner.handle !== args.owner ||
    target.consolidatedInto
  )
    throw new ConvexError("Target publisher mismatch");
  const sources = await Promise.all(ids.map((id) => readListing(ctx, id)));
  const state = target.pluginConsolidation;
  if (
    state &&
    (state.sources.length !== ids.length || state.sources.some((id, i) => id !== ids[i]))
  )
    throw new ConvexError("Different consolidation already exists");
  for (const { pkg } of sources) {
    if (pkg.family === "bundle-plugin" && pkg.runtimeId !== target.runtimeId)
      throw new ConvexError(
        "A distinct runtime must already have its own code-plugin release line",
      );
    if (
      pkg.ownerPublisherId !== owner._id ||
      pkg.pluginConsolidation ||
      pkg.consolidatedInto !== (state ? target._id : undefined) ||
      (state ? pkg.creditedDownloads === undefined : pkg.creditedDownloads !== undefined)
    )
      throw new ConvexError("Predecessor ownership or consolidation mismatch");
  }
  const rollback = args.rollback === true;
  if (target.family !== (state ? "code-plugin" : "bundle-plugin"))
    throw new ConvexError("Unexpected target plugin family");
  const changed = rollback ? !!state : !state;
  if (
    rollback &&
    state &&
    (latest._id !== state.originalLatest || releases.some((r) => r.pluginFamily === "code-plugin"))
  )
    throw new ConvexError("New releases require a separate rollback review");
  if (!state && releases.some((r) => r.pluginFamily === "code-plugin"))
    throw new ConvexError("Mixed historical families require manual review");
  const credit = sources.reduce(
    (n, { pkg }) => n + (pkg.creditedDownloads ?? pkg.stats.downloads),
    0,
  );
  const downloads =
    target.stats.downloads + sources.reduce((n, { pkg }) => n + pkg.stats.downloads, 0);
  const listings = [{ pkg: target, latest, releases }, ...sources].map(
    ({ pkg, latest: current, releases: versions }) => ({
      id: pkg._id,
      name: pkg.name,
      runtimeId: pkg.runtimeId,
      family: pkg.family,
      latest: current._id,
      downloads: pkg.stats.downloads,
      installs: pkg.stats.installs,
      versions: versions.length,
      credited: pkg.creditedDownloads ?? 0,
    }),
  );
  const material = JSON.stringify([
    owner._id,
    args.owner,
    rollback,
    listings,
    [releases, ...sources.map((source) => source.releases)].map((group) =>
      group.map((r) => [
        r._id,
        r.version,
        r.integritySha256,
        r.pluginFamily,
        r.publicationStatus,
        r.softDeletedAt,
        r.ownerDeletedAt,
      ]),
    ),
  ]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
  const confirm = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("");
  const dryRun = args.dryRun !== false;
  const snapshot = releases.filter((r) => r.pluginFamily === undefined);
  const result = {
    dryRun,
    rollback,
    changed,
    confirm,
    listings,
    downloads,
    isDone: true,
    deleted: 0,
    releaseSnapshots: changed && !rollback ? snapshot.length : 0,
    patched: 0,
  };
  if (!changed || dryRun) return result;
  if (args.confirm !== confirm)
    throw new ConvexError("Preview the current consolidation and confirm its exact digest");
  const now = Date.now();
  if (!rollback) {
    for (const r of snapshot) await ctx.db.patch(r._id, { pluginFamily: "bundle-plugin" });
  }
  for (const { pkg } of sources) {
    await ctx.db.patch(pkg._id, {
      consolidatedInto: rollback ? undefined : target._id,
      creditedDownloads: rollback ? undefined : pkg.stats.downloads,
      ...downloadPatch(pkg, rollback ? pkg.stats.downloads + (pkg.creditedDownloads ?? 0) : 0, now),
    });
  }
  if (!rollback) {
    const next = { ...target, family: "code-plugin" as const };
    await assertOfficialPluginIdAvailable(ctx, next);
    await assertPackageRuntimeIdAvailable(ctx, next);
  }
  await ctx.db.patch(target._id, {
    family: rollback ? "bundle-plugin" : "code-plugin",
    pluginConsolidation: rollback ? undefined : { sources: ids, originalLatest: latest._id },
    ...downloadPatch(target, rollback ? target.stats.downloads - credit : downloads, now),
  });
  return { ...result, patched: 1 + ids.length + result.releaseSnapshots };
}
