import { getAuthUserId } from "@convex-dev/auth/server";
import {
  isPluginCategorySlug,
  isSkillCategorySlug,
  isTemplateCategorySlug,
  resolveStoredSkillCategories,
} from "clawhub-schema/catalogMetadata";
import { ConvexError, type Infer, v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { httpAction, internalQuery, query } from "./functions";
import { requireApiTokenUserOrResponse } from "./httpApiV1/shared";
import {
  compareCatalogItemsForSort,
  finalizeCatalogSource,
  initCatalogSource,
  mergeCatalogSources,
} from "./lib/catalogPage";
import { json, text } from "./lib/httpHeaders";
import { getPackageByNormalizedName, type PublicPackageListItem } from "./lib/packageCatalogRead";
import { listCuratedPluginCategoryPage } from "./lib/pluginDiscoveryQueries";
import { ownsReportArtifact, requirePublisherReportScope } from "./lib/publisherReportScope";
import { normalizePublisherHandle, PUBLISHER_HANDLE_PATTERN } from "./lib/publishers";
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

const args = {
  handle: v.string(),
  kind: v.union(v.literal("plugin"), v.literal("skill"), v.literal("template")),
  category: v.string(),
};
const input = v.object(args);

// Read current ownership in the same transaction as the membership check. Category
// digests, public handles and the historical uploader of an org listing are not authority.
async function readStanding(
  ctx: QueryCtx,
  actorUserId: Id<"users">,
  { handle, kind, category }: Infer<typeof input>,
  catalogRefs: boolean,
): Promise<Infer<typeof standing>> {
  const scope = await requirePublisherReportScope(ctx, actorUserId, handle);
  // Assign the ordinal before filtering. Foreign rows take a place but never leave the server.
  const result = (keys: (string | null)[], complete: boolean) => ({
    asOf: Date.now(),
    complete,
    items: keys.flatMap((key, i) => (key === null ? [] : [{ key, position: i + 1 }])),
  });
  async function packages(rows: { name: string }[], complete: boolean) {
    const keys = await Promise.all(
      rows.map(async ({ name }) => {
        const live = await getPackageByNormalizedName(ctx, name.toLowerCase());
        return live?.name === name && ownsReportArtifact(live, scope) ? name : null;
      }),
    );
    return result(keys, complete);
  }
  if (kind === "plugin" && category === "other") {
    const { items, complete } = await readOtherPlugins(ctx);
    return packages(items, complete);
  }
  if (kind === "plugin" && isPluginCategorySlug(category)) {
    const page = await listCuratedPluginCategoryPage(ctx, {
      category,
      paginationOpts: { cursor: null, numItems: 25 },
    });
    return packages(page.page, page.isDone);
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
    const ref = publicSkillRefReader(ctx);
    let complete = !page.hasMore;
    const keys = await Promise.all(
      visible.map(async (entry) => {
        const live = await ctx.db.get(entry.skill._id);
        if (!ownsReportArtifact(live, scope)) return null;
        if (!catalogRefs) return entry.skill._id;
        const key = await ref(entry);
        if (!key) complete = false;
        return key;
      }),
    );
    return result(keys, complete);
  }
  if (kind === "template" && isTemplateCategorySlug(category)) {
    const page = await readBoundedTemplateCategoryPage(ctx, category);
    if (page) return packages(page.items, page.nextCursor === null);
  }
  return result([], false);
}

export const getPublisherCategoryStanding = query({
  args,
  returns: standing,
  handler: async (ctx, params): Promise<Infer<typeof standing>> => {
    const actor = await getAuthUserId(ctx);
    if (!actor) throw new ConvexError("Unauthorized");
    return readStanding(ctx, actor, params, false);
  },
});

export const getPositionsInternal = internalQuery({
  args: { ...args, actorUserId: v.id("users") },
  returns: standing,
  handler: async (ctx, { actorUserId, ...params }): Promise<Infer<typeof standing>> =>
    readStanding(ctx, actorUserId, params, true),
});

const headers = { "Cache-Control": "private, no-store", Vary: "Authorization" };
export const getPositionsHttp = httpAction(async (ctx, request): Promise<Response> => {
  const params = new URL(request.url).searchParams;
  // Released clients sent neither a publisher nor credentials, even after login.
  if (
    !params.has("publisher") &&
    !request.headers.has("authorization") &&
    params.has("kind") &&
    params.has("category")
  ) {
    return text(
      "Upgrade to clawhub 0.28.3 or later and run category-positions with --publisher <handle>.",
      401,
      headers,
    );
  }
  const auth = await requireApiTokenUserOrResponse(ctx, request, headers);
  if (!auth.ok) return auth.response;
  const handle = normalizePublisherHandle(params.get("publisher"));
  if (!handle || params.size !== 3)
    return text("Expected publisher, kind and category", 400, headers);
  const kind = params.get("kind");
  if (kind !== "skill" && kind !== "plugin" && kind !== "template")
    return text("Invalid kind: expected skill, plugin, or template", 400, headers);
  const category = params.get("category");
  if (
    !category ||
    !(kind === "skill"
      ? isSkillCategorySlug(category)
      : kind === "plugin"
        ? isPluginCategorySlug(category)
        : isTemplateCategorySlug(category))
  )
    return text("Invalid category for this kind", 400, headers);
  try {
    const { items, complete, asOf } = await ctx.runQuery(
      internal.categoryStandings.getPositionsInternal,
      { actorUserId: auth.userId, handle, kind, category },
    );
    return json(
      {
        publisher: handle,
        kind,
        category,
        asOf,
        complete,
        items: items.map(({ key, position }) => ({ ref: key, position })),
      },
      200,
      headers,
    );
  } catch (error) {
    if (error instanceof ConvexError) {
      if (error.data === "Forbidden") return text("Publisher access required", 403, headers);
      if (error.data === "Invalid publisher handle") return text(error.data, 400, headers);
      if (error.data === "Unauthorized") return text("Unauthorized", 401, headers);
    }
    throw error;
  }
});
