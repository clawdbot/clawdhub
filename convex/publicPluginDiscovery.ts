import { isPluginCategorySlug } from "clawhub-schema/pluginCategories";
import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { internalQuery, query } from "./_generated/server";
import { resolveOfficialPluginId } from "./lib/officialPluginId";
import { packageListScanStatusValidator } from "./lib/packageCatalogRead";
import { tryNormalizePackageName } from "./lib/packageReadName";
import { listCuratedPluginCategoryPage } from "./lib/pluginDiscoveryQueries";
import { withPublicPluginArtwork } from "./lib/publicPluginArtwork";
import { publisherPluginRoutes } from "./lib/publisherPluginRoutes";
import {
  isSkillShortcutCursor,
  readOfficialSkillShortcutMatches,
  resolveOfficialSkillShortcut,
} from "./lib/skills/slugResolution";

const pluginRoute = v.union(
  v.null(),
  v.object({
    name: v.string(),
    ownerHandle: v.string(),
    routeId: v.union(v.string(), v.null()),
    officialId: v.union(v.string(), v.null()),
  }),
);

export const resolvePublisherPluginRoute = query({
  args: { ownerHandle: v.string(), slug: v.string() },
  returns: pluginRoute,
  handler: (ctx, args) => publisherPluginRoutes(ctx).resolve(args.ownerHandle, args.slug),
});

export const pluginRouteIds = query({
  args: { items: v.array(v.object({ name: v.string(), ownerHandle: v.string() })) },
  returns: v.array(pluginRoute),
  handler: (ctx, { items }) => {
    if (items.length > 30) throw new ConvexError("At most 30 plugin routes may be requested");
    const routes = publisherPluginRoutes(ctx);
    return Promise.all(items.map(({ name, ownerHandle }) => routes.forListing(name, ownerHandle)));
  },
});

export const listOfficialSkillShortcutMatches = query({
  args: {
    slug: v.string(),
    source: v.union(v.literal("exact"), v.literal("alias")),
    cursor: v.union(v.string(), v.null()),
  },
  handler: readOfficialSkillShortcutMatches,
});

export const resolveOfficialShortlinkPage = query({
  args: {
    slug: v.string(),
    cursor: v.union(v.string(), v.null()),
    pluginsOnly: v.optional(v.boolean()),
  },
  handler: async (ctx, { slug, cursor, pluginsOnly }) => {
    const name = tryNormalizePackageName(slug);
    const miss = { target: null, nextCursor: null };
    if (!name || name.includes("/")) return miss;
    if (!pluginsOnly && isSkillShortcutCursor(cursor))
      return resolveOfficialSkillShortcut(ctx, name, cursor);
    const match = await resolveOfficialPluginId(ctx, name);
    if (match)
      return {
        target: { kind: "plugin" as const, name: match.pkg.name, ownerHandle: match.ownerHandle },
        nextCursor: null,
      };
    return pluginsOnly ? miss : resolveOfficialSkillShortcut(ctx, name);
  },
});

// Public browse uses the same anonymous selection as the curated HTTP route.
// Keep the initial page bounded; filtered and continuation requests retain HTTP.
export const listInitialPage = query({
  args: { category: v.string() },
  handler: async (ctx, args) => {
    if (!isPluginCategorySlug(args.category) || args.category === "other")
      return { page: [], isDone: true, continueCursor: "" };
    const page = await listCuratedPluginCategoryPage(ctx, {
      category: args.category,
      paginationOpts: { cursor: null, numItems: 25 },
    });
    return { ...page, page: await withPublicPluginArtwork(ctx, page.page) };
  },
});

// Keep public category reads independent of publishing-module initialization.
export const listPluginDiscoveryCategoryInternal = internalQuery({
  args: {
    category: v.string(),
    capabilities: v.optional(v.array(v.string())),
    family: v.optional(v.union(v.literal("code-plugin"), v.literal("bundle-plugin"))),
    channel: v.optional(
      v.union(v.literal("official"), v.literal("community"), v.literal("private")),
    ),
    isOfficial: v.optional(v.boolean()),
    topic: v.optional(v.string()),
    excludedScanStatuses: v.optional(v.array(packageListScanStatusValidator)),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    if (!isPluginCategorySlug(args.category) || args.category === "other")
      return { page: [], isDone: true, continueCursor: "" };
    return await listCuratedPluginCategoryPage(ctx, { ...args, category: args.category });
  },
});

export const listPluginOverviewCategoryInternal = internalQuery({
  args: {
    category: v.string(),
    numItems: v.number(),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    if (!isPluginCategorySlug(args.category) || args.category === "other")
      return { page: [], isDone: true, continueCursor: "" };
    return await listCuratedPluginCategoryPage(ctx, {
      category: args.category,
      englishOnly: true,
      paginationOpts: { cursor: args.cursor ?? null, numItems: args.numItems },
    });
  },
});
