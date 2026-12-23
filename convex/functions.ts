import { pluginCapabilitiesFromContracts } from "clawhub-schema/pluginCapabilities";
import { customCtx, customMutation } from "convex-helpers/server/customFunctions";
import { Triggers, type Change } from "convex-helpers/server/triggers";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import {
  mutation as rawMutation,
  internalMutation as rawInternalMutation,
  query,
  internalQuery,
  action,
  internalAction,
  httpAction,
} from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import { comparePackageReleaseOrder } from "./lib/packageReleaseFamily";
import { isPublishedPackageRelease } from "./lib/packageReleaseVisibility";
import { deletePackageSearchDigests, upsertPackageSearchDigest } from "./lib/packageSearchDigest";
import { extractPackageDigestFields } from "./lib/packageSearchDigestProjection";
import { isPackageBlockedFromPublic, resolvePackageReleaseScanStatus } from "./lib/packageSecurity";
import { recordPublishAttemptTerminalOutcome } from "./lib/publicationOutcomes";
import { getOwnerPublisher } from "./lib/publishers";
import {
  adjustPublisherStatsForPackageChange,
  adjustPublisherStatsForSkillChange,
} from "./lib/publisherStats";
import { assertRankingMetricWritesAllowed } from "./lib/rankingMetricsImportLock";
import { deleteSkillSearchDigests, syncSkillSearchDigestForSkill } from "./lib/skillSearchDigest";
import { syncTemplateRankProjection } from "./lib/templateRankProjection";

const triggers = new Triggers<DataModel>();

function isMissingTableError(error: unknown, table: string) {
  return (
    error instanceof Error &&
    new RegExp(`unexpected (query )?table:? ${table}`, "i").test(error.message)
  );
}

type PackageDigestSyncCtx = Pick<MutationCtx, "db">;
type OwnerPublisherDigestScheduleCtx = Pick<Partial<MutationCtx>, "scheduler">;
const OWNER_PUBLISHER_DIGEST_PAGE_SIZE = 100;
type LatestPackageRelease = Pick<
  Doc<"packageReleases">,
  | "_id"
  | "createdAt"
  | "version"
  | "changelog"
  | "summary"
  | "icon"
  | "compatibility"
  | "verification"
  | "distTags"
  | "pluginManifestSummary"
> & {
  scanStatus?: Doc<"packages">["scanStatus"];
};

function toPackageLatestVersionSummary(
  release: LatestPackageRelease | null,
): Doc<"packages">["latestVersionSummary"] {
  if (!release) return undefined;
  return {
    version: release.version,
    createdAt: release.createdAt,
    changelog: release.changelog,
    icon: release.icon,
    compatibility: release.compatibility,
    verification: release.verification,
  };
}

async function getPreferredFallbackPackageRelease(
  ctx: PackageDigestSyncCtx,
  packageId: Id<"packages">,
  family: Doc<"packages">["family"],
): Promise<LatestPackageRelease | null> {
  let cursor: string | null = null;
  let best: LatestPackageRelease | null = null;
  while (true) {
    const page = await ctx.db
      .query("packageReleases")
      .withIndex("by_package_active_created", (q) =>
        q.eq("packageId", packageId).eq("softDeletedAt", undefined),
      )
      .order("desc")
      .paginate({ cursor, numItems: 100 });
    for (const release of page.page) {
      if (!isPublishedPackageRelease(release, packageId)) continue;
      const candidate: LatestPackageRelease = {
        _id: release._id,
        createdAt: release.createdAt,
        version: release.version,
        changelog: release.changelog,
        summary: release.summary,
        icon: release.icon,
        compatibility: release.compatibility,
        verification: release.verification,
        scanStatus: release.verification?.scanStatus,
        distTags: release.distTags,
        pluginManifestSummary: release.pluginManifestSummary,
      };
      if (!best || comparePackageReleaseOrder(family, candidate, best) > 0) best = candidate;
    }
    if (page.isDone) return best;
    cursor = page.continueCursor;
  }
}

