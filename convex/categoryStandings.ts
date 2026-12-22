import {
  isPluginCategorySlug,
  isSkillCategorySlug,
  isTemplateCategorySlug,
  resolveStoredSkillCategories,
} from "clawhub-schema/catalogMetadata";
import { type Infer, v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { QueryCtx } from "./_generated/server";
import { query } from "./_generated/server";
import {
  compareCatalogItemsForSort,
  finalizeCatalogSource,
  initCatalogSource,
  mergeCatalogSources,
} from "./lib/catalogPage";
import type { PublicPackageListItem } from "./lib/packageCatalogRead";
import { listCuratedPluginCategoryPage } from "./lib/pluginDiscoveryQueries";
import { readBoundedTemplateCategoryPage } from "./templateCatalogPage";

// The uncategorized plugin filter is NOT curated. Browse merges the two download-ordered
// family streams. Never publish the other stream's head across a sparse, unfinished page.
async function readOtherPlugins(ctx: QueryCtx) {
  const reader = (family: "code-plugin" | "bundle-plugin") => ({
    source: initCatalogSource<PublicPackageListItem>({
      cursor: null,
      done: false,
      offset: 0,
      pageSize: null,
    }),
    fetchPage: () => ctx.runQuery(internal.packages.getOtherPluginFamilyHeadInternal, { family }),
  });
  const left = reader("code-plugin"),
    right = reader("bundle-plugin");
  const items = await mergeCatalogSources({
    left,
    right,
    limit: 25,
    maxPagesPerSource: 1,
    compare: (a, b) => compareCatalogItemsForSort(a, b, "downloads"),
  });
  const complete = [left, right].every(({ source }) => finalizeCatalogSource(source).done);
  return { items, complete };
}

const standing = v.object({
  asOf: v.number(),
  items: v.array(v.object({ key: v.string(), position: v.number() })),
  complete: v.boolean(),
});

/** Anonymous default-browse ordinals, not metric ranks. A partial prefix has no denominator.
 * Skills use the public skill ID (slugs are owner-scoped); packages use the full canonical name. */
export const getPublicCategoryStanding = query({
  args: {
    kind: v.union(v.literal("plugin"), v.literal("skill"), v.literal("template")),
    category: v.string(),
  },
  returns: standing,
  handler: async (ctx, { kind, category }): Promise<Infer<typeof standing>> => {
    const result = (keys: string[], complete: boolean) => ({
      asOf: Date.now(),
      complete,
      items: keys.map((key, i) => ({ key, position: i + 1 })),
    });
    if (kind === "plugin" && category === "other") {
      const { items, complete } = await readOtherPlugins(ctx);
      return result(
        items.map((item) => item.name),
        complete,
      );
    }
    if (kind === "plugin" && isPluginCategorySlug(category)) {
      const page = await listCuratedPluginCategoryPage(ctx, {
        category,
        paginationOpts: { cursor: null, numItems: 25 },
      });
      return result(
        page.page.map((item) => item.name),
        page.isDone,
      );
    }
    if (kind === "skill" && isSkillCategorySlug(category)) {
      const page = await ctx.runQuery(api.skills.listPublicPageV4, {
        categorySlug: category,
        officialFirst: true,
        dir: "desc",
        numItems: 20,
      });
      // The web route reapplies category membership to the returned public skill.
      const visible = page.page.filter(({ skill }) =>
        resolveStoredSkillCategories(skill).includes(category),
      );
      return result(
        visible.map(({ skill }) => skill._id),
        !page.hasMore,
      );
    }
    if (kind === "template" && isTemplateCategorySlug(category)) {
      const page = await readBoundedTemplateCategoryPage(ctx, category);
      if (page)
        return result(
          page.items.map((item) => item.name),
          page.nextCursor === null,
        );
    }
    return result([], false);
  },
});
