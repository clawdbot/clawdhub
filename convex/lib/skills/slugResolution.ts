import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { isOfficialPublisher } from "../officialPublishers";
import {
  getActiveUserByHandleOrPersonalPublisher,
  getOwnerPublisher,
  getPersonalPublisherForUserOrFallback,
  getPublisherByHandle,
  isPublisherActive,
  normalizePublisherHandle,
} from "../publishers";
import { filterPublicSkillsWithSource, isPublicSkillWithSource } from "../skillSafety";
import { normalizeSkillSlug } from "../skillSlugValidator";

type DbCtx = Pick<QueryCtx | MutationCtx, "db">;
const MAX_LEGACY_OWNER_MATCHES = 25;
const MAX_PUBLISHER_SLUG_MATCHES = 25;

type LegacyResultQuery<T> = {
  take?: (limit: number) => Promise<T[]>;
  unique?: () => Promise<T | null>;
};

export type LegacyAmbiguousSkillMatch = {
  slug: string;
  ownerHandle: string | null;
};

export function normalizeSkillSlugKey(slug: string) {
  return normalizeSkillSlug(slug);
}

export async function resolvePublisherByOwnerHandle(
  ctx: DbCtx,
  ownerHandle: string | undefined | null,
) {
  const requestedOwner = ownerHandle?.trim().replace(/^@+/, "");
  if (requestedOwner?.startsWith("publishers:")) {
    const publisher = await safeGetById(ctx, requestedOwner as Id<"publishers">);
    return {
      requestedHandle: requestedOwner,
      publisher: publisher && !publisher.deletedAt && !publisher.deactivatedAt ? publisher : null,
    };
  }
  if (requestedOwner?.startsWith("users:")) {
    const user = await safeGetById(ctx, requestedOwner as Id<"users">);
    const publisher =
      user && !user.deletedAt && !user.deactivatedAt
        ? await getPersonalPublisherForUserOrFallback(ctx, user)
        : null;
    return {
      requestedHandle: requestedOwner,
      publisher,
    };
  }

  const requestedHandle = normalizePublisherHandle(ownerHandle);
  if (!requestedHandle) {
    return { requestedHandle, publisher: null };
  }

  const materializedPublisher = await getPublisherByHandle(ctx, requestedHandle);
  if (materializedPublisher) {
    return {
      requestedHandle,
      publisher:
        materializedPublisher.deletedAt || materializedPublisher.deactivatedAt
          ? null
          : materializedPublisher,
    };
  }

  const user = await getActiveUserByHandleOrPersonalPublisher(ctx, requestedHandle);
  const fallbackPublisher = user ? await getPersonalPublisherForUserOrFallback(ctx, user) : null;
  return {
    requestedHandle,
    publisher: fallbackPublisher?.handle === requestedHandle ? fallbackPublisher : null,
  };
}

async function safeGetById<TableName extends "publishers" | "users">(
  ctx: DbCtx,
  id: Id<TableName>,
) {
  try {
    return await ctx.db.get(id);
  } catch (error) {
    if (isInvalidConvexIdError(error)) return null;
    throw error;
  }
}

function isInvalidConvexIdError(error: unknown) {
  if (!(error instanceof Error)) return false;
  return /invalid.*id|id.*invalid|not a valid id/i.test(error.message);
}

