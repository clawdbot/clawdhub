import { Link } from "@tanstack/react-router";
import { ArrowRight, Binoculars, CloudOff, Download, Loader2, Moon, Plus, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../convex/_generated/api";
import { convexHttp } from "../convex/client";
import { hasOfficialBadge } from "../lib/badges";
import { CATALOG_TABS } from "../lib/catalogTabs";
import { PLUGIN_CATEGORIES, SKILL_CATEGORIES } from "../lib/categories";
import {
  fetchHomePluginListing as fetchPluginListing,
  fetchHomeTrendingPluginListing,
  fetchHomeSkillListing as fetchSkillListing,
  searchHomeTrendingSkillListing,
  fetchHomeFeaturedSkillListing,
  DEFAULT_HOME_LISTING_VIEW,
  HOME_LISTING_PAGE_SIZE,
  HOME_NEW_WINDOW_MS,
  homeListingCacheKey as listingCacheKey,
  isHomeTrendingSkillEntry,
  type HomeListingCacheEntry,
  type HomeListingInitialData,
  type HomeNativeSkillListingEntry,
  type HomeSkillListingEntry as SkillPageEntry,
  type HomeListingKind as ListingKind,
  type HomeListingTab as ListingTab,
  type HomeListingView,
  type TrendingFeedState,
} from "../lib/homeListingData";
import { consumeManualCatalogSearch, type ManualCatalogSearch } from "../lib/manualCatalogSearch";
import { formatCompactStat } from "../lib/numberFormat";
import { fetchPluginCatalog, type PackageListItem } from "../lib/packageApi";
import { presentationTitle } from "../lib/presentationTitle";
import { PUBLIC_CATALOG_NAME_PREVIEW_LENGTH, truncateText } from "../lib/truncateText";
import { usePluginRouteLinks } from "../lib/usePluginRouteLinks";
import {
  BrowseControlsDivider,
  BrowseCategorySelect,
  BrowseSearchInput,
  BrowseSearchPanel,
  BrowseSearchTrigger,
  useBrowseSearchDisclosure,
} from "./BrowseControls";
import { MarketplaceIcon } from "./MarketplaceIcon";
import { OfficialBadge } from "./OfficialBadge";
import { BrowseResultsSkeleton } from "./skeletons/BrowseResultsSkeleton";
import { SkillListingRow, SkillListingSkeleton } from "./SkillListingRow";

const LISTING_PAGE_SIZE = HOME_LISTING_PAGE_SIZE;
const LISTING_SEARCH_DEBOUNCE_MS = 220;
const EMPTY_CATEGORY_SLUGS: string[] = [];

function HomeListingEmptyPanel({
  variant,
  searchTitle,
  onClear,
  kind = "skills",
}: {
  variant: "error" | "empty" | "filter" | "search" | "trendingEmpty" | "trendingUnavailable";
  searchTitle?: string;
  onClear?: () => void;
  kind?: ListingKind;
}) {
  const Icon =
    variant === "error" || variant === "trendingUnavailable"
      ? CloudOff
      : variant === "search"
        ? Binoculars
        : Moon;
  const title =
    variant === "trendingUnavailable"
      ? "24-hour Trending unavailable"
      : variant === "trendingEmpty"
        ? "No 24-hour activity yet"
        : variant === "error"
          ? "Listings took a coffee break"
          : variant === "search"
            ? searchTitle
            : "Quiet shelf";
  const body =
    variant === "trendingUnavailable"
      ? "The canonical 24-hour feed isn't available right now. Try another tab."
      : variant === "trendingEmpty"
        ? `No ${kind} have eligible activity in the current 24-hour window.`
        : variant === "error"
          ? "We couldn't load this slice of the catalog. Give it another try in a moment."
          : variant === "search"
            ? "Try a different filter or search the full catalog."
            : variant === "filter"
              ? "Nothing matches this category on the selected tab."
              : "Nothing on this tab right now. Peek at another tab.";

  return (
    <div className="home-v2-listing-empty" role="status">
      <div className="home-v2-listing-empty-icon" aria-hidden="true">
        <Icon size={26} strokeWidth={1.6} />
      </div>
      <p className="home-v2-listing-empty-title">{title}</p>
      <p className="home-v2-listing-empty-body">{body}</p>
      {onClear ? (
        <button type="button" className="home-v2-listing-empty-action" onClick={onClear}>
          <X size={15} aria-hidden="true" />
          {variant === "search" ? "Clear search" : "Clear category"}
        </button>
      ) : null}
    </div>
  );
}

function HomeListingResults({
  showMore,
  loadingMore,
  onSeeMore,
  children,
}: {
  showMore: boolean;
  loadingMore: boolean;
  onSeeMore: () => void;
  children: ReactNode;
}) {
  return (
    <div className={`home-v2-listing-results${showMore ? " is-collapsed" : ""} is-list`}>
      {children}
      {showMore ? (
        <div className="home-v2-listing-more">
          <div className="home-v2-listing-more-fade" aria-hidden="true" />
          <button
            type="button"
            className="home-v2-listing-more-btn"
            onClick={onSeeMore}
            disabled={loadingMore}
            data-loading={loadingMore}
          >
            {loadingMore ? (
              <Loader2 size={14} aria-hidden="true" className="home-v2-listing-more-spinner" />
            ) : (
              <Plus size={14} aria-hidden="true" />
            )}
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function HomeListingPluginRow({
  plugin,
  showDownloads,
  showFeaturedPublisherArt,
}: {
  plugin: PackageListItem;
  showDownloads: boolean;
  showFeaturedPublisherArt: boolean;
}) {
  const name = presentationTitle(plugin.displayName, plugin.name);
  const getPluginHref = usePluginRouteLinks([plugin]);
  const pluginHref = getPluginHref(plugin);
  const trendingDownloads = plugin.trending24h?.downloads;
  const downloadLabel = trendingDownloads == null ? "Downloads" : "24-hour downloads";
  const publisherFallback =
    showFeaturedPublisherArt && plugin.featuredAt != null
      ? { handle: plugin.ownerHandle, image: plugin.ownerImage, official: plugin.ownerOfficial }
      : undefined;

  return (
    <Link
      to={pluginHref}
      className={`home-v2-listing-row home-v2-listing-row-with-icon${
        showDownloads ? "" : " has-no-stats"
      }`}
    >
      <span className="home-v2-listing-row-icon" aria-hidden="true">
        <MarketplaceIcon
          kind="plugin"
          label={name}
          imageUrl={plugin.icon}
          publisherFallback={publisherFallback}
          size="sm"
        />
      </span>
      <div className="home-v2-listing-row-body">
        <div className="home-v2-listing-row-title">
          <span className="home-v2-listing-row-name" title={name}>
            {truncateText(name, PUBLIC_CATALOG_NAME_PREVIEW_LENGTH)}
          </span>
          {plugin.ownerHandle ? (
            <span className="home-v2-listing-row-by">@{plugin.ownerHandle}</span>
          ) : null}
          {hasOfficialBadge(plugin.isOfficial, plugin.ownerOfficial) ? <OfficialBadge /> : null}
        </div>
        <p className="home-v2-listing-row-summary">
          {truncateText(plugin.summary || "Gateway plugin for OpenClaw workflows.", 80)}
        </p>
      </div>
      {showDownloads ? (
        <div className="home-v2-listing-row-stats">
          <span title={downloadLabel}>
            <Download size={14} aria-hidden="true" />
            <span className="sr-only">{downloadLabel}: </span>
            {formatCompactStat(trendingDownloads ?? plugin.stats?.downloads ?? 0)}
          </span>
        </div>
      ) : null}
    </Link>
  );
}

type HomeListingSectionProps = {
  initialListing?: HomeListingInitialData | null;
  /** Kind and tab requested by the URL; defaults to the loader listing's view. */
  requestedView?: HomeListingView;
  /** Called after the visible kind or tab changes so the route can mirror it in the URL. */
  onViewChange?: (view: HomeListingView) => void;
};

function createInitialListingCache(initialListing: HomeListingInitialData | null) {
  const cache = new Map<string, HomeListingCacheEntry>();
  if (!initialListing) return cache;
  cache.set(
    listingCacheKey({
      kind: initialListing.kind,
      tab: initialListing.tab,
      categorySlugs: initialListing.categorySlugs,
      fetchLimit: initialListing.fetchLimit,
    }),
    initialListing,
  );
  return cache;
}

export function HomeListingSection({
  initialListing = null,
  requestedView,
  onViewChange,
}: HomeListingSectionProps = {}) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const searchRequestRef = useRef(0);
  const manualSearchRef = useRef<ManualCatalogSearch | null>(null);
  const listingCacheRef = useRef<Map<string, HomeListingCacheEntry> | null>(null);
  listingCacheRef.current ??= createInitialListingCache(initialListing);
  const listingCache = listingCacheRef.current;

  const startView =
    requestedView ??
    (initialListing
      ? { kind: initialListing.kind, tab: initialListing.tab }
      : DEFAULT_HOME_LISTING_VIEW);
  // A cached loader listing can belong to another view after client navigation;
  // only show it when it answers the requested view.
  const matchingListing =
    initialListing?.kind === startView.kind && initialListing.tab === startView.tab
      ? initialListing
      : null;
  const initialTrendingUnavailable =
    matchingListing?.kind === "skills" && matchingListing.trendingState === "unavailable";
  const shownListing = initialTrendingUnavailable ? null : matchingListing;
  // Last view both sides agree on; distinguishes our own URL updates from outside navigation.
  const syncedViewRef = useRef<HomeListingView>(startView);

  const [kind, setKind] = useState<ListingKind>(startView.kind);
  const [tab, setTab] = useState<ListingTab>(
    initialTrendingUnavailable ? "featured" : startView.tab,
  );
  const [categorySlug, setCategorySlug] = useState<string | undefined>();
  const [searchQuery, setSearchQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(LISTING_PAGE_SIZE);
  const [fetchLimit, setFetchLimit] = useState(LISTING_PAGE_SIZE);
  const [skills, setSkills] = useState<SkillPageEntry[]>(
    shownListing?.kind === "skills" ? shownListing.items : [],
  );
  const [plugins, setPlugins] = useState<PackageListItem[]>(
    shownListing?.kind === "plugins" ? shownListing.items : [],
  );
  const [status, setStatus] = useState<"loading" | "idle" | "error">(
    shownListing ? "idle" : "loading",
  );
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchSkills, setSearchSkills] = useState<SkillPageEntry[]>([]);
  const [searchPlugins, setSearchPlugins] = useState<PackageListItem[]>([]);
  const [searchStatus, setSearchStatus] = useState<"loading" | "idle" | "error">("idle");
  const [listingHasMore, setListingHasMore] = useState(shownListing?.hasMore ?? false);
  const [trendingState, setTrendingState] = useState<TrendingFeedState | undefined>(
    shownListing?.kind === "skills" ? shownListing.trendingState : undefined,
  );
  const [canonicalTrendingUnavailable, setCanonicalTrendingUnavailable] = useState(
    initialTrendingUnavailable,
  );
  const clearSearch = useCallback(() => {
    manualSearchRef.current = null;
    setSearchQuery("");
  }, []);
  const searchDisclosure = useBrowseSearchDisclosure({
    value: searchQuery,
    onClear: clearSearch,
    inputRef: searchInputRef,
  });

  const trimmedSearch = searchQuery.trim();
  const isSearchMode = trimmedSearch.length > 0;
  const filterScope = `${tab} ${kind}`;
  const filterLabel = `Filter ${filterScope}`;
  const categorySlugs = useMemo(
    () => (categorySlug ? [categorySlug] : EMPTY_CATEGORY_SLUGS),
    [categorySlug],
  );
  const listingCategories = kind === "skills" ? SKILL_CATEGORIES : PLUGIN_CATEGORIES;
  // Featured is a curated order, so download counts would read as a ranking it does not use.
  const showDownloads = tab !== "featured";

  const visibleTabs =
    kind === "skills"
      ? CATALOG_TABS.filter(
          (candidate) => candidate.value !== "trending" || !canonicalTrendingUnavailable,
        )
      : CATALOG_TABS;

  const activeItems = isSearchMode
    ? kind === "skills"
      ? searchSkills
      : searchPlugins
    : kind === "skills"
      ? skills
      : plugins;
  const activeStatus = isSearchMode ? searchStatus : status;
  const isEmpty = activeStatus === "idle" && activeItems.length === 0;
  const showListingMore =
    activeStatus === "idle" && (activeItems.length > visibleCount || listingHasMore);

  useEffect(() => {
    if (isSearchMode) return undefined;
    const cacheKey = listingCacheKey({
      kind,
      tab,
      categorySlugs,
      fetchLimit,
    });
    const controller = new AbortController();
    const publishListing = (entry: HomeListingCacheEntry) => {
      if (controller.signal.aborted) return;
      listingCache.set(cacheKey, entry);
      if (entry.kind === "skills") {
        setSkills(entry.items);
        setTrendingState(entry.trendingState);
        if (tab === "trending") {
          const unavailable = entry.trendingState === "unavailable";
          setCanonicalTrendingUnavailable(unavailable);
          if (unavailable) setTab("featured");
        }
      } else {
        setPlugins(entry.items);
        setTrendingState(undefined);
      }
      setListingHasMore(entry.hasMore);
      setStatus("idle");
    };
    const cached = listingCache.get(cacheKey);
    if (cached) {
      publishListing(cached);
      setLoadingMore(false);
      return undefined;
    }

    // "Load more" only grows fetchLimit: keep the existing rows mounted and
    // append, instead of swapping in the skeleton (which collapses height and
    // throws away the scroll position).
    const isLoadMore = fetchLimit > LISTING_PAGE_SIZE;
    if (isLoadMore) {
      setLoadingMore(true);
    } else {
      setStatus("loading");
      setListingHasMore(false);
    }

    const load =
      kind === "skills"
        ? fetchSkillListing(tab, categorySlugs, fetchLimit, controller.signal).then((result) =>
            publishListing({
              kind: "skills",
              items: result.page,
              hasMore: result.hasMore,
              trendingState: result.trendingState,
            }),
          )
        : fetchPluginListing(tab, categorySlugs, fetchLimit, controller.signal).then((result) =>
            publishListing({
              kind: "plugins",
              items: result.items,
              hasMore: result.hasMore,
            }),
          );

    load
      .catch(() => {
        if (controller.signal.aborted) return;
        // On a load-more failure keep what's already shown instead of wiping it.
        if (isLoadMore) return;
        if (kind === "skills") {
          setSkills([]);
          setStatus("error");
          return;
        }
        setPlugins([]);
        setStatus("error");
      })
      .finally(() => {
        if (controller.signal.aborted) return;
        setLoadingMore(false);
      });

    return () => controller.abort();
  }, [categorySlug, fetchLimit, isSearchMode, kind, listingCache, tab]);

  useEffect(() => {
    if (!isSearchMode) {
      setSearchSkills([]);
      setSearchPlugins([]);
      setSearchStatus("idle");
      setLoadingMore(false);
      return undefined;
    }

    searchRequestRef.current += 1;
    const requestId = searchRequestRef.current;
    const controller = new AbortController();
    const isLoadMore = fetchLimit > LISTING_PAGE_SIZE;
    if (isLoadMore) {
      setLoadingMore(true);
    } else {
      setSearchStatus("loading");
      setListingHasMore(false);
    }

    const handle = window.setTimeout(() => {
      const searchSource =
        tab !== "trending" &&
        consumeManualCatalogSearch(
          manualSearchRef.current,
          kind === "skills" ? "skill" : "plugin",
          trimmedSearch,
        )
          ? ("clawhub-web" as const)
          : undefined;
      manualSearchRef.current = null;
      const load =
        kind === "skills" && tab === "trending"
          ? searchHomeTrendingSkillListing(trimmedSearch, fetchLimit, controller.signal).then(
              (result) => {
                if (controller.signal.aborted || requestId !== searchRequestRef.current) return;
                const unavailable = result.trendingState === "unavailable";
                setCanonicalTrendingUnavailable(unavailable);
                if (unavailable) {
                  setTab("featured");
                  return;
                }
                setSearchSkills(result.page);
                setTrendingState(result.trendingState);
                setListingHasMore(result.hasMore);
                setSearchStatus("idle");
              },
            )
          : kind === "skills" && tab === "featured"
            ? fetchHomeFeaturedSkillListing(
                categorySlug ? [categorySlug] : [],
                fetchLimit,
                trimmedSearch,
              ).then((result) => {
                if (controller.signal.aborted || requestId !== searchRequestRef.current) return;
                setSearchSkills(result.page);
                setListingHasMore(result.hasMore);
                setSearchStatus("idle");
              })
            : kind === "skills"
              ? convexHttp
                  .action(api.search.searchNativeSkills, {
                    query: trimmedSearch,
                    ...(searchSource ? { searchSource } : {}),
                    limit: fetchLimit,
                    ...(tab === "official" ? { officialOnly: true } : {}),
                    ...(tab === "new" ? { createdAfter: Date.now() - HOME_NEW_WINDOW_MS } : {}),
                    ...(categorySlug ? { categorySlug } : {}),
                  })
                  .then((hits) => {
                    if (controller.signal.aborted || requestId !== searchRequestRef.current) return;
                    const searchHits = hits as HomeNativeSkillListingEntry[];
                    setSearchSkills(searchHits);
                    setListingHasMore(searchHits.length >= fetchLimit);
                    setSearchStatus("idle");
                  })
              : (tab === "trending"
                  ? fetchHomeTrendingPluginListing(fetchLimit, controller.signal, trimmedSearch)
                  : fetchPluginCatalog({
                      q: trimmedSearch,
                      ...(searchSource ? { searchSource } : {}),
                      category: categorySlug,
                      featured: tab === "featured" ? true : undefined,
                      isOfficial: tab === "official" ? true : undefined,
                      createdAfter: tab === "new" ? Date.now() - HOME_NEW_WINDOW_MS : undefined,
                      limit: fetchLimit,
                      signal: controller.signal,
                    }).then((result) => ({
                      items: result.items,
                      hasMore: result.nextCursor !== null || result.items.length >= fetchLimit,
                    }))
                ).then((result) => {
                  if (controller.signal.aborted || requestId !== searchRequestRef.current) return;
                  setSearchPlugins(result.items);
                  setListingHasMore(result.hasMore);
                  setSearchStatus("idle");
                });

      load
        .catch(() => {
          if (controller.signal.aborted || requestId !== searchRequestRef.current) return;
          if (isLoadMore) return;
          if (kind === "skills") setSearchSkills([]);
          else setSearchPlugins([]);
          setSearchStatus("error");
        })
        .finally(() => {
          if (controller.signal.aborted || requestId !== searchRequestRef.current) return;
          setLoadingMore(false);
        });
    }, LISTING_SEARCH_DEBOUNCE_MS);

    return () => {
      controller.abort();
      window.clearTimeout(handle);
    };
  }, [categorySlug, fetchLimit, isSearchMode, kind, tab, trimmedSearch]);

  useEffect(() => {
    setVisibleCount(LISTING_PAGE_SIZE);
    setFetchLimit(LISTING_PAGE_SIZE);
  }, [categorySlug, isSearchMode, kind, tab, trimmedSearch]);

  // Follow URL changes made outside this section, such as the header logo link.
  const requestedKind = requestedView?.kind;
  const requestedTab = requestedView?.tab;
  useEffect(() => {
    if (!requestedKind || !requestedTab) return;
    const synced = syncedViewRef.current;
    if (synced.kind === requestedKind && synced.tab === requestedTab) return;
    syncedViewRef.current = { kind: requestedKind, tab: requestedTab };
    // Outside navigation starts a fresh view, like choosing the kind and tab here.
    manualSearchRef.current = null;
    setCategorySlug(undefined);
    setKind(requestedKind);
    setTab(requestedTab);
  }, [requestedKind, requestedTab]);

  // Report every visible view change, including the Trending-unavailable fallback.
  useEffect(() => {
    const synced = syncedViewRef.current;
    if (synced.kind === kind && synced.tab === tab) return;
    syncedViewRef.current = { kind, tab };
    onViewChange?.({ kind, tab });
  }, [kind, onViewChange, tab]);

  const visibleSkills = (isSearchMode ? searchSkills : skills).slice(0, visibleCount);
  const visiblePlugins = (isSearchMode ? searchPlugins : plugins).slice(0, visibleCount);

  const handleSeeMore = () => {
    manualSearchRef.current = null;
    setVisibleCount((count) => count + LISTING_PAGE_SIZE);
    setFetchLimit((limit) => limit + LISTING_PAGE_SIZE);
  };

  const handleKindChange = (nextKind: ListingKind) => {
    if (nextKind === kind) return;
    manualSearchRef.current = null;
    setKind(nextKind);
    setCategorySlug(undefined);
    setTab("featured");
  };

  const handleTabChange = (nextTab: ListingTab) => {
    manualSearchRef.current = null;
    if (nextTab === "trending") setCategorySlug(undefined);
    setTab(nextTab);
  };

  return (
    <section
      id="home-v2-listing"
      className="home-v2-listing oc-section"
      aria-label="Browse catalog"
    >
      <div className="home-v2-listing-controls">
        <div className="home-v2-listing-toolbar">
          <div className="home-v2-listing-primary">
            <div
              className="home-v2-listing-kind clawhub-segmented oc-segmented"
              role="group"
              aria-label="Content type"
            >
              <button
                type="button"
                className={`home-v2-listing-kind-btn clawhub-segmented-btn oc-segmented-item${
                  kind === "plugins" ? " is-active" : ""
                }`}
                aria-pressed={kind === "plugins"}
                onClick={() => handleKindChange("plugins")}
              >
                Plugins
              </button>
              <button
                type="button"
                className={`home-v2-listing-kind-btn clawhub-segmented-btn oc-segmented-item${
                  kind === "skills" ? " is-active" : ""
                }`}
                aria-pressed={kind === "skills"}
                onClick={() => handleKindChange("skills")}
              >
                Skills
              </button>
            </div>

            <BrowseControlsDivider />

            <div className="home-v2-listing-sort">
              <div className="home-v2-listing-sort-tabs" role="tablist" aria-label="Catalog view">
                {visibleTabs.map((item, index) => (
                  <button
                    key={item.value}
                    type="button"
                    role="tab"
                    aria-selected={tab === item.value}
                    tabIndex={tab === item.value ? 0 : -1}
                    ref={(node) => {
                      tabRefs.current[index] = node;
                    }}
                    className={`home-v2-listing-tab${tab === item.value ? " is-active" : ""}`}
                    onClick={() => handleTabChange(item.value)}
                    onKeyDown={(event) => {
                      let next = index;
                      if (event.key === "ArrowRight") next = (index + 1) % visibleTabs.length;
                      else if (event.key === "ArrowLeft") {
                        next = (index + visibleTabs.length - 1) % visibleTabs.length;
                      } else if (event.key === "Home") next = 0;
                      else if (event.key === "End") next = visibleTabs.length - 1;
                      else return;
                      event.preventDefault();
                      handleTabChange(visibleTabs[next].value);
                      tabRefs.current[next]?.focus();
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="home-v2-listing-actions">
            <BrowseSearchTrigger
              open={searchDisclosure.open}
              onOpen={searchDisclosure.openSearch}
              label={filterLabel}
            />
            {tab === "trending" ? null : (
              <BrowseCategorySelect
                categories={listingCategories}
                value={categorySlug}
                onChange={(category) => {
                  manualSearchRef.current = null;
                  setCategorySlug(category);
                }}
              />
            )}
          </div>
        </div>
        <BrowseSearchPanel open={searchDisclosure.open}>
          <BrowseSearchInput
            inputRef={searchInputRef}
            label={filterLabel}
            placeholder={`${filterLabel}…`}
            value={searchQuery}
            onChange={(next) => {
              if (next.trim() !== trimmedSearch) {
                manualSearchRef.current =
                  tab === "trending"
                    ? null
                    : {
                        query: next.trim(),
                        consumed: {},
                        kinds: [kind === "skills" ? "skill" : "plugin"],
                      };
              }
              setSearchQuery(next);
            }}
            onClear={searchDisclosure.closeSearch}
            closeLabel="Close search"
          />
          {isSearchMode ? (
            <div className="home-v2-listing-filter-context">
              <span>Filtering {filterScope}</span>
              <Link to={kind === "plugins" ? "/plugins" : "/skills"} search={{ q: trimmedSearch }}>
                Search all {kind} <ArrowRight size={14} aria-hidden="true" />
              </Link>
            </div>
          ) : null}
        </BrowseSearchPanel>
      </div>

      {activeStatus === "loading" ? (
        kind === "skills" ? (
          <SkillListingSkeleton showDownloads={showDownloads} />
        ) : (
          <BrowseResultsSkeleton showIcon={kind === "plugins"} showStats={showDownloads} />
        )
      ) : null}

      {activeStatus === "error" ? <HomeListingEmptyPanel variant="error" /> : null}

      {isEmpty ? (
        <HomeListingEmptyPanel
          kind={kind}
          variant={
            isSearchMode
              ? "search"
              : categorySlug
                ? "filter"
                : tab === "trending"
                  ? trendingState === "unavailable"
                    ? "trendingUnavailable"
                    : "trendingEmpty"
                  : "empty"
          }
          searchTitle={`No ${filterScope} match “${trimmedSearch}”`}
          onClear={
            isSearchMode
              ? searchDisclosure.closeSearch
              : categorySlug
                ? () => setCategorySlug(undefined)
                : undefined
          }
        />
      ) : null}

      {activeStatus === "idle" && kind === "skills" && visibleSkills.length > 0 ? (
        <HomeListingResults
          showMore={showListingMore}
          loadingMore={loadingMore}
          onSeeMore={handleSeeMore}
        >
          <div className="home-v2-listing-list">
            {visibleSkills.map((entry) => (
              <SkillListingRow
                key={
                  isHomeTrendingSkillEntry(entry)
                    ? entry.trending.id
                    : "external" in entry
                      ? entry.external.id
                      : String(entry.skill._id)
                }
                entry={entry}
                showDownloads={showDownloads}
              />
            ))}
          </div>
        </HomeListingResults>
      ) : null}

      {activeStatus === "idle" && kind === "plugins" && visiblePlugins.length > 0 ? (
        <HomeListingResults
          showMore={showListingMore}
          loadingMore={loadingMore}
          onSeeMore={handleSeeMore}
        >
          <div className="home-v2-listing-list">
            {visiblePlugins.map((plugin) => (
              <HomeListingPluginRow
                key={plugin.name}
                plugin={plugin}
                showDownloads={showDownloads}
                showFeaturedPublisherArt={tab === "featured" && !isSearchMode}
              />
            ))}
          </div>
        </HomeListingResults>
      ) : null}
    </section>
  );
}