async function syncPackageSearchDigest(
  ctx: PackageDigestSyncCtx,
  pkg: Doc<"packages"> | null | undefined,
) {
  if (!pkg) return;
  const latestRelease = pkg.latestReleaseId ? await ctx.db.get(pkg.latestReleaseId) : null;
  const fields = extractPackageDigestFields(pkg);
  const owner = await getOwnerPublisher(ctx, {
    ownerPublisherId: pkg.ownerPublisherId,
    ownerUserId: pkg.ownerUserId,
  });
  await upsertPackageSearchDigest(ctx, {
    ...fields,
    capabilitySlugs:
      (pkg.family === "code-plugin" || pkg.family === "bundle-plugin") &&
      isPublishedPackageRelease(latestRelease, pkg._id)
        ? pluginCapabilitiesFromContracts(
            latestRelease.pluginManifestSummary?.contracts ??
              latestRelease.extractedPluginManifest?.contracts,
          )
        : undefined,
    latestVersion:
      latestRelease && !latestRelease.softDeletedAt ? latestRelease.version : undefined,
    ownerHandle: owner?.handle ?? "",
    ownerKind: owner?.kind,
  });
  await syncTemplateRankProjection(ctx, pkg, latestRelease);
}

export async function syncPackageSearchDigestForPackageId(
  ctx: PackageDigestSyncCtx,
  packageId: Id<"packages"> | null | undefined,
) {
  if (!packageId) return;
  const pkg = await ctx.db.get(packageId);
  if (!pkg) return;
  await syncPackageSearchDigest(ctx, pkg);
}

export async function syncPackageSearchDigestsForOwnerUserId(
  ctx: PackageDigestSyncCtx & OwnerPublisherDigestScheduleCtx,
  ownerUserId: Id<"users"> | null | undefined,
  cursor: string | null = null,
) {
  if (!ownerUserId) return;
  try {
    const page = await ctx.db
      .query("packages")
      .withIndex("by_owner", (q) => q.eq("ownerUserId", ownerUserId))
      .paginate({ cursor, numItems: OWNER_PUBLISHER_DIGEST_PAGE_SIZE });
    for (const pkg of page.page) {
      await syncPackageSearchDigest(ctx, pkg);
    }
    if (!page.isDone && ctx.scheduler && page.continueCursor) {
      await ctx.scheduler.runAfter(
        0,
        internal.functions.syncPackageSearchDigestsForOwnerUserIdInternal,
        {
          ownerUserId,
          cursor: page.continueCursor,
        },
      );
    }
  } catch (error) {
    if (isMissingTableError(error, "packages")) return;
    throw error;
  }
}

export async function syncPackageSearchDigestsForOwnerPublisherId(
  ctx: PackageDigestSyncCtx & OwnerPublisherDigestScheduleCtx,
  ownerPublisherId: Id<"publishers"> | null | undefined,
  cursor: string | null = null,
) {
  if (!ownerPublisherId) return;
  try {
    const page = await ctx.db
      .query("packages")
      .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", ownerPublisherId))
      .paginate({ cursor, numItems: OWNER_PUBLISHER_DIGEST_PAGE_SIZE });
    for (const pkg of page.page) {
      await syncPackageSearchDigest(ctx, pkg);
    }
    if (!page.isDone && ctx.scheduler && page.continueCursor) {
      await ctx.scheduler.runAfter(
        0,
        internal.functions.syncPackageSearchDigestsForOwnerPublisherIdInternal,
        { ownerPublisherId, cursor: page.continueCursor },
      );
    }
  } catch (error) {
    if (isMissingTableError(error, "packages")) return;
    throw error;
  }
}

