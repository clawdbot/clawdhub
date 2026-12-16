import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { createPackageListReadCache, hasOfficialPluginClaim } from "./packageCatalogRead";
import { getPersonalPublisherForUser } from "./publishers";

type PluginClaim = Pick<
  Doc<"packages">,
  "family" | "channel" | "isOfficial" | "runtimeId" | "ownerPublisherId" | "consolidatedInto"
> & {
  _id?: Id<"packages">;
};

function isPublicPluginClaim(claim: PluginClaim) {
  return (
    claim.channel !== "private" &&
    (claim.family === "code-plugin" || claim.family === "bundle-plugin")
  );
}

// Include beta-only and staged first releases: promotion to latest is not what reserves an ID.
// Reading the exact range in the writing transaction serializes racing claims (including inserts).
export async function findConflictingOfficialPlugin(
  ctx: Pick<QueryCtx, "db">,
  claim: PluginClaim,
  cache = createPackageListReadCache(),
) {
  if (
    !claim.runtimeId ||
    !isPublicPluginClaim(claim) ||
    !(await hasOfficialPluginClaim(ctx, claim, cache))
  )
    return null;
  const candidates = ctx.db
    .query("packages")
    .withIndex("by_runtime_id", (q) => q.eq("runtimeId", claim.runtimeId));
  for await (const other of candidates) {
    if (
      other._id !== claim._id &&
      !(
        claim.consolidatedInto === other._id && other.ownerPublisherId === claim.ownerPublisherId
      ) &&
      !(
        claim._id &&
        other.consolidatedInto === claim._id &&
        other.ownerPublisherId === claim.ownerPublisherId
      ) &&
      other.softDeletedAt === undefined &&
      isPublicPluginClaim(other) &&
      (await hasOfficialPluginClaim(ctx, other, cache))
    )
      return other;
  }
  return null;
}

export async function assertOfficialPluginIdAvailable(
  ctx: Pick<QueryCtx, "db">,
  claim: PluginClaim,
  cache = createPackageListReadCache(),
) {
  const other = await findConflictingOfficialPlugin(ctx, claim, cache);
  if (other)
    throw new ConvexError(
      `Plugin id "${claim.runtimeId}" is already claimed by official plugin "${other.name}". Choose a different plugin id or retire the conflicting official listing first.`,
    );
}

export async function assertOfficialPublisherPluginIds(
  ctx: Pick<QueryCtx, "db">,
  publisherId: Id<"publishers">,
) {
  // The grant must already be visible in this transaction so this also detects two packages
  // in the organization being endorsed together. Personal badges do not endorse existing plugins.
  const packages = ctx.db
    .query("packages")
    .withIndex("by_owner_publisher_active_updated", (q) =>
      q.eq("ownerPublisherId", publisherId).eq("softDeletedAt", undefined),
    );
  const cache = createPackageListReadCache();
  for await (const pkg of packages) {
    await assertOfficialPluginIdAvailable(ctx, pkg, cache);
  }
}

export async function assertPackageRuntimeIdAvailable(
  ctx: Pick<QueryCtx, "db">,
  identity: Pick<Doc<"packages">, "ownerUserId" | "ownerPublisherId" | "runtimeId"> & {
    _id?: Id<"packages">;
  },
) {
  if (!identity.runtimeId) return;
  const runtimeId = identity.runtimeId;
  const publisher = identity.ownerPublisherId ? await ctx.db.get(identity.ownerPublisherId) : null;
  const userId = !identity.ownerPublisherId
    ? identity.ownerUserId
    : publisher?.kind === "user"
      ? publisher.linkedUserId
      : undefined;
  const personalPublisher = userId ? await getPersonalPublisherForUser(ctx, userId) : null;
  const publisherId = userId
    ? personalPublisher?.kind === "user"
      ? personalPublisher._id
      : undefined
    : identity.ownerPublisherId;
  // Personal publishers and legacy user-owned packages share one namespace.
  // Query both exact claims; unrelated publishers must not consume this transaction's read budget.
  const claims = [];
  if (userId) {
    claims.push(
      ctx.db
        .query("packages")
        .withIndex("by_ownerUserId_ownerPublisherId_runtimeId_softDeletedAt", (q) =>
          q
            .eq("ownerUserId", userId)
            .eq("ownerPublisherId", undefined)
            .eq("runtimeId", runtimeId)
            .eq("softDeletedAt", undefined),
        ),
    );
  }
  if (publisherId) {
    claims.push(
      ctx.db
        .query("packages")
        .withIndex("by_ownerPublisherId_runtimeId_softDeletedAt", (q) =>
          q
            .eq("ownerPublisherId", publisherId)
            .eq("runtimeId", runtimeId)
            .eq("softDeletedAt", undefined),
        ),
    );
  }
  for (const claim of claims) {
    for await (const candidate of claim) {
      if (
        candidate._id === identity._id ||
        (identity._id && candidate.consolidatedInto === identity._id)
      )
        continue;
      throw new ConvexError(
        `Plugin id "${identity.runtimeId}" is already claimed by another package in this publisher namespace`,
      );
    }
  }
}
