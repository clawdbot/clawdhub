import { stream } from "convex-helpers/server/stream";
import { paginationOptsValidator, type PaginationOptions } from "convex/server";
import { ConvexError, getDocumentSize, v } from "convex/values";
import { buildPluginDetailHref } from "../src/lib/pluginRoutes";
import { buildTemplateDetailHref } from "../src/lib/templateRoutes";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { action, internalMutation, internalQuery, mutation, query } from "./functions";
import {
  assertAdmin,
  getOptionalActiveAuthUserId,
  requireActiveUserById,
  requireUser,
} from "./lib/access";
import { GITHUB_ORG_MEMBERSHIP_VERIFICATION_MAX_AGE_MS } from "./lib/githubOrgMemberships";
import { officialBrandMatch } from "./lib/officialBrand";
import { isOfficialPublisher, toPublicPublisherWithOfficial } from "./lib/officialPublishers";
import { isTemplateCatalogPublisherAvailable } from "./lib/packageCatalogRead";
import { hasNoPublishedPackageVersions } from "./lib/packageReleaseVisibility";
import {
  assertOfficialPublisherPluginIds,
  assertPackageRuntimeIdAvailable,
} from "./lib/packageRuntimeIdentity";
import { upsertPackageSearchDigest } from "./lib/packageSearchDigest";
import { extractPackageDigestFields } from "./lib/packageSearchDigestProjection";
import { isPackageBlockedFromPublic } from "./lib/packageSecurity";
import { toPublicPublisher, toPublicSkill } from "./lib/public";
import {
  isHostedSkillPendingPublicReview,
  resolvePublicBrowseVersionForSkill,
  shouldExcludeSkillFromPublicBrowse,
} from "./lib/publicBrowse";
import {
  formatReservedPublicOwnerHandleMessage,
  isReservedOpenClawExtensionHandle,
  isReservedPublicOwnerHandle,
} from "./lib/publicRouteReservations";
import {
  buildGitHubSkillCatalogDisplay,
  type GitHubSkillCatalogDisplay,
  type GitHubSkillCatalogItem,
  type GitHubSkillCatalogSource,
  hasRenderableDisplayManifest,
} from "./lib/publisherCatalogDisplay";
import {
  canAccessPublisherOwnerScope,
  assertPublisherHandleAllowed,
  ensurePersonalPublisherForUser,
  getActiveUserByHandleOrPersonalPublisher,
  getOwnerPublisher,
  getPublisherByHandle,
  getPublisherMembership,
  getPersonalPublisherForUserOrFallback,
  getPersonalPublisherForUser,
  isPublisherActive,
  isPublisherRoleAllowed,
  isReservedOpenClawPublisherHandle,
  PUBLISHER_HANDLE_PATTERN,
  PUBLISHER_HANDLE_REQUIREMENTS_MESSAGE,
  normalizePublisherHandle,
} from "./lib/publishers";
import { getPackagePublisherContribution, publisherHasBaseStats } from "./lib/publisherStats";
import {
  getLatestActiveReservedHandle,
  isHandleReservedForAnotherUser,
} from "./lib/reservedHandles";
import {
  filterPublicSkillsWithSource,
  isPublicSkillDoc,
  isPublicSkillWithSource,
} from "./lib/skillSafety";
import { syncSkillSearchDigestForSkill } from "./lib/skillSearchDigest";
import { readCanonicalStat, readPublicDownloads } from "./lib/skillStats";
import { isRankedReleasePublic } from "./lib/templateRankProjection";
import { adjustUserSkillStatsForSkillChange } from "./lib/userSkillStats";
import schema from "./schema";

const MAX_PUBLIC_PUBLISHER_LIST_LIMIT = 500;
const LEGACY_PUBLISHER_DOWNLOAD_FALLBACK_LIMIT = MAX_PUBLIC_PUBLISHER_LIST_LIMIT;
const MAX_PUBLISHER_HANDLE_PREFIX_CANDIDATES = 100;
const PUBLISHER_LIST_PREVIEW_LIMIT = 3;
// Directory cards show a few public packages. Read past private and consolidated
// rows so they do not take the preview slots.
const PUBLISHER_LIST_PREVIEW_SCAN_LIMIT = 50;
const GITHUB_AUTH_ACCOUNT_RECOVERY_MATCH_LIMIT = 10;
const PERSONAL_PUBLISHER_RECOVERY_OWNER_MIGRATION_LIMIT = 100;
const PUBLISHER_IMAGE_UPLOAD_TTL_MS = 15 * 60_000;
const PUBLISHER_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const PUBLISHER_IMAGE_CONTENT_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const PUBLISHER_INVITE_TTL_MS = 7 * 24 * 60 * 60_000;
const MAX_PENDING_PUBLISHER_INVITES = 100;
// Per owner and table. Keep room for bounded pending-skill release lookups.
const PROFILE_INVENTORY_ROW_LIMIT = 128;
const PROFILE_INVENTORY_BYTE_LIMIT = 1024 * 1024;
const PROFILE_INVENTORY_PENDING_LIMIT = 3;
const PUBLISHER_OG_AFFILIATION_LIMIT = 5;
const PUBLISHER_OG_MEMBERSHIP_PAGE_SIZE = 64;
const PUBLISHER_OG_MEMBERSHIP_SCAN_LIMIT = 512;
const MAX_HOME_PUBLISHER_SUMMARIES = 10;
const MAX_HOME_OFFICIAL_CREATOR_SUMMARIES = 16;
const HOME_OFFICIAL_CREATOR_PAGE_SIZE = 32;
// Official status is staff-curated. Keep the set bounded so public home/browse reads stay predictable.
const MAX_OFFICIAL_PUBLISHER_COUNT = 128;
const publisherRoleValidator = v.union(
  v.literal("owner"),
  v.literal("admin"),
  v.literal("publisher"),
);

type PublisherListStats = {
  skills: number;
  packages: number;
  installs: number;
  downloads: number;
  stars: number;
};

type PublisherPublishedItem = {
  kind: "skill" | "plugin";
  displayName: string;
  summary?: string | null;
  slug?: string;
  categories?: string[];
  inferredCategories?: string[];
  latestVersionId?: Id<"skillVersions">;
  inferredFromVersionId?: Id<"skillVersions">;
  installs: number;
  /** Legacy response field retained while older frontend bundles are cached. */
  downloads: number;
};
type PublisherPublishedPreviewItem = PublisherPublishedItem;

type PublisherCatalogItem = {
  _id: Id<"skills"> | Id<"packages">;
  kind: "skill" | "plugin" | "template";
  slug?: string;
  publicCategoryListing?: true;
  displayName: string;
  summary: string | null;
  topics?: string[];
  categories?: string[];
  inferredCategories?: string[];
  latestVersionId?: Id<"skillVersions">;
  inferredFromVersionId?: Id<"skillVersions">;
  /** Hosted bundled icon path; older records may retain legacy icon values. */
  icon: string | null;
  href: string;
  installs: number;
  /** Legacy response field retained while older frontend bundles are cached. */
  downloads: number;
  stars: number;
  isOfficial: boolean;
  ownerOfficial?: boolean;
  channel?: Doc<"packages">["channel"];
  updatedAt: number;
  sourceBacked?: boolean;
  sourceId?: Id<"githubSkillSources"> | null;
  sourceRepo?: string | null;
  sourcePath?: string | null;
  sourceVerifiedCommit?: string | null;
};

type PublisherCatalogSort = "downloads" | "recent";
type PublisherCatalogSortArg = PublisherCatalogSort | "installs";

type PublisherListItem = NonNullable<ReturnType<typeof toPublicPublisher>> & {
  stats: PublisherListStats;
  publishedItems: PublisherPublishedItem[];
  starredCount?: number;
  affiliations?: Array<{
    publisher: NonNullable<ReturnType<typeof toPublicPublisher>>;
    role: Doc<"publisherMembers">["role"];
  }>;
};

type PublisherListSummary = {
  publisher: Doc<"publishers">;
  item: PublisherListItem;
  visibility?: PublicPublisherVisibility;
};

async function publicPublishedSkill(ctx: Pick<QueryCtx, "db">, skill: Doc<"skills">) {
  if (!(await isPublicSkillWithSource(ctx, skill))) return null;
  if (!isHostedSkillPendingPublicReview(skill)) return skill;
  // A pending hosted update only appears if the existing browse policy can
  // resolve an approved release. Never present the pending release or its tags.
  const version = await resolvePublicBrowseVersionForSkill(ctx, skill);
  if (!version) return null;
  return {
    ...skill,
    latestVersionId: version._id,
    tags: Object.fromEntries(Object.entries(skill.tags).filter(([, id]) => id === version._id)),
  };
}

async function publicPublishedSkills(ctx: Pick<QueryCtx, "db">, skills: Doc<"skills">[]) {
  const rows = await Promise.all(skills.map((skill) => publicPublishedSkill(ctx, skill)));
  return rows.filter((row) => row !== null);
}

function isPublicPublisherCatalogPackage(pkg: Doc<"packages">) {
  return (
    !pkg.consolidatedInto &&
    pkg.channel !== "private" &&
    !isPackageBlockedFromPublic(pkg.scanStatus) &&
    !hasNoPublishedPackageVersions(pkg)
  );
}

function withPublicCatalogPackages(rows: PublisherPublishedRows): PublisherPublishedRows {
  return {
    skills: rows.skills,
    packages: rows.packages.filter(isPublicPublisherCatalogPackage),
  };
}

type PublicPublisherKindFilter = "user" | "org";
type PublisherListCounts = {
  all: number;
  individuals: number;
  organizations: number;
};

function validateHandle(
  rawHandle: string,
  options?: { allowReservedOpenClawPublisherHandle?: boolean },
) {
  const handle = normalizePublisherHandle(rawHandle);
  if (!handle) throw new ConvexError("Handle is required");
  if (!PUBLISHER_HANDLE_PATTERN.test(handle)) {
    throw new ConvexError(PUBLISHER_HANDLE_REQUIREMENTS_MESSAGE);
  }
  if (!options?.allowReservedOpenClawPublisherHandle) {
    assertPublisherHandleAllowed(handle);
  }
  if (isReservedPublicOwnerHandle(handle)) {
    throw new ConvexError(formatReservedPublicOwnerHandleMessage(handle));
  }
  return handle;
}

function publisherHandlesMatch(left: string | undefined | null, right: string | undefined | null) {
  const normalizedLeft = normalizePublisherHandle(left);
  const normalizedRight = normalizePublisherHandle(right);
  return Boolean(normalizedLeft && normalizedLeft === normalizedRight);
}

function assertOrgPublisherMembershipManagement(publisher: Doc<"publishers">) {
  if (publisher.kind !== "org") {
    throw new ConvexError("Personal publishers do not support member management");
  }
}

async function requireOrgMembershipManager(
  ctx: Pick<MutationCtx, "db"> | Pick<QueryCtx, "db">,
  publisherId: Id<"publishers">,
  actorUserId: Id<"users">,
) {
  const publisher = await ctx.db.get(publisherId);
  if (!publisher || publisher.deletedAt || publisher.deactivatedAt) {
    throw new ConvexError("Publisher not found");
  }
  assertOrgPublisherMembershipManagement(publisher);
  const membership = await getPublisherMembership(ctx, publisher._id, actorUserId);
  if (!membership || !isPublisherRoleAllowed(membership.role, ["admin"])) {
    throw new ConvexError("Forbidden");
  }
  return { publisher, membership };
}

async function hydratePublisherInvite(ctx: Pick<QueryCtx, "db">, invite: Doc<"publisherInvites">) {
  const [publisher, inviter, targetUser] = await Promise.all([
    ctx.db.get(invite.publisherId),
    ctx.db.get(invite.inviterUserId),
    invite.targetUserId ? ctx.db.get(invite.targetUserId) : Promise.resolve(null),
  ]);
  if (!publisher || publisher.deletedAt || publisher.deactivatedAt) return null;
  return {
    _id: invite._id,
    publisher: {
      _id: publisher._id,
      handle: publisher.handle,
      displayName: publisher.displayName,
      image: publisher.image ?? null,
    },
    targetHandle: invite.targetHandle,
    targetUser: targetUser
      ? {
          _id: targetUser._id,
          handle: targetUser.handle ?? null,
          displayName: targetUser.displayName ?? targetUser.name ?? null,
          image: targetUser.image ?? null,
        }
      : null,
    role: invite.role,
    status: invite.status,
    createdAt: invite.createdAt,
    expiresAt: invite.expiresAt,
    inviter: inviter
      ? {
          _id: inviter._id,
          handle: inviter.handle ?? null,
          displayName: inviter.displayName ?? inviter.name ?? null,
          image: inviter.image ?? null,
        }
      : null,
  };
}

async function publisherInviteMatchesUser(
  ctx: Pick<QueryCtx, "db"> | Pick<MutationCtx, "db">,
  invite: Doc<"publisherInvites">,
  user: Doc<"users">,
) {
  if (invite.targetUserId) return invite.targetUserId === user._id;
  if (publisherHandlesMatch(user.handle, invite.targetHandle)) return true;
  const personalPublisher = await getPersonalPublisherForUser(ctx, user._id);
  return publisherHandlesMatch(personalPublisher?.handle, invite.targetHandle);
}

async function getUserByHandle(ctx: Pick<MutationCtx, "db">, handle: string) {
  return await ctx.db
    .query("users")
    .withIndex("handle", (q) => q.eq("handle", handle))
    .unique();
}

function appendHandleSuffix(base: string, suffix: number) {
  const suffixText = suffix <= 1 ? "" : `-${suffix}`;
  const maxBaseLength = Math.max(2, 40 - suffixText.length);
  const trimmedBase = base.slice(0, maxBaseLength);
  return `${trimmedBase}${suffixText}`;
}

function clampInt(value: number, min: number, max: number) {
  return Math.min(Math.max(Math.trunc(value), min), max);
}

function emptyPublisherListStats(): PublisherListStats {
  return { skills: 0, packages: 0, installs: 0, downloads: 0, stars: 0 };
}

type PublicPublisherVisibility = {
  publisher: Doc<"publishers">;
  linkedUser: Doc<"users"> | null;
};

async function getPublicPublisherVisibility(
  ctx: Pick<QueryCtx, "db">,
  publisher: Doc<"publishers"> | null | undefined,
): Promise<PublicPublisherVisibility | null> {
  if (!publisher || publisher.deletedAt || publisher.deactivatedAt) return null;
  if (publisher.kind !== "user") {
    return { publisher, linkedUser: null };
  }
  if (!publisher.linkedUserId) {
    const legacyOwner = await getLegacyPersonalPublisherOwner(ctx, publisher._id);
    return legacyOwner ? { publisher, linkedUser: legacyOwner } : null;
  }

  const linkedUser = await ctx.db.get(publisher.linkedUserId);
  if (!linkedUser || linkedUser.deletedAt || linkedUser.deactivatedAt) return null;
  return { publisher, linkedUser };
}

async function getLegacyPersonalPublisherOwner(
  ctx: Pick<QueryCtx, "db">,
  publisherId: Id<"publishers">,
) {
  const memberships = await ctx.db
    .query("publisherMembers")
    .withIndex("by_publisher", (q) => q.eq("publisherId", publisherId))
    .collect();
  for (const membership of memberships) {
    if (membership.role !== "owner") continue;
    const user = await ctx.db.get(membership.userId);
    if (user && !user.deletedAt && !user.deactivatedAt) return user;
  }
  return null;
}

function getPublisherDenormalizedStats(publisher: Doc<"publishers">): PublisherListStats {
  return {
    skills: publisher.publishedSkills ?? 0,
    packages: publisher.publishedPackages ?? 0,
    installs: publisher.totalInstalls ?? 0,
    downloads: publisher.totalDownloads ?? 0,
    stars: publisher.totalStars ?? 0,
  };
}

type PublisherPublishedRows = {
  skills: Doc<"skills">[];
  packages: Doc<"packages">[];
};

async function getPublisherPublishedRows(
  ctx: Pick<QueryCtx, "db">,
  publisherId: Id<"publishers">,
  options?: { includeUnpublishedPackages?: boolean },
): Promise<PublisherPublishedRows> {
  const [skills, packages] = await Promise.all([
    ctx.db
      .query("skills")
      .withIndex("by_owner_publisher_active_updated", (q) =>
        q.eq("ownerPublisherId", publisherId).eq("softDeletedAt", undefined),
      )
      .collect(),
    ctx.db
      .query("packages")
      .withIndex("by_owner_publisher_active_updated", (q) =>
        q.eq("ownerPublisherId", publisherId).eq("softDeletedAt", undefined),
      )
      .collect(),
  ]);
  return {
    skills: await filterPublicSkillsWithSource(ctx, skills),
    packages: options?.includeUnpublishedPackages
      ? packages
      : packages.filter((pkg) => !hasNoPublishedPackageVersions(pkg)),
  };
}

async function getPublisherPublishedPreviewRows(
  ctx: Pick<QueryCtx, "db">,
  publisherId: Id<"publishers">,
): Promise<PublisherPublishedRows> {
  const [skills, packages] = await Promise.all([
    ctx.db
      .query("skills")
      .withIndex("by_owner_publisher_active_downloads", (q) =>
        q.eq("ownerPublisherId", publisherId).eq("softDeletedAt", undefined),
      )
      .order("desc")
      .take(PUBLISHER_LIST_PREVIEW_LIMIT),
    ctx.db
      .query("packages")
      .withIndex("by_owner_publisher_active_downloads", (q) =>
        q.eq("ownerPublisherId", publisherId).eq("softDeletedAt", undefined),
      )
      .order("desc")
      .take(PUBLISHER_LIST_PREVIEW_SCAN_LIMIT),
  ]);
  return {
    skills: await filterPublicSkillsWithSource(ctx, skills),
    packages: packages
      .filter(isPublicPublisherCatalogPackage)
      .slice(0, PUBLISHER_LIST_PREVIEW_LIMIT),
  };
}

function getIndexedPublisherStatsFromRows(rows: PublisherPublishedRows): PublisherListStats {
  const stats = emptyPublisherListStats();

  for (const skill of rows.skills) {
    stats.skills += 1;
    stats.installs += readCanonicalStat(skill, "installsAllTime");
    stats.downloads += readPublicDownloads(skill);
    stats.stars += readCanonicalStat(skill, "stars");
  }

  for (const pkg of rows.packages) {
    const contribution = getPackagePublisherContribution(pkg);
    stats.packages += contribution.publishedPackages;
    stats.installs += contribution.totalInstalls;
    stats.downloads += contribution.totalDownloads;
    stats.stars += contribution.totalStars;
  }

  return stats;
}

/** An unfinished range has no exact total. Count bytes as well as rows: parents can be large. */
async function readCompleteProfileInventory<T extends Doc<"packages"> | Doc<"skills">>(
  range: AsyncIterable<T>,
): Promise<T[] | null> {
  const rows: T[] = [];
  let bytes = 0;
  for await (const row of range) {
    bytes += getDocumentSize(row);
    if (rows.length === PROFILE_INVENTORY_ROW_LIMIT || bytes > PROFILE_INVENTORY_BYTE_LIMIT)
      return null;
    rows.push(row);
  }
  return rows;
}

async function getPublicProfileStats(ctx: Pick<QueryCtx, "db">, owner: Id<"publishers">) {
  const [packageRows, skillRows] = await Promise.all([
    readCompleteProfileInventory(
      ctx.db
        .query("packages")
        .withIndex("by_owner_publisher_active_updated", (q) =>
          q.eq("ownerPublisherId", owner).eq("softDeletedAt", undefined),
        ),
    ),
    readCompleteProfileInventory(
      ctx.db
        .query("skills")
        .withIndex("by_owner_publisher_active_updated", (q) =>
          q.eq("ownerPublisherId", owner).eq("softDeletedAt", undefined),
        ),
    ),
  ]);
  const packages = packageRows?.filter(isPublicPublisherCatalogPackage);
  const templates = packages?.filter((pkg) => pkg.family === "claw").length ?? null;
  const publicCandidates = skillRows && (await filterPublicSkillsWithSource(ctx, skillRows));
  // Each pending update with a possible public predecessor can read two near-limit manifests.
  const skills =
    publicCandidates &&
    publicCandidates.filter(
      (skill) =>
        isHostedSkillPendingPublicReview(skill) &&
        skill.latestVersionId &&
        (skill.stats.versions ?? 0) > 1,
    ).length <= PROFILE_INVENTORY_PENDING_LIMIT
      ? await publicPublishedSkills(ctx, publicCandidates)
      : null;
  const totals = skills && packages ? getIndexedPublisherStatsFromRows({ skills, packages }) : null;
  return {
    skills: skills?.length ?? null,
    packages: packages?.length ?? null,
    plugins: packages && templates !== null ? packages.length - templates : null,
    templates,
    downloads: totals?.downloads ?? null,
    installs: totals?.installs ?? null,
    stars: totals?.stars ?? null,
  };
}