export async function syncSkillSearchDigestsForOwnerPublisherId(
  ctx: PackageDigestSyncCtx & OwnerPublisherDigestScheduleCtx,
  ownerPublisherId: Id<"publishers"> | null | undefined,
  cursor: string | null = null,
) {
  if (!ownerPublisherId) return;
  try {
    const page = await ctx.db
      .query("skills")
      .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", ownerPublisherId))
      .paginate({ cursor, numItems: OWNER_PUBLISHER_DIGEST_PAGE_SIZE });
    for (const skill of page.page) {
      await syncSkillSearchDigestForSkill(ctx, skill);
    }
    if (!page.isDone && ctx.scheduler && page.continueCursor) {
      await ctx.scheduler.runAfter(
        0,
        internal.functions.syncSkillSearchDigestsForOwnerPublisherIdInternal,
        { ownerPublisherId, cursor: page.continueCursor },
      );
    }
  } catch (error) {
    if (isMissingTableError(error, "skills")) return;
    throw error;
  }
}

export async function scheduleOwnerPublisherDigestSync(
  ctx: OwnerPublisherDigestScheduleCtx,
  ownerPublisherId: Id<"publishers"> | null | undefined,
) {
  if (!ownerPublisherId || !ctx.scheduler) return;
  await ctx.scheduler.runAfter(
    0,
    internal.functions.syncPackageSearchDigestsForOwnerPublisherIdInternal,
    { ownerPublisherId },
  );
  await ctx.scheduler.runAfter(
    0,
    internal.functions.syncSkillSearchDigestsForOwnerPublisherIdInternal,
    { ownerPublisherId },
  );
}

export async function scheduleOwnerUserPackageDigestSync(
  ctx: OwnerPublisherDigestScheduleCtx,
  ownerUserId: Id<"users"> | null | undefined,
) {
  if (!ownerUserId || !ctx.scheduler) return;
  await ctx.scheduler.runAfter(
    0,
    internal.functions.syncPackageSearchDigestsForOwnerUserIdInternal,
    {
      ownerUserId,
    },
  );
}

export function shouldScheduleOwnerUserPackageDigestSyncForUserChange(
  change: Change<DataModel, "users">,
) {
  if (change.operation === "delete") return true;
  if (
    change.operation === "update" &&
    change.oldDoc.handle === change.newDoc.handle &&
    change.oldDoc.deletedAt === change.newDoc.deletedAt &&
    change.oldDoc.deactivatedAt === change.newDoc.deactivatedAt
  ) {
    return false;
  }
  if (change.operation === "update" && (change.newDoc.deletedAt || change.newDoc.deactivatedAt)) {
    return false;
  }
  return true;
}

export function shouldScheduleOwnerPublisherDigestSyncForPublisherChange(
  change: Change<DataModel, "publishers">,
) {
  if (change.operation === "delete") return true;
  if (
    change.operation === "update" &&
    change.oldDoc.handle === change.newDoc.handle &&
    change.oldDoc.kind === change.newDoc.kind &&
    change.oldDoc.displayName === change.newDoc.displayName &&
    change.oldDoc.image === change.newDoc.image &&
    change.oldDoc.deletedAt === change.newDoc.deletedAt &&
    change.oldDoc.deactivatedAt === change.newDoc.deactivatedAt
  ) {
    return false;
  }
  if (change.operation === "update" && (change.newDoc.deletedAt || change.newDoc.deactivatedAt)) {
    return false;
  }
  return true;
}

export const syncPackageSearchDigestsForOwnerUserIdInternal = rawInternalMutation({
  args: {
    ownerUserId: v.id("users"),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    await syncPackageSearchDigestsForOwnerUserId(ctx, args.ownerUserId, args.cursor ?? null);
  },
});

export const syncPackageSearchDigestsForOwnerPublisherIdInternal = rawInternalMutation({
  args: {
    ownerPublisherId: v.id("publishers"),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    await syncPackageSearchDigestsForOwnerPublisherId(
      ctx,
      args.ownerPublisherId,
      args.cursor ?? null,
    );
  },
});

export const syncSkillSearchDigestsForOwnerPublisherIdInternal = rawInternalMutation({
  args: {
    ownerPublisherId: v.id("publishers"),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    await syncSkillSearchDigestsForOwnerPublisherId(
      ctx,
      args.ownerPublisherId,
      args.cursor ?? null,
    );
  },
});

