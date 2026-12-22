import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
  catalogArtifact,
  catalogPublisherReadBudget,
  getCatalogPublisher,
  packageEntries,
  skillEntries,
} from "./aiCatalog";
import { internalMutation, mutation, query } from "./functions";
import { shouldExcludeSkillFromPublicBrowse } from "./lib/publicBrowse";
import { getPublisherByHandle } from "./lib/publishers";
import { RETENTION_STANDARD_BATCH_SIZE } from "./lib/retentionPolicy";

const REFRESH_MS = 5 * 60_000;
const RETENTION_MS = 24 * 60 * 60_000;
const RETRY_MS = 30_000;
const PUBLISHER_SHARD_SIZE = 100;
// Three parent documents plus up to six fallback version documents (<9 MiB),
// plus the explicitly budgeted publisher lookup (<5 MiB), fit below 16 MiB.
const ARTIFACT_SHARD_SIZE = 3;
// A directory is a bounded list of sibling links, never a truncated prefix.
// The HTTP adapter additionally enforces its actual serialized response limit.
const MAX_DIRECTORY_SHARDS = 20_000;

const sectionValidator = v.union(
  v.literal("publishers"),
  v.literal("skills"),
  v.literal("packages"),
);
const countsValidator = v.object({
  publishers: v.number(),
  skills: v.number(),
  packages: v.number(),
});
const directoryArgs = { handle: v.optional(v.string()) };
type Snapshot = Doc<"aiCatalogSnapshots">;
type WithoutSystemFields<T> = T extends unknown ? Omit<T, "_id" | "_creationTime"> : never;
type Directory =
  | { status: "not-found" }
  | { status: "building" }
  | {
      status: "ready";
      generation: string;
      counts: Snapshot["counts"];
      refreshNeeded: boolean;
    };

async function publisherForHandle(ctx: QueryCtx, handle: string | undefined) {
  // Omitted is the root; an invalid/empty supplied handle is never the root.
  return handle === undefined
    ? undefined
    : getCatalogPublisher(ctx, await getPublisherByHandle(ctx, handle));
}

async function latest(
  ctx: QueryCtx,
  publisherId: Id<"publishers"> | undefined,
  state: Snapshot["state"],
) {
  return ctx.db
    .query("aiCatalogSnapshots")
    .withIndex("by_publisher_state", (q) => q.eq("publisherId", publisherId).eq("state", state))
    .order("desc")
    .first();
}

export const getDirectory = query({
  args: { ...directoryArgs, now: v.number() },
  returns: v.union(
    v.object({ status: v.literal("not-found") }),
    v.object({ status: v.literal("building") }),
    v.object({
      status: v.literal("ready"),
      generation: v.string(),
      counts: countsValidator,
      refreshNeeded: v.boolean(),
    }),
  ),
  handler: async (ctx, { handle, now }): Promise<Directory> => {
    const publisher = await publisherForHandle(ctx, handle);
    if (publisher === null) return { status: "not-found" };
    const ready = await latest(ctx, publisher?._id, "ready");
    if (ready && ready.expirationTime > now) {
      return {
        status: "ready",
        generation: ready._id,
        counts: ready.counts,
        refreshNeeded: now - ready.completedAt! >= REFRESH_MS,
      };
    }
    const failed = await latest(ctx, publisher?._id, "failed");
    const building = await latest(ctx, publisher?._id, "building");
    if (!building && failed && now - failed.updatedAt < REFRESH_MS) {
      throw new ConvexError(failed.error ?? "ai_catalog_build_failed");
    }
    return { status: "building" };
  },
});

async function schedule(ctx: MutationCtx, snapshotId: Id<"aiCatalogSnapshots">, step: number) {
  const scheduledId = await ctx.scheduler.runAfter(0, internal.aiCatalogSnapshots.buildInternal, {
    snapshotId,
    step,
  });
  await ctx.db.patch(snapshotId, { scheduledId, updatedAt: Date.now() });
}

