import { getDownloadIdentity } from "./lib/downloadIdentity";
export { getDownloadIdentity, buildDownloadMetricArgs } from "./lib/downloadIdentity";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./functions";
import { areDownloadMetricsPaused } from "./lib/downloadMetricsSwitch";
import { installSource, installSources } from "./lib/installSource";
import { RETENTION_STANDARD_BATCH_SIZE } from "./lib/retentionPolicy";
import { hashToken } from "./lib/tokens";
import { insertStatEvent } from "./skillStatEvents";

const DAY_MS = 86_400_000;
const DEDUPE_RETENTION_MS = 14 * DAY_MS;
const PRUNE_BATCH_SIZE = RETENTION_STANDARD_BATCH_SIZE;
const HOUR_MS = 3_600_000;
// Rows that expire by UTC day: every identity-hash dedupe table, then the hourly counts.
const DAY_PRUNED_TABLES = [
  "downloadMetricDedupes",
  "packageInstallMetricDedupes",
  "packageInstallSourceMetricDedupes",
  "installSourceHourlyStats",
] as const;
const INSTALL_SOURCE_REPORT_MAX_DAYS = 31;
const INSTALL_SOURCE_REPORT_PACKAGE_ROWS = 2_000;
const INSTALL_SOURCE_REPORT_TOP_PACKAGES = 50;

const identityKindValidator = v.union(v.literal("user"), v.literal("ip"));

const targetValidator = v.union(
  v.object({ kind: v.literal("skill"), id: v.id("skills") }),
  v.object({ kind: v.literal("package"), id: v.id("packages") }),
);

export const recordDownloadMetricInternal = internalMutation({
  args: {
    target: targetValidator,
    identityKind: identityKindValidator,
    identityHash: v.string(),
    dayStart: v.number(),
    occurredAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // Queued jobs become no-ops while metrics are paused for write pressure.
    if (areDownloadMetricsPaused()) return;
    const targetId = args.target.id;
    // Older jobs and signed handoffs carry the original digest. Scope it before
    // storage so a retry follows the same rule regardless of who queued it.
    const identityHash = await hashToken(
      JSON.stringify([
        "download:v2",
        args.dayStart,
        args.target.kind,
        targetId,
        args.identityKind,
        args.identityHash,
      ]),
    );
    const existing = (key: string) =>
      ctx.db
        .query("downloadMetricDedupes")
        .withIndex("by_target_identity_day", (q) =>
          q
            .eq("targetKind", args.target.kind)
            .eq("targetId", targetId)
            .eq("identityKind", args.identityKind)
            .eq("identityHash", key)
            .eq("dayStart", args.dayStart),
        )
        .unique();
    // A request before and after the rollout still shares one bucket.
    if ((await existing(identityHash)) || (await existing(args.identityHash))) return;

    const now = Date.now();
    await ctx.db.insert("downloadMetricDedupes", {
      targetKind: args.target.kind,
      targetId,
      identityKind: args.identityKind,
      identityHash,
      dayStart: args.dayStart,
      createdAt: now,
    });

    if (args.target.kind === "skill") {
      await insertStatEvent(ctx, {
        skillId: args.target.id,
        kind: "download",
        occurredAt: args.occurredAt,
      });
      return;
    }

    const eventId = await ctx.db.insert("packageStatEvents", {
      packageId: args.target.id,
      kind: "download",
      occurredAt: args.occurredAt ?? now,
      processedAt: undefined,
    });
    const pkg = await ctx.db.get(args.target.id);
    if (pkg?.family === "claw" && pkg.channel !== "private" && !pkg.softDeletedAt) {
      // Scheduling is atomic with the stat insert: a rolled-back count cannot emit.
      await ctx.scheduler.runAfter(
        0,
        internal.downloadMetrics.emitTemplateDownloadCountedInternal,
        { eventId, dayStart: args.dayStart },
      );
    }
  },
});

/**
 * Counts where an OpenClaw plugin install started, apart from the download and install counters.
 * Per source and UTC day, an identity adds one to the source's `identities` however many packages
 * it downloads, and one `downloads` for each package. Only the dedupe row holds an identity hash;
 * every aggregate row holds counts.
 */
