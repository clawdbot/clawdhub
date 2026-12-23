import type {
  PackageChannel,
  PackageFamily as PublicPackageFamily,
  PackageVerificationTier,
} from "clawhub-schema";
import { getCatalogTopicSlugs } from "clawhub-schema/catalogMetadata";
import { getPackageScopeOwnerMismatch } from "clawhub-schema/packageNames";
import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isOfficialPublisher } from "./officialPublishers";
import { extractPackageDigestFields } from "./packageSearchDigestProjection";
import { isPackageBlockedFromPublic } from "./packageSecurity";
import type { ThemeChip, ThemePreview } from "./pluginThemes";
import { toPublicPublisher } from "./public";
import { canAccessPublisherOwnerScope, getOwnerPublisher } from "./publishers";
import { toPublicPackageFamily, type StoredPackageFamily } from "./templateStorage";

type DbReaderCtx = Pick<QueryCtx | MutationCtx, "db">;
type PackageFamily = StoredPackageFamily;

export const MAX_PUBLIC_LIST_PAGE_SIZE = 200;

export const MAX_PUBLIC_LIST_FILTER_SCAN_DOCUMENTS = 500;

export const packageListScanStatusValidator = v.union(
  v.literal("clean"),
  v.literal("suspicious"),
  v.literal("malicious"),
  v.literal("pending"),
  v.literal("not-run"),
);

export type PackageListScanStatus = NonNullable<Doc<"packages">["scanStatus"]>;

export type PublicPackageListItem = {
  name: string;
  displayName: string;
  family: PublicPackageFamily;
  runtimeId: string | null;
  channel: PackageChannel;
  isOfficial: boolean;
  summary: string | null;
  icon: string | null;
  themePreview?: ThemePreview;
  themeChips?: ThemeChip[];
  ownerHandle: string | null;
  ownerImage: string | null;
  ownerOfficial: boolean;
  createdAt: number;
  updatedAt: number;
  latestVersion: string | null;
  categories?: string[];
  topics?: string[];
  capabilities?: string[];
  featuredAt?: number;
  trending24h?: { downloads: number; installs: number; windowStart: number; windowEnd: number };
  verificationTier: PackageVerificationTier | null;
  stats: Doc<"packages">["stats"];
};

export type PackageDigestLike = Pick<
  Doc<"packageSearchDigest">,
  | "packageId"
  | "name"
  | "normalizedName"
  | "displayName"
  | "family"
  | "runtimeId"
  | "channel"
  | "isOfficial"
  | "ownerUserId"
  | "ownerPublisherId"
  | "summary"
  | "icon"
  | "ownerHandle"
  | "ownerKind"
  | "createdAt"
  | "updatedAt"
  | "latestVersion"
  | "categories"
  | "topics"
  | "pluginCategoryTags"
  | "capabilitySlugs"
  | "verificationTier"
  | "stats"
  | "recommendedScore"
  | "scanStatus"
  | "softDeletedAt"
> & { pluginCategory?: string; consolidatedInto?: Id<"packages"> };

export type PackageOwnerAccessRef = Pick<PackageDigestLike, "ownerUserId" | "ownerPublisherId"> &
  Partial<Pick<PackageDigestLike, "ownerKind">>;

export type PublicPackageListPage = {
  page: PublicPackageListItem[];
  isDone: boolean;
  continueCursor: string;
};

function requiresPrivilegedPackageAccess(
  digest: Pick<PackageDigestLike, "channel" | "scanStatus">,
) {
  return digest.channel === "private" || isPackageBlockedFromPublic(digest.scanStatus);
}

export async function viewerCanAccessPackageOwner(
  ctx: DbReaderCtx,
  digest: PackageOwnerAccessRef,
  viewerUserId: Id<"users"> | undefined,
  membershipCache?: Map<string, Promise<boolean>>,
) {
  if (!viewerUserId) return false;
  if (!digest.ownerPublisherId) return digest.ownerUserId === viewerUserId;

  const ownerPublisherId = digest.ownerPublisherId;
  const cacheKey = `${ownerPublisherId}:${digest.ownerUserId}`;
  const cached = membershipCache?.get(cacheKey);
  if (cached) return await cached;

  const membershipPromise = (async () => {
    const ownerPublisher = await ctx.db.get(ownerPublisherId);
    return await canAccessPublisherOwnerScope(ctx, {
      publisher: ownerPublisher,
      userId: viewerUserId,
      legacyOwnerUserId: digest.ownerUserId,
    });
  })();
  membershipCache?.set(cacheKey, membershipPromise);
  return await membershipPromise;
}