function getPublisherPublishedItems(
  rows: PublisherPublishedRows,
  limit = PUBLISHER_LIST_PREVIEW_LIMIT,
): PublisherPublishedItem[] {
  const items: PublisherPublishedPreviewItem[] = [
    ...rows.skills.map((skill) => ({
      kind: "skill" as const,
      displayName: skill.displayName,
      summary: skill.summary,
      slug: skill.slug,
      categories: skill.categories,
      inferredCategories: skill.inferredCategories,
      latestVersionId: skill.latestVersionId,
      inferredFromVersionId: skill.inferredFromVersionId,
      downloads: readPublicDownloads(skill),
      installs: readCanonicalStat(skill, "installsAllTime"),
    })),
    ...rows.packages.map((pkg) => ({
      kind: pkg.family === "skill" ? ("skill" as const) : ("plugin" as const),
      displayName: pkg.displayName,
      categories: pkg.categories,
      downloads: pkg.stats.downloads,
      installs: pkg.stats.installs,
    })),
  ];
  return items
    .sort((a, b) => b.downloads - a.downloads || a.displayName.localeCompare(b.displayName))
    .slice(0, limit)
    .map((item) => ({
      kind: item.kind,
      displayName: item.displayName,
      summary: item.summary,
      slug: item.slug,
      categories: item.categories,
      inferredCategories: item.inferredCategories,
      latestVersionId: item.latestVersionId,
      inferredFromVersionId: item.inferredFromVersionId,
      installs: item.installs,
      downloads: item.downloads,
    }));
}

function comparePublisherCatalogItems(sort: PublisherCatalogSort) {
  return (a: PublisherCatalogItem, b: PublisherCatalogItem) => {
    if (sort === "recent") {
      return (
        b.updatedAt - a.updatedAt ||
        b.downloads - a.downloads ||
        b.stars - a.stars ||
        a.displayName.localeCompare(b.displayName)
      );
    }

    return (
      b.downloads - a.downloads ||
      b.stars - a.stars ||
      b.updatedAt - a.updatedAt ||
      a.displayName.localeCompare(b.displayName)
    );
  };
}

function normalizePublisherCatalogSort(sort?: PublisherCatalogSortArg): PublisherCatalogSort {
  return sort === "recent" ? "recent" : "downloads";
}

type PublisherPageCursorMode = "indexed" | "legacy" | "preindex";

function parsePublisherPageCursor(cursor: string | null): {
  mode: PublisherPageCursorMode | null;
  cursor: string | null;
} {
  if (!cursor) return { mode: null, cursor: null };
  if (cursor.startsWith("indexed:")) {
    return { mode: "indexed", cursor: cursor.slice("indexed:".length) };
  }
  if (cursor.startsWith("legacy:")) {
    return { mode: "legacy", cursor: cursor.slice("legacy:".length) };
  }
  if (cursor.startsWith("preindex:")) {
    return { mode: "preindex", cursor: cursor.slice("preindex:".length) };
  }
  return { mode: "preindex", cursor };
}

function encodePublisherPageCursor(mode: PublisherPageCursorMode, cursor: string, isDone: boolean) {
  return isDone ? "" : `${mode}:${cursor}`;
}

/**
 * The client splits an oversized page by sending `splitCursor` back as a start
 * cursor and as an `endCursor`. Both must round-trip through the same prefix as
 * `continueCursor`, or the second half restarts from the first row.
 */
function encodeIndexedPublisherPage<T extends { continueCursor: string; isDone: boolean }>(
  result: T & { splitCursor?: string | null },
) {
  return {
    ...result,
    continueCursor: encodePublisherPageCursor("indexed", result.continueCursor, result.isDone),
    splitCursor: result.splitCursor ? `indexed:${result.splitCursor}` : result.splitCursor,
  };
}

function decodeIndexedPublisherEndCursor(endCursor: string | null | undefined) {
  if (!endCursor) return undefined;
  return endCursor.startsWith("indexed:") ? endCursor.slice("indexed:".length) : endCursor;
}

function paginatePublisherItems<T>(
  items: T[],
  paginationOpts: { cursor: string | null; numItems: number },
  mode: Exclude<PublisherPageCursorMode, "indexed">,
) {
  const offset = paginationOpts.cursor ? Number(paginationOpts.cursor) : 0;
  const safeOffset = Number.isFinite(offset) && offset > 0 ? Math.trunc(offset) : 0;
  const nextOffset = safeOffset + paginationOpts.numItems;
  const isDone = nextOffset >= items.length;
  return {
    page: items.slice(safeOffset, nextOffset),
    continueCursor: encodePublisherPageCursor(mode, String(nextOffset), isDone),
    isDone,
  };
}

function comparePublisherIndexOrder<T extends { _creationTime: number; updatedAt: number }>(
  sort: PublisherCatalogSort,
  readDownloads: (row: T) => number,
) {
  return (a: T, b: T) =>
    sort === "recent"
      ? b.updatedAt - a.updatedAt || b._creationTime - a._creationTime
      : readDownloads(b) - readDownloads(a) ||
        b.updatedAt - a.updatedAt ||
        b._creationTime - a._creationTime;
}

function catalogOfficialFields(
  explicitlyOfficial: boolean,
  ownerKind: Doc<"publishers">["kind"] | undefined,
  ownerOfficial: boolean,
) {
  return {
    isOfficial: explicitlyOfficial || (ownerOfficial && ownerKind === "org"),
    ...(ownerOfficial ? { ownerOfficial: true } : {}),
  };
}

function toPublisherSkillCatalogItem(
  publisher: Doc<"publishers">,
  skill: Doc<"skills">,
  publisherOfficial: boolean,
): PublisherCatalogItem {
  return {
    _id: skill._id,
    kind: "skill",
    slug: skill.slug,
    displayName: skill.displayName,
    summary: skill.summary ?? null,
    topics: skill.topics,
    categories: skill.categories,
    inferredCategories: skill.inferredCategories,
    latestVersionId: skill.latestVersionId,
    inferredFromVersionId: skill.inferredFromVersionId,
    icon: skill.icon ?? null,
    href: `/${encodeURIComponent(publisher.handle)}/${encodeURIComponent(skill.slug)}`,
    installs: readCanonicalStat(skill, "installsAllTime"),
    downloads: readPublicDownloads(skill),
    stars: readCanonicalStat(skill, "stars"),
    ...catalogOfficialFields(Boolean(skill.badges?.official), publisher.kind, publisherOfficial),
    updatedAt: skill.updatedAt,
    sourceBacked: skill.installKind === "github",
    sourceId: skill.githubSourceId ?? null,
    sourceRepo: null,
    sourcePath: skill.githubPath ?? null,
  };
}

function toPublisherPackageCatalogItem(
  publisher: Pick<Doc<"publishers">, "handle" | "kind">,
  pkg: Doc<"packages">,
  publisherOfficial: boolean,
): PublisherCatalogItem {
  const isTemplate = pkg.family === "claw";
  return {
    _id: pkg._id,
    kind: isTemplate ? "template" : "plugin",
    // Neither a display name nor a routed href is a canonical catalog identity.
    ...(isTemplate
      ? {}
      : {
          slug: pkg.name,
          publicCategoryListing: true,
          categories: extractPackageDigestFields(pkg).categories,
        }),
    displayName: pkg.displayName,
    summary: pkg.summary ?? null,
    topics: pkg.topics,
    icon: pkg.icon ?? null,
    href:
      (isTemplate ? buildTemplateDetailHref(pkg.name, publisher.handle) : null) ??
      buildPluginDetailHref(pkg.name, { ownerHandle: publisher.handle }),
    installs: pkg.stats.installs,
    downloads: pkg.stats.downloads,
    stars: pkg.stats.stars,
    ...catalogOfficialFields(pkg.isOfficial, publisher.kind, publisherOfficial),
    channel: pkg.channel,
    updatedAt: pkg.updatedAt,
  };
}

// Releases can contain large manifests. Verify only a bounded returned page, never a
// publisher's whole legacy inventory. Rows beyond this verification budget keep the
// old profile card shape; they are not inputs to category standings.
const MAX_PROFILE_TEMPLATE_RELEASE_CHECKS = 5;
async function withLiveTemplateCategoryMetadata(
  ctx: Pick<QueryCtx, "db">,
  publisher: Doc<"publishers">,
  items: PublisherCatalogItem[],
  pagePackages?: Doc<"packages">[],
): Promise<PublisherCatalogItem[]> {
  let remaining = MAX_PROFILE_TEMPLATE_RELEASE_CHECKS;
  const publishers = new Map([[publisher._id, Promise.resolve(publisher)]]);
  return Promise.all(
    items.map(async (item) => {
      if (item.kind !== "template" || remaining-- <= 0) return item;
      const pkg = pagePackages
        ? pagePackages.find((row) => row._id === item._id)
        : await ctx.db.get(item._id as Id<"packages">);
      if (
        !pkg ||
        pkg.family !== "claw" ||
        !pkg.latestReleaseId ||
        !(await isTemplateCatalogPublisherAvailable(ctx, pkg, publishers))
      )
        return item;
      const release = await ctx.db.get(pkg.latestReleaseId);
      if (!isRankedReleasePublic(release, pkg)) return item;
      return {
        ...item,
        slug: pkg.name,
        publicCategoryListing: true as const,
        categories: extractPackageDigestFields(pkg).categories,
      };
    }),
  );
}

function getPublisherCatalogItems(
  publisher: Doc<"publishers">,
  rows: PublisherPublishedRows,
  publisherOfficial: boolean,
  sort: PublisherCatalogSort = "downloads",
): PublisherCatalogItem[] {
  return [
    ...rows.skills.map((skill) => toPublisherSkillCatalogItem(publisher, skill, publisherOfficial)),
    ...rows.packages.map((pkg) => toPublisherPackageCatalogItem(publisher, pkg, publisherOfficial)),
  ].sort(comparePublisherCatalogItems(sort));
}

function toGitHubSkillCatalogSource(source: Doc<"githubSkillSources">): GitHubSkillCatalogSource {
  return {
    _id: source._id,
    repo: source.repo,
    displayManifestStatus: source.displayManifestStatus,
    displayManifest: source.displayManifest,
  };
}

function toGitHubSkillCatalogItem(
  item: PublisherCatalogItem,
  sourceById: Map<string, Doc<"githubSkillSources">>,
): GitHubSkillCatalogItem {
  const sourceId = item.sourceId ? String(item.sourceId) : null;
  return {
    _id: String(item._id),
    kind: item.kind,
    slug: item.slug ?? null,
    displayName: item.displayName,
    summary: item.summary,
    categories: item.categories,
    inferredCategories: item.inferredCategories,
    latestVersionId: item.latestVersionId ? String(item.latestVersionId) : undefined,
    inferredFromVersionId: item.inferredFromVersionId
      ? String(item.inferredFromVersionId)
      : undefined,
    icon: item.icon,
    href: item.href,
    installs: item.installs,
    downloads: item.downloads,
    stars: item.stars,
    isOfficial: item.isOfficial,
    ownerOfficial: item.ownerOfficial,
    channel: item.channel,
    updatedAt: item.updatedAt,
    sourceBacked: item.sourceBacked ?? false,
    sourceId,
    sourceRepo: sourceId ? (sourceById.get(sourceId)?.repo ?? null) : null,
    sourcePath: item.sourcePath ?? null,
    sourceVerifiedCommit: item.sourceVerifiedCommit ?? null,
  };
}

async function toPublisherListItem(
  ctx: Pick<QueryCtx, "db">,
  publisher: Doc<"publishers">,
  options: {
    forceComputedStats?: boolean;
    includePublishedItems?: boolean;
    includeAllPublishedItems?: boolean;
    includeStarredCount?: boolean;
    visibility?: PublicPublisherVisibility;
  } = {},
): Promise<PublisherListItem | null> {
  const visible = options.visibility ?? (await getPublicPublisherVisibility(ctx, publisher));
  if (!visible) return null;
  const publicPublisher = await toPublicPublisherWithOfficial(ctx, publisher);
  if (!publicPublisher) return null;
  const linkedUser = visible.linkedUser;
  let publishedRows: PublisherPublishedRows | null = null;
  const getRows = async () => {
    publishedRows ??= await getPublisherPublishedRows(ctx, publisher._id);
    return publishedRows;
  };
  const getPreviewRows = async () =>
    // Owner inventory and usage totals use the full rows. Public previews
    // must not reuse private or consolidated names from that cache.
    publishedRows
      ? withPublicCatalogPackages(publishedRows)
      : await getPublisherPublishedPreviewRows(ctx, publisher._id);
  const stats =
    !options.forceComputedStats && publisherHasBaseStats(publisher)
      ? getPublisherDenormalizedStats(publisher)
      : getIndexedPublisherStatsFromRows(await getRows());
  const publishedItems = options.includePublishedItems
    ? getPublisherPublishedItems(
        await (options.includeAllPublishedItems ? getRows() : getPreviewRows()),
        options.includeAllPublishedItems ? Number.POSITIVE_INFINITY : PUBLISHER_LIST_PREVIEW_LIMIT,
      )
    : [];
  const visibleUserId = publisher.kind === "user" ? linkedUser?._id : null;
  const starredCount =
    options.includeStarredCount && visibleUserId
      ? await getUserStarredCount(ctx, visibleUserId)
      : undefined;
  return {
    ...publicPublisher,
    displayName: resolvePublisherDisplayName(publisher, linkedUser),
    image: publicPublisher.image ?? linkedUser?.image,
    bio: publicPublisher.bio ?? linkedUser?.bio,
    stats,
    publishedItems,
    ...(starredCount !== undefined ? { starredCount } : {}),
  };
}

function withoutPublishedItems(item: PublisherListItem) {
  const { publishedItems: _publishedItems, ...summary } = item;
  return summary;
}

function toPublisherListSummary(publisher: Doc<"publishers">): PublisherListSummary | null {
  const publicPublisher = toPublicPublisher(publisher);
  if (!publicPublisher) return null;
  return {
    publisher,
    item: {
      ...publicPublisher,
      stats: getPublisherDenormalizedStats(publisher),
      publishedItems: [],
    },
  };
}

async function toVisiblePublisherListSummary(
  ctx: Pick<QueryCtx, "db">,
  publisher: Doc<"publishers">,
): Promise<PublisherListSummary | null> {
  const visibility = await getPublicPublisherVisibility(ctx, publisher);
  if (!visibility) return null;
  if (!publisherHasBaseStats(visibility.publisher)) {
    const item = await toPublisherListItem(ctx, visibility.publisher, {
      forceComputedStats: true,
      visibility,
    });
    return item ? { publisher: visibility.publisher, item, visibility } : null;
  }
  const summary = toPublisherListSummary(visibility.publisher);
  if (!summary) return null;
  return {
    ...summary,
    item: {
      ...summary.item,
      displayName: resolvePublisherDisplayName(visibility.publisher, visibility.linkedUser),
    },
    visibility,
  };
}

async function toHomePublisherSummary(
  ctx: Pick<QueryCtx, "db">,
  publisher: Doc<"publishers"> | null,
) {
  if (!publisher || !isPublisherActive(publisher) || !publisherHasBaseStats(publisher)) return null;
  if (publisher.kind === "user" && !publisher.linkedUserId) return null;

  const visibility = await getPublicPublisherVisibility(ctx, publisher);
  if (!visibility) return null;
  const publicPublisher = toPublicPublisher(publisher);
  if (!publicPublisher) return null;

  return {
    ...publicPublisher,
    displayName: resolvePublisherDisplayName(publisher, visibility.linkedUser),
    image: publicPublisher.image ?? visibility.linkedUser?.image,
    bio: publicPublisher.bio ?? visibility.linkedUser?.bio,
    stats: getPublisherDenormalizedStats(publisher),
  };
}

function hasPublisherListContent(summary: PublisherListSummary) {
  return summary.item.stats.skills + summary.item.stats.packages > 0;
}

function mergePublisherRows(
  rankedRows: Doc<"publishers">[],
  legacyRows: Doc<"publishers">[],
): Doc<"publishers">[] {
  const rowsById = new Map<Id<"publishers">, Doc<"publishers">>();
  for (const row of rankedRows) rowsById.set(row._id, row);
  for (const row of legacyRows) rowsById.set(row._id, row);
  return [...rowsById.values()];
}

async function getActivePublisherRowsByDownloads(
  ctx: Pick<QueryCtx, "db">,
  kindFilter?: PublicPublisherKindFilter,
): Promise<Doc<"publishers">[]> {
  const rankedRows = kindFilter
    ? await ctx.db
        .query("publishers")
        .withIndex("by_active_kind_total_downloads", (q) =>
          q.eq("deletedAt", undefined).eq("deactivatedAt", undefined).eq("kind", kindFilter),
        )
        .order("desc")
        .take(MAX_PUBLIC_PUBLISHER_LIST_LIMIT)
    : await ctx.db
        .query("publishers")
        .withIndex("by_active_total_downloads", (q) =>
          q.eq("deletedAt", undefined).eq("deactivatedAt", undefined),
        )
        .order("desc")
        .take(MAX_PUBLIC_PUBLISHER_LIST_LIMIT);

  const legacyRows = kindFilter
    ? await ctx.db
        .query("publishers")
        .withIndex("by_active_kind_total_installs", (q) =>
          q.eq("deletedAt", undefined).eq("deactivatedAt", undefined).eq("kind", kindFilter),
        )
        .order("desc")
        .take(LEGACY_PUBLISHER_DOWNLOAD_FALLBACK_LIMIT)
    : await ctx.db
        .query("publishers")
        .withIndex("by_active_total_installs", (q) =>
          q.eq("deletedAt", undefined).eq("deactivatedAt", undefined),
        )
        .order("desc")
        .take(LEGACY_PUBLISHER_DOWNLOAD_FALLBACK_LIMIT);

  return mergePublisherRows(rankedRows, legacyRows);
}

function shouldIncludePublisherListSummary(
  summary: PublisherListSummary,
  options?: { includeEmptyPublishers?: boolean },
) {
  return options?.includeEmptyPublishers || hasPublisherListContent(summary);
}

async function getVisiblePublisherListSummaries(
  ctx: Pick<QueryCtx, "db">,
  publishers: Doc<"publishers">[],
  options?: { includeEmptyPublishers?: boolean },
) {
  const summaries = await Promise.all(
    publishers.map((publisher) => toVisiblePublisherListSummary(ctx, publisher)),
  );
  return summaries
    .filter((summary): summary is PublisherListSummary => Boolean(summary))
    .filter((summary) => shouldIncludePublisherListSummary(summary, options));
}

async function hydratePublisherListSummaries(
  ctx: Pick<QueryCtx, "db">,
  summaries: PublisherListSummary[],
  options?: { includeEmptyPublishers?: boolean },
) {
  const items = await Promise.all(
    summaries.map((summary) =>
      toPublisherListItem(ctx, summary.publisher, {
        includePublishedItems: true,
        visibility: summary.visibility,
      }),
    ),
  );
  return items
    .filter((item): item is PublisherListItem => Boolean(item))
    .filter(
      (item) => options?.includeEmptyPublishers || item.stats.skills + item.stats.packages > 0,
    );
}

async function getUserStarredCount(ctx: Pick<QueryCtx, "db">, userId: Id<"users">) {
  return (
    await ctx.db
      .query("stars")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect()
  ).length;
}

async function getUserPublisherAffiliations(
  ctx: Pick<QueryCtx, "db">,
  userId: Id<"users">,
  currentPublisherId: Id<"publishers">,
) {
  const memberships = await ctx.db
    .query("publisherMembers")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  const items = await Promise.all(
    memberships.map(async (membership) => {
      if (membership.publisherId === currentPublisherId) return null;
      const publisher = await ctx.db.get(membership.publisherId);
      if (
        !publisher ||
        publisher.kind !== "org" ||
        publisher.deletedAt ||
        publisher.deactivatedAt
      ) {
        return null;
      }
      const publicPublisher = await toPublicPublisherWithOfficial(ctx, publisher);
      if (!publicPublisher) return null;
      return {
        publisher: publicPublisher,
        role: membership.role,
      };
    }),
  );
  return items.filter(
    (
      item,
    ): item is {
      publisher: NonNullable<ReturnType<typeof toPublicPublisher>>;
      role: Doc<"publisherMembers">["role"];
    } => Boolean(item),
  );
}

