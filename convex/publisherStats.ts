import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, type Infer, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { internalQuery, query } from "./functions";
import { requireActiveUserById } from "./lib/access";
import { installSource, installSources } from "./lib/installSource";
import { toDayKey } from "./lib/leaderboards";
import { listOwnedDailyArtifacts, type DailyArtifact } from "./lib/publisherDailyInventory";
import {
  canAccessPublisherOwnerScope,
  getPublisherByHandle,
  normalizePublisherHandle,
  PUBLISHER_HANDLE_PATTERN,
} from "./lib/publishers";

const DAY = 86_400_000;
const kind = v.union(v.literal("skill"), v.literal("plugin"), v.literal("template"));
const argsValidator = v.object({
  handle: v.string(),
  from: v.optional(v.string()),
  to: v.optional(v.string()),
  kind: v.optional(kind),
  artifact: v.optional(v.string()),
  limit: v.optional(v.number()),
  cursor: v.optional(v.string()),
});
const labeledDownloads = v.array(v.object({ source: installSource, downloads: v.number() }));
const report = v.object({
  handle: v.string(),
  from: v.string(),
  to: v.string(),
  nextCursor: v.union(v.string(), v.null()),
  items: v.array(
    v.object({
      kind,
      artifact: v.string(),
      days: v.array(
        v.object({
          date: v.string(),
          downloads: v.union(v.number(), v.null()),
          labeledDownloads: v.optional(labeledDownloads),
        }),
      ),
    }),
  ),
});

function date(day: number) {
  return new Date(day * DAY).toISOString().split("T")[0];
}
function dayOf(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new ConvexError("Invalid UTC date");
  const day = toDayKey(Date.parse(value + "T00:00:00.000Z"));
  if (!Number.isFinite(day) || date(day) !== value) throw new ConvexError("Invalid UTC date");
  return day;
}

async function dailyItem(ctx: QueryCtx, item: DailyArtifact, first: number, last: number) {
  const days = last - first + 1;
  const totals =
    item.kind === "skill"
      ? ctx.db
          .query("skillDailyStats")
          .withIndex("by_skill_day", (q) =>
            q.eq("skillId", item.id).gte("day", first).lte("day", last),
          )
          .take(days)
      : ctx.db
          .query("packageDailyStats")
          .withIndex("by_package_day", (q) =>
            q.eq("packageId", item.id).gte("day", first).lte("day", last),
          )
          .take(days);
  // Source buckets use UTC midnight milliseconds; ordinary daily aggregates use integer day keys.
  const labels =
    item.kind === "plugin"
      ? ctx.db
          .query("packageInstallSourceDailyStats")
          .withIndex("by_package_day_source", (q) =>
            q
              .eq("packageId", item.id)
              .gte("dayStart", first * DAY)
              .lte("dayStart", last * DAY),
          )
          .take(days * installSources.length)
      : [];
  const [rows, sourceRows] = await Promise.all([totals, labels]);
  const byDay = new Map(rows.map((row) => [row.day, row.downloads]));
  const bySourceDay = new Map<number, Infer<typeof labeledDownloads>>();
  for (const row of sourceRows) {
    const bucket = bySourceDay.get(row.dayStart) ?? [];
    bucket.push({ source: row.source, downloads: row.downloads });
    bySourceDay.set(row.dayStart, bucket);
  }
  return {
    kind: item.kind,
    artifact: item.artifact,
    days: Array.from({ length: days }, (_, i) => ({
      date: date(first + i),
      downloads: byDay.get(first + i) ?? null,
      ...(item.kind === "plugin"
        ? { labeledDownloads: bySourceDay.get((first + i) * DAY) ?? [] }
        : {}),
    })),
  };
}

async function daily(
  ctx: QueryCtx,
  actorUserId: Id<"users"> | null,
  args: Infer<typeof argsValidator>,
) {
  if (!actorUserId) throw new ConvexError("Unauthorized");
  const user = await requireActiveUserById(ctx, actorUserId);
  const handle = normalizePublisherHandle(args.handle);
  if (!handle || !PUBLISHER_HANDLE_PATTERN.test(handle))
    throw new ConvexError("Invalid publisher handle");
  const publisher = await getPublisherByHandle(ctx, handle);
  if (
    !publisher ||
    !(await canAccessPublisherOwnerScope(ctx, {
      publisher,
      userId: user._id,
      legacyOwnerUserId: user.personalPublisherId === publisher._id ? user._id : undefined,
    }))
  )
    throw new ConvexError("Forbidden");
  const today = toDayKey(Date.now());
  const last = args.to === undefined ? today - 1 : dayOf(args.to);
  const first = args.from === undefined ? last - 6 : dayOf(args.from);
  if (first > last || last >= today || last - first >= 30 || date(first).length !== 10)
    throw new ConvexError("Expected up to 30 complete UTC days");
  const limit = args.limit ?? 5;
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw new ConvexError("Invalid limit");
  const { items, nextCursor } = await listOwnedDailyArtifacts(ctx, {
    publisher,
    user,
    kind: args.kind,
    artifact: args.artifact,
    limit,
    cursor: args.cursor,
    first,
    last,
  });
  return {
    handle,
    from: date(first),
    to: date(last),
    items: await Promise.all(items.map((item) => dailyItem(ctx, item, first, last))),
    nextCursor,
  };
}

export const getDaily = query({
  args: argsValidator.fields,
  returns: report,
  handler: async (ctx, args) => daily(ctx, await getAuthUserId(ctx), args),
});
export const getDailyInternal = internalQuery({
  args: { ...argsValidator.fields, actorUserId: v.id("users") },
  returns: report,
  handler: async (ctx, { actorUserId, ...args }) => daily(ctx, actorUserId, args),
});