export async function canViewerReadPackage(
  ctx: DbReaderCtx,
  digest: Pick<PackageDigestLike, "channel" | "scanStatus" | "ownerUserId" | "ownerPublisherId"> &
    Partial<Pick<PackageDigestLike, "ownerKind">>,
  viewerUserId: Id<"users"> | undefined,
  membershipCache?: Map<string, Promise<boolean>>,
) {
  if (!requiresPrivilegedPackageAccess(digest)) return true;
  const isPrivilegedViewer = await viewerCanAccessPackageOwner(
    ctx,
    digest,
    viewerUserId,
    membershipCache,
  );
  return (
    (digest.channel !== "private" || isPrivilegedViewer) &&
    (!isPackageBlockedFromPublic(digest.scanStatus) || isPrivilegedViewer)
  );
}

export function digestMatchesFilters(
  digest: PackageDigestLike,
  args: {
    channel?: PackageChannel;
    category?: string;
    capabilities?: string[];
    topic?: string;
    createdAfter?: number;
    excludedScanStatuses?: PackageListScanStatus[];
  },
) {
  // Catalog discovery must not inherit an owner's permission to inspect hidden reservations.
  if (digest.consolidatedInto || digest.softDeletedAt || !digest.latestVersion) return false;
  if (digest.channel === "private" && args.channel !== "private") return false;
  if (isPackageBlockedFromPublic(digest.scanStatus)) return false;
  if (digest.scanStatus && args.excludedScanStatuses?.includes(digest.scanStatus)) return false;
  if (args.capabilities?.some((slug) => !digest.capabilitySlugs?.includes(slug))) return false;
  if (args.category) {
    if (digest.family === "claw") {
      if (!(digest.categories ?? []).includes(args.category)) return false;
    } else if (digest.pluginCategory) {
      if (digest.pluginCategory !== args.category) return false;
    } else if (!(digest.pluginCategoryTags ?? []).includes(args.category)) {
      return false;
    }
  }
  if (args.topic && !getCatalogTopicSlugs(digest.topics).includes(args.topic)) {
    return false;
  }
  if (args.createdAfter !== undefined && digest.createdAt < args.createdAfter) return false;
  return true;
}

export async function digestMatchesSearchFilters(
  ctx: DbReaderCtx,
  digest: PackageDigestLike,
  args: {
    family?: PackageFamily;
    families?: PackageFamily[];
    channel?: PackageChannel;
    isOfficial?: boolean;
    category?: string;
    capabilities?: string[];
    topic?: string;
    createdAfter?: number;
    excludedScanStatuses?: PackageListScanStatus[];
  },
  cache?: PackageListReadCache,
) {
  if (args.family && digest.family !== args.family) return false;
  if (args.families?.length && !args.families.includes(digest.family)) return false;
  if (args.channel && digest.channel !== args.channel) return false;
  return (
    digestMatchesFilters(digest, args) &&
    (await matchesCatalogOfficial(ctx, digest, args.isOfficial, cache))
  );
}

function defaultPackageStats(): Doc<"packages">["stats"] {
  return { downloads: 0, installs: 0, stars: 0, versions: 0 };
}

async function resolvePackageListStats(ctx: DbReaderCtx, digest: PackageDigestLike) {
  const pkg = await ctx.db.get(digest.packageId);
  return {
    stats: pkg?.stats ?? digest.stats ?? defaultPackageStats(),
    // The package row is already read for stats; it also carries the theme pack card data.
    themePreview: pkg?.latestVersionSummary?.themePreview,
    themeChips: pkg?.latestVersionSummary?.themeChips,
  };
}

type PackageListReadCache = {
  capabilities: Map<Id<"packages">, Promise<string[]>>;
  publishers: Map<Id<"publishers">, Promise<Doc<"publishers"> | null>>;
  officialPublishers: Map<Id<"publishers">, Promise<boolean>>;
};

export function createPackageListReadCache(): PackageListReadCache {
  return { capabilities: new Map(), publishers: new Map(), officialPublishers: new Map() };
}

// Package-index and leaderboard reads start with a bare package, not a facet row.
// The by-package digest holds the same complete set as its capability memberships.
export function readPackageCapabilities(
  ctx: DbReaderCtx,
  id: Id<"packages">,
  cache?: PackageListReadCache,
) {
  const capabilities =
    cache?.capabilities.get(id) ??
    ctx.db
      .query("packageSearchDigest")
      .withIndex("by_package", (q) => q.eq("packageId", id))
      .unique()
      .then((row) => row?.capabilitySlugs ?? []);
  cache?.capabilities.set(id, capabilities);
  return capabilities;
}

function readPackagePublisher(
  ctx: DbReaderCtx,
  id: Id<"publishers">,
  cache?: PackageListReadCache,
) {
  const publisher = cache?.publishers.get(id) ?? ctx.db.get(id);
  cache?.publishers.set(id, publisher);
  return publisher;
}