async function getUserPublisherOgAffiliations(
  ctx: Pick<QueryCtx, "db">,
  userId: Id<"users">,
  currentPublisherId: Id<"publishers">,
) {
  const affiliations: Array<{
    publisher: NonNullable<ReturnType<typeof toPublicPublisher>>;
    role: Doc<"publisherMembers">["role"];
  }> = [];
  let cursor: string | null = null;
  let scannedMemberships = 0;

  while (
    affiliations.length < PUBLISHER_OG_AFFILIATION_LIMIT &&
    scannedMemberships < PUBLISHER_OG_MEMBERSHIP_SCAN_LIMIT
  ) {
    const page = await ctx.db
      .query("publisherMembers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .paginate({
        cursor,
        numItems: Math.min(
          PUBLISHER_OG_MEMBERSHIP_PAGE_SIZE,
          PUBLISHER_OG_MEMBERSHIP_SCAN_LIMIT - scannedMemberships,
        ),
      });
    scannedMemberships += page.page.length;

    for (const membership of page.page) {
      if (affiliations.length >= PUBLISHER_OG_AFFILIATION_LIMIT) break;
      if (membership.publisherId === currentPublisherId) continue;
      const publisher = await ctx.db.get(membership.publisherId);
      if (
        !publisher ||
        publisher.kind !== "org" ||
        publisher.deletedAt ||
        publisher.deactivatedAt
      ) {
        continue;
      }
      const publicPublisher = await toPublicPublisherWithOfficial(ctx, publisher);
      if (!publicPublisher) continue;
      affiliations.push({
        publisher: publicPublisher,
        role: membership.role,
      });
    }

    if (page.isDone || page.page.length === 0) break;
    cursor = page.continueCursor;
  }

  return affiliations;
}

async function toPublicPublisherWithLinkedImage(
  ctx: Pick<QueryCtx, "db">,
  publisher: Doc<"publishers"> | null,
) {
  const item = publisher ? await toPublisherListItem(ctx, publisher) : null;
  if (!item) return null;
  const { stats: _stats, ...publicPublisher } = item;
  return publicPublisher;
}

function comparePublisherListItems(a: PublisherListItem, b: PublisherListItem) {
  const aPublishedCount = a.stats.skills + a.stats.packages;
  const bPublishedCount = b.stats.skills + b.stats.packages;

  return (
    b.stats.downloads - a.stats.downloads ||
    b.stats.stars - a.stats.stars ||
    bPublishedCount - aPublishedCount ||
    a.displayName.localeCompare(b.displayName)
  );
}

function matchesPublisherQuery(publisher: PublisherListItem, queryText: string) {
  if (!queryText) return true;
  const haystack =
    `${publisher.displayName} ${publisher.handle} ${publisher.bio ?? ""}`.toLowerCase();
  return haystack.includes(queryText);
}

function resolvePublisherDisplayName(
  publisher: Pick<Doc<"publishers">, "kind" | "displayName">,
  linkedUser: Pick<Doc<"users">, "displayName" | "name"> | null | undefined,
) {
  if (publisher.kind !== "user") return publisher.displayName;
  return linkedUser?.displayName?.trim() || linkedUser?.name?.trim() || publisher.displayName;
}

function publisherHandlePrefixUpperBound(value: string) {
  return `${value}\uffff`;
}

async function queryActivePublishersByHandlePrefix(
  ctx: Pick<QueryCtx, "db">,
  kind: PublicPublisherKindFilter,
  handlePrefix: string,
) {
  return await ctx.db
    .query("publishers")
    .withIndex("by_active_kind_handle", (q) =>
      q
        .eq("deletedAt", undefined)
        .eq("deactivatedAt", undefined)
        .eq("kind", kind)
        .gte("handle", handlePrefix)
        .lt("handle", publisherHandlePrefixUpperBound(handlePrefix)),
    )
    .take(MAX_PUBLISHER_HANDLE_PREFIX_CANDIDATES);
}

async function collectActivePublisherRowsForListPage(
  ctx: Pick<QueryCtx, "db">,
  args: {
    kindFilter?: PublicPublisherKindFilter;
    queryText?: string;
    browseRows?: Doc<"publishers">[];
  },
) {
  const browseRows =
    args.browseRows ?? (await getActivePublisherRowsByDownloads(ctx, args.kindFilter));
  const normalizedQuery = args.queryText ? normalizePublisherHandle(args.queryText) : undefined;
  if (!normalizedQuery) return browseRows;

  const kinds: PublicPublisherKindFilter[] = args.kindFilter ? [args.kindFilter] : ["user", "org"];
  const [exactMatch, ...prefixMatches] = await Promise.all([
    getPublisherByHandle(ctx, normalizedQuery),
    ...kinds.map((kind) => queryActivePublishersByHandlePrefix(ctx, kind, normalizedQuery)),
  ]);
  const merged = new Map<Id<"publishers">, Doc<"publishers">>();
  for (const publisher of browseRows) {
    merged.set(publisher._id, publisher);
  }
  if (exactMatch && isPublisherActive(exactMatch)) {
    merged.set(exactMatch._id, exactMatch);
  }
  for (const rows of prefixMatches) {
    for (const publisher of rows) {
      merged.set(publisher._id, publisher);
    }
  }
  return [...merged.values()];
}

function getPublisherListCounts(items: PublisherListItem[]): PublisherListCounts {
  const individualCount = items.filter((publisher) => publisher.kind === "user").length;
  const organizationCount = items.filter((publisher) => publisher.kind === "org").length;
  return {
    all: individualCount + organizationCount,
    individuals: individualCount,
    organizations: organizationCount,
  };
}

function getPublisherListSummaryCounts(summaries: PublisherListSummary[]): PublisherListCounts {
  return getPublisherListCounts(summaries.map((summary) => summary.item));
}

async function resolveAvailableUserHandle(
  ctx: Pick<MutationCtx, "db">,
  baseHandle: string,
  excludeUserId?: Id<"users">,
) {
  for (let suffix = 1; suffix <= 50; suffix += 1) {
    const candidate = appendHandleSuffix(baseHandle, suffix);
    if (!PUBLISHER_HANDLE_PATTERN.test(candidate)) continue;
    const existingUser = await getUserByHandle(ctx, candidate);
    if (existingUser && existingUser._id !== excludeUserId) continue;
    const existingPublisher = await getPublisherByHandle(ctx, candidate);
    if (
      existingPublisher &&
      !(existingPublisher.kind === "user" && existingPublisher.linkedUserId === excludeUserId)
    ) {
      continue;
    }
    return candidate;
  }
  throw new ConvexError(`Unable to find an available fallback handle for "@${baseHandle}"`);
}

function deriveLegacyOrgFallbackHandle(orgHandle: string, explicitFallbackHandle?: string) {
  return (
    explicitFallbackHandle ??
    (isReservedOpenClawPublisherHandle(orgHandle) ? "user" : `${orgHandle}-user`)
  );
}

async function migrateLegacyPublisherHandleToOrgWithActor(
  ctx: Pick<MutationCtx, "db">,
  args: {
    actorUserId: Id<"users">;
    handle: string;
    fallbackUserHandle?: string;
    displayName?: string;
  },
) {
  const actor = await requireActiveUserById(ctx, args.actorUserId);
  assertAdmin(actor);

  const orgHandle = validateHandle(args.handle, { allowReservedOpenClawPublisherHandle: true });
  const fallbackBase = validateHandle(
    deriveLegacyOrgFallbackHandle(orgHandle, args.fallbackUserHandle),
  );
  const now = Date.now();

  const handlePublisher = await getPublisherByHandle(ctx, orgHandle);
  const legacyUser =
    (handlePublisher?.linkedUserId ? await ctx.db.get(handlePublisher.linkedUserId) : null) ??
    (await getUserByHandle(ctx, orgHandle));
  if (!legacyUser || legacyUser.deletedAt || legacyUser.deactivatedAt) {
    throw new ConvexError(`Legacy user "@${orgHandle}" not found`);
  }

  const personalPublisher = legacyUser.personalPublisherId
    ? await ctx.db.get(legacyUser.personalPublisherId)
    : await getPersonalPublisherForUser(ctx, legacyUser._id);
  const convertiblePublisher =
    handlePublisher?.kind === "user" && handlePublisher.linkedUserId === legacyUser._id
      ? handlePublisher
      : personalPublisher?.kind === "user" &&
          personalPublisher.linkedUserId === legacyUser._id &&
          personalPublisher.handle === orgHandle
        ? personalPublisher
        : null;

  const fallbackHandle = await resolveAvailableUserHandle(ctx, fallbackBase, legacyUser._id);
  let nextLegacyUser: Doc<"users"> = legacyUser;
  const needsDetachedPersonalPublisher = Boolean(
    convertiblePublisher && legacyUser.personalPublisherId === convertiblePublisher._id,
  );
  if (legacyUser.handle === orgHandle || needsDetachedPersonalPublisher) {
    const userPatch: Partial<Doc<"users">> = {
      updatedAt: now,
    };
    if (legacyUser.handle === orgHandle) {
      userPatch.handle = fallbackHandle;
    }
    if (needsDetachedPersonalPublisher) {
      userPatch.personalPublisherId = undefined;
    }
    await ctx.db.patch(legacyUser._id, userPatch);
    nextLegacyUser = {
      ...legacyUser,
      ...userPatch,
    };
  }

  let orgPublisherId: Id<"publishers">;
  let convertedExistingPublisher = false;
  if (handlePublisher?.kind === "org") {
    orgPublisherId = handlePublisher._id;
    if (args.displayName?.trim() && handlePublisher.displayName !== args.displayName.trim()) {
      await ctx.db.patch(handlePublisher._id, {
        displayName: args.displayName.trim(),
        updatedAt: now,
      });
    }
  } else if (convertiblePublisher) {
    orgPublisherId = convertiblePublisher._id;
    convertedExistingPublisher = true;
    await ctx.db.patch(convertiblePublisher._id, {
      kind: "org",
      handle: orgHandle,
      displayName: args.displayName?.trim() || convertiblePublisher.displayName,
      linkedUserId: undefined,
      trustedPublisher: convertiblePublisher.trustedPublisher ?? legacyUser.trustedPublisher,
      updatedAt: now,
    });
  } else {
    orgPublisherId = await ctx.db.insert("publishers", {
      kind: "org",
      handle: orgHandle,
      displayName: args.displayName?.trim() || legacyUser.displayName?.trim() || orgHandle,
      bio: undefined,
      image: undefined,
      linkedUserId: undefined,
      trustedPublisher: legacyUser.trustedPublisher,
      createdAt: now,
      updatedAt: now,
    });
  }

  const membership = await getPublisherMembership(ctx, orgPublisherId, legacyUser._id);
  if (membership) {
    if (membership.role !== "owner") {
      await ctx.db.patch(membership._id, { role: "owner", updatedAt: now });
    }
  } else {
    await ctx.db.insert("publisherMembers", {
      publisherId: orgPublisherId,
      userId: legacyUser._id,
      role: "owner",
      createdAt: now,
      updatedAt: now,
    });
  }

  const ensuredPersonalPublisher = await ensurePersonalPublisherForUser(ctx, nextLegacyUser, {
    actorUserId: args.actorUserId,
    source: "publisher.legacy_handle.migrate",
  });

  const packages = await ctx.db
    .query("packages")
    .withIndex("by_owner", (q) => q.eq("ownerUserId", legacyUser._id))
    .collect();
  let packagesMigrated = 0;
  for (const pkg of packages) {
    if (pkg.ownerPublisherId === orgPublisherId) continue;
    await ctx.db.patch(pkg._id, {
      ownerPublisherId: orgPublisherId,
      updatedAt: now,
    });
    packagesMigrated += 1;
  }

  await ctx.db.insert("auditLogs", {
    actorUserId: args.actorUserId,
    action: "publisher.legacy_handle.migrate",
    targetType: "publisher",
    targetId: orgPublisherId,
    metadata: {
      handle: orgHandle,
      legacyUserId: legacyUser._id,
      fallbackUserHandle: nextLegacyUser.handle ?? fallbackHandle,
      convertedExistingPublisher,
      packagesMigrated,
      personalPublisherId: ensuredPersonalPublisher?._id ?? null,
    },
    createdAt: now,
  });

  return {
    ok: true as const,
    handle: orgHandle,
    orgPublisherId,
    legacyUserId: legacyUser._id,
    fallbackUserHandle: nextLegacyUser.handle ?? fallbackHandle,
    personalPublisherId: ensuredPersonalPublisher?._id ?? null,
    convertedExistingPublisher,
    packagesMigrated,
  };
}

async function ensureOrgPublisherHandleWithActor(
  ctx: Pick<MutationCtx, "db">,
  args: {
    actorUserId: Id<"users">;
    handle: string;
    fallbackUserHandle?: string;
    displayName?: string;
    trusted?: boolean;
    memberHandle?: string;
    memberRole?: "owner" | "admin" | "publisher";
  },
) {
  const actor = await requireActiveUserById(ctx, args.actorUserId);
  assertAdmin(actor);

  const handle = validateHandle(args.handle, { allowReservedOpenClawPublisherHandle: true });
  const now = Date.now();
  const existingPublisher = await getPublisherByHandle(ctx, handle);
  const existingUser = await getUserByHandle(ctx, handle);
  const ensureMember = async (publisherId: Id<"publishers">) =>
    await ensureOrgPublisherMemberWithActor(ctx, {
      actorUserId: args.actorUserId,
      publisherId,
      memberHandle: args.memberHandle,
      memberRole: args.memberRole,
      now,
    });

  if (existingPublisher?.kind === "org") {
    if (existingPublisher.deletedAt || existingPublisher.deactivatedAt) {
      throw new ConvexError(`Publisher "@${handle}" was deleted and cannot be updated`);
    }
    await ctx.db.patch(existingPublisher._id, {
      displayName: args.displayName?.trim() || existingPublisher.displayName,
      trustedPublisher: args.trusted ?? existingPublisher.trustedPublisher,
      updatedAt: now,
    });
    const member = await ensureMember(existingPublisher._id);
    return {
      ok: true as const,
      publisherId: existingPublisher._id,
      handle,
      created: false,
      migrated: false,
      trusted: args.trusted ?? existingPublisher.trustedPublisher ?? false,
      ...(member ? { member } : {}),
    };
  }

  if (existingPublisher || existingUser) {
    const result = await migrateLegacyPublisherHandleToOrgWithActor(ctx, {
      actorUserId: args.actorUserId,
      handle,
      fallbackUserHandle: args.fallbackUserHandle,
      displayName: args.displayName,
    });
    if (typeof args.trusted === "boolean") {
      await ctx.db.patch(result.orgPublisherId, {
        trustedPublisher: args.trusted,
        updatedAt: now,
      });
    }
    const member = await ensureMember(result.orgPublisherId);
    return {
      ok: true as const,
      publisherId: result.orgPublisherId,
      handle,
      created: false,
      migrated: true,
      trusted: args.trusted ?? existingPublisher?.trustedPublisher ?? false,
      ...(member ? { member } : {}),
    };
  }

  if (!normalizePublisherHandle(args.memberHandle)) {
    throw new ConvexError("memberHandle required when creating org publisher");
  }
  if (!existingPublisher && !existingUser && isReservedOpenClawExtensionHandle(handle)) {
    throw new ConvexError(formatReservedPublicOwnerHandleMessage(handle));
  }

  const publisherId = await ctx.db.insert("publishers", {
    kind: "org",
    handle,
    displayName: args.displayName?.trim() || handle,
    bio: undefined,
    image: undefined,
    linkedUserId: undefined,
    trustedPublisher: args.trusted || undefined,
    createdAt: now,
    updatedAt: now,
  });
  await ctx.db.insert("auditLogs", {
    actorUserId: args.actorUserId,
    action: "publisher.org.ensure",
    targetType: "publisher",
    targetId: publisherId,
    metadata: {
      handle,
      trusted: args.trusted === true,
    },
    createdAt: now,
  });
  const member = await ensureMember(publisherId);
  return {
    ok: true as const,
    publisherId,
    handle,
    created: true,
    migrated: false,
    trusted: args.trusted ?? false,
    ...(member ? { member } : {}),
  };
}

async function ensureOrgPublisherMemberWithActor(
  ctx: Pick<MutationCtx, "db">,
  args: {
    actorUserId: Id<"users">;
    publisherId: Id<"publishers">;
    memberHandle?: string;
    memberRole?: "owner" | "admin" | "publisher";
    now: number;
  },
) {
  const memberHandle = normalizePublisherHandle(args.memberHandle);
  if (!memberHandle) return null;
  const requestedRole = args.memberRole ?? "owner";
  const targetUser = await getActiveUserByHandleOrPersonalPublisher(ctx, memberHandle);
  if (!targetUser) throw new ConvexError(`User "@${memberHandle}" not found`);
  await ensurePersonalPublisherForUser(ctx, targetUser, {
    actorUserId: args.actorUserId,
    source: "publisher.org.ensure.member",
  });
  const existing = await getPublisherMembership(ctx, args.publisherId, targetUser._id);
  const role =
    existing?.role === "owner" && requestedRole !== "owner" ? existing.role : requestedRole;
  if (existing) {
    if (existing.role !== role) {
      await ctx.db.patch(existing._id, { role, updatedAt: args.now });
    }
  } else {
    await ctx.db.insert("publisherMembers", {
      publisherId: args.publisherId,
      userId: targetUser._id,
      role,
      createdAt: args.now,
      updatedAt: args.now,
    });
  }
  await ctx.db.insert("auditLogs", {
    actorUserId: args.actorUserId,
    action: "publisher.member.upsert",
    targetType: "publisher",
    targetId: args.publisherId,
    metadata: {
      memberUserId: targetUser._id,
      memberHandle: targetUser.handle ?? memberHandle,
      role,
      source: "publisher.org.ensure",
    },
    createdAt: args.now,
  });
  return {
    userId: targetUser._id,
    handle: targetUser.handle ?? memberHandle,
    role,
  };
}

function normalizeGitHubProviderAccountId(providerAccountId: string) {
  const normalized = providerAccountId.trim();
  if (!/^\d+$/.test(normalized)) {
    throw new ConvexError("GitHub provider account id must be numeric");
  }
  return normalized;
}

async function getUniqueUserForGitHubProviderAccountId(
  ctx: Pick<MutationCtx, "db">,
  providerAccountId: string,
) {
  const accounts = await ctx.db
    .query("authAccounts")
    .withIndex("providerAndAccountId", (q) =>
      q.eq("provider", "github").eq("providerAccountId", providerAccountId),
    )
    .take(GITHUB_AUTH_ACCOUNT_RECOVERY_MATCH_LIMIT + 1);
  if (accounts.length === 0) {
    throw new ConvexError(`No GitHub auth account found for provider id ${providerAccountId}`);
  }
  if (accounts.length > GITHUB_AUTH_ACCOUNT_RECOVERY_MATCH_LIMIT) {
    throw new ConvexError(
      `Too many GitHub auth accounts match provider id ${providerAccountId}; manual reconciliation required`,
    );
  }

  const userId = accounts[0]?.userId;
  if (!userId || accounts.some((account) => account.userId !== userId)) {
    throw new ConvexError(
      `GitHub provider id ${providerAccountId} maps to multiple ClawHub users; manual reconciliation required`,
    );
  }

  return {
    userId,
    accountCount: accounts.length,
  };
}

async function getPublisherResourceCounts(
  ctx: Pick<MutationCtx, "db">,
  publisherId: Id<"publishers">,
) {
  const [skills, packages, githubSources] = await Promise.all([
    ctx.db
      .query("skills")
      .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", publisherId))
      .take(1),
    ctx.db
      .query("packages")
      .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", publisherId))
      .take(1),
    ctx.db
      .query("githubSkillSources")
      .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", publisherId))
      .take(1),
  ]);
  return {
    skills: skills.length,
    packages: packages.length,
    githubSources: githubSources.length,
    total: skills.length + packages.length + githubSources.length,
  };
}

async function getRecoveryPersonalPublisherForUser(
  ctx: Pick<MutationCtx, "db">,
  user: Doc<"users">,
) {
  if (user.personalPublisherId) {
    const publisher = await ctx.db.get(user.personalPublisherId);
    if (publisher) return publisher;
  }
  return await getPersonalPublisherForUser(ctx, user._id);
}

