/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { expect, it, vi } from "vitest";
import { createActiveSkillSeedDefaults } from "../src/__tests__/helpers/activeSkillSeed";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import schema from "./schema";

vi.mock("./lib/verifiedClientIp", () => ({ getVerifiedClientIp: async () => "203.0.113.1" }));
const modules = import.meta.glob("./**/*.ts");
const query = api.publicPluginDiscovery.resolveOfficialShortlinkPage;
async function fixture() {
  const t = convexTest(schema, modules);
  const user = await t.run((ctx) => ctx.db.insert("users", { handle: "uploader" }));
  async function publisher(handle: string, official = false) {
    return t.run(async (ctx) => {
      const id = await ctx.db.insert("publishers", {
        kind: "org",
        handle,
        displayName: handle,
        createdAt: 1,
        updatedAt: 1,
      });
      if (official)
        await ctx.db.insert("officialPublishers", { publisherId: id, createdAt: 1, updatedAt: 1 });
      return id;
    });
  }
  async function pkg(
    name: string,
    owner: Doc<"publishers">["_id"],
    runtimeId: string,
    overrides: Partial<Doc<"packages">> = {},
  ) {
    return t.run((ctx) =>
      ctx.db.insert("packages", {
        name,
        normalizedName: name,
        displayName: name,
        family: "code-plugin",
        channel: "community",
        isOfficial: false,
        ownerPublisherId: owner,
        ownerUserId: user,
        runtimeId,
        tags: {},
        stats: { downloads: 0, installs: 0, stars: 0, versions: 1 },
        createdAt: 1,
        updatedAt: 1,
        ...overrides,
      }),
    );
  }
  async function skill(
    slug: string,
    ownerPublisherId: Doc<"publishers">["_id"],
    overrides: Partial<Doc<"skills">> = {},
  ) {
    return t.run((ctx) =>
      ctx.db.insert("skills", {
        ...createActiveSkillSeedDefaults(),
        slug,
        displayName: slug,
        ownerUserId: user,
        ownerPublisherId,
        stats: { comments: 0, downloads: 0, stars: 0, versions: 1 },
        ...overrides,
      }),
    );
  }
  return { t, publisher, pkg, skill, user };
}

const skillMatches = api.publicPluginDiscovery.listOfficialSkillShortcutMatches;

it("lists only live official skills, even across a full page of same-slug rows", async () => {
  const { t, publisher, pkg, skill, user } = await fixture();
  const community = await publisher("maker");
  const partner = await publisher("partner", true);
  const other = await publisher("other", true);
  const inactive = await publisher("inactive", true);
  await t.run((ctx) => ctx.db.patch(inactive, { deactivatedAt: 1 }));
  await pkg("@partner/meta-plugin", partner, "meta");
  const first = await skill("meta", partner);
  for (let n = 0; n < 25; n++) await skill("meta", community);
  await skill("meta", other, { moderationStatus: "hidden" });
  await skill("meta", other, { moderationVerdict: "malicious" });
  await skill("meta", other, { softDeletedAt: 1 });
  const removed = await skill("meta", inactive);
  await t.run((ctx) =>
    ctx.db.insert("skillBadges", { skillId: removed, kind: "official", byUserId: user, at: 1 }),
  );
  const second = await skill("meta", other);
  const readPage = (cursor: string | null) =>
    t.query(skillMatches, { slug: " META ", source: "exact", cursor });
  const page = await readPage(null);
  expect(page.matches).toEqual([
    { kind: "skill", skillId: first, slug: "meta", ownerHandle: "partner" },
  ]);
  expect(page.nextCursor).toEqual(expect.any(String));
  expect(await readPage(page.nextCursor)).toEqual({
    matches: [{ kind: "skill", skillId: second, slug: "meta", ownerHandle: "other" }],
    nextCursor: null,
  });
});

