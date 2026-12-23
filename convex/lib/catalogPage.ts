import type { PackageListItem } from "clawhub-schema";
import { compareRecommendationStats } from "./recommendationScore";
import { isCuratedSearchResult } from "./searchRanking";

type CatalogListItem = PackageListItem & { ownerOfficial?: boolean };
type CatalogSort = "recommended" | "updated" | "downloads" | "installs" | "trending";

export type CatalogSourceCursorState = {
  cursor: string | null;
  offset: number;
  pageSize: number | null;
  done: boolean;
};

export type UnifiedCatalogCursorState = {
  packages: CatalogSourceCursorState;
  skills: CatalogSourceCursorState;
  recommendedFallback?: RecommendedFallbackSort;
  legacyInstallSort?: LegacyInstallSortMarker;
};

export type PluginCatalogCursorState = {
  capabilityIndex?: true;
  codePlugins: CatalogSourceCursorState;
  bundlePlugins: CatalogSourceCursorState;
  recommendedFallback?: RecommendedFallbackSort;
  legacyInstallSort?: LegacyInstallSortMarker;
};

export type RecommendedFallbackSort = "updated" | "downloads";
type LegacyInstallSortMarker = "downloads";

export type PackagePageCursorState = {
  cursor: string | null;
  legacyInstallSort?: LegacyInstallSortMarker;
};

type CatalogPageResult<T> = {
  page: T[];
  isDone: boolean;
  continueCursor: string;
};

type CatalogSourceState<T> = {
  state: CatalogSourceCursorState;
  page: CatalogPageResult<T> | null;
  pageCursor: string | null;
  index: number;
  pagesRead: number;
};

export const PLUGIN_CATALOG_CURSOR_PREFIX = "pkgplugins:";

export function encodePluginCatalogCursor(state: PluginCatalogCursorState) {
  return `${PLUGIN_CATALOG_CURSOR_PREFIX}${JSON.stringify(state)}`;
}

export function initCatalogSource<T>(state: CatalogSourceCursorState): CatalogSourceState<T> {
  return {
    state: { ...state },
    page: null,
    pageCursor: state.cursor,
    index: state.offset,
    pagesRead: 0,
  };
}

export function finalizeCatalogSource<T>(source: CatalogSourceState<T>): CatalogSourceCursorState {
  if (!source.page) return source.state;
  if (source.index < source.page.page.length) {
    return {
      cursor: source.pageCursor,
      offset: source.index,
      pageSize: source.state.pageSize,
      done: false,
    };
  }
  return {
    cursor: source.page.continueCursor,
    offset: 0,
    pageSize: source.state.pageSize,
    done: source.page.isDone,
  };
}

// A sparse source may need more than one HTTP action to find its next head.
// Never emit the other source's head until we know it ranks first.
const MORE_SOURCE_READS_NEEDED = Symbol("more-source-reads-needed");

async function ensureCatalogSourcePage<T>(
  source: CatalogSourceState<T>,
  pageSize: number,
  maxPages: number,
  fetchPage: (cursor: string | null, pageSize: number) => Promise<CatalogPageResult<T>>,
) {
  while (true) {
    if (!source.page) {
      if (source.state.done && source.state.offset === 0) return null;
      if (source.pagesRead >= maxPages) return MORE_SOURCE_READS_NEEDED;
      source.pagesRead += 1;
      const effectivePageSize = source.state.pageSize ?? pageSize;
      source.pageCursor = source.state.cursor;
      source.page = await fetchPage(source.pageCursor, effectivePageSize);
      source.state.pageSize = effectivePageSize;
      source.index = source.state.offset;
    }

    if (source.index < source.page.page.length) {
      return source.page.page[source.index];
    }

    if (source.page.isDone) return null;

    source.state.cursor = source.page.continueCursor;
    source.state.offset = 0;
    source.state.done = source.page.isDone;
    source.page = null;
    source.pageCursor = source.state.cursor;
    source.index = 0;
  }
}

type CatalogSourceReader<T> = {
  source: CatalogSourceState<T>;
  fetchPage: (cursor: string | null, pageSize: number) => Promise<CatalogPageResult<T>>;
};

export async function mergeCatalogSources<T>({
  left,
  right,
  limit,
  compare,
  maxPagesPerSource = Infinity,
}: {
  left: CatalogSourceReader<T> | null;
  right: CatalogSourceReader<T> | null;
  limit: number;
  compare: (a: T, b: T) => number;
  maxPagesPerSource?: number;
}): Promise<T[]> {
  const items: T[] = [];
  while (items.length < limit) {
    const [leftItem, rightItem] = await Promise.all([
      left ? ensureCatalogSourcePage(left.source, limit, maxPagesPerSource, left.fetchPage) : null,
      right
        ? ensureCatalogSourcePage(right.source, limit, maxPagesPerSource, right.fetchPage)
        : null,
    ]);
    if (leftItem === MORE_SOURCE_READS_NEEDED || rightItem === MORE_SOURCE_READS_NEEDED) break;
    if (!leftItem && !rightItem) break;
    if (!rightItem || (leftItem && compare(leftItem, rightItem) <= 0)) {
      items.push(leftItem!);
      left!.source.index += 1;
    } else {
      items.push(rightItem);
      right!.source.index += 1;
    }
  }
  return items;
}

export function compareCatalogItems(a: CatalogListItem, b: CatalogListItem) {
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  if (a.family !== b.family) return a.family.localeCompare(b.family);
  return a.name.localeCompare(b.name);
}

export function compareCatalogItemsForSort(
  a: CatalogListItem,
  b: CatalogListItem,
  sort: CatalogSort | undefined,
) {
  if (sort === "recommended") {
    const score = compareRecommendationStats(
      {
        downloads: a.stats?.downloads ?? 0,
        installs: a.stats?.installs ?? 0,
        stars: a.stats?.stars ?? 0,
      },
      {
        downloads: b.stats?.downloads ?? 0,
        installs: b.stats?.installs ?? 0,
        stars: b.stats?.stars ?? 0,
      },
    );
    if (score !== 0) return score;
  }
  if (sort === "downloads" || sort === "installs") {
    const downloads = (b.stats?.downloads ?? 0) - (a.stats?.downloads ?? 0);
    if (downloads !== 0) return downloads;
  }
  return compareCatalogItems(a, b);
}

export type CatalogSearchEntry = {
  // Internal merge signal: organization badges are display/filter metadata,
  // not a package endorsement. HTTP/public search strips this field.
  rankingOfficial?: boolean;
  score: number;
  rankTier?: number;
  package: CatalogListItem;
};

export function compareCatalogSearchEntries(a: CatalogSearchEntry, b: CatalogSearchEntry) {
  return (
    Number(
      isCuratedSearchResult({
        isOfficial: b.rankingOfficial ?? b.package.isOfficial,
        featured: typeof b.package.featuredAt === "number",
      }),
    ) -
      Number(
        isCuratedSearchResult({
          isOfficial: a.rankingOfficial ?? a.package.isOfficial,
          featured: typeof a.package.featuredAt === "number",
        }),
      ) ||
    (a.rankTier ?? Number.POSITIVE_INFINITY) - (b.rankTier ?? Number.POSITIVE_INFINITY) ||
    b.score - a.score ||
    Number(b.rankingOfficial ?? b.package.isOfficial) -
      Number(a.rankingOfficial ?? a.package.isOfficial) ||
    compareCatalogItems(a.package, b.package)
  );
}
