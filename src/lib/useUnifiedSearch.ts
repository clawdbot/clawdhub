import { useAction } from "convex/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../convex/_generated/api";
import { convexHttp } from "../convex/client";
import { consumeManualCatalogSearch, type ManualCatalogSearch } from "./manualCatalogSearch";
import { fetchPluginCatalog, fetchTemplateCatalog, type PackageListItem } from "./packageApi";
import type { PublicPublisher, PublicPublisherListItem, SkillListItemData } from "./publicUser";
import { fetchSkillSearch } from "./skillSearchApi";
import {
  toSkillsShSearchResult,
  type CanonicalSkillSearchResult,
  type SkillsShSearchResult,
} from "./skillsShCatalog";

export type UnifiedSearchType = "all" | "skills" | "plugins" | "templates" | "creators";

const MAX_UNIFIED_SEARCH_LIMIT = 100;
const MAX_CREATOR_SEARCH_LIMIT = 50;
const TEMPLATE_SEARCH_TIMEOUT_MS = 10_000;

type UnifiedNativeSkillResult = {
  type: "skill";
  skill: SkillListItemData & {
    ownerUserId: string;
    createdAt: number;
    stats: SkillListItemData["stats"] & { versions?: number };
  };
  ownerHandle: string | null;
  owner?: PublicPublisher | null;
  score: number;
};

type UnifiedSkillsShResult = {
  type: "skills-sh";
  result: SkillsShSearchResult;
  score: number;
};

export type UnifiedSkillResult = UnifiedNativeSkillResult | UnifiedSkillsShResult;

export function isUnifiedNativeSkillResult(
  result: UnifiedSkillResult,
): result is UnifiedNativeSkillResult {
  return result.type === "skill";
}

export type UnifiedPluginResult = {
  type: "plugin";
  plugin: PackageListItem;
};

export type UnifiedTemplateResult = {
  type: "template";
  template: PackageListItem<"template">;
};

export type UnifiedCreatorResult = {
  type: "creator";
  creator: PublicPublisherListItem;
};

export type UnifiedResult =
  | UnifiedSkillResult
  | UnifiedPluginResult
  | UnifiedTemplateResult
  | UnifiedCreatorResult;

type PublishedSearchResults = {
  query: string;
  skillResults: UnifiedSkillResult[];
  pluginResults: UnifiedPluginResult[];
  templateResults: UnifiedTemplateResult[];
  creatorResults: UnifiedCreatorResult[];
};

export type UnifiedSearchInitialData = PublishedSearchResults & {
  activeType: "all";
  limits: {
    skills: number;
    plugins: number;
    templates: number;
    creators: number;
  };
  skillHasMore: boolean;
  pluginHasMore: boolean;
  templateHasMore: boolean;
  creatorHasMore: boolean;
};

type UnifiedSearchOptions = {
  manualCatalogSearch?: ManualCatalogSearch | null;
  detectPluginHasMore?: boolean;
  // Suggestions can publish ready groups; full-page search keeps its loading boundary.
  publishPartialResults?: boolean;
  debounceMs?: number;
  enabled?: boolean;
  initialData?: UnifiedSearchInitialData | null;
  limits?: {
    skills?: number;
    plugins?: number;
    templates?: number;
    creators?: number;
  };
};

type CanonicalNativeResult = CanonicalSkillSearchResult & {
  source: "clawhub";
  native: {
    skill: UnifiedNativeSkillResult["skill"];
    ownerHandle: string | null;
    owner?: PublicPublisher | null;
  };
};

export function toUnifiedSkillResult(entry: CanonicalSkillSearchResult): UnifiedSkillResult | null {
  const external = toSkillsShSearchResult(entry);
  if (external) return { type: "skills-sh", result: external, score: entry.score };
  if (entry.source !== "clawhub" || !entry.native) return null;
  const native = entry as CanonicalNativeResult;
  return {
    type: "skill",
    skill: native.native.skill,
    ownerHandle: native.native.ownerHandle,
    owner: native.native.owner ?? null,
    score: entry.score,
  };
}