it("checks the alias target's current visibility and endorsement, not the alias owner", async () => {
  const { t, publisher, skill, user } = await fixture();
  const community = await publisher("community");
  const partner = await publisher("partner", true);
  const endorsed = await skill("new-name", community);
  const unendorsed = await skill("unendorsed", community);
  const hidden = await skill("hidden", partner, { softDeletedAt: 1 });
  await t.run(async (ctx) => {
    await ctx.db.insert("skillBadges", {
      skillId: endorsed,
      kind: "official",
      byUserId: user,
      at: 1,
    });
    for (const skillId of [endorsed, unendorsed, hidden]) {
      await ctx.db.insert("skillSlugAliases", {
        skillId,
        slug: "old-name",
        ownerUserId: user,
        ownerPublisherId: partner,
        createdAt: 1,
        updatedAt: 1,
      });
    }
  });
  expect(await t.query(skillMatches, { slug: "old-name", source: "exact", cursor: null })).toEqual({
    matches: [],
    nextCursor: null,
  });
  expect(await t.query(skillMatches, { slug: "old-name", source: "alias", cursor: null })).toEqual({
    matches: [{ kind: "skill", skillId: endorsed, ownerHandle: "community", slug: "new-name" }],
    nextCursor: null,
  });
});

it.each([
  ["meta", "meta-provider"],
  ["parallel", "parallel-plugin"],
])("resolves %s by exact runtime id past a same-name community package", async (slug, name) => {
  const { t, publisher, pkg } = await fixture();
  const community = await publisher("community");
  const verified = await publisher("openclaw", true);
  await pkg(slug, community, slug);
  await pkg("@openclaw/" + name, verified, slug);
  expect(await t.query(query, { slug, cursor: null })).toEqual({
    target: { kind: "plugin", name: "@openclaw/" + name, ownerHandle: "openclaw" },
    nextCursor: null,
  });
  expect(await t.query(query, { slug: "@community/" + slug, cursor: null })).toEqual({
    target: null,
    nextCursor: null,
  });
});

it("finds an official partner beyond community matches, not a prefix", async () => {
  const { t, publisher, pkg } = await fixture();
  const verified = await publisher("partner", true);
  const community = await publisher("community");
  await pkg("@partner/similar", verified, "toolbox");
  for (let i = 0; i < 70; i++) await pkg("@community/tool-" + i, community, "tool");
  await pkg("@partner/tool-suite", verified, "tool", { family: "bundle-plugin" });
  const first = await t.query(query, { slug: "tool", cursor: null });
  expect(first).toEqual({
    target: { kind: "plugin", name: "@partner/tool-suite", ownerHandle: "partner" },
    nextCursor: null,
  });
});

it("does not let a curated package alias shadow the exact official ID", async () => {
  const { t, publisher, pkg } = await fixture();
  const community = await publisher("openclaw");
  const partner = await publisher("partner", true);
  const id = await pkg("@openclaw/anthropic-provider", community, "different");
  await pkg("@partner/anthropic-client", partner, "anthropic");
  const lookup = () => t.query(query, { slug: "anthropic", cursor: null });
  expect((await lookup()).target?.ownerHandle).toBe("partner");
  await t.run((ctx) => ctx.db.patch(id, { isOfficial: true, channel: "official" }));
  expect((await lookup()).target?.ownerHandle).toBe("partner");
});

it("prefers the public official plugin, then the official skill, then no target", async () => {
  const { t, publisher, pkg, user } = await fixture();
  const community = await publisher("community");
  const partner = await publisher("partner", true);
  await pkg("meta", community, "meta");
  const officialPluginId = await pkg("@partner/meta-provider", partner, "meta");
  const skillId = await t.run((ctx) =>
    ctx.db.insert("skills", {
      ...createActiveSkillSeedDefaults(),
      slug: "meta",
      displayName: "Meta",
      ownerUserId: user,
      ownerPublisherId: partner,
      stats: { comments: 0, downloads: 0, stars: 0, versions: 1 },
    }),
  );
  const lookup = () => t.query(query, { slug: "meta", cursor: null });
  expect((await lookup()).target).toEqual({
    kind: "plugin",
    name: "@partner/meta-provider",
    ownerHandle: "partner",
  });
  await t.run((ctx) => ctx.db.patch(officialPluginId, { softDeletedAt: 1 }));
  expect((await lookup()).target).toEqual({ kind: "skill", slug: "meta", ownerHandle: "partner" });
  await t.run((ctx) => ctx.db.patch(skillId, { softDeletedAt: 1 }));
  expect((await lookup()).target).toBeNull();
});

