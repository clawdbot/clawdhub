import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation } from "./functions";
import { assertLocalDevSeedAllowed } from "./lib/devSeed";

const DAY_MS = 86_400_000;

/** Synthetic, owner-guarded local-only proof corpus; never production telemetry. */
export const seedInternal = internalMutation({
  args: {},
  returns: v.object({
    seededAt: v.number(),
    packageCount: v.number(),
    expectedDownloadsLast24h: v.number(),
    expectedDownloadsAllTime: v.number(),
    scopeNote: v.string(),
  }),
  handler: async (ctx) => {
    assertLocalDevSeedAllowed("admin-download-analytics");
    const deployment =
      process.env.CONVEX_DEPLOYMENT?.trim() || process.env.DEV_AUTH_CONVEX_DEPLOYMENT?.trim() || "";
    if (!deployment.startsWith("local:") && !deployment.startsWith("anonymous:"))
      throw new Error(
        "Analytics proof fixture is local-only; remote dev and production deployments are refused",
      );
    const now = Date.now();
    const handle = "download-analytics-proof";
    const owner = await ctx.db
      .query("users")
      .withIndex("handle", (q) => q.eq("handle", handle))
      .unique();
    const ownerUserId =
      owner?._id ?? (await ctx.db.insert("users", { handle, name: "Download analytics proof" }));
    const fixtures = [
      {
        name: "download-analytics-proof-a",
        downloads: 12345,
        recent: 12,
        family: "claw",
        channel: "community",
        deleted: false,
      },
      {
        name: "download-analytics-proof-b",
        downloads: 6789,
        recent: 5,
        family: "claw",
        channel: "community",
        deleted: false,
      },
      {
        name: "download-analytics-proof-private",
        downloads: 99999,
        recent: 9,
        family: "claw",
        channel: "private",
        deleted: false,
      },
      {
        name: "download-analytics-proof-deleted",
        downloads: 99999,
        recent: 9,
        family: "claw",
        channel: "community",
        deleted: true,
      },
      {
        name: "download-analytics-proof-plugin",
        downloads: 99999,
        recent: 9,
        family: "code-plugin",
        channel: "community",
        deleted: false,
      },
    ] as const;
    for (const fixture of fixtures) {
      const existing = await ctx.db
        .query("packages")
        .withIndex("by_name", (q) => q.eq("normalizedName", fixture.name))
        .unique();
      if (existing && existing.ownerUserId !== ownerUserId)
        throw new Error("Analytics fixture owner mismatch");
      const fields = {
        name: fixture.name,
        normalizedName: fixture.name,
        displayName: fixture.name,
        summary: "Synthetic local admin analytics proof fixture, not real download history.",
        ownerUserId,
        family: fixture.family,
        channel: fixture.channel,
        isOfficial: false,
        scanStatus: "clean" as const,
        tags: {},
        softDeletedAt: fixture.deleted ? now - DAY_MS : undefined,
        stats: { downloads: fixture.downloads, installs: 1000, stars: 0, versions: 1 },
        createdAt: now - 30 * DAY_MS,
        updatedAt: now,
      };
      const packageId = existing?._id ?? (await ctx.db.insert("packages", fields));
      if (existing) await ctx.db.patch(packageId, fields);
      const events = await ctx.db
        .query("packageStatEvents")
        .withIndex("by_package", (q) => q.eq("packageId", packageId))
        .take(100);
      if (events.length === 100) throw new Error("Analytics fixture has unexpected event history");
      for (const event of events) await ctx.db.delete(event._id);
      // Leave a one-hour margin for browser setup. Exact millisecond boundaries
      // are separately covered through public API runtime regression tests.
      for (let index = 0; index < fixture.recent; index++) {
        await ctx.db.insert("packageStatEvents", {
          packageId,
          kind: "download",
          occurredAt: now - 60 * 60_000 - index,
          processedAt: now,
        });
      }
      for (const occurredAt of [now - 25 * 60 * 60_000, now - 2 * DAY_MS])
        await ctx.db.insert("packageStatEvents", {
          packageId,
          kind: "download",
          occurredAt,
          processedAt: now,
        });
      for (const kind of ["install", "install_clear"] as const)
        await ctx.db.insert("packageStatEvents", {
          packageId,
          kind,
          occurredAt: now - 60_000,
          processedAt: now,
        });
    }
    return {
      seededAt: now,
      packageCount: fixtures.length,
      expectedDownloadsLast24h: 17,
      expectedDownloadsAllTime: 19134,
      scopeNote:
        "Synthetic fixture contribution only. Other public undeleted Templates in this deployment add to the global summary. Safe only on disposable local deployments.",
    };
  },
});

