import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { isPluginCategorySlug } from "clawhub-schema/catalogMetadata";
import { parsePluginCapabilities, PLUGIN_CAPABILITIES } from "clawhub-schema/pluginCapabilities";
import { type RequestForQueries, useQueries, useQuery } from "convex/react";
import { PackageSearch, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import {
  BrowseCategorySelect,
  BrowseCategorySidebar,
  BrowseControls,
  BrowseSearchInput,
  BrowseTopicChips,
} from "../../components/BrowseControls";
import { PluginResultItems } from "../../components/PluginListItem";
import { SearchCorrection, SearchResultSections } from "../../components/SearchResultSections";
import { BrowseResultsSkeleton } from "../../components/skeletons/BrowseResultsSkeleton";
import { Button } from "../../components/ui/button";
import { analyticsSearchFilter } from "../../lib/analyticsEvents";
import { emitPublicSearchSubmission } from "../../lib/analyticsEvents";
import { formatBrowseCount } from "../../lib/browseCount";
import {
  parseBrowseTopicFromSearchInput,
  sanitizeBrowseTopicSearch,
} from "../../lib/browseTopicSearch";
import { PLUGIN_CATEGORIES, resolvePluginBrowseCategorySlug } from "../../lib/categories";
import { formatRetryDelay } from "../../lib/formatRetryDelay";
import {
  fetchPluginCatalog,
  isRateLimitedPackageApiError,
  type PackageListItem,
} from "../../lib/packageApi";
import { findOfficialBrand } from "../../lib/searchPresentation";
import { useAnalyticsSearchResults } from "../../lib/useAnalyticsSearchResults";
import { useBrowseTopicSearch } from "../../lib/useBrowseTopicSearch";
import { useLoadMoreObserver } from "../../lib/useLoadMoreObserver";

type VisiblePluginSort = "recommended" | "updated" | "downloads" | "trending";
type PluginSort = VisiblePluginSort | "relevance";
type LegacyPluginSort = PluginSort | "newest" | "name" | "installs";

const PLUGINS_PAGE_SIZE = 25;
// Remember only page counts, not catalog records; Back/Forward refetch current public data.
// This bounded browser-only history cache never receives writes during SSR.
const pluginHistoryPages = new Map<string, number>();
// Healthy production catalog reads can exceed five seconds. Keep a bounded
// request budget without discarding their response as a catalog outage.
const PLUGIN_CATALOG_REQUEST_TIMEOUT_MS = 10_000;

// One navigation's input intent, never URL/history state. Reloads and preloads
// cannot recreate it; the loader consumes it before dispatch so retries are unmarked.
const manualSearchNavigation: { pending: { query: string } | null } = { pending: null };

type PluginSearchState = {
  q?: string;
  category?: string;
  capabilities?: string;
  topic?: string;
  cursor?: string;
  family?: undefined;
  featured?: boolean;
  new?: boolean;
  official?: boolean;
  sort?: LegacyPluginSort;
  view?: "list" | "grid" | "cards";
};

type PluginsLoaderData = {
  items: PackageListItem[];
  nextCursor: string | null;
  rateLimited: boolean;
  retryAfterSeconds: number | null;
  totalCount?: number | null;
  isLoading?: boolean;
  apiError?: boolean;
  loadedPages?: number;
  loadMoreError?: string | null;
};

type PluginsPageDataRequest = {
  q?: string;
  searchSource?: "clawhub-web";
  category?: string;
  capabilities?: string;
  topic?: string;
  cursor?: string;
  sort?: PluginSort;
  signal?: AbortSignal;
};

function createPluginsLoadingData(): PluginsLoaderData {
  return {
    items: [],
    nextCursor: null,
    rateLimited: false,
    retryAfterSeconds: null,
    totalCount: null,
    isLoading: true,
    apiError: false,
  };
}

function parsePluginSort(value: unknown): LegacyPluginSort | undefined {
  if (
    value === "recommended" ||
    value === "relevance" ||
    value === "updated" ||
    value === "downloads" ||
    value === "trending" ||
    value === "installs" ||
    value === "newest" ||
    value === "name"
  ) {
    return value === "installs" ? "downloads" : value;
  }
  return undefined;
}

function sortPluginSearchItems(items: PackageListItem[], sort: PluginSort) {
  if (sort === "recommended" || sort === "relevance") return items;
  const sorted = [...items];
  sorted.sort((a, b) => {
    const tieBreak = () =>
      b.updatedAt - a.updatedAt ||
      b.createdAt - a.createdAt ||
      a.family.localeCompare(b.family) ||
      a.name.localeCompare(b.name);

    if (sort === "downloads") {
      return (b.stats?.downloads ?? 0) - (a.stats?.downloads ?? 0) || tieBreak();
    }

    return tieBreak();
  });
  return sorted;
}

function normalizeActivePluginSort(sort: LegacyPluginSort | undefined): PluginSort | undefined {
  if (sort === "newest" || sort === "name" || sort === "installs") return undefined;
  return sort;
}

function isNavigationAbortError(signal?: AbortSignal) {
  return Boolean(signal?.aborted);
}

export async function loadPluginsPageData(
  args: PluginsPageDataRequest,
): Promise<PluginsLoaderData> {
  const requestController = new AbortController();
  const abortFromNavigation = () => requestController.abort(args.signal?.reason);
  if (args.signal?.aborted) {
    abortFromNavigation();
  } else {
    args.signal?.addEventListener("abort", abortFromNavigation, { once: true });
  }
  const timeoutId = setTimeout(() => {
    requestController.abort(new DOMException("Plugin catalog request timed out", "TimeoutError"));
  }, PLUGIN_CATALOG_REQUEST_TIMEOUT_MS);

  try {
    const data = await fetchPluginCatalog({
      q: args.q,
      ...(args.searchSource ? { searchSource: args.searchSource } : {}),
      category: args.category,
      ...(args.capabilities ? { capabilities: args.capabilities } : {}),
      topic: args.topic,
      curated: Boolean(
        args.category &&
        args.category !== "other" &&
        !args.q &&
        (!args.sort || args.sort === "recommended" || args.sort === "downloads"),
      ),
      cursor: args.q ? undefined : args.cursor,
      ...(!args.q &&
      (args.sort === "downloads" ||
        args.sort === "updated" ||
        args.sort === "trending" ||
        !args.sort ||
        args.sort === "recommended")
        ? {
            sort:
              args.category && (!args.sort || args.sort === "recommended")
                ? "downloads"
                : (args.sort ?? "recommended"),
          }
        : {}),
      limit: PLUGINS_PAGE_SIZE,
      signal: requestController.signal,
      // Public browse SSR must not serialize request-scoped private package visibility.
      viewerMode: "anonymous",
    });

    return {
      items: data?.items ?? [],
      nextCursor: data?.nextCursor ?? null,
      totalCount: data?.totalCount ?? null,
      rateLimited: false,
      retryAfterSeconds: null,
      isLoading: false,
      apiError: false,
    };
  } catch (error) {
    if (isNavigationAbortError(args.signal)) throw error;
    if (isRateLimitedPackageApiError(error)) {
      return {
        items: [],
        nextCursor: null,
        rateLimited: true,
        retryAfterSeconds: error.retryAfterSeconds,
        totalCount: null,
        isLoading: false,
        apiError: false,
      };
    }

    return {
      items: [],
      nextCursor: null,
      rateLimited: false,
      retryAfterSeconds: null,
      totalCount: null,
      isLoading: false,
      apiError: true,
    };
  } finally {
    clearTimeout(timeoutId);
    args.signal?.removeEventListener("abort", abortFromNavigation);
  }
}

export const Route = createFileRoute("/plugins/")({
  pendingComponent: PluginsIndexPending,
  validateSearch: (search): PluginSearchState => {
    const q = typeof search.q === "string" && search.q.trim() ? search.q.trim() : undefined;
    const category =
      typeof search.category === "string"
        ? resolvePluginBrowseCategorySlug(search.category)
        : undefined;
    const capabilities = parsePluginCapabilities(search.capabilities).join(",") || undefined;
    // Retired feed links must not keep filtering the category catalog or reuse feed cursors.
    const legacyFeed =
      ["featured", "highlighted", "official", "verified", "new", "tab"].some(
        (key) => search[key] !== undefined,
      ) || search.sort === "trending";
    const legacyInstallSort = search.sort === "installs";
    const noExplicitSort = search.sort === undefined;
    const staleImplicitFilteredCursor = noExplicitSort && !q && Boolean(category || capabilities);
    return {
      q,
      category,
      ...(capabilities ? { capabilities } : {}),
      topic: parseBrowseTopicFromSearchInput(search as Record<string, unknown>),
      cursor:
        !legacyFeed &&
        !legacyInstallSort &&
        !staleImplicitFilteredCursor &&
        typeof search.cursor === "string" &&
        search.cursor
          ? search.cursor
          : undefined,
      sort: search.sort === "trending" ? undefined : parsePluginSort(search.sort),
    };
  },
  beforeLoad: ({ search }) => {
    const hasQuery = Boolean(search.q?.trim());
    const incompatibleSort =
      search.sort &&
      search.sort !== "recommended" &&
      search.sort !== "updated" &&
      search.sort !== "downloads" &&
      search.sort !== "trending" &&
      !(hasQuery && search.sort === "relevance");
    if (incompatibleSort) {
      throw redirect({
        to: "/plugins",
        search: {
          ...search,
          sort: incompatibleSort ? undefined : search.sort,
        },
        replace: true,
      });
    }
  },
  loaderDeps: ({ search }) => {
    const hasQuery = Boolean(search.q);
    return {
      q: search.q,
      category: search.category,
      ...(search.capabilities ? { capabilities: search.capabilities } : {}),
      topic: search.topic,
      cursor: hasQuery ? undefined : search.cursor,
      sort: hasQuery ? undefined : normalizeActivePluginSort(search.sort),
    };
  },
  shouldReload: ({ deps, preload }) =>
    !preload && manualSearchNavigation.pending && manualSearchNavigation.pending.query === deps.q
      ? true
      : undefined,
  loader: {
    // Scroll restoration needs the full list height, not a stale first-page render.
    staleReloadMode: "blocking",
    handler: async ({ deps, abortController, preload, location }): Promise<PluginsLoaderData> => {
      const isManual = Boolean(
        !preload &&
        !abortController.signal.aborted &&
        manualSearchNavigation.pending &&
        manualSearchNavigation.pending.query === deps.q,
      );
      if (isManual) manualSearchNavigation.pending = null;
      let data = await loadPluginsPageData({
        ...deps,
        ...(isManual ? { searchSource: "clawhub-web" as const } : {}),
        signal: abortController.signal,
      });
      const pages =
        !preload && !deps.q ? (pluginHistoryPages.get(location.state.__TSR_key ?? "") ?? 1) : 1;
      let loadedPages = 1;
      while (loadedPages < pages && data.nextCursor) {
        const next = await loadPluginsPageData({
          ...deps,
          cursor: data.nextCursor,
          signal: abortController.signal,
        });
        const loadMoreError = getLoadMoreError(next);
        if (loadMoreError) return { ...data, loadedPages, loadMoreError };
        data = { ...next, items: [...data.items, ...next.items] };
        loadedPages++;
      }
      return { ...data, loadedPages };
    },
  },
  component: PluginsIndex,
});

function getLoadMoreError(data: PluginsLoaderData) {
  return data.rateLimited
    ? `Too many requests. Try again ${formatRetryDelay(data.retryAfterSeconds)}.`
    : data.apiError
      ? "Unable to load more plugins."
      : null;
}

function PluginsIndexPending() {
  return (
    <main className="browse-page browse-page-borderless-header plugins-browse-page catalog-browse-page">
      <div className="browse-page-header">
        <h1 className="browse-title">Plugins</h1>
      </div>
      <BrowseControls>
        <BrowseSearchInput
          label="plugin search"
          placeholder="Search plugins..."
          value=""
          onChange={() => {}}
          onClear={() => {}}
          disabled
        />
        <BrowseCategorySelect
          categories={PLUGIN_CATEGORIES}
          value={undefined}
          onChange={() => {}}
          responsive
        />
      </BrowseControls>
      <div className="browse-layout browse-layout-with-sidebar">
        <BrowseCategorySidebar
          ariaLabel="Plugin categories"
          categories={PLUGIN_CATEGORIES}
          value={undefined}
          onChange={() => {}}
          disabled
        />
        <div className="browse-results">
          <BrowseResultsSkeleton showCategoryColumn={false} />
        </div>
      </div>
    </main>
  );
}

function PluginsIndex() {
  const routeSearch = Route.useSearch();
  const navigate = Route.useNavigate();
  const { search, activeTopic } = useBrowseTopicSearch(routeSearch, navigate);
  const initialLoaderData = Route.useLoaderData() as PluginsLoaderData | undefined;
  const [catalogState, setCatalogState] = useState(() => ({
    loaderData: initialLoaderData,
    data: initialLoaderData ?? createPluginsLoadingData(),
    loadMoreError: initialLoaderData?.loadMoreError ?? null,
  }));
  const catalogData =
    catalogState.loaderData === initialLoaderData
      ? catalogState.data
      : (initialLoaderData ?? catalogState.data);

  const loadMoreError =
    catalogState.loaderData === initialLoaderData
      ? catalogState.loadMoreError
      : (initialLoaderData?.loadMoreError ?? null);

  // Defensive handling for when loader data is unavailable (SSR errors, etc.)
  const items = catalogData.items;
  const nextCursor = catalogData.nextCursor;
  const rateLimited = catalogData.rateLimited;
  const retryAfterSeconds = catalogData.retryAfterSeconds;
  const isLoading = catalogData.isLoading ?? false;
  const apiError = catalogData.apiError ?? false;

  const [query, setQuery] = useState(search.q ?? "");
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const loadMoreInFlightRef = useRef(false);
  const loadMoreAbortControllerRef = useRef<AbortController | null>(null);
  const searchNavigateTimer = useRef<number>(0);
  const lastManualQueryRef = useRef<string | null>(null);

  useEffect(() => {
    // An older navigation must not overwrite text queued for the next search.
    if (!searchNavigateTimer.current) setQuery(search.q ?? "");
  }, [search.q]);

  const hasQuery = Boolean(search.q?.trim());
  const hasActiveFilters =
    hasQuery || Boolean(search.category) || Boolean(activeTopic) || Boolean(search.capabilities);
  const shouldResolveTotalCount =
    !hasActiveFilters && !search.cursor && catalogData.totalCount == null;
  const totalCountQueries = useMemo(() => {
    const queries: RequestForQueries = {};
    if (shouldResolveTotalCount) {
      queries.totalPluginsCount = { query: api.packages.countPublicPlugins, args: {} };
    }
    return queries;
  }, [shouldResolveTotalCount]);
  const { totalPluginsCount } = useQueries(totalCountQueries);
  const totalCount =
    catalogData.totalCount ?? (typeof totalPluginsCount === "number" ? totalPluginsCount : null);
  const formattedCount = !hasActiveFilters && !search.cursor ? formatBrowseCount(totalCount) : null;

  useEffect(() => {
    if (initialLoaderData) {
      loadMoreAbortControllerRef.current?.abort();
      loadMoreAbortControllerRef.current = null;
      setIsLoadingMore(false);
      loadMoreInFlightRef.current = false;
      setCatalogState({
        loaderData: initialLoaderData,
        data: initialLoaderData,
        loadMoreError: initialLoaderData.loadMoreError ?? null,
      });
    }
    return () => loadMoreAbortControllerRef.current?.abort();
  }, [initialLoaderData]);

  const activeCategory = search.category;
  const activeCapabilities = parsePluginCapabilities(search.capabilities);
  const setCapabilities = (next: string[]) =>
    void navigate({
      search: (prev) => ({
        ...prev,
        capabilities: parsePluginCapabilities(next.join(",")).join(",") || undefined,
        cursor: undefined,
      }),
      replace: true,
    });
  const categoryTopics = useQuery(
    api.catalogTopics.listTopByCategory,
    activeCategory
      ? {
          kind: "plugin",
          category: activeCategory,
        }
      : "skip",
  );

  const activeSort: PluginSort =
    search.sort === "installs"
      ? "downloads"
      : search.sort === "relevance" || search.sort === "newest" || search.sort === "name"
        ? "recommended"
        : (search.sort ?? "recommended");
  useAnalyticsSearchResults({
    filter: analyticsSearchFilter(search),
    query: search.q,
    count: items.length,
    loading: isLoading,
    failed: apiError || rateLimited,
    context: "plugins",
    complete: !nextCursor && items.length < PLUGINS_PAGE_SIZE,
  });
  const visibleItems = useMemo(() => {
    return hasQuery ? sortPluginSearchItems(items, activeSort) : items;
  }, [activeSort, hasQuery, items]);
  const searchResults = hasQuery
    ? visibleItems.map((plugin) => ({ type: "plugin" as const, plugin }))
    : [];
  const brand = search.q && !isLoading ? findOfficialBrand(search.q, searchResults) : null;
  const handleCategoryChange = (slug: string | undefined) => {
    const category = slug && isPluginCategorySlug(slug) ? slug : undefined;
    void navigate({
      search: (prev: PluginSearchState) => ({
        ...prev,
        cursor: undefined,
        family: undefined,
        category,
        topic: undefined,
      }),
      replace: true,
    });
  };

  const handleTopicChange = (topic: string | undefined) => {
    void navigate({
      search: (prev: PluginSearchState) =>
        sanitizeBrowseTopicSearch(
          {
            ...prev,
            cursor: undefined,
            family: undefined,
          },
          topic ?? null,
        ),
      replace: true,
    });
  };

  useEffect(() => {
    return () => window.clearTimeout(searchNavigateTimer.current);
  }, []);

  const navigateToPluginSearch = useCallback(
    (next: string, replace: boolean) => {
      const trimmed = next.trim();
      const intent = trimmed && lastManualQueryRef.current !== trimmed ? { query: trimmed } : null;
      manualSearchNavigation.pending = intent;
      lastManualQueryRef.current = trimmed || null;
      void navigate({
        search: (prev: PluginSearchState) => ({
          ...prev,
          cursor: undefined,
          family: undefined,
          q: trimmed ? next : undefined,
          new: undefined,
          featured: undefined,
          sort: undefined,
        }),
        replace,
      }).finally(() => {
        if (manualSearchNavigation.pending === intent) manualSearchNavigation.pending = null;
      });
    },
    [navigate],
  );

  const handleQueryChange = useCallback(
    (next: string) => {
      setQuery(next);
      window.clearTimeout(searchNavigateTimer.current);
      searchNavigateTimer.current = window.setTimeout(() => {
        searchNavigateTimer.current = 0;
        navigateToPluginSearch(next, true);
      }, 250);
    },
    [navigateToPluginSearch],
  );

  const handleSearchSubmit = () => {
    emitPublicSearchSubmission(query, "plugins", "catalog");
    window.clearTimeout(searchNavigateTimer.current);
    searchNavigateTimer.current = 0;
    navigateToPluginSearch(query, false);
  };

  const handleClearSearch = () => {
    window.clearTimeout(searchNavigateTimer.current);
    searchNavigateTimer.current = 0;
    lastManualQueryRef.current = null;
    manualSearchNavigation.pending = null;
    setQuery("");
    searchInputRef.current?.focus();
    void navigate({
      search: (prev: PluginSearchState) => ({
        ...prev,
        q: undefined,
        cursor: undefined,
        sort: undefined,
        featured: undefined,
      }),
      replace: true,
    });
  };
  const canLoadMore =
    !hasQuery &&
    !isLoading &&
    !apiError &&
    !rateLimited &&
    !loadMoreError &&
    Boolean(nextCursor) &&
    !isLoadingMore;

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadMoreInFlightRef.current) return;
    const controller = new AbortController();
    const historyKey = window.history.state?.__TSR_key as string | undefined;
    loadMoreAbortControllerRef.current = controller;
    loadMoreInFlightRef.current = true;
    setIsLoadingMore(true);
    try {
      const data = await loadPluginsPageData({
        q: search.q,
        category: search.category,
        capabilities: search.capabilities,
        topic: search.topic,
        cursor: nextCursor,
        sort: normalizeActivePluginSort(search.sort),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const loadedPages = (catalogData.loadedPages ?? 1) + 1;
      if (historyKey && !getLoadMoreError(data)) {
        pluginHistoryPages.delete(historyKey);
        pluginHistoryPages.set(historyKey, loadedPages);
        if (pluginHistoryPages.size > 20) {
          pluginHistoryPages.delete(pluginHistoryPages.keys().next().value!);
        }
      }
      setCatalogState((previous) => {
        if (previous.loaderData !== initialLoaderData) return previous;
        // A failed later page must not hide loaded rows or discard their retry cursor.
        if (data.apiError || data.rateLimited) {
          return {
            ...previous,
            loadMoreError: getLoadMoreError(data),
          };
        }
        return {
          ...previous,
          loadMoreError: null,
          data: {
            ...data,
            loadedPages,
            items: [...previous.data.items, ...data.items],
          },
        };
      });
    } catch (error) {
      if (!isNavigationAbortError(controller.signal)) throw error;
    } finally {
      if (loadMoreAbortControllerRef.current === controller) {
        loadMoreAbortControllerRef.current = null;
        setIsLoadingMore(false);
        loadMoreInFlightRef.current = false;
      }
    }
  }, [
    catalogData.loadedPages,
    initialLoaderData,
    nextCursor,
    search.category,
    search.capabilities,
    search.q,
    search.sort,
    search.topic,
  ]);

  const loadMoreRef = useLoadMoreObserver(canLoadMore, loadMore);

  return (
    <main className="browse-page browse-page-borderless-header plugins-browse-page catalog-browse-page">
      <div className="browse-page-header">
        <div className="browse-page-header-main">
          <h1 className="browse-title">
            Plugins
            {formattedCount ? (
              <>
                {" "}
                <span className="browse-count">{formattedCount}</span>
              </>
            ) : null}
          </h1>
        </div>
      </div>
      <BrowseControls>
        <BrowseSearchInput
          inputRef={searchInputRef}
          focusShortcut
          label="plugin search"
          placeholder="Search plugins..."
          value={query}
          onChange={handleQueryChange}
          onClear={handleClearSearch}
          onSubmit={handleSearchSubmit}
        />
        <BrowseCategorySelect
          categories={PLUGIN_CATEGORIES}
          value={activeCategory}
          onChange={handleCategoryChange}
          responsive
        />
        <div
          className="flex flex-wrap items-center gap-2"
          role="group"
          aria-label="Plugin capabilities"
        >
          <select
            className="browse-sort-trigger"
            aria-label="Add capability"
            value=""
            onChange={(event) => setCapabilities([...activeCapabilities, event.target.value])}
          >
            <option value="" disabled>
              Add capability
            </option>
            {PLUGIN_CAPABILITIES.filter(({ slug }) => !activeCapabilities.includes(slug)).map(
              ({ slug }) => (
                <option key={slug} value={slug}>
                  {slug}
                </option>
              ),
            )}
          </select>
          {activeCapabilities.map((slug) => (
            <Button
              key={slug}
              type="button"
              variant="outline"
              size="sm"
              aria-label={"Remove " + slug + " capability"}
              onClick={() => setCapabilities(activeCapabilities.filter((value) => value !== slug))}
            >
              {slug} <span aria-hidden="true">×</span>
            </Button>
          ))}
        </div>
        <BrowseTopicChips
          topics={categoryTopics ?? []}
          activeTopic={activeTopic}
          onChange={handleTopicChange}
          loading={Boolean(activeCategory && categoryTopics === undefined)}
        />
      </BrowseControls>
      <div className="browse-layout browse-layout-with-sidebar">
        <BrowseCategorySidebar
          ariaLabel="Plugin categories"
          categories={PLUGIN_CATEGORIES}
          value={activeCategory}
          onChange={handleCategoryChange}
        />
        <div className="browse-results">
          {isLoading ? (
            <BrowseResultsSkeleton showCategoryColumn={false} />
          ) : apiError ? (
            <div className="empty-state">
              <PackageSearch size={22} className="empty-state-icon" aria-hidden="true" />
              <p className="empty-state-title">Unable to load plugins</p>
              <p className="empty-state-body">
                The plugin catalog is temporarily unavailable. Please try again later.
              </p>
            </div>
          ) : rateLimited ? (
            <div className="empty-state">
              <PackageSearch size={22} className="empty-state-icon" aria-hidden="true" />
              <p className="empty-state-title">Plugin catalog is temporarily unavailable</p>
              <p className="empty-state-body">Try again {formatRetryDelay(retryAfterSeconds)}.</p>
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="empty-state">
              <p className="empty-state-title">No plugins found</p>
              <p className="empty-state-body">Try a different search term or remove filters.</p>
              <Button asChild size="sm" className="mt-4">
                <Link
                  to="/add"
                  search={{ kind: "plugin", ownerHandle: undefined, method: undefined }}
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Add a plugin
                </Link>
              </Button>
            </div>
          ) : hasQuery ? (
            <>
              <SearchCorrection label={brand?.typo ? brand.label : undefined} />
              <SearchResultSections results={searchResults}>
                {(rows) => <PluginResultItems items={rows.map((row) => row.plugin)} />}
              </SearchResultSections>
            </>
          ) : (
            <div className="browse-list-stack">
              <div className="results-list">
                <PluginResultItems items={visibleItems} />
              </div>
            </div>
          )}

          {!isLoading && !hasQuery && (nextCursor || isLoadingMore) ? (
            <div ref={loadMoreRef} className="mt-5 flex flex-col items-center gap-3">
              {loadMoreError ? <p role="status">{loadMoreError}</p> : null}
              <Button variant="primary" type="button" onClick={loadMore} disabled={isLoadingMore}>
                {isLoadingMore ? "Loading..." : loadMoreError ? "Try again" : "Load more"}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </main>
  );
}
