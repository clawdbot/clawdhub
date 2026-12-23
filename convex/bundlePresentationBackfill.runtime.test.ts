/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { sha256Hex } from "./lib/hash";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const backfill = internal.migrations.runPluginManifestSummaryBackfillPage;
const page = { family: "bundle-plugin" as const, limit: 1 };
const apply = { ...page, dryRun: false, confirm: "backfill-plugin-manifest-summaries" };
const originalSummary = {
  schemaVersion: 1 as const,
  categories: ["maps"],
  icon: "/original.png",
  configFields: [],
  mcpServers: [],
  bundledSkills: [],
};
const agentSchema = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const ui = {
  displayName: "Map explorer",
  shortDescription: "Find places",
  longDescription: "Explore a custom map.",
  defaultPrompt: ["Find a park"],
};

async function fixture(
  options: {
    path: string;
    raw: Record<string, unknown>;
    stored?: Record<string, unknown>;
    mcp?: { text: string; path: string; declaredSize?: number };
    extraFiles?: Array<{ path: string; text: string }>;
  },
  t = convexTest(schema, modules),
) {
  const ids = await t.run(async (ctx) => {
    const ownerUserId = await ctx.db.insert("users", { handle: "cartographer" });
    const packageId = await ctx.db.insert("packages", {
      name: "mapping",
      normalizedName: "mapping",
      displayName: "Publisher name",
      summary: "Publisher summary",
      family: "bundle-plugin",
      runtimeId: "mapping",
      icon: "/publisher.png",
      categories: ["maps"],
      topics: ["publisher-topic"],
      ownerUserId,
      channel: "community",
      isOfficial: false,
      scanStatus: "clean",
      tags: {},
      stats: { downloads: 0, installs: 0, stars: 0, versions: 1 },
      createdAt: 1,
      updatedAt: 1,
    });
    const files: Doc<"packageReleases">["files"] = [];
    async function file(path: string, text: string, declaredSize?: number) {
      const blob = new Blob([text]);
      const storageId = await ctx.storage.store(blob);
      const sha256 = await sha256Hex(new Uint8Array(await blob.arrayBuffer()));
      files.push({ path, storageId, size: declaredSize ?? blob.size, sha256 });
    }
    await file(options.path, JSON.stringify(options.raw));
    await file(
      "skills/parks/SKILL.md",
      "---\nname: Park finder\ndescription: Search for parks.\n---\n",
    );
    if (options.mcp) await file(options.mcp.path, options.mcp.text, options.mcp.declaredSize);
    for (const extra of options.extraFiles ?? []) await file(extra.path, extra.text);
    const releaseId = await ctx.db.insert("packageReleases", {
      packageId,
      version: "1.0.0",
      summary: "Publisher release summary",
      runtimeId: "mapping",
      changelog: "Ship map",
      distTags: ["latest"],
      files,
      integritySha256: "a".repeat(64),
      sha256hash: "b".repeat(64),
      source: { repo: "cartographer/maps", commit: "c".repeat(40) },
      normalizedBundleManifest: options.stored,
      pluginManifestSummary: originalSummary,
      manualModeration: {
        state: "approved",
        reason: "Previously reviewed",
        reviewerUserId: ownerUserId,
        updatedAt: 1,
      },
      createdBy: ownerUserId,
      createdAt: 1,
    });
    await ctx.db.patch(packageId, {
      latestReleaseId: releaseId,
      tags: { latest: releaseId },
      latestVersionSummary: {
        version: "1.0.0",
        changelog: "Ship map",
        createdAt: 1,
        icon: "/publisher.png",
      },
    });
    return { packageId, releaseId };
  });
  const read = () =>
    t.run(async (ctx) => ({
      pkg: (await ctx.db.get(ids.packageId))!,
      release: (await ctx.db.get(ids.releaseId))!,
    }));
  return { t, read, ...ids };
}

