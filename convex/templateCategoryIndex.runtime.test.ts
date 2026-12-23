/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */

import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { deflateSync, inflateSync, strFromU8, strToU8 } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { hashToken } from "./lib/tokens";
import schema from "./schema";

vi.mock("./lib/verifiedClientIp", () => ({
  getVerifiedClientIp: async () => "203.0.113.1",
}));

const modules = import.meta.glob("./**/*.ts");

async function fixture() {
  const t = convexTest({ schema, modules });
  registerRateLimiter(t, "rateLimiterV2");
  const { userId, publisherId } = await t.run(async (ctx) => {
    const createdUserId = await ctx.db.insert("users", { handle: "template-maker" });
    const createdPublisherId = await ctx.db.insert("publishers", {
      kind: "user",
      handle: "template-maker",
      displayName: "Template maker",
      linkedUserId: createdUserId,
      createdAt: 1,
      updatedAt: 1,
    });
    return { userId: createdUserId, publisherId: createdPublisherId };
  });
  const publish = (version: string, categories: string[], slug = "travel-planner") =>
    t.mutation(internal.packages.insertReleaseInternal, {
      actorUserId: userId,
      ownerUserId: userId,
      ownerPublisherId: publisherId,
      name: "@template-maker/" + slug,
      displayName: slug,
      family: "claw",
      version,
      changelog: "Local category regression fixture",
      tags: ["latest"],
      summary: "Plan a trip from owner-approved travel requirements.",
      categories,
      channel: "community",
      files: [],
      integritySha256: "a".repeat(64),
      sha256hash: "a".repeat(64),
      artifactKind: "npm-pack",
      clawpackSha256: "a".repeat(64),
      clawManifestSummary: {
        schemaVersion: 1,
        agent: { id: slug, name: slug },
        workspace: { bootstrapFiles: ["SOUL.md"], fileCount: 1 },
        packages: { skillCount: 0, pluginCount: 0 },
        mcpServerCount: 0,
        cronJobCount: 0,
      },
      verification: { tier: "source-linked", scope: "artifact-only", scanStatus: "clean" },
    });
  const listNames = async (search: string) => {
    const response = await t.fetch("/api/v1/packages?family=template&" + search);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: Array<{ name: string }> };
    return body.items.map((entry) => entry.name).sort();
  };
  const searchNames = async (search: string) => {
    const response = await t.fetch("/api/v1/packages/search?family=template&" + search);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { results: Array<{ package: { name: string } }> };
    return body.results.map((entry) => entry.package.name).sort();
  };
  return { t, publish, listNames, searchNames, userId };
}

