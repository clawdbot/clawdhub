/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { expect, it, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";

vi.mock("./lib/verifiedClientIp", () => ({ getVerifiedClientIp: async () => "203.0.113.1" }));
vi.mock("./lib/composioCatalog", () => ({ createComposioLookup: () => async () => null }));
const modules = import.meta.glob("./**/*.ts");

it("filters the gateway's browse and search endpoints before the page cut and follows the selected release", async () => {
  const t = convexTest({ schema, modules });
  registerRateLimiter(t, "rateLimiterV2");
  const vocabulary = await t.fetch("/api/v1/plugins/capabilities");
  expect(vocabulary.status).toBe(200);
  expect((await vocabulary.json()).capabilities).toContainEqual({
    contractKey: "webFetchProviders",
    slug: "web-fetch",
  });
  const ownerUserId = await t.run((ctx) => ctx.db.insert("users", { handle: "catalog-test" }));
  const publish = (
    name: string,
    contracts: Record<string, string[]>,
    family: "code-plugin" | "bundle-plugin" = "code-plugin",
    channel: "private" | "community" = "community",
    version = "1.0.0",
  ) =>
    t.mutation(internal.packages.insertReleaseInternal, {
      actorUserId: ownerUserId,
      ownerUserId,
      name,
      displayName: name,
      family,
      channel,
      version,
      changelog: "fixture",
      tags: ["latest"],
      summary: "Search the web and summarize research findings with citations to original sources.",
      categories: ["web"],
      topics: ["crawler"],
      publicationStatus: "published",
      files: [],
      integritySha256: (name + version).padEnd(64, "0"),
      sha256hash: (name + version).padEnd(64, "0"),
      pluginManifestSummary: {
        schemaVersion: 1,
        contracts,
        configFields: [],
        mcpServers: [],
        bundledSkills: [],
      },
    });
  const both = { webFetchProviders: ["reader"], webSearchProviders: ["search"] };
  await publish("catalog-reader", both);
  const bundle = await publish("catalog-bundle", both, "bundle-plugin");
  await publish("catalog-private", both, "code-plugin", "private");
  await publish("catalog-finder", { webSearchProviders: ["search"] });
  await t.run(async (ctx) => {
    const packages = await ctx.db.query("packages").collect();
    for (const [index, pkg] of packages.entries())
      await ctx.db.insert("packageBadges", {
        packageId: pkg._id,
        kind: "highlighted",
        byUserId: ownerUserId,
        at: index,
      });
    await ctx.db.insert("packageLeaderboards", {
      kind: "package_trending_24h",
      generatedAt: 1,
      rangeStartDay: 0,
      rangeEndDay: 1,
      items: packages.map((pkg, index) => ({
        packageId: pkg._id,
        score: index,
        downloads: index,
        installs: 0,
      })),
    });
  });
  const browse = async (params: string) => {
    const names: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 15; page++) {
      const response = await t.fetch(
        "/api/v1/plugins?limit=1&" +
          params +
          (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
      );
      expect(response.status).toBe(200);
      const result = await response.json();
      names.push(...result.items.map((item: { name: string }) => item.name));
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    expect(cursor).toBeNull();
    return names.sort();
  };
  const caps = "capabilities=web-search,web-fetch,unknown";
  for (const extra of [
    "&sort=updated",
    "&featured=true",
    "&sort=trending",
    "&sort=downloads&topic=crawler",
    "&category=web&sort=downloads&curated=true",
  ])
    expect(await browse(caps + extra), extra).toEqual(["catalog-bundle", "catalog-reader"]);
  expect(await browse("capabilities=unknown&sort=downloads")).toEqual([
    "catalog-bundle",
    "catalog-finder",
    "catalog-reader",
  ]);
  const search = await t.fetch("/api/v1/plugins/search?q=catalog&category=web&" + caps);
  expect(search.status).toBe(200);
  expect(
    (await search.json()).results.map((e: { package: { name: string } }) => e.package.name).sort(),
  ).toEqual(["catalog-bundle", "catalog-reader"]);
  await publish(
    "catalog-reader",
    { webSearchProviders: ["search"] },
    "code-plugin",
    "community",
    "1.1.0",
  );
  expect(await browse(caps + "&sort=downloads")).toEqual(["catalog-bundle"]);

  // Simulate a pre-index bundled release whose raw manifest predates summary generation.
  await t.run(async (ctx) => {
    const release = await ctx.db.get(bundle.releaseId);
    await ctx.db.patch(bundle.releaseId, {
      pluginManifestSummary: undefined,
      extractedPluginManifest: { contracts: both },
    });
    const rows = await ctx.db
      .query("packageCapabilitySearchDigest")
      .withIndex("by_package", (q) => q.eq("packageId", release!.packageId))
      .collect();
    for (const row of rows) await ctx.db.delete(row._id);
    const digest = await ctx.db
      .query("packageSearchDigest")
      .withIndex("by_package", (q) => q.eq("packageId", release!.packageId))
      .unique();
    await ctx.db.patch(digest!._id, { capabilitySlugs: undefined });
  });
  expect(await browse(caps + "&sort=downloads")).toEqual([]);
  for (let pass = 0; pass < 2; pass++) {
    await t.mutation(internal.migrations.backfillPluginCapabilities, {
      cursor: null,
      oneBatchOnly: true,
      dryRun: false,
    });
    expect(await browse(caps + "&sort=downloads")).toEqual(["catalog-bundle"]);
  }
});