export async function getSkillBySlugForPublisher(
  ctx: DbCtx,
  slug: string,
  publisher: Doc<"publishers">,
  options?: { onHistoryConflict: "omit" },
) {
  const scopedCandidates = await takeQueryResults<Doc<"skills">>(
    ctx.db
      .query("skills")
      .withIndex("by_owner_publisher_slug", (q) =>
        q.eq("ownerPublisherId", publisher._id).eq("slug", slug),
      ),
    MAX_PUBLISHER_SLUG_MATCHES + 1,
  );
  if (scopedCandidates.length > MAX_PUBLISHER_SLUG_MATCHES) {
    if (options?.onHistoryConflict === "omit") return null;
    throw new Error(
      `Publisher slug history exceeds the safe lookup bound for @${publisher.handle}/${slug}`,
    );
  }
  const activeScopedSkills = scopedCandidates.filter(
    (candidate) => candidate.softDeletedAt === undefined,
  );
  if (activeScopedSkills.length > 1) {
    if (options?.onHistoryConflict === "omit") return null;
    throw new Error(`Active publisher slug invariant violated for @${publisher.handle}/${slug}`);
  }
  if (activeScopedSkills[0]) return activeScopedSkills[0];

  // Retained merge/history rows intentionally share the old owner-scoped slug.
  // Keep a single row discoverable for restore/reclaim, but never guess between
  // multiple deleted lineages when no active canonical row exists.
  const scopedHistory = scopedCandidates;
  if (scopedHistory.length > 1) {
    if (options?.onHistoryConflict === "omit") return null;
    throw new Error(
      `Soft-deleted publisher slug history is ambiguous for @${publisher.handle}/${slug}`,
    );
  }
  if (scopedHistory[0]) return scopedHistory[0];

  const linkedUserId = await getPublisherLegacyOwnerUserId(ctx, publisher);
  if (!linkedUserId) return null;

  const legacySkills = await takeQueryResults<Doc<"skills">>(
    ctx.db
      .query("skills")
      .withIndex("by_owner_slug", (q) => q.eq("ownerUserId", linkedUserId).eq("slug", slug)),
    MAX_LEGACY_OWNER_MATCHES,
  );
  const legacySkill = legacySkills.find(
    (candidate) => !candidate.ownerPublisherId || candidate.ownerPublisherId === publisher._id,
  );
  if (!legacySkill) return null;
  return legacySkill;
}

export async function getSkillSlugAliasBySlugForPublisher(
  ctx: DbCtx,
  slug: string,
  publisher: Doc<"publishers">,
) {
  const scopedAlias = await ctx.db
    .query("skillSlugAliases")
    .withIndex("by_owner_publisher_slug", (q) =>
      q.eq("ownerPublisherId", publisher._id).eq("slug", slug),
    )
    .unique();
  if (scopedAlias) return scopedAlias;

  const linkedUserId = await getPublisherLegacyOwnerUserId(ctx, publisher);
  if (!linkedUserId) return null;

  const legacyAliases = await takeQueryResults<Doc<"skillSlugAliases">>(
    ctx.db
      .query("skillSlugAliases")
      .withIndex("by_owner_slug", (q) => q.eq("ownerUserId", linkedUserId).eq("slug", slug)),
    MAX_LEGACY_OWNER_MATCHES,
  );
  const legacyAlias = legacyAliases.find(
    (candidate) => !candidate.ownerPublisherId || candidate.ownerPublisherId === publisher._id,
  );
  if (!legacyAlias) return null;
  return legacyAlias;
}

async function getPublisherLegacyOwnerUserId(ctx: DbCtx, publisher: Doc<"publishers">) {
  if (publisher.kind !== "user") return null;
  if (publisher.linkedUserId) return publisher.linkedUserId;

  // Compatibility for early personal publisher rows that were materialized
  // before linkedUserId existed. Owner-qualified routes still need to find the
  // ownerUserId-only skill rows those handles represented.
  const user = await getActiveUserByHandleOrPersonalPublisher(ctx, publisher.handle);
  return user?._id ?? null;
}

export async function getSkillSlugAliasBySlugScoped(
  ctx: DbCtx,
  slug: string,
  ownerPublisherId: Id<"publishers">,
  ownerUserId?: Id<"users">,
) {
  const scopedAlias = await ctx.db
    .query("skillSlugAliases")
    .withIndex("by_owner_publisher_slug", (q) =>
      q.eq("ownerPublisherId", ownerPublisherId).eq("slug", slug),
    )
    .unique();
  if (scopedAlias || !ownerUserId) return scopedAlias;

  const legacyAliases = await takeQueryResults<Doc<"skillSlugAliases">>(
    ctx.db
      .query("skillSlugAliases")
      .withIndex("by_owner_slug", (q) => q.eq("ownerUserId", ownerUserId).eq("slug", slug)),
    MAX_LEGACY_OWNER_MATCHES,
  );
  const legacyAlias = legacyAliases.find(
    (candidate) => !candidate.ownerPublisherId || candidate.ownerPublisherId === ownerPublisherId,
  );
  if (!legacyAlias) return null;
  return legacyAlias;
}

