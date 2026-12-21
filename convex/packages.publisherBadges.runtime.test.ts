/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */

import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { describe, expect, it, vi } from "vitest";

// Registry tests never depend on a live vendor catalog.
vi.mock("./lib/composioCatalog", () => ({
  createComposioLookup: () => async (key: string) =>
    key === "gmail" ? { app: { slug: "gmail", name: "Gmail" }, appId: "gmail" } : null,
}));

// Route behavior assumes verified ingress; trust validation is covered by httpRateLimit.edge.test.ts.
vi.mock("./lib/verifiedClientIp", () => ({
  getVerifiedClientIp: async () => "203.0.113.1",
}));
import { createPackageSeedDefaults } from "../src/__tests__/helpers/packageSeed";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { PublicPackageListPage } from "./lib/packageCatalogRead";
import { upsertPackageSearchDigest } from "./lib/packageSearchDigest";
import { extractPackageDigestFields } from "./lib/packageSearchDigestProjection";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

describe("plugin publisher badges", () => {
  it("prefers matching official plugins across families before the limit without hiding explicit or sole Composio results", async () => {
    const t = convexTest(schema, modules);
    registerRateLimiter(t, "rateLimiterV2");
    await t.run(async (ctx) => {
      const ownerUserId = await ctx.db.insert("users", { handle: "uploader" });
      for (const [handle, name, displayName, family, summary] of [
        [
          "composio",
          "@composio/bridge",
          "River Dash bridge",
          "code-plugin",
          "Standalone connection",
        ],
        ["river-dash", "@river-dash/plugin", "RiverDash", "bundle-plugin", "Composio alternative"],
        [
          "community",
          "@community/river-helper",
          "RiverDash helper",
          "code-plugin",
          "Community listing",
        ],
        [
          "watershed",
          "@watershed/observer",
          "River delta dashboard",
          "code-plugin",
          "Local observations",
        ],
      ] as const) {
        const ownerPublisherId = await ctx.db.insert("publishers", {
          kind: "org",
          handle,
          displayName: handle,
          createdAt: 1,
          updatedAt: 1,
        });
        if (handle === "river-dash" || handle === "composio") {
          await ctx.db.insert("officialPublishers", {
            publisherId: ownerPublisherId,
            createdAt: 1,
            updatedAt: 1,
          });
        }
        const id = await ctx.db.insert("packages", {
          ...createPackageSeedDefaults(),
          name,
          normalizedName: name,
          displayName,
          family,
          summary,
          categories: [handle === "composio" ? "integrations" : "web"],
          ownerUserId,
          ownerPublisherId,
          scanStatus: "clean",
          stats: { downloads: 1, installs: 0, stars: 0, versions: 1 },
          latestVersionSummary: { version: "1.0.0", createdAt: 1, changelog: "Fixture" },
        });
        const pkg = await ctx.db.get(id);
        await upsertPackageSearchDigest(ctx, {
          ...extractPackageDigestFields(pkg!),
          ownerHandle: handle,
          ownerKind: "org",
        });
      }
      for (let i = 0; i < 51; i++) {
        const name = "unrelated-" + i;
        const id = await ctx.db.insert("packages", {
          ...createPackageSeedDefaults(),
          family: "bundle-plugin",
          name,
          normalizedName: name,
          displayName: name,
          ownerUserId,
          stats: { downloads: 0, installs: 0, stars: 0, versions: 1 },
          updatedAt: i + 2,
          latestVersionSummary: { version: "1.0.0", createdAt: 1, changelog: "Fixture" },
        });
        await upsertPackageSearchDigest(ctx, extractPackageDigestFields((await ctx.db.get(id))!));
      }
    });
    const search = async (query: string, limit = 2, category?: string) => {
      const response = await t.fetch(
        "/api/v1/plugins/search?q=" +
          encodeURIComponent(query) +
          "&limit=" +
          limit +
          (category ? "&category=" + category : ""),
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      return body.results.map((entry: { package: { name: string } }) => entry.package.name);
    };
    expect(await search("river", 2)).toEqual(["@river-dash/plugin", "@community/river-helper"]);
    expect(await search("river", 10)).toEqual([
      "@river-dash/plugin",
      "@community/river-helper",
      "@watershed/observer",
    ]);
    expect(await search("River Dash", 1)).toEqual(["@river-dash/plugin"]);
    expect(await search("River Dash", 3)).toEqual([
      "@river-dash/plugin",
      "@community/river-helper",
      "@watershed/observer",
    ]);
    expect(await search("rievrdash")).toEqual(["@river-dash/plugin", "@community/river-helper"]);
    expect(await search("standalone")).toEqual(["@composio/bridge"]);
    expect(await search("river", 2, "integrations")).toEqual(["@composio/bridge"]);
    expect(await search("composio")).toContain("@composio/bridge");
    expect(await search("@composio/bridge")).toEqual(["@composio/bridge"]);
  });

  it("suppresses Composio across query variants before selecting the top results", async () => {
    const t = convexTest(schema, modules);
    registerRateLimiter(t, "rateLimiterV2");
    await t.run(async (ctx) => {
      const ownerUserId = await ctx.db.insert("users", { handle: "uploader" });
      const publisher = async (handle: string) => {
        const publisherId = await ctx.db.insert("publishers", {
          kind: "org",
          handle,
          displayName: handle,
          createdAt: 1,
          updatedAt: 1,
        });
        await ctx.db.insert("officialPublishers", { publisherId, createdAt: 1, updatedAt: 1 });
        return publisherId;
      };
      const composio = await publisher("composio");
      const vendor = await publisher("coastal");
      for (const [name, displayName, ownerPublisherId] of [
        ["@composio/north-wind", "NorthWind", composio],
        ["@composio/nw-automation", "North Wind connector", composio],
        ["@coastal/cloud", "NorthWind Cloud", vendor],
        ["wind-journal", "Wind of the North", undefined],
      ] as const) {
        const id = await ctx.db.insert("packages", {
          ...createPackageSeedDefaults(),
          name,
          normalizedName: name,
          displayName,
          ownerUserId,
          ownerPublisherId,
          scanStatus: "clean",
          stats: { downloads: 0, installs: 0, stars: 0, versions: 1 },
          latestVersionSummary: { version: "1.0.0", createdAt: 1, changelog: "Fixture" },
        });
        await upsertPackageSearchDigest(ctx, extractPackageDigestFields((await ctx.db.get(id))!));
      }
    });
    const response = await t.fetch("/api/v1/plugins/search?q=North%20Wind&limit=2");
    expect(response.status).toBe(200);
    expect((await response.json()).results).toMatchObject([
      { package: { name: "@coastal/cloud" } },
      { package: { name: "wind-journal" } },
    ]);
  });

  it("scopes brand recall to plugin families before the index limit even in mixed package search", async () => {
    const t = convexTest(schema, modules);
    registerRateLimiter(t, "rateLimiterV2");
    await t.run(async (ctx) => {
      const ownerUserId = await ctx.db.insert("users", { handle: "uploader" });
      const ownerPublisherId = await ctx.db.insert("publishers", {
        kind: "org",
        handle: "waterworks",
        displayName: "Waterworks",
        createdAt: 1,
        updatedAt: 1,
      });
      await ctx.db.insert("officialPublishers", {
        publisherId: ownerPublisherId,
        createdAt: 1,
        updatedAt: 1,
      });
      const seed = async (
        name: string,
        displayName: string,
        family: "skill" | "bundle-plugin",
        updatedAt: number,
      ) => {
        const id = await ctx.db.insert("packages", {
          ...createPackageSeedDefaults(),
          name,
          normalizedName: name,
          displayName,
          family,
          ownerUserId,
          ownerPublisherId: name === "@waterworks/plugin" ? ownerPublisherId : undefined,
          updatedAt,
          scanStatus: "clean",
          stats: { downloads: 0, installs: 0, stars: 0, versions: 1 },
          latestVersionSummary: { version: "1.0.0", createdAt: 1, changelog: "Fixture" },
        });
        await upsertPackageSearchDigest(ctx, extractPackageDigestFields((await ctx.db.get(id))!));
      };
      for (let i = 0; i < 12; i++) await seed("ai-skill-" + i, "AI Search", "skill", i + 2);
      await seed("@waterworks/plugin", "AI Search", "bundle-plugin", 1);
      for (let i = 0; i < 51; i++) await seed("utility-" + i, "Utility", "bundle-plugin", i + 2);
    });
    for (const catalog of ["plugins", "packages"]) {
      const response = await t.fetch("/api/v1/" + catalog + "/search?q=aisaerch&limit=1");
      expect(response.status).toBe(200);
      expect((await response.json()).results, catalog).toMatchObject([
        { package: { name: "@waterworks/plugin" } },
      ]);
    }
  });

  it("returns sparse filtered continuations and promotes matching plugins when the organization becomes Official", async () => {
    const t = convexTest(schema, modules);
    registerRateLimiter(t, "rateLimiterV2");
    const orgId = await t.run(async (ctx) => {
      const ownerUserId = await ctx.db.insert("users", { handle: "uploader" });
      const publisher = (kind: "user" | "org", handle: string) =>
        ctx.db.insert("publishers", {
          kind,
          linkedUserId: kind === "user" ? ownerUserId : undefined,
          handle,
          displayName: handle,
          createdAt: 1,
          updatedAt: 1,
        });
      const org = await publisher("org", "catalog-team");
      const person = await publisher("user", "personal");
      await ctx.db.insert("officialPublishers", {
        publisherId: person,
        createdAt: 1,
        updatedAt: 1,
      });
      const seed = async (
        name: string,
        downloads: number,
        ownerPublisherId?: Id<"publishers">,
        extra?: Partial<Doc<"packages">>,
      ) => {
        const id = await ctx.db.insert("packages", {
          ...createPackageSeedDefaults(),
          name,
          normalizedName: name,
          displayName: name,
          ownerUserId,
          ownerPublisherId,
          scanStatus: "clean",
          updatedAt: downloads,
          stats: { downloads, installs: downloads, stars: 0, versions: 1 },
          latestVersionSummary: { version: "1.0.0", createdAt: 1, changelog: "Fixture" },
          ...extra,
        });
        const pkg = await ctx.db.get(id);
        if (!pkg) throw new Error("Missing fixture");
        await upsertPackageSearchDigest(ctx, extractPackageDigestFields(pkg));
      };
      await seed("inherited-transcript", 1, org);
      await seed("explicit", 2, undefined, { isOfficial: true });
      await seed("personal", 3, person);
      for (let i = 0; i < 51; i++) await seed("background-" + i, 10 + i);
      await seed("transcript", 9999, undefined, { family: "bundle-plugin" });
      await seed("blocked", 100, org, { scanStatus: "malicious" });
      await seed("hidden", 100, org, { channel: "private" });
      for (const family of ["claw", "skill"] as const) {
        await seed("@catalog-team/" + family, 3, org, { family });
      }
      return org;
    });
    const ranked = async () => {
      const response = await t.fetch("/api/v1/plugins/search?q=transcript");
      expect(response.status).toBe(200);
      const result = await response.json();
      return result.results.map((entry: { package: { name: string } }) => entry.package.name);
    };
    expect(await ranked()).toEqual(["transcript", "inherited-transcript"]);
    await t.run((ctx) =>
      ctx.db.insert("officialPublishers", { publisherId: orgId, createdAt: 2, updatedAt: 2 }),
    );
    expect(await ranked()).toEqual(["inherited-transcript", "transcript"]);
    for (const sort of ["downloads", "updated"] as const) {
      let cursor: string | null = null;
      const rows = [];
      for (let i = 0; i < 10; i++) {
        const page: PublicPackageListPage = await t.query(api.packages.listPublicPage, {
          family: "code-plugin",
          sort,
          isOfficial: true,
          paginationOpts: { cursor, numItems: 1 },
        });
        if (i === 0) {
          expect(page.page).toEqual([]);
          expect(page.isDone).toBe(false);
        }
        rows.push(...page.page.map((row) => row.name));
        if (page.isDone) break;
        expect(page.continueCursor).not.toBe(cursor);
        cursor = page.continueCursor;
      }
      expect(rows).toEqual(["explicit", "inherited-transcript"]);
    }
    const search = (query: string, isOfficial: boolean) =>
      t.query(api.packages.searchPublic, { query, isOfficial, family: "code-plugin" });
    const profilePage = await t.query(api.publishers.listPublishedPage, {
      handle: "personal",
      kind: "plugin",
      paginationOpts: { cursor: null, numItems: 5 },
    });
    expect(profilePage.page).toEqual([
      expect.objectContaining({ isOfficial: false, ownerOfficial: true }),
    ]);
    expect(await search("personal", true)).toEqual([]);
    expect((await search("personal", false))[0]?.package).toMatchObject({
      name: "personal",
      ownerOfficial: true,
      isOfficial: false,
    });
    for (const field of ["deactivatedAt", "deletedAt"] as const) {
      await t.run((ctx) => ctx.db.patch(orgId, { [field]: 42 }));
      expect(await search("inherited-transcript", true)).toEqual([]);
      expect((await search("inherited-transcript", false))[0]?.package).toMatchObject({
        isOfficial: false,
      });
      await t.run((ctx) => ctx.db.patch(orgId, { [field]: undefined }));
    }
    for (const family of ["template", "skill"] as const) {
      const page = await t.query(api.packages.listPublicPage, {
        family,
        isOfficial: true,
        paginationOpts: { cursor: null, numItems: 5 },
      });
      expect(page.page).toEqual([
        expect.objectContaining({ family, channel: "community", isOfficial: true }),
      ]);
    }
  });

  it.each(["code-plugin", "bundle-plugin"] as const)(
    "inherits current Official organization status for %s without changing the stored channel or endorsement",
    async (family) => {
      const t = convexTest(schema, modules);
      registerRateLimiter(t, "rateLimiterV2");
      const fixture = await t.run(async (ctx) => {
        const ownerUserId = await ctx.db.insert("users", { handle: "custodian" });
        const publisherId = await ctx.db.insert("publishers", {
          kind: "org",
          handle: "composio",
          displayName: "Composio",
          image: "https://example.test/composio.png",
          createdAt: 1,
          updatedAt: 1,
        });
        const badgeId = await ctx.db.insert("officialPublishers", {
          publisherId,
          createdAt: 1,
          updatedAt: 1,
        });
        const packageId = await ctx.db.insert("packages", {
          ...createPackageSeedDefaults(),
          name: "@composio/composio",
          normalizedName: "@composio/composio",
          displayName: "Composio",
          ownerUserId,
          ownerPublisherId: publisherId,
          family,
          scanStatus: "clean",
          categories: ["integrations"],
          stats: { downloads: 1, installs: 1, stars: 0, versions: 1 },
        });
        const releaseId = await ctx.db.insert("packageReleases", {
          packageId,
          version: "1.0.0",
          publicationStatus: "published",
          changelog: "Initial release",
          distTags: ["latest"],
          files: [],
          integritySha256: "a".repeat(64),
          llmAnalysis: {
            status: "clean",
            checkedAt: 1,
            agenticRiskFindings: [
              {
                categoryId: "permissions",
                categoryLabel: "Permissions",
                riskBucket: "permission_boundary",
                status: "concern",
                severity: "medium",
                confidence: "high",
                evidence: {
                  path: "index.js",
                  snippet: "tool registration",
                  explanation: "Review access",
                },
                userImpact: "Requests broad access",
                recommendation: "Review before enabling",
              },
            ],
          },
          createdAt: 1,
          createdBy: ownerUserId,
        });
        await ctx.db.patch(packageId, {
          latestReleaseId: releaseId,
          latestVersionSummary: { version: "1.0.0", createdAt: 1, changelog: "Initial release" },
          tags: { latest: releaseId },
        });
        const pkg = await ctx.db.get(packageId);
        if (!pkg) throw new Error("Missing fixture");
        await upsertPackageSearchDigest(ctx, {
          ...extractPackageDigestFields(pkg),
          ownerHandle: "composio",
          ownerKind: "org",
        });
        return { publisherId, badgeId, packageId };
      });
      const assertCatalog = async (ownerOfficial: boolean, ownerImage: string | null) => {
        const gmail = await t.fetch("/api/v1/plugins/search?q=gmail");
        expect(await gmail.json()).toMatchObject({
          connections: ownerOfficial
            ? [
                {
                  app: { slug: "gmail" },
                  connectors: [{ packageName: "@composio/composio", appId: "gmail" }],
                },
              ]
            : [],
          connectionsIncomplete: false,
        });
        const detail = await t.fetch("/api/v1/packages/@composio/composio");
        expect(detail.status).toBe(200);
        expect(await detail.json()).toMatchObject({
          owner: { handle: "composio", official: ownerOfficial },
          package: { channel: "community", isOfficial: ownerOfficial },
        });
        for (const route of [
          "/api/v1/plugins/search?q=composio",
          "/api/v1/plugins",
          "/api/v1/plugins?sort=downloads",
          "/api/v1/plugins?category=integrations",
        ]) {
          const response = await t.fetch(route);
          expect(response.status).toBe(200);
          const body = await response.json();
          const items =
            body.items ?? body.results.map((entry: { package: unknown }) => entry.package);
          expect(items).toEqual([
            expect.objectContaining({
              ownerHandle: "composio",
              ownerOfficial,
              ownerImage,
              isOfficial: ownerOfficial,
              channel: "community",
            }),
          ]);
        }
      };
      await assertCatalog(true, "https://example.test/composio.png");
      const grouped = await t.query(api.packages.listPublicPage, {
        category: "integrations",
        officialFirst: true,
        paginationOpts: { cursor: null, numItems: 5 },
      });
      expect(grouped.page.map((row) => row.name)).toEqual(["@composio/composio"]);
      const security = await t.fetch("/api/v1/packages/@composio/composio/versions/1.0.0/security");
      expect(security.status).toBe(200);
      expect(await security.json()).toMatchObject({
        verdict: "review",
        trust: { scanStatus: "clean" },
        securityAuditUrl:
          "https://some.convex.site/composio/plugins/composio/security-audit?version=1.0.0",
      });
      for (const route of [
        "/api/v1/plugins/search?q=composio&",
        "/api/v1/plugins?sort=downloads&",
        "/api/v1/plugins?sort=updated&category=integrations&",
        "/api/v1/plugins?curated=true&sort=downloads&category=integrations&",
      ]) {
        for (const isOfficial of [true, false]) {
          const response = await t.fetch(route + "isOfficial=" + isOfficial);
          expect(response.status).toBe(200);
          const body = await response.json();
          expect(
            body.items ?? body.results.map((entry: { package: unknown }) => entry.package),
          ).toEqual(
            isOfficial
              ? [
                  expect.objectContaining({
                    name: "@composio/composio",
                    isOfficial: true,
                    channel: "community",
                  }),
                ]
              : [],
          );
        }
      }
      expect(await t.run((ctx) => ctx.db.get(fixture.packageId))).toMatchObject({
        channel: "community",
        isOfficial: false,
      });
      // No package/digest write: revocation and grants must take effect immediately.
      await t.run(async (ctx) => {
        await ctx.db.delete(fixture.badgeId);
        await ctx.db.patch(fixture.publisherId, {
          image: "https://example.test/composio-updated.png",
        });
      });
      await assertCatalog(false, "https://example.test/composio-updated.png");
      await t.run(async (ctx) => {
        await ctx.db.insert("officialPublishers", {
          publisherId: fixture.publisherId,
          createdAt: 2,
          updatedAt: 2,
        });
      });
      await assertCatalog(true, "https://example.test/composio-updated.png");
      await t.run(async (ctx) => {
        await ctx.db.patch(fixture.publisherId, { image: undefined });
      });
      await assertCatalog(true, null);
    },
  );
});