function getUnexpectedRecoveryOwnerRows(
  table: "skills" | "skillSlugAliases" | "packages" | "packageInspectorWarnings",
  rows: Array<{ _id: string; ownerUserId: Id<"users"> }>,
  previousUserId: Id<"users">,
  nextUserId: Id<"users">,
) {
  return rows
    .filter((row) => row.ownerUserId !== previousUserId && row.ownerUserId !== nextUserId)
    .map((row) => ({ table, id: row._id, ownerUserId: row.ownerUserId }));
}

async function getPersonalPublisherRecoveryOwnerMigrationPlan(
  ctx: MutationCtx,
  publisherId: Id<"publishers">,
  publisherHandle: string,
  previousUserId: Id<"users">,
  nextUserId: Id<"users">,
) {
  const limit = PERSONAL_PUBLISHER_RECOVERY_OWNER_MIGRATION_LIMIT;
  const takeLimit = limit + 1;
  const [skills, skillSlugAliases, packages, packageInspectorWarnings, githubSources] =
    await Promise.all([
      ctx.db
        .query("skills")
        .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", publisherId))
        .take(takeLimit),
      ctx.db
        .query("skillSlugAliases")
        .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", publisherId))
        .take(takeLimit),
      ctx.db
        .query("packages")
        .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", publisherId))
        .take(takeLimit),
      ctx.db
        .query("packageInspectorWarnings")
        .withIndex("by_owner_publisher_created", (q) => q.eq("ownerPublisherId", publisherId))
        .take(takeLimit),
      ctx.db
        .query("githubSkillSources")
        .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", publisherId))
        .take(takeLimit),
    ]);
  const activeHandleReservation = await getLatestActiveReservedHandle(ctx, publisherHandle);
  const overflowTables = [
    skills.length > limit ? "skills" : null,
    skillSlugAliases.length > limit ? "skillSlugAliases" : null,
    packages.length > limit ? "packages" : null,
    packageInspectorWarnings.length > limit ? "packageInspectorWarnings" : null,
    githubSources.length > limit ? "githubSkillSources" : null,
  ].filter((table): table is string => table !== null);
  if (overflowTables.length > 0) {
    throw new ConvexError(
      `Publisher has more than ${limit} rows in ${overflowTables.join(", ")}; use a resumable owner migration before recovery`,
    );
  }

  const unexpectedOwnerRows = [
    ...getUnexpectedRecoveryOwnerRows("skills", skills, previousUserId, nextUserId),
    ...getUnexpectedRecoveryOwnerRows(
      "skillSlugAliases",
      skillSlugAliases,
      previousUserId,
      nextUserId,
    ),
    ...getUnexpectedRecoveryOwnerRows("packages", packages, previousUserId, nextUserId),
    ...getUnexpectedRecoveryOwnerRows(
      "packageInspectorWarnings",
      packageInspectorWarnings,
      previousUserId,
      nextUserId,
    ),
  ];
  if (unexpectedOwnerRows.length > 0) {
    const first = unexpectedOwnerRows[0];
    throw new ConvexError(
      `Publisher resource ${first.table}:${first.id} belongs to another user; manual reconciliation required`,
    );
  }
  for (const pkg of packages) {
    if (pkg.family === "code-plugin" && !pkg.softDeletedAt) {
      // Relinking a personal publisher merges its claims with the destination's legacy namespace.
      await assertPackageRuntimeIdAvailable(ctx, {
        ...pkg,
        ownerUserId: nextUserId,
        ownerPublisherId: undefined,
      });
    }
  }
  if (
    activeHandleReservation &&
    activeHandleReservation.rightfulOwnerUserId !== previousUserId &&
    activeHandleReservation.rightfulOwnerUserId !== nextUserId
  ) {
    throw new ConvexError(
      `Handle reservation ${activeHandleReservation._id} belongs to another user; manual reconciliation required`,
    );
  }

  return {
    limitPerTable: limit,
    skills: skills.filter((row) => row.ownerUserId === previousUserId),
    skillSlugAliases: skillSlugAliases.filter((row) => row.ownerUserId === previousUserId),
    packages: packages.filter((row) => row.ownerUserId === previousUserId),
    packageInspectorWarnings: packageInspectorWarnings.filter(
      (row) => row.ownerUserId === previousUserId,
    ),
    githubSources,
    activeHandleReservation:
      activeHandleReservation?.rightfulOwnerUserId === previousUserId
        ? activeHandleReservation
        : null,
  };
}

async function applyPersonalPublisherRecoveryOwnerMigration(
  ctx: Pick<MutationCtx, "db">,
  plan: Awaited<ReturnType<typeof getPersonalPublisherRecoveryOwnerMigrationPlan>>,
  nextUserId: Id<"users">,
  now: number,
) {
  for (const skill of plan.skills) {
    const previousSkill = { ...skill };
    const nextSkill = { ...skill, ownerUserId: nextUserId, updatedAt: now };
    await ctx.db.patch(skill._id, { ownerUserId: nextUserId, updatedAt: now });
    await adjustUserSkillStatsForSkillChange(ctx, previousSkill, nextSkill);
    await syncSkillSearchDigestForSkill(ctx, nextSkill);
  }
  for (const alias of plan.skillSlugAliases) {
    await ctx.db.patch(alias._id, { ownerUserId: nextUserId, updatedAt: now });
  }
  for (const pkg of plan.packages) {
    const nextPackage = { ...pkg, ownerUserId: nextUserId, updatedAt: now };
    await ctx.db.patch(pkg._id, { ownerUserId: nextUserId, updatedAt: now });
    const owner = await getOwnerPublisher(ctx, {
      ownerPublisherId: nextPackage.ownerPublisherId,
      ownerUserId: nextPackage.ownerUserId,
    });
    await upsertPackageSearchDigest(ctx, {
      ...extractPackageDigestFields(nextPackage),
      ownerHandle: owner?.handle ?? "",
      ownerKind: owner?.kind,
    });
  }
  for (const warning of plan.packageInspectorWarnings) {
    await ctx.db.patch(warning._id, { ownerUserId: nextUserId });
  }
  if (plan.activeHandleReservation) {
    await ctx.db.patch(plan.activeHandleReservation._id, {
      rightfulOwnerUserId: nextUserId,
      updatedAt: now,
    });
  }
}

export const recoverPersonalPublisherInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    publisherHandle: v.string(),
    previousGitHubProviderAccountId: v.string(),
    nextGitHubProviderAccountId: v.string(),
    nextUserHandle: v.optional(v.string()),
    retiredUserHandle: v.optional(v.string()),
    reason: v.string(),
    confirmIdentityVerified: v.boolean(),
    dryRun: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertAdmin(actor);

    const publisherHandle = validateHandle(args.publisherHandle);
    const previousGitHubProviderAccountId = normalizeGitHubProviderAccountId(
      args.previousGitHubProviderAccountId,
    );
    const nextGitHubProviderAccountId = normalizeGitHubProviderAccountId(
      args.nextGitHubProviderAccountId,
    );
    if (previousGitHubProviderAccountId === nextGitHubProviderAccountId) {
      throw new ConvexError("Previous and next GitHub provider ids must differ");
    }

    const reason = args.reason.trim();
    if (!reason) throw new ConvexError("Reason required");
    if (reason.length > 500) throw new ConvexError("Reason too long (max 500 chars)");

    const dryRun = args.dryRun !== false;
    if (!dryRun && !args.confirmIdentityVerified) {
      throw new ConvexError("Identity verification confirmation required before applying recovery");
    }

    const publisher = await getPublisherByHandle(ctx, publisherHandle);
    if (!publisher || publisher.deletedAt || publisher.deactivatedAt) {
      throw new ConvexError(`Publisher "@${publisherHandle}" not found`);
    }
    if (publisher.kind !== "user") {
      throw new ConvexError("Only personal publishers can be recovered through this operation");
    }

    const previousLookup = await getUniqueUserForGitHubProviderAccountId(
      ctx,
      previousGitHubProviderAccountId,
    );
    const nextLookup = await getUniqueUserForGitHubProviderAccountId(
      ctx,
      nextGitHubProviderAccountId,
    );
    if (previousLookup.userId === nextLookup.userId) {
      throw new ConvexError("Previous and next GitHub provider ids resolve to the same user");
    }

    const previousUser = await ctx.db.get(previousLookup.userId);
    const nextUser = await ctx.db.get(nextLookup.userId);
    if (!previousUser || previousUser.deletedAt || previousUser.deactivatedAt) {
      throw new ConvexError("Previous user must exist and be active before publisher recovery");
    }
    if (!nextUser || nextUser.deletedAt || nextUser.deactivatedAt) {
      throw new ConvexError("Next user must exist and be active before publisher recovery");
    }

    const expectedNextHandle = normalizePublisherHandle(args.nextUserHandle);
    if (expectedNextHandle && !publisherHandlesMatch(nextUser.handle, expectedNextHandle)) {
      throw new ConvexError(`Next GitHub provider id does not belong to @${expectedNextHandle}`);
    }

    const publisherOwnedByPrevious = publisher.linkedUserId
      ? publisher.linkedUserId === previousUser._id
      : previousUser.personalPublisherId === publisher._id;
    if (!publisherOwnedByPrevious) {
      throw new ConvexError(
        `Publisher "@${publisherHandle}" is not currently linked to the previous GitHub principal`,
      );
    }

    const userAtRecoveredHandle = await getUserByHandle(ctx, publisher.handle);
    if (
      userAtRecoveredHandle &&
      userAtRecoveredHandle._id !== previousUser._id &&
      userAtRecoveredHandle._id !== nextUser._id
    ) {
      throw new ConvexError(`User handle "@${publisher.handle}" is claimed by another user`);
    }

    const nextPersonalPublisher = await getRecoveryPersonalPublisherForUser(ctx, nextUser);
    const retiredPersonalPublisher =
      nextPersonalPublisher &&
      nextPersonalPublisher._id !== publisher._id &&
      isPublisherActive(nextPersonalPublisher)
        ? nextPersonalPublisher
        : null;
    const retiredPersonalPublisherCounts = retiredPersonalPublisher
      ? await getPublisherResourceCounts(ctx, retiredPersonalPublisher._id)
      : null;
    if (retiredPersonalPublisherCounts && retiredPersonalPublisherCounts.total > 0) {
      throw new ConvexError(
        `Destination user has resources under @${retiredPersonalPublisher?.handle}; transfer or remove them before recovery`,
      );
    }
    const resourceOwnerMigrationPlan = await getPersonalPublisherRecoveryOwnerMigrationPlan(
      ctx,
      publisher._id,
      publisher.handle,
      previousUser._id,
      nextUser._id,
    );
    const resourceOwnerMigration = {
      limitPerTable: resourceOwnerMigrationPlan.limitPerTable,
      skills: resourceOwnerMigrationPlan.skills.length,
      skillSlugAliases: resourceOwnerMigrationPlan.skillSlugAliases.length,
      packages: resourceOwnerMigrationPlan.packages.length,
      packageInspectorWarnings: resourceOwnerMigrationPlan.packageInspectorWarnings.length,
      githubSourcesChecked: resourceOwnerMigrationPlan.githubSources.length,
      handleReservations: resourceOwnerMigrationPlan.activeHandleReservation ? 1 : 0,
    };

    const retiredHandleBase =
      normalizePublisherHandle(args.retiredUserHandle) ?? `${publisher.handle}-recovered`;
    const previousUserHasRecoveredHandle = publisherHandlesMatch(
      previousUser.handle,
      publisher.handle,
    );
    const previousUserRetiredHandle = previousUserHasRecoveredHandle
      ? await resolveAvailableUserHandle(ctx, retiredHandleBase, previousUser._id)
      : undefined;
    const nextPreviousUserHandle = previousUserHasRecoveredHandle
      ? previousUserRetiredHandle
      : (previousUser.handle ?? null);
    const previousUserNeedsPatch =
      previousUser.personalPublisherId === publisher._id || previousUserHasRecoveredHandle;
    const nextUserPreviousHandle = nextUser.handle ?? null;

    if (!dryRun) {
      const now = Date.now();
      if (retiredPersonalPublisher) {
        await ctx.db.patch(retiredPersonalPublisher._id, {
          linkedUserId: undefined,
          deactivatedAt: retiredPersonalPublisher.deactivatedAt ?? now,
          updatedAt: now,
        });
      }

      if (previousUserNeedsPatch) {
        await ctx.db.patch(previousUser._id, {
          ...(previousUserRetiredHandle ? { handle: previousUserRetiredHandle } : {}),
          ...(previousUser.personalPublisherId === publisher._id
            ? { personalPublisherId: undefined }
            : {}),
          updatedAt: now,
        });
      }

      await ctx.db.patch(nextUser._id, {
        handle: publisher.handle,
        personalPublisherId: publisher._id,
        updatedAt: now,
      });
      await ctx.db.patch(publisher._id, {
        linkedUserId: nextUser._id,
        updatedAt: now,
      });
      await applyPersonalPublisherRecoveryOwnerMigration(
        ctx,
        resourceOwnerMigrationPlan,
        nextUser._id,
        now,
      );

      const members = await ctx.db
        .query("publisherMembers")
        .withIndex("by_publisher", (q) => q.eq("publisherId", publisher._id))
        .take(101);
      if (members.length > 100) {
        throw new ConvexError(
          "Too many personal publisher members; manual reconciliation required",
        );
      }

      let ensuredNextOwner = false;
      for (const member of members) {
        if (member.userId === nextUser._id) {
          ensuredNextOwner = true;
          if (member.role !== "owner") {
            await ctx.db.patch(member._id, { role: "owner", updatedAt: now });
          }
        } else {
          await ctx.db.delete(member._id);
        }
      }
      if (!ensuredNextOwner) {
        await ctx.db.insert("publisherMembers", {
          publisherId: publisher._id,
          userId: nextUser._id,
          role: "owner",
          createdAt: now,
          updatedAt: now,
        });
      }

      await ctx.db.insert("auditLogs", {
        actorUserId: actor._id,
        action: "publisher.personal.recover",
        targetType: "publisher",
        targetId: publisher._id,
        metadata: {
          handle: publisher.handle,
          previousUserId: previousUser._id,
          nextUserId: nextUser._id,
          previousGitHubProviderAccountId,
          nextGitHubProviderAccountId,
          reason,
          identityVerified: args.confirmIdentityVerified,
          previousUserPreviousHandle: previousUser.handle ?? null,
          previousUserNextHandle: nextPreviousUserHandle,
          nextUserPreviousHandle,
          nextUserNextHandle: publisher.handle,
          resourceOwnerMigration,
          retiredPersonalPublisher: retiredPersonalPublisher
            ? {
                publisherId: retiredPersonalPublisher._id,
                handle: retiredPersonalPublisher.handle,
              }
            : null,
        },
        createdAt: now,
      });
    }

    return {
      ok: true as const,
      dryRun,
      recovered: !dryRun,
      publisherId: publisher._id,
      handle: publisher.handle,
      previousUser: {
        userId: previousUser._id,
        handle: previousUser.handle ?? null,
        nextHandle: nextPreviousUserHandle,
        githubProviderAccountId: previousGitHubProviderAccountId,
        authAccountCount: previousLookup.accountCount,
      },
      nextUser: {
        userId: nextUser._id,
        handle: nextUser.handle ?? null,
        nextHandle: publisher.handle,
        githubProviderAccountId: nextGitHubProviderAccountId,
        authAccountCount: nextLookup.accountCount,
      },
      retiredPersonalPublisher: retiredPersonalPublisher
        ? {
            publisherId: retiredPersonalPublisher._id,
            handle: retiredPersonalPublisher.handle,
            skills: retiredPersonalPublisherCounts?.skills ?? 0,
            packages: retiredPersonalPublisherCounts?.packages ?? 0,
            githubSources: retiredPersonalPublisherCounts?.githubSources ?? 0,
          }
        : null,
      resourceOwnerMigration,
      identityVerified: args.confirmIdentityVerified,
      reason,
    };
  },
});

async function createOrgPublisherForUser(
  ctx: MutationCtx,
  args: {
    actorUserId: Id<"users">;
    handle: string;
    displayName?: string;
    bio?: string;
  },
) {
  await requireActiveUserById(ctx, args.actorUserId);

  const handle = validateHandle(args.handle);
  const existingPublisher = await getPublisherByHandle(ctx, handle);
  if (existingPublisher) {
    if (existingPublisher.kind === "user") {
      throw new ConvexError(`Handle "@${handle}" is already used by a user or personal publisher`);
    }
    throw new ConvexError(`Publisher "@${handle}" already exists`);
  }
  const existingUser = await getUserByHandle(ctx, handle);
  if (existingUser) {
    throw new ConvexError(`Handle "@${handle}" is already used by a user or personal publisher`);
  }
  if (await isHandleReservedForAnotherUser(ctx, handle, args.actorUserId)) {
    throw new ConvexError(`Handle "@${handle}" is reserved for another user`);
  }
  if (isReservedOpenClawExtensionHandle(handle)) {
    throw new ConvexError(formatReservedPublicOwnerHandleMessage(handle));
  }

  const now = Date.now();
  const publisherId = await ctx.db.insert("publishers", {
    kind: "org",
    handle,
    displayName: args.displayName?.trim() || handle,
    bio: args.bio?.trim() || undefined,
    image: undefined,
    linkedUserId: undefined,
    trustedPublisher: undefined,
    createdAt: now,
    updatedAt: now,
  });
  await ctx.db.insert("publisherMembers", {
    publisherId,
    userId: args.actorUserId,
    role: "owner",
    createdAt: now,
    updatedAt: now,
  });
  await ctx.db.insert("auditLogs", {
    actorUserId: args.actorUserId,
    action: "publisher.org.create",
    targetType: "publisher",
    targetId: publisherId,
    metadata: { handle },
    createdAt: now,
  });

  return {
    ok: true as const,
    publisherId,
    handle,
    created: true as const,
    trusted: false as const,
  };
}

async function inspectPublisherHardDeleteRows(ctx: MutationCtx, publisherId: Id<"publishers">) {
  const sources = await ctx.db
    .query("githubSkillSources")
    .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", publisherId))
    .collect();
  let sourceContents = 0;
  for (const source of sources) {
    const contents = await ctx.db
      .query("githubSkillContents")
      .withIndex("by_github_source", (q) => q.eq("githubSourceId", source._id))
      .collect();
    sourceContents += contents.length;
  }

  const members = await ctx.db
    .query("publisherMembers")
    .withIndex("by_publisher", (q) => q.eq("publisherId", publisherId))
    .collect();

  const invites = (
    await Promise.all(
      (["pending", "accepted", "declined", "revoked"] as const).map((status) =>
        ctx.db
          .query("publisherInvites")
          .withIndex("by_publisher_status_expires", (q) =>
            q.eq("publisherId", publisherId).eq("status", status),
          )
          .collect(),
      ),
    )
  ).flat();

  const official = await ctx.db
    .query("officialPublishers")
    .withIndex("by_publisher", (q) => q.eq("publisherId", publisherId))
    .unique();

  return { sources, sourceContents, members, invites, official };
}

async function hardDeletePublisherRows(ctx: MutationCtx, publisherId: Id<"publishers">) {
  const preview = await inspectPublisherHardDeleteRows(ctx, publisherId);

  for (const source of preview.sources) {
    const contents = await ctx.db
      .query("githubSkillContents")
      .withIndex("by_github_source", (q) => q.eq("githubSourceId", source._id))
      .collect();
    for (const content of contents) await ctx.db.delete(content._id);
    await ctx.scheduler.runAfter(0, internal.githubSkillSources.cleanupDeletedSourceScansInternal, {
      sourceId: source._id,
    });
    await ctx.db.delete(source._id);
  }

  for (const member of preview.members) await ctx.db.delete(member._id);
  for (const invite of preview.invites) await ctx.db.delete(invite._id);

  if (preview.official) await ctx.db.delete(preview.official._id);

  await ctx.db.delete(publisherId);

  return {
    sources: preview.sources.length,
    sourceContents: preview.sourceContents,
    members: preview.members.length,
    invites: preview.invites.length,
    official: Boolean(preview.official),
  };
}

