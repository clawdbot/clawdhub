/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */

import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPackageSeedDefaults } from "../src/__tests__/helpers/packageSeed";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

// Verified ingress is a system boundary with its own tests; each case chooses the caller's IP.
const client = vi.hoisted(() => ({ ip: "203.0.113.1" }));
vi.mock("./lib/verifiedClientIp", () => ({
  getVerifiedClientIp: async () => client.ip,
}));

const modules = import.meta.glob("./**/*.ts");
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const day = Date.UTC(2026, 11, 10);
const bytes = new TextEncoder().encode("exact uploaded tarball bytes");
const sha256 = "2a7ec85db396a77bdeb7507bf0823d7599cc437bdd892d27b46a4aa40b26d6b9";
const plugins = ["gmail", "calendar", "notion"] as const;

type TestRuntime = ReturnType<typeof runtime>;

function runtime() {
  const t = convexTest({ schema, modules, transactionLimits: false });
  registerRateLimiter(t, "rateLimiterV2");
  return t;
}

async function seedPlugins(t: TestRuntime) {
  const clawpackStorageId = await t.run(async (ctx) => await ctx.storage.store(new Blob([bytes])));
  const zipFileStorageId = await t.run(
    async (ctx) => await ctx.storage.store(new Blob(["{}"], { type: "application/json" })),
  );
  return await t.run(async (ctx) => {
    const ownerUserId = await ctx.db.insert("users", { handle: "plugin-owner" });
    const ids = {} as Record<(typeof plugins)[number], Id<"packages">>;
    for (const plugin of plugins) {
      const packageId = await ctx.db.insert("packages", {
        ...createPackageSeedDefaults(),
        name: `@fixture/${plugin}`,
        normalizedName: `@fixture/${plugin}`,
        displayName: plugin,
        ownerUserId,
        stats: { downloads: 0, installs: 0, stars: 0, versions: 1 },
      });
      // Notion publishes the legacy ZIP so both download routes are exercised.
      const legacy = plugin === "notion";
      const releaseId = await ctx.db.insert("packageReleases", {
        packageId,
        version: "1.0.0",
        publicationStatus: "published",
        changelog: "Published release",
        distTags: ["latest"],
        files: legacy
          ? [
              {
                path: "package.json",
                size: 2,
                sha256: "a".repeat(64),
                storageId: zipFileStorageId,
                contentType: "application/json",
              },
            ]
          : [],
        integritySha256: sha256,
        ...(legacy
          ? {}
          : {
              artifactKind: "npm-pack" as const,
              clawpackStorageId,
              clawpackSha256: sha256,
              clawpackSize: bytes.length,
              npmIntegrity:
                "sha512-R64GtgV7bL+WWbIuVk8R6DYJvrnOkF2b4qFreQ8z7PERKk44uynj04Kq5G6POLKBnmGDx8Lw+egDSuQbkIH3oQ==",
              npmShasum: "ca01b988f7c479c77b17e274b5ec67b9b8735139",
              npmTarballName: `fixture-${plugin}-1.0.0.tgz`,
            }),
        createdAt: 1,
        createdBy: ownerUserId,
      });
      await ctx.db.patch(packageId, {
        latestReleaseId: releaseId,
        latestVersionSummary: { version: "1.0.0", changelog: "Published release", createdAt: 1 },
        tags: { latest: releaseId },
      });
      ids[plugin] = packageId;
    }
    return ids;
  });
}

async function download(t: TestRuntime, plugin: (typeof plugins)[number], installSource?: string) {
  const route =
    plugin === "notion"
      ? `/api/v1/packages/@fixture/${plugin}/download?version=1.0.0`
      : `/api/v1/packages/@fixture/${plugin}/versions/1.0.0/artifact/download`;
  const url = new URL(route, "https://clawhub.invalid");
  if (installSource) url.searchParams.set("installSource", installSource);
  const response = await t.fetch(url.pathname + url.search);
  expect(response.status).toBe(200);
  await response.arrayBuffer();
}

const report = (t: TestRuntime, startDay = day, endDay = day) =>
  t.query(internal.downloadMetrics.getInstallSourceReportInternal, { startDay, endDay });

async function sourceReport(t: TestRuntime, source: string, startDay = day, endDay = day) {
  const found = (await report(t, startDay, endDay)).sources.find((row) => row.source === source);
  if (!found) throw new Error(`Missing ${source} in the install source report`);
  return found;
}