export const ensureDirectory = mutation({
  args: directoryArgs,
  returns: v.null(),
  handler: async (ctx, { handle }): Promise<null> => {
    const publisher = await publisherForHandle(ctx, handle);
    if (publisher === null) return null;
    const publisherId = publisher?._id;
    const now = Date.now();
    const active = await latest(ctx, publisherId, "building");
    if (active && active.expirationTime > now) {
      // Resume the SAME generation after a failed/canceled scheduled step.
      // Pending work must not spawn another chain, even after the retry lease.
      if (now - active.updatedAt >= RETRY_MS) {
        const scheduled = active.scheduledId ? await ctx.db.system.get(active.scheduledId) : null;
        if (!scheduled || !["pending", "inProgress"].includes(scheduled.state.kind)) {
          await schedule(ctx, active._id, active.step);
        }
      }
      return null;
    }
    if (active) await ctx.db.patch(active._id, { state: "retired", expirationTime: now });
    const ready = await latest(ctx, publisherId, "ready");
    if (ready && ready.expirationTime > now && now - ready.completedAt! < REFRESH_MS) return null;
    const failed = await latest(ctx, publisherId, "failed");
    if (failed && now - failed.updatedAt < REFRESH_MS) return null;
    const snapshotId = await ctx.db.insert("aiCatalogSnapshots", {
      publisherId,
      state: "building",
      section: publisherId ? "skills" : "publishers",
      cursor: null,
      step: 0,
      counts: { publishers: 0, skills: 0, packages: 0 },
      createdAt: now,
      updatedAt: now,
      expirationTime: now + RETENTION_MS,
    });
    await schedule(ctx, snapshotId, 0);
    return null;
  },
});

async function fail(ctx: MutationCtx, snapshot: Snapshot, error: string) {
  await ctx.db.patch(snapshot._id, {
    state: "failed",
    error,
    updatedAt: Date.now(),
    expirationTime: Date.now() + RETENTION_MS,
  });
}

export const buildInternal = internalMutation({
  args: { snapshotId: v.id("aiCatalogSnapshots"), step: v.number() },
  returns: v.null(),
  handler: async (ctx, { snapshotId, step }): Promise<null> => {
    const snapshot = await ctx.db.get(snapshotId);
    // A retry or a delayed duplicate cannot append or advance a committed step.
    if (!snapshot || snapshot.state !== "building" || snapshot.step !== step) return null;
    if (
      snapshot.expirationTime <= Date.now() ||
      (snapshot.publisherId &&
        !(await getCatalogPublisher(ctx, await ctx.db.get(snapshot.publisherId))))
    ) {
      await ctx.db.patch(snapshotId, { state: "retired", expirationTime: Date.now() });
      return null;
    }
    const counts = { ...snapshot.counts };
    const section = snapshot.section;
    const options = {
      cursor: snapshot.cursor,
      numItems: section === "publishers" ? PUBLISHER_SHARD_SIZE : ARTIFACT_SHARD_SIZE,
      maximumBytesRead: 1_000_000,
    };
    // Creation order does not move when releases, scores or handles change.
    // Cut off new rows at this generation's creation; late inserts join the next.
    let isDone: boolean;
    let continueCursor: string;
    let members: WithoutSystemFields<Doc<"aiCatalogShards">>;
    if (section === "publishers") {
      const page = await ctx.db
        .query("publishers")
        .withIndex("by_creation_time", (q) => q.lte("_creationTime", snapshot._creationTime))
        .paginate(options);
      ({ isDone, continueCursor } = page);
      members = {
        snapshotId,
        section,
        ordinal: counts[section],
        ids: page.page
          .filter(
            (p) =>
              !p.deletedAt &&
              !p.deactivatedAt &&
              !(p.publishedSkills === 0 && p.publishedPackages === 0),
          )
          .map((p) => p._id),
      };
    } else if (section === "skills") {
      const page = await ctx.db
        .query("skills")
        .withIndex("by_owner_publisher", (q) =>
          q
            .eq("ownerPublisherId", snapshot.publisherId!)
            .lte("_creationTime", snapshot._creationTime),
        )
        .paginate(options);
      ({ isDone, continueCursor } = page);
      members = {
        snapshotId,
        section,
        ordinal: counts[section],
        ids: page.page.filter((s) => !shouldExcludeSkillFromPublicBrowse(s)).map((s) => s._id),
      };
    } else {
      const page = await ctx.db
        .query("packages")
        .withIndex("by_owner_publisher", (q) =>
          q
            .eq("ownerPublisherId", snapshot.publisherId!)
            .lte("_creationTime", snapshot._creationTime),
        )
        .paginate(options);
      ({ isDone, continueCursor } = page);
      members = {
        snapshotId,
        section,
        ordinal: counts[section],
        ids: page.page
          .filter(
            (p) =>
              (p.family === "code-plugin" || p.family === "bundle-plugin") &&
              p.channel !== "private" &&
              !p.softDeletedAt &&
              !p.consolidatedInto &&
              !!p.latestReleaseId,
          )
          .map((p) => p._id),
      };
    }
    if (!isDone && continueCursor === snapshot.cursor) {
      await fail(ctx, snapshot, "ai_catalog_cursor_stalled");
      return null;
    }
    if (members.ids.length) {
      counts[section]++;
      if (counts.publishers + counts.skills + counts.packages > MAX_DIRECTORY_SHARDS) {
        await fail(ctx, snapshot, "ai_catalog_directory_limit_exceeded");
        return null;
      }
      await ctx.db.insert("aiCatalogShards", members);
    }
    if (isDone && section !== "skills") {
      const now = Date.now();
      const previous = await latest(ctx, snapshot.publisherId, "ready");
      if (previous) {
        await ctx.db.patch(previous._id, { state: "retired", expirationTime: now + RETENTION_MS });
      }
      await ctx.db.patch(snapshotId, {
        state: "ready",
        counts,
        step: step + 1,
        cursor: null,
        completedAt: now,
        updatedAt: now,
        expirationTime: now + RETENTION_MS,
      });
      return null;
    }
    await ctx.db.patch(snapshotId, {
      counts,
      section: isDone ? "packages" : section,
      cursor: isDone ? null : continueCursor,
      step: step + 1,
    });
    await schedule(ctx, snapshotId, step + 1);
    return null;
  },
});