describe("ranked public Template pages", () => {
  it("only projects profile standings metadata for a live directory-eligible Template", async () => {
    const { t, publish, userId } = await fixture();
    const pending = await publish("1.0.0", ["travel"], "staged");
    const withdrawn = await publish("1.0.0", ["travel"], "withdrawn");
    const foreign = await publish("1.0.0", ["travel"], "foreign");
    const visible = await publish("1.0.0", ["travel"], "visible");
    await t.run(async (ctx) => {
      await ctx.db.patch(pending.releaseId, { publicationStatus: "pending" });
      await ctx.db.patch(withdrawn.releaseId, { ownerDeletedAt: 1 });
      await ctx.db.patch(foreign.packageId, {
        name: "@another-studio/foreign",
        normalizedName: "@another-studio/foreign",
      });
    });
    const browse = await t.query(api.templateCatalogPage.get, { category: "travel", limit: 20 });
    expect(browse.items.map((item) => item.name)).toEqual(["@template-maker/visible"]);
    const token = "clh_standings-template-fixture";
    await t.run(async (ctx) => {
      await ctx.db.insert("apiTokens", {
        userId,
        label: "test",
        prefix: token.slice(0, 12),
        tokenHash: await hashToken(token),
        createdAt: 1,
      });
    });
    const response = await t.fetch(
      "/api/v1/packages/-/category-positions?kind=template&category=travel&publisher=template-maker",
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      publisher: "template-maker",
      kind: "template",
      category: "travel",
      asOf: expect.any(Number),
      complete: true,
      items: [{ ref: "@template-maker/visible", position: 1 }],
    });
    for (const opts of [
      {},
      { kind: "template" as const },
      { kind: "template" as const, cursor: "preindex:0" },
      { kind: "template" as const, cursor: "legacy:0" },
    ]) {
      const { page } = await t.query(api.publishers.listPublishedPage, {
        handle: "template-maker",
        kind: opts.kind,
        paginationOpts: { cursor: opts.cursor ?? null, numItems: 24 },
      });
      expect(page.filter((item) => item.publicCategoryListing).map((item) => item._id)).toEqual([
        visible.packageId,
      ]);
      for (const item of page.filter((row) => row._id !== visible.packageId)) {
        expect(item.slug).toBeUndefined();
        expect(item.categories).toBeUndefined();
      }
    }
  });
  it.each(["ranked", "package"])(
    "finds category-only Template matches in %s search",
    async (mode) => {
      const { t, publish, searchNames } = await fixture();
      await publish("1.0.0", ["household"], "daily-brief");
      await publish("1.0.0", ["other"], "weekly-brief");
      const names = async (q: string) => {
        if (mode === "package") return searchNames("q=" + q);
        const page = await t.query(api.templateCatalogPage.get, { q, limit: 20 });
        return page.items.map((item) => item.name);
      };
      expect(await names("household")).toEqual(["@template-maker/daily-brief"]);
      expect(await names("other")).toEqual([]);
    },
  );
  it("finds a rare published match beyond 500 unrelated legacy family rows", async () => {
    const { t, publish, userId } = await fixture();
    const { packageId } = await publish("1.0.0", ["travel"], "needle");
    await t.run(async (ctx) => {
      const source = (await ctx.db.get(packageId))!;
      const { _id, _creationTime, ...row } = source;
      for (let i = 0; i < 501; i++) {
        const name = "@template-maker/unrelated-" + i;
        await ctx.db.insert("packages", {
          ...row,
          templateRankIndexed: undefined,
          name,
          normalizedName: name,
          displayName: name,
          latestReleaseId: undefined,
        });
      }
    });
    // A publisher profile must not initiate the unbounded catalog traversal or
    // report the projected needle as #1 before ruling out higher legacy entries.
    expect(
      await t
        .withIdentity({ subject: userId })
        .query(api.categoryStandings.getPublisherCategoryStanding, {
          handle: "template-maker",
          kind: "template",
          category: "travel",
        }),
    ).toMatchObject({ items: [], complete: false });
    const response = await t.fetch("/api/v1/templates/catalog-page?q=needle");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      items: [{ name: "@template-maker/needle" }],
      nextCursor: null,
    });
  });
  it("does not carry a withdrawn name forward from a legacy frozen cursor", async () => {
    const { t, publish } = await fixture();
    await publish("1.0.0", ["travel"], "trip-first");
    const hidden = await publish("1.0.0", ["travel"], "trip-hidden");
    await t.run((ctx) => ctx.db.patch(hidden.releaseId, { publicationStatus: "pending" }));
    const bytes = deflateSync(
      strToU8(
        JSON.stringify([
          "trip",
          "",
          1,
          ["@template-maker/trip-first", "@template-maker/trip-hidden"],
        ]),
      ),
    );
    const cursor =
      "tr1." +
      btoa(String.fromCharCode(...bytes))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replaceAll("=", "");
    const page = await t.query(api.templateCatalogPage.get, { q: "trip", limit: 1, cursor });
    expect(page).toMatchObject({
      items: [{ name: "@template-maker/trip-first" }],
      nextCursor: null,
    });
  });
  it("finds a published legacy Template from the release pointer without a cached version summary", async () => {
    const { t, publish } = await fixture();
    const { packageId, releaseId } = await publish("1.0.0", ["travel"], "trip-legacy");
    await t.run(async (ctx) => {
      await ctx.db.patch(packageId, { latestVersionSummary: undefined });
      await ctx.db.patch(releaseId, { publicationStatus: undefined });
    });
    const result = await t.fetch("/api/v1/templates/catalog-page?q=trip-legacy");
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      items: [{ name: "@template-maker/trip-legacy", latestVersion: "1.0.0" }],
      nextCursor: null,
    });
  });
  it("retains the popularity order of a real publication snapshot while excluding withdrawn releases", async () => {
    const { t, publish, userId } = await fixture();
    const a = await publish("1.0.0", ["travel"], "trip-a");
    const b = await publish("1.0.0", ["travel"], "trip-b");
    const c = await publish("1.0.0", ["travel"], "trip-c");
    const d = await publish("1.0.0", ["travel"], "trip-d");
    const installs = async (id: typeof a.packageId, n: number) => {
      // Drive the actual metrics writer so popularity and its projection commit together.
      await t.run(async (ctx) => {
        for (let i = 0; i < n; i++)
          await ctx.db.insert("packageStatEvents", {
            packageId: id,
            kind: "install",
            occurredAt: Date.now(),
          });
      });
      await t.mutation(internal.packages.processPackageStatEventsInternal, { batchSize: n });
    };
    await installs(d.packageId, 9);
    await installs(c.packageId, 8);
    // The two zero-install Templates use the browse reader's canonical-name tie-break.
    expect(
      (
        await t
          .withIdentity({ subject: userId })
          .query(api.categoryStandings.getPublisherCategoryStanding, {
            handle: "template-maker",
            kind: "template",
            category: "travel",
          })
      ).items,
    ).toEqual([
      { key: "@template-maker/trip-d", position: 1 },
      { key: "@template-maker/trip-c", position: 2 },
      { key: "@template-maker/trip-a", position: 3 },
      { key: "@template-maker/trip-b", position: 4 },
    ]);
    const get = async (cursor?: string, q = "trip", category = "travel", limit = 1) => {
      const params = new URLSearchParams({ q, category, limit: String(limit) });
      if (cursor !== undefined) params.set("cursor", cursor);
      return t.fetch("/api/v1/templates/catalog-page?" + params);
    };
    const first = await get();
    expect(first.status).toBe(200);
    const page = await first.json();
    // An off-page raw administrative change must never leak the name from a stale projection.
    const packed = page.nextCursor.slice(4).replaceAll("-", "+").replaceAll("_", "/");
    const state = JSON.parse(
      strFromU8(inflateSync(Uint8Array.from(atob(packed), (ch) => ch.charCodeAt(0)))),
    );
    expect(state[3]).toHaveLength(3);
    expect(state[3].every((ref: unknown) => typeof ref === "number")).toBe(true);
    expect(page.items.map((i: { name: string }) => i.name)).toEqual(["@template-maker/trip-d"]);
    expect(typeof page.nextCursor).toBe("string");
    expect(page.nextCursor.length).toBeLessThanOrEqual(4096);
    for (const mismatch of [
      await get(page.nextCursor, "other"),
      await get(page.nextCursor, "trip", "household"),
      await get(page.nextCursor, "trip", "travel", 2),
      await get("broken"),
    ])
      expect(mismatch.status).toBe(400);
    // A new higher-ranked publication and a popularity change must not restart ranking.
    await publish("1.0.0", ["travel"], "trip-new");
    await installs(a.packageId, 99);
    const second = await (await get(page.nextCursor)).json();
    expect(second.items.map((i: { name: string }) => i.name)).toEqual(["@template-maker/trip-c"]);
    // A stale digest, including a reserved private release, is never authority to display it.
    await t.run(async (ctx) => {
      await ctx.db.patch(a.releaseId, { publicationStatus: "pending" });
    });
    const last = await (await get(second.nextCursor)).json();
    expect(last.items.map((i: { name: string }) => i.name)).toEqual(["@template-maker/trip-b"]);
    expect(last.nextCursor).toBeNull();
    await t.run(async (ctx) => {
      await ctx.db.patch(b.releaseId, { ownerDeletedAt: 1 });
    });
    const visible = await (await get(undefined, "trip", "travel", 20)).json();
    expect(visible.items.map((i: { name: string }) => i.name)).toEqual([
      "@template-maker/trip-d",
      "@template-maker/trip-c",
      "@template-maker/trip-new",
    ]);
  });
});