async function summaryAs(t: TestRuntime, role: "admin" | "moderator" | "user", at: number) {
  const userId = await t.run(
    async (ctx) => await ctx.db.insert("users", { handle: `staff-${role}-${at}`, role }),
  );
  return await t
    .withIdentity({ subject: `${userId}|session` })
    .query(api.downloadAnalytics.getInstallSourceSummary, {
      hourStart: Math.floor(at / HOUR_MS) * HOUR_MS,
    });
}

async function sourceSummary(t: TestRuntime, source: string, at: number) {
  const found = (await summaryAs(t, "admin", at)).sources.find((row) => row.source === source);
  if (!found) throw new Error(`Missing ${source} in the install source summary`);
  return found;
}

const AGGREGATE_TABLES = [
  "installSourceHourlyStats",
  "installSourceDailyStats",
  "installSourceTotals",
  "packageInstallSourceDailyStats",
  "packageInstallSourceTotals",
] as const;

const existingCounters = (t: TestRuntime) =>
  t.run(async (ctx) => ({
    downloadEvents: (await ctx.db.query("packageStatEvents").collect()).map(
      ({ packageId, kind }) => ({ packageId, kind }),
    ),
    downloadDedupes: (await ctx.db.query("downloadMetricDedupes").collect()).length,
    installDedupes: (await ctx.db.query("packageInstallMetricDedupes").collect()).length,
  }));