export async function repointPackageLatestRelease(
  ctx: PackageDigestSyncCtx,
  packageId: Id<"packages"> | null | undefined,
  affectedReleaseId: Id<"packageReleases"> | null | undefined,
) {
  if (!packageId || !affectedReleaseId) return;
  const pkg = await ctx.db.get(packageId);
  if (!pkg) return;
  if (pkg.softDeletedAt) return;

  const nextTags = Object.fromEntries(
    Object.entries(pkg.tags).filter(([, releaseId]) => releaseId !== affectedReleaseId),
  ) as Doc<"packages">["tags"];
  const latestPointerAffected =
    pkg.latestReleaseId === affectedReleaseId || pkg.tags.latest === affectedReleaseId;

  if (!latestPointerAffected && Object.keys(nextTags).length === Object.keys(pkg.tags).length) {
    return;
  }

  const nextLatest = latestPointerAffected
    ? await getPreferredFallbackPackageRelease(ctx, packageId, pkg.family)
    : null;
  if (latestPointerAffected && nextLatest && !(nextLatest.distTags ?? []).includes("latest")) {
    await ctx.db.patch(nextLatest._id, {
      distTags: [...(nextLatest.distTags ?? []), "latest"],
    });
  }

  const patch: Partial<Doc<"packages">> = {
    tags: latestPointerAffected && nextLatest ? { ...nextTags, latest: nextLatest._id } : nextTags,
    updatedAt: Date.now(),
  };
  if (latestPointerAffected) {
    patch.latestReleaseId = nextLatest?._id;
    patch.latestVersionSummary = toPackageLatestVersionSummary(nextLatest);
    patch.summary = nextLatest?.summary;
    if (pkg.family === "code-plugin" || pkg.family === "bundle-plugin") {
      // Discovery must follow the surviving release, including unknown historical categories.
      patch.categories = nextLatest?.pluginManifestSummary?.categories;
    }
    patch.icon = nextLatest?.icon;
    patch.compatibility = nextLatest?.compatibility;
    patch.verification = nextLatest?.verification;
    patch.scanStatus = nextLatest?.scanStatus;
  }
  await ctx.db.patch(pkg._id, patch);
  await syncPackageSearchDigest(ctx, { ...pkg, ...patch });
}

triggers.register("skills", async (ctx, change) => {
  assertRankingMetricWritesAllowed();
  await adjustPublisherStatsForSkillChange(
    ctx,
    change.operation === "insert" ? null : change.oldDoc,
    change.operation === "delete" ? null : change.newDoc,
  );
  if (change.operation === "delete") {
    await deleteSkillSearchDigests(ctx, change.id);
  } else {
    await syncSkillSearchDigestForSkill(ctx, change.newDoc);
  }
});

triggers.register("skillVersions", async (ctx, change) => {
  if (change.operation === "insert") return;
  if (
    change.operation === "update" &&
    change.oldDoc.softDeletedAt === change.newDoc.softDeletedAt &&
    change.oldDoc.ownerDeletedAt === change.newDoc.ownerDeletedAt &&
    change.oldDoc.publicationStatus === change.newDoc.publicationStatus &&
    (change.oldDoc.llmAnalysis?.verdict ?? change.oldDoc.llmAnalysis?.status) ===
      (change.newDoc.llmAnalysis?.verdict ?? change.newDoc.llmAnalysis?.status)
  ) {
    return;
  }
  const skillId = change.operation === "delete" ? change.oldDoc.skillId : change.newDoc.skillId;
  await syncSkillSearchDigestForSkill(ctx, await ctx.db.get(skillId));
});

triggers.register("packages", async (ctx, change) => {
  assertRankingMetricWritesAllowed();
  await adjustPublisherStatsForPackageChange(
    ctx,
    change.operation === "insert" ? null : change.oldDoc,
    change.operation === "delete" ? null : change.newDoc,
  );
  if (change.operation === "delete") {
    await deletePackageSearchDigests(ctx, change.id);
    return;
  }

  await syncPackageSearchDigest(ctx, change.newDoc);
});

