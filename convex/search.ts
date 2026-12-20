import {
  getCatalogTopicSlugs,
  INTERNAL_UNCATEGORIZED_CATEGORY,
  isSkillCategorySlug,
  normalizeCatalogTopic,
  resolveStoredSkillCategories,
  type SkillCategorySlug,
} from "clawhub-schema/catalogMetadata";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx, QueryCtx } from "./_generated/server";
import { action, internalAction, internalQuery } from "./functions";
import {
  getOfficialSkillOwner,
  isEffectivelyOfficialSkill,
  isSkillHighlighted,
  isSkillOfficial,
} from "./lib/badges";
import {
  buildExternalCanonicalResult,
  buildNativeCanonicalResult,
  classifyCanonicalSkillSearchMatch,
  compareCanonicalSkillSearchCandidates,
  compareCanonicalSkillSearchPriority,
  type CanonicalSkillSearchCandidate,
  type CanonicalSkillSearchResult,
  type ExternalSkillSearchDigest,
} from "./lib/canonicalSkillSearch";
import { CANONICAL_SKILL_SEARCH_BOUNDS } from "./lib/canonicalSkillSearchBounds";
import { recordCatalogSearchFacts } from "./lib/catalogSearchObservations";
import { generateEmbedding, generateEmbeddings } from "./lib/embeddings";
import { getExternalFeaturedSkills } from "./lib/featuredPolicy";
import { toDayKey } from "./lib/leaderboards";
import { toPublicPublisherWithOfficial } from "./lib/officialPublishers";
import type { HydratableSkill, PublicPublisher } from "./lib/public";
import { toPublicSkill } from "./lib/public";
import {
  hasResolvablePublicBrowseVersionFromState,
  shouldExcludeSkillFromPublicBrowse,
} from "./lib/publicBrowse";
import {
  getActiveUserByHandleOrPersonalPublisher,
  getOwnerPublisher,
  getPublisherByHandle,
} from "./lib/publishers";
import { searchInsightSource } from "./lib/searchInsights";
import { isCuratedSearchResult } from "./lib/searchRanking";
import {
  matchesAllTokens,
  matchesExactTokens,
  matchesExploratoryTokenPrefixes,
  tokenize,
} from "./lib/searchText";
import { isSkillSuspicious } from "./lib/skillSafety";
import {
  digestToHydratableSkill,
  digestToOwnerInfo,
  getFirstSearchToken,
  normalizeSkillSearchText,
} from "./lib/skillSearchDigestProjection";
import { isSearchableSkillSlugShape, normalizeSkillSlug } from "./lib/skillSlugValidator";
import { isPublicSkillsShMirrorDigest } from "./lib/skillsShMirrorPublic";
import { getSkillsShPublicCatalogEnabledHandler } from "./rolloutCapabilities";

type OwnerInfo = { ownerHandle: string | null; owner: PublicPublisher | null };

function makeOwnerInfoGetter(ctx: Pick<QueryCtx, "db">) {
  const ownerCache = new Map<string, Promise<OwnerInfo>>();
  return async (
    { ownerUserId, ownerPublisherId }: Pick<HydratableSkill, "ownerUserId" | "ownerPublisherId">,
    digest?: Doc<"skillSearchDigest"> | null,
  ) => {
    const preResolved = digest && digestToOwnerInfo(digest);
    if (preResolved?.owner) {
      const publisher = await getOfficialSkillOwner(ctx, ownerPublisherId);
      if (!publisher) return preResolved;
      return {
        ...preResolved,
        owner: {
          ...preResolved.owner,
          kind: publisher.kind,
          linkedUserId: publisher.linkedUserId,
          official: true,
        },
      };
    }
    const cacheKey = String(ownerPublisherId ?? ownerUserId);
    const cached = ownerCache.get(cacheKey);
    if (cached) return cached;
    const ownerPromise = getOwnerPublisher(ctx, {
      ownerPublisherId,
      ownerUserId,
    }).then(async (ownerDoc) => {
      const owner = await toPublicPublisherWithOfficial(ctx, ownerDoc);
      return {
        ownerHandle: owner?.handle ?? null,
        owner,
      };
    });
    ownerCache.set(cacheKey, ownerPromise);
    return ownerPromise;
  };
}

type SkillSearchEntry = {
  embeddingId?: Id<"skillEmbeddings">;
  skill: NonNullable<ReturnType<typeof toPublicSkill>>;
  version: Doc<"skillVersions"> | null;
  ownerHandle: string | null;
  owner: PublicPublisher | null;
};

type SearchMatch = {
  rankTier: number;
};

type SearchResult = SkillSearchEntry &
  SearchMatch & {
    score: number;
    semanticScore: number;
    candidateRelevance: CanonicalSkillSearchCandidate["relevance"];
  };
type PublicSearchResult = SkillSearchEntry & {
  score: number;
  semanticScore: number;
};

function isCuratedSkillSearchEntry(entry: SkillSearchEntry): boolean {
  return isCuratedSearchResult({
    // Existing publisher/endorsement ranking is separate from Official-only eligibility.
    isOfficial: entry.owner?.official === true || isSkillOfficial(entry.skill),
    featured: isSkillHighlighted(entry.skill),
  });
}

const EXACT_SLUG_BOOST = 2.5;
const SLUG_TOKEN_BOOST = 1.4;
const SLUG_PREFIX_BOOST = 0.8;
const NAME_EXACT_BOOST = 1.1;
const NAME_PREFIX_BOOST = 0.6;
const FALLBACK_SCAN_LIMIT = 2000;
const MIN_FALLBACK_SCAN_LIMIT = 100;
const FALLBACK_RECALL_MULTIPLIER = 2;
const MIN_STABLE_SEARCH_RECALL_LIMIT = 100;
const MAX_DIRECT_SKILL_SEARCH_CANDIDATES = 100;
const MAX_DIRECT_SKILL_FULL_TEXT_CANDIDATES = 40;
const MAX_DIRECT_SKILL_TOPIC_CANDIDATES = 100;
// Scoped direct recall fans out across up to nine indexed reads in one query.
// Keep each source small enough that the aggregate stays below Convex read limits.
const MAX_FILTERED_DIRECT_SKILL_SCAN_CANDIDATES = 250;
const MIN_VECTOR_SEARCH_CANDIDATES = 50;
const MAX_VECTOR_SEARCH_CANDIDATES = CANONICAL_SKILL_SEARCH_BOUNDS.vectorCandidateLimit;
const MAX_EXACT_SLUG_MATCHES = 25;
const EXPLORATORY_SEARCH_MIN_TOKEN_LENGTH = 3;

function getNextCandidateLimit(current: number, max: number) {
  const next = Math.min(current * 2, max);
  return next > current ? next : null;
}

function getLexicalBoost(queryTokens: string[], displayName: string, slug: string) {
  const slugTokens = tokenize(slug);
  const nameTokens = tokenize(displayName);

  let boost = 0;
  const normalizedQuery = queryTokens.join("-");
  if (normalizedQuery === slug) {
    boost += EXACT_SLUG_BOOST;
  } else if (matchesAllTokens(queryTokens, slugTokens, (candidate, query) => candidate === query)) {
    boost += SLUG_TOKEN_BOOST;
  } else if (
    matchesAllTokens(queryTokens, slugTokens, (candidate, query) => candidate.startsWith(query))
  ) {
    boost += SLUG_PREFIX_BOOST;
  }

  if (matchesAllTokens(queryTokens, nameTokens, (candidate, query) => candidate === query)) {
    boost += NAME_EXACT_BOOST;
  } else if (
    matchesAllTokens(queryTokens, nameTokens, (candidate, query) => candidate.startsWith(query))
  ) {
    boost += NAME_PREFIX_BOOST;
  }

  return boost;
}

function scoreSkillResult(
  queryTokens: string[],
  vectorScore: number,
  displayName: string,
  slug: string,
) {
  const lexicalBoost = getLexicalBoost(queryTokens, displayName, slug);
  return vectorScore + lexicalBoost;
}

function classifySkillMatch(
  query: string,
  queryTokens: string[],
  skill: Pick<HydratableSkill, "displayName" | "slug" | "summary" | "categories" | "topics">,
  semanticScore = 0,
): SearchMatch | null {
  const needle = query.toLowerCase();
  const normalizedSlugQuery = queryTokens.join("-");
  const slug = skill.slug.toLowerCase();
  const display = skill.displayName.toLowerCase();
  const slugTokens = tokenize(slug);
  const displayTokens = tokenize(display);

  if (slug === normalizedSlugQuery || slug === needle || display === needle) {
    return { rankTier: 0 };
  }
  if (slug.startsWith(normalizedSlugQuery) || slug.startsWith(needle)) {
    return { rankTier: 1 };
  }
  if (display.startsWith(needle)) {
    return { rankTier: 1 };
  }
  if (matchesAllTokens(queryTokens, [...slugTokens, ...displayTokens], (a, b) => a === b)) {
    return { rankTier: 1 };
  }
  if (matchesAllTokens(queryTokens, [...slugTokens, ...displayTokens], (a, b) => a.startsWith(b))) {
    return { rankTier: 1 };
  }
  const taxonomyQuery = normalizeCatalogTopic(query);
  const categories = (skill.categories ?? []).filter(
    (category) => category !== INTERNAL_UNCATEGORIZED_CATEGORY,
  );
  const topicSlugs = getCatalogTopicSlugs(skill.topics);
  if (taxonomyQuery && (categories.includes(taxonomyQuery) || topicSlugs.includes(taxonomyQuery))) {
    return { rankTier: 2 };
  }
  if (
    matchesExploratoryTokenPrefixes(
      queryTokens,
      [...categories, ...(skill.topics ?? [])],
      EXPLORATORY_SEARCH_MIN_TOKEN_LENGTH,
    )
  ) {
    return { rankTier: 2 };
  }
  if (
    matchesExploratoryTokenPrefixes(
      queryTokens,
      [skill.summary],
      EXPLORATORY_SEARCH_MIN_TOKEN_LENGTH,
    )
  ) {
    return { rankTier: 3 };
  }
  if (semanticScore >= 0.55) {
    return { rankTier: 4 };
  }
  return null;
}

