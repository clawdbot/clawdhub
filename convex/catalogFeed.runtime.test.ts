/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { CATALOG_FEED_ID } from "clawhub-schema";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";

// Route behavior assumes verified ingress; trust validation is covered by httpRateLimit.edge.test.ts.
vi.mock("./lib/verifiedClientIp", () => ({
  getVerifiedClientIp: async () => "203.0.113.1",
}));
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { sha256Hex } from "./lib/hash";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const digest = `sha256:${"a".repeat(64)}`;

describe("experimental Template feed runtime", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("stores and serves the exact publication by default", async () => {
    const t = convexTest(schema, modules);
    registerRateLimiter(t, "rateLimiterV2");
    const publisherId = await t.run(async (ctx) => {
      const createdPublisherId = await ctx.db.insert("publishers", {
        kind: "org",
        handle: "openclaw",
        displayName: "OpenClaw",
        createdAt: 1,
        updatedAt: 1,
      });
      await ctx.db.insert("officialPublishers", {
        publisherId: createdPublisherId,
        createdAt: 1,
        updatedAt: 1,
      });
      return createdPublisherId;
    });
    const stored = await t.mutation(internal.catalogFeed.storeTemplatePublication, {
      generatedAt: "2026-07-24T00:00:00.000Z",
      expiresAt: "2026-07-25T00:00:00.000Z",
      entries: [
        {
          type: "template",
          id: "@openclaw/runtime-proof",
          title: "Runtime proof",
          version: "1.0.0",
          state: "available",
          publisher: { id: "openclaw", trust: "official" },
          templateManifestSummary: {
            schemaVersion: 1,
            agent: { id: "runtime-proof", name: "Runtime proof" },
            workspace: { bootstrapFiles: ["SOUL.md"], fileCount: 1 },
            packages: { skillCount: 0, pluginCount: 0 },
            mcpServerCount: 0,
            cronJobCount: 0,
          },
          install: {
            candidates: [
              {
                sourceRef: "public-clawhub",
                package: "@openclaw/runtime-proof",
                version: "1.0.0",
                integrity: digest,
              },
            ],
          },
        },
      ],
    });
    expect(stored).toMatchObject({
      feedId: "clawhub-official-templates",
      sequence: 1,
      entryCount: 1,
    });

    const publication = await t.query(internal.catalogFeed.getLatestPublication, {
      feedId: "clawhub-official-templates",
    });
    expect(publication?.payload).toContain('"id":"@openclaw/runtime-proof"');

    const enabled = await t.fetch("/api/v1/feeds/templates");
    expect(enabled.status).toBe(200);
    expect(enabled.headers.get("cache-control")).toBe("no-store");
    expect(enabled.headers.get("surrogate-control")).toBeNull();
    expect(await enabled.text()).toBe(publication?.payload);

    await t.run(async (ctx) => {
      await ctx.db.patch(publisherId, { deactivatedAt: 123 });
    });
    expect(
      await t.query(internal.catalogFeed.getLatestPublication, {
        feedId: "clawhub-official-templates",
      }),
    ).toBeNull();
    const revoked = await t.fetch("/api/v1/feeds/templates");
    expect(revoked.status).toBe(503);
    expect(revoked.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects retired wire snapshots while retaining the physical row and normal publication sequence", async () => {
    const t = convexTest(schema, modules);
    registerRateLimiter(t, "rateLimiterV2");
    const payload = JSON.stringify({
      schemaVersion: 1,
      id: "clawhub-official-claws",
      sequence: 7,
      generatedAt: "2026-10-28T00:00:00.000Z",
      expiresAt: "2026-10-29T00:00:00.000Z",
      entries: [],
    });
    const hash = await sha256Hex(new TextEncoder().encode(payload));
    const id = await t.run((ctx) =>
      ctx.db.insert("catalogFeedPublications", {
        feedId: "clawhub-official-claws",
        sequence: 7,
        generatedAt: "2026-10-28T00:00:00.000Z",
        expiresAt: "2026-10-29T00:00:00.000Z",
        payload,
        payloadSha256: hash,
        publishedAt: 1,
        clawPolicyVersion: 1,
        clawEntryCount: 0,
      }),
    );
    const before = await t.run((ctx) => ctx.db.get(id));
    const rejected = await t.fetch("/api/v1/feeds/templates", {
      headers: { "If-None-Match": '"sha256:' + hash + '"' },
    });
    expect(rejected.status).toBe(503);
    expect(rejected.headers.get("cache-control")).toBe("no-store");
    expect(await t.run((ctx) => ctx.db.get(id))).toEqual(before);
    const stored = await t.mutation(internal.catalogFeed.storeTemplatePublication, {
      generatedAt: "2026-10-28T00:00:00.000Z",
      expiresAt: "2026-10-29T00:00:00.000Z",
      entries: [],
    });
    expect(stored).toMatchObject({ publicationId: id, sequence: 8 });
    const physical = await t.run((ctx) => ctx.db.get(id));
    expect(physical?.feedId).toBe("clawhub-official-claws");
    expect(JSON.parse(physical!.payload).id).toBe("clawhub-official-templates");
    const served = await t.fetch("/api/v1/feeds/templates");
    expect(served.status).toBe(200);
    expect(await served.text()).toBe(physical!.payload);
    expect(served.headers.get("etag")).toBe('"sha256:' + physical!.payloadSha256 + '"');
  });

  it("does not serve a pre-policy snapshot before publishing a restricted replacement", async () => {
    const t = convexTest(schema, modules);
    registerRateLimiter(t, "rateLimiterV2");
    await t.run(async (ctx) => {
      await ctx.db.insert("catalogFeedPublications", {
        feedId: "clawhub-official-claws",
        sequence: 1,
        generatedAt: "2026-09-30T00:00:00.000Z",
        expiresAt: "2026-10-01T00:00:00.000Z",
        payload: '{"entries":[{"id":"@other/legacy"}]}',
        payloadSha256: "a".repeat(64),
        publishedAt: 1,
      });
    });

    const stale = await t.fetch("/api/v1/feeds/templates", {
      headers: { "If-None-Match": `"sha256:${"a".repeat(64)}"` },
    });
    expect(stale.status).toBe(503);
    expect(await stale.text()).not.toContain("@other/legacy");

    const replacement = await t.mutation(internal.catalogFeed.storeTemplatePublication, {
      generatedAt: "2026-10-01T00:00:00.000Z",
      expiresAt: "2026-10-02T00:00:00.000Z",
      entries: [],
    });
    expect(replacement).toMatchObject({ sequence: 2, entryCount: 0 });
    const current = await t.fetch("/api/v1/feeds/templates");
    expect(current.status).toBe(200);
    expect(await current.text()).not.toContain("@other/legacy");
  });
});

