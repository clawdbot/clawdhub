import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import type { ActionCtx } from "./_generated/server";
import { action, internalAction, internalQuery } from "./functions";
import { assertModerator, requireUserFromAction } from "./lib/access";
import {
  renderFeaturedEvidence,
  type FeaturedIntelligenceReport,
} from "./lib/featuredIntelligence";
import { collectFeaturedEvidence } from "./lib/featuredIntelligenceRead";
import {
  searchArtifactKind,
  searchInsightSource,
  searchScope,
  type SearchArtifactKind,
  type SearchInsightArgs,
} from "./lib/searchInsights";

const args = {
  artifactKind: searchArtifactKind,
  endDay: v.optional(v.number()),
  source: v.optional(searchInsightSource),
  scope: v.optional(searchScope),
  window: v.optional(v.union(v.literal(7), v.literal(30))),
  limit: v.optional(v.number()),
};

export const get = action({
  args,
  handler: async (ctx, input): Promise<FeaturedIntelligenceReport> => {
    const { user } = await requireUserFromAction(ctx);
    assertModerator(user);
    return readReport(ctx, input);
  },
});

export const getInternal = internalAction({ args, handler: readReport });

// Hermit's weekly v4 contract still expects install-ranked plugin evidence.
export const getWeeklyDigestInternal = internalAction({
  args,
  handler: async (ctx, input): Promise<FeaturedIntelligenceReport> =>
    renderFeaturedEvidence(await collectFeaturedEvidence(ctx, input, true), input.limit ?? 20),
});

async function readReport(
  ctx: ActionCtx,
  input: SearchInsightArgs & { artifactKind: SearchArtifactKind },
): Promise<FeaturedIntelligenceReport> {
  return renderFeaturedEvidence(await collectFeaturedEvidence(ctx, input), input.limit ?? 20);
}

// Read raw index pages before selecting nonzero rows. A database filter can
// exhaust its scan budget before finding a page, silently losing ranking facts.
export const readDailyRankingStatsInternal = internalQuery({
  args: {
    artifactKind: searchArtifactKind,
    day: v.number(),
    pluginDownloads: v.boolean(),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, { artifactKind, day, paginationOpts, pluginDownloads }) => {
    const result =
      artifactKind === "plugin"
        ? await ctx.db
            .query("packageDailyStats")
            .withIndex("by_day", (q) => q.eq("day", day))
            .paginate(paginationOpts)
        : await ctx.db
            .query("skillDailyStats")
            .withIndex("by_day", (q) => q.eq("day", day))
            .paginate(paginationOpts);
    return {
      ...result,
      scannedRows: result.page.length,
      page: result.page
        .map((row) => ({
          id: "packageId" in row ? String(row.packageId) : `clawhub:${row.skillId}`,
          count: "packageId" in row && pluginDownloads ? row.downloads : row.installs,
          imported: row.rankingImportedAt !== undefined,
          dataset: row.rankingDatasetVersion ?? null,
        }))
        .filter((row) => row.count !== 0),
    };
  },
});

export const readPackageIdentitiesInternal = internalQuery({
  args: { ids: v.array(v.id("packages")) },
  handler: async (ctx, { ids }) => {
    if (ids.length > 100) throw new Error("Too many package identities");
    return Promise.all(
      ids.map(async (id) => {
        const pkg = await ctx.db.get(id);
        return {
          id: String(id),
          identity: pkg && !pkg.consolidatedInto ? `plugin:${pkg.name}` : null,
        };
      }),
    );
  },
});
