/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */

import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { unzipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";

// Registry tests never depend on a live vendor catalog.
vi.mock("./lib/composioCatalog", () => ({
  createComposioLookup: () => async () => null,
}));

// Route behavior assumes verified ingress; trust validation is covered by httpRateLimit.edge.test.ts.
vi.mock("./lib/verifiedClientIp", () => ({
  getVerifiedClientIp: async () => "203.0.113.1",
}));
import { createPackageSeedDefaults } from "../src/__tests__/helpers/packageSeed";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { syncPackageSearchDigestForPackageId } from "./functions";
import { compareCatalogSearchEntries } from "./lib/catalogPage";
import { upsertPackageSearchDigest } from "./lib/packageSearchDigest";
import { extractPackageDigestFields } from "./lib/packageSearchDigestProjection";
import { hashToken } from "./lib/tokens";
import { PACKAGE_TRENDING_LEADERBOARD_KIND } from "./packageLeaderboards";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const bearer = "local-catalog-visibility-fixture";

async function fixture(role: "user" | "admin" = "admin", categories = ["channels"]) {
  const t = convexTest(schema, modules);
  registerRateLimiter(t, "rateLimiterV2");
  const fixtureOwnerUserId = await t.run(async (ctx) => {
    await ctx.db.insert("globalStats", {
      key: "default",
      activeSkillsCount: 0,
      activePluginsCount: 0,
      updatedAt: 1,
    });
    const ownerUserId = await ctx.db.insert("users", { handle: "maintainer", role });
    await ctx.db.insert("apiTokens", {
      userId: ownerUserId,
      label: "local fixture",
      prefix: "local",
      tokenHash: await hashToken(bearer),
      createdAt: Date.now(),
    });
    const storageId = await ctx.storage.store(new Blob(["fixture plugin"]));
    const historicalStorageId = await ctx.storage.store(new Blob(["legacy payload"]));
    const variants = [
      { name: "whatsapp", channel: "private", published: false },
      { name: "whatsapp-reserved", published: false },
      { name: "whatsapp-pending", published: false, pending: true },
      { name: "whatsapp-empty-version", emptyVersion: true },
      { name: "whatsapp-private", channel: "private" },
      { name: "whatsapp-hidden", softDeletedAt: 1 },
      { name: "whatsapp-blocked", scanStatus: "malicious" },
      { name: "@openclaw/whatsapp" },
      { name: "whatsapp-legacy" },
      { name: "whatsapp-bundle", family: "bundle-plugin" },
    ] as const;
    const leaderboardItems = [];
    for (const variant of variants) {
      const options = variant as {
        name: string;
        channel?: "private";
        published?: boolean;
        pending?: boolean;
        emptyVersion?: boolean;
        softDeletedAt?: number;
        scanStatus?: "malicious";
        family?: "bundle-plugin";
      };
      const published = options.published !== false;
      const historical = options.name === "whatsapp-legacy";
      const version = options.emptyVersion ? "" : historical ? "0.9.0" : "1.0.0";
      const packageId = await ctx.db.insert("packages", {
        name: options.name,
        normalizedName: options.name,
        displayName: options.name,
        summary:
          "Search the web and summarize research findings with citations to original sources.",
        ownerUserId,
        family: options.family ?? "code-plugin",
        channel: options.channel ?? "official",
        isOfficial: !options.channel,
        scanStatus: options.scanStatus ?? "clean",
        softDeletedAt: options.softDeletedAt,
        categories,
        topics: expectedNames.includes(options.name) ? ["WhatsApp"] : ["WhatsApp", "Withheld Only"],
        tags: {},
        stats: { downloads: 1, installs: 1, stars: 0, versions: published ? 1 : 0 },
        createdAt: 1,
        updatedAt: 1,
      });
      if (published || options.pending) {
        const releaseId = await ctx.db.insert("packageReleases", {
          packageId,
          version,
          publicationStatus: published ? "published" : "pending",
          changelog: "Initial release",
          distTags: ["latest"],
          files: [
            {
              path: "index.js",
              size: 14,
              storageId: historical ? historicalStorageId : storageId,
              sha256: "a".repeat(64),
            },
          ],
          integritySha256: "b".repeat(64),
          createdAt: 1,
          createdBy: ownerUserId,
          verification: {
            tier: "source-linked",
            scope: "artifact-only",
            scanStatus: options.scanStatus ?? "clean",
          },
        });
        if (published) {
          await ctx.db.patch(packageId, {
            latestReleaseId: releaseId,
            latestVersionSummary: { version, createdAt: 1, changelog: "Initial release" },
            tags: { latest: releaseId },
          });
        }
      }
      leaderboardItems.push({ packageId, score: 1, installs: 1, downloads: 1 });
      const pkg = await ctx.db.get(packageId);
      if (!pkg) throw new Error("Missing fixture");
      await upsertPackageSearchDigest(ctx, extractPackageDigestFields(pkg));
      await ctx.db.insert("packageBadges", {
        packageId,
        kind: "highlighted",
        byUserId: ownerUserId,
        at: 1,
      });
    }
    const find = (name: string) =>
      ctx.db
        .query("packages")
        .withIndex("by_name", (q) => q.eq("normalizedName", name))
        .unique();
    const canonical = await find("@openclaw/whatsapp");
    const legacy = await find("whatsapp-legacy");
    if (!canonical || !legacy) throw new Error("Missing consolidation fixture");
    // The row and its release stay published; the pre-existing digest, facets,
    // badge and leaderboard slot must no longer give it a second catalog entry.
    await ctx.db.patch(legacy._id, { consolidatedInto: canonical._id });
    await syncPackageSearchDigestForPackageId(ctx, legacy._id);
    await ctx.db.insert("packageLeaderboards", {
      kind: PACKAGE_TRENDING_LEADERBOARD_KIND,
      generatedAt: 1,
      rangeStartDay: 0,
      rangeEndDay: 1,
      items: leaderboardItems,
    });
    return ownerUserId;
  });
  return { t, ownerUserId: fixtureOwnerUserId };
}

const expectedNames = ["@openclaw/whatsapp", "whatsapp-bundle"];
const routes = [
  "/api/v1/plugins/search?q=whatsapp",
  "/api/v1/packages/search?q=whatsapp",
  "/api/v1/plugins/search?q=whatsapp&highlightedOnly=true",
  "/api/v1/plugins/search?q=whatsapp&category=channels",
  "/api/v1/plugins/search?q=whatsapp&topic=whatsapp&createdAfter=0",
  "/api/v1/plugins",
  "/api/v1/packages",
  "/api/v1/plugins?highlightedOnly=true",
  "/api/v1/plugins?category=channels&officialFirst=true",
  "/api/v1/plugins?topic=whatsapp",
  "/api/v1/plugins?sort=downloads",
  "/api/v1/plugins?sort=installs",
  "/api/v1/plugins?sort=recommended",
  "/api/v1/plugins?sort=trending",
  "/api/v1/code-plugins",
  "/api/v1/code-plugins?sort=downloads",
  "/api/v1/bundle-plugins",
  "/api/v1/plugins?channel=private",
  "/api/v1/plugins/search?q=whatsapp&channel=private",
  "/api/v1/plugins?channel=private&category=channels",
  "/api/v1/plugins?channel=private&highlightedOnly=true",
  "/api/v1/plugins?channel=private&sort=downloads",
];

describe("batched public discovery search", () => {
  it("hydrates real plugin identities while retaining excluded-category demand evidence", async () => {
    const { t } = await fixture();
    const report = await t.action(internal.searchInsights.readCurrentResultsInternal, {
      artifactKind: "plugin",
      queries: ["whatsapp", "bundle"],
    });
    expect(report.rows[0].results.map((result) => result.id).sort()).toEqual(
      expectedNames.map((name) => `plugin:${name}`),
    );
    expect(report.rows[1].results.map((result) => result.id)).toEqual(["plugin:whatsapp-bundle"]);
    expect(
      report.rows.flatMap((row) => row.results).every((result) => !result.eligibleForFeatured),
    ).toBe(true);
  });

  it.each([1, 2, 3])(
    "preserves canonical matching, visibility and ordering at limit %i",
    async (limit) => {
      const { t } = await fixture();
      const queries = [
        "whatsapp",
        "@openclaw/whatsapp",
        "bundle",
        "channels",
        "withheld",
        "missing",
        "",
        " WhatsApp ",
        "whatsapp",
      ];
      const expected = [];
      for (const query of queries) {
        const entries = (
          await Promise.all(
            (["code-plugin", "bundle-plugin"] as const).map((family) =>
              t.query(internal.packages.searchForViewerInternal, { query, family, limit }),
            ),
          )
        ).flat();
        expected.push({
          query,
          identities: entries
            .sort(compareCatalogSearchEntries)
            .slice(0, limit)
            .map((entry) => `plugin:${entry.package.name}`),
        });
      }
      const actual = await t.query(internal.packages.searchPublicDiscoveryBatchInternal, {
        queries,
        limit,
      });
      expect(actual).toEqual(expected);
      expect(actual[0].identities).toHaveLength(Math.min(limit, expectedNames.length));
      expect(
        actual.flatMap((row) => row.identities).every((id) => expectedNames.includes(id.slice(7))),
      ).toBe(true);
    },
  );

  it("bounds transaction work without truncating or padding the requested terms", async () => {
    const { t } = await fixture();
    await expect(
      t.query(internal.packages.searchPublicDiscoveryBatchInternal, { queries: [] }),
    ).resolves.toEqual([]);
    const queries = Array.from({ length: 10 }, (_, index) => `missing-${index}`);
    await expect(
      t.query(internal.packages.searchPublicDiscoveryBatchInternal, { queries }),
    ).resolves.toEqual(queries.map((query) => ({ query, identities: [] })));
    await expect(
      t.query(internal.packages.searchPublicDiscoveryBatchInternal, {
        queries: [...queries, "overflow"],
      }),
    ).rejects.toThrow("at most 10");
    for (const limit of [0, 1.5, 4]) {
      await expect(
        t.query(internal.packages.searchPublicDiscoveryBatchInternal, {
          queries: ["whatsapp"],
          limit,
        }),
      ).rejects.toThrow("1–3 results");
    }
  });
});

describe("normal plugin catalog visibility", () => {
  it("keeps a consolidated plugin's release accessible but not independently discoverable", async () => {
    const { t, ownerUserId } = await fixture("admin", ["web"]);
    // An owner metadata refresh must not recreate the historical name in discovery.
    await t.mutation(internal.functions.syncPackageSearchDigestsForOwnerUserIdInternal, {
      ownerUserId,
    });
    const releases = await t.query(api.packages.listVersions, {
      name: "whatsapp-legacy",
      paginationOpts: { cursor: null, numItems: 5 },
    });
    expect(releases.page.map((release) => release.version)).toEqual(["0.9.0"]);
    const download = await t.fetch("/api/v1/packages/whatsapp-legacy/download?version=0.9.0");
    expect(download.status).toBe(200);
    const archive = unzipSync(new Uint8Array(await download.arrayBuffer()));
    expect(new TextDecoder().decode(archive["package/index.js"])).toBe("legacy payload");
    const names = (await t.query(api.packages.searchPublic, { query: "whatsapp-legacy" })).map(
      (result) => result.package.name,
    );
    expect(names).not.toContain("whatsapp-legacy");
    expect(await t.query(api.packages.countPublicPlugins, {})).toBe(2);
    const audit = await t.query(api.packages.listAuditPage, {
      paginationOpts: { cursor: null, numItems: 50 },
    });
    expect(audit.page.map((row) => row.package.name)).not.toContain("whatsapp-legacy");
  });

  it("bounds version requests and continues after an unpublished scan page", async () => {
    const { t, ownerUserId } = await fixture();
    await t.run(async (ctx) => {
      const pkg = await ctx.db
        .query("packages")
        .filter((q) => q.eq(q.field("name"), "@openclaw/whatsapp"))
        .unique();
      if (!pkg) throw new Error("Missing version fixture package");
      for (let index = 1; index <= 201; index += 1) {
        await ctx.db.insert("packageReleases", {
          packageId: pkg._id,
          version: `1.0.${index}`,
          publicationStatus: "published",
          changelog: "Published release",
          distTags: [],
          files: [],
          integritySha256: "a".repeat(64),
          createdAt: index + 1,
          createdBy: ownerUserId,
        });
      }
      for (let index = 0; index < 7; index += 1) {
        await ctx.db.insert("packageReleases", {
          packageId: pkg._id,
          version: `2.0.${index}`,
          publicationStatus: "pending",
          changelog: "Pending release",
          distTags: [],
          files: [],
          integritySha256: "b".repeat(64),
          createdAt: 300 + index,
          createdBy: ownerUserId,
        });
      }
    });

    for (const query of [
      api.packages.listVersions,
      internal.packages.listVersionsForViewerInternal,
    ]) {
      const bounded = await t.query(query, {
        name: "@openclaw/whatsapp",
        paginationOpts: { cursor: null, numItems: 1000 },
      });
      expect(bounded.page).toHaveLength(200);
      expect(bounded.isDone).toBe(false);

      const skipped = await t.query(query, {
        name: "@openclaw/whatsapp",
        paginationOpts: { cursor: null, numItems: 1 },
      });
      expect(skipped.page).toEqual([]);
      expect(skipped.isDone).toBe(false);
      expect(skipped.pageStatus).toBe("SplitRequired");
      expect(skipped.splitCursor).toBeTruthy();

      const next = await t.query(query, {
        name: "@openclaw/whatsapp",
        paginationOpts: { cursor: skipped.continueCursor, numItems: 1 },
      });
      expect(next.page.map((release) => release.version)).toEqual(["1.0.201"]);
    }
  });

  it("paginates published versions past a pending release with native cursors", async () => {
    const t = convexTest(schema, modules);
    const { packageId, ownerUserId } = await t.run(async (ctx) => {
      const createdOwnerUserId = await ctx.db.insert("users", { handle: "version-owner" });
      const createdPackageId = await ctx.db.insert("packages", {
        ...createPackageSeedDefaults(),
        name: "@runtime/version-pagination",
        normalizedName: "@runtime/version-pagination",
        displayName: "Version pagination",
        ownerUserId: createdOwnerUserId,
        stats: { downloads: 0, installs: 0, stars: 0, versions: 2 },
        updatedAt: 3,
      });
      return { packageId: createdPackageId, ownerUserId: createdOwnerUserId };
    });
    const insertRelease = async (
      version: string,
      createdAt: number,
      visibility: Partial<
        Pick<Doc<"packageReleases">, "publicationStatus" | "ownerDeletedAt" | "softDeletedAt">
      > = {},
    ) =>
      await t.run(async (ctx) =>
        ctx.db.insert("packageReleases", {
          packageId,
          version,
          ...visibility,
          changelog: "Runtime fixture",
          distTags: [],
          files: [],
          integritySha256: version.padEnd(64, "0").slice(0, 64),
          createdAt,
          createdBy: ownerUserId,
        }),
      );

    await insertRelease("6.0.0", 6, { softDeletedAt: 10 });
    await insertRelease("5.0.0", 5, { ownerDeletedAt: 10 });
    await insertRelease("4.0.0", 4, { publicationStatus: "blocked" });
    await insertRelease("3.0.0", 3, { publicationStatus: "pending" });
    const publishedReleaseId = await insertRelease("2.0.0", 2, {
      publicationStatus: "published",
    });
    await insertRelease("1.0.0", 1);
    await t.run(async (ctx) => {
      await ctx.db.patch(packageId, {
        latestReleaseId: publishedReleaseId,
        latestVersionSummary: {
          version: "2.0.0",
          createdAt: 2,
          changelog: "Runtime fixture",
        },
      });
    });

    const first = await t.query(api.packages.listVersions, {
      name: "@runtime/version-pagination",
      paginationOpts: { cursor: null, numItems: 1 },
    });
    const second = await t.query(api.packages.listVersions, {
      name: "@runtime/version-pagination",
      paginationOpts: { cursor: first.continueCursor, numItems: 1 },
    });

    expect(first.page.map((release) => release.version)).toEqual(["2.0.0"]);
    expect(first.isDone).toBe(false);
    expect(second.page.map((release) => release.version)).toEqual(["1.0.0"]);
    expect(second.isDone).toBe(true);

    const limited = await t.query(api.packages.listVersions, {
      name: "@runtime/version-pagination",
      paginationOpts: { cursor: null, numItems: 1, maximumRowsRead: 2 },
    });
    expect(limited.page).toEqual([]);
    expect(limited.isDone).toBe(false);
    expect(limited.splitCursor).toBeTruthy();

    const expanded = await t.query(api.packages.listVersions, {
      name: "@runtime/version-pagination",
      paginationOpts: { cursor: null, numItems: 1, endCursor: second.continueCursor },
    });
    expect(expanded.page.map((release) => release.version)).toEqual(["2.0.0", "1.0.0"]);
  });

  it("continues family-less official-first category pages without restarting", async () => {
    const { t } = await fixture();

    const first = await t.query(api.packages.listPublicPage, {
      category: "channels",
      officialFirst: true,
      paginationOpts: { cursor: null, numItems: 1 },
    });
    const second = await t.query(api.packages.listPublicPage, {
      category: "channels",
      officialFirst: true,
      paginationOpts: { cursor: first.continueCursor, numItems: 1 },
    });

    expect(first.isDone).toBe(false);
    expect(second.page[0]?.name).not.toBe(first.page[0]?.name);
    expect([...first.page, ...second.page].map((entry) => entry.name).sort()).toEqual(
      expectedNames,
    );
  });

  it("filters Trending to plugin families before applying the page limit", async () => {
    const { t, ownerUserId } = await fixture("admin", ["web"]);

    await t.run(async (ctx) => {
      const templateId = await ctx.db.insert("packages", {
        name: "trending-claw",
        normalizedName: "trending-claw",
        displayName: "Trending Template",
        ownerUserId,
        family: "claw",
        channel: "official",
        isOfficial: true,
        scanStatus: "clean",
        categories: [],
        topics: [],
        tags: {},
        stats: { downloads: 10, installs: 10, stars: 0, versions: 1 },
        latestVersionSummary: { version: "1.0.0", createdAt: 1, changelog: "Initial release" },
        createdAt: 1,
        updatedAt: 1,
      });
      const leaderboard = await ctx.db
        .query("packageLeaderboards")
        .withIndex("by_kind", (q) => q.eq("kind", PACKAGE_TRENDING_LEADERBOARD_KIND))
        .first();
      if (!leaderboard) throw new Error("Missing fixture leaderboard");
      await ctx.db.patch(leaderboard._id, {
        items: [
          { packageId: templateId, score: 10, installs: 10, downloads: 10 },
          ...leaderboard.items,
        ],
      });
    });

    const result = await t.query(internal.packages.listPageForViewerInternal, {
      families: ["code-plugin", "bundle-plugin"],
      sort: "trending",
      paginationOpts: { cursor: null, numItems: 1 },
    });

    expect(result.page.map((entry) => entry.name)).toEqual(["@openclaw/whatsapp"]);
  });

  it.each(["anonymous", "user", "admin"] as const)(
    "requires explicit authorized opt-in to discover published private plugins as %s",
    async (viewer) => {
      const { t, ownerUserId } = await fixture(viewer === "user" ? "user" : "admin");
      const headers: Record<string, string> =
        viewer === "anonymous" ? {} : { Authorization: `Bearer ${bearer}` };
      for (const route of routes) {
        const response = await t.fetch(route, { headers });
        expect(response.status, route).toBe(200);
        const body = await response.json();
        if (route === "/api/v1/plugins") expect(body.totalCount).toBe(2);
        const names = body.results
          ? body.results.map((entry: { package: { name: string } }) => entry.package.name)
          : body.items.map((entry: { name: string }) => entry.name);
        const expected = route.includes("sort=trending")
          ? []
          : route.includes("channel=private")
            ? viewer === "anonymous"
              ? []
              : ["whatsapp-private"]
            : route.includes("/code-plugins")
              ? ["@openclaw/whatsapp"]
              : route.includes("/bundle-plugins")
                ? ["whatsapp-bundle"]
                : expectedNames;
        expect(names.sort(), route).toEqual(expected);
      }
      const browser = viewer === "anonymous" ? t : t.withIdentity({ subject: ownerUserId });
      expect(await browser.query(api.packages.countPublicPlugins, {})).toBe(2);
      expect(
        await browser.query(api.catalogTopics.listTopByCategory, {
          kind: "plugin",
          category: "channels",
        }),
      ).toEqual(["whatsapp"]);
      expect(
        (await browser.query(api.packages.searchPublic, { query: "whatsapp" }))
          .map((entry) => entry.package.name)
          .sort(),
      ).toEqual(expectedNames);
      expect(
        (
          await browser.query(api.packages.listPublicPage, {
            paginationOpts: { cursor: null, numItems: 20 },
          })
        ).page
          .map((entry) => entry.name)
          .sort(),
      ).toEqual(expectedNames);
    },
  );

  it("does not expose private plugins to an unrelated authenticated user", async () => {
    const { t } = await fixture();
    const outsiderBearer = `${bearer}-outsider`;
    await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { handle: "outsider", role: "user" });
      await ctx.db.insert("apiTokens", {
        userId,
        label: "outsider fixture",
        prefix: "local",
        tokenHash: await hashToken(outsiderBearer),
        createdAt: Date.now(),
      });
    });
    for (const route of routes.filter((path) => path.includes("channel=private"))) {
      const response = await t.fetch(route, {
        headers: { Authorization: `Bearer ${outsiderBearer}` },
      });
      expect(response.status, route).toBe(200);
      const body = await response.json();
      expect(body.results ?? body.items, route).toEqual([]);
    }
  });

  it("reconciles existing counts without counting unpublished placeholders", async () => {
    const { t } = await fixture();
    await t.run(async (ctx) => {
      const stats = await ctx.db.query("globalStats").unique();
      if (!stats) throw new Error("Missing fixture stats");
      await ctx.db.patch(stats._id, { activePluginsCount: 5 });
    });
    await t.action(internal.statsMaintenance.updateGlobalStatsAction, {});
    expect(await t.query(api.packages.countPublicPlugins, {})).toBe(2);
  });

  it.each([false, true])(
    "paginates past placeholders without losing public plugins (authenticated=%s)",
    async (authenticated) => {
      const { t } = await fixture("admin", ["web"]);
      const headers: Record<string, string> = authenticated
        ? { Authorization: `Bearer ${bearer}` }
        : {};
      for (const sort of ["updated", "downloads", "installs", "recommended", "trending"]) {
        const names: string[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 12; page += 1) {
          const query = new URLSearchParams({ limit: "1", sort, ...(cursor ? { cursor } : {}) });
          const response = await t.fetch(`/api/v1/plugins?${query}`, { headers });
          expect(response.status).toBe(200);
          const body = await response.json();
          expect(body.items.length).toBeLessThanOrEqual(1);
          names.push(...body.items.map((entry: { name: string }) => entry.name));
          cursor = body.nextCursor;
          if (!cursor) break;
        }
        expect(cursor, sort).toBeFalsy();
        expect(names.sort(), sort).toEqual(expectedNames);
      }
    },
  );

  it("keeps blocked releases visible to the staff-only moderation queue", async () => {
    const { t } = await fixture();
    const route = "/api/v1/packages/moderation/queue?status=blocked";
    expect((await t.fetch(route)).status).toBe(401);
    const response = await t.fetch(route, { headers: { Authorization: `Bearer ${bearer}` } });
    expect(response.status).toBe(200);
    expect((await response.json()).items.map((entry: { name: string }) => entry.name)).toEqual([
      "whatsapp-blocked",
    ]);
  });
});