triggers.register("packageBadges", async (ctx, change) => {
  const ids = new Set(
    [change.oldDoc, change.newDoc]
      .filter((row) => row?.kind === "highlighted")
      .map((row) => row!.packageId),
  );
  for (const id of ids) {
    const pkg = await ctx.db.get(id);
    if (pkg?.family === "claw") await syncPackageSearchDigest(ctx, pkg);
  }
});

triggers.register("packageReleases", async (ctx, change) => {
  if (change.operation === "insert") return;
  if (change.operation === "delete") {
    const snapshot = await ctx.db
      .query("templateDisplaySnapshots")
      .withIndex("by_release", (q) => q.eq("releaseId", change.id))
      .unique();
    if (snapshot) await ctx.db.delete(snapshot._id);
  }
  if (
    change.operation === "update" &&
    change.oldDoc.softDeletedAt === change.newDoc.softDeletedAt
  ) {
    const before =
      isPublishedPackageRelease(change.oldDoc) &&
      !isPackageBlockedFromPublic(resolvePackageReleaseScanStatus(change.oldDoc));
    const after =
      isPublishedPackageRelease(change.newDoc) &&
      !isPackageBlockedFromPublic(resolvePackageReleaseScanStatus(change.newDoc));
    const contractsChanged =
      JSON.stringify(
        change.oldDoc.pluginManifestSummary?.contracts ??
          change.oldDoc.extractedPluginManifest?.contracts,
      ) !==
      JSON.stringify(
        change.newDoc.pluginManifestSummary?.contracts ??
          change.newDoc.extractedPluginManifest?.contracts,
      );
    if (
      before !== after ||
      contractsChanged ||
      change.oldDoc.packageId !== change.newDoc.packageId
    ) {
      for (const id of new Set([change.oldDoc.packageId, change.newDoc.packageId])) {
        const pkg = await ctx.db.get(id);
        if (pkg?.latestReleaseId === change.id) await syncPackageSearchDigest(ctx, pkg);
      }
    }
    return;
  }
  const packageId =
    change.operation === "delete" ? change.oldDoc.packageId : change.newDoc.packageId;
  const affectedReleaseId = change.operation === "delete" ? change.oldDoc._id : change.newDoc._id;
  if (change.operation === "delete" || change.newDoc.softDeletedAt) {
    await repointPackageLatestRelease(ctx, packageId, affectedReleaseId);
    return;
  }
  await syncPackageSearchDigestForPackageId(ctx, packageId);
});

triggers.register("users", async (ctx, change) => {
  assertRankingMetricWritesAllowed();
  if (!shouldScheduleOwnerUserPackageDigestSyncForUserChange(change)) return;
  const ownerUserId = change.operation === "delete" ? change.id : change.newDoc._id;
  await scheduleOwnerUserPackageDigestSync(ctx, ownerUserId);
});

triggers.register("publishers", async (ctx, change) => {
  assertRankingMetricWritesAllowed();
  if (!shouldScheduleOwnerPublisherDigestSyncForPublisherChange(change)) return;
  const ownerPublisherId = change.operation === "delete" ? change.id : change.newDoc._id;
  await scheduleOwnerPublisherDigestSync(ctx, ownerPublisherId);
});

// Every terminal publish-attempt transition, whichever mutation makes it, is
// counted in the same transaction. See specs/publication-outcome-alerts.md.
triggers.register("publishAttempts", async (ctx, change) => {
  await recordPublishAttemptTerminalOutcome(ctx, change);
});

triggers.register("skillDailyStats", async () => {
  assertRankingMetricWritesAllowed();
});

triggers.register("packageDailyStats", async () => {
  assertRankingMetricWritesAllowed();
});

export const mutation = customMutation(rawMutation, customCtx(triggers.wrapDB));
export const internalMutation = customMutation(rawInternalMutation, customCtx(triggers.wrapDB));
export { query, internalQuery, action, internalAction, httpAction };
