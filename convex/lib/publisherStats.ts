import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { hasNoPublishedPackageVersions } from "./packageReleaseVisibility";
import { isPublicSkillDoc } from "./skillSafety";
import { readCanonicalStat } from "./skillStats";

const MAX_BOUNDED_SKILL_METRICS_SCAN = 500;

export type PublisherStatsContribution = {
  publishedSkills: number;
  publishedPackages: number;
  totalInstalls: number;
  totalDownloads: number;
  totalStars: number;
  skillTotalInstalls: number;
  skillTotalDownloads: number;
  skillTotalStars: number;
};

export type PublisherSkillMetrics = {
  publishedSkills: number;
  totalInstalls: number;
  totalDownloads: number;
  totalStars: number;
};

export function emptyPublisherStatsContribution(): PublisherStatsContribution {
  return {
    publishedSkills: 0,
    publishedPackages: 0,
    totalInstalls: 0,
    totalDownloads: 0,
    totalStars: 0,
    skillTotalInstalls: 0,
    skillTotalDownloads: 0,
    skillTotalStars: 0,
  };
}

export function getSkillPublisherContribution(skill: Doc<"skills">): PublisherStatsContribution {
  if (!isPublicSkillDoc(skill)) return emptyPublisherStatsContribution();
  const totalInstalls = readCanonicalStat(skill, "installsAllTime");
  const totalDownloads = readCanonicalStat(skill, "downloads");
  const totalStars = readCanonicalStat(skill, "stars");
  return {
    publishedSkills: 1,
    publishedPackages: 0,
    totalInstalls,
    totalDownloads,
    totalStars,
    skillTotalInstalls: totalInstalls,
    skillTotalDownloads: totalDownloads,
    skillTotalStars: totalStars,
  };
}

export async function computeBoundedPublisherSkillMetrics(
  ctx: Pick<QueryCtx | MutationCtx, "db">,
  publisherId: Id<"publishers">,
): Promise<PublisherSkillMetrics | null> {
  const skills = await ctx.db
    .query("skills")
    .withIndex("by_owner_publisher_active_updated", (q) =>
      q.eq("ownerPublisherId", publisherId).eq("softDeletedAt", undefined),
    )
    .take(MAX_BOUNDED_SKILL_METRICS_SCAN + 1);
  if (skills.length > MAX_BOUNDED_SKILL_METRICS_SCAN) return null;

  return skills.map(getSkillPublisherContribution).reduce(
    (total, contribution) => ({
      publishedSkills: total.publishedSkills + contribution.publishedSkills,
      totalInstalls: total.totalInstalls + contribution.skillTotalInstalls,
      totalDownloads: total.totalDownloads + contribution.skillTotalDownloads,
      totalStars: total.totalStars + contribution.skillTotalStars,
    }),
    { publishedSkills: 0, totalInstalls: 0, totalDownloads: 0, totalStars: 0 },
  );
}

export function getPackagePublisherContribution(pkg: Doc<"packages">): PublisherStatsContribution {
  if (pkg.softDeletedAt || hasNoPublishedPackageVersions(pkg)) {
    return emptyPublisherStatsContribution();
  }
  return {
    publishedSkills: 0,
    // The canonical listing represents its aliases; each row still owns its usage.
    publishedPackages: pkg.consolidatedInto ? 0 : 1,
    totalInstalls: pkg.stats.installs,
    totalDownloads: pkg.stats.downloads,
    totalStars: pkg.stats.stars,
    skillTotalInstalls: 0,
    skillTotalDownloads: 0,
    skillTotalStars: 0,
  };
}

type PublisherWithBaseStats = Doc<"publishers"> & {
  publishedSkills: number;
  publishedPackages: number;
  totalInstalls: number;
  totalDownloads: number;
  totalStars: number;
};

type PublisherWithSkillTotalStats = Doc<"publishers"> & {
  skillTotalInstalls: number;
  skillTotalDownloads: number;
  skillTotalStars: number;
};

export function publisherHasBaseStats(
  publisher: Doc<"publishers">,
): publisher is PublisherWithBaseStats {
  return (
    typeof publisher.publishedSkills === "number" &&
    typeof publisher.publishedPackages === "number" &&
    typeof publisher.totalInstalls === "number" &&
    typeof publisher.totalDownloads === "number" &&
    typeof publisher.totalStars === "number"
  );
}

