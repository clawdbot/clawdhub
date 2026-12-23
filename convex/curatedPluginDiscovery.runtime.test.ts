/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */

import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { ApiV1PluginOverviewResponseSchema, parseArk } from "clawhub-schema";
import { convexTest } from "convex-test";
import { describe, expect, it, onTestFinished, vi } from "vitest";
vi.mock("./lib/verifiedClientIp", () => ({ getVerifiedClientIp: async () => "203.0.113.1" }));
import { api, internal } from "./_generated/api";
import { upsertPackageSearchDigest } from "./lib/packageSearchDigest";
import { extractPackageDigestFields } from "./lib/packageSearchDigestProjection";
import { isEnglishPluginListing } from "./lib/pluginDiscovery";
import { hashToken } from "./lib/tokens";
import schema from "./schema";

const scanLimit = vi.hoisted(() => ({ rows: null as number | null }));
vi.mock("./lib/packageCatalogRead", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/packageCatalogRead")>();
  return {
    ...actual,
    get MAX_PUBLIC_LIST_FILTER_SCAN_DOCUMENTS() {
      return scanLimit.rows ?? actual.MAX_PUBLIC_LIST_FILTER_SCAN_DOCUMENTS;
    },
  };
});

const modules = import.meta.glob("./**/*.ts");
type Fixture = {
  name: string;
  downloads: number;
  category?: string;
  official?: boolean;
  officialPublisherKind?: "org" | "user";
  family?: "code-plugin" | "bundle-plugin";
  title?: string;
  private?: boolean;
  blocked?: boolean;
  topic?: string;
};

async function setup(fixtures: Fixture[], defaultCategory = "memory") {
  const t = convexTest(schema, modules);
  registerRateLimiter(t, "rateLimiterV2");
  await t.run(async (ctx) => {
    const ownerUserId = await ctx.db.insert("users", { handle: "fixture-publisher" });
    for (const [index, fixture] of fixtures.entries()) {
      const ownerPublisherId = fixture.officialPublisherKind
        ? await ctx.db.insert("publishers", {
            kind: fixture.officialPublisherKind,
            handle: `fixture-${index}`,
            displayName: `Fixture ${index}`,
            linkedUserId: fixture.officialPublisherKind === "user" ? ownerUserId : undefined,
            createdAt: 1,
            updatedAt: 1,
          })
        : undefined;
      if (ownerPublisherId) {
        await ctx.db.insert("officialPublishers", {
          publisherId: ownerPublisherId,
          createdAt: 1,
          updatedAt: 1,
        });
      }
      const packageId = await ctx.db.insert("packages", {
        name: fixture.name,
        normalizedName: fixture.name,
        displayName: fixture.title ?? "Research assistant",
        summary:
          "Search the web and summarize research findings with citations to the original sources.",
        family: fixture.family ?? "code-plugin",
        ownerUserId,
        ownerPublisherId,
        channel: fixture.private ? "private" : fixture.official ? "official" : "community",
        isOfficial: fixture.official ?? false,
        scanStatus: fixture.blocked ? "malicious" : "clean",
        categories: [fixture.category ?? defaultCategory],
        topics: fixture.topic ? [fixture.topic] : undefined,
        tags: {},
        stats: { downloads: fixture.downloads, installs: 0, stars: 0, versions: 1 },
        latestVersionSummary: { version: "1.0.0", createdAt: 1, changelog: "Fixture" },
        createdAt: index + 1,
        updatedAt: index + 1,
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
        verification: {
          tier: "source-linked",
          scope: "artifact-only",
          scanStatus: fixture.blocked ? "malicious" : "clean",
        },
      });
      await ctx.db.patch(packageId, { latestReleaseId: releaseId, tags: { latest: releaseId } });
      const pkg = await ctx.db.get(packageId);
      if (!pkg) throw new Error("Missing fixture");
      await upsertPackageSearchDigest(ctx, extractPackageDigestFields(pkg));
    }
  });
  return t;
}