async function deleteOrgPublisherForOwner(
  ctx: MutationCtx,
  args: {
    actorUserId: Id<"users">;
    publisherId: Id<"publishers">;
    deletedAt: number;
    source: "settings" | "account.delete";
  },
) {
  await requireActiveUserById(ctx, args.actorUserId);

  const publisher = await ctx.db.get(args.publisherId);
  if (!publisher || publisher.kind !== "org" || publisher.deletedAt || publisher.deactivatedAt) {
    throw new ConvexError("Publisher not found");
  }

  const membership = await getPublisherMembership(ctx, publisher._id, args.actorUserId);
  if (!membership || membership.role !== "owner") {
    throw new ConvexError("Only org owners can delete an organization");
  }

  await ctx.db.patch(publisher._id, {
    deletedAt: args.deletedAt,
    deactivatedAt: args.deletedAt,
    updatedAt: args.deletedAt,
  });

  const skillsResult = (await ctx.runMutation(
    internal.skills.applyPublisherDeletionToOwnedSkillsBatchInternal,
    {
      ownerPublisherId: publisher._id,
      actorUserId: args.actorUserId,
      deletedAt: args.deletedAt,
      cursor: undefined,
    },
  )) as { hiddenCount?: number; scheduled?: boolean };
  const packagesResult = (await ctx.runMutation(
    internal.packages.applyPublisherDeletionToOwnedPackagesBatchInternal,
    {
      ownerPublisherId: publisher._id,
      actorUserId: args.actorUserId,
      deletedAt: args.deletedAt,
      cursor: undefined,
    },
  )) as { deletedCount?: number; revokedTokenCount?: number; scheduled?: boolean };

  await ctx.db.insert("auditLogs", {
    actorUserId: args.actorUserId,
    action: "publisher.org.delete",
    targetType: "publisher",
    targetId: publisher._id,
    metadata: {
      handle: publisher.handle,
      source: args.source,
      hiddenSkills: skillsResult.hiddenCount ?? 0,
      deletedPackages: packagesResult.deletedCount ?? 0,
      revokedPackageTokens: packagesResult.revokedTokenCount ?? 0,
      scheduled: Boolean(skillsResult.scheduled) || Boolean(packagesResult.scheduled) || undefined,
    },
    createdAt: args.deletedAt,
  });
  const deletedPublisherRows = await hardDeletePublisherRows(ctx, publisher._id);

  return {
    ok: true as const,
    publisherId: publisher._id,
    handle: publisher.handle,
    hiddenSkills: skillsResult.hiddenCount ?? 0,
    deletedPackages: packagesResult.deletedCount ?? 0,
    revokedPackageTokens: packagesResult.revokedTokenCount ?? 0,
    scheduled: Boolean(skillsResult.scheduled) || Boolean(packagesResult.scheduled),
    deletedPublisherRows,
  };
}

export const getByIdInternal = internalQuery({
  args: { publisherId: v.id("publishers") },
  handler: async (ctx, args) => await ctx.db.get(args.publisherId),
});

export const getByHandleInternal = internalQuery({
  args: { handle: v.string() },
  handler: async (ctx, args) => await getPublisherByHandle(ctx, args.handle),
});

export const getMemberRoleInternal = internalQuery({
  args: {
    publisherId: v.id("publishers"),
    userId: v.id("users"),
  },
  handler: async (ctx, args) =>
    (await getPublisherMembership(ctx, args.publisherId, args.userId))?.role ?? null,
});

export const canAccessOwnerScopeInternal = internalQuery({
  args: {
    publisherId: v.id("publishers"),
    userId: v.id("users"),
    allowedPublisherRoles: v.optional(v.array(publisherRoleValidator)),
    legacyOwnerUserId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    const publisher = await ctx.db.get(args.publisherId);
    return await canAccessPublisherOwnerScope(ctx, {
      publisher,
      userId: args.userId,
      allowedPublisherRoles: args.allowedPublisherRoles,
      legacyOwnerUserId: args.legacyOwnerUserId,
    });
  },
});

export const ensurePersonalPublisherInternal = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userId);
    if (!user || user.deletedAt || user.deactivatedAt) return null;
    return await ensurePersonalPublisherForUser(ctx, user, {
      actorUserId: user._id,
      source: "publisher.ensure_personal_internal",
    });
  },
});

export const resolvePublishTargetForUserInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    ownerHandle: v.optional(v.string()),
    minimumRole: v.optional(
      v.union(v.literal("owner"), v.literal("admin"), v.literal("publisher")),
    ),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    const minimumRole = args.minimumRole ?? "publisher";
    const requestedHandle = normalizePublisherHandle(args.ownerHandle);
    const personal = await ensurePersonalPublisherForUser(ctx, actor, {
      actorUserId: actor._id,
      source: "publisher.resolve_target",
    });
    if (!personal) throw new ConvexError("Personal publisher not found");
    if (!requestedHandle) {
      return {
        publisherId: personal._id,
        handle: personal.handle,
        kind: personal.kind,
        linkedUserId: personal.linkedUserId,
      };
    }

    if (personal && requestedHandle === personal.handle) {
      return {
        publisherId: personal._id,
        handle: personal.handle,
        kind: personal.kind,
        linkedUserId: personal.linkedUserId,
      };
    }

    const publisher = await getPublisherByHandle(ctx, requestedHandle);
    if (!publisher || publisher.deletedAt || publisher.deactivatedAt) {
      throw new ConvexError(
        `Publisher "@${requestedHandle}" not found. Create the "@${requestedHandle}" organization on ClawHub or choose a different owner.`,
      );
    }
    if (publisher.kind === "user") {
      if (publisher.linkedUserId !== actor._id) {
        throw new ConvexError(
          `You do not have publish access for "@${requestedHandle}". Ask an owner or admin of "@${requestedHandle}" to add you.`,
        );
      }
      return {
        publisherId: publisher._id,
        handle: publisher.handle,
        kind: publisher.kind,
        linkedUserId: publisher.linkedUserId,
      };
    }
    const membership = await getPublisherMembership(ctx, publisher._id, actor._id);
    if (!membership || !isPublisherRoleAllowed(membership.role, [minimumRole])) {
      throw new ConvexError(
        `You do not have publish access for "@${requestedHandle}". Ask an owner or admin of "@${requestedHandle}" to add you.`,
      );
    }
    return {
      publisherId: publisher._id,
      handle: publisher.handle,
      kind: publisher.kind,
      linkedUserId: publisher.linkedUserId,
    };
  },
});

export const listMine = query({
  args: { includePublishedItems: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const userId = await getOptionalActiveAuthUserId(ctx);
    if (!userId) return [];
    const user = await ctx.db.get(userId);
    if (!user || user.deletedAt || user.deactivatedAt) return [];
    const includePublishedItems = args.includePublishedItems !== false;
    const memberships = await ctx.db
      .query("publisherMembers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    const publishers = await Promise.all(
      memberships.map(async (membership) => {
        const publisher = await ctx.db.get(membership.publisherId);
        if (publisher?.kind === "user") {
          const isLinkedPersonal = publisher.linkedUserId === userId;
          const isLegacyPersonal =
            !publisher.linkedUserId && user.personalPublisherId === publisher._id;
          if (!isLinkedPersonal && !isLegacyPersonal) return null;
        }
        const publicPublisher = publisher
          ? await toPublisherListItem(ctx, publisher, {
              includePublishedItems,
              includeAllPublishedItems: includePublishedItems,
            })
          : null;
        if (!publicPublisher) return null;
        return {
          publisher: {
            ...(includePublishedItems ? publicPublisher : withoutPublishedItems(publicPublisher)),
            imageStorageId: publisher?.imageStorageId,
            githubOrgId: publisher?.githubOrgId,
          },
          role: publisher?.kind === "user" ? "owner" : membership.role,
        };
      }),
    );
    const visiblePublishers = publishers.filter(
      (item): item is NonNullable<(typeof publishers)[number]> => Boolean(item),
    );
    const personalPublisherDoc = await getPersonalPublisherForUserOrFallback(ctx, user);
    const personalPublisher = personalPublisherDoc
      ? await toPublisherListItem(ctx, personalPublisherDoc, {
          includePublishedItems,
          includeAllPublishedItems: includePublishedItems,
        })
      : null;
    if (
      personalPublisher &&
      !visiblePublishers.some((entry) => entry.publisher._id === personalPublisher._id)
    ) {
      visiblePublishers.unshift({
        publisher: {
          ...(includePublishedItems ? personalPublisher : withoutPublishedItems(personalPublisher)),
          imageStorageId: personalPublisherDoc?.imageStorageId,
          githubOrgId: personalPublisherDoc?.githubOrgId,
        },
        role: "owner",
      });
    }
    return visiblePublishers;
  },
});

async function toPublisherDeletionInventory(
  ctx: Pick<QueryCtx, "db">,
  publisher: Doc<"publishers">,
) {
  if (!(await getPublicPublisherVisibility(ctx, publisher))) return null;
  const rows = await getPublisherPublishedRows(ctx, publisher._id, {
    includeUnpublishedPackages: true,
  });
  return {
    handle: publisher.handle,
    // Deletion affects every owned row, including staged and consolidated packages.
    stats: { skills: rows.skills.length, packages: rows.packages.length },
    publishedItems: getPublisherPublishedItems(rows, Number.POSITIVE_INFINITY),
  };
}

export const getDeletionInventory = query({
  args: { publisherId: v.optional(v.id("publishers")) },
  handler: async (ctx, args) => {
    const userId = await getOptionalActiveAuthUserId(ctx);
    if (!userId) return [];
    const user = await ctx.db.get(userId);
    if (!user || user.deletedAt || user.deactivatedAt) return [];

    if (args.publisherId) {
      const publisher = await ctx.db.get(args.publisherId);
      if (!publisher || publisher.kind !== "org") throw new ConvexError("Publisher not found");
      const membership = await getPublisherMembership(ctx, publisher._id, userId);
      if (!membership || membership.role !== "owner") throw new ConvexError("Forbidden");
      const inventory = await toPublisherDeletionInventory(ctx, publisher);
      return inventory ? [inventory] : [];
    }

    const memberships = await ctx.db
      .query("publisherMembers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    const publishersById = new Map<Id<"publishers">, Doc<"publishers">>();
    const personalPublisher = await getPersonalPublisherForUserOrFallback(ctx, user);
    if (personalPublisher) publishersById.set(personalPublisher._id, personalPublisher);
    for (const membership of memberships) {
      if (membership.role !== "owner") continue;
      const publisher = await ctx.db.get(membership.publisherId);
      if (publisher?.kind === "org" && !publisher.deletedAt && !publisher.deactivatedAt) {
        publishersById.set(publisher._id, publisher);
      }
    }

    const inventories = await Promise.all(
      [...publishersById.values()].map((publisher) => toPublisherDeletionInventory(ctx, publisher)),
    );
    return inventories.filter((inventory): inventory is NonNullable<(typeof inventories)[number]> =>
      Boolean(inventory),
    );
  },
});

export const getMyProfileHandle = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getOptionalActiveAuthUserId(ctx);
    if (!userId) return null;
    const user = await ctx.db.get(userId);
    if (!user || user.deletedAt || user.deactivatedAt) return null;

    const getVisiblePersonalPublisher = async (
      publisher: Doc<"publishers"> | null,
    ): Promise<Doc<"publishers"> | null> => {
      const isPersonalPublisher =
        publisher?.kind === "user" &&
        (publisher.linkedUserId === userId ||
          (!publisher.linkedUserId && user.personalPublisherId === publisher._id));
      if (!isPersonalPublisher) return null;

      const visible = await getPublicPublisherVisibility(ctx, publisher);
      return visible?.linkedUser?._id === userId ? publisher : null;
    };

    let publisher = await getVisiblePersonalPublisher(
      user.personalPublisherId ? await ctx.db.get(user.personalPublisherId) : null,
    );
    if (!publisher) {
      publisher = await getVisiblePersonalPublisher(await getPersonalPublisherForUser(ctx, userId));
    }
    return publisher?.handle ?? null;
  },
});

export const getByHandle = query({
  args: { handle: v.string() },
  handler: async (ctx, args) =>
    await toPublicPublisherWithLinkedImage(ctx, await getPublisherByHandle(ctx, args.handle)),
});

async function getPublicProfile(ctx: QueryCtx, handle: string, mode: "profile" | "og") {
  const visibility = await getPublicPublisherVisibility(
    ctx,
    await getPublisherByHandle(ctx, handle),
  );
  if (!visibility) return null;
  const { publisher, linkedUser } = visibility;
  const publicPublisher = await toPublicPublisherWithOfficial(ctx, publisher);
  if (!publicPublisher) return null;
  const [stats, affiliations] = await Promise.all([
    getPublicProfileStats(ctx, publisher._id),
    linkedUser
      ? (mode === "og" ? getUserPublisherOgAffiliations : getUserPublisherAffiliations)(
          ctx,
          linkedUser._id,
          publisher._id,
        )
      : [],
  ]);
  return {
    ...publicPublisher,
    displayName: resolvePublisherDisplayName(publisher, linkedUser),
    image: publicPublisher.image ?? linkedUser?.image,
    bio: publicPublisher.bio ?? linkedUser?.bio,
    stats,
    affiliations,
  };
}

export const getProfileByHandle = query({
  args: { handle: v.string() },
  handler: (ctx, { handle }) => getPublicProfile(ctx, handle, "profile"),
});

export const getHomePublisherSummaries = query({
  args: { handles: v.array(v.string()) },
  handler: async (ctx, args) => {
    if (args.handles.length > MAX_HOME_PUBLISHER_SUMMARIES) {
      throw new ConvexError(`Expected at most ${MAX_HOME_PUBLISHER_SUMMARIES} publisher handles`);
    }

    const handles = [
      ...new Set(
        args.handles
          .map((handle) => normalizePublisherHandle(handle))
          .filter((handle): handle is string => Boolean(handle)),
      ),
    ];
    const summaries = await Promise.all(
      handles.map(async (handle) =>
        toHomePublisherSummary(ctx, await getPublisherByHandle(ctx, handle)),
      ),
    );
    return summaries.filter((summary): summary is NonNullable<typeof summary> => Boolean(summary));
  },
});

export const getHomeOfficialCreatorSummariesPageInternal = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("officialPublishers")
      .withIndex("by_created", (q) => q)
      .paginate({ cursor: args.cursor, numItems: HOME_OFFICIAL_CREATOR_PAGE_SIZE });
    const summaries = (
      await Promise.all(
        page.page.map(async (row) =>
          toHomePublisherSummary(ctx, await ctx.db.get(row.publisherId)),
        ),
      )
    ).filter(
      (summary): summary is NonNullable<Awaited<ReturnType<typeof toHomePublisherSummary>>> =>
        Boolean(
          summary && summary.kind === "org" && summary.stats.skills + summary.stats.packages > 0,
        ),
    );

    return {
      summaries,
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});

export const getHomeOfficialCreatorSummaries: ReturnType<typeof action> = action({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const limit = clampInt(
      args.limit ?? MAX_HOME_OFFICIAL_CREATOR_SUMMARIES,
      1,
      MAX_HOME_OFFICIAL_CREATOR_SUMMARIES,
    );
    const summaries: Array<NonNullable<Awaited<ReturnType<typeof toHomePublisherSummary>>>> = [];
    let cursor: string | null = null;
    let scanned = 0;

    while (scanned < MAX_OFFICIAL_PUBLISHER_COUNT) {
      const page: {
        summaries: Array<NonNullable<Awaited<ReturnType<typeof toHomePublisherSummary>>>>;
        continueCursor: string;
        isDone: boolean;
      } = await ctx.runQuery(internal.publishers.getHomeOfficialCreatorSummariesPageInternal, {
        cursor,
      });
      summaries.push(...page.summaries);
      scanned += HOME_OFFICIAL_CREATOR_PAGE_SIZE;
      if (page.isDone || page.continueCursor === cursor) break;
      if (scanned >= MAX_OFFICIAL_PUBLISHER_COUNT) {
        throw new ConvexError("Official publisher limit exceeded");
      }
      cursor = page.continueCursor;
    }

    return summaries
      .sort(
        (left, right) =>
          right.stats.installs - left.stats.installs || left.handle.localeCompare(right.handle),
      )
      .slice(0, limit);
  },
});

export const getOgMetaByHandle = query({
  args: { handle: v.string() },
  handler: (ctx, { handle }) => getPublicProfile(ctx, handle, "og"),
});

export const listStarredPage = query({
  args: {
    handle: v.string(),
    sort: v.optional(v.union(v.literal("installs"), v.literal("recent"), v.literal("downloads"))),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const publisher = await getPublisherByHandle(ctx, args.handle);
    const visible = await getPublicPublisherVisibility(ctx, publisher);
    if (!visible?.linkedUser || visible.publisher.kind !== "user") {
      return { page: [], continueCursor: "", isDone: true };
    }

    const linkedUserId = visible.linkedUser._id;
    const numItems = clampInt(args.paginationOpts.numItems, 1, 24);
    const offset = args.paginationOpts.cursor ? Number(args.paginationOpts.cursor) : 0;
    const safeOffset = Number.isFinite(offset) && offset > 0 ? Math.trunc(offset) : 0;
    const starRows = await ctx.db
      .query("stars")
      .withIndex("by_user", (q) => q.eq("userId", linkedUserId))
      .order("desc")
      .collect();

    const items = (
      await Promise.all(
        starRows.map(async (star): Promise<PublisherCatalogItem | null> => {
          const skill = await ctx.db.get(star.skillId);
          if (!skill || !(await isPublicSkillWithSource(ctx, skill))) return null;
          const ownerPublisher = skill.ownerPublisherId
            ? await ctx.db.get(skill.ownerPublisherId)
            : null;
          const ownerHandle =
            ownerPublisher && !ownerPublisher.deletedAt && !ownerPublisher.deactivatedAt
              ? ownerPublisher.handle
              : String(skill.ownerUserId);
          const official = await isOfficialPublisher(ctx, ownerPublisher);
          return {
            _id: skill._id,
            kind: "skill" as const,
            displayName: skill.displayName,
            summary: skill.summary ?? null,
            categories: skill.categories,
            inferredCategories: skill.inferredCategories,
            latestVersionId: skill.latestVersionId,
            inferredFromVersionId: skill.inferredFromVersionId,
            icon: skill.icon ?? null,
            href: `/${encodeURIComponent(ownerHandle)}/${encodeURIComponent(skill.slug)}`,
            installs: readCanonicalStat(skill, "installsAllTime"),
            downloads: readPublicDownloads(skill),
            stars: readCanonicalStat(skill, "stars"),
            ...catalogOfficialFields(
              Boolean(skill.badges?.official),
              ownerPublisher?.kind,
              official,
            ),
            updatedAt: skill.updatedAt,
          };
        }),
      )
    )
      .filter((item): item is PublisherCatalogItem => Boolean(item))
      .sort(comparePublisherCatalogItems(normalizePublisherCatalogSort(args.sort)));
    const nextOffset = safeOffset + numItems;
    const page = items.slice(safeOffset, nextOffset);

    return {
      page,
      continueCursor: nextOffset < items.length ? String(nextOffset) : "",
      isDone: nextOffset >= items.length,
    };
  },
});

// Each pending update may require two near-limit version manifests in addition to the skill rows.
const PUBLISHER_SKILL_FALLBACKS_PER_TRANSACTION = 5;
const PUBLISHER_SKILL_SCAN_BYTES = 2 * 1024 * 1024;

type PublisherSkillPosition = { updatedAt: number; creationTime: number; id: string };

function skillPosition(skill: Doc<"skills">): PublisherSkillPosition {
  return { updatedAt: skill.updatedAt, creationTime: skill._creationTime, id: skill._id };
}

