/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const createTest = () => convexTest(schema, modules);
type Test = ReturnType<typeof createTest>;
type Owner = { publisherId: Id<"publishers">; userId: Id<"users"> };
const FIVE_MINUTES = 5 * 60_000;
const DAY = 24 * 60 * 60_000;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function seedPublisher(t: Test, handle = "maker", personal = false): Promise<Owner> {
  return t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { handle });
    const publisherId = await ctx.db.insert("publishers", {
      kind: personal ? "user" : "org",
      linkedUserId: personal ? userId : undefined,
      handle,
      displayName: handle,
      createdAt: 1,
      updatedAt: 1,
    });
    return { publisherId, userId };
  });
}

async function seedPackage(
  t: Test,
  owner: Owner,
  name: string,
  patch: Partial<Doc<"packages">> = {},
  releasePatch: Partial<Doc<"packageReleases">> = {},
) {
  return t.run(async (ctx) => {
    const storageId = await ctx.storage.store(new Blob(["test"]));
    const packageId = await ctx.db.insert("packages", {
      name,
      normalizedName: name,
      displayName: name,
      ownerUserId: owner.userId,
      ownerPublisherId: owner.publisherId,
      family: "bundle-plugin",
      channel: "community",
      isOfficial: false,
      tags: {},
      stats: { downloads: 0, installs: 0, stars: 0, versions: 1 },
      createdAt: 1,
      updatedAt: 1,
      ...patch,
    });
    const releaseId = await ctx.db.insert("packageReleases", {
      packageId,
      version: "1.0.0",
      changelog: "release",
      distTags: ["latest"],
      files: [{ path: "plugin.json", size: 4, sha256: "fixture", storageId }],
      integritySha256: "fixture",
      createdBy: owner.userId,
      createdAt: 1,
      bundleManifestFormat: "codex",
      agentPluginSchema: "https://example.test/plugin.schema.json",
      publicationStatus: "published",
      normalizedBundleManifest: {
        representativeQueries: ["draw a diagram", 7],
        private: "not projected",
      },
      ...releasePatch,
    });
    await ctx.db.patch(packageId, { latestReleaseId: releaseId });
    return { packageId, releaseId, storageId };
  });
}

async function seedSkill(t: Test, owner: Owner, slug: string) {
  return t.run(async (ctx) => {
    const storageId = await ctx.storage.store(new Blob(["test"]));
    const skillId = await ctx.db.insert("skills", {
      slug,
      displayName: slug,
      ownerUserId: owner.userId,
      ownerPublisherId: owner.publisherId,
      tags: {},
      moderationStatus: "active",
      stats: { comments: 0, downloads: 0, stars: 0, versions: 1 },
      createdAt: 1,
      updatedAt: 1,
    });
    const versionId = await ctx.db.insert("skillVersions", {
      skillId,
      version: "1.0.0",
      changelog: "Initial",
      parsed: { frontmatter: {} },
      files: [{ path: "SKILL.md", size: 4, storageId, sha256: "fixture" }],
      createdBy: owner.userId,
      createdAt: 1,
      llmAnalysis: { status: "clean", checkedAt: 1 },
    });
    await ctx.db.patch(skillId, { latestVersionId: versionId });
    return { skillId, versionId };
  });
}

const directory = (t: Test, handle?: string) =>
  t.query(api.aiCatalogSnapshots.getDirectory, { handle, now: Date.now() });

async function build(t: Test, handle?: string) {
  await t.mutation(api.aiCatalogSnapshots.ensureDirectory, { handle });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const result = await directory(t, handle);
  if (result.status !== "ready") throw new Error("Snapshot did not finish");
  return result;
}

async function artifacts(
  t: Test,
  handle: string,
  generation: string,
  section: "skills" | "packages",
  ordinal: number,
) {
  const result = await t.query(api.aiCatalogSnapshots.getShard, {
    handle,
    generation,
    section,
    ordinal,
    now: Date.now(),
  });
  if (result?.kind !== "artifacts") throw new Error("Artifact shard missing");
  return result.items;
}