afterEach(() => {
  client.ip = "203.0.113.1";
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("install source counts through real package downloads", () => {
  it("counts a new setup once per source and each plugin it installs", async () => {
    vi.useFakeTimers({ now: day + 9 * 60 * 60 * 1000, toFake: ["Date"] });
    const t = runtime();
    const ids = await seedPlugins(t);

    for (const plugin of plugins) await download(t, plugin, "openclaw-welcome");
    // Reinstalling the same plugin the same day adds nothing.
    await download(t, "gmail", "openclaw-welcome");

    expect(await sourceReport(t, "openclaw-welcome")).toEqual({
      source: "openclaw-welcome",
      identities: 1,
      downloads: 3,
      days: [{ dayStart: day, identities: 1, downloads: 3 }],
      packages: plugins.map((plugin) => ({
        packageId: ids[plugin],
        name: `@fixture/${plugin}`,
        downloads: 1,
      })),
      packagesTruncated: false,
    });
    for (const source of ["openclaw-control-ui", "openclaw-chat", "openclaw-cli"]) {
      expect(await sourceReport(t, source)).toMatchObject({ identities: 0, downloads: 0 });
    }
  });

  it("does not attribute Template downloads or npm mirror requests to plugin install sources", async () => {
    vi.useFakeTimers({ now: day + HOUR_MS, toFake: ["Date"] });
    const t = runtime();
    const ids = await seedPlugins(t);
    await t.run(async (ctx) => await ctx.db.patch(ids.gmail, { family: "claw" }));
    await download(t, "gmail", "openclaw-cli");
    const response = await t.fetch(
      "/api/npm/@fixture/calendar/-/fixture-calendar-1.0.0.tgz?installSource=openclaw-chat",
    );
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect((await report(t)).sources.map((source) => source.downloads)).toEqual([0, 0, 0, 0]);
  });

  it("counts retried npm mirror fetches as one download and no install", async () => {
    vi.useFakeTimers({ now: day + HOUR_MS, toFake: ["Date"] });
    const t = runtime();
    const ids = await seedPlugins(t);
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await t.fetch("/api/npm/@fixture/calendar/-/fixture-calendar-1.0.0.tgz");
      expect(response.status).toBe(200);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    }
    const events = await t.run((ctx) =>
      ctx.db
        .query("packageStatEvents")
        .withIndex("by_package", (q) => q.eq("packageId", ids.calendar))
        .collect(),
    );
    expect(events.map((event) => event.kind)).toEqual(["download"]);
    expect(await t.run((ctx) => ctx.db.query("packageInstallMetricDedupes").first())).toBeNull();
  });

  it("limits stored download keys to one artifact/day and source keys to one surface/day", async () => {
    vi.useFakeTimers({ now: day + HOUR_MS, toFake: ["Date"] });
    const t = runtime();
    await seedPlugins(t);
    await download(t, "gmail", "openclaw-chat");
    await download(t, "gmail", "openclaw-chat");
    await download(t, "calendar", "openclaw-chat");
    await download(t, "gmail", "openclaw-cli");
    vi.setSystemTime(day + DAY_MS + HOUR_MS);
    await download(t, "gmail", "openclaw-chat");
    const { files, labels } = await t.run(async (ctx) => ({
      files: await ctx.db.query("downloadMetricDedupes").collect(),
      labels: await ctx.db.query("packageInstallSourceMetricDedupes").collect(),
    }));
    expect(files).toHaveLength(3);
    expect(labels).toHaveLength(4);
    const keys = (rows: { identityHash: string }[]) => new Set(rows.map((r) => r.identityHash));
    expect(keys(files).size).toBe(3);
    expect(keys(labels).size).toBe(3);
    expect(keys([...files, ...labels]).size).toBe(6);
    expect(await sourceReport(t, "openclaw-chat", day, day + DAY_MS)).toMatchObject({
      identities: 2,
      downloads: 3,
    });
  });

  it("honors pre-rollout keys on retry without linking the next package to old rows", async () => {
    vi.useFakeTimers({ now: day + HOUR_MS, toFake: ["Date"] });
    const t = runtime();
    await seedPlugins(t);
    await download(t, "gmail", "openclaw-chat");
    // Model a day's existing counters and old rows at the instant of deployment.
    const legacy = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`ip:${client.ip}`),
    );
    const identityHash = Array.from(new Uint8Array(legacy), (v) =>
      v.toString(16).padStart(2, "0"),
    ).join("");
    await t.run(async (ctx) => {
      for (const table of ["downloadMetricDedupes", "packageInstallSourceMetricDedupes"] as const) {
        const row = await ctx.db.query(table).unique();
        if (!row) throw new Error("Missing baseline row");
        await ctx.db.patch(row._id, { identityHash });
      }
    });
    await download(t, "gmail", "openclaw-chat");
    await download(t, "calendar", "openclaw-chat");
    await download(t, "calendar", "openclaw-chat");
    expect(await sourceReport(t, "openclaw-chat")).toMatchObject({ identities: 1, downloads: 2 });
    const rows = await t.run((ctx) => ctx.db.query("downloadMetricDedupes").collect());
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.identityHash === identityHash)).toHaveLength(1);
  });

  it("keeps sources, identities and UTC days apart", async () => {
    vi.useFakeTimers({ now: day + 9 * 60 * 60 * 1000, toFake: ["Date"] });
    const t = runtime();
    await seedPlugins(t);

    await download(t, "gmail", "openclaw-welcome");
    // The same identity installing the same plugin from another surface counts there too.
    await download(t, "gmail", "openclaw-cli");
    client.ip = "203.0.113.2";
    await download(t, "gmail", "openclaw-welcome");
    // The per-day pattern cannot recognize yesterday's identity: it counts again.
    vi.setSystemTime(day + DAY_MS + 60_000);
    await download(t, "calendar", "openclaw-welcome");

    expect(await sourceReport(t, "openclaw-welcome", day, day + DAY_MS)).toMatchObject({
      identities: 3,
      downloads: 3,
      days: [
        { dayStart: day, identities: 2 },
        { dayStart: day + DAY_MS, identities: 1 },
      ],
    });
    expect(await sourceReport(t, "openclaw-cli", day, day + DAY_MS)).toMatchObject({
      identities: 1,
      downloads: 1,
    });
  });

  it("leaves the existing download and install counters exactly as an unlabeled download", async () => {
    vi.useFakeTimers({ now: day + 9 * 60 * 60 * 1000, toFake: ["Date"] });
    const unlabeled = runtime();
    await seedPlugins(unlabeled);
    for (const plugin of plugins) await download(unlabeled, plugin);
    const labeled = runtime();
    await seedPlugins(labeled);
    for (const plugin of plugins) await download(labeled, plugin, "openclaw-welcome");

    const before = await existingCounters(unlabeled);
    const after = await existingCounters(labeled);
    expect(before.downloadEvents).toHaveLength(3);
    expect(after.downloadEvents.map((event) => event.kind)).toEqual(
      before.downloadEvents.map((event) => event.kind),
    );
    expect(after.downloadDedupes).toBe(before.downloadDedupes);
    expect(after.installDedupes).toBe(before.installDedupes);
    expect((await report(unlabeled)).sources.every((source) => source.identities === 0)).toBe(true);
  });

  it.each(["openclaw-mystery", "OPENCLAW-WELCOME", ""])(
    "serves the download and counts no source for the unknown label %j",
    async (label) => {
      vi.useFakeTimers({ now: day + 9 * 60 * 60 * 1000, toFake: ["Date"] });
      const t = runtime();
      await seedPlugins(t);
      const response = await t.fetch(
        `/api/v1/packages/@fixture/gmail/versions/1.0.0/artifact/download?installSource=${label}`,
      );
      expect(response.status).toBe(200);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
      expect((await existingCounters(t)).downloadEvents).toHaveLength(1);
      expect(
        await t.run(async (ctx) => {
          const rows = await ctx.db.query("packageInstallSourceMetricDedupes").collect();
          const counts = [];
          for (const table of AGGREGATE_TABLES)
            counts.push(...(await ctx.db.query(table).collect()));
          return [...rows, ...counts];
        }),
      ).toEqual([]);
    },
  );

  it("keeps a known label, and only a known label, when a legacy version redirects", async () => {
    const t = runtime();
    await seedPlugins(t);
    const redirect = async (label: string) => {
      const response = await t.fetch(
        `/api/v1/packages/@fixture/notion/versions/1.0.0/artifact/download?installSource=${label}`,
      );
      expect(response.status).toBe(307);
      return new URL(response.headers.get("Location") ?? "").search;
    };
    expect(await redirect("openclaw-chat")).toBe("?version=1.0.0&installSource=openclaw-chat");
    expect(await redirect("openclaw-mystery")).toBe("?version=1.0.0");
  });

  it("stores only a day-bucketed identity hash and prunes it with the other dedupe rows", async () => {
    vi.useFakeTimers({ now: day + 9 * 60 * 60 * 1000, toFake: ["Date"] });
    const t = runtime();
    const ids = await seedPlugins(t);
    await download(t, "gmail", "openclaw-chat");

    const dedupes = await t.run(
      async (ctx) => await ctx.db.query("packageInstallSourceMetricDedupes").collect(),
    );
    expect(dedupes).toEqual([
      expect.objectContaining({
        source: "openclaw-chat",
        packageId: ids.gmail,
        identityKind: "ip",
        identityHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        dayStart: day,
      }),
    ]);
    expect(JSON.stringify(dedupes)).not.toContain(client.ip);

    vi.setSystemTime(day + 15 * DAY_MS);
    await t.mutation(internal.downloadMetrics.pruneDownloadMetricDedupesInternal, {});
    expect(
      await t.run(async (ctx) => await ctx.db.query("packageInstallSourceMetricDedupes").collect()),
    ).toEqual([]);
    // Aggregates hold no identity and outlive the dedupe window.
    expect(await sourceReport(t, "openclaw-chat")).toMatchObject({ identities: 1, downloads: 1 });
  });

  it("gives staff 24-hour and lifetime figures per source and per plugin", async () => {
    const at = day + 9 * HOUR_MS + 20 * 60_000;
    vi.useFakeTimers({ now: at, toFake: ["Date"] });
    const t = runtime();
    const ids = await seedPlugins(t);
    for (const plugin of plugins) await download(t, plugin, "openclaw-welcome");
    await download(t, "gmail", "openclaw-cli");
    client.ip = "203.0.113.2";
    await download(t, "gmail", "openclaw-welcome");

    const summary = await summaryAs(t, "admin", at);
    expect(summary).toMatchObject({
      windowStartAt: day + 10 * HOUR_MS - DAY_MS,
      windowEndAt: day + 10 * HOUR_MS,
      countingPaused: false,
    });
    expect(summary.sources.map((row) => row.source)).toEqual([
      "openclaw-control-ui",
      "openclaw-chat",
      "openclaw-cli",
      "openclaw-welcome",
    ]);
    expect(summary.sources[0]).toEqual({
      source: "openclaw-control-ui",
      identitiesLast24h: 0,
      downloadsLast24h: 0,
      identitiesAllTime: 0,
      downloadsAllTime: 0,
      lastCountedAt: null,
      packages: [],
      packagesTruncated: false,
    });
    expect(summary.sources[3]).toEqual({
      source: "openclaw-welcome",
      identitiesLast24h: 2,
      downloadsLast24h: 4,
      identitiesAllTime: 2,
      downloadsAllTime: 4,
      // convex-test advances the fake clock slightly between writes.
      lastCountedAt: expect.closeTo(at, -2),
      packages: [
        { packageId: ids.gmail, packageName: "@fixture/gmail", downloadsAllTime: 2 },
        { packageId: ids.notion, packageName: "@fixture/notion", downloadsAllTime: 1 },
        { packageId: ids.calendar, packageName: "@fixture/calendar", downloadsAllTime: 1 },
      ],
      packagesTruncated: false,
    });
    expect(summary.sources[2]).toMatchObject({
      identitiesAllTime: 1,
      downloadsAllTime: 1,
      packages: [{ packageName: "@fixture/gmail", downloadsAllTime: 1 }],
    });
  });

  it("keeps lifetime figures after the 24-hour window passes and dedupe rows are pruned", async () => {
    const at = day + 9 * HOUR_MS;
    vi.useFakeTimers({ now: at, toFake: ["Date"] });
    const t = runtime();
    await seedPlugins(t);
    for (const plugin of plugins) await download(t, plugin, "openclaw-welcome");

    // 23 hours later the installs are still inside the window; one hour after that they are not.
    expect(await sourceSummary(t, "openclaw-welcome", at + 23 * HOUR_MS)).toMatchObject({
      identitiesLast24h: 1,
      downloadsLast24h: 3,
    });
    expect(await sourceSummary(t, "openclaw-welcome", at + 24 * HOUR_MS)).toMatchObject({
      identitiesLast24h: 0,
      downloadsLast24h: 0,
      identitiesAllTime: 1,
      downloadsAllTime: 3,
    });

    vi.setSystemTime(at + 15 * DAY_MS);
    await t.mutation(internal.downloadMetrics.pruneDownloadMetricDedupesInternal, {});
    const remaining = await t.run(async (ctx) => ({
      dedupes: (await ctx.db.query("packageInstallSourceMetricDedupes").collect()).length,
      hours: (await ctx.db.query("installSourceHourlyStats").collect()).length,
    }));
    expect(remaining).toEqual({ dedupes: 0, hours: 0 });
    expect(await sourceSummary(t, "openclaw-welcome", at + 15 * DAY_MS)).toMatchObject({
      identitiesLast24h: 0,
      downloadsLast24h: 0,
      identitiesAllTime: 1,
      downloadsAllTime: 3,
      lastCountedAt: expect.closeTo(at, -2),
    });
    expect((await sourceSummary(t, "openclaw-welcome", at + 15 * DAY_MS)).packages).toHaveLength(3);
  });

  it("stores only counts in every aggregate row", async () => {
    vi.useFakeTimers({ now: day + 9 * HOUR_MS, toFake: ["Date"] });
    const t = runtime();
    await seedPlugins(t);
    await download(t, "gmail", "openclaw-welcome");
    const fields = await t.run(async (ctx) => {
      const seen = new Set<string>();
      for (const table of AGGREGATE_TABLES) {
        const rows = await ctx.db.query(table).collect();
        expect(rows.length).toBeGreaterThan(0);
        for (const row of rows) for (const field of Object.keys(row)) seen.add(field);
      }
      return [...seen].sort();
    });
    expect(fields).toEqual([
      "_creationTime",
      "_id",
      "dayStart",
      "downloads",
      "hourStart",
      "identities",
      "packageId",
      "packageName",
      "source",
      "updatedAt",
    ]);
  });

  it.each(["moderator", "user"] as const)("refuses the staff summary to a %s", async (role) => {
    const t = runtime();
    await expect(summaryAs(t, role, day)).rejects.toThrow();
  });

  it("refuses the staff summary without a signed-in user", async () => {
    const t = runtime();
    await expect(
      t.query(api.downloadAnalytics.getInstallSourceSummary, { hourStart: day }),
    ).rejects.toThrow();
  });

  it("counts nothing while download metrics are paused", async () => {
    vi.useFakeTimers({ now: day + 9 * 60 * 60 * 1000, toFake: ["Date"] });
    vi.stubEnv("CLAWHUB_DOWNLOAD_METRICS_PAUSED", "1");
    const t = runtime();
    await seedPlugins(t);
    await download(t, "gmail", "openclaw-welcome");
    expect(await sourceReport(t, "openclaw-welcome")).toMatchObject({
      identities: 0,
      downloads: 0,
    });
  });

  it("rejects report windows it cannot read in one bounded query", async () => {
    const t = runtime();
    await expect(report(t, day, day + 31 * DAY_MS)).rejects.toThrow("1 to 31 UTC days");
    await expect(report(t, day, day - DAY_MS)).rejects.toThrow("1 to 31 UTC days");
  });
});