/** The profile and HTTP API read the same owner index and apply the same public filter. */
async function readPublicPublisherSkillPage(
  ctx: QueryCtx,
  publisherId: Id<"publishers">,
  index: "by_owner_publisher_active_updated" | "by_owner_publisher_active_downloads",
  opts: PaginationOptions,
  apiAfter?: PublisherSkillPosition | null,
) {
  const indexed = stream(ctx.db, schema)
    .query("skills")
    .withIndex(index, (q) => q.eq("ownerPublisherId", publisherId).eq("softDeletedAt", undefined))
    .order("desc");
  // Keep native reactive pagination (including split/end cursors) for the site.
  // The HTTP pager instead resumes at a public, updated-sort index position.
  const pageQuery =
    apiAfter === undefined
      ? indexed.inner()
      : apiAfter === null
        ? indexed
        : indexed.narrow({
            lowerBound: [],
            lowerBoundInclusive: true,
            upperBound: [
              publisherId,
              undefined,
              apiAfter.updatedAt,
              apiAfter.creationTime,
              apiAfter.id,
            ],
            upperBoundInclusive: false,
          });
  // Let Convex issue the native continuation/split cursors. A client-supplied
  // endCursor overrides numItems, so also bound the rows and bytes read.
  const result = await pageQuery.paginate(
    apiAfter === undefined
      ? {
          ...opts,
          numItems: Math.min(opts.numItems, PUBLISHER_SKILL_FALLBACKS_PER_TRANSACTION),
          maximumRowsRead: Math.min(
            opts.maximumRowsRead ?? Infinity,
            PUBLISHER_SKILL_FALLBACKS_PER_TRANSACTION,
          ),
          maximumBytesRead: Math.min(opts.maximumBytesRead ?? Infinity, PUBLISHER_SKILL_SCAN_BYTES),
        }
      : opts,
  );
  // The HTTP index scan is byte-bounded, but resolving one pending update can
  // read two additional near-limit version manifests. Keep at most five such
  // resolutions per transaction without shrinking ordinary public/hidden scans.
  let pending = 0;
  const cutoff =
    apiAfter === undefined
      ? -1
      : result.page.findIndex(
          (skill) =>
            isPublicSkillDoc(skill) &&
            isHostedSkillPendingPublicReview(skill) &&
            ++pending > PUBLISHER_SKILL_FALLBACKS_PER_TRANSACTION,
        );
  const rows = cutoff === -1 ? result.page : result.page.slice(0, cutoff);
  const last = rows.at(-1);
  return {
    result: { ...result, page: await publicPublishedSkills(ctx, rows) },
    scanAfter: (cutoff !== -1 || !result.isDone) && last ? skillPosition(last) : null,
  };
}

export const listPublicSkillBatchInternal = internalQuery({
  args: {
    handle: v.string(),
    after: v.union(
      v.null(),
      v.object({ updatedAt: v.number(), creationTime: v.number(), id: v.string() }),
    ),
    numItems: v.number(),
  },
  handler: async (ctx, args) => {
    const visible = await getPublicPublisherVisibility(
      ctx,
      await getPublisherByHandle(ctx, args.handle),
    );
    if (!visible) return { skills: [], scanAfter: null };
    const { result, scanAfter } = await readPublicPublisherSkillPage(
      ctx,
      visible.publisher._id,
      "by_owner_publisher_active_updated",
      {
        cursor: null,
        numItems: clampInt(args.numItems, 32, 128),
        maximumBytesRead: PUBLISHER_SKILL_SCAN_BYTES,
      },
      args.after,
    );
    return { skills: result.page.map((skill) => toPublicSkill(skill)!), scanAfter };
  },
});

export const listPublishedPage = query({
  args: {
    handle: v.string(),
    kind: v.optional(v.union(v.literal("skill"), v.literal("plugin"), v.literal("template"))),
    sort: v.optional(v.union(v.literal("installs"), v.literal("recent"), v.literal("downloads"))),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const publisher = await getPublisherByHandle(ctx, args.handle);
    const visible = await getPublicPublisherVisibility(ctx, publisher);
    if (!visible) {
      return { page: [], continueCursor: "", isDone: true };
    }
    const visiblePublisher = visible.publisher;

    const paginationOpts = {
      ...args.paginationOpts,
      numItems: clampInt(args.paginationOpts.numItems, 1, 24),
    };
    const sort = normalizePublisherCatalogSort(args.sort);
    const publisherOfficial = await isOfficialPublisher(ctx, visiblePublisher);

    if (!args.kind) {
      const offset = args.paginationOpts.cursor ? Number(args.paginationOpts.cursor) : 0;
      const safeOffset = Number.isFinite(offset) && offset > 0 ? Math.trunc(offset) : 0;
      const items = getPublisherCatalogItems(
        visiblePublisher,
        withPublicCatalogPackages(await getPublisherPublishedRows(ctx, visiblePublisher._id)),
        publisherOfficial,
        sort,
      );
      const nextOffset = safeOffset + paginationOpts.numItems;
      return {
        page: await withLiveTemplateCategoryMetadata(
          ctx,
          visiblePublisher,
          items.slice(safeOffset, nextOffset),
        ),
        continueCursor: nextOffset < items.length ? String(nextOffset) : "",
        isDone: nextOffset >= items.length,
      };
    }

    const index =
      sort === "recent"
        ? "by_owner_publisher_active_updated"
        : "by_owner_publisher_active_downloads";

    if (args.kind === "skill") {
      const catalogItem = (skill: Doc<"skills">) => {
        const item = toPublisherSkillCatalogItem(visiblePublisher, skill, publisherOfficial);
        // Returned rows have already resolved pending hosted updates against their public fallback.
        // A hosted shell with no latest release can still appear in a profile, but cannot rank.
        if (
          !shouldExcludeSkillFromPublicBrowse(skill) &&
          (skill.installKind === "github" || skill.latestVersionId)
        ) {
          item.publicCategoryListing = true;
        }
        return item;
      };
      const cursorState = parsePublisherPageCursor(paginationOpts.cursor);
      let cursorMode: PublisherPageCursorMode = cursorState.mode ?? "indexed";
      if (sort === "downloads" && cursorState.mode === null) {
        // Legacy rows can lack the indexed field while retaining canonical nested downloads.
        const legacySkill = await ctx.db
          .query("skills")
          .withIndex("by_owner_publisher_active_downloads", (q) =>
            q
              .eq("ownerPublisherId", visiblePublisher._id)
              .eq("softDeletedAt", undefined)
              .eq("statsDownloads", undefined),
          )
          .first();
        if (legacySkill) cursorMode = "legacy";
      }

      if (cursorMode !== "indexed") {
        const skills = await filterPublicSkillsWithSource(
          ctx,
          await ctx.db
            .query("skills")
            .withIndex("by_owner_publisher_active_updated", (q) =>
              q.eq("ownerPublisherId", visiblePublisher._id).eq("softDeletedAt", undefined),
            )
            .collect(),
        );
        const compareItems = comparePublisherCatalogItems(sort);
        const ordered =
          cursorMode === "preindex"
            ? skills
                .map((skill) => ({ skill, item: catalogItem(skill) }))
                .sort((a, b) => compareItems(a.item, b.item))
                .map(({ skill }) => skill)
            : skills.sort(
                comparePublisherIndexOrder(sort, (skill) => readCanonicalStat(skill, "downloads")),
              );
        // Legacy offsets refer to the original catalog order. Slice that order
        // before checking versions so the rest of the publisher costs no manifest reads.
        const page = paginatePublisherItems(
          ordered,
          {
            cursor: cursorState.cursor,
            numItems: Math.min(paginationOpts.numItems, PUBLISHER_SKILL_FALLBACKS_PER_TRANSACTION),
          },
          cursorMode,
        );
        return { ...page, page: (await publicPublishedSkills(ctx, page.page)).map(catalogItem) };
      }

      const { result } = await readPublicPublisherSkillPage(ctx, visiblePublisher._id, index, {
        ...paginationOpts,
        cursor: cursorState.cursor,
        endCursor: decodeIndexedPublisherEndCursor(paginationOpts.endCursor),
      });
      return {
        ...encodeIndexedPublisherPage(result),
        page: result.page.map(catalogItem),
      };
    }

    // Templates are stored as packages, but the profile lists them on their own tab.
    const wantsTemplates = args.kind === "template";
    const cursorState = parsePublisherPageCursor(paginationOpts.cursor);
    if (cursorState.mode === "legacy" || cursorState.mode === "preindex") {
      const packages = (
        await ctx.db
          .query("packages")
          .withIndex("by_owner_publisher_active_updated", (q) =>
            q.eq("ownerPublisherId", visiblePublisher._id).eq("softDeletedAt", undefined),
          )
          .collect()
      )
        .filter(isPublicPublisherCatalogPackage)
        .filter((pkg) => (pkg.family === "claw") === wantsTemplates);
      const items =
        cursorState.mode === "preindex"
          ? packages
              .map((pkg) => toPublisherPackageCatalogItem(visiblePublisher, pkg, publisherOfficial))
              .sort(comparePublisherCatalogItems(sort))
          : packages
              .sort(comparePublisherIndexOrder(sort, (pkg) => pkg.stats.downloads))
              .map((pkg) =>
                toPublisherPackageCatalogItem(visiblePublisher, pkg, publisherOfficial),
              );
      const result = paginatePublisherItems(
        items,
        { cursor: cursorState.cursor, numItems: paginationOpts.numItems },
        cursorState.mode,
      );
      return {
        ...result,
        page: await withLiveTemplateCategoryMetadata(ctx, visiblePublisher, result.page),
      };
    }

    const result = await ctx.db
      .query("packages")
      .withIndex(index, (q) =>
        q.eq("ownerPublisherId", visiblePublisher._id).eq("softDeletedAt", undefined),
      )
      .order("desc")
      // Filter inside the scan so aliases and packages of the other family do
      // not consume page slots. The index already scopes it to this publisher.
      .filter((q) =>
        q.and(
          q.eq(q.field("consolidatedInto"), undefined),
          q.neq(q.field("channel"), "private"),
          // The only persisted package scan status blocked by public browse is malicious.
          // Keep the canonical predicate below as the final authority before projection.
          q.neq(q.field("scanStatus"), "malicious"),
          wantsTemplates ? q.eq(q.field("family"), "claw") : q.neq(q.field("family"), "claw"),
        ),
      )
      .paginate({
        ...paginationOpts,
        numItems: wantsTemplates
          ? Math.min(paginationOpts.numItems, MAX_PROFILE_TEMPLATE_RELEASE_CHECKS)
          : paginationOpts.numItems,
        maximumRowsRead: Math.min(paginationOpts.maximumRowsRead ?? Infinity, 128),
        maximumBytesRead: Math.min(paginationOpts.maximumBytesRead ?? Infinity, 2 * 1024 * 1024),
        cursor: cursorState.cursor,
        endCursor: decodeIndexedPublisherEndCursor(paginationOpts.endCursor),
      });
    return {
      ...encodeIndexedPublisherPage(result),
      page: await withLiveTemplateCategoryMetadata(
        ctx,
        visiblePublisher,
        result.page
          .filter(isPublicPublisherCatalogPackage)
          .map((pkg) => toPublisherPackageCatalogItem(visiblePublisher, pkg, publisherOfficial)),
        result.page,
      ),
    };
  },
});

export const getPublishedDisplayManifest = query({
  args: {
    handle: v.string(),
    kind: v.optional(v.union(v.literal("skill"), v.literal("plugin"))),
    sort: v.optional(v.union(v.literal("installs"), v.literal("recent"), v.literal("downloads"))),
  },
  handler: async (ctx, args): Promise<GitHubSkillCatalogDisplay | null> => {
    if (args.kind === "plugin") return null;

    const publisher = await getPublisherByHandle(ctx, args.handle);
    const visible = await getPublicPublisherVisibility(ctx, publisher);
    if (!visible) return null;
    const visiblePublisher = visible.publisher;

    const sources = await ctx.db
      .query("githubSkillSources")
      .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", visiblePublisher._id))
      .collect();
    if (!sources.some(hasRenderableDisplayManifest)) return null;

    // A mixed catalog cannot use a skill manifest. A private or unreleased
    // package does not disqualify it, and the Skills tab needs no package reads.
    if (!args.kind) {
      const packages = ctx.db
        .query("packages")
        .withIndex("by_owner_publisher_active_updated", (q) =>
          q.eq("ownerPublisherId", visiblePublisher._id).eq("softDeletedAt", undefined),
        );
      for await (const pkg of packages) {
        if (isPublicPublisherCatalogPackage(pkg)) return null;
      }
    }

    // A manifest includes every public skill, even when it is not named by any
    // group. Taking a fixed prefix would silently truncate the Other skills section.
    const skills = await ctx.db
      .query("skills")
      .withIndex("by_owner_publisher_active_updated", (q) =>
        q.eq("ownerPublisherId", visiblePublisher._id).eq("softDeletedAt", undefined),
      )
      .collect();

    const sourceById = new Map(sources.map((source) => [String(source._id), source]));
    const items = getPublisherCatalogItems(
      visiblePublisher,
      { skills: await filterPublicSkillsWithSource(ctx, skills), packages: [] },
      await isOfficialPublisher(ctx, visiblePublisher),
      normalizePublisherCatalogSort(args.sort),
    ).map((item) => toGitHubSkillCatalogItem(item, sourceById));

    return buildGitHubSkillCatalogDisplay({
      sources: sources.map(toGitHubSkillCatalogSource),
      items,
    });
  },
});

export const listPublic = query({
  args: {
    limit: v.optional(v.number()),
    kind: v.optional(v.union(v.literal("user"), v.literal("org"))),
  },
  handler: async (ctx, args) => {
    const limit = clampInt(
      args.limit ?? MAX_PUBLIC_PUBLISHER_LIST_LIMIT,
      1,
      MAX_PUBLIC_PUBLISHER_LIST_LIMIT,
    );
    const kindFilter = args.kind as PublicPublisherKindFilter | undefined;
    const activeRows = await ctx.db
      .query("publishers")
      .withIndex("by_active_total_downloads", (q) =>
        q.eq("deletedAt", undefined).eq("deactivatedAt", undefined),
      )
      .order("desc")
      .collect();
    const publisherItems = (
      await Promise.all(
        activeRows.map((publisher) =>
          toPublisherListItem(ctx, publisher, { includePublishedItems: true }),
        ),
      )
    )
      .filter((item): item is PublisherListItem => Boolean(item))
      .filter((item) => item.stats.skills + item.stats.packages > 0);
    const activePublishers = publisherItems.filter((publisher) => {
      if (!kindFilter) return true;
      return publisher.kind === kindFilter;
    });
    const items = activePublishers.sort(comparePublisherListItems).slice(0, limit);

    return {
      items,
      total: activePublishers.length,
      counts: {
        all: publisherItems.length,
        individuals: publisherItems.filter((publisher) => publisher.kind === "user").length,
        organizations: publisherItems.filter((publisher) => publisher.kind === "org").length,
      },
      limit,
    };
  },
});

export const listOfficialOrganizations = query({
  args: {},
  handler: async (ctx) => {
    // The staff-curated membership table is bounded on write. Read the whole set
    // rather than truncating it or scanning all publishers for membership.
    const members = await ctx.db.query("officialPublishers").collect();
    const publisherIds = [...new Set(members.map((member) => member.publisherId))];
    const publishers = await Promise.all(publisherIds.map((id) => ctx.db.get(id)));
    const summaries = await getVisiblePublisherListSummaries(
      ctx,
      publishers.filter((publisher): publisher is Doc<"publishers"> => publisher?.kind === "org"),
      { includeEmptyPublishers: true },
    );
    return summaries
      .sort((a, b) => comparePublisherListItems(a.item, b.item))
      .map(({ item: { _id, kind, handle, displayName, bio, image, stats } }) => ({
        _id,
        kind,
        handle,
        displayName,
        bio,
        image,
        stats: { skills: stats.skills, packages: stats.packages, downloads: stats.downloads },
      }));
  },
});

export const listPublicPage = query({
  args: {
    kind: v.optional(v.union(v.literal("user"), v.literal("org"))),
    official: v.optional(v.boolean()),
    query: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const kindFilter = args.kind as PublicPublisherKindFilter | undefined;
    const numItems = clampInt(args.paginationOpts.numItems, 1, 50);
    const queryText = args.query?.trim();
    const offset = args.paginationOpts.cursor ? Number(args.paginationOpts.cursor) : 0;
    const safeOffset = Number.isFinite(offset) && offset > 0 ? Math.trunc(offset) : 0;
    const members =
      queryText || args.official
        ? await ctx.db
            .query("officialPublishers")
            .withIndex("by_created", (q) => q)
            .take(MAX_OFFICIAL_PUBLISHER_COUNT)
        : [];
    const officialIds = new Set(members.map((row) => row.publisherId));
    const browseRows = args.official
      ? []
      : await getActivePublisherRowsByDownloads(ctx, kindFilter);
    const known = new Set(browseRows.map((publisher) => publisher._id));
    const officialRows = (
      await Promise.all([...officialIds].filter((id) => !known.has(id)).map((id) => ctx.db.get(id)))
    ).filter((publisher): publisher is Doc<"publishers"> =>
      Boolean(publisher && isPublisherActive(publisher)),
    );
    browseRows.push(
      ...officialRows.filter((publisher) => !kindFilter || publisher.kind === kindFilter),
    );
    const activeRows =
      queryText && !args.official
        ? await collectActivePublisherRowsForListPage(ctx, {
            kindFilter,
            queryText,
            browseRows,
          })
        : browseRows;
    const includeEmptyPublishers = Boolean(queryText);
    const publisherSummaries = await getVisiblePublisherListSummaries(ctx, activeRows, {
      includeEmptyPublishers,
    });
    const needle = queryText?.toLowerCase() ?? "";
    const itemSummaries = publisherSummaries
      .flatMap((summary) => {
        const { item, publisher } = summary;
        if (kindFilter && item.kind !== kindFilter) return [];
        const official = Boolean(queryText) && officialIds.has(publisher._id);
        const handleMatch = official && officialBrandMatch(needle, item.handle);
        const nameMatch = official && officialBrandMatch(needle, item.displayName);
        if (!handleMatch && !nameMatch && !matchesPublisherQuery(item, needle)) return [];
        const brandPriority =
          handleMatch === "exact"
            ? 4
            : nameMatch === "exact"
              ? 3
              : handleMatch
                ? 2
                : nameMatch
                  ? 1
                  : 0;
        return [{ ...summary, official, brandPriority }];
      })
      .sort(
        (a, b) =>
          Number(b.official) - Number(a.official) ||
          b.brandPriority - a.brandPriority ||
          comparePublisherListItems(a.item, b.item),
      );
    const globalPublisherSummaries = kindFilter
      ? args.official
        ? await getVisiblePublisherListSummaries(ctx, officialRows)
        : await getVisiblePublisherListSummaries(ctx, await getActivePublisherRowsByDownloads(ctx))
      : publisherSummaries;
    const globalCounts = getPublisherListSummaryCounts(globalPublisherSummaries);
    const counts = queryText ? getPublisherListSummaryCounts(itemSummaries) : globalCounts;
    const nextOffset = safeOffset + numItems;
    const page = await hydratePublisherListSummaries(
      ctx,
      itemSummaries.slice(safeOffset, nextOffset),
      { includeEmptyPublishers },
    );

    return {
      page,
      counts,
      globalCounts,
      continueCursor: nextOffset < itemSummaries.length ? String(nextOffset) : "",
      isDone: nextOffset >= itemSummaries.length,
    };
  },
});

export const listMembers = query({
  args: { publisherHandle: v.string() },
  handler: async (ctx, args) => {
    const publisher = await getPublisherByHandle(ctx, args.publisherHandle);
    const visible = await getPublicPublisherVisibility(ctx, publisher);
    if (!visible) return null;
    const memberships = await ctx.db
      .query("publisherMembers")
      .withIndex("by_publisher", (q) => q.eq("publisherId", visible.publisher._id))
      .collect();
    const items = await Promise.all(
      memberships.map(async (membership) => {
        const user = await ctx.db.get(membership.userId);
        if (!user || user.deletedAt || user.deactivatedAt) return null;
        const memberPublisher = await getPersonalPublisherForUser(ctx, user._id);
        return {
          role: membership.role,
          user: {
            _id: user._id,
            handle: user.handle ?? null,
            personalPublisherHandle: memberPublisher?.handle ?? null,
            displayName: user.displayName ?? user.name ?? null,
            image: user.image ?? null,
            official: await isOfficialPublisher(ctx, memberPublisher),
          },
        };
      }),
    );
    return {
      publisher: await toPublicPublisherWithOfficial(ctx, visible.publisher),
      members: items.filter((item): item is NonNullable<typeof item> => Boolean(item)),
    };
  },
});

export const listInvitesForPublisher = query({
  args: { publisherId: v.id("publishers") },
  handler: async (ctx, args) => {
    const { userId } = await requireUser(ctx);
    await requireOrgMembershipManager(ctx, args.publisherId, userId);
    const now = Date.now();
    const invites = await ctx.db
      .query("publisherInvites")
      .withIndex("by_publisher_status_expires", (q) =>
        q.eq("publisherId", args.publisherId).eq("status", "pending").gte("expiresAt", now),
      )
      .take(MAX_PENDING_PUBLISHER_INVITES);
    const hydrated = await Promise.all(
      invites.map((invite) => hydratePublisherInvite(ctx, invite)),
    );
    return hydrated.filter((invite) => invite !== null);
  },
});

