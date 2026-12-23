import type { ApiV1PluginOverviewResponse, PluginOverviewItem } from "clawhub-schema";
import { PLUGIN_CAPABILITIES } from "clawhub-schema/pluginCapabilities";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { httpAction } from "../_generated/server";
import { json, mergeHeaders, text } from "../lib/httpHeaders";
import { applyRateLimit } from "../lib/httpRateLimit";
import { parseStrictBooleanQueryParam } from "../lib/httpUtils";
import type { PublicPackageListItem, PublicPackageListPage } from "../lib/packageCatalogRead";
import {
  getPluginDiscoveryCategories,
  PLUGIN_DISCOVERY_CACHE_CONTROL,
} from "../lib/pluginDiscovery";

const PLUGIN_OVERVIEW_SECTION_SIZE = 8;
// Bound the overview fanout while letting sparse categories get past a single scan.
const PLUGIN_OVERVIEW_MAX_CATEGORY_QUERIES = 4;

function mergePluginOverviewItem(
  items: Map<string, PluginOverviewItem>,
  item: PublicPackageListItem,
  options: {
    category?: string;
    featuredRank?: number;
    trendingRank?: number;
  },
) {
  const existing = items.get(item.name);
  const categories = [
    ...new Set([...(existing?.categories ?? []), ...(item.categories ?? []), options.category]),
  ].filter((category): category is string => Boolean(category));
  const featuredRank = existing?.featuredRank ?? options.featuredRank;
  const trendingRank = existing?.trendingRank ?? options.trendingRank;
  // Older overview clients validate a closed item schema. Browse/search alone
  // advertise the new membership field.
  const { capabilities: _capabilities, ...overviewItem } = existing ?? item;
  items.set(item.name, {
    ...overviewItem,
    ...(categories.length > 0 ? { categories } : {}),
    ...(featuredRank === undefined ? {} : { featured: true, featuredRank }),
    ...(trendingRank === undefined ? {} : { trending: true, trendingRank }),
  });
}

export async function listPluginOverviewV1Handler(ctx: ActionCtx, request: Request) {
  const rate = await applyRateLimit(ctx, request, "read");
  if (!rate.ok) return rate.response;
  const previewCursors = parseStrictBooleanQueryParam(
    new URL(request.url).searchParams,
    "previewCursors",
  );
  if (!previewCursors.ok) return text(previewCursors.message, 400, rate.headers);

  const page = async (args: { highlightedOnly?: boolean; sort?: "trending" }) =>
    await ctx.runQuery(internal.packages.listPageForViewerInternal, {
      families: ["code-plugin", "bundle-plugin"],
      ...args,
      paginationOpts: { cursor: null, numItems: PLUGIN_OVERVIEW_SECTION_SIZE },
    });

  const categories = getPluginDiscoveryCategories(true);
  const categoryPage = async (category: string): Promise<PublicPackageListPage> => {
    const items: PublicPackageListItem[] = [];
    let cursor: string | null = null;
    for (let attempt = 1; ; attempt++) {
      const result: PublicPackageListPage = await ctx.runQuery(
        internal.publicPluginDiscovery.listPluginOverviewCategoryInternal,
        {
          category,
          numItems: PLUGIN_OVERVIEW_SECTION_SIZE - items.length,
          cursor,
        },
      );
      items.push(...result.page);
      if (
        result.isDone ||
        items.length >= PLUGIN_OVERVIEW_SECTION_SIZE ||
        attempt === PLUGIN_OVERVIEW_MAX_CATEGORY_QUERIES
      ) {
        return { ...result, page: items };
      }
      cursor = result.continueCursor;
    }
  };
  // Bounded fanout and continuation replace one public request per shelf.
  const [featured, trending, ...categoryPages] = await Promise.all([
    page({ highlightedOnly: true }),
    page({ sort: "trending" }),
    ...categories.map((category) => categoryPage(category.slug)),
  ]);
  const items = new Map<string, PluginOverviewItem>();
  for (const [featuredRank, item] of featured.page.entries()) {
    mergePluginOverviewItem(items, item, { featuredRank });
  }
  for (const [trendingRank, item] of trending.page.entries()) {
    mergePluginOverviewItem(items, item, { trendingRank });
  }
  const overviewCategories = categoryPages.map((result, index) => {
    const category = categories[index];
    for (const item of result.page) {
      mergePluginOverviewItem(items, item, { category: category.slug });
    }
    return previewCursors.value && !result.isDone
      ? { ...category, previewCursor: result.continueCursor }
      : category;
  });

  const response: ApiV1PluginOverviewResponse = {
    categories: overviewCategories,
    items: [...items.values()],
  };
  return json(
    response,
    200,
    mergeHeaders(rate.headers, {
      "Cache-Control": PLUGIN_DISCOVERY_CACHE_CONTROL,
    }),
  );
}

export async function listPluginCategoriesV1Handler(_ctx: ActionCtx, _request: Request) {
  // This taxonomy is static and identical for every viewer.
  return json({ categories: getPluginDiscoveryCategories() }, 200, {
    "Cache-Control": PLUGIN_DISCOVERY_CACHE_CONTROL,
  });
}

export const overview = httpAction(listPluginOverviewV1Handler);
export const capabilities = httpAction(async () =>
  json({ capabilities: PLUGIN_CAPABILITIES }, 200, {
    "Cache-Control": PLUGIN_DISCOVERY_CACHE_CONTROL,
  }),
);
export const categories = httpAction(listPluginCategoriesV1Handler);