function compareSkillTrust(a: SkillSearchEntry, b: SkillSearchEntry) {
  return Number(Boolean(b.owner?.official)) - Number(Boolean(a.owner?.official));
}

function mergeUniqueBySkillId(primary: SkillSearchEntry[], fallback: SkillSearchEntry[]) {
  if (fallback.length === 0) return primary;
  const out = [...primary];
  const seen = new Set(primary.map((entry) => entry.skill._id));
  for (const entry of fallback) {
    if (seen.has(entry.skill._id)) continue;
    seen.add(entry.skill._id);
    out.push(entry);
  }
  return out;
}

function matchesCatalogTopic(skill: Pick<HydratableSkill, "topics">, topic: string | undefined) {
  return !topic || getCatalogTopicSlugs(skill.topics).includes(topic);
}

function normalizeSkillCategoryFilter(categorySlug: string | undefined) {
  if (categorySlug === undefined) return undefined;
  const normalized = categorySlug.trim().toLowerCase();
  return isSkillCategorySlug(normalized) ? normalized : null;
}

function matchesCatalogFilters(
  skill: Parameters<typeof resolveStoredSkillCategories>[0] & Pick<HydratableSkill, "topics">,
  categorySlug: SkillCategorySlug | undefined,
  topic: string | undefined,
) {
  return (
    (!categorySlug || resolveStoredSkillCategories(skill).includes(categorySlug)) &&
    matchesCatalogTopic(skill, topic)
  );
}

function matchesCreatedAfter(
  skill: Pick<HydratableSkill, "createdAt">,
  cutoff: number | undefined,
) {
  return cutoff === undefined || skill.createdAt >= cutoff;
}

function matchesNativeSearchEligibility(
  { skill, owner }: Pick<SkillSearchEntry, "skill" | "owner">,
  args: Pick<SkillSearchArgs, "officialOnly" | "createdAfter">,
) {
  return (
    (!args.officialOnly || isEffectivelyOfficialSkill(skill, owner)) &&
    matchesCreatedAfter(skill, args.createdAfter)
  );
}

function toPublicSearchSkill(skill: HydratableSkill) {
  if (shouldExcludeSkillFromPublicBrowse(skill)) return null;
  return toPublicSkill({
    ...skill,
    categories: resolveStoredSkillCategories(skill),
  });
}

type SkillDigestCandidateQuery = {
  take: (limit: number) => Promise<Doc<"skillSearchDigest">[]>;
};
type SkillDigestCandidateQueryFactory = () => SkillDigestCandidateQuery;
type SkillDigestRead = { rows?: Promise<Doc<"skillSearchDigest">[]> };

// Apply eligibility before the per-index result limit, so unqualified matches
// cannot crowd out later Official skills within the bounded candidate window.
function makeDigestCandidateSelector(
  officialOnly: boolean | undefined,
  getOwnerInfo: ReturnType<typeof makeOwnerInfoGetter>,
) {
  return async (rows: Doc<"skillSearchDigest">[], limit: number) => {
    if (!officialOnly) return rows.slice(0, limit);
    const selected: Doc<"skillSearchDigest">[] = [];
    for (const batch of chunkValues(rows, 64)) {
      const eligible = await Promise.all(
        batch.map(async (digest) => {
          if (isSkillOfficial(digest)) return true;
          if (!digest.ownerPublisherId) return false;
          // Grant and revocation both take effect without rewriting the digest.
          return isEffectivelyOfficialSkill(digest, (await getOwnerInfo(digest, digest)).owner);
        }),
      );
      selected.push(...batch.filter((_, index) => eligible[index]));
      if (selected.length >= limit) break;
    }
    return selected.slice(0, limit);
  };
}

async function collectFilteredSkillDigestCandidates(
  createQuery: SkillDigestCandidateQueryFactory,
  opts: {
    limit: number;
    scanLimit: number;
    matches: (digest: Doc<"skillSearchDigest">) => boolean;
    selectEligible: ReturnType<typeof makeDigestCandidateSelector>;
  },
  sharedRead?: SkillDigestRead,
) {
  // Convex permits only one paginated read per query function. Use one bounded
  // take so the several recall indexes can be searched in the same transaction.
  const candidates = sharedRead?.rows ?? createQuery().take(opts.scanLimit);
  if (sharedRead) sharedRead.rows = candidates;
  return opts.selectEligible((await candidates).filter(opts.matches), opts.limit);
}

function isSlugLikeQuery(query: string) {
  // Lenient shape check used by the read path: pattern + upper length cap only.
  // The min-length floor and reserved-word blocklist are intentionally omitted
  // so legacy rows (grandfathered short/reserved slugs) remain discoverable via
  // the exact-slug fast path. Write paths still go through assertValidSkillSlug.
  return isSearchableSkillSlugShape(query);
}

function prefixUpperBound(value: string) {
  return `${value}\uffff`;
}

const skillSearchArgs = {
  query: v.string(),
  limit: v.optional(v.number()),
  mode: v.optional(v.literal("exact")),
  officialOnly: v.optional(v.boolean()),
  highlightedOnly: v.optional(v.boolean()),
  nonSuspiciousOnly: v.optional(v.boolean()),
  excludePendingScan: v.optional(v.boolean()),
  categorySlug: v.optional(v.string()),
  topic: v.optional(v.string()),
};

const nativeSkillSearchArgs = {
  ...skillSearchArgs,
  createdAfter: v.optional(v.number()),
};

type SkillSearchArgs = {
  query: string;
  limit?: number;
  mode?: "exact";
  highlightedOnly?: boolean;
  nonSuspiciousOnly?: boolean;
  excludePendingScan?: boolean;
  categorySlug?: string;
  topic?: string;
  officialOnly?: boolean;
  createdAfter?: number;
};

async function settleSearchReads<T extends readonly unknown[]>(
  reads: [...T],
): Promise<{ [K in keyof T]: Awaited<T[K]> }> {
  // Finish already-started sibling reads before propagating a failure out of
  // the action. Promise.all retains the tuple types and rejects partial results.
  await Promise.allSettled(reads);
  return Promise.all(reads);
}