export const listMyInvites = query({
  args: {},
  handler: async (ctx) => {
    const { user, userId } = await requireUser(ctx);
    const now = Date.now();
    const inviteById = new Map<Id<"publisherInvites">, Doc<"publisherInvites">>();
    const targetHandles = new Set<string>();
    const userHandle = normalizePublisherHandle(user.handle);
    if (userHandle) targetHandles.add(userHandle);
    const personalPublisher = await getPersonalPublisherForUser(ctx, userId);
    const personalHandle = normalizePublisherHandle(personalPublisher?.handle);
    if (personalHandle) targetHandles.add(personalHandle);

    for (const targetHandle of targetHandles) {
      const invites = await ctx.db
        .query("publisherInvites")
        .withIndex("by_target_handle_status_expires", (q) =>
          q.eq("targetHandle", targetHandle).eq("status", "pending").gte("expiresAt", now),
        )
        .take(MAX_PENDING_PUBLISHER_INVITES);
      for (const invite of invites) {
        if (invite.targetUserId && invite.targetUserId !== userId) continue;
        inviteById.set(invite._id, invite);
      }
    }

    const directInvites = await ctx.db
      .query("publisherInvites")
      .withIndex("by_target_user_status_expires", (q) =>
        q.eq("targetUserId", userId).eq("status", "pending").gte("expiresAt", now),
      )
      .take(MAX_PENDING_PUBLISHER_INVITES);
    for (const invite of directInvites) inviteById.set(invite._id, invite);

    const hydrated = await Promise.all(
      [...inviteById.values()].map((invite) => hydratePublisherInvite(ctx, invite)),
    );
    return hydrated
      .filter((invite) => invite !== null)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, MAX_PENDING_PUBLISHER_INVITES);
  },
});

export const createOrg = mutation({
  args: {
    handle: v.string(),
    displayName: v.string(),
    bio: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { user, userId } = await requireUser(ctx);
    await ensurePersonalPublisherForUser(ctx, user, {
      actorUserId: userId,
      source: "publisher.create_org",
    });
    const result = await createOrgPublisherForUser(ctx, {
      actorUserId: userId,
      handle: args.handle,
      displayName: args.displayName,
      bio: args.bio,
    });
    return {
      publisher: await toPublicPublisherWithOfficial(ctx, await ctx.db.get(result.publisherId)),
      role: "owner" as const,
    };
  },
});

export const deleteOrg = mutation({
  args: {
    publisherId: v.id("publishers"),
  },
  handler: async (ctx, args) => {
    const { userId } = await requireUser(ctx);
    return await deleteOrgPublisherForOwner(ctx, {
      actorUserId: userId,
      publisherId: args.publisherId,
      deletedAt: Date.now(),
      source: "settings",
    });
  },
});

export const createImageUpload = mutation({
  args: {
    publisherId: v.id("publishers"),
  },
  handler: async (ctx, args) => {
    const { userId } = await requireUser(ctx);
    const publisher = await ctx.db.get(args.publisherId);
    if (!publisher || publisher.deletedAt || publisher.deactivatedAt) {
      throw new ConvexError("Publisher not found");
    }
    if (publisher.kind !== "org") {
      throw new ConvexError("Only org publishers can have a logo");
    }

    const membership = await getPublisherMembership(ctx, publisher._id, userId);
    if (!membership || !isPublisherRoleAllowed(membership.role, ["admin"])) {
      throw new ConvexError("Forbidden");
    }

    const now = Date.now();
    const uploadTicket = await ctx.db.insert("publisherImageUploadTickets", {
      publisherId: publisher._id,
      userId,
      createdAt: now,
      expiresAt: now + PUBLISHER_IMAGE_UPLOAD_TTL_MS,
    });
    return {
      uploadUrl: await ctx.storage.generateUploadUrl(),
      uploadTicket,
    };
  },
});

export const hardDeletePublisherRowsInternal = internalMutation({
  args: { publisherId: v.id("publishers") },
  handler: async (ctx, args) => {
    return await hardDeletePublisherRows(ctx, args.publisherId);
  },
});

export const updateProfile = mutation({
  args: {
    publisherId: v.id("publishers"),
    displayName: v.string(),
    bio: v.optional(v.string()),
    image: v.optional(v.string()),
    imageStorageId: v.optional(v.id("_storage")),
    imageUploadTicket: v.optional(v.id("publisherImageUploadTickets")),
    githubOrgId: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const { userId } = await requireUser(ctx);
    const publisher = await ctx.db.get(args.publisherId);
    if (!publisher || publisher.deletedAt || publisher.deactivatedAt) {
      throw new ConvexError("Publisher not found");
    }
    if (publisher.kind !== "org") {
      throw new ConvexError("Only org publishers can be updated here");
    }

    const membership = await getPublisherMembership(ctx, publisher._id, userId);
    if (!membership || !isPublisherRoleAllowed(membership.role, ["admin"])) {
      throw new ConvexError("Forbidden");
    }

    const displayName = args.displayName.trim() || publisher.handle;
    const bio = args.bio?.trim() || undefined;
    const image = args.image?.trim() || undefined;
    const hasImageUpload = Boolean(args.imageUploadTicket);
    if (hasImageUpload && !args.imageStorageId) {
      throw new ConvexError("Image upload is incomplete");
    }
    if (!hasImageUpload && args.image !== undefined && image !== publisher.image) {
      throw new ConvexError("Logo changes require an uploaded image");
    }
    let imageStorageId = args.imageStorageId;
    if (
      !hasImageUpload &&
      !imageStorageId &&
      image &&
      image === publisher.image &&
      publisher.imageStorageId
    ) {
      imageStorageId = publisher.imageStorageId;
    }
    let imageUrl = image;
    if (hasImageUpload) {
      const ticket = await ctx.db.get(args.imageUploadTicket!);
      if (
        !ticket ||
        ticket.publisherId !== publisher._id ||
        ticket.userId !== userId ||
        ticket.usedAt ||
        ticket.expiresAt <= Date.now()
      ) {
        throw new ConvexError("Image upload is missing or expired");
      }
      const metadata = await ctx.db.system.get("_storage", args.imageStorageId!);
      if (
        !metadata ||
        metadata._creationTime < ticket.createdAt ||
        metadata.size > PUBLISHER_IMAGE_MAX_BYTES ||
        !metadata.contentType ||
        !PUBLISHER_IMAGE_CONTENT_TYPES.has(metadata.contentType)
      ) {
        throw new ConvexError("Logo must be a PNG, JPEG, or WebP image smaller than 2 MB");
      }
      const uploadedImageUrl = await ctx.storage.getUrl(args.imageStorageId!);
      if (!uploadedImageUrl) throw new ConvexError("Uploaded logo is no longer available");
      imageUrl = uploadedImageUrl;
      await ctx.db.patch(ticket._id, {
        usedAt: Date.now(),
        storageId: args.imageStorageId,
      });
    } else if (imageStorageId && imageStorageId !== publisher.imageStorageId) {
      throw new ConvexError("Image storage does not belong to this publisher");
    } else if (imageStorageId) {
      imageUrl = publisher.image;
    }
    if (imageUrl) {
      let parsed: URL;
      try {
        parsed = new URL(imageUrl);
      } catch {
        throw new ConvexError("Image must be a valid URL");
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new ConvexError("Image must use http or https");
      }
    }

    const now = Date.now();
    let githubPatch:
      | {
          githubHandle: string;
          githubOrgId: string;
          githubVerifiedAt: number;
          githubVerifiedByUserId: Id<"users">;
        }
      | {
          githubHandle: undefined;
          githubOrgId: undefined;
          githubVerifiedAt: undefined;
          githubVerifiedByUserId: undefined;
        }
      | undefined;
    if (args.githubOrgId === null) {
      githubPatch = {
        githubHandle: undefined,
        githubOrgId: undefined,
        githubVerifiedAt: undefined,
        githubVerifiedByUserId: undefined,
      };
    } else if (args.githubOrgId !== undefined) {
      const githubOrgId = args.githubOrgId.trim();
      if (!/^[1-9]\d*$/.test(githubOrgId)) {
        throw new ConvexError("Select a GitHub organization from your connected account");
      }
      const githubMembership = await ctx.db
        .query("githubOrgMemberships")
        .withIndex("by_user_and_github_org", (q) =>
          q.eq("userId", userId).eq("githubOrgId", githubOrgId),
        )
        .unique();
      if (
        !githubMembership ||
        now - githubMembership.syncedAt > GITHUB_ORG_MEMBERSHIP_VERIFICATION_MAX_AGE_MS
      ) {
        throw new ConvexError("Reconnect GitHub to verify your organization membership");
      }
      githubPatch = {
        githubHandle: githubMembership.login,
        githubOrgId: githubMembership.githubOrgId,
        githubVerifiedAt: now,
        githubVerifiedByUserId: userId,
      };
    }
    const nextGithubHandle = githubPatch ? githubPatch.githubHandle : publisher.githubHandle;
    const nextGithubOrgId = githubPatch ? githubPatch.githubOrgId : publisher.githubOrgId;
    await ctx.db.patch(publisher._id, {
      displayName,
      bio,
      image: imageUrl,
      imageStorageId,
      ...githubPatch,
      updatedAt: now,
    });
    if (
      publisher.imageStorageId &&
      publisher.imageStorageId !== imageStorageId &&
      publisher.imageStorageId !== args.imageStorageId
    ) {
      await ctx.storage.delete(publisher.imageStorageId);
    }
    await ctx.db.insert("auditLogs", {
      actorUserId: userId,
      action: "publisher.profile.update",
      targetType: "publisher",
      targetId: publisher._id,
      metadata: {
        displayName,
        bio,
        image: imageUrl,
        imageStorageId,
        githubHandle: nextGithubHandle,
        githubOrgId: nextGithubOrgId,
      },
      createdAt: now,
    });

    return {
      ok: true as const,
      publisher: await toPublicPublisherWithOfficial(ctx, await ctx.db.get(publisher._id)),
    };
  },
});

export const migrateLegacyPublisherHandleToOrg = mutation({
  args: {
    handle: v.string(),
    fallbackUserHandle: v.optional(v.string()),
    displayName: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { userId } = await requireUser(ctx);
    return await migrateLegacyPublisherHandleToOrgWithActor(ctx, {
      actorUserId: userId,
      ...args,
    });
  },
});

export const ensureOrgPublisherHandleInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    handle: v.string(),
    fallbackUserHandle: v.optional(v.string()),
    displayName: v.optional(v.string()),
    trusted: v.optional(v.boolean()),
    memberHandle: v.optional(v.string()),
    memberRole: v.optional(v.union(v.literal("owner"), v.literal("admin"), v.literal("publisher"))),
  },
  handler: async (ctx, args) => await ensureOrgPublisherHandleWithActor(ctx, args),
});

export const updateOrgPublisherProfileInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    handle: v.string(),
    bio: v.optional(v.string()),
    imageStorageId: v.optional(v.id("_storage")),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertAdmin(actor);

    const handle = normalizePublisherHandle(args.handle);
    if (!handle || !PUBLISHER_HANDLE_PATTERN.test(handle)) {
      throw new ConvexError(PUBLISHER_HANDLE_REQUIREMENTS_MESSAGE);
    }
    const reason = args.reason.trim();
    if (!reason) throw new ConvexError("Reason required");
    if (reason.length > 500) throw new ConvexError("Reason too long (max 500 chars)");
    if (args.bio === undefined && args.imageStorageId === undefined) {
      throw new ConvexError("Bio or logo required");
    }

    const publisher = await getPublisherByHandle(ctx, handle);
    if (!publisher || publisher.kind !== "org" || publisher.deletedAt || publisher.deactivatedAt) {
      throw new ConvexError("Publisher not found");
    }

    const bioUpdated = args.bio !== undefined;
    const nextBio = bioUpdated ? args.bio?.trim() || undefined : publisher.bio;
    let nextImage = publisher.image;
    if (args.imageStorageId) {
      const metadata = await ctx.db.system.get("_storage", args.imageStorageId);
      if (
        !metadata ||
        metadata.size <= 0 ||
        metadata.size > PUBLISHER_IMAGE_MAX_BYTES ||
        !metadata.contentType ||
        !PUBLISHER_IMAGE_CONTENT_TYPES.has(metadata.contentType)
      ) {
        throw new ConvexError("Logo must be a PNG, JPEG, or WebP image smaller than 2 MB");
      }
      const uploadedImageUrl = await ctx.storage.getUrl(args.imageStorageId);
      if (!uploadedImageUrl) throw new ConvexError("Uploaded logo is no longer available");
      nextImage = uploadedImageUrl;
    }

    const now = Date.now();
    await ctx.db.patch(publisher._id, {
      ...(bioUpdated ? { bio: nextBio } : {}),
      ...(args.imageStorageId ? { image: nextImage, imageStorageId: args.imageStorageId } : {}),
      updatedAt: now,
    });
    if (
      args.imageStorageId &&
      publisher.imageStorageId &&
      publisher.imageStorageId !== args.imageStorageId
    ) {
      await ctx.storage.delete(publisher.imageStorageId);
    }
    await ctx.db.insert("auditLogs", {
      actorUserId: args.actorUserId,
      action: "publisher.profile.update",
      targetType: "publisher",
      targetId: publisher._id,
      metadata: {
        source: "publisher.org.admin",
        reason,
        bioUpdated,
        logoUpdated: Boolean(args.imageStorageId),
        ...(bioUpdated ? { bio: nextBio ?? null } : {}),
        ...(args.imageStorageId ? { imageStorageId: args.imageStorageId } : {}),
      },
      createdAt: now,
    });

    return {
      ok: true as const,
      publisherId: publisher._id,
      handle,
      bio: nextBio ?? null,
      image: nextImage ?? null,
      bioUpdated,
      logoUpdated: Boolean(args.imageStorageId),
    };
  },
});

export const removeOrgPublisherMemberInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    handle: v.string(),
    memberHandle: v.string(),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertAdmin(actor);

    const handle = normalizePublisherHandle(args.handle);
    if (!handle || !PUBLISHER_HANDLE_PATTERN.test(handle)) {
      throw new ConvexError(PUBLISHER_HANDLE_REQUIREMENTS_MESSAGE);
    }
    const memberHandle = normalizePublisherHandle(args.memberHandle);
    if (!memberHandle) throw new ConvexError("memberHandle is required");

    const publisher = await getPublisherByHandle(ctx, handle);
    if (!publisher || publisher.kind !== "org" || publisher.deletedAt || publisher.deactivatedAt) {
      throw new ConvexError("Publisher not found");
    }

    const targetUser = await getActiveUserByHandleOrPersonalPublisher(ctx, memberHandle);
    if (!targetUser) throw new ConvexError(`User "@${memberHandle}" not found`);

    const targetMembership = await getPublisherMembership(ctx, publisher._id, targetUser._id);
    const member = {
      userId: targetUser._id,
      handle: targetUser.handle ?? memberHandle,
      role: targetMembership?.role ?? ("publisher" as const),
    };
    if (!targetMembership) {
      return {
        ok: true as const,
        publisherId: publisher._id,
        handle,
        removed: false,
        member,
      };
    }

    if (targetMembership.role === "owner") {
      const members = await ctx.db
        .query("publisherMembers")
        .withIndex("by_publisher", (q) => q.eq("publisherId", publisher._id))
        .collect();
      if (!(await hasActiveOwnerExcept(ctx, members, targetUser._id))) {
        throw new ConvexError("Publisher must have at least one owner");
      }
    }

    await ctx.db.delete(targetMembership._id);
    await ctx.db.insert("auditLogs", {
      actorUserId: args.actorUserId,
      action: "publisher.member.remove",
      targetType: "publisher",
      targetId: publisher._id,
      metadata: {
        memberUserId: targetUser._id,
        memberHandle: targetUser.handle ?? memberHandle,
        role: targetMembership.role,
        source: "publisher.org.mod",
      },
      createdAt: Date.now(),
    });

    return {
      ok: true as const,
      publisherId: publisher._id,
      handle,
      removed: true,
      member,
    };
  },
});

export const deleteEmptyOrgPublisherInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    handle: v.string(),
    reason: v.string(),
    dryRun: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertAdmin(actor);

    const handle = normalizePublisherHandle(args.handle);
    if (!handle || !PUBLISHER_HANDLE_PATTERN.test(handle)) {
      throw new ConvexError(PUBLISHER_HANDLE_REQUIREMENTS_MESSAGE);
    }
    const reason = args.reason.trim();
    if (!reason) throw new ConvexError("Reason is required");
    if (reason.length > 500) throw new ConvexError("Reason too long (max 500 chars)");

    const publisher = await getPublisherByHandle(ctx, handle);
    if (!publisher || publisher.kind !== "org" || publisher.deletedAt || publisher.deactivatedAt) {
      throw new ConvexError("Publisher not found");
    }

    const [activeSkills, activePackages, members] = await Promise.all([
      ctx.db
        .query("skills")
        .withIndex("by_owner_publisher_active_updated", (q) =>
          q.eq("ownerPublisherId", publisher._id).eq("softDeletedAt", undefined),
        )
        .take(1),
      ctx.db
        .query("packages")
        .withIndex("by_owner_publisher_active_updated", (q) =>
          q.eq("ownerPublisherId", publisher._id).eq("softDeletedAt", undefined),
        )
        .take(1),
      ctx.db
        .query("publisherMembers")
        .withIndex("by_publisher", (q) => q.eq("publisherId", publisher._id))
        .collect(),
    ]);

    if (activeSkills.length > 0 || activePackages.length > 0) {
      throw new ConvexError(
        `Publisher has active skills or packages and cannot be deleted with this empty-org command`,
      );
    }

    const dryRun = args.dryRun !== false;
    if (dryRun) {
      return {
        ok: true as const,
        publisherId: publisher._id,
        handle,
        dryRun: true,
        deleted: false,
        activeSkills: activeSkills.length,
        activePackages: activePackages.length,
        memberCount: members.length,
      };
    }

    const now = Date.now();
    await ctx.db.insert("auditLogs", {
      actorUserId: args.actorUserId,
      action: "publisher.org.delete_empty",
      targetType: "publisher",
      targetId: publisher._id,
      metadata: {
        handle,
        reason,
        memberCount: members.length,
        source: "publisher.org.mod",
      },
      createdAt: now,
    });
    await ctx.db.patch(publisher._id, {
      deletedAt: now,
      deactivatedAt: now,
      updatedAt: now,
    });

    return {
      ok: true as const,
      publisherId: publisher._id,
      handle,
      dryRun: false,
      deleted: true,
      activeSkills: 0,
      activePackages: 0,
      memberCount: members.length,
    };
  },
});

export const reclaimDeletedOrgHandleInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    handle: v.string(),
    reason: v.string(),
    dryRun: v.optional(v.boolean()),
    confirmationToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertAdmin(actor);

    const handle = normalizePublisherHandle(args.handle);
    if (!handle || !PUBLISHER_HANDLE_PATTERN.test(handle)) {
      throw new ConvexError(PUBLISHER_HANDLE_REQUIREMENTS_MESSAGE);
    }
    const reason = args.reason.trim();
    if (!reason) throw new ConvexError("Reason is required");
    if (reason.length > 500) throw new ConvexError("Reason too long (max 500 chars)");

    const publisher = await getPublisherByHandle(ctx, handle);
    if (!publisher) throw new ConvexError("Publisher not found");
    if (publisher.kind !== "org") throw new ConvexError("Publisher is not an org");
    if (!publisher.deletedAt && !publisher.deactivatedAt) {
      throw new ConvexError("Publisher is active; use org delete before reclaiming the handle");
    }

    const [activeSkills, activePackages, preview] = await Promise.all([
      ctx.db
        .query("skills")
        .withIndex("by_owner_publisher_active_updated", (q) =>
          q.eq("ownerPublisherId", publisher._id).eq("softDeletedAt", undefined),
        )
        .take(1),
      ctx.db
        .query("packages")
        .withIndex("by_owner_publisher_active_updated", (q) =>
          q.eq("ownerPublisherId", publisher._id).eq("softDeletedAt", undefined),
        )
        .take(1),
      inspectPublisherHardDeleteRows(ctx, publisher._id),
    ]);

    if (activeSkills.length > 0 || activePackages.length > 0) {
      throw new ConvexError(
        `Publisher has active skills or packages and cannot be reclaimed with this command`,
      );
    }

    const confirmationToken = `reclaim-deleted-org:${handle}`;
    const dryRun = args.dryRun !== false;
    const baseResult = {
      ok: true as const,
      publisherId: publisher._id,
      handle,
      activeSkills: activeSkills.length,
      activePackages: activePackages.length,
      memberCount: preview.members.length,
      inviteCount: preview.invites.length,
      githubSources: preview.sources.length,
      githubSourceContents: preview.sourceContents,
      officialPublisher: Boolean(preview.official),
      confirmationToken,
    };
    if (dryRun) {
      return {
        ...baseResult,
        dryRun: true,
        hardDeleted: false,
      };
    }

    if (args.confirmationToken !== confirmationToken) {
      throw new ConvexError(`Confirmation token must be "${confirmationToken}"`);
    }

    const now = Date.now();
    await ctx.db.insert("auditLogs", {
      actorUserId: args.actorUserId,
      action: "publisher.org.reclaim_deleted_handle",
      targetType: "publisher",
      targetId: publisher._id,
      metadata: {
        handle,
        reason,
        deletedAt: publisher.deletedAt,
        deactivatedAt: publisher.deactivatedAt,
        memberCount: preview.members.length,
        inviteCount: preview.invites.length,
        githubSources: preview.sources.length,
        githubSourceContents: preview.sourceContents,
        officialPublisher: Boolean(preview.official),
        source: "publisher.org.admin_reclaim",
      },
      createdAt: now,
    });
    const deletedRows = await hardDeletePublisherRows(ctx, publisher._id);

    return {
      ...baseResult,
      dryRun: false,
      hardDeleted: true,
      memberCount: deletedRows.members,
      inviteCount: deletedRows.invites,
      githubSources: deletedRows.sources,
      githubSourceContents: deletedRows.sourceContents,
      officialPublisher: deletedRows.official,
    };
  },
});