export function useUnifiedSearch(query: string, options: UnifiedSearchOptions = {}) {
  const searchSkills = useAction(api.search.searchSkills);
  const requestRef = useRef(0);
  const debounceMs = options.debounceMs ?? 300;
  const enabled = options.enabled ?? true;
  const manualCatalogSearch = options.manualCatalogSearch;
  const detectPluginHasMore = options.detectPluginHasMore ?? true;
  const publishPartialResults = options.publishPartialResults ?? false;
  const initialData = options.initialData ?? null;
  const skillLimit = Math.max(0, Math.min(options.limits?.skills ?? 25, MAX_UNIFIED_SEARCH_LIMIT));
  const pluginLimit = Math.max(
    0,
    Math.min(options.limits?.plugins ?? 25, MAX_UNIFIED_SEARCH_LIMIT),
  );
  const templateLimit = Math.max(
    0,
    Math.min(options.limits?.templates ?? 25, MAX_UNIFIED_SEARCH_LIMIT),
  );
  // The Template catalog rejects pages above the shared maximum, so the
  // one-row lookahead that detects another page stops there.
  const templateRequestLimit = Math.min(templateLimit + 1, MAX_UNIFIED_SEARCH_LIMIT);
  const creatorLimit = Math.max(
    0,
    Math.min(options.limits?.creators ?? 25, MAX_CREATOR_SEARCH_LIMIT),
  );
  const creatorRequestLimit = Math.min(creatorLimit + 1, MAX_CREATOR_SEARCH_LIMIT);
  const trimmedQuery = query.trim();
  const matchedInitialData =
    initialData &&
    initialData.query === trimmedQuery &&
    initialData.activeType === "all" &&
    initialData.limits.skills === skillLimit &&
    initialData.limits.plugins === pluginLimit &&
    initialData.limits.templates === templateLimit &&
    initialData.limits.creators === creatorLimit
      ? initialData
      : null;
  const [publishedResults, setPublishedResults] = useState<PublishedSearchResults>(() => ({
    query: trimmedQuery,
    skillResults: matchedInitialData?.skillResults ?? [],
    pluginResults: matchedInitialData?.pluginResults ?? [],
    templateResults: matchedInitialData?.templateResults ?? [],
    creatorResults: matchedInitialData?.creatorResults ?? [],
  }));
  const hasCurrentResults = publishedResults.query === trimmedQuery;
  const results = useMemo<UnifiedResult[]>(
    () => [
      ...publishedResults.pluginResults,
      ...publishedResults.skillResults,
      ...publishedResults.templateResults,
      ...publishedResults.creatorResults,
    ],
    [publishedResults],
  );
  const [skillHasMore, setSkillHasMore] = useState(() => matchedInitialData?.skillHasMore ?? false);
  const [pluginHasMore, setPluginHasMore] = useState(
    () => matchedInitialData?.pluginHasMore ?? false,
  );
  const [templateHasMore, setTemplateHasMore] = useState(
    () => matchedInitialData?.templateHasMore ?? false,
  );
  const [creatorHasMore, setCreatorHasMore] = useState(
    () => matchedInitialData?.creatorHasMore ?? false,
  );
  const [isSearching, setIsSearching] = useState(
    () => enabled && trimmedQuery.length > 0 && !matchedInitialData,
  );
  const [skillSearchError, setSkillSearchError] = useState(false);
  const [pluginSearchError, setPluginSearchError] = useState(false);
  const [templateSearchError, setTemplateSearchError] = useState(false);

  useEffect(() => {
    if (!matchedInitialData) return;
    setPublishedResults({
      query: matchedInitialData.query,
      skillResults: matchedInitialData.skillResults,
      pluginResults: matchedInitialData.pluginResults,
      templateResults: matchedInitialData.templateResults,
      creatorResults: matchedInitialData.creatorResults,
    });
    setSkillHasMore(matchedInitialData.skillHasMore);
    setPluginHasMore(matchedInitialData.pluginHasMore);
    setTemplateHasMore(matchedInitialData.templateHasMore);
    setCreatorHasMore(matchedInitialData.creatorHasMore);
    setIsSearching(false);
  }, [matchedInitialData]);

  useEffect(() => {
    if (!enabled || !trimmedQuery) {
      requestRef.current += 1;
      setPublishedResults((current) => ({
        ...current,
        skillResults: [],
        pluginResults: [],
        templateResults: [],
        creatorResults: [],
      }));
      setSkillHasMore(false);
      setPluginHasMore(false);
      setTemplateHasMore(false);
      setCreatorHasMore(false);
      setIsSearching(false);
      setPluginSearchError(false);
      setSkillSearchError(false);
      setTemplateSearchError(false);
      return () => {};
    }

    const shouldFetchSkills = !matchedInitialData;

    requestRef.current += 1;
    const requestId = requestRef.current;
    const controller = new AbortController();
    setIsSearching(true);
    setPluginSearchError(false);
    setSkillSearchError(false);
    setTemplateSearchError(false);

    const handle = window.setTimeout(() => {
      void (async () => {
        try {
          const promises: [
            Promise<unknown> | null,
            Promise<{ items: PackageListItem[] }> | null,
            Promise<{ page: PublicPublisherListItem[]; isDone?: boolean }> | null,
            Promise<{ items: PackageListItem<"template">[] }> | null,
          ] = [null, null, null, null];
          let isManualPluginSearch = false;
          let isManualSkillSearch = false;

          if (shouldFetchSkills && skillLimit > 0) {
            isManualSkillSearch = consumeManualCatalogSearch(
              manualCatalogSearch,
              "skill",
              trimmedQuery,
            );
            promises[0] = isManualSkillSearch
              ? fetchSkillSearch({
                  query: trimmedQuery,
                  limit: skillLimit,
                  searchSource: "clawhub-web",
                  signal: controller.signal,
                })
              : searchSkills({ query: trimmedQuery, limit: skillLimit + 1 });
          }

          if (pluginLimit > 0) {
            isManualPluginSearch = consumeManualCatalogSearch(
              manualCatalogSearch,
              "plugin",
              trimmedQuery,
            );
            promises[1] = fetchPluginCatalog({
              q: trimmedQuery,
              limit: isManualPluginSearch ? pluginLimit : pluginLimit + 1,
              ...(isManualPluginSearch ? { searchSource: "clawhub-web" as const } : {}),
              signal: controller.signal,
            });
          }

          promises[2] = convexHttp.query(api.publishers.listPublicPage, {
            query: trimmedQuery,
            paginationOpts: { cursor: null, numItems: creatorRequestLimit },
          });

          if (templateLimit > 0) {
            promises[3] = fetchTemplateCatalog({
              q: trimmedQuery,
              limit: templateRequestLimit,
              signal: AbortSignal.any([
                controller.signal,
                AbortSignal.timeout(TEMPLATE_SEARCH_TIMEOUT_MS),
              ]),
            });
          }

          // Publish independent result types as they settle. Keep loading true
          // until all finish, and never mix responses from different queries.
          const settled: PromiseSettledResult<unknown>[] = promises.map(() => ({
            status: "fulfilled",
            value: null,
          }));
          let skillMatches: UnifiedSkillResult[] = matchedInitialData?.skillResults ?? [];
          let pluginMatches: UnifiedPluginResult[] = [];
          const publishSettledResults = () => {
            if (requestId !== requestRef.current) return;
            setPluginSearchError(settled[1].status === "rejected");
            setSkillSearchError(shouldFetchSkills && settled[0].status === "rejected");
            setTemplateSearchError(settled[3].status === "rejected");

            const skillsRaw = settled[0].status === "fulfilled" ? settled[0].value : null;
            const pluginsRaw = settled[1].status === "fulfilled" ? settled[1].value : null;
            const creatorsRaw = settled[2].status === "fulfilled" ? settled[2].value : null;
            const templatesRaw = settled[3].status === "fulfilled" ? settled[3].value : null;

            skillMatches =
              matchedInitialData?.skillResults ??
              ((skillsRaw as CanonicalSkillSearchResult[] | null) ?? [])
                .map(toUnifiedSkillResult)
                .filter((entry): entry is UnifiedSkillResult => entry !== null);
            const nextSkillResults = skillMatches.slice(0, skillLimit);

            pluginMatches = ((pluginsRaw as { items: PackageListItem[] })?.items ?? []).map(
              (item) => ({
                type: "plugin" as const,
                plugin: item,
              }),
            );
            const nextPluginResults = pluginMatches.slice(0, pluginLimit);

            const templateMatches: UnifiedTemplateResult[] = (
              (templatesRaw as { items: PackageListItem<"template">[] } | null)?.items ?? []
            ).map((item) => ({
              type: "template" as const,
              template: item,
            }));
            const nextTemplateResults = templateMatches.slice(0, templateLimit);

            const creatorMatches: UnifiedCreatorResult[] = (
              (creatorsRaw as { page: PublicPublisherListItem[] } | null)?.page ?? []
            ).map((item) => ({
              type: "creator" as const,
              creator: item,
            }));
            const nextCreatorResults = creatorMatches.slice(0, creatorLimit);

            setSkillHasMore(
              matchedInitialData
                ? matchedInitialData.skillHasMore
                : skillMatches.length > skillLimit,
            );
            setPluginHasMore(pluginMatches.length > pluginLimit);
            setTemplateHasMore(templateMatches.length > templateLimit);
            setCreatorHasMore(
              creatorLimit < MAX_CREATOR_SEARCH_LIMIT &&
                (creatorMatches.length > creatorLimit ||
                  (creatorsRaw as { isDone?: boolean } | null)?.isDone === false),
            );
            setPublishedResults({
              query: trimmedQuery,
              skillResults: nextSkillResults,
              pluginResults: nextPluginResults,
              templateResults: nextTemplateResults,
              creatorResults: nextCreatorResults,
            });
          };
          const publications = await Promise.allSettled(
            promises.map(async (promise, index) => {
              try {
                settled[index] = { status: "fulfilled", value: await promise };
              } catch (reason) {
                settled[index] = { status: "rejected", reason };
              }
              if (publishPartialResults) publishSettledResults();
            }),
          );
          if (requestId !== requestRef.current) return;
          const failedPublication = publications.find((result) => result.status === "rejected");
          if (failedPublication?.status === "rejected") throw failedPublication.reason;
          if (!publishPartialResults) publishSettledResults();

          if (isManualSkillSearch && detectPluginHasMore && skillMatches.length === skillLimit) {
            void searchSkills({ query: trimmedQuery, limit: skillLimit + 1 }).then(
              (probe) => {
                if (requestId === requestRef.current) setSkillHasMore(probe.length > skillLimit);
              },
              () => {},
            );
          }
          if (isManualPluginSearch && detectPluginHasMore && pluginMatches.length === pluginLimit) {
            // The unmarked probe only updates pagination after visible rows are ready.
            // A slow, failed, or stale probe must not hold or replace those rows.
            void fetchPluginCatalog({
              q: trimmedQuery,
              limit: pluginLimit + 1,
              signal: controller.signal,
            }).then(
              (probe) => {
                if (requestId === requestRef.current) {
                  setPluginHasMore(probe.items.length > pluginLimit);
                }
              },
              () => {},
            );
          }
        } catch (error) {
          console.error("Unified search failed:", error);
          if (requestId === requestRef.current) {
            setPublishedResults({
              query: trimmedQuery,
              skillResults: [],
              pluginResults: [],
              templateResults: [],
              creatorResults: [],
            });
            setSkillHasMore(false);
            setPluginHasMore(false);
            setTemplateHasMore(false);
            setCreatorHasMore(false);
          }
        } finally {
          if (requestId === requestRef.current) {
            setIsSearching(false);
          }
        }
      })();
    }, debounceMs);

    return () => {
      requestRef.current += 1;
      controller.abort();
      window.clearTimeout(handle);
    };
  }, [
    trimmedQuery,
    searchSkills,
    debounceMs,
    enabled,
    skillLimit,
    pluginLimit,
    templateLimit,
    templateRequestLimit,
    creatorLimit,
    creatorRequestLimit,
    matchedInitialData,
    manualCatalogSearch,
    detectPluginHasMore,
    publishPartialResults,
  ]);

  // A query can change before its effect runs. Hide the prior query's rows
  // immediately rather than presenting them as matches for the new input.
  return {
    results: hasCurrentResults ? results : [],
    skillResults: hasCurrentResults ? publishedResults.skillResults : [],
    pluginResults: hasCurrentResults ? publishedResults.pluginResults : [],
    templateResults: hasCurrentResults ? publishedResults.templateResults : [],
    creatorResults: hasCurrentResults ? publishedResults.creatorResults : [],
    skillCount: hasCurrentResults ? publishedResults.skillResults.length : 0,
    pluginCount: hasCurrentResults ? publishedResults.pluginResults.length : 0,
    templateCount: hasCurrentResults ? publishedResults.templateResults.length : 0,
    creatorCount: hasCurrentResults ? publishedResults.creatorResults.length : 0,
    skillHasMore: hasCurrentResults && skillHasMore,
    pluginHasMore: hasCurrentResults && pluginHasMore,
    templateHasMore: hasCurrentResults && templateHasMore,
    creatorHasMore: hasCurrentResults && creatorHasMore,
    isSearching: enabled && trimmedQuery.length > 0 && (!hasCurrentResults || isSearching),
    pluginSearchError: hasCurrentResults && pluginSearchError,
    skillSearchError: hasCurrentResults && skillSearchError,
    templateSearchError: hasCurrentResults && templateSearchError,
  };
}