export async function resolveLegacySkillBySlugOrAlias(
  ctx: DbCtx,
  slug: string,
  options: { includeSoftDeleted?: boolean; ownerHandle?: string } = {},
) {
  const normalizedSlug = normalizeSkillSlugKey(slug);
  const emptyResult = {
    requestedSlug: normalizedSlug,
    resolvedSlug: null,
    skill: null,
    alias: null,
    ambiguous: false,
    ambiguousMatches: [] as LegacyAmbiguousSkillMatch[],
  };
  if (!normalizedSlug) return emptyResult;

  // A full page is not the whole slug. Returning the only visible public row
  // would hide a publisher stored after the oldest 25.
  const directPage = await takeQueryResults<Doc<"skills">>(
    ctx.db.query("skills").withIndex("by_slug", (q) => q.eq("slug", normalizedSlug)),
    MAX_LEGACY_OWNER_MATCHES + 1,
  );
  const aliasPage = await takeQueryResults<Doc<"skillSlugAliases">>(
    ctx.db.query("skillSlugAliases").withIndex("by_slug", (q) => q.eq("slug", normalizedSlug)),
    MAX_LEGACY_OWNER_MATCHES + 1,
  );
  const slugPageOverflow =
    directPage.length > MAX_LEGACY_OWNER_MATCHES || aliasPage.length > MAX_LEGACY_OWNER_MATCHES;
  const directCandidates = slugPageOverflow
    ? directPage.slice(0, MAX_LEGACY_OWNER_MATCHES)
    : directPage;
  const directSkills = options.includeSoftDeleted
    ? directCandidates
    : directCandidates.filter((skill) => !skill.softDeletedAt);

  const aliases = slugPageOverflow ? aliasPage.slice(0, MAX_LEGACY_OWNER_MATCHES) : aliasPage;
  const aliasMatches = (
    await Promise.all(
      aliases.map(async (alias) => {
        const skill = await ctx.db.get(alias.skillId);
        if (!skill || (!options.includeSoftDeleted && skill.softDeletedAt)) return null;
        return { alias, skill };
      }),
    )
  ).filter(
    (entry): entry is { alias: Doc<"skillSlugAliases">; skill: Doc<"skills"> } => entry !== null,
  );
  const unscopedCandidateSkills = uniqueSkills([
    ...directSkills,
    ...aliasMatches.map((entry) => entry.skill),
  ]);
  const candidateSkills = options.ownerHandle
    ? await filterLegacySkillsByOwnerHandle(ctx, unscopedCandidateSkills, options.ownerHandle)
    : unscopedCandidateSkills;
  // A bare lookup must not guess from a truncated page. An owner-qualified
  // caller, including admin cleanup of a banned legacy owner, still resolves
  // that owner's row when it is inside the page.
  if (slugPageOverflow && !options.ownerHandle) {
    const ambiguousMatches = await buildLegacyAmbiguousSkillMatches(ctx, unscopedCandidateSkills);
    return {
      ...emptyResult,
      ambiguous: true,
      ambiguousMatches:
        ambiguousMatches.length > 0
          ? ambiguousMatches
          : [{ slug: normalizedSlug, ownerHandle: null }],
    };
  }
  const selectedSkill = await selectLegacySkillMatch(ctx, candidateSkills, options);
  if (selectedSkill === "ambiguous") {
    const ambiguousMatches = await buildLegacyAmbiguousSkillMatches(ctx, candidateSkills);
    if (ambiguousMatches.length === 0) return emptyResult;
    return {
      ...emptyResult,
      ambiguous: true,
      ambiguousMatches,
    };
  }
  if (!selectedSkill) return emptyResult;
  const directSkill = directSkills.find((skill) => skill._id === selectedSkill._id);
  if (directSkill) {
    return {
      requestedSlug: normalizedSlug,
      resolvedSlug: directSkill.slug,
      skill: directSkill,
      alias: null,
      ambiguous: false,
      ambiguousMatches: [] as LegacyAmbiguousSkillMatch[],
    };
  }
  const alias = aliasMatches.find((entry) => entry.skill._id === selectedSkill._id)?.alias;
  if (!alias) return emptyResult;

  return {
    requestedSlug: normalizedSlug,
    resolvedSlug: selectedSkill.slug,
    skill: selectedSkill,
    alias,
    ambiguous: false,
    ambiguousMatches: [] as LegacyAmbiguousSkillMatch[],
  };
}