export const listOfficialPublishersInternal = internalQuery({
  args: {
    actorUserId: v.id("users"),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertAdmin(actor);

    const rows = await ctx.db
      .query("officialPublishers")
      .withIndex("by_created", (q) => q)
      .order("asc")
      .collect();
    const items = await Promise.all(
      rows.map(async (row) => {
        const [publisher, createdBy] = await Promise.all([
          ctx.db.get(row.publisherId),
          row.createdByUserId ? ctx.db.get(row.createdByUserId) : Promise.resolve(null),
        ]);
        return {
          officialPublisherId: row._id,
          publisherId: row.publisherId,
          handle: publisher?.handle ?? null,
          displayName: publisher?.displayName ?? null,
          kind: publisher?.kind ?? null,
          active: Boolean(publisher && !publisher.deletedAt && !publisher.deactivatedAt),
          reason: row.reason ?? null,
          createdByUserId: row.createdByUserId ?? null,
          createdByHandle: createdBy?.handle ?? null,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        };
      }),
    );
    return { ok: true as const, items };
  },
});

export const addOfficialPublisherInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    handle: v.string(),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertAdmin(actor);

    const handle = normalizePublisherHandle(args.handle);
    if (!handle) throw new ConvexError("Publisher handle is required");
    const reason = args.reason.trim();
    if (!reason) throw new ConvexError("Reason is required");
    if (reason.length > 500) throw new ConvexError("Reason too long (max 500 chars)");

    const publisher = await getPublisherByHandle(ctx, handle);
    if (!publisher || publisher.deletedAt || publisher.deactivatedAt) {
      throw new ConvexError(`Publisher "@${handle}" not found`);
    }

    const existing = await ctx.db
      .query("officialPublishers")
      .withIndex("by_publisher", (q) => q.eq("publisherId", publisher._id))
      .unique();
    if (existing) {
      return {
        ok: true as const,
        added: false,
        publisherId: publisher._id,
        handle: publisher.handle,
        officialPublisherId: existing._id,
      };
    }

    const officialPublisherLimitProbe = await ctx.db
      .query("officialPublishers")
      .withIndex("by_created", (q) => q)
      .take(MAX_OFFICIAL_PUBLISHER_COUNT);
    if (officialPublisherLimitProbe.length >= MAX_OFFICIAL_PUBLISHER_COUNT) {
      throw new ConvexError(`Official publisher limit reached (${MAX_OFFICIAL_PUBLISHER_COUNT})`);
    }

    const now = Date.now();
    const officialPublisherId = await ctx.db.insert("officialPublishers", {
      publisherId: publisher._id,
      reason,
      createdByUserId: args.actorUserId,
      createdAt: now,
      updatedAt: now,
    });
    await assertOfficialPublisherPluginIds(ctx, publisher._id);
    await ctx.db.insert("auditLogs", {
      actorUserId: args.actorUserId,
      action: "publisher.official.add",
      targetType: "publisher",
      targetId: publisher._id,
      metadata: {
        handle: publisher.handle,
        reason,
      },
      createdAt: now,
    });

    return {
      ok: true as const,
      added: true,
      publisherId: publisher._id,
      handle: publisher.handle,
      officialPublisherId,
    };
  },
});

export const removeOfficialPublisherInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    handle: v.string(),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertAdmin(actor);

    const handle = normalizePublisherHandle(args.handle);
    if (!handle) throw new ConvexError("Publisher handle is required");
    const reason = args.reason.trim();
    if (!reason) throw new ConvexError("Reason is required");
    if (reason.length > 500) throw new ConvexError("Reason too long (max 500 chars)");

    const publisher = await getPublisherByHandle(ctx, handle);
    if (!publisher || publisher.deletedAt || publisher.deactivatedAt) {
      throw new ConvexError(`Publisher "@${handle}" not found`);
    }

    const existing = await ctx.db
      .query("officialPublishers")
      .withIndex("by_publisher", (q) => q.eq("publisherId", publisher._id))
      .unique();
    if (!existing) {
      return {
        ok: true as const,
        removed: false,
        publisherId: publisher._id,
        handle: publisher.handle,
      };
    }

    const now = Date.now();
    await ctx.db.delete(existing._id);
    await ctx.db.insert("auditLogs", {
      actorUserId: args.actorUserId,
      action: "publisher.official.remove",
      targetType: "publisher",
      targetId: publisher._id,
      metadata: {
        handle: publisher.handle,
        reason,
        officialPublisherId: existing._id,
      },
      createdAt: now,
    });

    return {
      ok: true as const,
      removed: true,
      publisherId: publisher._id,
      handle: publisher.handle,
      officialPublisherId: existing._id,
    };
  },
});

export const createOrgPublisherForUserInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    handle: v.string(),
    displayName: v.optional(v.string()),
  },
  handler: async (ctx, args) => await createOrgPublisherForUser(ctx, args),
});

async function hasActiveOwnerExcept(
  ctx: MutationCtx,
  members: Array<Doc<"publisherMembers">>,
  excludedUserId: Id<"users">,
) {
  for (const member of members) {
    if (member.role !== "owner" || member.userId === excludedUserId) continue;
    const user = await ctx.db.get(member.userId);
    if (user && !user.deletedAt && !user.deactivatedAt) return true;
  }
  return false;
}

export const deleteSoleOwnerOrgsForAccountDeletionInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    deletedAt: v.number(),
  },
  handler: async (ctx, args) => {
    const memberships = await ctx.db
      .query("publisherMembers")
      .withIndex("by_user", (q) => q.eq("userId", args.actorUserId))
      .collect();

    let deletedOrgs = 0;
    let hiddenSkills = 0;
    let deletedPackages = 0;
    for (const membership of memberships) {
      if (membership.role !== "owner") continue;
      const publisher = await ctx.db.get(membership.publisherId);
      if (
        !publisher ||
        publisher.kind !== "org" ||
        publisher.deletedAt ||
        publisher.deactivatedAt
      ) {
        continue;
      }
      const members = await ctx.db
        .query("publisherMembers")
        .withIndex("by_publisher", (q) => q.eq("publisherId", publisher._id))
        .collect();
      if (await hasActiveOwnerExcept(ctx, members, args.actorUserId)) continue;

      const result = await deleteOrgPublisherForOwner(ctx, {
        actorUserId: args.actorUserId,
        publisherId: publisher._id,
        deletedAt: args.deletedAt,
        source: "account.delete",
      });
      deletedOrgs += 1;
      hiddenSkills += result.hiddenSkills;
      deletedPackages += result.deletedPackages;
    }

    return { ok: true as const, deletedOrgs, hiddenSkills, deletedPackages };
  },
});

export const createMemberInvite = mutation({
  args: {
    publisherId: v.id("publishers"),
    userHandle: v.string(),
    role: publisherRoleValidator,
  },
  handler: async (ctx, args) => {
    const { userId } = await requireUser(ctx);
    const { publisher, membership } = await requireOrgMembershipManager(
      ctx,
      args.publisherId,
      userId,
    );
    if (args.role === "owner" && membership.role !== "owner") {
      throw new ConvexError("Only org owners can invite new owners");
    }
    const targetHandle = normalizePublisherHandle(args.userHandle);
    if (!targetHandle) throw new ConvexError("User handle is required");
    const now = Date.now();
    const targetUser = await getActiveUserByHandleOrPersonalPublisher(ctx, targetHandle);
    if (!targetUser) {
      throw new ConvexError(`User "@${targetHandle}" not found`);
    }
    const existing = await getPublisherMembership(ctx, publisher._id, targetUser._id);
    if (existing) throw new ConvexError(`@${targetHandle} is already a member`);

    const activePendingForHandle = await ctx.db
      .query("publisherInvites")
      .withIndex("by_publisher_target_status_expires", (q) =>
        q
          .eq("publisherId", publisher._id)
          .eq("targetHandle", targetHandle)
          .eq("status", "pending")
          .gte("expiresAt", now),
      )
      .take(MAX_PENDING_PUBLISHER_INVITES);
    const activePending = activePendingForHandle.find(
      (invite) => !invite.targetUserId || invite.targetUserId === targetUser._id,
    );
    if (activePending) {
      throw new ConvexError(`@${targetHandle} already has a pending invitation`);
    }
    const activePendingForUser = await ctx.db
      .query("publisherInvites")
      .withIndex("by_publisher_target_user_status_expires", (q) =>
        q
          .eq("publisherId", publisher._id)
          .eq("targetUserId", targetUser._id)
          .eq("status", "pending")
          .gte("expiresAt", now),
      )
      .take(1);
    if (activePendingForUser.length > 0) {
      throw new ConvexError(`@${targetHandle} already has a pending invitation`);
    }

    const inviteId = await ctx.db.insert("publisherInvites", {
      publisherId: publisher._id,
      inviterUserId: userId,
      targetHandle,
      targetUserId: targetUser._id,
      role: args.role,
      status: "pending",
      createdAt: now,
      updatedAt: now,
      expiresAt: now + PUBLISHER_INVITE_TTL_MS,
    });
    await ctx.db.insert("auditLogs", {
      actorUserId: userId,
      action: "publisher.member.invite.create",
      targetType: "publisher",
      targetId: publisher._id,
      metadata: {
        inviteId,
        targetHandle,
        targetUserId: targetUser._id,
        role: args.role,
      },
      createdAt: now,
    });
    return { ok: true as const, inviteId };
  },
});

export const revokeMemberInvite = mutation({
  args: { inviteId: v.id("publisherInvites") },
  handler: async (ctx, args) => {
    const { userId } = await requireUser(ctx);
    const invite = await ctx.db.get(args.inviteId);
    if (!invite || invite.status !== "pending") return { ok: true as const };
    const { publisher, membership } = await requireOrgMembershipManager(
      ctx,
      invite.publisherId,
      userId,
    );
    if (invite.role === "owner" && membership.role !== "owner") {
      throw new ConvexError("Only org owners can revoke owner invitations");
    }
    const now = Date.now();
    await ctx.db.patch(invite._id, {
      status: "revoked",
      revokedAt: now,
      revokedByUserId: userId,
      updatedAt: now,
    });
    await ctx.db.insert("auditLogs", {
      actorUserId: userId,
      action: "publisher.member.invite.revoke",
      targetType: "publisher",
      targetId: publisher._id,
      metadata: {
        inviteId: invite._id,
        targetHandle: invite.targetHandle,
        targetUserId: invite.targetUserId,
        role: invite.role,
      },
      createdAt: now,
    });
    return { ok: true as const };
  },
});

export const declineMemberInvite = mutation({
  args: { inviteId: v.id("publisherInvites") },
  handler: async (ctx, args) => {
    const { user, userId } = await requireUser(ctx);
    const invite = await ctx.db.get(args.inviteId);
    if (!invite || invite.status !== "pending") return { ok: true as const };
    if (!(await publisherInviteMatchesUser(ctx, invite, user))) throw new ConvexError("Forbidden");
    const now = Date.now();
    await ctx.db.patch(invite._id, {
      status: "declined",
      declinedAt: now,
      declinedByUserId: userId,
      targetUserId: invite.targetUserId ?? userId,
      updatedAt: now,
    });
    await ctx.db.insert("auditLogs", {
      actorUserId: userId,
      action: "publisher.member.invite.decline",
      targetType: "publisher",
      targetId: invite.publisherId,
      metadata: {
        inviteId: invite._id,
        targetHandle: invite.targetHandle,
        role: invite.role,
      },
      createdAt: now,
    });
    return { ok: true as const };
  },
});

export const acceptMemberInvite = mutation({
  args: { inviteId: v.id("publisherInvites") },
  handler: async (ctx, args) => {
    const { user, userId } = await requireUser(ctx);
    const invite = await ctx.db.get(args.inviteId);
    if (!invite || invite.status !== "pending") {
      throw new ConvexError("Invitation not found");
    }
    const now = Date.now();
    if (invite.expiresAt <= now) throw new ConvexError("Invitation has expired");
    if (!(await publisherInviteMatchesUser(ctx, invite, user))) throw new ConvexError("Forbidden");
    const publisher = await ctx.db.get(invite.publisherId);
    if (!publisher || publisher.deletedAt || publisher.deactivatedAt) {
      throw new ConvexError("Publisher not found");
    }
    assertOrgPublisherMembershipManagement(publisher);
    const existing = await getPublisherMembership(ctx, publisher._id, userId);
    if (!existing) {
      await ctx.db.insert("publisherMembers", {
        publisherId: publisher._id,
        userId,
        role: invite.role,
        createdAt: now,
        updatedAt: now,
      });
    }
    await ctx.db.patch(invite._id, {
      status: "accepted",
      acceptedAt: now,
      acceptedByUserId: userId,
      targetUserId: invite.targetUserId ?? userId,
      updatedAt: now,
    });
    await ctx.db.insert("auditLogs", {
      actorUserId: userId,
      action: "publisher.member.invite.accept",
      targetType: "publisher",
      targetId: publisher._id,
      metadata: {
        inviteId: invite._id,
        memberUserId: userId,
        targetHandle: invite.targetHandle,
        role: invite.role,
      },
      createdAt: now,
    });
    return { ok: true as const };
  },
});

export const addMember = mutation({
  args: {
    publisherId: v.id("publishers"),
    userHandle: v.string(),
    role: v.union(v.literal("owner"), v.literal("admin"), v.literal("publisher")),
  },
  handler: async (ctx, args) => {
    const { userId } = await requireUser(ctx);
    const publisher = await ctx.db.get(args.publisherId);
    if (!publisher || publisher.deletedAt || publisher.deactivatedAt) {
      throw new ConvexError("Publisher not found");
    }
    const membership = await getPublisherMembership(ctx, publisher._id, userId);
    if (!membership || !isPublisherRoleAllowed(membership.role, ["admin"])) {
      throw new ConvexError("Forbidden");
    }
    assertOrgPublisherMembershipManagement(publisher);
    if (args.role === "owner" && membership.role !== "owner") {
      throw new ConvexError("Only org owners can promote members to owner");
    }
    const handle = normalizePublisherHandle(args.userHandle);
    if (!handle) throw new ConvexError("User handle is required");
    const targetUser = await getActiveUserByHandleOrPersonalPublisher(ctx, handle);
    if (!targetUser) {
      throw new ConvexError(`User "@${handle}" not found`);
    }
    const existing = await getPublisherMembership(ctx, publisher._id, targetUser._id);
    if (!existing) {
      throw new ConvexError(
        "New organization members must accept an invitation before they can be added",
      );
    }
    if (existing.role === "owner" && args.role !== "owner") {
      if (membership.role !== "owner") {
        throw new ConvexError("Only org owners can demote owners");
      }
      const members = await ctx.db
        .query("publisherMembers")
        .withIndex("by_publisher", (q) => q.eq("publisherId", publisher._id))
        .collect();
      if (!(await hasActiveOwnerExcept(ctx, members, targetUser._id))) {
        throw new ConvexError("Publisher must have at least one owner");
      }
    }
    const now = Date.now();
    await ctx.db.patch(existing._id, { role: args.role, updatedAt: now });
    await ctx.db.insert("auditLogs", {
      actorUserId: userId,
      action: "publisher.member.upsert",
      targetType: "publisher",
      targetId: publisher._id,
      metadata: {
        memberUserId: targetUser._id,
        memberHandle: targetUser.handle ?? handle,
        role: args.role,
      },
      createdAt: now,
    });
    return { ok: true };
  },
});

export const removeMember = mutation({
  args: {
    publisherId: v.id("publishers"),
    userId: v.id("users"),
  },
  handler: async (ctx, args) => {
    const { user, userId } = await requireUser(ctx);
    const publisher = await ctx.db.get(args.publisherId);
    if (!publisher || publisher.deletedAt || publisher.deactivatedAt) {
      throw new ConvexError("Publisher not found");
    }
    if (publisher.kind === "user") {
      const actorMembership = await getPublisherMembership(ctx, publisher._id, userId);
      const isPersonalOwner =
        publisher.linkedUserId === userId ||
        (!publisher.linkedUserId &&
          (user.personalPublisherId === publisher._id || actorMembership?.role === "owner"));
      if (!isPersonalOwner) throw new ConvexError("Forbidden");
      const targetMembership = await getPublisherMembership(ctx, publisher._id, args.userId);
      if (!targetMembership) return { ok: true };
      if (args.userId === (publisher.linkedUserId ?? userId)) {
        throw new ConvexError("Personal publisher owner membership cannot be removed");
      }
      await ctx.db.delete(targetMembership._id);
      await ctx.db.insert("auditLogs", {
        actorUserId: userId,
        action: "publisher.member.remove",
        targetType: "publisher",
        targetId: publisher._id,
        metadata: { memberUserId: args.userId },
        createdAt: Date.now(),
      });
      return { ok: true };
    }
    const actorMembership = await getPublisherMembership(ctx, publisher._id, userId);
    if (!actorMembership || !isPublisherRoleAllowed(actorMembership.role, ["admin"])) {
      throw new ConvexError("Forbidden");
    }
    assertOrgPublisherMembershipManagement(publisher);
    const targetMembership = await getPublisherMembership(ctx, publisher._id, args.userId);
    if (!targetMembership) return { ok: true };
    if (targetMembership.role === "owner" && actorMembership.role !== "owner") {
      throw new ConvexError("Only org owners can remove other owners");
    }
    if (targetMembership.role === "owner") {
      const members = await ctx.db
        .query("publisherMembers")
        .withIndex("by_publisher", (q) => q.eq("publisherId", publisher._id))
        .collect();
      if (!(await hasActiveOwnerExcept(ctx, members, args.userId))) {
        throw new ConvexError("Publisher must have at least one owner");
      }
    }
    await ctx.db.delete(targetMembership._id);
    await ctx.db.insert("auditLogs", {
      actorUserId: userId,
      action: "publisher.member.remove",
      targetType: "publisher",
      targetId: publisher._id,
      metadata: { memberUserId: args.userId },
      createdAt: Date.now(),
    });
    return { ok: true };
  },
});

export const setTrustedPublisherInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    publisherId: v.id("publishers"),
    trustedPublisher: v.boolean(),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertAdmin(actor);
    const publisher = await ctx.db.get(args.publisherId);
    const now = Date.now();
    await ctx.db.patch(args.publisherId, {
      trustedPublisher: args.trustedPublisher,
      updatedAt: now,
    });
    await ctx.db.insert("auditLogs", {
      actorUserId: args.actorUserId,
      action: args.trustedPublisher ? "publisher.trusted.set" : "publisher.trusted.unset",
      targetType: "publisher",
      targetId: args.publisherId,
      metadata: {
        handle: publisher?.handle ?? null,
        previousTrustedPublisher: publisher?.trustedPublisher ?? null,
        trustedPublisher: args.trustedPublisher,
      },
      createdAt: now,
    });
  },
});

export const migrateLegacyPublisherHandleToOrgInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    handle: v.string(),
    fallbackUserHandle: v.optional(v.string()),
    displayName: v.optional(v.string()),
  },
  handler: async (ctx, args) => await migrateLegacyPublisherHandleToOrgWithActor(ctx, args),
});
