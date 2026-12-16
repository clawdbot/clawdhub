/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { CATALOG_FEED_ID } from "clawhub-schema";
import { convexTest } from "convex-test";
import { expect, it } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { hasMissingPackageRecommendedScore } from "./lib/packageRecommendationRead";
import { RECOMMENDATION_SCORE_VERSION } from "./lib/recommendationScore";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const canonical = "@maker/plugin";
const alias = "@maker/old-plugin";

async function fixture() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const ownerUserId = await ctx.db.insert("users", { handle: "maker-user" });
    const ownerPublisherId = await ctx.db.insert("publishers", {
      kind: "org",
      handle: "maker",
      displayName: "Maker",
      createdAt: 1,
      updatedAt: 1,
    });
    await ctx.db.insert("officialPublishers", {
      publisherId: ownerPublisherId,
      createdAt: 1,
      updatedAt: 1,
    });
    const storageId = await ctx.storage.store(new Blob(["x"]));
    async function add(name: string, consolidatedInto?: Id<"packages">) {
      const packageId = await ctx.db.insert("packages", {
        name,
        normalizedName: name,
        displayName: name,
        ownerUserId,
        ownerPublisherId,
        consolidatedInto,
        family: "code-plugin",
        channel: "official",
        isOfficial: true,
        tags: {},
        createdAt: 1,
        updatedAt: 1,
        stats: { downloads: 10, installs: 2, stars: 0, versions: 1 },
        recommendedScore: 10,
        recommendedScoreVersion: RECOMMENDATION_SCORE_VERSION,
      });
      const releaseId = await ctx.db.insert("packageReleases", {
        packageId,
        version: "1.0.0",
        publicationStatus: "published",
        changelog: "Initial",
        distTags: ["latest"],
        files: [{ path: "index.js", storageId, size: 1, sha256: "a".repeat(64) }],
        integritySha256: "a".repeat(64),
        sha256hash: "a".repeat(64),
        verification: { tier: "source-linked", scope: "artifact-only", scanStatus: "clean" },
        createdBy: ownerUserId,
        createdAt: 1,
      });
      await ctx.db.patch(packageId, { latestReleaseId: releaseId, tags: { latest: releaseId } });
      return packageId;
    }
    const targetId = await add(canonical);
    const aliasId = await add(alias, targetId);
    // Historical badge membership may survive a consolidation; it is not a second selection.
    await ctx.db.insert("packageBadges", {
      packageId: aliasId,
      kind: "highlighted",
      at: 1,
      byUserId: ownerUserId,
    });
    return { targetId, aliasId };
  });
  return { t, ...ids };
}

it("publishes only the canonical listing in the official install catalog", async () => {
  const { t } = await fixture();
  await t.action(internal.catalogFeed.publish, { expiresAt: "2099-01-01T00:00:00.000Z" });
  const row = await t.query(internal.catalogFeed.getLatestPublication, { feedId: CATALOG_FEED_ID });
  expect(JSON.parse(row!.payload).entries.map((item: { id: string }) => item.id)).toEqual([
    canonical,
  ]);
});

it("does not turn a retained alias badge or telemetry identity into a Featured candidate", async () => {
  const { t, targetId, aliasId } = await fixture();
  for (const editorial of [undefined, true] as const) {
    const candidates = await t.query(internal.featuredArtifacts.readInternal, {
      identities: [`plugin:${canonical}`, `plugin:${alias}`],
      editorial,
    });
    expect(
      candidates.map((item) => [item.name, item.eligibleForFeatured, item.isFeatured]),
    ).toEqual([[canonical, true, false]]);
  }
  const ranked = await t.query(internal.featuredIntelligence.readPackageIdentitiesInternal, {
    ids: [targetId, aliasId],
  });
  expect(ranked.map((item) => item.identity)).toEqual([`plugin:${canonical}`, null]);
  const retained = await t.query(internal.featuredArtifacts.readCurrentFeaturedInternal, {
    artifactKind: "plugin",
  });
  expect(retained).toMatchObject([{ name: alias, eligibleForFeatured: false }]);
});

it.each([
  { recommendedScore: undefined },
  { recommendedScoreVersion: undefined },
  { recommendedScoreVersion: RECOMMENDATION_SCORE_VERSION - 1 },
])("ignores alias score gaps without overlooking non-alias rows (%o)", async (gap) => {
  const { t, targetId, aliasId } = await fixture();
  await t.run((ctx) => ctx.db.patch(aliasId, gap));
  const fallback = () =>
    t
      .query(api.publicPluginBrowse.getMetadata, {})
      .then((metadata) => metadata.recommendedFallback);
  const unscoped = () => t.run((ctx) => hasMissingPackageRecommendedScore(ctx, undefined));
  expect(await fallback()).toBeNull();
  expect(await unscoped()).toBe(false);
  await t.run((ctx) => ctx.db.patch(targetId, gap));
  expect(await fallback()).toBe("downloads");
  expect(await unscoped()).toBe(true);
});