export const recordInstallSourceMetricInternal = internalMutation({
  args: {
    source: installSource,
    packageId: v.id("packages"),
    packageName: v.string(),
    identityKind: identityKindValidator,
    identityHash: v.string(),
    dayStart: v.number(),
    occurredAt: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (areDownloadMetricsPaused()) return null;
    const { source, packageId, dayStart } = args;
    // The source total groups packages within this one surface and UTC day.
    // Never reuse a download key, or a key from another surface or day.
    const identityHash = await hashToken(
      JSON.stringify(["source:v2", dayStart, source, args.identityKind, args.identityHash]),
    );
    const dedupes = (key: string, forPackage?: Id<"packages">) =>
      ctx.db
        .query("packageInstallSourceMetricDedupes")
        .withIndex("by_source_identity_day_package", (q) => {
          const identityToday = q
            .eq("source", source)
            .eq("identityKind", args.identityKind)
            .eq("identityHash", key)
            .eq("dayStart", dayStart);
          return forPackage ? identityToday.eq("packageId", forPackage) : identityToday;
        });
    if (
      (await dedupes(identityHash, packageId).unique()) ||
      (await dedupes(args.identityHash, packageId).unique())
    )
      return null;
    // Any earlier package today means the source already counted this identity.
    const identities =
      (await dedupes(identityHash).first()) || (await dedupes(args.identityHash).first()) ? 0 : 1;

    const updatedAt = Date.now();
    await ctx.db.insert("packageInstallSourceMetricDedupes", {
      source,
      packageId,
      identityKind: args.identityKind,
      identityHash,
      dayStart,
      createdAt: updatedAt,
    });

    const packageDay = await ctx.db
      .query("packageInstallSourceDailyStats")
      .withIndex("by_source_day_package", (q) =>
        q.eq("source", source).eq("dayStart", dayStart).eq("packageId", packageId),
      )
      .unique();
    if (packageDay) {
      await ctx.db.patch(packageDay._id, { downloads: packageDay.downloads + 1, updatedAt });
    } else {
      await ctx.db.insert("packageInstallSourceDailyStats", {
        source,
        dayStart,
        packageId,
        downloads: 1,
        updatedAt,
      });
    }

    const packageTotal = await ctx.db
      .query("packageInstallSourceTotals")
      .withIndex("by_source_package", (q) => q.eq("source", source).eq("packageId", packageId))
      .unique();
    if (packageTotal) {
      await ctx.db.patch(packageTotal._id, {
        packageName: args.packageName,
        downloads: packageTotal.downloads + 1,
        updatedAt,
      });
    } else {
      await ctx.db.insert("packageInstallSourceTotals", {
        source,
        packageId,
        packageName: args.packageName,
        downloads: 1,
        updatedAt,
      });
    }

    const hourStart = Math.floor(args.occurredAt / HOUR_MS) * HOUR_MS;
    const sourceHour = await ctx.db
      .query("installSourceHourlyStats")
      .withIndex("by_source_hour", (q) => q.eq("source", source).eq("hourStart", hourStart))
      .unique();
    if (sourceHour) {
      await ctx.db.patch(sourceHour._id, {
        identities: sourceHour.identities + identities,
        downloads: sourceHour.downloads + 1,
        updatedAt,
      });
    } else {
      await ctx.db.insert("installSourceHourlyStats", {
        source,
        dayStart,
        hourStart,
        identities,
        downloads: 1,
        updatedAt,
      });
    }

    const sourceDay = await ctx.db
      .query("installSourceDailyStats")
      .withIndex("by_source_day", (q) => q.eq("source", source).eq("dayStart", dayStart))
      .unique();
    if (sourceDay) {
      await ctx.db.patch(sourceDay._id, {
        identities: sourceDay.identities + identities,
        downloads: sourceDay.downloads + 1,
        updatedAt,
      });
    } else {
      await ctx.db.insert("installSourceDailyStats", {
        source,
        dayStart,
        identities,
        downloads: 1,
        updatedAt,
      });
    }

    const sourceTotal = await ctx.db
      .query("installSourceTotals")
      .withIndex("by_source", (q) => q.eq("source", source))
      .unique();
    if (sourceTotal) {
      await ctx.db.patch(sourceTotal._id, {
        identities: sourceTotal.identities + identities,
        downloads: sourceTotal.downloads + 1,
        updatedAt,
      });
    } else {
      await ctx.db.insert("installSourceTotals", { source, identities, downloads: 1, updatedAt });
    }
    return null;
  },
});

/**
 * Operator read for install source counts over inclusive UTC days:
 * `bunx convex run downloadMetrics:getInstallSourceReportInternal '{"startDay":<ms>,"endDay":<ms>}'`.
 * `identities` sums daily counts, so an identity active on several days counts once per day.
 */
