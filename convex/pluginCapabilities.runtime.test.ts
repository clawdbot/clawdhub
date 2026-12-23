/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { expect, it, vi } from "vitest";
import { createPackageSeedDefaults } from "../src/__tests__/helpers/packageSeed";
import { internal } from "./_generated/api";
import { encodePluginCatalogCursor } from "./lib/catalogPage";
import { encodePublicPageCursor } from "./lib/packagePageCursor";
import { upsertPackageSearchDigest } from "./lib/packageSearchDigest";
import { extractPackageDigestFields } from "./lib/packageSearchDigestProjection";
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
  await publish("catalog-empty", {});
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
    "catalog-empty",
    "catalog-finder",
    "catalog-reader",
  ]);
  const search = await t.fetch("/api/v1/plugins/search?q=catalog&category=web&" + caps);
  expect(search.status).toBe(200);
  expect(
    (await search.json()).results.map((e: { package: { name: string } }) => e.package.name).sort(),
  ).toEqual(["catalog-bundle", "catalog-reader"]);
  const lists = await Promise.all(
    [
      "/api/v1/plugins",
      "/api/v1/plugins?sort=trending",
      "/api/v1/plugins?featured=true",
      "/api/v1/plugins?category=web&curated=true&sort=downloads",
    ].map(async (path) => (await (await t.fetch(path)).json()).items),
  );
  for (const items of [
    ...lists,
    (await (await t.fetch("/api/v1/plugins/search?q=catalog")).json()).results.map(
      (r: { package: unknown }) => r.package,
    ),
  ]) {
    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "catalog-reader",
          capabilities: ["web-fetch", "web-search"],
        }),
        expect.objectContaining({ name: "catalog-finder", capabilities: ["web-search"] }),
        expect.objectContaining({ name: "catalog-empty", capabilities: [] }),
      ]),
    );
  }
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

it("fills pages from sparse category members in curated and non-curated order", async () => {
  const t = convexTest({ schema, modules });
  registerRateLimiter(t, "rateLimiterV2");
  const ownerUserId = await t.run((ctx) => ctx.db.insert("users", { handle: "sparse-fixture" }));
  const hits = new Set([1, 10, 33, 58, 87]);
  // More category rows than a curated scan window; most have no matching membership.
  for (let start = 0; start < 520; start += 40)
    await t.run(async (ctx) => {
      for (let rank = start; rank < Math.min(start + 40, 520); rank++) {
        const name = "sparse-" + rank;
        const id = await ctx.db.insert("packages", {
          ...createPackageSeedDefaults(),
          name,
          normalizedName: name,
          displayName: name,
          ownerUserId,
          family: rank % 2 ? "code-plugin" : "bundle-plugin",
          categories: ["web"],
          scanStatus: "clean",
          updatedAt: rank + 1,
          latestVersionSummary: { version: "1.0.0", changelog: "", createdAt: 1 },
          stats: { versions: 1, downloads: rank, stars: 0, installs: 0 },
        });
        const pkg = (await ctx.db.get(id))!;
        await upsertPackageSearchDigest(ctx, {
          ...extractPackageDigestFields(pkg),
          capabilitySlugs: hits.has(rank) ? ["tools", "web-fetch"] : ["tools"],
        });
      }
    });
  for (const shape of [
    "web-fetch",
    "web-fetch&sort=updated",
    "web-fetch&sort=downloads&officialFirst=true",
    "web-fetch&sort=downloads&curated=true",
    "tools,web-fetch",
    "tools,web-fetch&sort=downloads&curated=true",
  ]) {
    let cursor: string | null = null;
    const names: string[] = [];
    for (const expectedSize of [2, 2, 1]) {
      const response = await t.fetch(
        "/api/v1/plugins?category=web&limit=2&capabilities=" +
          shape +
          (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
      );
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.items.length, shape).toBe(expectedSize);
      for (const item of data.items) {
        expect(item.capabilities).toEqual(["tools", "web-fetch"]);
        names.push(item.name);
      }
      cursor = data.nextCursor;
      if (expectedSize === 2) expect(cursor).toBeTruthy();
    }
    expect(cursor).toBeNull();
    expect(names).toEqual(["sparse-87", "sparse-58", "sparse-33", "sparse-10", "sparse-1"]);
  }
  // Before the index change, native continuations pointed into the category index.
  const legacySource = async (family: "code-plugin" | "bundle-plugin") => {
    const window = await t.run((ctx) =>
      ctx.db
        .query("packagePluginCategorySearchDigest")
        .withIndex("by_active_family_category_downloads", (q) =>
          q.eq("softDeletedAt", undefined).eq("family", family).eq("pluginCategory", "web"),
        )
        .order("desc")
        .paginate({ cursor: null, numItems: 240 }),
    );
    return {
      cursor: encodePublicPageCursor({
        cursor: window.continueCursor,
        offset: 0,
        pageSize: 2,
        done: false,
        mode: "digest",
        sort: "downloads",
      }),
      offset: 0,
      pageSize: 2,
      done: false,
    };
  };
  const old = encodePluginCatalogCursor({
    codePlugins: await legacySource("code-plugin"),
    bundlePlugins: await legacySource("bundle-plugin"),
    legacyInstallSort: "downloads",
  });
  const resumed = await t.fetch(
    "/api/v1/plugins?category=web&capabilities=web-fetch&limit=2&cursor=" + encodeURIComponent(old),
  );
  expect((await resumed.json()).items.map((item: { name: string }) => item.name)).toEqual([
    "sparse-33",
    "sparse-10",
  ]);
});
