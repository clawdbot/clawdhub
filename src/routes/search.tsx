import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Plus, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../../convex/_generated/api";
import { PluginListItem, PluginResultItems } from "../components/PluginListItem";
import { PublisherListItem } from "../components/PublisherListItem";
import { SearchCorrection, SearchResultSections } from "../components/SearchResultSections";
import { BrowseResultsSkeleton } from "../components/skeletons/BrowseResultsSkeleton";
import { SkillListItem } from "../components/SkillListItem";
import { SkillsShListItem } from "../components/SkillsShListItem";
import { Card } from "../components/ui/card";
import { convexHttp } from "../convex/client";
import { emitPublicSearchSubmission } from "../lib/analyticsEvents";
import {
  navigateWithManualCatalogSearch,
  takeManualCatalogSearch,
  type ManualCatalogSearch,
} from "../lib/manualCatalogSearch";
import { findOfficialBrand } from "../lib/searchPresentation";
import type { CanonicalSkillSearchResult } from "../lib/skillsShCatalog";
import { buildTemplateDetailHref } from "../lib/templateRoutes";
import { useAnalyticsSearchResults } from "../lib/useAnalyticsSearchResults";
import {
  useUnifiedSearch,
  toUnifiedSkillResult,
  type UnifiedSearchInitialData,
  type UnifiedSearchType,
  type UnifiedCreatorResult,
  type UnifiedResult,
  type UnifiedSkillResult,
  type UnifiedTemplateResult,
} from "../lib/useUnifiedSearch";

const SEARCH_PAGE_SIZE = 25;

type SearchState = {
  q?: string;
  type?: UnifiedSearchType;
};

export const Route = createFileRoute("/search")({
  validateSearch: (search: Record<string, unknown>): SearchState => ({
    q: typeof search.q === "string" && search.q.trim() ? search.q : undefined,
    type:
      search.type === "skills" ||
      search.type === "plugins" ||
      search.type === "templates" ||
      search.type === "creators"
        ? search.type
        : undefined,
  }),
  loaderDeps: ({ search }) => ({
    q: search.q,
  }),
  beforeLoad: ({ search, preload }) => ({
    manualCatalogSearch: preload ? null : takeManualCatalogSearch(search.q),
  }),
  loader: async ({ deps, context }): Promise<UnifiedSearchInitialData | null> =>
    context.manualCatalogSearch &&
    !context.manualCatalogSearch.consumed.skill &&
    (!context.manualCatalogSearch.kinds || context.manualCatalogSearch.kinds.includes("skill"))
      ? null
      : await loadInitialSearchResults(deps.q),
  component: UnifiedSearchPage,
});

async function loadInitialSearchResults(query: string | undefined) {
  const trimmed = query?.trim();
  if (!trimmed) return null;

  try {
    const skillsRaw = (await convexHttp.action(api.search.searchSkills, {
      query: trimmed,
      limit: SEARCH_PAGE_SIZE + 1,
    })) as CanonicalSkillSearchResult[];
    const skillMatches = skillsRaw
      .map(toUnifiedSkillResult)
      .filter((entry): entry is UnifiedSkillResult => entry !== null);
    return {
      query: trimmed,
      activeType: "all" as const,
      limits: {
        skills: SEARCH_PAGE_SIZE,
        plugins: SEARCH_PAGE_SIZE,
        templates: SEARCH_PAGE_SIZE,
        creators: SEARCH_PAGE_SIZE,
      },
      skillResults: skillMatches.slice(0, SEARCH_PAGE_SIZE),
      pluginResults: [],
      templateResults: [],
      creatorResults: [],
      skillHasMore: skillMatches.length > SEARCH_PAGE_SIZE,
      pluginHasMore: false,
      templateHasMore: false,
      creatorHasMore: false,
    };
  } catch (error) {
    console.error("Failed to load initial search results:", error);
    return null;
  }
}