describe("paged plugin listing-link backfill", () => {
  const preview = { ...page, linksOnly: true };
  const applyLinks = { ...preview, dryRun: false, confirm: "backfill-plugin-links" };

  it("resumes in bounded pages even when a family contains a former Template", async () => {
    const input = { path: "openclaw.plugin.json", raw: { homepage: "https://map.example" } };
    const { t, packageId } = await fixture(input);
    await t.run((ctx) => ctx.db.patch(packageId, { templateRankIndexed: true }));
    for (let i = 1; i < 6; i++) await fixture(input, t);
    const first = await t.action(backfill, { ...preview, limit: 100 });
    expect(first).toMatchObject({
      scannedPackages: 5,
      changedReleases: 5,
      patchedReleases: 0,
      isDone: false,
    });
    const last = await t.action(backfill, { ...preview, limit: 100, cursor: first.continueCursor });
    expect(last).toMatchObject({
      scannedPackages: 1,
      changedReleases: 1,
      patchedReleases: 0,
      isDone: true,
    });
    expect(new Set([...first.samples, ...last.samples].map((row) => row.releaseId)).size).toBe(6);
  });

  it.each(["code-plugin", "bundle-plugin"] as const)(
    "patches only listing links on a latest %s release",
    async (family) => {
      const { t, read, packageId, releaseId } = await fixture({
        path: "openclaw.plugin.json",
        raw: {
          id: "map",
          homepage: "https://map.example",
          privacyPolicyUrl: "http://invalid.example",
        },
        extraFiles: [
          {
            path: ".codex-plugin/plugin.json",
            text: JSON.stringify({
              interface: {
                websiteURL: "https://codex.example",
                privacyPolicyURL: "https://map.example/privacy",
              },
            }),
          },
          {
            path: ".claude-plugin/plugin.json",
            text: JSON.stringify({ termsOfServiceURL: "https://map.example/terms" }),
          },
          { path: "package.json", text: JSON.stringify({ homepage: "https://wrong.example" }) },
        ],
      });
      await t.run(async (ctx) => {
        await ctx.db.patch(packageId, { family });
      });
      const before = await read();
      const links = {
        homepage: "https://map.example/",
        privacyPolicyUrl: "https://map.example/privacy",
        termsOfServiceUrl: "https://map.example/terms",
      };
      await expect(t.action(backfill, { ...preview, family })).resolves.toMatchObject({
        dryRun: true,
        changedReleases: 1,
        patchedReleases: 0,
      });
      expect(await read()).toEqual(before);
      await expect(
        t.action(backfill, { ...preview, family, dryRun: false, confirm: apply.confirm }),
      ).rejects.toThrow("backfill-plugin-links");
      await expect(t.action(backfill, { ...applyLinks, family })).resolves.toMatchObject({
        changedReleases: 1,
        patchedReleases: 1,
      });
      expect(await read()).toEqual({
        pkg: before.pkg,
        release: { ...before.release, pluginManifestSummary: { ...originalSummary, ...links } },
      });
      await expect(t.action(backfill, { ...applyLinks, family })).resolves.toMatchObject({
        unchangedReleases: 1,
        changedReleases: 0,
        patchedReleases: 0,
      });
      // The existing full-summary repair must not strip the new fields.
      await t.action(backfill, { ...apply, family });
      expect((await read()).release.pluginManifestSummary).toMatchObject(links);
      await t.run((ctx) => ctx.db.patch(packageId, { latestReleaseId: undefined }));
      await expect(
        t.mutation(internal.migrations.applyPluginManifestSummaryBackfillPatch, {
          releaseId,
          pluginManifestSummary: originalSummary,
          links: { homepage: "https://stale.example/" },
        }),
      ).resolves.toBe(false);
    },
  );

  it("merges into a concurrently edited summary, and does not restore one concurrently removed", async () => {
    const { t, read, releaseId } = await fixture({
      path: "openclaw.plugin.json",
      raw: { homepage: "https://map.example" },
    });
    const patch = { releaseId, links: { homepage: "https://map.example/" } };
    await t.run((ctx) =>
      ctx.db.patch(releaseId, { pluginManifestSummary: { ...originalSummary, icon: "/new-icon" } }),
    );
    await expect(
      t.mutation(internal.migrations.applyPluginManifestSummaryBackfillPatch, patch),
    ).resolves.toBe(true);
    expect((await read()).release.pluginManifestSummary).toEqual({
      ...originalSummary,
      icon: "/new-icon",
      ...patch.links,
    });
    await t.run((ctx) => ctx.db.patch(releaseId, { pluginManifestSummary: undefined }));
    await expect(
      t.mutation(internal.migrations.applyPluginManifestSummaryBackfillPatch, patch),
    ).resolves.toBe(false);
  });

  it("falls through malformed companions to a marked Agent Plugins manifest and builds a missing summary", async () => {
    const { t, read, releaseId } = await fixture({
      path: "openclaw.plugin.json",
      raw: { id: "map", channels: ["maps"] },
      extraFiles: [
        { path: ".codex-plugin/plugin.json", text: "{" },
        {
          path: "plugin.json",
          text: JSON.stringify({
            $schema: agentSchema,
            name: "map",
            homepage: "https://agent.example",
          }),
        },
      ],
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(releaseId, {
        pluginFamily: "code-plugin",
        pluginManifestSummary: undefined,
      });
    });
    await expect(t.action(backfill, applyLinks)).resolves.toMatchObject({ patchedReleases: 1 });
    expect((await read()).release.pluginManifestSummary).toMatchObject({
      homepage: "https://agent.example/",
      channels: ["maps"],
    });
  });

  it("does not write from an unrelated root manifest or a lower-priority fallback when storage is missing", async () => {
    const { t, read, releaseId } = await fixture({
      path: ".claude-plugin/plugin.json",
      raw: { homepage: "https://claude.example" },
      extraFiles: [
        {
          path: "plugin.json",
          text: JSON.stringify({
            name: "unrelated",
            termsOfServiceUrl: "https://wrong.example/terms",
          }),
        },
      ],
    });
    const before = await read();
    const [claude] = before.release.files;
    await t.run((ctx) => ctx.storage.delete(claude.storageId));
    await expect(t.action(backfill, applyLinks)).resolves.toMatchObject({
      patchedReleases: 0,
      linkReadFailures: ["mapping"],
    });
    expect(await read()).toEqual(before);
    await t.run((ctx) =>
      ctx.db.patch(releaseId, {
        files: before.release.files.filter((file) => file.storageId !== claude.storageId),
      }),
    );
    await expect(t.action(backfill, applyLinks)).resolves.toMatchObject({
      changedReleases: 0,
      patchedReleases: 0,
    });
  });
  it("does not need a lower-priority blob when all three links are already known", async () => {
    const { t, read } = await fixture({
      path: "openclaw.plugin.json",
      raw: {
        homepage: "https://map.example",
        privacyPolicyUrl: "https://map.example/p",
        termsOfServiceUrl: "https://map.example/t",
      },
      extraFiles: [{ path: ".claude-plugin/plugin.json", text: "{}" }],
    });
    const { release } = await read();
    await t.run((ctx) =>
      ctx.storage.delete(
        release.files.find((file) => file.path === ".claude-plugin/plugin.json")!.storageId,
      ),
    );
    await expect(t.action(backfill, preview)).resolves.toMatchObject({
      changedReleases: 1,
      patchedReleases: 0,
    });
  });
});