function publisherHasSkillTotalStats(
  publisher: Doc<"publishers">,
): publisher is PublisherWithSkillTotalStats {
  return (
    typeof publisher.skillTotalInstalls === "number" &&
    typeof publisher.skillTotalDownloads === "number" &&
    typeof publisher.skillTotalStars === "number"
  );
}

export async function recomputePublisherStats(
  ctx: Pick<MutationCtx, "db">,
  publisherId: Id<"publishers">,
): Promise<PublisherStatsContribution> {
  const [skills, packages] = await Promise.all([
    ctx.db
      .query("skills")
      .withIndex("by_owner_publisher_active_updated", (q) =>
        q.eq("ownerPublisherId", publisherId).eq("softDeletedAt", undefined),
      )
      .collect(),
    ctx.db
      .query("packages")
      .withIndex("by_owner_publisher_active_updated", (q) =>
        q.eq("ownerPublisherId", publisherId).eq("softDeletedAt", undefined),
      )
      .collect(),
  ]);
  return [
    ...skills.map(getSkillPublisherContribution),
    ...packages.map(getPackagePublisherContribution),
  ].reduce(
    (total, contribution) => ({
      publishedSkills: total.publishedSkills + contribution.publishedSkills,
      publishedPackages: total.publishedPackages + contribution.publishedPackages,
      totalInstalls: total.totalInstalls + contribution.totalInstalls,
      totalDownloads: total.totalDownloads + contribution.totalDownloads,
      totalStars: total.totalStars + contribution.totalStars,
      skillTotalInstalls: total.skillTotalInstalls + contribution.skillTotalInstalls,
      skillTotalDownloads: total.skillTotalDownloads + contribution.skillTotalDownloads,
      skillTotalStars: total.skillTotalStars + contribution.skillTotalStars,
    }),
    emptyPublisherStatsContribution(),
  );
}

export function isZeroPublisherStatsContribution(delta: PublisherStatsContribution) {
  return (
    delta.publishedSkills === 0 &&
    delta.publishedPackages === 0 &&
    delta.totalInstalls === 0 &&
    delta.totalDownloads === 0 &&
    delta.totalStars === 0 &&
    delta.skillTotalInstalls === 0 &&
    delta.skillTotalDownloads === 0 &&
    delta.skillTotalStars === 0
  );
}

async function patchPublisherStats(
  ctx: Pick<MutationCtx, "db">,
  publisherId: Id<"publishers">,
  delta: PublisherStatsContribution,
) {
  if (isZeroPublisherStatsContribution(delta)) return;

  const publisher = await ctx.db.get(publisherId);
  if (!publisher) return;

  if (!publisherHasBaseStats(publisher)) {
    await ctx.db.patch(publisherId, await recomputePublisherStats(ctx, publisherId));
    return;
  }

  const patch: Partial<Doc<"publishers">> = {
    publishedSkills: Math.max(0, publisher.publishedSkills + delta.publishedSkills),
    publishedPackages: Math.max(0, publisher.publishedPackages + delta.publishedPackages),
    totalInstalls: Math.max(0, publisher.totalInstalls + delta.totalInstalls),
    totalDownloads: Math.max(0, publisher.totalDownloads + delta.totalDownloads),
    totalStars: Math.max(0, publisher.totalStars + delta.totalStars),
  };
  if (publisherHasSkillTotalStats(publisher)) {
    patch.skillTotalInstalls = Math.max(0, publisher.skillTotalInstalls + delta.skillTotalInstalls);
    patch.skillTotalDownloads = Math.max(
      0,
      publisher.skillTotalDownloads + delta.skillTotalDownloads,
    );
    patch.skillTotalStars = Math.max(0, publisher.skillTotalStars + delta.skillTotalStars);
  }
  await ctx.db.patch(publisherId, patch);
}