const readerToken = "clh_standings-plugin-fixture";
const readerHeaders = { Authorization: `Bearer ${readerToken}` };
async function ownerSession(t: Awaited<ReturnType<typeof setup>>) {
  const id = await t.run(async (ctx) => {
    const user = await ctx.db.query("users").first();
    if (!user) throw new Error("Fixture missing");
    await ctx.db.insert("publishers", {
      kind: "user",
      handle: "fixture-publisher",
      linkedUserId: user._id,
      displayName: "Fixture",
      createdAt: 1,
      updatedAt: 1,
    });
    await ctx.db.insert("apiTokens", {
      userId: user._id,
      label: "test",
      prefix: readerToken.slice(0, 12),
      tokenHash: await hashToken(readerToken),
      createdAt: 1,
    });
    return user._id;
  });
  return t.withIdentity({ subject: id });
}

describe("curated plugin discovery", () => {
  it("uses the merged anonymous download feed, not curated tiers, for Other", async () => {
    const t = await setup(
      [
        { name: "small-official", downloads: 1, official: true },
        { name: "large-bundle", downloads: 10, family: "bundle-plugin" },
        { name: "code", downloads: 5 },
      ],
      "other",
    );
    const browse = await t.fetch("/api/v1/plugins?category=other&sort=downloads&limit=25");
    expect((await browse.json()).items.map((item: { name: string }) => item.name)).toEqual([
      "large-bundle",
      "code",
      "small-official",
    ]);
    expect(
      await (
        await ownerSession(t)
      ).query(api.categoryStandings.getPublisherCategoryStanding, {
        handle: "fixture-publisher",
        kind: "plugin",
        category: "other",
      }),
    ).toMatchObject({
      items: [
        { key: "large-bundle", position: 1 },
        { key: "code", position: 2 },
        { key: "small-official", position: 3 },
      ],
      complete: true,
    });
  });
  it("excludes other publishers even with the same uploader, retaining original ordinals", async () => {
    const t = await setup([
      { name: "foreign", officialPublisherKind: "org", downloads: 100 },
      { name: "mine", downloads: 1 },
    ]);
    const session = await ownerSession(t);
    const args = { kind: "plugin" as const, category: "memory", handle: "fixture-publisher" };
    expect(
      (await session.query(api.categoryStandings.getPublisherCategoryStanding, args)).items,
    ).toEqual([{ key: "mine", position: 2 }]);
    const res = await t.fetch(
      "/api/v1/packages/-/category-positions?kind=plugin&category=memory&publisher=fixture-publisher",
      { headers: readerHeaders },
    );
    expect((await res.json()).items).toEqual([{ ref: "mine", position: 2 }]);
    await expect(
      session.query(api.categoryStandings.getPublisherCategoryStanding, {
        ...args,
        handle: "fixture-0",
      }),
    ).rejects.toThrow(/Forbidden/);
  });
  it("dates publisher category positions in browse order, not shared download ranks", async () => {
    const t = await setup(
      [
        { name: "hidden", downloads: 999, private: true },
        { name: "blocked-first", downloads: 998, blocked: true },
        { name: "z-tied", downloads: 30 },
        { name: "a-tied", downloads: 30, family: "bundle-plugin" },
        { name: "official-first", downloads: 1, official: true },
      ],
      "research",
    );
    const positions = await (
      await ownerSession(t)
    ).query(api.categoryStandings.getPublisherCategoryStanding, {
      handle: "fixture-publisher",
      kind: "plugin",
      category: "research",
    });
    expect(positions).toEqual({
      asOf: expect.any(Number),
      complete: true,
      items: [
        { key: "official-first", position: 1 },
        { key: "a-tied", position: 2 },
        { key: "z-tied", position: 3 },
      ],
    });
    const response = await t.fetch(
      "/api/v1/packages/-/category-positions?kind=plugin&category=research&publisher=fixture-publisher",
      { headers: readerHeaders },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      publisher: "fixture-publisher",
      kind: "plugin",
      category: "research",
      asOf: expect.any(Number),
      complete: true,
      items: [
        { ref: "official-first", position: 1 },
        { ref: "a-tied", position: 2 },
        { ref: "z-tied", position: 3 },
      ],
    });
  });
  it.each(["plugins", "code-plugins", "bundle-plugins"])(
    "makes anonymous curated %s pages cacheable without exposing private or blocked entries",
    async (route) => {
      const t = await setup([
        { name: "public-code", downloads: 3 },
        { name: "public-bundle", downloads: 2, family: "bundle-plugin" },
        { name: "private", downloads: 100, private: true },
        { name: "blocked", downloads: 99, blocked: true },
      ]);
      const response = await t.fetch(
        `/api/v1/${route}?curated=true&category=memory&sort=downloads&limit=1`,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe(
        "public, max-age=60, s-maxage=300, stale-while-revalidate=3600",
      );
      const payload = await response.json();
      expect(payload.items.map((item: { name: string }) => item.name)).toEqual([
        route === "bundle-plugins" ? "public-bundle" : "public-code",
      ]);
    },
  );

  it.each<{ headers: Record<string, string>; query: string }>([
    { headers: { Authorization: "Bearer invalid-fixture-token" }, query: "" },
    { headers: { Cookie: "fixture=session" }, query: "" },
    { headers: {}, query: "&channel=private" },
  ])("does not share curated responses with credentials or private filters: %j", async (input) => {
    const t = await setup([{ name: "public", downloads: 1 }]);
    const response = await t.fetch(
      `/api/v1/plugins?curated=true&category=memory&sort=downloads${input.query}`,
      { headers: input.headers },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("keeps non-curated requests and invalid curated requests uncacheable", async () => {
    const t = await setup([{ name: "public", downloads: 1 }]);
    for (const [query, status] of [
      ["category=memory&sort=downloads", 200],
      ["curated=true&category=memory&sort=trending", 400],
    ] as const) {
      const response = await t.fetch(`/api/v1/plugins?${query}`);
      expect(response.status).toBe(status);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    }
  });

  it("keeps authenticated curated reads fresh and public-only even for the private package owner", async () => {
    const t = await setup([
      { name: "public", downloads: 1 },
      { name: "private", downloads: 100, private: true },
    ]);
    const token = "clh_disposable-curated-cache-fixture";
    await t.run(async (ctx) => {
      const user = await ctx.db.query("users").first();
      if (!user) throw new Error("Missing fixture owner");
      await ctx.db.insert("apiTokens", {
        userId: user._id,
        label: "Fixture",
        prefix: token.slice(0, 12),
        tokenHash: await hashToken(token),
        createdAt: Date.now(),
      });
    });
    const response = await t.fetch("/api/v1/plugins?curated=true&category=memory&sort=downloads", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    // Admitted requests carry no rate-limit headers.
    expect(response.headers.get("RateLimit-Limit")).toBeNull();
    expect((await response.json()).items.map((item: { name: string }) => item.name)).toEqual([
      "public",
    ]);
  });

  it("round-trips a Unicode topic through the public curated cursor", async () => {
    const t = await setup([
      { name: "first", downloads: 2, topic: "研究" },
      { name: "second", downloads: 1, topic: "研究" },
    ]);
    const url =
      "/api/v1/plugins?curated=true&category=memory&sort=downloads&limit=1&topic=" +
      encodeURIComponent("研究");
    const first = await t.fetch(url);
    expect(first.status).toBe(200);
    expect(first.headers.get("Cache-Control")).toContain("s-maxage=300");
    const payload = await first.json();
    expect(payload.items.map((item: { name: string }) => item.name)).toEqual(["first"]);
    const second = await t.fetch(url + "&cursor=" + encodeURIComponent(payload.nextCursor));
    expect(second.status).toBe(200);
    expect(second.headers.get("Cache-Control")).toBe(first.headers.get("Cache-Control"));
    expect((await second.json()).items.map((item: { name: string }) => item.name)).toEqual([
      "second",
    ]);
  });

  it("continues legacy cursors in their original multilingual tail order and category", async () => {
    const t = await setup([
      { name: "first", downloads: 10, category: "research" },
      { name: "second", title: "社媒数据助手", downloads: 9, category: "research" },
      { name: "lower-official", downloads: 8, category: "research", official: true },
    ]);
    // The unversioned payload before preview cursors; don't use the current encoder here.
    const cursor = btoa(
      encodeURIComponent(
        JSON.stringify({
          scope: '["research",null,null,null,null,null,false]',
          pinOffset: 0,
          downloads: 10,
          name: "first",
        }),
      ),
    );
    const url =
      "/api/v1/plugins?curated=true&sort=downloads&category=research&cursor=" +
      encodeURIComponent(cursor);
    const response = await t.fetch(url);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      items: [{ name: "second" }, { name: "lower-official" }],
      nextCursor: null,
    });
    await expect(
      t.query(internal.packages.listPluginDiscoveryCategoryInternal, {
        category: "memory",
        paginationOpts: { cursor, numItems: 100 },
      }),
    ).rejects.toThrow("Invalid curated category cursor");
  });

  it("ranks Memory officials by downloads without pinning former picks on the overview", async () => {
    const t = await setup([
      ...Array.from({ length: 12 }, (_, index) => ({
        name: `community-${index}`,
        downloads: 1000 - index,
      })),
      { name: "@honcho-ai/openclaw-honcho", downloads: 1, official: true },
      { name: "@mem0/openclaw-mem0", downloads: 2 },
      { name: "@supermemory/openclaw-supermemory", downloads: 9999, title: "社媒数据助手" },
      { name: "z-official", downloads: 3, official: true, family: "bundle-plugin" },
      { name: "a-org-official", downloads: 3, officialPublisherKind: "org" },
      { name: "low-official", downloads: 0, official: true },
      { name: "non-english-official", downloads: 9999, official: true, title: "社媒数据助手" },
    ]);
    const response = await t.fetch("/api/v1/plugins/overview");
    expect(response.status).toBe(200);
    const { items } = await response.json();
    expect(items.map((row: { name: string }) => row.name)).toEqual([
      "a-org-official",
      "z-official",
      "@honcho-ai/openclaw-honcho",
      "low-official",
      "community-0",
      "community-1",
      "community-2",
      "community-3",
    ]);
  });

  it.each([
    { label: "sparse official tail", officials: 2, pins: false },
    { label: "no officials", officials: 0, pins: false },
    { label: "pinned underfilled shelf", officials: 2, pins: true },
    { label: "full official shelf", officials: 10, pins: false },
  ])("fills the default overview after 505 community rows: $label", async ({ officials, pins }) => {
    const officialFixtures: Fixture[] = Array.from({ length: officials }, (_, index) => ({
      name: `official-${index.toString().padStart(2, "0")}`,
      downloads: 0,
      ...(index % 2 === 0 ? { official: true } : { officialPublisherKind: "org" as const }),
    }));
    const pin = "@openclaw/telegram";
    const t = await setup(
      [
        ...Array.from({ length: 505 }, (_, index) => ({
          name: `community-${index.toString().padStart(3, "0")}`,
          downloads: 1000,
        })),
        ...(pins ? [{ name: pin, downloads: 0 }] : []),
        ...officialFixtures,
      ],
      "channels",
    );
    const response = await t.fetch("/api/v1/plugins/overview");
    expect(response.status).toBe(200);
    const payload = parseArk(ApiV1PluginOverviewResponseSchema, await response.json(), "overview");
    expect(payload.categories.find((category) => category.slug === "channels")).not.toHaveProperty(
      "previewCursor",
    );
    expect(payload.items.map((item) => item.name)).toEqual(
      [
        ...(pins ? [pin] : []),
        ...officialFixtures.map((fixture) => fixture.name),
        ...Array.from(
          { length: 8 },
          (_, index) => `community-${index.toString().padStart(3, "0")}`,
        ),
      ].slice(0, 8),
    );
  });

  it.each([1, 2, 3])(
    "orders Memory by official status then downloads across HTTP pages of %i",
    async (limit) => {
      const t = await setup([
        { name: "z-community", downloads: 1000, family: "bundle-plugin" },
        { name: "z-official", downloads: 12, official: true, family: "bundle-plugin" },
        { name: "a-low-official", downloads: 1, official: true },
        { name: "a-community", downloads: 1000 },
        { name: "b-org-official", downloads: 12, officialPublisherKind: "org" },
        { name: "personal-badge", downloads: 5000, officialPublisherKind: "user" },
        { name: "@openclaw/unendorsed", downloads: 99 },
        { name: "c-community", downloads: 12 },
        { name: "@honcho-ai/openclaw-honcho", downloads: 0, official: true },
        { name: "@mem0/openclaw-mem0", downloads: 10000 },
        { name: "@supermemory/openclaw-supermemory", downloads: 10000, blocked: true },
        { name: "@hyperspell/openclaw-hyperspell", downloads: 10000, private: true },
        { name: "@cognee/cognee-openclaw", downloads: 10000, category: "research" },
        { name: "wrong-category", downloads: 10000, official: true, category: "research" },
      ]);
      const names: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 15; page++) {
        const response = await t.fetch(
          `/api/v1/plugins?curated=true&category=memory&sort=downloads&limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        );
        expect(response.status).toBe(200);
        const payload = await response.json();
        expect(payload.items.length).toBeLessThanOrEqual(limit);
        expect(payload.categories[0].pinnedPackages).toEqual([]);
        names.push(...payload.items.map((item: { name: string }) => item.name));
        expect(payload.nextCursor).not.toBe(cursor);
        cursor = payload.nextCursor;
        if (!cursor) break;
      }
      expect(cursor).toBeNull();
      expect(names).toEqual([
        "b-org-official",
        "z-official",
        "a-low-official",
        "@honcho-ai/openclaw-honcho",
        "@mem0/openclaw-mem0",
        "personal-badge",
        "a-community",
        "z-community",
        "@openclaw/unendorsed",
        "c-community",
      ]);
    },
  );

  it("filters homepage language before backfilling eight research cards while keeping category browse complete", async () => {
    const t = await setup([
      { name: "non-english", title: "社媒数据助手", downloads: 10000, category: "research" },
      ...Array.from({ length: 10 }, (_, index) => ({
        name: `research-${index}`,
        downloads: 100 - index,
        category: "research",
      })),
      { name: "misc", downloads: 20000, category: "other" },
    ]);
    const response = await t.fetch("/api/v1/plugins/overview");
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.categories.map((category: { slug: string }) => category.slug)).not.toContain(
      "other",
    );
    expect(payload.categories.map((category: { slug: string }) => category.slug)).toContain(
      "computer-use",
    );
    expect(
      payload.categories.find((category: { slug: string }) => category.slug === "models")
        .pinnedPackages,
    ).toEqual([
      "@openclaw/openai-provider",
      "@openclaw/anthropic-provider",
      "@openclaw/google-plugin",
    ]);
    expect(
      payload.items
        .filter((item: { categories: string[] }) => item.categories.includes("research"))
        .map((item: { name: string }) => item.name),
    ).toEqual(Array.from({ length: 8 }, (_, index) => `research-${index}`));
    expect((await t.fetch("/api/v1/packages/@fixture-publisher/non-english")).status).toBe(200);
    const browse = await t.fetch(
      "/api/v1/plugins?curated=true&category=research&sort=downloads&limit=100",
    );
    expect(browse.status).toBe(200);
    expect((await browse.json()).items.map((item: { name: string }) => item.name)).toEqual([
      "non-english",
      ...Array.from({ length: 10 }, (_, index) => `research-${index}`),
    ]);
  });

  it.each([
    {
      route: "plugins",
      filter: "isOfficial=true",
      names: ["org-other-topic", "explicit", "org", "@honcho-ai/openclaw-honcho"],
    },
    { route: "plugins", filter: "isOfficial=false", names: ["community", "@mem0/openclaw-mem0"] },
    {
      route: "plugins",
      filter: "channel=community",
      names: ["org-other-topic", "org", "community", "@mem0/openclaw-mem0"],
    },
    {
      route: "plugins",
      filter: "topic=research",
      names: ["explicit", "org", "@honcho-ai/openclaw-honcho", "community"],
    },
    {
      route: "plugins",
      filter: "isOfficial=true&channel=community&topic=research",
      names: ["org"],
    },
    {
      route: "code-plugins",
      filter: "",
      names: ["org-other-topic", "explicit", "@honcho-ai/openclaw-honcho"],
    },
    { route: "bundle-plugins", filter: "", names: ["org", "community", "@mem0/openclaw-mem0"] },
  ])(
    "preserves $route filters ($filter) within the curated tiers",
    async ({ route, filter, names }) => {
      const t = await setup([
        { name: "@honcho-ai/openclaw-honcho", downloads: 0, official: true, topic: "research" },
        { name: "@mem0/openclaw-mem0", downloads: 1, family: "bundle-plugin" },
        { name: "explicit", downloads: 4, official: true, topic: "research" },
        {
          name: "org",
          downloads: 3,
          officialPublisherKind: "org",
          family: "bundle-plugin",
          topic: "research",
        },
        { name: "community", downloads: 99, family: "bundle-plugin", topic: "research" },
        { name: "org-other-topic", downloads: 999, officialPublisherKind: "org" },
        {
          name: "other-category",
          downloads: 9999,
          category: "research",
          official: true,
          topic: "research",
        },
      ]);
      const response = await t.fetch(
        `/api/v1/${route}?curated=true&category=memory&sort=downloads&limit=100&${filter}`,
      );
      expect(response.status).toBe(200);
      expect((await response.json()).items.map((item: { name: string }) => item.name)).toEqual(
        names,
      );
    },
  );

  it("continues sparse official scans without skipping tied community rows", async () => {
    const t = await setup([
      ...Array.from({ length: 505 }, (_, i) => ({ name: `community-${i}`, downloads: 1000 })),
      { name: "low-official", downloads: 0, official: true },
    ]);
    const url = "/api/v1/plugins?curated=true&category=memory&sort=downloads&limit=1";
    const first = await t.fetch(url);
    expect(first.status).toBe(200);
    const payload = await first.json();
    expect(payload.items).toEqual([]);
    expect(payload.nextCursor).toEqual(expect.any(String));
    expect(
      await (
        await ownerSession(t)
      ).query(api.categoryStandings.getPublisherCategoryStanding, {
        handle: "fixture-publisher",
        kind: "plugin",
        category: "memory",
      }),
    ).toMatchObject({ items: [], complete: false });
    const apiPage = await t.fetch(
      "/api/v1/packages/-/category-positions?kind=plugin&category=memory&publisher=fixture-publisher",
      { headers: readerHeaders },
    );
    expect(await apiPage.json()).toMatchObject({ items: [], complete: false });
    const second = await t.fetch(url + "&cursor=" + encodeURIComponent(payload.nextCursor));
    expect(second.status).toBe(200);
    const next = await second.json();
    expect(next.items.map((item: { name: string }) => item.name)).toEqual(["low-official"]);
    const third = await t.fetch(url + "&cursor=" + encodeURIComponent(next.nextCursor));
    expect(third.status).toBe(200);
    expect((await third.json()).items.map((item: { name: string }) => item.name)).toEqual([
      "community-0",
    ]);
    const overview = await t.fetch("/api/v1/plugins/overview?previewCursors=true");
    expect(overview.status).toBe(200);
    const shelf = parseArk(ApiV1PluginOverviewResponseSchema, await overview.json(), "overview");
    // Canonical names ascend within the tied community tier.
    expect(shelf.items.map((item) => item.name)).toEqual([
      "low-official",
      "community-0",
      "community-1",
      "community-10",
      "community-100",
      "community-101",
      "community-102",
      "community-103",
    ]);
    const cursor = shelf.categories.find((category) => category.slug === "memory")?.previewCursor;
    expect(cursor).toEqual(expect.any(String));
    const continuation = await t.fetch(url + "&cursor=" + encodeURIComponent(cursor!));
    expect(continuation.status).toBe(200);
    expect((await continuation.json()).items.map((item: { name: string }) => item.name)).toEqual([
      "community-104",
    ]);
  });

  it("uses live organization badges without requiring a category digest refresh", async () => {
    const t = await setup([
      ...Array.from({ length: 505 }, (_, index) => ({
        name: `community-${index}`,
        downloads: 1000,
      })),
      { name: "inherited", downloads: 0, officialPublisherKind: "org" },
      { name: "personal", downloads: 1, officialPublisherKind: "user" },
      { name: "private-official", downloads: 0, official: true, private: true },
      { name: "blocked-official", downloads: 0, official: true, blocked: true },
      { name: "foreign-official", downloads: 0, official: true, title: "社媒数据助手" },
    ]);
    const names = async () => {
      const response = await t.fetch("/api/v1/plugins/overview");
      expect(response.status).toBe(200);
      const payload = parseArk(
        ApiV1PluginOverviewResponseSchema,
        await response.json(),
        "overview",
      );
      return payload.items.map((item) => item.name);
    };
    const community = [
      "community-0",
      "community-1",
      "community-10",
      "community-100",
      "community-101",
      "community-102",
      "community-103",
      "community-104",
    ];
    expect(await names()).toEqual(["inherited", ...community.slice(0, 7)]);
    const publisherId = await t.run(async (ctx) => {
      const pkg = await ctx.db
        .query("packages")
        .withIndex("by_name", (q) => q.eq("normalizedName", "inherited"))
        .unique();
      const id = pkg!.ownerPublisherId!;
      const badge = await ctx.db
        .query("officialPublishers")
        .withIndex("by_publisher", (q) => q.eq("publisherId", id))
        .unique();
      await ctx.db.delete(badge!._id);
      return id;
    });
    expect(await names()).toEqual(community);
    await t.run(async (ctx) => {
      await ctx.db.insert("officialPublishers", { publisherId, createdAt: 1, updatedAt: 1 });
    });
    expect(await names()).toEqual(["inherited", ...community.slice(0, 7)]);
    await t.run(async (ctx) => {
      await ctx.db.patch(publisherId, { deactivatedAt: 1 });
    });
    expect(await names()).toEqual(community);
  });

  it("preserves other shelves and the preview cursor when a sparse shelf reaches the overview budget", async () => {
    // Exercise all four real HTTP-to-query continuations without publishing 2,001 fixtures.
    scanLimit.rows = 2;
    onTestFinished(() => {
      scanLimit.rows = null;
    });
    const t = await setup([
      ...Array.from({ length: 9 }, (_, index) => ({
        name: `ineligible-${index}`,
        downloads: 1,
        title: "社媒数据助手",
      })),
      { name: "visible-research", downloads: 1, category: "research" },
    ]);
    const response = await t.fetch("/api/v1/plugins/overview?previewCursors=true");
    expect(response.status).toBe(200);
    const shelf = parseArk(ApiV1PluginOverviewResponseSchema, await response.json(), "overview");
    expect(shelf.items.map((item) => item.name)).toEqual(["visible-research"]);
    const cursor = shelf.categories.find((category) => category.slug === "memory")?.previewCursor;
    expect(JSON.parse(decodeURIComponent(atob(cursor!)))).toMatchObject({
      tier: "official",
      name: "ineligible-7",
    });
  });

  it("continues a public English overview shelf without changing multilingual category browse", async () => {
    const pin = "@openclaw/telegram";
    const t = await setup(
      [
        { name: pin, downloads: 0 },
        { name: "official-low", downloads: 1, official: true },
        { name: "official-high", downloads: 2, official: true, family: "bundle-plugin" },
        ...Array.from({ length: 10 }, (_, i) => ({ name: `item-${9 - i}`, downloads: 10 })),
        { name: "item-6a", downloads: 10, title: "社媒数据助手" },
        { name: "item-7a", downloads: 10, private: true },
        { name: "item-8a", downloads: 10, blocked: true },
        { name: "item-8b", downloads: 10, title: "社媒数据助手" },
        { name: "small-shelf", downloads: 1, category: "research" },
      ],
      "channels",
    );
    // The published v1 schema rejects unknown category fields. Older readers keep its shape.
    const original = await (await t.fetch("/api/v1/plugins/overview")).json();
    expect(
      original.categories.find((category: { slug: string }) => category.slug === "channels"),
    ).not.toHaveProperty("previewCursor");
    const overview = await t.fetch("/api/v1/plugins/overview?previewCursors=true");
    expect(overview.status).toBe(200);
    const { categories, items } = parseArk(
      ApiV1PluginOverviewResponseSchema,
      await overview.json(),
      "overview",
    );
    const firstShelf = [
      pin,
      "official-high",
      "official-low",
      ...Array.from({ length: 5 }, (_, i) => "item-" + i),
    ];
    expect(
      items.filter((item) => item.categories?.includes("channels")).map((item) => item.name),
    ).toEqual(firstShelf);
    const category = (slug: string) => categories.find((entry) => entry.slug === slug);
    expect(category("research")).not.toHaveProperty("previewCursor");
    const cursor = category("channels")?.previewCursor;
    expect(cursor).toEqual(expect.any(String));
    const list = async (limit: number, after?: string) => {
      const query = new URLSearchParams({
        curated: "true",
        category: "channels",
        sort: "downloads",
        limit: String(limit),
      });
      if (after) query.set("cursor", after);
      const response = await t.fetch("/api/v1/plugins?" + query);
      expect(response.status).toBe(200);
      const { items: pageItems, nextCursor } = await response.json();
      return { names: pageItems.map((item: { name: string }) => item.name), nextCursor };
    };
    expect(await list(100, cursor)).toEqual({
      names: ["item-5", "item-6", "item-7", "item-8", "item-9"],
      nextCursor: null,
    });
    const second = await list(1, cursor);
    expect(second.names).toEqual(["item-5"]);
    expect(second.nextCursor).toEqual(expect.any(String));
    expect(await list(100, second.nextCursor)).toEqual({
      names: ["item-6", "item-7", "item-8", "item-9"],
      nextCursor: null,
    });
    const browse = await list(8);
    expect(browse.names).toEqual(firstShelf);
    expect(await list(100, browse.nextCursor)).toEqual({
      names: ["item-5", "item-6", "item-6a", "item-7", "item-8", "item-8b", "item-9"],
      nextCursor: null,
    });
  });

  it("expires a reviewed short English listing exception when its text changes", () => {
    const listing = {
      name: "@openclaw/zoom-meetings",
      displayName: "Zoom meetings",
      summary: "OpenClaw Zoom browser meeting participant plugin.",
    };
    expect(isEnglishPluginListing(listing)).toBe(true);
    expect(isEnglishPluginListing({ ...listing, displayName: "会议助手" })).toBe(false);
    expect(isEnglishPluginListing({ ...listing, summary: "会议助手支持会议工作流" })).toBe(false);
    expect(isEnglishPluginListing({ ...listing, name: "unreviewed-copy" })).toBe(false);
  });
});