describe("paged bundle presentation backfill", () => {
  it.each(["codex", "agent"] as const)(
    "regenerates a rootless %s summary without touching publisher or artifact state",
    async (format) => {
      const isAgent = format === "agent";
      const raw = isAgent
        ? { name: "mapping", $schema: agentSchema, extensions: { "com.openai": { interface: ui } } }
        : { name: "mapping", interface: ui };
      const { t, read } = await fixture({
        path: isAgent ? "plugin.json" : ".codex-plugin/plugin.json",
        raw,
        stored: isAgent ? { name: "mapping", dollar_schema: agentSchema } : undefined,
        mcp: {
          path: isAgent ? "mcp.json" : ".mcp.json",
          text: JSON.stringify({
            ...(isAgent && { $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json" }),
            mcpServers: {
              geo: { command: "do-not-project-this", env: { token: "not-for-display" } },
            },
          }),
        },
      });
      const before = await read();
      await expect(t.action(backfill, page)).resolves.toMatchObject({
        dryRun: true,
        changedReleases: 1,
        patchedReleases: 0,
        samples: [
          {
            bundleFormat: format,
            presentationFields: ["displayName", "longDescription", "shortDescription"],
            recommendedPromptCount: 1,
          },
        ],
      });
      expect(await read()).toEqual(before);
      await expect(t.action(backfill, { ...page, dryRun: false })).rejects.toThrow("confirm");
      expect(await read()).toEqual(before);
      await expect(t.action(backfill, apply)).resolves.toMatchObject({
        changedReleases: 1,
        patchedReleases: 1,
      });
      const after = await read();
      expect(after.pkg).toEqual(before.pkg);
      expect({
        ...after.release,
        pluginManifestSummary: before.release.pluginManifestSummary,
      }).toEqual(before.release);
      expect(after.release.pluginManifestSummary).toMatchObject({
        icon: originalSummary.icon,
        categories: originalSummary.categories,
        presentation: {
          displayName: ui.displayName,
          shortDescription: ui.shortDescription,
          longDescription: ui.longDescription,
        },
        recommendedPrompts: ui.defaultPrompt,
        bundledSkills: [{ name: "Park finder", skillMdPath: "skills/parks/SKILL.md" }],
        mcpServers: [{ name: "geo" }],
      });
      expect(after.release.pluginManifestSummary?.mcpServers).toEqual([{ name: "geo" }]);
      await expect(t.action(backfill, apply)).resolves.toMatchObject({
        unchangedReleases: 1,
        changedReleases: 0,
        patchedReleases: 0,
      });
    },
  );

  it("never uses foreign presentation for a native release after a parent-family change", async () => {
    const { t, read, releaseId } = await fixture({
      path: ".codex-plugin/plugin.json",
      raw: { name: "mapping", interface: ui },
    });
    await t.run((ctx) =>
      ctx.db.patch(releaseId, {
        pluginFamily: "code-plugin",
        extractedPluginManifest: { id: "native", name: "Native title" },
      }),
    );
    await t.action(backfill, apply);
    const { release } = await read();
    expect(release.pluginManifestSummary?.manifestIdentity?.name).toBe("Native title");
    expect(release.pluginManifestSummary?.presentation).toBeUndefined();
  });

  it("does not treat an unrelated plugin.json or a normalized schema lookalike as Agent Plugins", async () => {
    const { t, read } = await fixture({
      path: "plugin.json",
      raw: { name: "not-agent" },
      stored: { name: "not-agent", schema: agentSchema },
    });
    const before = await read();
    await expect(t.action(backfill, apply)).resolves.toMatchObject({
      skippedMissingManifest: 1,
      patchedReleases: 0,
    });
    expect(await read()).toEqual(before);
  });

  it("fills missing presentation fields but preserves an existing publisher override", async () => {
    const { t, read, releaseId } = await fixture({
      path: ".codex-plugin/plugin.json",
      raw: { name: "mapping", interface: ui },
    });
    await t.run(async (ctx) =>
      ctx.db.patch(releaseId, {
        pluginManifestSummary: {
          ...originalSummary,
          presentation: { displayName: "Release-specific publisher title" },
        },
      }),
    );
    await expect(t.action(backfill, apply)).resolves.toMatchObject({ patchedReleases: 1 });
    expect((await read()).release.pluginManifestSummary?.presentation).toEqual({
      displayName: "Release-specific publisher title",
      shortDescription: ui.shortDescription,
      longDescription: ui.longDescription,
    });
  });

  it("rebuilds the same missing summary for category review without adopting a foreign category", async () => {
    const { t, read, releaseId } = await fixture({
      path: ".codex-plugin/plugin.json",
      raw: { name: "mapping", categories: ["scheduling"], interface: ui },
      extraFiles: [
        {
          path: "openclaw.plugin.json",
          text: JSON.stringify({ id: "mapping", categories: ["productivity"] }),
        },
      ],
      mcp: {
        path: ".mcp.json",
        text: JSON.stringify({ mcpServers: { geo: { command: "not-for-display" } } }),
      },
    });
    await t.run(async (ctx) => ctx.db.patch(releaseId, { pluginManifestSummary: undefined }));
    const runId = "missing-bundle-summary";
    await expect(
      t.action(internal.pluginCategoryRefresh.preview, { runId }),
    ).resolves.toMatchObject({ previewed: 1, failed: 0 });
    const {
      page: [row],
    } = await t.query(internal.pluginCategoryRefresh.list, {
      runId,
      paginationOpts: { cursor: null, numItems: 1 },
    });
    expect(row).toMatchObject({
      categories: ["productivity"],
      classification: { source: "manifest" },
      newReleaseSummary: {
        presentation: { displayName: ui.displayName },
        mcpServers: [{ name: "geo" }],
        bundledSkills: [{ name: "Park finder" }],
      },
    });
    await t.action(backfill, apply);
    expect((await read()).release.pluginManifestSummary).toEqual(row.newReleaseSummary);
  });

  it("skips an oversized actual inventory blob rather than saving a partial summary", async () => {
    const { t, read } = await fixture({
      path: ".codex-plugin/plugin.json",
      raw: { name: "mapping", interface: ui },
      mcp: { text: "x".repeat(65537), path: ".mcp.json", declaredSize: 1 },
    });
    const before = await read();
    await expect(t.action(backfill, apply)).resolves.toMatchObject({
      skippedBundleSummaryReadErrorReleases: 1,
      patchedReleases: 0,
    });
    expect(await read()).toEqual(before);
  });

  it("does not modify a release which stopped being latest between preview and patch", async () => {
    const { t, read, packageId, releaseId } = await fixture({
      path: ".codex-plugin/plugin.json",
      raw: { name: "mapping" },
    });
    await t.run(async (ctx) => ctx.db.patch(packageId, { latestReleaseId: undefined }));
    const before = await read();
    await expect(
      t.mutation(internal.migrations.applyPluginManifestSummaryBackfillPatch, {
        releaseId,
        pluginManifestSummary: { ...originalSummary, presentation: { displayName: "stale" } },
      }),
    ).resolves.toBe(false);
    expect(await read()).toEqual(before);
  });
});