describe("Template publication category indexing", () => {
  it("preserves the assigned category through real publication triggers and public HTTP discovery", async () => {
    const { t, publish } = await fixture();
    const { packageId } = await publish("1.0.0", ["travel"]);
    const readProjection = () =>
      t.run(async (ctx) => ({
        pkg: await ctx.db.get(packageId),
        digest: await ctx.db
          .query("packageSearchDigest")
          .withIndex("by_package", (q) => q.eq("packageId", packageId))
          .unique(),
        pluginFacets: await ctx.db
          .query("packagePluginCategorySearchDigest")
          .withIndex("by_package", (q) => q.eq("packageId", packageId))
          .collect(),
      }));
    const before = await readProjection();
    expect(before.pkg?.categories).toEqual(["travel"]);
    expect(before.digest?.categories).toEqual(before.pkg?.categories);
    expect(before.digest?.pluginCategoryTags).toEqual([]);
    expect(before.pluginFacets).toEqual([]);

    const response = await t.fetch("/api/v1/packages?family=template&category=travel");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      items: [{ name: "@template-maker/travel-planner", categories: ["travel"] }],
    });
    const search = await t.fetch(
      "/api/v1/packages/search?family=template&q=travel&category=travel",
    );
    expect(search.status).toBe(200);
    expect(await search.json()).toMatchObject({
      results: [{ package: { name: "@template-maker/travel-planner", categories: ["travel"] } }],
    });
    const other = await t.query(api.packages.listPublicPage, {
      family: "template",
      category: "other",
      paginationOpts: { cursor: null, numItems: 10 },
    });
    expect(other.page).toEqual([]);

    await publish("1.1.0", ["household"]);
    expect((await readProjection()).digest?.categories).toEqual(["household"]);
    const oldCategory = await t.query(api.packages.listPublicPage, {
      family: "template",
      category: "travel",
      paginationOpts: { cursor: null, numItems: 10 },
    });
    expect(oldCategory.page).toEqual([]);
    const newCategory = await t.query(api.packages.listPublicPage, {
      family: "template",
      category: "household",
      paginationOpts: { cursor: null, numItems: 10 },
    });
    expect(newCategory.page.map((entry) => entry.name)).toEqual(["@template-maker/travel-planner"]);
  });
});

