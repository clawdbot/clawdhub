/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { expect, it, vi } from "vitest";
vi.mock("./lib/verifiedClientIp", () => ({ getVerifiedClientIp: async () => "203.0.113.1" }));
import { api } from "./_generated/api";
import { syncSkillSearchDigestForSkill } from "./lib/skillSearchDigest";
import { hashToken } from "./lib/tokens";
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

const token = "clh_test-standings-reader";
const headers = { Authorization: `Bearer ${token}` };
async function reader() {
  const t = convexTest(schema, modules);
  registerRateLimiter(t, "rateLimiterV2");
  const ids = await t.run(async (ctx) => {
    const actor = await ctx.db.insert("users", { handle: "editor" });
    const stranger = await ctx.db.insert("users", { handle: "stranger", role: "admin" });
    const publisherId = await ctx.db.insert("publishers", {
      kind: "org",
      handle: "studio",
      displayName: "Studio",
      createdAt: 1,
      updatedAt: 1,
    });
    const membership = await ctx.db.insert("publisherMembers", {
      publisherId,
      userId: actor,
      role: "publisher",
      createdAt: 1,
      updatedAt: 1,
    });
    await ctx.db.insert("apiTokens", {
      userId: actor,
      label: "test",
      prefix: token.slice(0, 12),
      tokenHash: await hashToken(token),
      createdAt: 1,
    });
    return { actor, stranger, membership, publisherId };
  });
  return { t, ...ids, session: t.withIdentity({ subject: ids.actor }) };
}

it("checks the current publisher role on every read even for staff and existing tokens", async () => {
  const { t, session, stranger, actor, membership } = await reader();
  const query = api.categoryStandings.getPublisherCategoryStanding;
  const args = { kind: "plugin" as const, category: "memory", handle: "studio" };
  const path = "/api/v1/packages/-/category-positions?kind=plugin&category=memory&publisher=studio";
  await expect(t.query(query, args)).rejects.toThrow(/Unauthorized/);
  const other = t.withIdentity({ subject: stranger });
  await expect(other.query(query, args)).rejects.toThrow(/Forbidden/);
  const spoofed = { ...args, actorUserId: actor };
  await expect(other.query(query, spoofed)).rejects.toThrow();
  await expect(session.query(query, args)).resolves.toMatchObject({ items: [] });
  expect((await t.fetch(path, { headers })).status).toBe(200);
  await t.run((ctx) => ctx.db.delete(membership));
  await expect(session.query(query, args)).rejects.toThrow(/Forbidden/);
  const denied = await t.fetch(path, { headers });
  expect(denied.status).toBe(403);
  expect(denied.headers.get("cache-control")).toContain("no-store");
  expect(await denied.text()).not.toContain("items");
});

it("rejects a former owner with a stale personal publisher id after relinking", async () => {
  const { t, actor, stranger, session } = await reader();
  const personalId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("publishers", {
      kind: "user",
      handle: "personal",
      displayName: "Personal",
      linkedUserId: actor,
      createdAt: 1,
      updatedAt: 1,
    });
    await ctx.db.patch(actor, { personalPublisherId: id });
    return id;
  });
  const query = api.categoryStandings.getPublisherCategoryStanding;
  const args = { handle: "personal", kind: "skill" as const, category: "automation" };
  await expect(session.query(query, args)).resolves.toMatchObject({ items: [] });
  await t.run((ctx) => ctx.db.patch(personalId, { linkedUserId: stranger }));
  await expect(session.query(query, args)).rejects.toThrow(/Forbidden/);
  await expect(t.withIdentity({ subject: stranger }).query(query, args)).resolves.toMatchObject({
    items: [],
  });
});

it("does not rank removed template URL filters against the unfiltered directory", async () => {
  const { session } = await reader();
  expect(
    await session.query(api.categoryStandings.getPublisherCategoryStanding, {
      handle: "studio",
      kind: "template",
      category: "personal",
    }),
  ).toMatchObject({ items: [], complete: false });
});

it.each([
  "",
  "kind=plugin",
  "kind=plugin&category=other&publisher=studio",
  "kind=unknown&category=other",
  "kind=template&category=personal",
  "kind=skill&category=unknown",
])("rejects an unknown or missing browse filter: %s", async (params) => {
  const { t } = await reader();
  expect(
    (await t.fetch("/api/v1/packages/-/category-positions?publisher=studio&" + params, { headers }))
      .status,
  ).toBe(400);
});

it("uses the native category's curated prefix and keeps same-slug skills distinct", async () => {
  const { t, session, publisherId, actor } = await reader();
  const ids = await t.run(async (ctx) => {
    const insert = async (handle: string | undefined, highlighted: boolean) => {
      const ownerUserId =
        handle === "studio"
          ? actor
          : await ctx.db.insert("users", { handle, name: "Synthetic editor" });
      const id = await ctx.db.insert("skills", {
        ownerPublisherId: handle === "studio" ? publisherId : undefined,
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
      await insert("studio", false),
    ];
  });
  const positions = await session.query(api.categoryStandings.getPublisherCategoryStanding, {
    handle: "studio",
    kind: "skill",
    category: "automation",
  });
  expect(positions.items).toEqual([{ key: ids[2], position: 3 }]);
  const response = await t.fetch(
    "/api/v1/packages/-/category-positions?kind=skill&category=automation&publisher=studio",
    { headers },
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("Vary")).toContain("Authorization");
  expect(await response.json()).toMatchObject({
    publisher: "studio",
    kind: "skill",
    category: "automation",
    asOf: expect.any(Number),
    items: [{ ref: "@studio/shared", position: 3 }],
  });
});

it("never returns positions to anonymous clients, including the previous public URL", async () => {
  const t = convexTest(schema, modules);
  registerRateLimiter(t, "rateLimiterV2");
  for (const suffix of ["", "&publisher=fixture"]) {
    const response = await t.fetch(
      "/api/v1/packages/-/category-positions?kind=skill&category=automation" + suffix,
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const message = await response.text();
    expect(message).not.toContain("items");
    if (!suffix) {
      expect(message).toContain("0.28.3");
      expect(message).toContain("--publisher <handle>");
      expect(message).not.toContain("clawhub login");
    } else expect(message).toContain("clawhub login");
  }
});