async function publisherItems(t: Test, generation: string, ordinal: number) {
  const result = await t.query(api.aiCatalogSnapshots.getShard, {
    generation,
    section: "publishers",
    ordinal,
    now: Date.now(),
  });
  if (result?.kind !== "publishers") throw new Error("Publisher shard missing");
  return result.items;
}

describe("bounded-depth AI Catalog snapshots", () => {
  it("distinguishes a cold build from a ready empty directory and ignores unknown/private publishers", async () => {
    const t = createTest();
    expect(await directory(t)).toEqual({ status: "building" });
    expect(await directory(t, "missing")).toEqual({ status: "not-found" });
    await t.mutation(api.aiCatalogSnapshots.ensureDirectory, { handle: "missing" });
    expect(await t.run((ctx) => ctx.db.query("aiCatalogSnapshots").take(1))).toEqual([]);
    await t.mutation(api.aiCatalogSnapshots.ensureDirectory, {});
    expect(await directory(t)).toEqual({ status: "building" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await directory(t)).toMatchObject({
      status: "ready",
      counts: { publishers: 0, skills: 0, packages: 0 },
    });
    const owner = await seedPublisher(t);
    await t.run((ctx) => ctx.db.patch(owner.publisherId, { deactivatedAt: 1 }));
    expect(await directory(t, "maker")).toEqual({ status: "not-found" });
    await t.mutation(api.aiCatalogSnapshots.ensureDirectory, { handle: "maker" });
    expect(await t.run((ctx) => ctx.db.query("aiCatalogSnapshots").take(2))).toHaveLength(1);
  });

  it("exposes all >100 publishers as independently readable sibling shards", async () => {
    const t = createTest();
    for (let n = 0; n < 205; n++) await seedPublisher(t, "publisher-" + n);
    const root = await build(t);
    expect(root.counts).toEqual({ publishers: 3, skills: 0, packages: 0 });
    const last = await publisherItems(t, root.generation, 2);
    const first = await publisherItems(t, root.generation, 0);
    const middle = await publisherItems(t, root.generation, 1);
    expect(new Set([...first, ...middle, ...last].map((p) => p.handle)).size).toBe(205);
    await seedPublisher(t, "late-publisher");
    expect(await publisherItems(t, root.generation, 2)).toEqual(last);
    expect(await publisherItems(t, root.generation, 0)).toEqual(first);
    expect((await directory(t)).status).toBe("ready");
  });

  it("covers >6 artifacts without cursor links, preserves dual formats and excludes Templates", async () => {
    const t = createTest();
    const owner = await seedPublisher(t);
    for (let n = 0; n < 9; n++) await seedPackage(t, owner, "plugin-" + n);
    await seedPackage(t, owner, "template-never", { family: "claw" });
    await seedPackage(t, owner, "private", { channel: "private" });
    await seedPackage(t, owner, "pending", {}, { publicationStatus: "pending" });
    const ready = await build(t, "maker");
    const last = await artifacts(
      t,
      "maker",
      ready.generation,
      "packages",
      ready.counts.packages - 1,
    );
    const all = [];
    for (let n = 0; n < ready.counts.packages; n++)
      all.push(...(await artifacts(t, "maker", ready.generation, "packages", n)));
    expect(new Set(all.map((i) => i.name)).size).toBe(9);
    expect(all.map((i) => i.kind)).toEqual(
      Array.from({ length: 9 }, () => ["codex-plugin", "agent-plugin"]).flat(),
    );
    expect(all[0].representativeQueries).toEqual(["draw a diagram"]);
    expect(all[1].path).toBe(
      "/api/v1/packages/plugin-0/download?version=1.0.0&format=agent-plugin",
    );
    expect(all.every((i) => !("next" in i) && !("private" in i))).toBe(true);
    expect(
      await artifacts(t, "maker", ready.generation, "packages", ready.counts.packages - 1),
    ).toEqual(last);
  });

  it("uses public starter prompts only when representative queries are absent", async () => {
    const t = createTest();
    const owner = await seedPublisher(t);
    const pluginManifestSummary = {
      schemaVersion: 1 as const,
      configFields: [],
      mcpServers: [],
      bundledSkills: [],
      recommendedPrompts: ["Draw a map"],
    };
    await seedPackage(t, owner, "with-query", {}, { pluginManifestSummary });
    await seedPackage(
      t,
      owner,
      "with-prompt",
      {},
      { pluginManifestSummary, normalizedBundleManifest: {} },
    );
    const ready = await build(t, "maker");
    const items = await artifacts(t, "maker", ready.generation, "packages", 0);
    expect(items.find((i) => i.name === "with-query")?.representativeQueries).toEqual([
      "draw a diagram",
    ]);
    expect(items.find((i) => i.name === "with-prompt")?.representativeQueries).toEqual([
      "Draw a map",
    ]);
  });

  it("hydrates current metadata and release eligibility; sibling memberships never slide", async () => {
    const t = createTest();
    const owner = await seedPublisher(t);
    const rows: Awaited<ReturnType<typeof seedPackage>>[] = [];
    for (let n = 0; n < 7; n++) rows.push(await seedPackage(t, owner, "plugin-" + n));
    const ready = await build(t, "maker");
    const before = await artifacts(t, "maker", ready.generation, "packages", 1);
    await t.run(async (ctx) => {
      await ctx.db.patch(rows[0].releaseId, { publicationStatus: "blocked" });
      await ctx.db.patch(rows[1].packageId, { summary: "Live summary", displayName: "Renamed" });
      await ctx.db.patch(rows[1].releaseId, { version: "2.0.0" });
      await ctx.db.patch(rows[2].packageId, { channel: "private" });
    });
    const changed = await artifacts(t, "maker", ready.generation, "packages", 0);
    expect(new Set(changed.map((i) => i.name))).toEqual(new Set(["plugin-1"]));
    expect(changed[0]).toMatchObject({
      version: "2.0.0",
      displayName: "Renamed",
      description: "Live summary",
    });
    expect(await artifacts(t, "maker", ready.generation, "packages", 1)).toEqual(before);
    await t.run((ctx) =>
      ctx.db.patch(rows[1].releaseId, {
        manualModeration: {
          state: "revoked",
          reason: "Test revoke",
          reviewerUserId: owner.userId,
          updatedAt: 2,
        },
      }),
    );
    expect(await artifacts(t, "maker", ready.generation, "packages", 0)).toEqual([]);
  });

  it("rechecks skills, transfers and personal owner deactivation after build", async () => {
    const t = createTest();
    const owner = await seedPublisher(t, "maker", true);
    const other = await seedPublisher(t, "other");
    const pkg = await seedPackage(t, owner, "plugin");
    const skill = await seedSkill(t, owner, "skill");
    const ready = await build(t, "maker");
    const root = await build(t);
    expect(await artifacts(t, "maker", ready.generation, "skills", 0)).toMatchObject([
      { kind: "skill", name: "skill" },
    ]);
    await t.run(async (ctx) => {
      await ctx.db.patch(pkg.packageId, { ownerPublisherId: other.publisherId });
      await ctx.db.patch(skill.skillId, { ownerPublisherId: other.publisherId });
    });
    expect(await artifacts(t, "maker", ready.generation, "packages", 0)).toEqual([]);
    expect(await artifacts(t, "maker", ready.generation, "skills", 0)).toEqual([]);
    await t.run((ctx) => ctx.db.patch(owner.userId, { deactivatedAt: 2 }));
    expect(await directory(t, "maker")).toEqual({ status: "not-found" });
    expect(
      await t.query(api.aiCatalogSnapshots.getShard, {
        handle: "maker",
        generation: ready.generation,
        section: "skills",
        ordinal: 0,
        now: Date.now(),
      }),
    ).toBeNull();
    expect((await publisherItems(t, root.generation, 0)).map((p) => p.handle)).toEqual(["other"]);
  });

  it("checks live skill moderation and version-to-skill binding", async () => {
    const t = createTest();
    const owner = await seedPublisher(t);
    const first = await seedSkill(t, owner, "first");
    const second = await seedSkill(t, owner, "second");
    const ready = await build(t, "maker");
    await t.run(async (ctx) => {
      await ctx.db.patch(first.skillId, { latestVersionId: second.versionId });
      await ctx.db.patch(second.skillId, { moderationStatus: "hidden" });
    });
    expect(await artifacts(t, "maker", ready.generation, "skills", 0)).toEqual([]);
  });

  it("binds generations to publisher IDs across renames and handle reuse", async () => {
    const t = createTest();
    const owner = await seedPublisher(t);
    await seedPackage(t, owner, "plugin");
    const ready = await build(t, "maker");
    await t.run((ctx) =>
      ctx.db.patch(owner.publisherId, { handle: "renamed", displayName: "New name" }),
    );
    await seedPublisher(t, "maker");
    const args = {
      generation: ready.generation,
      section: "packages" as const,
      ordinal: 0,
      now: Date.now(),
    };
    expect(await t.query(api.aiCatalogSnapshots.getShard, { ...args, handle: "maker" })).toBeNull();
    expect(await t.query(api.aiCatalogSnapshots.getShard, args)).toBeNull();
    expect(
      (await t.query(api.aiCatalogSnapshots.getShard, { ...args, handle: "renamed" }))?.kind,
    ).toBe("artifacts");
    for (const ordinal of [-1, 0.5, 999]) {
      expect(
        await t.query(api.aiCatalogSnapshots.getShard, { ...args, handle: "renamed", ordinal }),
      ).toBeNull();
    }
    expect(
      await t.query(api.aiCatalogSnapshots.getShard, {
        ...args,
        handle: "renamed",
        generation: "not-an-id",
      }),
    ).toBeNull();
  });

  it("coalesces ensure calls, fences duplicate steps and excludes inserts after generation start", async () => {
    const t = createTest();
    const owner = await seedPublisher(t);
    for (let n = 0; n < 7; n++) await seedPackage(t, owner, "plugin-" + n);
    await t.mutation(api.aiCatalogSnapshots.ensureDirectory, { handle: "maker" });
    await t.mutation(api.aiCatalogSnapshots.ensureDirectory, { handle: "maker" });
    const initial = await t.run((ctx) => ctx.db.query("aiCatalogSnapshots").unique());
    expect(initial?.step).toBe(0);
    await t.mutation(internal.aiCatalogSnapshots.buildInternal, {
      snapshotId: initial!._id,
      step: 0,
    });
    await t.mutation(internal.aiCatalogSnapshots.buildInternal, {
      snapshotId: initial!._id,
      step: 0,
    });
    expect((await t.run((ctx) => ctx.db.get(initial!._id)))?.step).toBe(1);
    await seedPackage(t, owner, "late");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const ready = await directory(t, "maker");
    if (ready.status !== "ready") throw new Error("Build failed");
    const names = new Set<string>();
    for (let n = 0; n < ready.counts.packages; n++) {
      for (const item of await artifacts(t, "maker", ready.generation, "packages", n))
        names.add(item.name);
    }
    expect(names.size).toBe(7);
    expect(names.has("late")).toBe(false);
    expect(await t.run((ctx) => ctx.db.query("aiCatalogSnapshots").take(2))).toHaveLength(1);
  });

  it("resumes a canceled step in the same generation without duplicating a pending builder", async () => {
    const t = createTest();
    const owner = await seedPublisher(t);
    await seedPackage(t, owner, "plugin");
    await t.mutation(api.aiCatalogSnapshots.ensureDirectory, { handle: "maker" });
    const row = (await t.run((ctx) => ctx.db.query("aiCatalogSnapshots").unique()))!;
    vi.setSystemTime(Date.now() + 31_000);
    await t.mutation(api.aiCatalogSnapshots.ensureDirectory, { handle: "maker" });
    expect((await t.run((ctx) => ctx.db.get(row._id)))?.scheduledId).toBe(row.scheduledId);
    await t.run((ctx) => ctx.scheduler.cancel(row.scheduledId!));
    await t.mutation(api.aiCatalogSnapshots.ensureDirectory, { handle: "maker" });
    const resumed = (await t.run((ctx) => ctx.db.get(row._id)))!;
    expect(resumed.scheduledId).not.toBe(row.scheduledId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await directory(t, "maker")).toMatchObject({ status: "ready", generation: row._id });
    expect(await t.run((ctx) => ctx.db.query("aiCatalogSnapshots").take(2))).toHaveLength(1);
  });

  it("serves the previous ready generation during refresh and retains old links for 24 hours", async () => {
    const t = createTest();
    const owner = await seedPublisher(t);
    await seedPackage(t, owner, "first");
    const old = await build(t, "maker");
    await seedPackage(t, owner, "late");
    vi.setSystemTime(Date.now() + FIVE_MINUTES + 1);
    expect(await directory(t, "maker")).toMatchObject({
      generation: old.generation,
      refreshNeeded: true,
    });
    await t.mutation(api.aiCatalogSnapshots.ensureDirectory, { handle: "maker" });
    await t.mutation(api.aiCatalogSnapshots.ensureDirectory, { handle: "maker" });
    expect(await directory(t, "maker")).toMatchObject({
      generation: old.generation,
      refreshNeeded: true,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const ready = await directory(t, "maker");
    if (ready.status !== "ready") throw new Error("Refresh failed");
    expect(ready.generation).not.toBe(old.generation);
    expect(
      new Set((await artifacts(t, "maker", old.generation, "packages", 0)).map((i) => i.name)),
    ).toEqual(new Set(["first"]));
    expect(
      new Set((await artifacts(t, "maker", ready.generation, "packages", 0)).map((i) => i.name)),
    ).toEqual(new Set(["first", "late"]));
    vi.setSystemTime(Date.now() + DAY + 1);
    expect(
      await t.query(api.aiCatalogSnapshots.getShard, {
        handle: "maker",
        generation: old.generation,
        section: "packages",
        ordinal: 0,
        now: Date.now(),
      }),
    ).toBeNull();
    expect(await directory(t, "maker")).toEqual({ status: "building" });
    await t.mutation(internal.aiCatalogSnapshots.pruneExpiredInternal, {});
    expect(await t.run((ctx) => ctx.db.query("aiCatalogShards").take(1))).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("aiCatalogSnapshots").take(1))).toEqual([]);
  });

  it("keeps legacy personal owners public with bounded lookups and rechecks owner deactivation", async () => {
    const t = createTest();
    const owner = await seedPublisher(t, "legacy", true);
    await t.run(async (ctx) => {
      await ctx.db.patch(owner.publisherId, { linkedUserId: undefined });
      await ctx.db.insert("publisherMembers", {
        publisherId: owner.publisherId,
        userId: owner.userId,
        role: "owner",
        createdAt: 1,
        updatedAt: 1,
      });
      for (let n = 0; n < 100; n++) {
        await ctx.db.insert("publisherMembers", {
          publisherId: owner.publisherId,
          userId: owner.userId,
          role: "publisher",
          createdAt: 1,
          updatedAt: 1,
        });
      }
    });
    const ready = await build(t, "legacy");
    expect(ready.status).toBe("ready");
    await t.run((ctx) => ctx.db.patch(owner.userId, { deletedAt: 3 }));
    expect(await directory(t, "legacy")).toEqual({ status: "not-found" });
  });

  it("fails explicit publisher read budgets instead of returning a partial list", async () => {
    const t = createTest();
    const owners = [];
    for (let n = 0; n < 6; n++) owners.push(await seedPublisher(t, "large-" + n));
    const root = await build(t);
    // Documents can grow after membership freezes; never silently drop the tail.
    for (const owner of owners) {
      await t.run((ctx) => ctx.db.patch(owner.publisherId, { bio: "x".repeat(800_000) }));
    }
    await expect(publisherItems(t, root.generation, 0)).rejects.toThrow(
      "ai_catalog_read_budget_exceeded",
    );
  });

  it("preserves the root Agent Plugin ZIP even alongside a gzip package artifact", async () => {
    const t = createTest();
    const owner = await seedPublisher(t);
    const pkg = await seedPackage(t, owner, "dual");
    await t.run((ctx) =>
      ctx.db.patch(pkg.releaseId, {
        artifactKind: "npm-pack",
        clawpackStorageId: pkg.storageId,
      }),
    );
    const ready = await build(t, "maker");
    const items = await artifacts(t, "maker", ready.generation, "packages", 0);
    expect(items).toMatchObject([
      {
        kind: "codex-plugin",
        gzip: true,
        path: "/api/v1/packages/dual/versions/1.0.0/artifact/download",
      },
      {
        kind: "agent-plugin",
        gzip: false,
        path: "/api/v1/packages/dual/download?version=1.0.0&format=agent-plugin",
      },
    ]);
  });

  it("reports directory capacity overflow explicitly and retries only after the throttle", async () => {
    const t = createTest();
    await seedPublisher(t);
    await t.mutation(api.aiCatalogSnapshots.ensureDirectory, {});
    const row = (await t.run((ctx) => ctx.db.query("aiCatalogSnapshots").unique()))!;
    // Exercise the production boundary without allocating 2,000,001 fixtures.
    await t.run((ctx) =>
      ctx.db.patch(row._id, { counts: { publishers: 20_000, skills: 0, packages: 0 } }),
    );
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await expect(directory(t)).rejects.toThrow("ai_catalog_directory_limit_exceeded");
    expect(
      await t.query(api.aiCatalogSnapshots.getShard, {
        generation: row._id,
        section: "publishers",
        ordinal: 0,
        now: Date.now(),
      }),
    ).toBeNull();
    await t.mutation(api.aiCatalogSnapshots.ensureDirectory, {});
    expect(await t.run((ctx) => ctx.db.query("aiCatalogSnapshots").take(2))).toHaveLength(1);
    vi.setSystemTime(Date.now() + FIVE_MINUTES + 1);
    expect(await directory(t)).toEqual({ status: "building" });
    expect((await build(t)).generation).not.toBe(row._id);
  });

  it("bounds retention work and deletes child shards before their expired parent", async () => {
    const t = createTest();
    const owner = await seedPublisher(t);
    const ready = await build(t);
    const id = ready.generation as Id<"aiCatalogSnapshots">;
    await t.run(async (ctx) => {
      const first = (await ctx.db.query("aiCatalogShards").first())!;
      await ctx.db.delete(first._id);
      for (let ordinal = 0; ordinal < 501; ordinal++) {
        await ctx.db.insert("aiCatalogShards", {
          snapshotId: id,
          section: "publishers",
          ordinal,
          ids: [owner.publisherId],
        });
      }
      await ctx.db.patch(id, { expirationTime: Date.now() - 1 });
    });
    await t.mutation(internal.aiCatalogSnapshots.pruneExpiredInternal, {});
    expect(await t.run((ctx) => ctx.db.query("aiCatalogShards").take(502))).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.get(id))).not.toBeNull();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.run((ctx) => ctx.db.get(id))).toBeNull();
    expect(await t.run((ctx) => ctx.db.query("aiCatalogShards").take(1))).toEqual([]);
  });

  it("expires abandoned builds and never publishes a generation whose owner became private", async () => {
    const t = createTest();
    const owner = await seedPublisher(t);
    await seedPackage(t, owner, "plugin");
    await t.mutation(api.aiCatalogSnapshots.ensureDirectory, { handle: "maker" });
    const old = (await t.run((ctx) => ctx.db.query("aiCatalogSnapshots").unique()))!;
    vi.setSystemTime(Date.now() + DAY + 1);
    await t.mutation(api.aiCatalogSnapshots.ensureDirectory, { handle: "maker" });
    expect(await t.run((ctx) => ctx.db.query("aiCatalogSnapshots").take(3))).toHaveLength(2);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const ready = await directory(t, "maker");
    expect(ready.status).toBe("ready");
    expect(ready).not.toMatchObject({ generation: old._id });
    vi.setSystemTime(Date.now() + FIVE_MINUTES + 1);
    await t.mutation(api.aiCatalogSnapshots.ensureDirectory, { handle: "maker" });
    await t.run((ctx) => ctx.db.patch(owner.publisherId, { deletedAt: 1 }));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await directory(t, "maker")).toEqual({ status: "not-found" });
    const newest = await t.run((ctx) => ctx.db.query("aiCatalogSnapshots").order("desc").first());
    expect(newest?.state).toBe("retired");
  });
});
