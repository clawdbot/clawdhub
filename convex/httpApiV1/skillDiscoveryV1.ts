import { isSkillCategorySlug, resolveStoredSkillCategories } from "clawhub-schema/catalogMetadata";
import { ApiRoutes } from "clawhub-schema/routes";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { httpAction, type ActionCtx } from "../_generated/server";
import { serializeCanonicalSkillSearchResults } from "../lib/canonicalSkillSearchResponse";
import { recordCatalogSearchObservation } from "../lib/catalogSearchObservations";
import { json, text, mergeHeaders, anonymousCatalogCacheHeaders } from "../lib/httpHeaders";
import { applyRateLimit } from "../lib/httpRateLimit";
import {
  getOwnerHandleParam,
  parseBooleanQueryParam,
  resolveBooleanQueryParam,
  toOptionalNumber,
} from "../lib/httpUtils";
import type { PublicSkill } from "../lib/public";
import { normalizePublisherHandle, PUBLISHER_HANDLE_PATTERN } from "../lib/publishers";
import { getRuntimeRolloutCapabilities } from "../lib/rolloutCapabilities";
import { buildSkillMetadata, type PublicSkillVersionParsed } from "../lib/skillHttpMetadata";
import { resolvePublicSkillVersions } from "../lib/skillHttpVersions";
import { normalizeSkillSlug } from "../lib/skillSlugValidator";

type ListSkillsResult = {
  items: Array<{
    ownerHandle: string | null;
    skill: {
      _id: Id<"skills">;
      slug: string;
      displayName: string;
      summary?: string;
      categories?: string[];
      inferredCategories?: string[];
      inferredFromVersionId?: Id<"skillVersions">;
      topics?: string[];
      tags: Record<string, Id<"skillVersions">>;
      stats: unknown;
      createdAt: number;
      updatedAt: number;
      latestVersionId?: Id<"skillVersions">;
    };
    latestVersion: { _id: Id<"skillVersions"> } | null;
  }>;
  nextCursor: string | null;
};

type SkillListSort =
  | "recommended"
  | "createdAt"
  | "updated"
  | "downloads"
  | "stars"
  | "name"
  | "trending";

type PublicListSort = "recommended" | "newest" | "updated" | "downloads" | "stars" | "name";

function parseListSort(value: string | null): SkillListSort | null {
  if (value === null) return "updated";
  const normalized = value.trim().toLowerCase();
  if (normalized === "default" || normalized === "recommended") {
    return "recommended";
  }
  if (normalized === "createdat" || normalized === "created-at" || normalized === "newest") {
    return "createdAt";
  }
  if (normalized === "downloads") return "downloads";
  if (normalized === "stars" || normalized === "rating") return "stars";
  if (normalized === "name") return "name";
  if (
    normalized === "installs" ||
    normalized === "install" ||
    normalized === "installscurrent" ||
    normalized === "installs-current" ||
    normalized === "current" ||
    normalized === "installsalltime" ||
    normalized === "installs-all-time"
  ) {
    return "downloads";
  }
  if (normalized === "trending") return "trending";
  if (normalized === "updated") return "updated";
  return null;
}

function toPublicListSort(sort: Exclude<SkillListSort, "trending">): PublicListSort {
  switch (sort) {
    case "recommended":
      return "recommended";
    case "createdAt":
      return "newest";
    case "updated":
      return "updated";
    case "downloads":
      return "downloads";
    case "stars":
      return "stars";
    case "name":
      return "name";
  }
  throw new Error("Unhandled skill list sort");
}

type OwnerSkillPosition = { updatedAt: number; creationTime: number; id: string };

function parseOwnerSkillCursor(owner: string, cursor: string): OwnerSkillPosition | null {
  try {
    const key: unknown = JSON.parse(cursor);
    if (
      !Array.isArray(key) ||
      key.length !== 4 ||
      key[0] !== owner ||
      !Number.isFinite(key[1]) ||
      !Number.isFinite(key[2]) ||
      typeof key[3] !== "string"
    )
      return null;
    return { updatedAt: key[1], creationTime: key[2], id: key[3] };
  } catch {
    return null;
  }
}

