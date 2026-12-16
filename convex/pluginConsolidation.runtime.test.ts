/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { convexTest } from "convex-test";
import { expect, it } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
const modules = import.meta.glob("./**/*.ts");
const repair = internal.maintenance.consolidatePluginListings;
async function fixture() {
  const t = convexTest(schema, modules);
  const rows = await t.run(async (ctx) => {
    const user = await ctx.db.insert("users", { handle: "uploader" });
    const owner = await ctx.db.insert("publishers", {
      kind: "org",
      handle: "maker",
      displayName: "Maker",
      createdAt: 1,
      updatedAt: 1,
    });
    await ctx.db.insert("officialPublishers", { publisherId: owner, createdAt: 1, updatedAt: 1 });
    async function add(name: string, runtimeId: string, downloads: number, version: string) {
      const id = await ctx.db.insert("packages", {
        name,
        normalizedName: name,
        displayName: name,
        channel: "official",
        isOfficial: true,
        ownerPublisherId: owner,
        ownerUserId: user,
        runtimeId,
        tags: {},
        family: runtimeId === "old" ? "code-plugin" : "bundle-plugin",
        stats: { downloads, installs: 1, versions: 1, stars: 0 },
        createdAt: 1,
        updatedAt: 1,
      });
      const release = await ctx.db.insert("packageReleases", {
        packageId: id,
        version,
        integritySha256: "a".repeat(64),
        createdAt: 1,
        createdBy: user,
        files: [],
        changelog: "",
        distTags: ["latest"],
        runtimeId,
      });
      await ctx.db.patch(id, {
        latestReleaseId: release,
        tags: { latest: release },
        latestVersionSummary: { version, createdAt: 1, changelog: "" },
      });
      return { id, release };
    }
    return {
      main: await add("demo", "demo", 583, "1.7.1"),
      same: await add("demo-openclaw", "demo", 228, "1.0.4"),
      other: await add("@maker/old", "old", 183, "1.0.2"),
    };
  });
  const args = { owner: "maker", target: rows.main.id, sources: [rows.same.id, rows.other.id] };
  return { t, rows, args };
}
it("preserves releases, accounts once, and rolls back without losing later downloads", async () => {
  const { t, rows, args } = await fixture();
  const read = () =>
    t.run(async (ctx) =>
      Promise.all([rows.main, rows.same, rows.other].map((r) => ctx.db.get(r.id))),
    );
  const plan = await t.mutation(repair, args);
  expect(plan.downloads).toBe(994);
  expect((await read())[0]?.family).toBe("bundle-plugin");
  const apply = { ...args, dryRun: false, confirm: plan.confirm };
  await t.mutation(repair, apply);
  expect((await read()).map((p) => p?.stats.downloads)).toEqual([994, 0, 0]);
  expect((await read())[0]?.family).toBe("code-plugin");
  expect((await t.run((ctx) => ctx.db.get(rows.main.release)))?.pluginFamily).toBe("bundle-plugin");
  expect((await t.mutation(repair, args)).changed).toBe(false);
  await t.run((ctx) =>
    ctx.db.insert("packageStatEvents", {
      packageId: rows.same.id,
      kind: "download",
      occurredAt: 5,
    }),
  );
  await t.mutation(internal.packages.processPackageStatEventsInternal, {});
  expect((await read()).map((p) => p?.stats.downloads)).toEqual([995, 0, 0]);
  const undo = { ...args, rollback: true };
  const preview = await t.mutation(repair, undo);
  await t.mutation(repair, { ...undo, dryRun: false, confirm: preview.confirm });
  expect((await read()).map((p) => p?.stats.downloads)).toEqual([583, 229, 183]);
  expect((await read())[0]?.family).toBe("bundle-plugin");
});
it("excludes a conflicting ID only for its intended target and keeps legacy reads exact", async () => {
  const { t, rows, args } = await fixture();
  const info = (name: string) =>
    t.query(internal.packages.getByNameForViewerInternal, { name, resolvePluginRef: true });
  expect(await info("demo")).toBeNull();
  const plan = await t.mutation(repair, args);
  await t.mutation(repair, { ...args, dryRun: false, confirm: plan.confirm });
  expect((await info("demo"))?.package?._id).toBe(rows.main.id);
  expect((await info("demo-openclaw"))?.package?._id).toBe(rows.same.id);
  expect((await info("@maker/old"))?.package?.runtimeId).toBe("old");
  for (const [name, version, family] of [
    ["demo", "1.7.1", "bundle-plugin"],
    ["demo-openclaw", "1.0.4", "bundle-plugin"],
    ["@maker/old", "1.0.2", "code-plugin"],
  ]) {
    const versionRead = await t.query(internal.packages.getVersionByNameForViewerInternal, {
      name,
      version,
    });
    expect(versionRead?.package.family).toBe(family);
    expect(versionRead?.version.version).toBe(version);
  }
});
it("requires an exact preview and refuses stale counts, unrelated owners and pending versions", async () => {
  const { t, rows, args } = await fixture();
  const plan = await t.mutation(repair, args);
  await expect(t.mutation(repair, { ...args, dryRun: false })).rejects.toThrow("Preview");
  await expect(t.mutation(repair, { ...args, owner: "different" })).rejects.toThrow("publisher");
  await expect(t.mutation(repair, { ...args, sources: [args.target] })).rejects.toThrow("distinct");
  await t.run((ctx) =>
    ctx.db.patch(rows.same.id, { stats: { downloads: 230, installs: 1, versions: 1, stars: 0 } }),
  );
  await expect(
    t.mutation(repair, { ...args, dryRun: false, confirm: plan.confirm }),
  ).rejects.toThrow("Preview");
  await t.run((ctx) => ctx.db.patch(rows.main.release, { publicationStatus: "pending" }));
  await expect(t.mutation(repair, args)).rejects.toThrow("pending");
  expect((await t.run((ctx) => ctx.db.get(rows.same.id)))?.stats.downloads).toBe(230);
});
it("refuses automatic rollback once native releases exist", async () => {
  const { t, rows, args } = await fixture();
  const plan = await t.mutation(repair, args);
  await t.mutation(repair, { ...args, dryRun: false, confirm: plan.confirm });
  await t.run((ctx) => ctx.db.patch(rows.main.release, { pluginFamily: "code-plugin" }));
  await expect(t.mutation(repair, { ...args, rollback: true })).rejects.toThrow(
    "separate rollback",
  );
});
it("follows a new native release only through a matching runtime ID, retaining exact pins", async () => {
  const { t, rows, args } = await fixture();
  const preview = await t.mutation(repair, args);
  await t.mutation(repair, { ...args, dryRun: false, confirm: preview.confirm });
  const name = "demo-openclaw";
  const version = "2.0.0";
  const info = () =>
    t.query(internal.packages.getByNameForViewerInternal, { name, resolvePluginRef: true });
  const read = (pkg: string, v: string) =>
    t.query(internal.packages.getVersionByNameForViewerInternal, { name: pkg, version: v });
  expect((await info())?.package?.latestVersion).toBe("1.0.4");
  const current = await t.run(async (ctx) => {
    const pkg = await ctx.db.get(rows.main.id);
    if (!pkg) throw new Error("missing target");
    const id = await ctx.db.insert("packageReleases", {
      packageId: pkg._id,
      version,
      integritySha256: "a".repeat(64),
      createdAt: 2,
      createdBy: pkg.ownerUserId,
      files: [],
      changelog: "",
      distTags: ["latest"],
      runtimeId: "demo",
      pluginFamily: "code-plugin",
      artifactKind: "npm-pack",
      clawpackFormat: "tgz",
      clawpackSha256: "b".repeat(64),
    });
    await ctx.db.patch(pkg._id, {
      latestReleaseId: id,
      tags: { latest: id },
      latestVersionSummary: { version, createdAt: 2, changelog: "" },
    });
    return id;
  });
  expect((await info())?.package).toMatchObject({ name, latestVersion: version });
  const resolvedId = (await info())?.package?._id;
  expect(resolvedId).toBe(rows.main.id);
  const resolve = (packageId: typeof rows.main.id) =>
    t.query(internal.packages.getReleaseForViewerInternal, { name, version, packageId });
  expect((await resolve(rows.main.id))?.release._id).toBe(current);
  expect((await resolve(rows.same.id))?.release._id).toBe(current);
  expect(await resolve(rows.other.id)).toBeNull();
  expect((await read(name, version))?.version._id).toBe(current);
  expect((await read(name, "1.0.4"))?.version._id).toBe(rows.same.release);
  expect(await read(name, "1.7.1")).toBeNull();
  expect(await read("@maker/old", version)).toBeNull();
  expect(
    (await t.query(internal.packages.getVersionSecurityByNameForViewerInternal, { name, version }))
      ?.package.name,
  ).toBe(name);
  await t.run((ctx) => ctx.db.patch(rows.main.id, { channel: "private" }));
  expect(await read(name, version)).toBeNull();
  expect((await info())?.package?.latestVersion).toBe("1.0.4");
});
it("admits the native target and independent old ID, not a second update stream for the same ID", async () => {
  const { t, rows, args } = await fixture();
  const main = await t.run((ctx) => ctx.db.get(rows.main.id));
  if (!main) throw new Error("missing plugin");
  const publish = (name: string, runtimeId: string) =>
    t.mutation(internal.packages.insertReleaseInternal, {
      actorUserId: main.ownerUserId,
      ownerUserId: main.ownerUserId,
      ownerPublisherId: main.ownerPublisherId,
      name,
      displayName: name,
      runtimeId,
      family: "code-plugin",
      version: "2.0.0",
      changelog: "",
      summary: "updated",
      tags: ["latest"],
      files: [],
      integritySha256: "b".repeat(64),
      sha256hash: "c".repeat(64),
      artifactKind: "npm-pack",
      clawpackFormat: "tgz",
      clawpackSha256: "b".repeat(64),
    });
  await expect(publish("demo", "demo")).rejects.toThrow("family changes");
  const plan = await t.mutation(repair, args);
  await t.mutation(repair, { ...args, dryRun: false, confirm: plan.confirm });
  expect((await publish("demo", "demo")).packageId).toBe(rows.main.id);
  expect((await publish("@maker/old", "old")).packageId).toBe(rows.other.id);
  await expect(publish("demo-openclaw", "demo")).rejects.toThrow("consolidated plugin");
  await expect(publish("@maker/old", "demo")).rejects.toThrow("consolidated plugin");
});

it("refuses a different-ID bundle without a native maintenance path", async () => {
  const { t, rows, args } = await fixture();
  await t.run((ctx) => ctx.db.patch(rows.other.id, { family: "bundle-plugin" }));
  await expect(t.mutation(repair, args)).rejects.toThrow("distinct runtime");
});