describe("catalog feed pagination runtime", () => {
  it("publishes every official plugin when the catalog spans multiple pages", async () => {
    const t = convexTest(schema, modules);
    registerRateLimiter(t, "rateLimiterV2");
    const packageNames: string[] = [];
    await t.run(async (ctx) => {
      const ownerUserId = await ctx.db.insert("users", { handle: "feed-publisher" });
      const publisherId = await ctx.db.insert("publishers", {
        kind: "org",
        handle: "feed-publisher",
        displayName: "Feed Publisher",
        createdAt: 1,
        updatedAt: 1,
      });
      await ctx.db.insert("officialPublishers", { publisherId, createdAt: 1, updatedAt: 1 });

      for (let index = 0; index < 101; index += 1) {
        const name = `@feed-publisher/plugin-${index.toString().padStart(3, "0")}`;
        packageNames.push(name);
        const packageId = await ctx.db.insert("packages", {
          name,
          normalizedName: name,
          displayName: `Plugin ${index}`,
          ownerUserId,
          ownerPublisherId: publisherId,
          family: "code-plugin",
          channel: "official",
          isOfficial: true,
          tags: {},
          stats: { downloads: index, installs: 0, stars: 0, versions: 1 },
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
          sha256hash: "a".repeat(64),
          verification: { tier: "source-linked", scope: "artifact-only", scanStatus: "clean" },
          createdBy: ownerUserId,
          createdAt: index + 1,
        });
        await ctx.db.patch(packageId, {
          latestReleaseId: releaseId,
          tags: { latest: releaseId },
        });
      }
    });

    const results = await t.action(internal.catalogFeed.publish, {
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    expect(results[0]).toMatchObject({ feedId: CATALOG_FEED_ID, entryCount: 101 });

    const publication = await t.query(internal.catalogFeed.getLatestPublication, {
      feedId: CATALOG_FEED_ID,
    });
    const payload = JSON.parse(publication?.payload ?? "{}");
    expect(payload.entries.map((entry: { id: string }) => entry.id)).toEqual(packageNames);
  });
});

describe("catalog feed popularity snapshot runtime", () => {
  it("keeps the published feed fixed when a download is recorded", async () => {
    const t = convexTest(schema, modules);
    registerRateLimiter(t, "rateLimiterV2");
    const packageIds = await t.run(async (ctx) => {
      const ownerUserId = await ctx.db.insert("users", { handle: "feed-publisher" });
      const publisherId = await ctx.db.insert("publishers", {
        kind: "org",
        handle: "feed-publisher",
        displayName: "Feed Publisher",
        createdAt: 1,
        updatedAt: 1,
      });
      await ctx.db.insert("officialPublishers", { publisherId, createdAt: 1, updatedAt: 1 });

      const ids: Record<string, Id<"packages">> = {};
      for (const [index, fixture] of [
        { slug: "notes", categories: ["documents-files"], downloads: 10 },
        { slug: "tasks", categories: ["productivity"], downloads: 9 },
      ].entries()) {
        const name = `@feed-publisher/${fixture.slug}`;
        const packageId = await ctx.db.insert("packages", {
          name,
          normalizedName: name,
          displayName: fixture.slug,
          ownerUserId,
          ownerPublisherId: publisherId,
          family: "bundle-plugin",
          channel: "official",
          isOfficial: true,
          tags: {},
          categories: fixture.categories,
          stats: { downloads: fixture.downloads, installs: 0, stars: 0, versions: 1 },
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
          sha256hash: "a".repeat(64),
          verification: { tier: "source-linked", scope: "artifact-only", scanStatus: "clean" },
          createdBy: ownerUserId,
          createdAt: index + 1,
        });
        await ctx.db.patch(packageId, { latestReleaseId: releaseId, tags: { latest: releaseId } });
        ids[fixture.slug] = packageId;
      }
      return ids;
    });
    const readFeed = async () => {
      const publication = await t.query(internal.catalogFeed.getLatestPublication, {
        feedId: CATALOG_FEED_ID,
      });
      const response = await t.fetch("/api/v1/feeds/plugins");
      const entries: Array<{ id: string; categories: string[]; downloads: number }> = JSON.parse(
        publication?.payload ?? "{}",
      ).entries;
      return {
        publication,
        etag: response.headers.get("etag"),
        body: await response.text(),
        byDownloads: [...entries]
          .sort((left, right) => right.downloads - left.downloads)
          .map((entry) => [entry.id, entry.categories, entry.downloads]),
      };
    };

    await t.action(internal.catalogFeed.publish, { expiresAt: "2099-01-01T00:00:00.000Z" });
    const published = await readFeed();
    expect(published.publication?.sequence).toBe(1);
    expect(published.byDownloads).toEqual([
      ["@feed-publisher/notes", ["documents-files"], 10],
      ["@feed-publisher/tasks", ["productivity"], 9],
    ]);

    // Two downloads move "tasks" ahead of "notes" in the package rows the list API reads.
    for (let count = 0; count < 2; count += 1) {
      await t.mutation(internal.packages.recordPackageDownloadInternal, {
        packageId: packageIds.tasks!,
      });
    }
    await t.mutation(internal.packages.processPackageStatEventsInternal, {});
    expect((await t.run((ctx) => ctx.db.get(packageIds.tasks!)))?.stats.downloads).toBe(11);

    // Counting them must not republish: same row, sequence, bytes and validator.
    const afterDownloads = await readFeed();
    expect(afterDownloads.publication).toEqual(published.publication);
    expect(afterDownloads.etag).toBe(published.etag);
    expect(afterDownloads.body).toBe(published.body);

    // The next scheduled publication picks the new count up.
    await t.action(internal.catalogFeed.publish, { expiresAt: "2099-01-01T00:00:00.000Z" });
    const republished = await readFeed();
    expect(republished.publication?.sequence).toBe(2);
    expect(republished.byDownloads).toEqual([
      ["@feed-publisher/tasks", ["productivity"], 11],
      ["@feed-publisher/notes", ["documents-files"], 10],
    ]);
  });
});