// Listings that were not rewritten when the taxonomy changed, including every first-party
// Template, still store removed slugs, and released OpenClaw clients still request them.
describe("removed Template categories", () => {
  async function legacyFixture() {
    const f = await fixture();
    await f.publish("1.0.0", ["personal", "productivity"], "day-planner");
    await f.publish("1.0.0", ["finance"], "budget-coach");
    await f.publish("1.0.0", ["household"], "meal-planner");
    await f.publish("1.0.0", ["entertainment"], "game-night");
    return f;
  }

  it("still filters lists and searches by a removed slug instead of failing", async () => {
    const { listNames, searchNames } = await legacyFixture();
    expect(await listNames("category=personal")).toEqual(["@template-maker/day-planner"]);
    expect(await listNames("category=finance")).toEqual(["@template-maker/budget-coach"]);
    // A removed slug nothing stores is an empty category, not the whole catalog.
    expect(await listNames("category=governance")).toEqual([]);
    expect(await listNames("category=people")).toEqual([]);
    expect(await searchNames("q=planner&category=personal")).toEqual([
      "@template-maker/day-planner",
    ]);
    expect(await searchNames("q=planner&category=people")).toEqual([]);
    // The router's own path, reached with a parameter the narrow reader does not own.
    expect(await listNames("category=personal&sort=updated")).toEqual([
      "@template-maker/day-planner",
    ]);
  });

  it("lists the new categories and keeps a multi-category listing under each stored slug", async () => {
    const { listNames } = await legacyFixture();
    expect(await listNames("category=household")).toEqual(["@template-maker/meal-planner"]);
    expect(await listNames("category=entertainment")).toEqual(["@template-maker/game-night"]);
    expect(await listNames("category=productivity")).toEqual(["@template-maker/day-planner"]);
  });

  it("still rejects a slug that was never a Template category", async () => {
    const { t } = await legacyFixture();
    for (const path of [
      "/api/v1/packages?family=template&category=marketing",
      "/api/v1/packages?family=template&category=marketing&sort=updated",
      "/api/v1/packages/search?family=template&q=planner&category=marketing",
    ]) {
      const response = await t.fetch(path);
      expect(response.status).toBe(400);
      expect(await response.text()).toBe("Invalid Template category");
    }
  });

  it("omits removed slugs from the overview while their listings stay installable", async () => {
    const { t } = await legacyFixture();
    const response = await t.fetch("/api/v1/templates/overview?limit=8");
    expect(response.status).toBe(200);
    const overview = (await response.json()) as {
      complete: boolean;
      sections: Array<{ category: string; items: Array<{ name: string }> }>;
    };
    expect(overview.complete).toBe(true);
    // Taxonomy order, with no row for personal or finance.
    expect(overview.sections.map((section) => section.category)).toEqual([
      "household",
      "entertainment",
      "productivity",
    ]);
    expect(overview.sections.flatMap((section) => section.items.map((item) => item.name))).toEqual([
      "@template-maker/meal-planner",
      "@template-maker/game-night",
      "@template-maker/day-planner",
    ]);
    const detail = await t.fetch("/api/v1/packages/@template-maker%2Fbudget-coach");
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ package: { categories: ["finance"] } });
  });
});