async function filterLegacySkillsByOwnerHandle(
  ctx: DbCtx,
  skills: Doc<"skills">[],
  ownerHandle: string,
) {
  const normalizedOwnerHandle = normalizePublisherHandle(ownerHandle);
  if (!normalizedOwnerHandle) return [];

  const matches = await Promise.all(
    skills.map(async (skill) => {
      if (skill.ownerPublisherId) {
        const publisher = await ctx.db.get(skill.ownerPublisherId);
        return normalizePublisherHandle(publisher?.handle) === normalizedOwnerHandle ? skill : null;
      }

      // Legacy personal skills may outlive a banned user and predate materialized publishers.
      // Compare normalized stored casing without requiring the owner to be active.
      const user = await ctx.db.get(skill.ownerUserId);
      return normalizePublisherHandle(user?.handle) === normalizedOwnerHandle ? skill : null;
    }),
  );
  return matches.filter((skill): skill is Doc<"skills"> => skill !== null);
}

function uniqueSkills(skills: Doc<"skills">[]) {
  const byId = new Map<Id<"skills">, Doc<"skills">>();
  for (const skill of skills) byId.set(skill._id, skill);
  return Array.from(byId.values());
}

async function officialSkillTarget(ctx: DbCtx, skill: Doc<"skills"> | null) {
  if (!skill || !(await isPublicSkillWithSource(ctx, skill))) return null;
  // An explicitly owned skill must not inherit the uploader's personal badge
  // if the owning org has been removed or deactivated.
  const owner = skill.ownerPublisherId
    ? await ctx.db.get(skill.ownerPublisherId)
    : await getOwnerPublisher(ctx, skill);
  if (!owner?.handle || !isPublisherActive(owner)) return null;
  const badge = await ctx.db
    .query("skillBadges")
    .withIndex("by_skill_kind", (q) => q.eq("skillId", skill._id).eq("kind", "official"))
    .first();
  if (
    !badge &&
    !(
      owner.kind === "org" &&
      skill.ownerPublisherId === owner._id &&
      (await isOfficialPublisher(ctx, owner))
    )
  )
    return null;
  return { kind: "skill" as const, ownerHandle: owner.handle, slug: skill.slug };
}

type OfficialSkillShortcutMatch = NonNullable<Awaited<ReturnType<typeof officialSkillTarget>>> & {
  skillId: Id<"skills">;
};

// Each page attests only to the public matches it read, never to uniqueness of
// a caller-selected range. The web helper reads the entire range at one snapshot.
export async function readOfficialSkillShortcutMatches(
  ctx: DbCtx,
  {
    slug: rawSlug,
    source,
    cursor,
  }: { slug: string; source: "exact" | "alias"; cursor: string | null },
) {
  const slug = normalizeSkillSlugKey(rawSlug);
  const matches: OfficialSkillShortcutMatch[] = [];
  if (!slug || slug.includes("/") || slug.startsWith("@")) return { matches, nextCursor: null };
  const table = source === "exact" ? "skills" : "skillSlugAliases";
  const page = await ctx.db
    .query(table)
    .withIndex("by_slug", (q) => q.eq("slug", slug))
    .paginate({ cursor, numItems: MAX_LEGACY_OWNER_MATCHES, maximumBytesRead: 512 * 1024 });
  for (const row of page.page) {
    const skill = "skillId" in row ? await ctx.db.get(row.skillId) : row;
    if (!skill || matches.some((match) => match.skillId === skill._id)) continue;
    const target = await officialSkillTarget(ctx, skill);
    if (target) matches.push({ ...target, skillId: skill._id });
    if (matches.length === 2) break; // Already ambiguous; no need to hydrate more candidates.
  }
  return { matches, nextCursor: page.isDone ? null : page.continueCursor };
}