it("requires an item endorsement for a personal publisher's plugin and skill", async () => {
  const { t, publisher, pkg, user } = await fixture();
  const id = await publisher("maker", true);
  await t.run(async (ctx) => {
    await ctx.db.patch(id, { kind: "user", linkedUserId: user });
    await ctx.db.patch(user, { personalPublisherId: id });
  });
  const pluginId = await pkg("plugin-suite", id, "tool", { ownerPublisherId: undefined });
  const skillId = await t.run((ctx) =>
    ctx.db.insert("skills", {
      ...createActiveSkillSeedDefaults(),
      slug: "solo-skill",
      displayName: "Solo skill",
      ownerUserId: user,
      ownerPublisherId: id,
      stats: { comments: 0, downloads: 0, stars: 0, versions: 1 },
    }),
  );
  const lookup = async (slug: string) => (await t.query(query, { slug, cursor: null })).target;
  expect(await lookup("tool")).toBeNull();
  expect(await lookup("solo-skill")).toBeNull();
  await t.run(async (ctx) => {
    await ctx.db.patch(pluginId, { isOfficial: true });
    await ctx.db.insert("skillBadges", { skillId, kind: "official", byUserId: user, at: 1 });
  });
  expect(await lookup("tool")).toMatchObject({ kind: "plugin", ownerHandle: "maker" });
  expect(await lookup("solo-skill")).toMatchObject({ kind: "skill", ownerHandle: "maker" });
  await t.run((ctx) => ctx.db.patch(id, { deactivatedAt: 1 }));
  expect(await lookup("tool")).toBeNull();
  expect(await lookup("solo-skill")).toBeNull();
});

it("ignores wrong-kind, hidden, pending, malicious and inactive-publisher peers", async () => {
  const { t, publisher, pkg, user } = await fixture();
  const partner = await publisher("partner", true);
  const inactive = await publisher("inactive", true);
  await t.run((ctx) => ctx.db.patch(inactive, { deactivatedAt: 1 }));
  await pkg("@inactive/tool", inactive, "tool");
  const variants: Partial<Doc<"packages">>[] = [
    { family: "skill" },
    { family: "claw" },
    { channel: "private" },
    { softDeletedAt: 1 },
    { scanStatus: "malicious" },
    { stats: { downloads: 0, installs: 0, stars: 0, versions: 0 } },
  ];
  for (const [i, fields] of variants.entries())
    await pkg("@partner/hidden-" + i, partner, "tool", fields);
  const pending = await pkg("@partner/pending", partner, "tool");
  await t.run(async (ctx) => {
    const latestReleaseId = await ctx.db.insert("packageReleases", {
      packageId: pending,
      version: "1.0.0",
      changelog: "",
      files: [],
      distTags: [],
      integritySha256: "a".repeat(64),
      createdAt: 1,
      createdBy: user,
      publicationStatus: "pending",
    });
    await ctx.db.patch(pending, { latestReleaseId });
  });
  expect(await t.query(query, { slug: "tool", cursor: null })).toEqual({
    target: null,
    nextCursor: null,
  });
});

it("uses the same official runtime ID for bare install metadata and the plugin URL", async () => {
  const { t, publisher, pkg } = await fixture();
  const community = await publisher("community");
  const partner = await publisher("partner", true);
  const official = { isOfficial: true, channel: "official" } as const;
  const read = (name: string) =>
    t.query(internal.packages.getByNameForViewerInternal, {
      name,
      resolvePluginRef: true,
    });
  const web = (slug: string) => t.query(query, { slug, cursor: null, pluginsOnly: true });
  await pkg("slack", community, "slack");
  await pkg("@partner/slack", partner, "composio-slack", official);
  expect(await read("slack")).toBeNull();
  expect((await web("slack")).target).toBeNull();
  expect((await read("@community/slack"))?.package.name).toBe("slack");
  expect(await read("@wrong/slack")).toBeNull();
  expect((await read("composio-slack"))?.package.name).toBe("@partner/slack");
  expect((await web("composio-slack")).target).toMatchObject({ name: "@partner/slack" });
  const native = await publisher("openclaw", true);
  await pkg("@openclaw/slack-native", native, "slack", official);
  expect((await read("slack"))?.package.name).toBe("@openclaw/slack-native");
  expect((await read("@partner/slack"))?.package.name).toBe("@partner/slack");
  expect((await web("slack")).target).toMatchObject({ name: "@openclaw/slack-native" });
  // Old exact package requests and publisher operations must not follow shortcuts.
  expect(
    (await t.query(internal.packages.getByNameForViewerInternal, { name: "slack" }))?.package.name,
  ).toBe("slack");
});

