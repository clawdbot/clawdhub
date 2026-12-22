import {
  isPluginCategorySlug,
  isSkillCategorySlug,
  isTemplateCategorySlug,
  resolveStoredSkillCategories,
} from "clawhub-schema/catalogMetadata";
import { type Infer, v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { QueryCtx } from "./_generated/server";
import { httpAction, query } from "./_generated/server";
import {
  compareCatalogItemsForSort,
  finalizeCatalogSource,
  initCatalogSource,
  mergeCatalogSources,
} from "./lib/catalogPage";
import { anonymousCatalogCacheHeaders, json, text } from "./lib/httpHeaders";
import type { PublicPackageListItem } from "./lib/packageCatalogRead";
import { listCuratedPluginCategoryPage } from "./lib/pluginDiscoveryQueries";
import { PUBLISHER_HANDLE_PATTERN } from "./lib/publishers";
import {
  getSkillBySlugForPublisher,
  resolvePublisherByOwnerHandle,
} from "./lib/skills/slugResolution";
import { isPublicSkillWithSource } from "./lib/skillSafety";
import type { PublicSkillEntry } from "./skills";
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

// A digest can synthesize a handle from identity data, or still point to an old owner.
// Return only an address that resolves back to this public skill, never that fallback.
function publicSkillRefReader(ctx: QueryCtx) {
  const owners = new Map<string, ReturnType<typeof resolvePublisherByOwnerHandle>>();
  return async ({ skill, owner }: PublicSkillEntry) => {
    const handle = owner?.handle;
    if (
      !handle ||
      !PUBLISHER_HANDLE_PATTERN.test(handle) ||
      handle === skill.ownerUserId ||
      handle === skill.ownerPublisherId
    )
      return null;
    let pending = owners.get(handle);
    if (!pending) {
      pending = resolvePublisherByOwnerHandle(ctx, handle);
      owners.set(handle, pending);
    }
    const { publisher } = await pending;
    if (!publisher) return null;
    const live = await getSkillBySlugForPublisher(ctx, skill.slug, publisher, {
      onHistoryConflict: "omit",
    });
    return live?._id === skill._id && (await isPublicSkillWithSource(ctx, live))
      ? `@${handle}/${skill.slug}`
      : null;
  };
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
    keyFormat: v.optional(v.literal("catalog-ref")),
  },
  returns: standing,
  handler: async (ctx, { kind, category, keyFormat }): Promise<Infer<typeof standing>> => {
    const result = (keys: (string | null)[], complete: boolean) => ({
      asOf: Date.now(),
      complete: complete && !keys.includes(null),
      // A listing without a public ref still occupies its observed browse position.
      items: keys.flatMap((key, i) => (key === null ? [] : [{ key, position: i + 1 }])),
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
        keyFormat === "catalog-ref"
          ? await Promise.all(visible.map(publicSkillRefReader(ctx)))
          : visible.map(({ skill }) => skill._id),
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

export const getPositionsHttp = httpAction(async (ctx, request): Promise<Response> => {
  const params = new URL(request.url).searchParams;
  const kind = params.get("kind");
  if (kind !== "skill" && kind !== "plugin" && kind !== "template")
    return text("Invalid kind: expected skill, plugin, or template", 400);
  const category = params.get("category");
  if (
    !category ||
    !(kind === "skill"
      ? isSkillCategorySlug(category)
      : kind === "plugin"
        ? isPluginCategorySlug(category)
        : isTemplateCategorySlug(category))
  )
    return text("Invalid category for this kind", 400);
  const { items, complete, asOf } = await ctx.runQuery(
    api.categoryStandings.getPublicCategoryStanding,
    { kind, category, keyFormat: "catalog-ref" },
  );
  return json(
    {
      kind,
      category,
      asOf,
      complete,
      items: items.map(({ key, position }) => ({ ref: key, position })),
    },
    200,
    anonymousCatalogCacheHeaders(request, {}),
  );
});