async function listOwnerSkills(
  ctx: ActionCtx,
  owner: string,
  limit: number,
  after: OwnerSkillPosition | null,
): Promise<ListSkillsResult> {
  const skills: PublicSkill[] = [];
  do {
    const batch = await ctx.runQuery(internal.publishers.listPublicSkillBatchInternal, {
      handle: owner,
      after,
      numItems: limit + 1 - skills.length,
    });
    skills.push(...batch.skills);
    after = batch.scanAfter;
  } while (after && skills.length <= limit);
  // Only another public result warrants a continuation. Never expose a raw
  // scan cursor: even an empty page with one would disclose hidden inventory.
  const last = skills[limit - 1];
  return {
    items: skills.slice(0, limit).map((skill) => ({
      skill,
      ownerHandle: owner,
      latestVersion: skill.latestVersionId ? { _id: skill.latestVersionId } : null,
    })),
    nextCursor:
      skills.length > limit
        ? JSON.stringify([owner, last.updatedAt, last._creationTime, last._id])
        : null,
  };
}

export async function listSkillsV1Handler(ctx: ActionCtx, request: Request) {
  const rate = await applyRateLimit(ctx, request, "read");
  if (!rate.ok) return rate.response;

  const url = new URL(request.url);
  const limit = toOptionalNumber(url.searchParams.get("limit"));
  const rawCursor = url.searchParams.get("cursor")?.trim() || undefined;
  const categorySlug = url.searchParams.get("category")?.trim().toLowerCase();
  if (categorySlug !== undefined && !isSkillCategorySlug(categorySlug)) {
    return text("Invalid skill category", 400, rate.headers);
  }
  const rawPrefix = url.searchParams.get("prefix");
  if (categorySlug && rawPrefix !== null) {
    return text("Category and prefix cannot be combined", 400, rate.headers);
  }
  const prefix = rawPrefix === null ? undefined : normalizeSkillSlug(rawPrefix);
  if (
    rawPrefix !== null &&
    (!prefix || prefix.length > 96 || !/^[a-z0-9][a-z0-9-]*$/.test(prefix))
  ) {
    return text("Invalid prefix query parameter", 400, rate.headers);
  }
  const requestedSort = parseListSort(url.searchParams.get("sort"));
  const sort = prefix && url.searchParams.get("sort") === null ? "name" : requestedSort;
  if (!sort) return text("Invalid sort query parameter", 400, rate.headers);
  if (prefix && sort !== "name") {
    return text("Prefix listing only supports name sort", 400, rate.headers);
  }
  const cursor = sort === "trending" ? undefined : rawCursor;
  const nonSuspiciousOnly = resolveBooleanQueryParam(
    url.searchParams.get("nonSuspiciousOnly"),
    url.searchParams.get("nonSuspicious"),
  );

  const ownerParams = [
    ...url.searchParams.getAll("owner"),
    ...url.searchParams.getAll("ownerHandle"),
  ];
  const owner = normalizePublisherHandle(getOwnerHandleParam(url));
  let result: ListSkillsResult;
  if (ownerParams.length) {
    if (
      !owner ||
      !PUBLISHER_HANDLE_PATTERN.test(owner) ||
      ownerParams.some((value) => normalizePublisherHandle(value) !== owner)
    )
      return text("Invalid owner handle", 400, rate.headers);
    if (sort !== "updated" || categorySlug || prefix || nonSuspiciousOnly)
      return text("Owner listing supports only updated sort, limit and cursor", 400, rate.headers);
    const after = rawCursor ? parseOwnerSkillCursor(owner, rawCursor) : null;
    if (rawCursor && !after) return text("Invalid owner listing cursor", 400, rate.headers);
    result = await listOwnerSkills(ctx, owner, Math.min(200, Math.max(1, limit ?? 25)), after);
  } else if (sort === "trending") {
    result = (await ctx.runQuery(api.skills.listPublicTrendingPage, {
      limit,
      nonSuspiciousOnly: nonSuspiciousOnly || undefined,
      ...(categorySlug ? { categorySlug } : {}),
    })) as ListSkillsResult;
  } else if (categorySlug) {
    // Reuse the site’s bounded, index-backed category browse, not a filter on one unscoped API page.
    const { page, nextCursor } = await ctx.runQuery(api.skills.listPublicPageV4, {
      categorySlug,
      cursor,
      numItems: limit,
      sort: toPublicListSort(sort),
      nonSuspiciousOnly: nonSuspiciousOnly || undefined,
    });
    result = { items: page, nextCursor };
  } else {
    const pageResult = (await ctx.runQuery(api.skills.listPublicApiPageV1, {
      cursor,
      numItems: limit,
      sort: toPublicListSort(sort),
      ...(prefix ? { dir: "asc" as const, prefix } : {}),
      nonSuspiciousOnly: nonSuspiciousOnly || undefined,
    })) as {
      items?: ListSkillsResult["items"];
      page?: ListSkillsResult["items"];
      nextCursor?: string | null;
    };
    result = {
      items: pageResult.items ?? pageResult.page ?? [],
      nextCursor: pageResult.nextCursor ?? null,
    };
  }

  // Recheck cached latest and tag targets once per exact parent/version pair,
  // preserving older approved versions across publication and deletion changes.
  const resolvedVersions = await resolvePublicSkillVersions(
    ctx,
    result.items.map((item) => ({
      skillId: item.skill._id,
      tags: item.skill.tags,
      latestVersionId: item.latestVersion?._id,
    })),
  );

  const items = result.items.map((item, idx) => {
    const { tags, latestVersion } = resolvedVersions[idx];
    const parsed: PublicSkillVersionParsed | undefined = latestVersion?.parsed;
    return {
      ownerHandle: item.ownerHandle,
      slug: item.skill.slug,
      displayName: item.skill.displayName,
      summary: item.skill.summary ?? null,
      description: parsed?.description ?? null,
      categories: resolveStoredSkillCategories(item.skill),
      topics: item.skill.topics,
      tags,
      stats: item.skill.stats,
      createdAt: item.skill.createdAt,
      updatedAt: item.skill.updatedAt,
      latestVersion: latestVersion
        ? {
            version: latestVersion.version,
            createdAt: latestVersion.createdAt,
            changelog: latestVersion.changelog,
            license: parsed?.license ?? null,
          }
        : null,
      metadata: buildSkillMetadata(parsed),
    };
  });

  const responseHeaders =
    sort === "trending" && !categorySlug && getRuntimeRolloutCapabilities().skillsSh.runtimeEnabled
      ? mergeHeaders(rate.headers, {
          Deprecation: "true",
          Link: `<${ApiRoutes.trending}?kind=skills>; rel="successor-version"`,
        })
      : rate.headers;
  return json(
    { ...(owner ? { owner } : {}), items, nextCursor: result.nextCursor ?? null },
    200,
    owner ? responseHeaders : anonymousCatalogCacheHeaders(request, responseHeaders),
  );
}