const nativeSkillSearch = {
  async handler(
    ctx: ActionCtx,
    args: SkillSearchArgs,
    preparedVector?: number[] | null,
    preparedFallback?: () => Promise<SkillSearchEntry[]>,
  ): Promise<PublicSearchResult[]> {
    const query = args.query.trim();
    if (!query) return [];
    const categorySlug = normalizeSkillCategoryFilter(args.categorySlug);
    if (categorySlug === null) return [];
    const topic = args.topic === undefined ? undefined : normalizeCatalogTopic(args.topic);
    if (args.topic !== undefined && !topic) return [];
    const queryTokens = tokenize(query);
    if (queryTokens.length === 0) return [];
    if (args.mode === "exact") {
      const exactLimit = Math.min(
        Math.max(Math.trunc(args.limit ?? 10), 1),
        MAX_EXACT_SLUG_MATCHES,
      );
      const exactSlugMatches = isSlugLikeQuery(query.toLowerCase())
        ? ((await ctx.runQuery(internal.search.getExactSkillSlugMatch, {
            slug: query.toLowerCase(),
            nonSuspiciousOnly: args.nonSuspiciousOnly,
            categorySlug,
            topic,
            officialOnly: args.officialOnly,
            createdAfter: args.createdAfter,
          })) as SkillSearchEntry[])
        : [];
      return exactSlugMatches
        .filter(
          (entry) =>
            (!args.highlightedOnly || isSkillHighlighted(entry.skill)) &&
            (!args.excludePendingScan || entry.skill.githubScanStatus !== "pending") &&
            matchesNativeSearchEligibility(entry, args),
        )
        .sort(compareSkillTrust)
        .slice(0, exactLimit)
        .map((entry) => ({
          ...entry,
          score: EXACT_SLUG_BOOST,
          semanticScore: 0,
        }));
    }
    const limit = args.limit ?? 10;
    // Keep ordinary first-page and load-more requests ranking the same recall pool
    // before slicing, so expanding the display limit does not reshuffle the prefix.
    const recallLimit = Math.max(limit, MIN_STABLE_SEARCH_RECALL_LIMIT);
    const directMatchesRead = settleSearchReads([
      isSlugLikeQuery(query)
        ? (ctx.runQuery(internal.search.getExactSkillSlugMatch, {
            slug: query.toLowerCase(),
            nonSuspiciousOnly: args.nonSuspiciousOnly,
            categorySlug,
            topic,
            officialOnly: args.officialOnly,
            createdAfter: args.createdAfter,
          }) as Promise<SkillSearchEntry[] | SkillSearchEntry | null>)
        : Promise.resolve([]),
      ctx.runQuery(internal.search.directPrefixSkillMatches, {
        query,
        highlightedOnly: args.highlightedOnly,
        nonSuspiciousOnly: args.nonSuspiciousOnly,
        categorySlug,
        topic,
        officialOnly: args.officialOnly,
        createdAfter: args.createdAfter,
      }) as Promise<SkillSearchEntry[]>,
    ]).then(([rawExactSlugMatches, rawDirectPrefixMatches]) => {
      const exactSlugMatches = (
        Array.isArray(rawExactSlugMatches)
          ? rawExactSlugMatches
          : rawExactSlugMatches
            ? [rawExactSlugMatches]
            : []
      ).filter(
        (entry) =>
          (!args.highlightedOnly || isSkillHighlighted(entry.skill)) &&
          (!args.excludePendingScan || entry.skill.githubScanStatus !== "pending") &&
          matchesNativeSearchEligibility(entry, args),
      );
      const directPrefixMatches = rawDirectPrefixMatches.filter(
        (entry) =>
          (!args.excludePendingScan || entry.skill.githubScanStatus !== "pending") &&
          matchesNativeSearchEligibility(entry, args),
      );
      return exactSlugMatches.length > 0
        ? mergeUniqueBySkillId(exactSlugMatches, directPrefixMatches)
        : directPrefixMatches;
    });
    const readFallback = () =>
      preparedFallback
        ? preparedFallback()
        : (ctx.runQuery(internal.search.lexicalFallbackSkills, {
            query,
            queryTokens,
            limit: Math.min(
              Math.max(recallLimit * FALLBACK_RECALL_MULTIPLIER, MIN_FALLBACK_SCAN_LIMIT),
              FALLBACK_SCAN_LIMIT,
            ),
            highlightedOnly: args.highlightedOnly,
            nonSuspiciousOnly: args.nonSuspiciousOnly,
            excludePendingScan: args.excludePendingScan,
            skipExactSlugLookup: true,
            categorySlug,
            topic,
            officialOnly: args.officialOnly,
            createdAfter: args.createdAfter,
          }) as Promise<SkillSearchEntry[]>);
    let earlyFallback: Promise<SkillSearchEntry[] | null> | undefined;
    const maybeStartFallback = (maxVectorMatches: number) => {
      // Report workers coordinate their own fallback batch. For ordinary
      // search, each distinct vector id can hydrate at most one match. Start
      // fallback only when even the upper bound cannot fill the recall pool.
      if (preparedFallback || maxVectorMatches >= recallLimit) return;
      earlyFallback = directMatchesRead.then((directMatches) =>
        directMatches.length + maxVectorMatches < recallLimit ? readFallback() : null,
      );
      // Defer failure propagation until both primary lanes are settled.
      void earlyFallback.catch(() => {});
    };

    const [
      directMatches,
      {
        exactMatches: semanticMatches,
        scoreById: vectorScoresById,
        scoreBySkillId: vectorScoresBySkillId,
      },
    ] = await settleSearchReads([
      directMatchesRead,
      (async () => {
        let vector: number[] | null;
        try {
          vector = preparedVector === undefined ? await generateEmbedding(query) : preparedVector;
        } catch (error) {
          console.warn("Search embedding generation failed, falling back to lexical search", error);
          vector = null;
        }
        // Keep the vector pool bounded; exact slug, prefix, and lexical fallback cover
        // literal recall without hydrating hundreds of semantic candidates per search.
        const maxCandidate = Math.min(
          Math.max(limit * 4, MIN_VECTOR_SEARCH_CANDIDATES),
          MAX_VECTOR_SEARCH_CANDIDATES,
        );
        let candidateLimit = Math.min(
          Math.max(limit * 2, MIN_VECTOR_SEARCH_CANDIDATES),
          maxCandidate,
        );
        let hydrated: SkillSearchEntry[] = [];
        const seenEmbeddingIds = new Set<Id<"skillEmbeddings">>();
        let scoreById = new Map<Id<"skillEmbeddings">, number>();
        const scoreBySkillId = new Map<Id<"skills">, number>();
        let exactMatches: SkillSearchEntry[] = [];

        if (vector) {
          while (candidateLimit <= maxCandidate) {
            const results = await ctx.vectorSearch("skillEmbeddings", "by_embedding", {
              vector,
              limit: candidateLimit,
              filter: (q) =>
                q.or(q.eq("visibility", "latest"), q.eq("visibility", "latest-approved")),
            });

            // Only hydrate embedding IDs we haven't seen yet (incremental).
            // Track all attempted IDs, not just successful hydrations, to avoid
            // re-hydrating filtered-out entries (soft-deleted, suspicious) each loop.
            const newEmbeddingIds = results
              .map((r) => r._id)
              .filter((id) => !seenEmbeddingIds.has(id));
            for (const id of newEmbeddingIds) seenEmbeddingIds.add(id);
            const nextLimit =
              results.length < candidateLimit
                ? null
                : getNextCandidateLimit(candidateLimit, maxCandidate);
            if (nextLimit === null) maybeStartFallback(seenEmbeddingIds.size);

            if (newEmbeddingIds.length > 0) {
              const newEntries = (await ctx.runQuery(internal.search.hydrateResults, {
                embeddingIds: newEmbeddingIds,
                nonSuspiciousOnly: args.nonSuspiciousOnly,
                categorySlug,
                topic,
                officialOnly: args.officialOnly,
                createdAfter: args.createdAfter,
              })) as SkillSearchEntry[];
              hydrated = [...hydrated, ...newEntries];
            }

            for (const result of results) {
              scoreById.set(result._id, result._score);
            }

            for (const entry of hydrated) {
              if (!entry.embeddingId) continue;
              const score = scoreById.get(entry.embeddingId);
              if (score !== undefined) scoreBySkillId.set(entry.skill._id, score);
            }

            // Skills already have badges from their docs (via toPublicSkill).
            // No need for a separate badge table lookup.
            const filtered = hydrated.filter(
              (entry) =>
                (!args.highlightedOnly || isSkillHighlighted(entry.skill)) &&
                (!args.excludePendingScan || entry.skill.githubScanStatus !== "pending") &&
                matchesNativeSearchEligibility(entry, args),
            );

            exactMatches = filtered.filter((entry) =>
              matchesExactTokens(queryTokens, [
                entry.skill.displayName,
                entry.skill.slug,
                entry.skill.summary,
                ...(entry.skill.categories ?? []),
                ...(entry.skill.topics ?? []),
              ]),
            );

            if (exactMatches.length >= recallLimit || nextLimit === null) break;
            candidateLimit = nextLimit;
          }
        }

        return { exactMatches, scoreById, scoreBySkillId };
      })(),
    ]).catch(async (error: unknown) => {
      if (earlyFallback) await Promise.allSettled([earlyFallback]);
      throw error;
    });
    const primaryMatches = mergeUniqueBySkillId(directMatches, semanticMatches);

    const fallbackMatches =
      primaryMatches.length >= recallLimit ? [] : ((await earlyFallback) ?? (await readFallback()));
    const mergedMatches = mergeUniqueBySkillId(primaryMatches, fallbackMatches).filter(
      (entry) =>
        matchesCatalogFilters(entry.skill, categorySlug, topic) &&
        (!args.excludePendingScan || entry.skill.githubScanStatus !== "pending") &&
        matchesNativeSearchEligibility(entry, args),
    );

    const rankedMatches = mergedMatches
      .map((entry): SearchResult | null => {
        const vectorScore = entry.embeddingId
          ? (vectorScoresById.get(entry.embeddingId) ??
            vectorScoresBySkillId.get(entry.skill._id) ??
            0)
          : (vectorScoresBySkillId.get(entry.skill._id) ?? 0);
        const match = classifySkillMatch(query, queryTokens, entry.skill, vectorScore);
        if (!match) return null;
        const candidateRelevance = classifyCanonicalSkillSearchMatch(query, {
          identities: [entry.skill.slug],
          name: entry.skill.displayName,
          slug: entry.skill.slug,
          taxonomy: [...(entry.skill.categories ?? []), ...(entry.skill.topics ?? [])],
          summary: entry.skill.summary ?? null,
          semanticScore: vectorScore,
        });
        if (!candidateRelevance) return null;
        return {
          ...entry,
          ...match,
          candidateRelevance,
          semanticScore: vectorScore,
          score: scoreSkillResult(
            queryTokens,
            vectorScore,
            entry.skill.displayName,
            entry.skill.slug,
          ),
        };
      })
      .filter((entry): entry is SearchResult => Boolean(entry?.skill))
      .sort(
        (a, b) =>
          Number(isCuratedSkillSearchEntry(b)) - Number(isCuratedSkillSearchEntry(a)) ||
          a.candidateRelevance.tier - b.candidateRelevance.tier ||
          b.candidateRelevance.lexicalScore - a.candidateRelevance.lexicalScore ||
          b.candidateRelevance.semanticScore - a.candidateRelevance.semanticScore ||
          compareSkillTrust(a, b) ||
          b.skill.updatedAt - a.skill.updatedAt,
      )
      .slice(0, limit);
    return rankedMatches.map(
      ({ rankTier: _rankTier, candidateRelevance: _candidateRelevance, ...entry }) => entry,
    );
  },
};

export const searchNativeSkills: ReturnType<typeof action> = action({
  args: { ...nativeSkillSearchArgs, searchSource: v.optional(searchInsightSource) },
  handler: async (ctx, { searchSource, ...args }) => {
    const results = await nativeSkillSearch.handler(ctx, args);
    // This native read serves filtered homepage shelves, not merged catalog search.
    // Convex actions have no Request abort signal; only completed responses are recorded.
    if (args.highlightedOnly || args.officialOnly || args.createdAfter !== undefined)
      await recordCatalogSearchFacts(ctx, {
        source: searchSource,
        artifactKind: "skill",
        query: args.query,
        category: args.categorySlug,
        topic: args.topic,
        filtered: true,
        officialResults: results.map((entry) =>
          isEffectivelyOfficialSkill(entry.skill, entry.owner),
        ),
      });
    return results;
  },
});

type RollingSkillUsage = {
  skillId: Id<"skills">;
  installs: number;
  bookmarks: number;
};

const CANONICAL_NATIVE_CANDIDATE_LIMIT = CANONICAL_SKILL_SEARCH_BOUNDS.nativeCandidateLimit;
const CANONICAL_RESULT_LIMIT_MAX = CANONICAL_SKILL_SEARCH_BOUNDS.resultLimit;
const ROLLING_ADOPTION_DAYS = CANONICAL_SKILL_SEARCH_BOUNDS.rollingAdoptionDays;
// Twenty candidates read at most 1,200 daily rows. Keep this well below the
// query CPU ceiling: production-shaped 40-skill batches had intermittent 1s timeouts.
const ROLLING_USAGE_QUERY_BATCH_SIZE = CANONICAL_SKILL_SEARCH_BOUNDS.rollingUsageBatchSize;