function readPublisherOfficial(
  ctx: DbReaderCtx,
  publisher: Doc<"publishers"> | null,
  cache?: PackageListReadCache,
) {
  if (!publisher || publisher.deletedAt !== undefined || publisher.deactivatedAt !== undefined)
    return Promise.resolve(false);
  const status =
    cache?.officialPublishers.get(publisher._id) ?? isOfficialPublisher(ctx, publisher);
  cache?.officialPublishers.set(publisher._id, status);
  return status;
}

// Publication and ranking use the stored endorsement. Public catalog membership
// additionally follows the current organization, never the personal publisher.
export function inheritsOrganizationBadge(
  pkg: Pick<PackageDigestLike, "ownerPublisherId">,
  publisher: Pick<Doc<"publishers">, "_id" | "kind"> | null,
  ownerOfficial: boolean,
) {
  return publisher?.kind === "org" && publisher._id === pkg.ownerPublisherId && ownerOfficial;
}

// Publication copies the publisher badge to official-channel rows. That historical
// snapshot must not keep a shortcut alive after the publisher loses its badge.
// Independent item endorsements and inherited org badges keep the catalog rule.
export async function hasOfficialPluginClaim(
  ctx: DbReaderCtx,
  pkg: Pick<Doc<"packages">, "isOfficial" | "ownerPublisherId" | "channel">,
  cache: PackageListReadCache,
) {
  if (pkg.channel === "official" && pkg.isOfficial && pkg.ownerPublisherId) {
    return readPublisherOfficial(
      ctx,
      await readPackagePublisher(ctx, pkg.ownerPublisherId, cache),
      cache,
    );
  }
  return matchesCatalogOfficial(ctx, pkg, true, cache);
}

export async function matchesCatalogOfficial(
  ctx: DbReaderCtx,
  pkg: Pick<PackageDigestLike, "isOfficial" | "ownerPublisherId">,
  expected: boolean | undefined,
  cache?: PackageListReadCache,
) {
  if (expected === undefined) return true;
  if (pkg.isOfficial || !pkg.ownerPublisherId) return pkg.isOfficial === expected;
  const publisher = await readPackagePublisher(ctx, pkg.ownerPublisherId, cache);
  const inherited =
    publisher?.kind === "org" && (await readPublisherOfficial(ctx, publisher, cache));
  return inherited === expected;
}

export async function toPublicPackageListItem(
  ctx: DbReaderCtx,
  digest: PackageDigestLike,
  featuredAt?: number,
  cache?: PackageListReadCache,
): Promise<PublicPackageListItem> {
  // Publisher identity is independent of the package's official channel. Resolve
  // current status so granting/revoking a badge needs no package digest backfill.
  // These reads are independent. Cache only inside this query so badge and
  // publisher changes remain visible on the next catalog request.
  const statsPromise = resolvePackageListStats(ctx, digest);
  const publisher = digest.ownerPublisherId
    ? await readPackagePublisher(ctx, digest.ownerPublisherId, cache)
    : await getOwnerPublisher(ctx, digest);
  const [{ stats, themePreview, themeChips }, ownerOfficial] = await Promise.all([
    statsPromise,
    readPublisherOfficial(ctx, publisher, cache),
  ]);
  return {
    name: digest.name,
    displayName: digest.displayName,
    family: toPublicPackageFamily(digest.family),
    runtimeId: digest.runtimeId ?? null,
    channel: digest.channel,
    isOfficial: digest.isOfficial || inheritsOrganizationBadge(digest, publisher, ownerOfficial),
    summary: digest.summary ?? null,
    icon: digest.icon ?? null,
    ...(themePreview ? { themePreview } : {}),
    ...(themeChips ? { themeChips } : {}),
    ownerHandle: digest.ownerHandle || null,
    ownerImage: toPublicPublisher(publisher)?.image ?? null,
    ownerOfficial,
    createdAt: digest.createdAt,
    updatedAt: digest.updatedAt,
    latestVersion: digest.latestVersion ?? null,
    ...(digest.family === "code-plugin" || digest.family === "bundle-plugin"
      ? { capabilities: digest.capabilitySlugs ?? [] }
      : {}),
    categories: digest.categories,
    topics: digest.topics,
    ...(featuredAt === undefined ? {} : { featuredAt }),
    verificationTier: digest.verificationTier ?? null,
    stats,
  };
}

export async function getPackageByNormalizedName(ctx: DbReaderCtx, normalizedName: string) {
  return (await ctx.db
    .query("packages")
    .withIndex("by_name", (q) => q.eq("normalizedName", normalizedName))
    .unique()) as Doc<"packages"> | null;
}