export async function searchSkillsV1Handler(ctx: ActionCtx, request: Request) {
  const rate = await applyRateLimit(ctx, request, "read");
  if (!rate.ok) return rate.response;

  const url = new URL(request.url);
  const query = url.searchParams.get("q")?.trim() ?? "";
  const limit = toOptionalNumber(url.searchParams.get("limit"));
  const category = url.searchParams.get("category")?.trim() || undefined;
  const topic = url.searchParams.get("topic")?.trim() || undefined;
  const rawMode = url.searchParams.get("mode")?.trim().toLowerCase();
  const highlightedOnly = parseBooleanQueryParam(url.searchParams.get("highlightedOnly"));
  const nonSuspiciousOnly = resolveBooleanQueryParam(
    url.searchParams.get("nonSuspiciousOnly"),
    url.searchParams.get("nonSuspicious"),
  );

  if (rawMode && rawMode !== "exact") {
    return text("Invalid search mode", 400, rate.headers);
  }
  if (!query) return json({ results: [] }, 200, rate.headers);

  // Invoke the same implementation as the public action without another
  // same-runtime RPC after HTTP admission.
  const { runCanonicalSkillSearch } = await import("../search");
  const results = await runCanonicalSkillSearch(ctx, {
    query,
    limit,
    ...(rawMode ? { mode: "exact" as const } : {}),
    highlightedOnly: highlightedOnly || undefined,
    nonSuspiciousOnly: nonSuspiciousOnly || undefined,
    ...(category ? { categorySlug: category } : {}),
    ...(topic ? { topic } : {}),
  });

  // The search implementation owns the canonical shape and ordering for every consumer.
  // This HTTP surface must serialize it without projecting or re-sorting.
  const publicResults = serializeCanonicalSkillSearchResults(results);
  await recordCatalogSearchObservation(ctx, request, {
    artifactKind: "skill",
    query,
    category,
    topic,
    filtered: Boolean(category || topic || highlightedOnly),
    officialResults: publicResults.map(
      (result) => "official" in result && result.official === true,
    ),
  });
  return json({ results: publicResults }, 200, rate.headers);
}

export const list = httpAction(listSkillsV1Handler);
export const search = httpAction(searchSkillsV1Handler);