function chunkValues<T>(values: T[], size: number) {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
}

function parseQualifiedSearchIdentity(query: string) {
  const normalized = query.trim().replace(/^@/, "").toLowerCase();
  const external = normalized.startsWith("skills-sh:")
    ? normalized.slice("skills-sh:".length)
    : normalized.startsWith("skills-sh/")
      ? normalized.slice("skills-sh/".length)
      : normalized.includes("/")
        ? normalized
        : null;
  const segments = normalized.split("/").filter(Boolean);
  return {
    native: segments.length === 2 ? { owner: segments[0], slug: segments[1] } : null,
    external,
  };
}

async function readCanonicalSkillCandidates(
  ctx: ActionCtx,
  args: SkillSearchArgs,
  preparedVector?: number[] | null,
  preparedFallback?: () => Promise<SkillSearchEntry[]>,
) {
  const query = args.query.trim();
  if (!query) return [];
  const qualified = parseQualifiedSearchIdentity(query);
  const nativeArgs = {
    ...args,
    limit: CANONICAL_NATIVE_CANDIDATE_LIMIT,
  };
  const [nativeMatches, qualifiedNativeMatches, externalMatches] = await settleSearchReads([
    nativeSkillSearch.handler(ctx, nativeArgs, preparedVector, preparedFallback),
    qualified.native
      ? (ctx.runQuery(internal.search.getOwnerQualifiedSkillMatch, {
          ...qualified.native,
          nonSuspiciousOnly: args.nonSuspiciousOnly,
          highlightedOnly: args.highlightedOnly,
          categorySlug: args.categorySlug,
          topic: args.topic,
        }) as Promise<SkillSearchEntry[]>)
      : Promise.resolve([]),
    args.officialOnly
      ? Promise.resolve([])
      : (ctx.runQuery(internal.search.getExternalSkillSearchCandidates, {
          query,
          highlightedOnly: args.highlightedOnly,
          categorySlug: args.categorySlug,
          topic: args.topic,
          ...(qualified.external ? { exactExternalId: qualified.external } : {}),
        }) as Promise<ExternalSkillSearchDigest[]>),
  ]);

  const nativeById = new Map<string, PublicSearchResult>();
  for (const entry of [...qualifiedNativeMatches, ...nativeMatches]) {
    if (args.excludePendingScan && entry.skill.githubScanStatus === "pending") continue;
    if (!matchesNativeSearchEligibility(entry, args)) continue;
    nativeById.set(String(entry.skill._id), {
      ...entry,
      semanticScore: "semanticScore" in entry ? Number(entry.semanticScore) : 0,
      score: "score" in entry ? Number(entry.score) : 0,
    });
  }
  const candidates = [
    ...[...nativeById.values()].map((entry) => buildNativeCanonicalResult(entry, query)),
    ...externalMatches.map((digest) => buildExternalCanonicalResult(digest, query)),
  ]
    .filter(
      (result): result is CanonicalSkillSearchResult & CanonicalSkillSearchCandidate =>
        result !== null,
    )
    .filter((result) => args.mode !== "exact" || result.slug.toLowerCase() === query.toLowerCase())
    .sort(compareCanonicalSkillSearchPriority);
  const limit = Math.min(Math.max(Math.trunc(args.limit ?? 10), 1), CANONICAL_RESULT_LIMIT_MAX);
  const cutoff = candidates[limit - 1];
  // Adoption only breaks ties after curation and relevance. Keep the entire
  // boundary tie, including external rows, so pruning cannot change a winner.
  return cutoff
    ? candidates.filter((row) => compareCanonicalSkillSearchPriority(row, cutoff) <= 0)
    : candidates;
}

async function readCanonicalSkillUsage(
  ctx: ActionCtx,
  candidates: CanonicalSkillSearchCandidate[],
) {
  const endDay = toDayKey(Date.now());
  const usageRows: RollingSkillUsage[] = [];
  const batches = chunkValues(
    [
      ...new Set(
        candidates
          .filter((row) => row.source === "clawhub")
          .map((row) => row.id.slice("clawhub:".length) as Id<"skills">),
      ),
    ],
    ROLLING_USAGE_QUERY_BATCH_SIZE,
  );
  // Each transaction retains the existing 20-skill/1,200-daily-row ceiling.
  for (const group of chunkValues(batches, 8)) {
    usageRows.push(
      ...(
        await settleSearchReads(
          group.map(
            (skillIds) =>
              ctx.runQuery(internal.search.getRollingSkillSearchUsage, {
                skillIds,
                startDay: endDay - (ROLLING_ADOPTION_DAYS - 1),
                endDay,
              }) as Promise<RollingSkillUsage[]>,
          ),
        )
      ).flat(),
    );
  }
  const usageBySkill = new Map(usageRows.map((usage) => [String(usage.skillId), usage]));

  return usageBySkill;
}

function rankCanonicalSkillCandidates<T extends CanonicalSkillSearchCandidate>(
  args: SkillSearchArgs,
  candidates: T[],
  usageBySkill: Map<string, RollingSkillUsage>,
) {
  const limit = Math.min(Math.max(Math.trunc(args.limit ?? 10), 1), CANONICAL_RESULT_LIMIT_MAX);
  const ranked = candidates
    .map((row) => {
      const usage =
        row.source === "clawhub" ? usageBySkill.get(row.id.slice("clawhub:".length)) : undefined;
      return usage
        ? {
            ...row,
            rolling60DayInstalls: usage.installs,
            bookmarks: usage.bookmarks,
          }
        : row;
    })
    .sort(compareCanonicalSkillSearchCandidates)
    .slice(0, limit);

  return ranked;
}

export async function runCanonicalSkillSearch(
  ctx: ActionCtx,
  args: SkillSearchArgs,
): Promise<CanonicalSkillSearchResult[]> {
  const candidates = await readCanonicalSkillCandidates(ctx, args);
  return rankCanonicalSkillCandidates(
    args,
    candidates,
    await readCanonicalSkillUsage(ctx, candidates),
  ).map(({ relevance: _relevance, rolling60DayInstalls, bookmarks, ...result }) => ({
    ...result,
    metrics:
      result.source === "clawhub"
        ? { ...result.metrics, rolling60DayInstalls, bookmarks }
        : result.metrics,
  }));
}

export const searchSkills: ReturnType<typeof action> = action({
  args: skillSearchArgs,
  handler: runCanonicalSkillSearch,
});

function createReportFallbackReads(ctx: ActionCtx) {
  type Pending = {
    query: string;
    resolve: (rows: SkillSearchEntry[]) => void;
    reject: (error: unknown) => void;
  };
  // Each of the eight workers leaves preparation exactly once, by requesting
  // fallback or finishing without it. Flush only then; rich results never scan.
  let preparing = 0;
  let pending: Pending[] = [];
  let failed: { error: unknown } | undefined;
  const flush = () => {
    if (preparing || !pending.length) return;
    const group = pending;
    pending = [];
    void ctx
      .runQuery(internal.search.lexicalFallbackSkillsBatchInternal, {
        queries: group.map(({ query }) => query),
      })
      .then(
        (rows: SkillSearchEntry[][]) => group.forEach((entry, index) => entry.resolve(rows[index])),
        (error: unknown) => group.forEach((entry) => entry.reject(error)),
      );
  };
  return {
    start(query: string) {
      preparing++;
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        preparing--;
        flush();
      };
      return {
        read: () =>
          new Promise<SkillSearchEntry[]>((resolve, reject) => {
            if (failed) reject(failed.error);
            else pending.push({ query, resolve, reject });
            finish();
          }),
        finish,
      };
    },
    stop(error: unknown) {
      // Reject queued work; dispatched waiters stay bound to their query so
      // the caller's worker drain also waits for already-started transactions.
      failed = { error };
      for (const entry of pending) entry.reject(error);
      pending = [];
    },
  };
}

// Reports inspect at most 100 terms. Reuse one embedding request and one
// usage read per distinct skill while keeping the ordinary search ranking owner.
export const searchPublicDiscoveryBatchInternal = internalAction({
  args: { queries: v.array(v.string()) },
  handler: async (ctx, { queries }): Promise<Array<{ query: string; identities: string[] }>> => {
    if (queries.length > 100 || queries.some((query) => !query || query.length > 256))
      throw new Error("Maximum 100 bounded queries");
    const inputs = [
      ...new Set(
        queries.map((query) => query.trim()).filter((query) => tokenize(query).length > 0),
      ),
    ];
    let vectors: number[][] | null;
    try {
      vectors = await generateEmbeddings(inputs);
    } catch (error) {
      console.warn("Search embedding generation failed, falling back to lexical search", error);
      vectors = null;
    }
    const vectorByQuery = new Map(inputs.map((query, index) => [query, vectors?.[index] ?? null]));
    const candidates: CanonicalSkillSearchCandidate[][] = Array(queries.length);
    let next = 0;
    const fallbackReads = createReportFallbackReads(ctx);
    await settleSearchReads(
      Array.from({ length: Math.min(queries.length, 8) }, async () => {
        try {
          while (next < queries.length) {
            const index = next++;
            const query = queries[index];
            const fallback = fallbackReads.start(query.trim());
            let rows;
            try {
              rows = await readCanonicalSkillCandidates(
                ctx,
                { query, limit: 3 },
                vectorByQuery.get(query.trim()) ?? null,
                fallback.read,
              );
            } catch (error) {
              fallbackReads.stop(error);
              throw error;
            } finally {
              fallback.finish();
            }
            // Keep at most eight rich recall pools within the action's 64 MB budget.
            // Across queries retain ranking facts only, then deduplicate adoption reads.
            candidates[index] = rows.map(
              ({
                id,
                source,
                relevance,
                official,
                featured,
                rolling60DayInstalls,
                bookmarks,
                updatedAt,
              }) => ({
                id,
                source,
                relevance,
                official,
                featured,
                rolling60DayInstalls,
                bookmarks,
                updatedAt,
              }),
            );
          }
        } catch (error) {
          // Stop admitting reads after a failed recall; drain the current workers
          // before rejecting so no partial report or detached queue survives.
          next = queries.length;
          throw error;
        }
      }),
    );
    const usage = await readCanonicalSkillUsage(ctx, candidates.flat());
    return queries.map((query, index) => ({
      query,
      identities: rankCanonicalSkillCandidates({ query, limit: 3 }, candidates[index], usage).map(
        (row) => row.id,
      ),
    }));
  },
});

