import { getOpenClawExtensionPackageName } from "clawhub-schema/openClawExtensionSlugs";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { pluginOwnerHandle, publicPluginTarget, resolveOfficialPluginId } from "./officialPluginId";
import {
  createPackageListReadCache,
  getPackageByNormalizedName,
  hasOfficialPluginClaim,
} from "./packageCatalogRead";
import { tryNormalizePackageName } from "./packageReadName";
import { normalizePublisherHandle } from "./publishers";

type Package = Doc<"packages">;
type Target = NonNullable<Awaited<ReturnType<typeof publicPluginTarget>>>;
type Namespace = { publisherId?: Id<"publishers">; userIds: Id<"users">[] };
// Scoped IDs can come from an arbitrary npm scope; a partial bucket can never
// prove uniqueness. Bare IDs can be narrowed by their next case-sensitive byte.
const MAX_INITIAL_PREFIX_ROWS = 32;
const MAX_REFINED_PREFIX_ROWS = 8;
const MAX_PREFIX_PROBES = 32;
const MAX_OFFICIAL_CANDIDATES = 96;

function memo<K, V>(read: (key: K) => Promise<V>) {
  const cache = new Map<K, Promise<V>>();
  return (key: K) => {
    const cached = cache.get(key);
    if (cached) return cached;
    const result = read(key);
    cache.set(key, result);
    return result;
  };
}

function segment(value: string | undefined) {
  const normalized = value && tryNormalizePackageName(value);
  return normalized && !normalized.includes("/") ? normalized : null;
}

function runtimeTail(value?: string) {
  // Only accept a bare identifier or an npm-style scoped identifier. The raw
  // grammar matters: the inverse lookup below must cover every accepted key.
  if (!value || !/^(?:@[a-zA-Z0-9][a-zA-Z0-9._-]*\/)?[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value))
    return null;
  return value.slice(value.lastIndexOf("/") + 1).toLowerCase();
}

