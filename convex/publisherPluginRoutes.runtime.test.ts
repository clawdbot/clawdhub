/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { convexTest } from "convex-test";
import { expect, it } from "vitest";
import { createActiveSkillSeedDefaults } from "../src/__tests__/helpers/activeSkillSeed";
import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
async function fixture() {
  const t = convexTest(schema, modules);
  const user = await t.run((ctx) => ctx.db.insert("users", { handle: "legacy" }));
  const publisher = (handle: string) =>
    t.run((ctx) =>
      ctx.db.insert("publishers", {
        handle,
        kind: "org",
        displayName: handle,
        createdAt: 1,
        updatedAt: 1,
      }),
    );
  const maker = await publisher("maker");
  const pkg = (name: string, runtimeId: string, fields: Partial<Doc<"packages">> = {}) =>
    t.run((ctx) =>
      ctx.db.insert("packages", {
        name,
        normalizedName: name,
        displayName: name,
        runtimeId,
        ownerPublisherId: maker,
        ownerUserId: user,
        channel: "community",
        family: "code-plugin",
        isOfficial: false,
        tags: {},
        stats: { downloads: 0, installs: 0, stars: 0, versions: 1 },
        createdAt: 1,
        updatedAt: 1,
        ...fields,
      }),
    );
  const route = (slug: string, ownerHandle = "maker") =>
    t.query(api.publicPluginDiscovery.resolvePublisherPluginRoute, { slug, ownerHandle });
  const links = (...names: string[]) =>
    t.query(api.publicPluginDiscovery.pluginRouteIds, {
      items: names.map((name) => ({ name, ownerHandle: "maker" })),
    });
  return { t, user, maker, publisher, pkg, route, links };
}

it("resolves an audited mixed-case scoped manifest ID in both directions", async () => {
  const { pkg, route, links } = await fixture();
  await pkg("@maker/reporting-plugin", "@upstream/Reports");
  const expected = {
    name: "@maker/reporting-plugin",
    ownerHandle: "maker",
    routeId: "reports",
    officialId: null,
  };
  expect(await route("reporting-plugin")).toEqual(expected);
  expect(await route("Reports")).toEqual(expected);
  expect(await links("@maker/reporting-plugin")).toEqual([expected]);
  expect(await route("reports", "other")).toBeNull();
});

const fallback = (name: string, ownerHandle = "maker") => ({
  name,
  ownerHandle,
  routeId: null,
  officialId: null,
});

it("preserves both sides of swapped paths and exact scoped precedence over legacy names", async () => {
  const { pkg, route, links } = await fixture();
  await pkg("@maker/firewall", "clawfirewall");
  await pkg("clawfirewall", "firewall");
  expect(await route("firewall")).toEqual(fallback("@maker/firewall"));
  expect(await route("clawfirewall")).toEqual(fallback("clawfirewall"));
  await pkg("@maker/clawfirewall", "other");
  expect(await route("clawfirewall")).toMatchObject({
    name: "@maker/clawfirewall",
    routeId: "other",
  });
  expect(await links("missing", "clawfirewall", "@maker/firewall", "clawfirewall")).toEqual([
    null,
    fallback("clawfirewall"),
    fallback("@maker/firewall"),
    fallback("clawfirewall"),
  ]);
});

it("never picks between two packages sharing a normalized ID, even when one owns the old path", async () => {
  const { pkg, route, links } = await fixture();
  await pkg("reports", "@upstream/Reports");
  await pkg("@maker/digest-plugin", "rePorts");
  expect(await route("REPORTS")).toEqual(fallback("reports"));
  expect(await links("reports", "@maker/digest-plugin")).toEqual([
    fallback("reports"),
    fallback("@maker/digest-plugin"),
  ]);
  await pkg("first", "@other/new");
  await pkg("second", "New");
  expect(await route("new")).toBeNull();
});

it("keeps a historical npm scope but checks new IDs against the actual publisher", async () => {
  const { pkg, route, links, publisher } = await fixture();
  const other = await publisher("other");
  await pkg("@oldscope/reporting", "reports");
  await pkg("reports", "unrelated", { ownerPublisherId: other });
  const expected = { ...fallback("@oldscope/reporting"), routeId: "reports" };
  expect(await route("reporting", "oldscope")).toEqual(expected);
  expect(await route("reports")).toEqual(expected);
  expect(await route("reports", "oldscope")).toBeNull();
  expect(await route("reports", "other")).toMatchObject({ name: "reports" });
  await pkg("@maker/reports", "unrelated", { ownerPublisherId: other });
  expect(await links("@oldscope/reporting")).toEqual([fallback("@oldscope/reporting")]);
  expect(await route("reports")).toMatchObject({ name: "@maker/reports", ownerHandle: "other" });
});