const HOUR_MS = 3_600_000;
const INSTALL_SOURCE_TABLES = [
  "packageInstallSourceMetricDedupes",
  "installSourceHourlyStats",
  "installSourceDailyStats",
  "installSourceTotals",
  "packageInstallSourceDailyStats",
  "packageInstallSourceTotals",
] as const;
const INSTALL_SOURCE_PROOF_PLUGINS = [
  "install-source-proof-gmail",
  "install-source-proof-google-calendar",
  "install-source-proof-notion",
  "install-source-proof-slack",
  "install-source-proof-github",
  "install-source-proof-linear",
  "install-source-proof-figma",
] as const;
type ProofPlugin = (typeof INSTALL_SOURCE_PROOF_PLUGINS)[number];
type ProofSource = "openclaw-welcome" | "openclaw-chat" | "openclaw-control-ui" | "openclaw-cli";
const short = (name: string) => `install-source-proof-${name}` as ProofPlugin;
// Synthetic setups: one anonymous identity installing plugins from one source at one time.
// The repeated w1 download must be deduped by the real tally.
const INSTALL_SOURCE_PROOF_SETUPS: {
  source: ProofSource;
  identity: string;
  hoursAgo: number;
  plugins: ProofPlugin[];
}[] = [
  {
    source: "openclaw-welcome",
    identity: "w1",
    hoursAgo: 1,
    plugins: ["gmail", "google-calendar", "notion"].map(short),
  },
  { source: "openclaw-welcome", identity: "w1", hoursAgo: 1, plugins: ["gmail"].map(short) },
  {
    source: "openclaw-welcome",
    identity: "w2",
    hoursAgo: 2,
    plugins: ["gmail", "google-calendar"].map(short),
  },
  { source: "openclaw-welcome", identity: "w3", hoursAgo: 3, plugins: ["gmail"].map(short) },
  {
    source: "openclaw-welcome",
    identity: "w4",
    hoursAgo: 5,
    plugins: ["gmail", "slack"].map(short),
  },
  { source: "openclaw-welcome", identity: "w5", hoursAgo: 30, plugins: ["notion"].map(short) },
  {
    source: "openclaw-welcome",
    identity: "w6",
    hoursAgo: 40,
    plugins: ["gmail", "google-calendar"].map(short),
  },
  { source: "openclaw-welcome", identity: "w7", hoursAgo: 70, plugins: ["figma"].map(short) },
  { source: "openclaw-chat", identity: "c1", hoursAgo: 4, plugins: ["notion", "slack"].map(short) },
  { source: "openclaw-chat", identity: "c2", hoursAgo: 50, plugins: ["github"].map(short) },
  { source: "openclaw-control-ui", identity: "u1", hoursAgo: 6, plugins: ["slack"].map(short) },
  { source: "openclaw-cli", identity: "k1", hoursAgo: 2, plugins: ["github", "linear"].map(short) },
  { source: "openclaw-cli", identity: "k2", hoursAgo: 26, plugins: ["github"].map(short) },
];
const PROOF_SOURCES: ProofSource[] = [
  "openclaw-welcome",
  "openclaw-chat",
  "openclaw-control-ui",
  "openclaw-cli",
];

function assertLocalInstallSourceProof() {
  assertLocalDevSeedAllowed("admin-install-sources");
  const deployment =
    process.env.CONVEX_DEPLOYMENT?.trim() || process.env.DEV_AUTH_CONVEX_DEPLOYMENT?.trim() || "";
  if (!deployment.startsWith("local:") && !deployment.startsWith("anonymous:"))
    throw new Error(
      "Install source proof fixture is local-only; remote dev and production deployments are refused",
    );
}

