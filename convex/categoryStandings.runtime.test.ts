/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { expect, it, vi } from "vitest";
vi.mock("./lib/verifiedClientIp", () => ({ getVerifiedClientIp: async () => "203.0.113.1" }));
import { api } from "./_generated/api";
import { syncSkillSearchDigestForSkill } from "./lib/skillSearchDigest";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

it("never projects blocked published package categories or lets them displace the first eligible profile row", async () => {
  const t = convexTest(schema, modules);
  const handle = "fixture-studio";
  await t.run(async (ctx) => {
    const ownerUserId = await ctx.db.insert("users", { handle: "fixture-editor" });
    const ownerPublisherId = await ctx.db.insert("publishers", {
      kind: "org",
      handle,
      displayName: "Fixture Studio",
      createdAt: 1,
      updatedAt: 1,
    });
    for (const family of ["code-plugin", "claw"] as const) {
      for (const blocked of [true, false]) {
        const name = "@fixture-studio/" + family + (blocked ? "-blocked" : "-visible");
        const packageId = await ctx.db.insert("packages", {
          ownerPublisherId,
          ownerUserId,
          name,
          normalizedName: name,
          displayName: name,
          family,
          channel: "community",
          isOfficial: false,
          categories: blocked ? ["web", "memory", "research"] : ["productivity"],
          scanStatus: blocked ? "malicious" : "clean",
          stats: { downloads: blocked ? 999 : 1, installs: 0, stars: 0, versions: 1 },
          tags: {},
          createdAt: 1,
          updatedAt: 1,
        });
        const releaseId = await ctx.db.insert("packageReleases", {
          packageId,
          version: "1.0.0",
          publicationStatus: "published",
          changelog: "Fixture",
          distTags: ["latest"],
          files: [],
          integritySha256: "a".repeat(64),
          createdAt: 1,
          createdBy: ownerUserId,
        });
        await ctx.db.patch(packageId, {
          latestReleaseId: releaseId,
          tags: { latest: releaseId },
          latestVersionSummary: { version: "1.0.0", changelog: "Fixture", createdAt: 1 },
        });
      }
    }
  });
  for (const [kind, family] of [
    ["plugin", "code-plugin"],
    ["template", "claw"],
  ] as const) {
    const { page } = await t.query(api.publishers.listPublishedPage, {
      handle,
      kind,
      paginationOpts: { cursor: null, numItems: 1 },
    });
    expect(page).toEqual([
      expect.objectContaining({
        slug: "@fixture-studio/" + family + "-visible",
        categories: ["productivity"],
      }),
    ]);
  }
  const combined = await t.query(api.publishers.listPublishedPage, {
    handle,
    paginationOpts: { cursor: null, numItems: 24 },
  });
  expect(combined.page).toHaveLength(2);
  expect(new Set(combined.page.map((item) => item.slug))).toEqual(
    new Set(["@fixture-studio/claw-visible", "@fixture-studio/code-plugin-visible"]),
  );
});

it("does not rank removed template URL filters against the unfiltered directory", async () => {
  const t = convexTest(schema, modules);
  expect(
    await t.query(api.categoryStandings.getPublicCategoryStanding, {
      kind: "template",
      category: "personal",
    }),
  ).toMatchObject({ items: [], complete: false });
});

it.each([
  "",
  "kind=plugin",
  "kind=unknown&category=other",
  "kind=template&category=personal",
  "kind=skill&category=unknown",
])("rejects an unknown or missing browse filter: %s", async (params) => {
  const t = convexTest(schema, modules);
  registerRateLimiter(t, "rateLimiterV2");
  expect((await t.fetch("/api/v1/packages/-/category-positions?" + params)).status).toBe(400);
});

it("uses the native category's curated prefix and keeps same-slug skills distinct", async () => {
  const t = convexTest(schema, modules);
  registerRateLimiter(t, "rateLimiterV2");
  const ids = await t.run(async (ctx) => {
    const insert = async (handle: string | undefined, highlighted: boolean) => {
      const ownerUserId = await ctx.db.insert("users", { handle, name: "Synthetic editor" });
      const id = await ctx.db.insert("skills", {
        slug: "shared",
        displayName: "Shared",
        categories: ["automation"],
        ownerUserId,
        badges: highlighted ? { highlighted: { at: 1, byUserId: ownerUserId } } : {},
        tags: {},
        stats: { downloads: highlighted ? 1 : 1000, comments: 0, stars: 0, versions: 0 },
        moderationStatus: "active",
        createdAt: 1,
        updatedAt: 1,
      });
      await syncSkillSearchDigestForSkill(ctx, await ctx.db.get(id));
      return id;
    };
    return [
      await insert(undefined, true),
      await insert("featured-studio", true),
      await insert("community-studio", false),
    ];
  });
  const positions = await t.query(api.categoryStandings.getPublicCategoryStanding, {
    kind: "skill",
    category: "automation",
  });
  expect(positions.items).toEqual([
    { key: ids[1], position: 1 },
    { key: ids[0], position: 2 },
    { key: ids[2], position: 3 },
  ]);
  const response = await t.fetch(
    "/api/v1/packages/-/category-positions?kind=skill&category=automation",
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    kind: "skill",
    category: "automation",
    asOf: expect.any(Number),
    complete: false,
    items: [
      { ref: "@featured-studio/shared", position: 1 },
      { ref: "@community-studio/shared", position: 3 },
    ],
  });
});