function diffPublisherStats(
  next: PublisherStatsContribution | null,
  previous: PublisherStatsContribution | null,
): PublisherStatsContribution {
  return {
    publishedSkills: (next?.publishedSkills ?? 0) - (previous?.publishedSkills ?? 0),
    publishedPackages: (next?.publishedPackages ?? 0) - (previous?.publishedPackages ?? 0),
    totalInstalls: (next?.totalInstalls ?? 0) - (previous?.totalInstalls ?? 0),
    totalDownloads: (next?.totalDownloads ?? 0) - (previous?.totalDownloads ?? 0),
    totalStars: (next?.totalStars ?? 0) - (previous?.totalStars ?? 0),
    skillTotalInstalls: (next?.skillTotalInstalls ?? 0) - (previous?.skillTotalInstalls ?? 0),
    skillTotalDownloads: (next?.skillTotalDownloads ?? 0) - (previous?.skillTotalDownloads ?? 0),
    skillTotalStars: (next?.skillTotalStars ?? 0) - (previous?.skillTotalStars ?? 0),
  };
}

async function adjustPublisherStats<T extends { ownerPublisherId?: Id<"publishers"> }>(
  ctx: Pick<MutationCtx, "db">,
  previous: T | null | undefined,
  next: T | null | undefined,
  getContribution: (value: T) => PublisherStatsContribution,
) {
  if (!previous && !next) return;

  const previousPublisherId = previous?.ownerPublisherId ?? null;
  const nextPublisherId = next?.ownerPublisherId ?? null;
  const previousContribution = previous ? getContribution(previous) : null;
  const nextContribution = next ? getContribution(next) : null;

  if (previousPublisherId && previousPublisherId === nextPublisherId) {
    await patchPublisherStats(ctx, previousPublisherId, {
      ...diffPublisherStats(nextContribution, previousContribution),
    });
    return;
  }

  if (previousPublisherId) {
    await patchPublisherStats(
      ctx,
      previousPublisherId,
      diffPublisherStats(null, previousContribution),
    );
  }
  if (nextPublisherId) {
    await patchPublisherStats(ctx, nextPublisherId, diffPublisherStats(nextContribution, null));
  }
}

function publishedPackageCount(contribution: PublisherStatsContribution | null) {
  return contribution?.publishedPackages ?? 0;
}

async function recomputeAndPatchPublisherStats(
  ctx: Pick<MutationCtx, "db">,
  publisherId: Id<"publishers">,
) {
  const publisher = await ctx.db.get(publisherId);
  if (!publisher) return;
  // A staged parent used to increment publishedPackages. Adding one again when
  // its first release publishes would store two packages. Read the rows.
  // Losing a published package still uses its delta; it cannot double-count a parent.
  await ctx.db.patch(publisherId, await recomputePublisherStats(ctx, publisherId));
}

export async function adjustPublisherStatsForSkillChange(
  ctx: Pick<MutationCtx, "db">,
  previousSkill: Doc<"skills"> | null | undefined,
  nextSkill: Doc<"skills"> | null | undefined,
) {
  return await adjustPublisherStats(ctx, previousSkill, nextSkill, getSkillPublisherContribution);
}

export async function adjustPublisherStatsForPackageChange(
  ctx: Pick<MutationCtx, "db">,
  previousPackage: Doc<"packages"> | null | undefined,
  nextPackage: Doc<"packages"> | null | undefined,
) {
  if (!previousPackage && !nextPackage) return;

  const previousPublisherId = previousPackage?.ownerPublisherId ?? null;
  const nextPublisherId = nextPackage?.ownerPublisherId ?? null;
  const previousCount = publishedPackageCount(
    previousPackage ? getPackagePublisherContribution(previousPackage) : null,
  );
  const nextCount = publishedPackageCount(
    nextPackage ? getPackagePublisherContribution(nextPackage) : null,
  );

  // Restoring an alias reverses a known count delta; unlike a legacy staged
  // parent, it cannot already be counted as a listing.
  if (
    previousPublisherId &&
    previousPublisherId === nextPublisherId &&
    !previousPackage?.consolidatedInto &&
    previousCount < nextCount
  ) {
    await recomputeAndPatchPublisherStats(ctx, previousPublisherId);
    return;
  }

  return await adjustPublisherStats(
    ctx,
    previousPackage,
    nextPackage,
    getPackagePublisherContribution,
  );
}