function UnifiedSearchPage() {
  const search = Route.useSearch();
  const { manualCatalogSearch } = Route.useRouteContext();
  const initialSearch = Route.useLoaderData() as UnifiedSearchInitialData | null | undefined;
  const navigate = useNavigate();
  const activeType = search.type ?? "all";
  const [query, setQuery] = useState(search.q ?? "");
  const lastManualSearchRef = useRef<ManualCatalogSearch | null>(manualCatalogSearch);
  const [resultLimit, setResultLimit] = useState(SEARCH_PAGE_SIZE);

  useEffect(() => {
    // Query navigation keeps this page mounted; retain the header's consumed intent.
    if (manualCatalogSearch) lastManualSearchRef.current = manualCatalogSearch;
  }, [manualCatalogSearch]);

  useEffect(() => {
    setQuery(search.q ?? "");
  }, [search.q]);

  useEffect(() => {
    setResultLimit(SEARCH_PAGE_SIZE);
  }, [search.q, activeType]);

  const {
    results: allResults,
    skillResults,
    pluginResults,
    templateResults,
    creatorResults,
    skillCount,
    pluginCount,
    templateCount,
    creatorCount,
    skillHasMore,
    pluginHasMore,
    templateHasMore,
    creatorHasMore,
    isSearching,
    pluginSearchError,
    skillSearchError,
    templateSearchError,
  } = useUnifiedSearch(search.q ?? "", {
    ...(manualCatalogSearch ? { manualCatalogSearch } : {}),
    ...(initialSearch ? { initialData: initialSearch } : null),
    limits: {
      skills: resultLimit,
      plugins: resultLimit,
      templates: resultLimit,
      creators: resultLimit,
    },
  });
  const matches: UnifiedResult[] =
    activeType === "all"
      ? allResults
      : activeType === "skills"
        ? skillResults
        : activeType === "plugins"
          ? pluginResults
          : activeType === "templates"
            ? templateResults
            : creatorResults;
  const results = matches.filter(
    (item) =>
      item.type !== "template" ||
      buildTemplateDetailHref(item.template.name, item.template.ownerHandle),
  );
  const brand = search.q && !isSearching ? findOfficialBrand(search.q, results) : null;
  const correction = brand?.typo ? brand.label : undefined;
  const allCount = skillCount + pluginCount + templateCount + creatorCount;
  const allHasMore = skillHasMore || pluginHasMore || templateHasMore || creatorHasMore;
  // Search analytics describe skill and plugin catalog searches only.
  const isCatalogSearchType = activeType !== "creators" && activeType !== "templates";
  useAnalyticsSearchResults({
    query: isCatalogSearchType ? search.q : undefined,
    count: results.length,
    loading: isSearching,
    failed:
      activeType === "skills"
        ? skillSearchError
        : activeType === "plugins"
          ? pluginSearchError
          : skillSearchError || pluginSearchError,
    context: activeType === "skills" || activeType === "plugins" ? activeType : "all",
    complete: !(activeType === "skills"
      ? skillHasMore
      : activeType === "plugins"
        ? pluginHasMore
        : allHasMore),
  });
  const canLoadMore =
    search.q &&
    !isSearching &&
    ((activeType === "all" && allHasMore) ||
      (activeType === "skills" && skillHasMore) ||
      (activeType === "plugins" && pluginHasMore) ||
      (activeType === "templates" && templateHasMore) ||
      (activeType === "creators" && creatorHasMore));
  const hasOtherTypeMatches = activeType !== "all" && allCount > 0;

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (activeType !== "creators" && activeType !== "templates")
      emitPublicSearchSubmission(trimmed, activeType, "search_results");
    if (lastManualSearchRef.current?.query !== trimmed) {
      lastManualSearchRef.current = {
        query: trimmed,
        consumed: {},
        kinds:
          activeType === "all"
            ? ["skill", "plugin"]
            : activeType === "skills"
              ? ["skill"]
              : activeType === "plugins"
                ? ["plugin"]
                : [],
      };
    }
    const intent = trimmed && isCatalogSearchType ? lastManualSearchRef.current : null;
    void navigateWithManualCatalogSearch(intent, () =>
      navigate({
        to: "/search",
        search: {
          q: query.trim() || undefined,
          type: search.type,
        },
      }),
    );
  };

  const setType = (type: UnifiedSearchType) => {
    void navigate({
      to: "/search",
      search: {
        q: search.q,
        type: type === "all" ? undefined : type,
      },
      replace: true,
    });
  };

  const clearSearch = () => {
    lastManualSearchRef.current = null;
    setQuery("");
    void navigate({
      to: "/search",
      search: { q: undefined, type: search.type },
      replace: true,
    });
  };

  return (
    <main className="browse-page">
      <h1 className="browse-title mb-4">
        {search.q ? (
          <>
            Search results for{" "}
            <span className="text-[color:var(--accent)]">"{correction ?? search.q}"</span>
          </>
        ) : (
          "Search"
        )}
      </h1>

      <form className="search-page-form" onSubmit={handleSearch}>
        <div className="browse-search-bar search-page-field max-w-[560px] flex-1">
          <Search size={16} className="navbar-search-icon" aria-hidden="true" />
          <input
            className="browse-search-input"
            type="text"
            placeholder="Search skills, plugins, templates, and creators..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
          />
          {query ? (
            <button
              className="search-clear-button"
              type="button"
              aria-label="Clear search"
              onClick={clearSearch}
            >
              <X size={15} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </form>

      <SearchCorrection label={correction} />
      <div className="search-tabs">
        <button
          className={`search-tab${activeType === "all" ? " is-active" : ""}`}
          type="button"
          onClick={() => setType("all")}
        >
          All
        </button>
        <button
          className={`search-tab${activeType === "plugins" ? " is-active" : ""}`}
          type="button"
          onClick={() => setType("plugins")}
        >
          Plugins
        </button>
        <button
          className={`search-tab${activeType === "skills" ? " is-active" : ""}`}
          type="button"
          onClick={() => setType("skills")}
        >
          Skills
        </button>
        <button
          className={`search-tab${activeType === "templates" ? " is-active" : ""}`}
          type="button"
          onClick={() => setType("templates")}
        >
          Templates
        </button>
        <button
          className={`search-tab${activeType === "creators" ? " is-active" : ""}`}
          type="button"
          onClick={() => setType("creators")}
        >
          Creators
        </button>
      </div>

      {!isSearching && skillSearchError && (activeType === "all" || activeType === "skills") ? (
        <div role="alert" className="empty-state">
          <p className="empty-state-title">Unable to search skills</p>
          <p className="empty-state-body">
            The skill catalog is temporarily unavailable. Please try again later.
          </p>
        </div>
      ) : null}
      {!isSearching && pluginSearchError && (activeType === "all" || activeType === "plugins") ? (
        <div role="alert" className="empty-state">
          <p className="empty-state-title">Unable to search plugins</p>
          <p className="empty-state-body">
            The plugin catalog is temporarily unavailable. Please try again later.
          </p>
        </div>
      ) : null}
      {!isSearching &&
      templateSearchError &&
      (activeType === "all" || activeType === "templates") ? (
        <div role="alert" className="empty-state">
          <p className="empty-state-title">Unable to search templates</p>
          <p className="empty-state-body">
            The Template catalog is temporarily unavailable. Please try again later.
          </p>
        </div>
      ) : null}
      {isSearching ? (
        <BrowseResultsSkeleton count={activeType === "all" ? 8 : 6} />
      ) : !search.q ? (
        <Card className="text-center p-10">
          <p className="text-ink-soft">
            Enter a search term to find skills, plugins, templates, and creators
          </p>
        </Card>
      ) : results.length === 0 &&
        ((pluginSearchError && (activeType === "all" || activeType === "plugins")) ||
          (skillSearchError && (activeType === "all" || activeType === "skills")) ||
          (templateSearchError &&
            (activeType === "all" || activeType === "templates"))) ? null : results.length === 0 ? (
        <SearchEmptyState
          activeType={activeType}
          hasOtherTypeMatches={hasOtherTypeMatches}
          onSearchAllTypes={() => setType("all")}
          query={search.q}
        />
      ) : (
        <>
          <SearchResultSections results={results}>
            {(rows) => (
              <>
                <PluginResultItems
                  items={rows.flatMap((item) => (item.type === "plugin" ? [item.plugin] : []))}
                />
                {rows.map((item) =>
                  item.type === "skill" || item.type === "skills-sh" ? (
                    <SkillResultRow key={skillResultKey(item)} result={item} />
                  ) : item.type === "template" ? (
                    <TemplateResultRow key={item.template.name} result={item} />
                  ) : null,
                )}
                <CreatorResultsList results={rows.filter((item) => item.type === "creator")} />
              </>
            )}
          </SearchResultSections>
          {canLoadMore ? (
            <div className="search-load-more">
              <button
                type="button"
                className="search-load-more-button"
                onClick={() => setResultLimit((limit) => limit + SEARCH_PAGE_SIZE)}
              >
                Load more
              </button>
            </div>
          ) : null}
        </>
      )}
    </main>
  );
}

function SearchEmptyState({
  activeType,
  hasOtherTypeMatches,
  onSearchAllTypes,
  query,
}: {
  activeType: UnifiedSearchType;
  hasOtherTypeMatches: boolean;
  onSearchAllTypes: () => void;
  query: string;
}) {
  const browseHref =
    activeType === "plugins"
      ? "/plugins"
      : activeType === "templates"
        ? "/templates"
        : activeType === "creators"
          ? "/official"
          : "/skills";
  const browseLabel =
    activeType === "plugins"
      ? "Show all plugins"
      : activeType === "templates"
        ? "Show all templates"
        : activeType === "creators"
          ? "Browse official organizations"
          : "Show all skills";

  return (
    <Card className="search-empty-state">
      <p className="search-empty-title">No matches for "{query}"</p>
      <div className="search-empty-actions">
        {hasOtherTypeMatches ? (
          <button type="button" className="search-empty-action" onClick={onSearchAllTypes}>
            Search all types
          </button>
        ) : null}
        <a className="search-empty-action" href={browseHref}>
          {browseLabel}
        </a>
        {/* The Add page publishes skills and plugins; it has no Template flow to offer here. */}
        {activeType === "templates" ? null : (
          <a
            className="search-empty-action"
            href={`/add?kind=${activeType === "plugins" ? "plugin" : "skill"}`}
          >
            <Plus size={14} aria-hidden="true" />
            {activeType === "plugins" ? "Add a plugin" : "Add a skill or plugin"}
          </a>
        )}
      </div>
    </Card>
  );
}

function CreatorResultsList({ results }: { results: UnifiedCreatorResult[] }) {
  if (results.length === 0) return null;

  return (
    <div className="browse-list-stack">
      <div className="publisher-directory-list">
        {results.map((item) => (
          <PublisherListItem key={`creator-${item.creator._id}`} publisher={item.creator} />
        ))}
      </div>
    </div>
  );
}

function SkillResultRow({ result }: { result: UnifiedSkillResult }) {
  if (result.type === "skills-sh") return <SkillsShListItem result={result.result} />;
  return (
    <SkillListItem skill={result.skill} ownerHandle={result.ownerHandle} owner={result.owner} />
  );
}

function skillResultKey(result: UnifiedSkillResult) {
  return result.type === "skills-sh"
    ? `skills-sh-${result.result.externalId}`
    : `skill-${result.skill._id}`;
}

function TemplateResultRow({ result }: { result: UnifiedTemplateResult }) {
  const href = buildTemplateDetailHref(result.template.name, result.template.ownerHandle);
  // A Template without a resolvable publisher has no detail page to open.
  if (!href) return null;
  return <PluginListItem item={result.template} itemKind="template" href={href} />;
}