export const getInstallSourceReportInternal = internalQuery({
  args: { startDay: v.number(), endDay: v.number() },
  handler: async (ctx, args) => {
    const startDay = getDayStart(args.startDay);
    const endDay = getDayStart(args.endDay);
    if (endDay < startDay || (endDay - startDay) / DAY_MS >= INSTALL_SOURCE_REPORT_MAX_DAYS) {
      throw new Error(`Choose a window of 1 to ${INSTALL_SOURCE_REPORT_MAX_DAYS} UTC days.`);
    }
    const sources = [];
    for (const source of installSources) {
      const days = await ctx.db
        .query("installSourceDailyStats")
        .withIndex("by_source_day", (q) =>
          q.eq("source", source).gte("dayStart", startDay).lte("dayStart", endDay),
        )
        .take(INSTALL_SOURCE_REPORT_MAX_DAYS);
      const packageRows = await ctx.db
        .query("packageInstallSourceDailyStats")
        .withIndex("by_source_day_package", (q) =>
          q.eq("source", source).gte("dayStart", startDay).lte("dayStart", endDay),
        )
        .take(INSTALL_SOURCE_REPORT_PACKAGE_ROWS);
      const downloadsByPackage = new Map<(typeof packageRows)[number]["packageId"], number>();
      for (const row of packageRows) {
        downloadsByPackage.set(
          row.packageId,
          (downloadsByPackage.get(row.packageId) ?? 0) + row.downloads,
        );
      }
      const top = [...downloadsByPackage]
        .sort((a, b) => b[1] - a[1])
        .slice(0, INSTALL_SOURCE_REPORT_TOP_PACKAGES);
      const packages = [];
      for (const [packageId, downloads] of top) {
        // Lifetime rows carry the name, so no package document is read here.
        const total = await ctx.db
          .query("packageInstallSourceTotals")
          .withIndex("by_source_package", (q) => q.eq("source", source).eq("packageId", packageId))
          .unique();
        packages.push({ packageId, name: total?.packageName ?? null, downloads });
      }
      sources.push({
        source,
        identities: days.reduce((total, day) => total + day.identities, 0),
        downloads: days.reduce((total, day) => total + day.downloads, 0),
        days: days.map(({ dayStart, identities, downloads }) => ({
          dayStart,
          identities,
          downloads,
        })),
        packages,
        // A full page means per-package totals may be incomplete; narrow the window.
        packagesTruncated: packageRows.length === INSTALL_SOURCE_REPORT_PACKAGE_ROWS,
      });
    }
    return { startDay, endDay, sources };
  },
});

/** Log only committed counts. Consumers dedupe delivery/OCC retries by eventId. */
export const emitTemplateDownloadCountedInternal = internalMutation({
  args: { eventId: v.id("packageStatEvents"), dayStart: v.number() },
  handler: async (ctx, args) => {
    const event = await ctx.db.get(args.eventId);
    if (!event || event.kind !== "download") return;
    const pkg = await ctx.db.get(event.packageId);
    if (!pkg || pkg.family !== "claw" || pkg.channel === "private" || pkg.softDeletedAt) return;

    // Explicit allowlist: never include download identities or other listing fields.
    console.info(
      JSON.stringify({
        event: "template_download_counted",
        schemaVersion: 1,
        eventId: event._id,
        packageId: pkg._id,
        packageName: pkg.name,
        family: "template",
        occurredAt: event.occurredAt,
        dayStart: args.dayStart,
      }),
    );
  },
});

export const pruneDownloadMetricDedupesInternal = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoffDayStart = getDayStart(Date.now() - DEDUPE_RETENTION_MS);
    let deleted = 0;
    // One batch and one retention window, so no identity hash outlives another table's.
    for (const table of DAY_PRUNED_TABLES) {
      if (deleted === PRUNE_BATCH_SIZE) break;
      const stale = await ctx.db
        .query(table)
        .withIndex("by_day", (q) => q.lt("dayStart", cutoffDayStart))
        .take(PRUNE_BATCH_SIZE - deleted);
      for (const entry of stale) {
        await ctx.db.delete(entry._id);
      }
      deleted += stale.length;
    }
    const hasMore = deleted === PRUNE_BATCH_SIZE;
    if (hasMore) {
      await ctx.scheduler.runAfter(
        0,
        internal.downloadMetrics.pruneDownloadMetricDedupesInternal,
        {},
      );
    }

    return { deleted, hasMore };
  },
});

function getDayStart(timestamp: number) {
  return Math.floor(timestamp / DAY_MS) * DAY_MS;
}

export const __test = {
  getDayStart,
  getDownloadIdentity,
};