// The source of truth is the stored package, not a potentially stale search
// digest. No migration is needed for preexisting mixed-case/scoped manifest IDs.
export function publisherPluginRoutes(ctx: QueryCtx) {
  const cache = createPackageListReadCache();
  const stored = memo((name: string) => getPackageByNormalizedName(ctx, name));
  const owner = memo((pkg: Package) => pluginOwnerHandle(ctx, pkg));
  const publicTarget = memo((pkg: Package) => publicPluginTarget(ctx, pkg));
  const official = memo((id: string) =>
    resolveOfficialPluginId(ctx, id, { cache, maxCandidates: MAX_OFFICIAL_CANDIDATES }),
  );
  const namespace = memo(async (handle: string): Promise<Namespace | null> => {
    const [publishers, users] = await Promise.all([
      ctx.db
        .query("publishers")
        .withIndex("by_handle", (q) => q.eq("handle", handle))
        .take(2),
      ctx.db
        .query("users")
        .withIndex("handle", (q) => q.eq("handle", handle))
        .take(2),
    ]);
    if (publishers.length > 1 || users.length > 1 || (!publishers.length && !users.length))
      return null;
    const [publisher] = publishers;
    const userIds = new Set(
      users
        .filter((u) => !u.personalPublisherId || u.personalPublisherId === publisher?._id)
        .map((u) => u._id),
    );
    if (publisher?.kind === "user" && publisher.linkedUserId) userIds.add(publisher.linkedUserId);
    return { publisherId: publisher?._id, userIds: [...userIds] };
  });

  // First probe one raw prefix per namespace. Reuse the results across cards.
  // '=' terminates a bare key when longer IDs also begin with the same prefix.
  const prefixRows = memo(async (key: string) => {
    const [handle, probe] = key.split("/");
    const exact = probe.endsWith("=");
    const prefix = exact ? probe.slice(0, -1) : probe;
    const ns = await namespace(handle);
    if (!ns) return null;
    const limit = prefix.length === 1 ? MAX_INITIAL_PREFIX_ROWS : MAX_REFINED_PREFIX_ROWS;
    const end = prefix + "\uffff";
    const ranges = ns.userIds.map((userId) =>
      ctx.db
        .query("packages")
        .withIndex("by_ownerUserId_ownerPublisherId_runtimeId_softDeletedAt", (q) => {
          const range = q.eq("ownerUserId", userId).eq("ownerPublisherId", undefined);
          return exact
            ? range.eq("runtimeId", prefix)
            : range.gte("runtimeId", prefix).lt("runtimeId", end);
        })
        .take(limit + 1),
    );
    if (ns.publisherId)
      ranges.push(
        ctx.db
          .query("packages")
          .withIndex("by_ownerPublisherId_runtimeId_softDeletedAt", (q) => {
            const range = q.eq("ownerPublisherId", ns.publisherId);
            return exact
              ? range.eq("runtimeId", prefix)
              : range.gte("runtimeId", prefix).lt("runtimeId", end);
          })
          .take(limit + 1),
      );
    const groups = await Promise.all(ranges);
    return groups.some((rows) => rows.length > limit) ? null : groups.flat();
  });

  const claims = memo(async (path: string) => {
    const [handle, slug] = path.split("/");
    const rows = await prefixRows(handle + "/@");
    if (!rows) return null;
    const candidates = [...rows];
    let probes = 0;
    async function readBare(prefix: string): Promise<boolean> {
      const char = slug[prefix.length];
      for (const c of new Set([char, char.toUpperCase()])) {
        const next = prefix + c;
        if (++probes > MAX_PREFIX_PROBES) return false;
        const exact = next.length === slug.length;
        const group = await prefixRows(handle + "/" + next + (exact ? "=" : ""));
        if (group) candidates.push(...group);
        else if (exact || !(await readBare(next))) return false;
      }
      return true;
    }
    if (!(await readBare(""))) return null;
    let match: Package | null = null;
    for (const pkg of candidates) {
      if (
        pkg.softDeletedAt !== undefined ||
        (pkg.family !== "code-plugin" && pkg.family !== "bundle-plugin") ||
        runtimeTail(pkg.runtimeId) !== slug ||
        normalizePublisherHandle(await owner(pkg)) !== handle
      )
        continue;
      if (pkg.consolidatedInto) {
        // Same-ID predecessors relinquish their shortcut to the target; a
        // distinct-ID predecessor still owns its independent release line.
        const target = await ctx.db.get(pkg.consolidatedInto);
        if (
          target &&
          pkg.ownerPublisherId &&
          target.ownerPublisherId === pkg.ownerPublisherId &&
          target.runtimeId === pkg.runtimeId
        )
          continue;
      }
      // A private or in-review distribution is not returned. Do not promise a
      // permanent URL based on a second claim temporarily being invisible.
      if (match) return null;
      match = pkg;
    }
    return match;
  });

  const existing = memo(async (path: string) => {
    const [handle, slug] = path.split("/");
    const exact = await stored("@" + path);
    if (exact && exact.softDeletedAt === undefined) return exact;
    const legacy = await stored(slug);
    const ownedLegacy =
      legacy && normalizePublisherHandle(await owner(legacy)) === handle ? legacy : null;
    if (ownedLegacy && ownedLegacy.softDeletedAt === undefined) return ownedLegacy;
    // The old web route also recognized curated OpenClaw distribution aliases.
    const alias = handle === "openclaw" && getOpenClawExtensionPackageName(slug);
    if (typeof alias === "string") {
      const pkg = await stored(alias);
      if (
        pkg &&
        pkg.softDeletedAt === undefined &&
        normalizePublisherHandle(await owner(pkg)) === handle
      )
        return pkg;
    }
    // A restore must not redirect an existing permanent link to a different
    // distribution. Live scoped/legacy names above retain their precedence.
    return exact ?? ownedLegacy;
  });

  const skillPath = memo(async (path: string) => {
    const [handle, slug] = path.split("/");
    const ns = await namespace(handle);
    if (!ns) return false;
    // The legacy HTTP detail route falls back to skills. Do not take over
    // their publisher-qualified names, including retained slug reservations.
    const queries = [];
    for (const table of ["skills", "skillSlugAliases"] as const) {
      if (ns.publisherId)
        queries.push(
          ctx.db
            .query(table)
            .withIndex("by_owner_publisher_slug", (q) =>
              q.eq("ownerPublisherId", ns.publisherId).eq("slug", slug),
            )
            .first(),
        );
      for (const userId of ns.userIds)
        queries.push(
          ctx.db
            .query(table)
            .withIndex("by_owner_slug", (q) => q.eq("ownerUserId", userId).eq("slug", slug))
            .first(),
        );
    }
    return (await Promise.all(queries)).some(Boolean);
  });

  const ids = async ({ pkg, ownerHandle }: Target) => {
    const result: {
      name: string;
      ownerHandle: string;
      routeId: string | null;
      officialId: string | null;
    } = { name: pkg.name, ownerHandle, routeId: null, officialId: null };
    const slug = runtimeTail(pkg.runtimeId);
    if (!slug) return result;
    if (
      pkg.isOfficial ||
      pkg.channel === "official" ||
      (await hasOfficialPluginClaim(ctx, pkg, cache))
    ) {
      // The web short resolver normalizes before an exact stored ID lookup;
      // unlike community IDs it does not fold stored case or remove scopes.
      if (
        slug === pkg.runtimeId &&
        slug !== "new" &&
        slug !== "publish" &&
        (await official(slug))?.pkg._id === pkg._id
      )
        result.officialId = slug;
      return result;
    }
    const handle = segment(normalizePublisherHandle(ownerHandle));
    if (!handle || pkg.consolidatedInto) return result;
    const path = handle + "/" + slug;
    const occupying = await existing(path);
    if (occupying && occupying._id !== pkg._id) return result;
    if ((await claims(path))?._id === pkg._id && (occupying || !(await skillPath(path))))
      result.routeId = slug;
    return result;
  };

  return {
    async resolve(ownerHandle: string, requestedSlug: string) {
      const handle = segment(normalizePublisherHandle(ownerHandle));
      const slug = segment(requestedSlug);
      if (!handle || !slug) return null;
      const path = handle + "/" + slug;
      const named = await existing(path);
      const pkg = named ?? (await claims(path));
      const target = pkg && (await publicTarget(pkg));
      if (!target) return null;
      const result = await ids(target);
      // Official short links are global. The optional publisher alias must
      // still respect skills served by the legacy publisher route.
      if (!named && result.officialId === slug && (await skillPath(path))) return null;
      return named || result.routeId === slug || result.officialId === slug ? result : null;
    },
    async forListing(name: string, ownerHandle: string) {
      const normalized = tryNormalizePackageName(name);
      const pkg = normalized && (await stored(normalized));
      const target = pkg && (await publicTarget(pkg));
      if (
        !target ||
        normalizePublisherHandle(target.ownerHandle) !== normalizePublisherHandle(ownerHandle)
      )
        return null;
      return ids(target);
    },
  };
}