it("preserves an existing publisher skill path even for a verified official plugin ID", async () => {
  const { t, maker, user, pkg, route } = await fixture();
  await t.run(async (ctx) => {
    await ctx.db.insert("officialPublishers", { publisherId: maker, createdAt: 1, updatedAt: 1 });
    await ctx.db.insert("skills", {
      ...createActiveSkillSeedDefaults(),
      slug: "digest",
      displayName: "Digest",
      ownerUserId: user,
      ownerPublisherId: maker,
      stats: { comments: 0, downloads: 0, stars: 0, versions: 1 },
    });
  });
  await pkg("@maker/digest-plugin", "digest");
  expect(await route("digest")).toBeNull();
  expect(await route("digest-plugin")).toEqual({
    ...fallback("@maker/digest-plugin"),
    officialId: "digest",
  });
});

it("checks an official ID against the actual bare resolver, not a stored badge", async () => {
  const { pkg, route, links, t, maker, publisher } = await fixture();
  const badge = await t.run((ctx) =>
    ctx.db.insert("officialPublishers", { publisherId: maker, createdAt: 1, updatedAt: 1 }),
  );
  const name = "@maker/digest-plugin";
  await pkg(name, "digest");
  expect(await route("digest-plugin")).toEqual({ ...fallback(name), officialId: "digest" });
  expect(await route("digest")).toEqual({ ...fallback(name), officialId: "digest" });
  await pkg("@other/client", "digest", {
    ownerPublisherId: await publisher("other"),
    isOfficial: true,
  });
  expect(await links(name)).toEqual([fallback(name)]);
  for (const id of ["Upper", "@scope/scoped", "publish", "new"]) {
    const n = "pkg-" + id.split("/").at(-1)!.toLowerCase();
    await pkg(n, id);
    expect(await links(n)).toEqual([fallback(n)]);
  }
  await t.run((ctx) => ctx.db.delete(badge));
  await pkg("stale-official", "stale", { channel: "official", isOfficial: true });
  expect(await route("stale-official")).toEqual(fallback("stale-official"));
  expect(await route("stale")).toBeNull();
});

it("retains the exact predecessor; only a still-resolving official ID gets a shortcut", async () => {
  const { pkg, route } = await fixture();
  const main = await pkg("@maker/current", "demo", { isOfficial: true });
  await pkg("demo-openclaw", "demo", { isOfficial: true, consolidatedInto: main });
  await pkg("@maker/old-distribution", "old", { isOfficial: true, consolidatedInto: main });
  expect(await route("demo-openclaw")).toEqual(fallback("demo-openclaw"));
  expect(await route("current")).toEqual({ ...fallback("@maker/current"), officialId: "demo" });
  expect(await route("old-distribution")).toEqual({
    ...fallback("@maker/old-distribution"),
    officialId: "old",
  });
});

it("uses one namespace for personal-publisher and legacy user-owned rows", async () => {
  const { pkg, route, user, maker, t } = await fixture();
  await t.run(async (ctx) => {
    await ctx.db.patch(maker, { kind: "user", linkedUserId: user });
    await ctx.db.patch(user, { personalPublisherId: maker });
  });
  await pkg("legacy-distribution", "case", { ownerPublisherId: undefined });
  expect(await route("case")).toEqual({ ...fallback("legacy-distribution"), routeId: "case" });
  expect(await route("legacy-distribution", "legacy")).toBeNull();
  await pkg("@maker/next", "Case");
  expect(await route("legacy-distribution")).toEqual(fallback("legacy-distribution"));
  expect(await route("case")).toBeNull();
});

it("keeps a legacy user-only publisher addressable without a materialized publisher", async () => {
  const { pkg, route } = await fixture();
  await pkg("legacy-plugin", "brief", { ownerPublisherId: undefined });
  expect(await route("brief", "legacy")).toEqual({
    ...fallback("legacy-plugin", "legacy"),
    routeId: "brief",
  });
});