export const getExactSkillSlugMatch = internalQuery({
  args: {
    slug: v.string(),
    nonSuspiciousOnly: v.optional(v.boolean()),
    highlightedOnly: v.optional(v.boolean()),
    categorySlug: v.optional(v.string()),
    topic: v.optional(v.string()),
    officialOnly: v.optional(v.boolean()),
    createdAfter: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<SkillSearchEntry[]> => {
    const categorySlug = normalizeSkillCategoryFilter(args.categorySlug);
    if (categorySlug === null) return [];
    const topic = args.topic === undefined ? undefined : normalizeCatalogTopic(args.topic);
    if (args.topic !== undefined && !topic) return [];
    const skills = await ctx.db
      .query("skills")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .take(MAX_EXACT_SLUG_MATCHES);
    const getOwnerInfo = makeOwnerInfoGetter(ctx);

    const entries = await Promise.all(
      skills.map(async (skill) => {
        if (skill.softDeletedAt) return null;
        if (args.nonSuspiciousOnly && isSkillSuspicious(skill)) return null;
        if (args.highlightedOnly && !isSkillHighlighted(skill)) return null;
        if (!matchesCatalogFilters(skill, categorySlug, topic)) return null;
        if (!matchesCreatedAfter(skill, args.createdAfter)) return null;
        if (!(await hasResolvablePublicBrowseVersionFromState(ctx, skill, undefined))) return null;

        const resolved = await getOwnerInfo(skill);
        if (args.officialOnly && !isEffectivelyOfficialSkill(skill, resolved.owner)) return null;
        const publicSkill = toPublicSearchSkill(skill);
        if (!publicSkill || !resolved.owner) return null;

        const entry: SkillSearchEntry = {
          skill: publicSkill,
          version: null as Doc<"skillVersions"> | null,
          ownerHandle: resolved.ownerHandle,
          owner: resolved.owner,
        };
        return entry;
      }),
    );

    return entries.filter((entry): entry is SkillSearchEntry => entry !== null);
  },
});

export const getOwnerQualifiedSkillMatch = internalQuery({
  args: {
    owner: v.string(),
    slug: v.string(),
    nonSuspiciousOnly: v.optional(v.boolean()),
    highlightedOnly: v.optional(v.boolean()),
    categorySlug: v.optional(v.string()),
    topic: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<SkillSearchEntry[]> => {
    const categorySlug = normalizeSkillCategoryFilter(args.categorySlug);
    if (categorySlug === null) return [];
    const topic = args.topic === undefined ? undefined : normalizeCatalogTopic(args.topic);
    if (args.topic !== undefined && !topic) return [];
    const publisher = await getPublisherByHandle(ctx, args.owner);
    let skill = publisher
      ? await ctx.db
          .query("skills")
          .withIndex("by_owner_publisher_slug", (q) =>
            q.eq("ownerPublisherId", publisher._id).eq("slug", args.slug),
          )
          .unique()
      : null;
    if (!skill) {
      const user = await getActiveUserByHandleOrPersonalPublisher(ctx, args.owner);
      if (!user) return [];
      skill = await ctx.db
        .query("skills")
        .withIndex("by_owner_slug", (q) => q.eq("ownerUserId", user._id).eq("slug", args.slug))
        .unique();
    }
    if (!skill || skill.softDeletedAt) return [];
    if (args.nonSuspiciousOnly && isSkillSuspicious(skill)) return [];
    if (args.highlightedOnly && !isSkillHighlighted(skill)) return [];
    if (!matchesCatalogFilters(skill, categorySlug, topic)) return [];
    if (!(await hasResolvablePublicBrowseVersionFromState(ctx, skill, undefined))) return [];
    const directOwner =
      publisher && skill.ownerPublisherId === publisher._id
        ? await toPublicPublisherWithOfficial(ctx, publisher)
        : null;
    const resolved = directOwner
      ? { ownerHandle: directOwner.handle ?? null, owner: directOwner }
      : await makeOwnerInfoGetter(ctx)(skill);
    const publicSkill = toPublicSearchSkill(skill);
    if (!resolved.owner || !publicSkill) return [];
    return [
      {
        skill: publicSkill,
        version: null,
        ownerHandle: resolved.ownerHandle,
        owner: resolved.owner,
      },
    ];
  },
});

const MAX_EXTERNAL_SEARCH_CANDIDATES_PER_INDEX =
  CANONICAL_SKILL_SEARCH_BOUNDS.externalCandidateLimitPerIndex;

export const getExternalSkillSearchCandidates = internalQuery({
  args: {
    query: v.string(),
    exactExternalId: v.optional(v.string()),
    highlightedOnly: v.optional(v.boolean()),
    categorySlug: v.optional(v.string()),
    topic: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<ExternalSkillSearchDigest[]> => {
    if (!(await getSkillsShPublicCatalogEnabledHandler(ctx))) return [];
    const selections = await getExternalFeaturedSkills(ctx);
    const featuredIds = new Set(selections.map((item) => item.externalId));
    const categorySlug = normalizeSkillCategoryFilter(args.categorySlug);
    if (categorySlug === null) return [];
    const topic = args.topic === undefined ? undefined : normalizeCatalogTopic(args.topic);
    if (args.topic !== undefined && !topic) return [];
    const normalizedQuery = normalizeSkillSearchText(args.query);
    if (!normalizedQuery) return [];
    const firstToken = getFirstSearchToken(args.query);
    const upperBound = prefixUpperBound(normalizedQuery);
    const firstTokenUpperBound = firstToken ? prefixUpperBound(firstToken) : null;

    const [exact, slug, displayName, slugFirstToken, displayNameFirstToken, fullText] =
      args.highlightedOnly
        ? [null, [], [], [], [], []]
        : await Promise.all([
            args.exactExternalId
              ? ctx.db
                  .query("skillsShMirrorDigests")
                  .withIndex("by_external_id", (q) => q.eq("externalId", args.exactExternalId!))
                  .unique()
              : Promise.resolve(null),
            ctx.db
              .query("skillsShMirrorDigests")
              .withIndex("by_active_visible_installable_fresh_slug", (q) =>
                q
                  .eq("active", true)
                  .eq("publicVisible", true)
                  .eq("installable", true)
                  .eq("sourceFreshnessStatus", "observed-only")
                  .gte("normalizedSlug", normalizedQuery)
                  .lt("normalizedSlug", upperBound),
              )
              .take(MAX_EXTERNAL_SEARCH_CANDIDATES_PER_INDEX),
            ctx.db
              .query("skillsShMirrorDigests")
              .withIndex("by_active_visible_installable_fresh_display", (q) =>
                q
                  .eq("active", true)
                  .eq("publicVisible", true)
                  .eq("installable", true)
                  .eq("sourceFreshnessStatus", "observed-only")
                  .gte("normalizedDisplayName", normalizedQuery)
                  .lt("normalizedDisplayName", upperBound),
              )
              .take(MAX_EXTERNAL_SEARCH_CANDIDATES_PER_INDEX),
            firstTokenUpperBound
              ? ctx.db
                  .query("skillsShMirrorDigests")
                  .withIndex("by_active_visible_installable_fresh_slug_token", (q) =>
                    q
                      .eq("active", true)
                      .eq("publicVisible", true)
                      .eq("installable", true)
                      .eq("sourceFreshnessStatus", "observed-only")
                      .gte("normalizedSlugFirstToken", firstToken)
                      .lt("normalizedSlugFirstToken", firstTokenUpperBound),
                  )
                  .take(MAX_EXTERNAL_SEARCH_CANDIDATES_PER_INDEX)
              : Promise.resolve([]),
            firstTokenUpperBound
              ? ctx.db
                  .query("skillsShMirrorDigests")
                  .withIndex("by_active_visible_installable_fresh_display_token", (q) =>
                    q
                      .eq("active", true)
                      .eq("publicVisible", true)
                      .eq("installable", true)
                      .eq("sourceFreshnessStatus", "observed-only")
                      .gte("normalizedDisplayNameFirstToken", firstToken)
                      .lt("normalizedDisplayNameFirstToken", firstTokenUpperBound),
                  )
                  .take(MAX_EXTERNAL_SEARCH_CANDIDATES_PER_INDEX)
              : Promise.resolve([]),
            ctx.db
              .query("skillsShMirrorDigests")
              .withSearchIndex("search_by_search_text", (q) =>
                q
                  .search("searchText", args.query)
                  .eq("active", true)
                  .eq("publicVisible", true)
                  .eq("installable", true)
                  .eq("sourceFreshnessStatus", "observed-only"),
              )
              .take(MAX_EXTERNAL_SEARCH_CANDIDATES_PER_INDEX),
          ]);

    const candidates = args.highlightedOnly
      ? (
          await Promise.all(
            selections.map((item) =>
              ctx.db
                .query("skillsShMirrorDigests")
                .withIndex("by_external_id", (q) => q.eq("externalId", item.externalId))
                .unique(),
            ),
          )
        ).filter((item): item is Doc<"skillsShMirrorDigests"> => item !== null)
      : [
          ...(exact ? [exact] : []),
          ...slug,
          ...displayName,
          ...slugFirstToken,
          ...displayNameFirstToken,
          ...fullText,
        ];
    const seen = new Set<string>();
    // Index text and ingestion metadata can dwarf the public fields. Project
    // here so ordinary search and report actions never receive those bodies.
    return candidates
      .filter((digest) => {
        if (seen.has(digest.externalId)) return false;
        seen.add(digest.externalId);
        if (!isPublicSkillsShMirrorDigest(digest)) return false;
        if (
          categorySlug &&
          !(digest.inferredCategories ?? []).some((category) => category === categorySlug)
        ) {
          return false;
        }
        if (topic && !getCatalogTopicSlugs(digest.inferredTopics).includes(topic)) return false;
        return true;
      })
      .map((digest) => ({
        externalId: digest.externalId,
        featured: featuredIds.has(digest.externalId),
        displayName: digest.displayName,
        slug: digest.slug,
        inferredCategories: digest.inferredCategories,
        inferredTopics: digest.inferredTopics,
        searchSummary: digest.searchSummary,
        owner: digest.owner,
        sourceHost: digest.sourceHost,
        lastObservedAt: digest.lastObservedAt,
        sourceUrl: digest.sourceUrl,
        repo: digest.repo,
        upstreamInstalls: digest.upstreamInstalls,
        upstreamScanners: digest.upstreamScanners,
      }));
  },
});

export const getRollingSkillSearchUsage = internalQuery({
  args: {
    skillIds: v.array(v.id("skills")),
    startDay: v.number(),
    endDay: v.number(),
  },
  handler: async (ctx, args): Promise<RollingSkillUsage[]> => {
    if (args.skillIds.length > ROLLING_USAGE_QUERY_BATCH_SIZE) {
      throw new Error(`skillIds exceeds ${ROLLING_USAGE_QUERY_BATCH_SIZE}`);
    }
    return await Promise.all(
      args.skillIds.map(async (skillId) => {
        const rows = await ctx.db
          .query("skillDailyStats")
          .withIndex("by_skill_day", (q) =>
            q.eq("skillId", skillId).gte("day", args.startDay).lte("day", args.endDay),
          )
          .take(ROLLING_ADOPTION_DAYS);
        return {
          skillId,
          installs: rows.reduce((total, row) => total + Math.max(0, row.installs), 0),
          bookmarks: rows.reduce((total, row) => total + Math.max(0, row.bookmarks ?? 0), 0),
        };
      }),
    );
  },
});

const SKILL_PREFIX_FIELDS = {
  slug: "normalizedSlug",
  display_name: "normalizedDisplayName",
  slug_first_token: "normalizedSlugFirstToken",
  display_name_first_token: "normalizedDisplayNameFirstToken",
} as const;

export const directPrefixSkillMatches = internalQuery({
  args: {
    query: v.string(),
    highlightedOnly: v.optional(v.boolean()),
    nonSuspiciousOnly: v.optional(v.boolean()),
    categorySlug: v.optional(v.string()),
    topic: v.optional(v.string()),
    officialOnly: v.optional(v.boolean()),
    createdAfter: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<SkillSearchEntry[]> => {
    const categorySlug = normalizeSkillCategoryFilter(args.categorySlug);
    if (categorySlug === null) return [];
    const topic = args.topic === undefined ? undefined : normalizeCatalogTopic(args.topic);
    if (args.topic !== undefined && !topic) return [];
    const normalizedQuery = normalizeSkillSearchText(args.query);
    if (!normalizedQuery) return [];
    const firstToken = getFirstSearchToken(args.query);
    const queryTokens = tokenize(args.query);
    const topicQuery = normalizeCatalogTopic(args.query);
    const exactRecallTopics = [
      ...new Set([topicQuery, topic].filter((value): value is string => !!value)),
    ];
    const getOwnerInfo = makeOwnerInfoGetter(ctx);
    const selectEligible = makeDigestCandidateSelector(args.officialOnly, getOwnerInfo);
    // Curated, exact topic and prefix topic windows can reference the same skill.
    // Share the lookup, not the window membership or its candidate budget.
    const digestReads = new Map<Id<"skills">, Promise<Doc<"skillSearchDigest"> | null>>();
    const loadDigest = (skillId: Id<"skills">) => {
      const cached = digestReads.get(skillId);
      if (cached) return cached;
      const read = ctx.db
        .query("skillSearchDigest")
        .withIndex("by_skill", (q) => q.eq("skillId", skillId))
        .unique();
      digestReads.set(skillId, read);
      return read;
    };
    const tokenMatches = new Map<Id<"skillSearchDigest">, boolean>();
    const directMatches = new Map<Id<"skillSearchDigest">, boolean>();
    const passesAllQueryTokens = (digest: Doc<"skillSearchDigest">) => {
      const cached = tokenMatches.get(digest._id);
      if (cached !== undefined) return cached;
      const matches =
        queryTokens.length === 0 ||
        matchesExactTokens(queryTokens, [
          digest.displayName,
          digest.slug,
          digest.summary,
          ...(digest.categories ?? []),
          ...(digest.topics ?? []),
        ]);
      tokenMatches.set(digest._id, matches);
      return matches;
    };
    const matchesSharedRecallFilters = (digest: Doc<"skillSearchDigest">) =>
      !shouldExcludeSkillFromPublicBrowse(digest) &&
      (!args.highlightedOnly || isSkillHighlighted(digest)) &&
      matchesCreatedAfter(digest, args.createdAfter) &&
      matchesCatalogFilters(digest, categorySlug, topic);
    const matchesDirectRecallFilters = (digest: Doc<"skillSearchDigest">) => {
      // Keep each index's independent quota, but evaluate the same complete
      // digest only once in this transaction, even if every text index finds it.
      const cached = directMatches.get(digest._id);
      if (cached !== undefined) return cached;
      const matches = matchesSharedRecallFilters(digest) && passesAllQueryTokens(digest);
      directMatches.set(digest._id, matches);
      return matches;
    };
    const matchesCuratedRecallFilters = (digest: Doc<"skillSearchDigest">) => {
      if (!matchesSharedRecallFilters(digest)) return false;
      return (
        classifyCanonicalSkillSearchMatch(args.query, {
          identities: [digest.slug],
          name: digest.displayName,
          slug: digest.slug,
          taxonomy: [...(digest.categories ?? []), ...(digest.topics ?? [])],
          summary: digest.summary ?? null,
        }) !== null
      );
    };
    const readCuratedRows = () =>
      (args.nonSuspiciousOnly
        ? ctx.db
            .query("curatedSkillSearchDigest")
            .withIndex("by_nonsuspicious_updated", (q) =>
              q.eq("softDeletedAt", undefined).eq("isSuspicious", false),
            )
        : ctx.db
            .query("curatedSkillSearchDigest")
            .withIndex("by_active_updated", (q) => q.eq("softDeletedAt", undefined))
      )
        .order("desc")
        .take(MAX_FILTERED_DIRECT_SKILL_SCAN_CANDIDATES);
    const loadCuratedDigests = async (rows: Awaited<ReturnType<typeof readCuratedRows>>) => {
      const digests = await Promise.all(rows.map((row) => loadDigest(row.skillId)));
      return selectEligible(
        digests.filter(
          (digest): digest is Doc<"skillSearchDigest"> =>
            digest !== null && matchesCuratedRecallFilters(digest),
        ),
        rows.length,
      );
    };
    const needsExpandedRecall = Boolean(
      categorySlug ||
      topic ||
      args.highlightedOnly ||
      args.officialOnly ||
      args.createdAfter !== undefined ||
      queryTokens.length > 1,
    );
    const directScanLimit = (candidateLimit: number) =>
      needsExpandedRecall ? MAX_FILTERED_DIRECT_SKILL_SCAN_CANDIDATES : candidateLimit;
    const readTopicRows = (recallTopic: string, usePrefix: boolean, limit: number) => {
      const createQuery = () =>
        args.nonSuspiciousOnly
          ? ctx.db
              .query("skillTopicSearchDigest")
              .withIndex("by_nonsuspicious_topic_updated", (q) =>
                usePrefix
                  ? q
                      .eq("softDeletedAt", undefined)
                      .eq("isSuspicious", false)
                      .gte("topic", recallTopic)
                      .lt("topic", prefixUpperBound(recallTopic))
                  : q
                      .eq("softDeletedAt", undefined)
                      .eq("isSuspicious", false)
                      .eq("topic", recallTopic),
              )
              .order("desc")
          : ctx.db
              .query("skillTopicSearchDigest")
              .withIndex("by_active_topic_updated", (q) =>
                usePrefix
                  ? q
                      .eq("softDeletedAt", undefined)
                      .gte("topic", recallTopic)
                      .lt("topic", prefixUpperBound(recallTopic))
                  : q.eq("softDeletedAt", undefined).eq("topic", recallTopic),
              )
              .order("desc");
      const scanLimit = needsExpandedRecall ? MAX_FILTERED_DIRECT_SKILL_SCAN_CANDIDATES : limit;
      return createQuery().take(scanLimit);
    };
    const loadTopicDigests = async (
      rows: Awaited<ReturnType<typeof readTopicRows>>,
      limit: number,
    ) => {
      const digests = await Promise.all(rows.map((row) => loadDigest(row.skillId)));
      return selectEligible(
        digests.filter(
          (digest): digest is Doc<"skillSearchDigest"> =>
            digest !== null && matchesDirectRecallFilters(digest),
        ),
        limit,
      );
    };

    const upperBound = prefixUpperBound(normalizedQuery);
    const firstTokenUpperBound = firstToken ? prefixUpperBound(firstToken) : null;
    const collectDirectCandidates = (
      createQuery: SkillDigestCandidateQueryFactory,
      limit: number,
    ) => ({ rows: createQuery().take(directScanLimit(limit)), limit });

    const collectPrefixCandidates = (
      suffix: keyof typeof SKILL_PREFIX_FIELDS,
      lowerBound: string,
      upperExclusive: string,
    ) => {
      const field = SKILL_PREFIX_FIELDS[suffix];
      return collectDirectCandidates(
        () =>
          args.nonSuspiciousOnly
            ? ctx.db
                .query("skillSearchDigest")
                .withIndex(`by_nonsuspicious_normalized_${suffix}` as const, (q) =>
                  q
                    .eq("softDeletedAt", undefined)
                    .eq("isSuspicious", false)
                    .gte(field, lowerBound)
                    .lt(field, upperExclusive),
                )
            : ctx.db
                .query("skillSearchDigest")
                .withIndex(`by_active_normalized_${suffix}` as const, (q) =>
                  q.eq("softDeletedAt", undefined).gte(field, lowerBound).lt(field, upperExclusive),
                ),
        MAX_DIRECT_SKILL_SEARCH_CANDIDATES,
      );
    };

    const directSources = [
      collectPrefixCandidates("slug", normalizedQuery, upperBound),
      collectPrefixCandidates("display_name", normalizedQuery, upperBound),
      firstTokenUpperBound
        ? collectPrefixCandidates("slug_first_token", firstToken, firstTokenUpperBound)
        : { rows: Promise.resolve([]), limit: 0 },
      firstTokenUpperBound
        ? collectPrefixCandidates("display_name_first_token", firstToken, firstTokenUpperBound)
        : { rows: Promise.resolve([]), limit: 0 },
      // Full-text search on displayName — matches any token at any position.
      // Resolves Bug (non-first-token undiscoverable) by leveraging the
      // Convex inverted index added in `search_by_display_name`.
      collectDirectCandidates(
        () =>
          args.nonSuspiciousOnly
            ? ctx.db
                .query("skillSearchDigest")
                .withSearchIndex("search_by_display_name", (q) =>
                  q
                    .search("displayName", args.query)
                    .eq("softDeletedAt", undefined)
                    .eq("isSuspicious", false),
                )
            : ctx.db
                .query("skillSearchDigest")
                .withSearchIndex("search_by_display_name", (q) =>
                  q.search("displayName", args.query).eq("softDeletedAt", undefined),
                ),
        MAX_DIRECT_SKILL_FULL_TEXT_CANDIDATES,
      ),
      // Full-text search on slug — same rationale, covers slug middle/tail tokens
      // (e.g. "yijian" or "vision" inside "baidu-yijian-vision").
      collectDirectCandidates(
        () =>
          args.nonSuspiciousOnly
            ? ctx.db
                .query("skillSearchDigest")
                .withSearchIndex("search_by_slug", (q) =>
                  q
                    .search("slug", args.query)
                    .eq("softDeletedAt", undefined)
                    .eq("isSuspicious", false),
                )
            : ctx.db
                .query("skillSearchDigest")
                .withSearchIndex("search_by_slug", (q) =>
                  q.search("slug", args.query).eq("softDeletedAt", undefined),
                ),
        MAX_DIRECT_SKILL_FULL_TEXT_CANDIDATES,
      ),
    ];
    const [curatedRows, directPages, exactTopicPages] = await Promise.all([
      readCuratedRows(),
      Promise.all(directSources.map((source) => source.rows)),
      Promise.all(
        exactRecallTopics.map((recallTopic) =>
          readTopicRows(recallTopic, false, MAX_DIRECT_SKILL_TOPIC_CANDIDATES),
        ),
      ),
    ]);
    // These index reads return complete canonical digests from the same
    // transaction. Only indirect IDs not already present require a lookup.
    for (const page of directPages) {
      for (const digest of page) {
        if (!digestReads.has(digest.skillId)) {
          digestReads.set(digest.skillId, Promise.resolve(digest));
        }
      }
    }
    const [curatedDigests, directDigestPages, exactTopicDigestPages] = await Promise.all([
      loadCuratedDigests(curatedRows),
      Promise.all(
        directPages.map((page, index) =>
          selectEligible(page.filter(matchesDirectRecallFilters), directSources[index].limit),
        ),
      ),
      Promise.all(
        exactTopicPages.map((page) => loadTopicDigests(page, MAX_DIRECT_SKILL_TOPIC_CANDIDATES)),
      ),
    ]);
    const queryExactTopicDigests = topicQuery
      ? (exactTopicDigestPages[exactRecallTopics.indexOf(topicQuery)] ?? [])
      : [];
    const prefixTopicDigests =
      topicQuery && queryExactTopicDigests.length < MAX_DIRECT_SKILL_TOPIC_CANDIDATES
        ? await loadTopicDigests(
            await readTopicRows(
              topicQuery,
              true,
              MAX_DIRECT_SKILL_TOPIC_CANDIDATES - queryExactTopicDigests.length,
            ),
            MAX_DIRECT_SKILL_TOPIC_CANDIDATES - queryExactTopicDigests.length,
          )
        : [];
    const seen = new Set<Id<"skills">>();
    const digests = [
      ...curatedDigests,
      ...directDigestPages.flat(),
      ...exactTopicDigestPages.flat(),
      ...prefixTopicDigests,
    ].filter((digest) => {
      if (seen.has(digest.skillId)) return false;
      seen.add(digest.skillId);
      return passesAllQueryTokens(digest);
    });
    if (digests.length === 0) return [];

    const entries = await Promise.all(
      digests.map(async (digest): Promise<SkillSearchEntry | null> => {
        const skill = digestToHydratableSkill(digest);
        if (args.nonSuspiciousOnly && isSkillSuspicious(skill)) return null;
        if (args.highlightedOnly && !isSkillHighlighted(skill)) return null;
        if (!matchesCreatedAfter(skill, args.createdAfter)) return null;
        if (!matchesCatalogFilters(skill, categorySlug, topic)) return null;
        if (!(await hasResolvablePublicBrowseVersionFromState(ctx, skill, digest.publicVersion))) {
          return null;
        }
        const resolved = await getOwnerInfo(skill, digest);
        if (args.officialOnly && !isEffectivelyOfficialSkill(skill, resolved.owner)) return null;
        const publicSkill = toPublicSearchSkill(skill);
        if (!publicSkill || !resolved.owner) return null;
        return {
          skill: publicSkill,
          version: null as Doc<"skillVersions"> | null,
          ownerHandle: resolved.ownerHandle,
          owner: resolved.owner,
        };
      }),
    );

    return entries.filter((entry): entry is SkillSearchEntry => entry !== null);
  },
});

export const hydrateResults = internalQuery({
  args: {
    embeddingIds: v.array(v.id("skillEmbeddings")),
    nonSuspiciousOnly: v.optional(v.boolean()),
    categorySlug: v.optional(v.string()),
    topic: v.optional(v.string()),
    officialOnly: v.optional(v.boolean()),
    createdAfter: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<SkillSearchEntry[]> => {
    const categorySlug = normalizeSkillCategoryFilter(args.categorySlug);
    if (categorySlug === null) return [];
    const topic = args.topic === undefined ? undefined : normalizeCatalogTopic(args.topic);
    if (args.topic !== undefined && !topic) return [];
    // Only used as fallback when digest doesn't have owner data.
    const getOwnerInfo = makeOwnerInfoGetter(ctx);

    const entries: Array<SkillSearchEntry | null> = await Promise.all(
      args.embeddingIds.map(async (embeddingId) => {
        // Use lightweight lookup table (~100 bytes) instead of full embedding doc (~12KB).
        const lookup = await ctx.db
          .query("embeddingSkillMap")
          .withIndex("by_embedding", (q) => q.eq("embeddingId", embeddingId))
          .unique();
        // Fallback to full embedding doc for rows not yet backfilled.
        const skillId = lookup
          ? lookup.skillId
          : await ctx.db.get(embeddingId).then((e) => e?.skillId);
        if (!skillId) return null;
        // Use lightweight digest (~800 bytes) instead of full skill doc (~3-5KB).
        const digest = await ctx.db
          .query("skillSearchDigest")
          .withIndex("by_skill", (q) => q.eq("skillId", skillId))
          .unique();
        const skill: HydratableSkill | null = digest
          ? digestToHydratableSkill(digest)
          : await ctx.db.get(skillId);
        if (!skill || skill.softDeletedAt) return null;
        if (args.nonSuspiciousOnly && isSkillSuspicious(skill)) return null;
        if (!matchesCatalogFilters(skill, categorySlug, topic)) return null;
        if (!matchesCreatedAfter(skill, args.createdAfter)) return null;
        // Use pre-resolved owner from digest to avoid reading the users table.
        // Fall back to live lookup when digest owner is null (deactivated/deleted user).
        const resolved = await getOwnerInfo(skill, digest);
        if (args.officialOnly && !isEffectivelyOfficialSkill(skill, resolved.owner)) return null;
        if (!resolved.owner) return null;
        if (
          !(await hasResolvablePublicBrowseVersionFromState(
            ctx,
            { ...skill, _id: skillId },
            digest?.publicVersion,
          ))
        )
          return null;
        const publicSkill = toPublicSearchSkill(skill);
        if (!publicSkill) return null;
        return {
          embeddingId,
          skill: publicSkill,
          version: null as Doc<"skillVersions"> | null,
          ownerHandle: resolved.ownerHandle,
          owner: resolved.owner,
        };
      }),
    );

    return entries.filter((entry): entry is SkillSearchEntry => entry !== null);
  },
});

type LexicalFallbackArgs = SkillSearchArgs & {
  queryTokens: string[];
  skipExactSlugLookup?: boolean;
};

async function lexicalFallbackSkillsImpl(
  ctx: QueryCtx,
  args: LexicalFallbackArgs,
  sharedReads?: {
    updated: SkillDigestRead;
    created: SkillDigestRead;
    entries: Map<Id<"skills">, Promise<SkillSearchEntry | null>>;
  },
): Promise<SkillSearchEntry[]> {
  const categorySlug = normalizeSkillCategoryFilter(args.categorySlug);
  if (categorySlug === null) return [];
  const topic = args.topic === undefined ? undefined : normalizeCatalogTopic(args.topic);
  if (args.topic !== undefined && !topic) return [];
  const limit = Math.min(Math.max(args.limit ?? 200, 10), FALLBACK_SCAN_LIMIT);
  const scanLimit = limit;
  const seenSkillIds = new Set<Id<"skills">>();
  const candidates: Array<{ skill: HydratableSkill; digest?: Doc<"skillSearchDigest"> }> = [];
  const getOwnerInfo = makeOwnerInfoGetter(ctx);
  const selectEligible = makeDigestCandidateSelector(args.officialOnly, getOwnerInfo);
  const matchesQueryTokens = (
    skill: Pick<HydratableSkill, "displayName" | "slug" | "summary" | "categories" | "topics">,
  ) =>
    matchesExactTokens(args.queryTokens, [
      skill.displayName,
      skill.slug,
      skill.summary,
      ...(skill.categories ?? []),
      ...(skill.topics ?? []),
    ]);

  // Exact slug matches via the skills table. Slugs are unique per publisher,
  // so this read must tolerate multiple rows for the same global slug.
  // Use the lenient shape predicate so legacy rows with sub-min-length
  // slugs stay discoverable; the caller in searchSkills already passes
  // skipExactSlugLookup=true after running its own exact-slug lookup.
  const slugQuery = normalizeSkillSlug(args.query);
  if (!args.skipExactSlugLookup && isSearchableSkillSlugShape(slugQuery)) {
    const exactSlugSkills = await ctx.db
      .query("skills")
      .withIndex("by_slug", (q) => q.eq("slug", slugQuery))
      .take(MAX_EXACT_SLUG_MATCHES);
    for (const exactSlugSkill of exactSlugSkills) {
      if (
        !shouldExcludeSkillFromPublicBrowse(exactSlugSkill) &&
        (!args.nonSuspiciousOnly || !isSkillSuspicious(exactSlugSkill)) &&
        (!args.excludePendingScan || exactSlugSkill.githubScanStatus !== "pending") &&
        matchesCreatedAfter(exactSlugSkill, args.createdAfter) &&
        matchesCatalogFilters(exactSlugSkill, categorySlug, topic)
      ) {
        seenSkillIds.add(exactSlugSkill._id);
        if (matchesQueryTokens(exactSlugSkill)) candidates.push({ skill: exactSlugSkill });
      }
    }
  }

  // Scan recent active digests (~800 bytes each) instead of full skill docs (~3-5KB).
  // Use updatedAt and createdAt windows so newly published skills are visible even
  // when they are not in the most recently updated slice.
  const createRecentByUpdatedQuery = () =>
    args.nonSuspiciousOnly
      ? ctx.db
          .query("skillSearchDigest")
          .withIndex("by_nonsuspicious_updated", (q) =>
            q.eq("softDeletedAt", undefined).eq("isSuspicious", false),
          )
          .order("desc")
      : ctx.db
          .query("skillSearchDigest")
          .withIndex("by_active_updated", (q) => q.eq("softDeletedAt", undefined))
          .order("desc");
  const createdAfter = args.createdAfter;
  // A cutoff can exclude only a tail of the descending createdAt window;
  // it cannot narrow the updatedAt index without changing recall.
  let indexedCutoff = Number.isFinite(createdAfter) ? createdAfter : undefined;
  // The index orders -0 before +0, while the eligibility check accepts both.
  if (indexedCutoff === 0) indexedCutoff = -0;
  const createRecentByCreatedQuery = () =>
    args.nonSuspiciousOnly
      ? ctx.db
          .query("skillSearchDigest")
          .withIndex("by_nonsuspicious_created", (q) => {
            const active = q.eq("softDeletedAt", undefined).eq("isSuspicious", false);
            return indexedCutoff === undefined ? active : active.gte("createdAt", indexedCutoff);
          })
          .order("desc")
      : ctx.db
          .query("skillSearchDigest")
          .withIndex("by_active_created", (q) => {
            const active = q.eq("softDeletedAt", undefined);
            return indexedCutoff === undefined ? active : active.gte("createdAt", indexedCutoff);
          })
          .order("desc");

  const filteredScanLimit =
    categorySlug ||
    topic ||
    args.highlightedOnly ||
    args.officialOnly ||
    args.createdAfter !== undefined
      ? FALLBACK_SCAN_LIMIT
      : scanLimit;
  const recallMatches = new Map<Id<"skillSearchDigest">, boolean>();
  const matchesFallbackRecallFilters = (digest: Doc<"skillSearchDigest">) => {
    // Each index still selects and limits its own candidates. Match overlapping
    // rows once, using the fields the digest projection would copy unchanged.
    const cached = recallMatches.get(digest._id);
    if (cached !== undefined) return cached;
    const matches =
      !shouldExcludeSkillFromPublicBrowse(digest) &&
      (!args.highlightedOnly || isSkillHighlighted(digest)) &&
      (!args.excludePendingScan || digest.githubScanStatus !== "pending") &&
      matchesCreatedAfter(digest, createdAfter) &&
      matchesCatalogFilters(digest, categorySlug, topic) &&
      matchesQueryTokens(digest);
    recallMatches.set(digest._id, matches);
    return matches;
  };
  const [recentByUpdated, recentByCreated] = await Promise.all([
    collectFilteredSkillDigestCandidates(
      createRecentByUpdatedQuery,
      {
        limit: scanLimit,
        scanLimit: filteredScanLimit,
        matches: matchesFallbackRecallFilters,
        selectEligible,
      },
      sharedReads?.updated,
    ),
    collectFilteredSkillDigestCandidates(
      createRecentByCreatedQuery,
      {
        limit: scanLimit,
        scanLimit: filteredScanLimit,
        matches: matchesFallbackRecallFilters,
        selectEligible,
      },
      sharedReads?.created,
    ),
  ]);

  const addDigestCandidates = (digests: typeof recentByUpdated) => {
    for (const digest of digests) {
      if (seenSkillIds.has(digest.skillId)) continue;
      seenSkillIds.add(digest.skillId);
      candidates.push({ skill: digestToHydratableSkill(digest), digest });
    }
  };
  addDigestCandidates(recentByUpdated);
  addDigestCandidates(recentByCreated);

  if (candidates.length === 0) return [];

  const resolveEntry = async ({
    skill,
    digest,
  }: (typeof candidates)[number]): Promise<SkillSearchEntry | null> => {
    const resolved = await getOwnerInfo(skill, digest);
    if (!resolved.owner) return null;
    if (!(await hasResolvablePublicBrowseVersionFromState(ctx, skill, digest?.publicVersion)))
      return null;
    const publicSkill = toPublicSearchSkill(skill);
    if (!publicSkill) return null;
    return {
      skill: publicSkill,
      version: null as Doc<"skillVersions"> | null,
      ownerHandle: resolved.ownerHandle,
      owner: resolved.owner,
    };
  };
  // All terms share one read snapshot. Resolve each matched skill once so
  // legacy version and owner lookups retain the standalone transaction budget.
  const entries = await Promise.all(
    candidates.map((candidate) => {
      const { skill } = candidate;
      let entry = sharedReads?.entries.get(skill._id);
      if (!entry) {
        entry = resolveEntry(candidate);
        sharedReads?.entries.set(skill._id, entry);
      }
      return entry;
    }),
  );
  const validEntries = entries.filter(Boolean) as SkillSearchEntry[];
  if (validEntries.length === 0) return [];

  const filtered = validEntries.filter(
    (entry) =>
      (!args.highlightedOnly || isSkillHighlighted(entry.skill)) &&
      matchesNativeSearchEligibility(entry, args),
  );
  return filtered.slice(0, limit);
}

export const lexicalFallbackSkills = internalQuery({
  args: {
    query: v.string(),
    queryTokens: v.array(v.string()),
    limit: v.optional(v.number()),
    highlightedOnly: v.optional(v.boolean()),
    nonSuspiciousOnly: v.optional(v.boolean()),
    excludePendingScan: v.optional(v.boolean()),
    skipExactSlugLookup: v.optional(v.boolean()),
    categorySlug: v.optional(v.string()),
    topic: v.optional(v.string()),
    officialOnly: v.optional(v.boolean()),
    createdAfter: v.optional(v.number()),
  },
  handler: lexicalFallbackSkillsImpl,
});

export const lexicalFallbackSkillsBatchInternal = internalQuery({
  args: { queries: v.array(v.string()) },
  handler: async (ctx, { queries }): Promise<SkillSearchEntry[][]> => {
    if (queries.length > 8 || queries.some((query) => query.length > 256))
      throw new Error("Maximum 8 bounded fallback queries");
    // Report workers share only this transaction's identical unfiltered windows.
    // Resolve owners and public versions after each term's canonical filtering.
    const reads = {
      updated: {},
      created: {},
      entries: new Map<Id<"skills">, Promise<SkillSearchEntry | null>>(),
    };
    const results = [];
    for (const query of queries) {
      results.push(
        await lexicalFallbackSkillsImpl(
          ctx,
          {
            query,
            queryTokens: tokenize(query),
            limit: MIN_STABLE_SEARCH_RECALL_LIMIT * FALLBACK_RECALL_MULTIPLIER,
            skipExactSlugLookup: true,
          },
          reads,
        ),
      );
    }
    return results;
  },
});

export const __test = {
  getNextCandidateLimit,
  matchesAllTokens,
  getLexicalBoost,
  scoreSkillResult,
  classifySkillMatch,
  mergeUniqueBySkillId,
  parseQualifiedSearchIdentity,
};