it("never guesses between two official claims or falls through to a community plugin", async () => {
  const { t, publisher, pkg } = await fixture();
  const one = await publisher("one");
  const two = await publisher("two");
  const first = await pkg("@one/client", one, "discord", { isOfficial: true });
  const second = await pkg("@two/lib", two, "discord", { isOfficial: true });
  const lookup = () => t.query(query, { slug: "discord", cursor: null, pluginsOnly: true });
  expect((await lookup()).target).toBeNull();
  await t.run((ctx) => ctx.db.patch(second, { isOfficial: false }));
  expect((await lookup()).target).toMatchObject({ name: "@one/client" });
  await t.run((ctx) => ctx.db.patch(first, { isOfficial: false }));
  expect((await lookup()).target).toBeNull();
});

it("resolves installation metadata over HTTP without redirecting release reads", async () => {
  const { t, publisher, pkg, user } = await fixture();
  const maker = await publisher("maker");
  const partner = await publisher("partner", true);
  registerRateLimiter(t, "rateLimiterV2");
  const legacy = await pkg("tool", maker, "tool");
  await t.run((ctx) =>
    ctx.db.insert("packageReleases", {
      packageId: legacy,
      version: "1.0.0",
      changelog: "legacy",
      files: [],
      distTags: [],
      integritySha256: "a".repeat(64),
      createdAt: 1,
      createdBy: user,
      publicationStatus: "published",
    }),
  );
  const get = (name: string) => t.fetch(`/api/v1/packages/${encodeURIComponent(name)}`);
  const miss = await get("tool");
  expect(miss.status, await miss.text()).toBe(404);
  await pkg("@partner/suite", partner, "tool");
  // The detail UI consumes the combined wire flag, not the raw database flag.
  for (const ref of ["tool", "@partner/suite"]) {
    expect(await (await get(ref)).json()).toMatchObject({
      package: { name: "@partner/suite", isOfficial: true, runtimeId: "tool" },
    });
  }
  expect(await (await get("@maker/tool")).json()).toMatchObject({ package: { name: "tool" } });
  expect((await get("@other/tool")).status).toBe(404);
  const stored = await t.fetch("/api/v1/packages/tool?view=stored-package");
  expect(await stored.json()).toMatchObject({ package: { name: "tool" } });
  const version = await t.fetch("/api/v1/packages/tool/versions/1.0.0");
  expect(await version.json()).toMatchObject({ version: { changelog: "legacy" } });
});

it.each(["claw", "skill"] as const)(
  "does not let a %s package name shadow an official plugin ID",
  async (family) => {
    const { t, publisher, pkg } = await fixture();
    const maker = await publisher("maker");
    const partner = await publisher("partner", true);
    await pkg("brief", maker, "unrelated", { family });
    await pkg("@partner/digest", partner, "brief");
    registerRateLimiter(t, "rateLimiterV2");
    const detail = await t.fetch("/api/v1/packages/brief");
    expect(await detail.json()).toMatchObject({ package: { name: "@partner/digest" } });
    const stored = await t.fetch("/api/v1/packages/brief?view=stored-package");
    expect(await stored.json()).toMatchObject({ package: { name: "brief" } });
    if (family === "claw") {
      const template = await t.fetch("/api/v1/packages/brief?view=template-detail");
      expect(await template.json()).toMatchObject({ package: { name: "brief" } });
    }
  },
);