/** Clears every install source tally row and upserts the proof plugins. Local-only. */
export const resetInstallSourcesInternal = internalMutation({
  args: {},
  returns: v.array(v.object({ name: v.string(), packageId: v.id("packages") })),
  handler: async (ctx) => {
    assertLocalInstallSourceProof();
    for (const table of INSTALL_SOURCE_TABLES) {
      const rows = await ctx.db.query(table).take(1_000);
      if (rows.length === 1_000) throw new Error("Install source fixture found unexpected history");
      for (const row of rows) await ctx.db.delete(row._id);
    }
    const now = Date.now();
    const handle = "download-analytics-proof";
    const owner = await ctx.db
      .query("users")
      .withIndex("handle", (q) => q.eq("handle", handle))
      .unique();
    const ownerUserId =
      owner?._id ?? (await ctx.db.insert("users", { handle, name: "Download analytics proof" }));
    const packages = [];
    for (const name of INSTALL_SOURCE_PROOF_PLUGINS) {
      const existing = await ctx.db
        .query("packages")
        .withIndex("by_name", (q) => q.eq("normalizedName", name))
        .unique();
      if (existing && existing.ownerUserId !== ownerUserId)
        throw new Error("Install source fixture owner mismatch");
      const fields = {
        name,
        normalizedName: name,
        displayName: name,
        summary: "Synthetic local install source proof fixture, not real install history.",
        ownerUserId,
        family: "code-plugin" as const,
        channel: "community" as const,
        isOfficial: false,
        scanStatus: "clean" as const,
        tags: {},
        stats: { downloads: 0, installs: 0, stars: 0, versions: 1 },
        createdAt: now - 30 * DAY_MS,
        updatedAt: now,
      };
      const packageId = existing?._id ?? (await ctx.db.insert("packages", fields));
      if (existing) await ctx.db.patch(packageId, fields);
      packages.push({ name, packageId });
    }
    return packages;
  },
});

/**
 * Synthetic, local-only install source history for the Management downloads proof. Every
 * download goes through the real tally mutation; the expected figures are computed here
 * independently from the counting rule (once per identity per source per UTC day, and once per
 * plugin), so the page can be checked against them.
 */
export const seedInstallSourcesInternal = internalAction({
  args: { state: v.union(v.literal("populated"), v.literal("empty")) },
  returns: v.object({
    windowStartAt: v.number(),
    windowEndAt: v.number(),
    sources: v.array(v.object({ source: v.string(), last24h: v.number(), allTime: v.number() })),
    plugins: v.array(v.object({ name: v.string(), total: v.number() })),
  }),
  handler: async (ctx, args) => {
    assertLocalInstallSourceProof();
    const packages = await ctx.runMutation(
      internal.devSeedDownloadAnalytics.resetInstallSourcesInternal,
      {},
    );
    const now = Date.now();
    const windowEndAt = Math.floor(now / HOUR_MS) * HOUR_MS + HOUR_MS;
    const windowStartAt = windowEndAt - DAY_MS;
    const identityDays = new Map<ProofSource, Map<string, number>>();
    const pluginDays = new Set<string>();
    const pluginTotals = new Map<string, number>();
    for (const setup of args.state === "populated" ? INSTALL_SOURCE_PROOF_SETUPS : []) {
      const occurredAt = now - setup.hoursAgo * HOUR_MS;
      const dayStart = Math.floor(occurredAt / DAY_MS) * DAY_MS;
      for (const name of setup.plugins) {
        const packageId = packages.find((pkg) => pkg.name === name)!.packageId;
        await ctx.runMutation(internal.downloadMetrics.recordInstallSourceMetricInternal, {
          source: setup.source,
          packageId,
          packageName: name,
          identityKind: "ip",
          identityHash: `install-source-proof-${setup.identity}`,
          dayStart,
          occurredAt,
        });
        const days = identityDays.get(setup.source) ?? new Map<string, number>();
        const identityDay = `${setup.identity}|${dayStart}`;
        // The source counts an identity-day in the hour of its first download that day.
        if (!days.has(identityDay)) days.set(identityDay, occurredAt);
        identityDays.set(setup.source, days);
        const pluginDay = `${setup.source}|${identityDay}|${name}`;
        if (!pluginDays.has(pluginDay)) {
          pluginDays.add(pluginDay);
          pluginTotals.set(name, (pluginTotals.get(name) ?? 0) + 1);
        }
      }
    }
    return {
      windowStartAt,
      windowEndAt,
      sources: PROOF_SOURCES.map((source) => {
        const firsts = [...(identityDays.get(source)?.values() ?? [])];
        return {
          source,
          last24h: firsts.filter((at) => at >= windowStartAt && at < windowEndAt).length,
          allTime: firsts.length,
        };
      }),
      plugins: [...pluginTotals].map(([name, total]) => ({ name, total })),
    };
  },
});