const SKILL_CURSOR_PREFIX = "skill-shortcut:";

export function isSkillShortcutCursor(cursor: string | null) {
  return !!cursor?.startsWith(SKILL_CURSOR_PREFIX);
}

// Web package shortcuts only. API and CLI slug lookup retain their own
// ambiguity contract. Prefer an exact live slug to a historical alias, with
// stable index order breaking ties between equally official skills.
export async function resolveOfficialSkillShortcut(
  ctx: DbCtx,
  rawSlug: string,
  cursor: string | null = null,
) {
  const slug = normalizeSkillSlugKey(rawSlug);
  const empty = { target: null, nextCursor: null };
  // Match historical stored slugs, not the stricter validator for new writes.
  if (!slug || slug.includes("/") || slug.startsWith("@")) return empty;

  for (const table of ["skills", "skillSlugAliases"] as const) {
    const prefix = SKILL_CURSOR_PREFIX + table + ":";
    if (cursor && !cursor.startsWith(prefix)) continue;
    const query = ctx.db.query(table).withIndex("by_slug", (q) => q.eq("slug", slug));
    const limit = MAX_LEGACY_OWNER_MATCHES;
    // On the usual short collision set finish inside the caller's last plugin
    // page. Convex allows one native pagination per query; if the range is
    // larger, continue it on a fresh request with an opaque native cursor.
    const page = cursor
      ? await query.paginate({ numItems: limit, cursor: cursor.slice(prefix.length) || null })
      : { page: await query.take(limit + 1), isDone: true, continueCursor: "" };
    if (!cursor && page.page.length > limit) return { target: null, nextCursor: prefix };
    for (const row of page.page) {
      const target = await officialSkillTarget(
        ctx,
        "skillId" in row ? await ctx.db.get(row.skillId) : row,
      );
      if (target) return { target, nextCursor: null };
    }
    if (!page.isDone) return { target: null, nextCursor: prefix + page.continueCursor };
    cursor = null;
  }
  return empty;
}

async function selectLegacySkillMatch(
  ctx: DbCtx,
  skills: Doc<"skills">[],
  options: { includeSoftDeleted?: boolean } = {},
) {
  if (skills.length <= 1) return skills[0] ?? null;
  const selectableSkills = options.includeSoftDeleted
    ? skills
    : await filterPublicSkillsWithSource(ctx, skills);
  if (selectableSkills.length === 1) return selectableSkills[0];
  const openClawMatches = [];
  for (const skill of selectableSkills) {
    const owner = await getOwnerPublisher(ctx, {
      ownerPublisherId: skill.ownerPublisherId,
      ownerUserId: skill.ownerUserId,
    });
    if (owner?.handle === "openclaw") openClawMatches.push(skill);
  }
  if (openClawMatches.length === 1) return openClawMatches[0];
  return "ambiguous";
}

async function takeQueryResults<T>(query: LegacyResultQuery<T>, limit: number) {
  if (query.take) return query.take(limit);
  const unique = await query.unique?.();
  return unique ? [unique] : [];
}

async function buildLegacyAmbiguousSkillMatches(
  ctx: DbCtx,
  skills: Doc<"skills">[],
): Promise<LegacyAmbiguousSkillMatch[]> {
  const matches: LegacyAmbiguousSkillMatch[] = [];
  const seen = new Set<string>();
  for (const skill of skills) {
    if (!(await isPublicSkillWithSource(ctx, skill))) continue;
    const owner = await getOwnerPublisher(ctx, {
      ownerPublisherId: skill.ownerPublisherId,
      ownerUserId: skill.ownerUserId,
    });
    const ownerHandle = owner?.handle ?? null;
    const key = `${ownerHandle ?? ""}/${skill.slug}`;
    if (seen.has(key)) continue;
    seen.add(key);
    matches.push({ slug: skill.slug, ownerHandle });
  }
  return matches;
}