export const getShard = query({
  args: {
    ...directoryArgs,
    generation: v.string(),
    now: v.number(),
    section: sectionValidator,
    ordinal: v.number(),
  },
  returns: v.union(
    v.null(),
    v.object({
      kind: v.literal("publishers"),
      items: v.array(v.object({ handle: v.string(), displayName: v.string() })),
    }),
    v.object({
      kind: v.literal("artifacts"),
      handle: v.string(),
      items: v.array(catalogArtifact),
    }),
  ),
  handler: async (ctx, { handle, generation, section, ordinal, now }) => {
    if (!Number.isSafeInteger(ordinal) || ordinal < 0) return null;
    const id = ctx.db.normalizeId("aiCatalogSnapshots", generation);
    const snapshot = id ? await ctx.db.get(id) : null;
    if (
      !snapshot ||
      !["ready", "retired"].includes(snapshot.state) ||
      snapshot.expirationTime <= now ||
      ordinal >= snapshot.counts[section]
    )
      return null;
    const publisher = await publisherForHandle(ctx, handle);
    if (publisher === null || publisher?._id !== snapshot.publisherId) return null;
    const shard = await ctx.db
      .query("aiCatalogShards")
      .withIndex("by_snapshot_section_ordinal", (q) =>
        q.eq("snapshotId", snapshot._id).eq("section", section).eq("ordinal", ordinal),
      )
      .unique();
    if (!shard) return null;
    if (shard.section === "publishers") {
      if (publisher) return null;
      const charge = catalogPublisherReadBudget();
      const items: { handle: string; displayName: string }[] = [];
      for (const publisherId of shard.ids) {
        const visible = await getCatalogPublisher(ctx, await ctx.db.get(publisherId), charge);
        if (visible && !(visible.publishedSkills === 0 && visible.publishedPackages === 0)) {
          items.push({ handle: visible.handle, displayName: visible.displayName });
        }
      }
      return { kind: "publishers" as const, items };
    }
    if (!publisher) return null;
    const items = [];
    if (shard.section === "skills") {
      for (const skillId of shard.ids) {
        const skill = await ctx.db.get(skillId);
        if (skill?.ownerPublisherId === publisher._id) {
          items.push(...(await skillEntries(ctx, skill, publisher.handle)));
        }
      }
    } else {
      for (const packageId of shard.ids) {
        const pkg = await ctx.db.get(packageId);
        if (pkg?.ownerPublisherId === publisher._id)
          items.push(...(await packageEntries(ctx, pkg)));
      }
    }
    return { kind: "artifacts" as const, handle: publisher.handle, items };
  },
});

// Delete children before parents, at most the ordinary retention batch per run.
// Both idle ready generations and abandoned builds expire, so anonymous requests
// cannot leave permanent per-publisher state behind.
export const pruneExpiredInternal = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    const expired = await ctx.db
      .query("aiCatalogSnapshots")
      .withIndex("by_expirationTime", (q) => q.lte("expirationTime", Date.now()))
      .take(RETENTION_STANDARD_BATCH_SIZE);
    let remaining = RETENTION_STANDARD_BATCH_SIZE;
    for (const snapshot of expired) {
      const shards = await ctx.db
        .query("aiCatalogShards")
        .withIndex("by_snapshot_section_ordinal", (q) => q.eq("snapshotId", snapshot._id))
        .take(remaining);
      for (const shard of shards) {
        await ctx.db.delete(shard._id);
        remaining--;
      }
      if (remaining > 0) {
        await ctx.db.delete(snapshot._id);
        remaining--;
      }
      if (remaining === 0) {
        await ctx.scheduler.runAfter(1000, internal.aiCatalogSnapshots.pruneExpiredInternal, {});
        break;
      }
    }
    return null;
  },
});