it("keeps private, unpublished, malicious, withdrawn, inactive and non-plugin listings out", async () => {
  const { pkg, route, links, t, user, publisher } = await fixture();
  const hidden: Partial<Doc<"packages">>[] = [
    { channel: "private" },
    { family: "skill" },
    { family: "claw" },
    { softDeletedAt: 1 },
    { scanStatus: "malicious" },
    { stats: { downloads: 0, installs: 0, versions: 0, stars: 0 } },
  ];
  for (const [i, props] of hidden.entries()) {
    await pkg("@maker/hidden-" + i, "id-" + i, props);
    expect(await route("hidden-" + i)).toBeNull();
    expect(await route("id-" + i)).toBeNull();
    expect(await links("@maker/hidden-" + i)).toEqual([null]);
  }
  const id = await pkg("@maker/pending", "exposed");
  const releaseId = await t.run(async (ctx) => {
    const r = await ctx.db.insert("packageReleases", {
      packageId: id,
      version: "1.0.0",
      changelog: "",
      distTags: [],
      files: [],
      integritySha256: "a".repeat(64),
      createdAt: 1,
      createdBy: user,
      publicationStatus: "pending",
    });
    await ctx.db.patch(id, { latestReleaseId: r });
    return r;
  });
  expect(await route("pending")).toBeNull();
  await t.run((ctx) =>
    ctx.db.patch(releaseId, { publicationStatus: "published", ownerDeletedAt: 1 }),
  );
  expect(await route("exposed")).toBeNull();
  const p = await publisher("inactive");
  await pkg("@inactive/demo", "tool", { ownerPublisherId: p });
  await t.run((ctx) => ctx.db.patch(p, { deactivatedAt: 1 }));
  expect(await route("demo", "inactive")).toBeNull();
  for (const slug of ["@maker/hidden", "..", "", "a/b"]) expect(await route(slug)).toBeNull();
});

it("does not displace hidden names, templates, or skills exposed by legacy package URLs", async () => {
  const { pkg, route, user, maker, t } = await fixture();
  for (const [slug, props] of [
    ["secret", { channel: "private" }],
    ["retired", { softDeletedAt: 1 }],
    ["template", { family: "claw" }],
  ] as const) {
    await pkg("@maker/" + slug, "other", props);
    await pkg(slug + "-wrapper", slug);
    expect(await route(slug)).toBeNull();
    expect(await route(slug + "-wrapper")).toEqual(fallback(slug + "-wrapper"));
  }
  await t.run((ctx) =>
    ctx.db.insert("skills", {
      ...createActiveSkillSeedDefaults(),
      slug: "skill",
      displayName: "skill",
      ownerUserId: user,
      ownerPublisherId: maker,
      stats: { comments: 0, downloads: 0, stars: 0, versions: 1 },
    }),
  );
  await pkg("@maker/skill-wrapper", "skill");
  expect(await route("skill-wrapper")).toEqual(fallback("@maker/skill-wrapper"));
  expect(await route("skill")).toBeNull();
});

it("narrows crowded raw-ID prefixes; an incomplete arbitrary-scope range fails closed", async () => {
  const { pkg, route } = await fixture();
  for (let i = 0; i < 35; i++) await pkg("crawl-distribution-" + i, "crawlora-site-" + i);
  expect(await route("crawlora-site-28")).toMatchObject({
    name: "crawl-distribution-28",
    routeId: "crawlora-site-28",
  });
  for (let i = 0; i < 33; i++) await pkg("scoped-" + i, "@upstream/other-" + i);
  expect(await route("crawlora-site-28")).toBeNull();
  expect(await route("crawl-distribution-28")).toEqual(fallback("crawl-distribution-28"));
});

it("validates the batch cap and does not trust a card's claimed owner", async () => {
  const { pkg, links, t } = await fixture();
  await pkg("@maker/only", "single");
  expect(await links()).toEqual([]);
  expect(
    await t.query(api.publicPluginDiscovery.pluginRouteIds, {
      items: [{ name: "@maker/only", ownerHandle: "impostor" }],
    }),
  ).toEqual([null]);
  expect(await links(...Array<string>(30).fill("@maker/only"))).toHaveLength(30);
  await expect(links(...Array<string>(31).fill("@maker/only"))).rejects.toThrow("30");
});

it("a distinct-ID predecessor retains its claim even though it left catalog discovery", async () => {
  const { pkg, route } = await fixture();
  const current = await pkg("@maker/current", "main");
  await pkg("@maker/retained", "old-id", { consolidatedInto: current });
  await pkg("@maker/rival", "old-id");
  expect(await route("old-id")).toBeNull();
  expect(await route("retained")).toEqual(fallback("@maker/retained"));
  expect(await route("rival")).toEqual(fallback("@maker/rival"));
});

it("reserves curated OpenClaw aliases for their old distribution", async () => {
  const { pkg, route, publisher } = await fixture();
  const openclaw = await publisher("openclaw");
  await pkg("@openclaw/anthropic-provider", "old-id", { ownerPublisherId: openclaw });
  await pkg("@openclaw/rival", "anthropic", { ownerPublisherId: openclaw });
  expect(await route("anthropic", "openclaw")).toMatchObject({
    name: "@openclaw/anthropic-provider",
  });
  expect(await route("rival", "openclaw")).toEqual(fallback("@openclaw/rival", "openclaw"));
});