export async function packageMatchesListFilters(
  ctx: DbReaderCtx,
  pkg: Doc<"packages">,
  args: {
    family?: PackageFamily;
    families?: PackageFamily[];
    channel?: PackageChannel;
    isOfficial?: boolean;
    category?: string;
    capabilities?: string[];
    topic?: string;
    excludedScanStatuses?: PackageListScanStatus[];
  },
  cache?: PackageListReadCache,
) {
  if (pkg.consolidatedInto || pkg.softDeletedAt || !pkg.latestVersionSummary?.version) return false;
  if (pkg.channel === "private" && args.channel !== "private") return false;
  if (isPackageBlockedFromPublic(pkg.scanStatus)) return false;
  if (pkg.scanStatus && args.excludedScanStatuses?.includes(pkg.scanStatus)) return false;
  if (args.family && pkg.family !== args.family) return false;
  if (args.families?.length && !args.families.includes(pkg.family)) return false;
  if (args.channel && pkg.channel !== args.channel) return false;
  if (args.category) {
    if (!(pkg.categories ?? []).includes(args.category)) return false;
  }
  if (args.topic && !getCatalogTopicSlugs(pkg.topics).includes(args.topic)) return false;
  if (args.capabilities?.length) {
    // Trending reads its fixed leaderboard, then checks membership by package ID.
    const slugs = await readPackageCapabilities(ctx, pkg._id, cache);
    if (args.capabilities.some((slug) => !slugs.includes(slug))) return false;
  }
  return await matchesCatalogOfficial(ctx, pkg, args.isOfficial, cache);
}

export async function toPublicPackageListItemFromPackage(
  ctx: DbReaderCtx,
  pkg: Doc<"packages">,
  cache?: PackageListReadCache,
): Promise<PublicPackageListItem> {
  const catalogMetadata =
    pkg.family === "code-plugin" || pkg.family === "bundle-plugin"
      ? extractPackageDigestFields(pkg)
      : pkg;
  const publisher = pkg.ownerPublisherId
    ? await readPackagePublisher(ctx, pkg.ownerPublisherId, cache)
    : null;
  const owner =
    publisher && publisher.deletedAt === undefined && publisher.deactivatedAt === undefined
      ? publisher
      : await getOwnerPublisher(ctx, { ownerUserId: pkg.ownerUserId });
  const ownerOfficial = await readPublisherOfficial(ctx, owner, cache);
  return {
    name: pkg.name,
    displayName: pkg.displayName,
    family: toPublicPackageFamily(pkg.family),
    runtimeId: pkg.runtimeId ?? null,
    channel: pkg.channel,
    isOfficial: pkg.isOfficial || inheritsOrganizationBadge(pkg, owner, ownerOfficial),
    summary: pkg.summary ?? null,
    icon: pkg.icon ?? null,
    ...(pkg.latestVersionSummary?.themePreview
      ? { themePreview: pkg.latestVersionSummary.themePreview }
      : {}),
    ...(pkg.latestVersionSummary?.themeChips
      ? { themeChips: pkg.latestVersionSummary.themeChips }
      : {}),
    ownerHandle: owner?.handle ?? null,
    ownerImage: owner?.image ?? null,
    ownerOfficial,
    createdAt: pkg.createdAt,
    updatedAt: pkg.updatedAt,
    latestVersion: pkg.latestVersionSummary?.version ?? null,
    ...(pkg.family === "code-plugin" || pkg.family === "bundle-plugin"
      ? { capabilities: await readPackageCapabilities(ctx, pkg._id, cache) }
      : {}),
    categories: catalogMetadata.categories,
    topics: catalogMetadata.topics,
    verificationTier: pkg.verification?.tier ?? null,
    stats: pkg.stats,
  };
}

export async function isTemplateCatalogPublisherAvailable(
  ctx: DbReaderCtx,
  pkg: Pick<PackageDigestLike, "family" | "normalizedName" | "ownerPublisherId">,
  cache?: Map<Id<"publishers">, Promise<Doc<"publishers"> | null>>,
) {
  if (pkg.family !== "claw") return true;
  if (!pkg.ownerPublisherId) return false;
  const publisherId = pkg.ownerPublisherId;
  let ownerPromise = cache?.get(publisherId);
  if (!ownerPromise) {
    ownerPromise = ctx.db.get(publisherId);
    cache?.set(publisherId, ownerPromise);
  }
  const owner = await ownerPromise;
  // Community discovery uses the same owner/scope boundary as publication;
  // Official status belongs to the separate official feed and trust badges.
  return Boolean(
    owner &&
    owner.deletedAt === undefined &&
    owner.deactivatedAt === undefined &&
    !getPackageScopeOwnerMismatch(pkg.normalizedName, owner.handle),
  );
}
