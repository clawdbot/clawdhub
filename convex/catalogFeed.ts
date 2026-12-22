import type {
  CatalogFeedPluginEntry,
  CatalogFeedSkillEntry,
  ExperimentalTemplateFeedEntry,
} from "clawhub-schema";
import {
  CATALOG_FEED_GITHUB_SOURCE_REF,
  CATALOG_FEED_ID,
  CATALOG_FEED_SCHEMA_VERSION,
  CATALOG_FEED_SOURCE_REF,
  CATALOG_SKILLS_FEED_DESCRIPTION,
  CATALOG_SKILLS_FEED_ID,
  PROMOTIONS_FEED_ID,
  EXPERIMENTAL_TEMPLATE_FEED_DESCRIPTION,
  EXPERIMENTAL_TEMPLATE_FEED_ID,
  EXPERIMENTAL_TEMPLATE_FEED_SCHEMA_VERSION,
  serializeCatalogFeed,
  serializeExperimentalTemplateFeed,
  parseExperimentalTemplateFeed,
} from "clawhub-schema";
import { resolveStoredPluginCategories } from "clawhub-schema/pluginCategories";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, query } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import { isSkillHighlighted } from "./lib/badges";
import { isOpenClawTemplateName, isOpenClawTemplatePublisher } from "./lib/experimentalTemplates";
import { sha256Hex } from "./lib/hash";
import { isOfficialPublisher } from "./lib/officialPublishers";
import { getPackageReleaseArtifactSha256 } from "./lib/packageArtifacts";
import { tryNormalizePackageName } from "./lib/packageReadName";
import { isPublishedPackageRelease } from "./lib/packageReleaseVisibility";
import { isPackageBlockedFromPublic, resolvePackageReleaseScanStatus } from "./lib/packageSecurity";
import { getOwnerPublisher } from "./lib/publishers";
import { isSecurityScanStatusCompletedNonBlocked } from "./lib/securityScanPolicy";
import {
  getPublicSkillVersionDownloadBlock,
  getSkillFileModerationInfoFromSkill,
  isPublicSkillVersionAvailableForSkill,
} from "./lib/skillFileAccess";
import { isHostedSkillPresentationIconPath, stripPresentationEmoji } from "./lib/skillPresentation";
import { isPublicSkillWithSource } from "./lib/skillSafety";
import { TEMPLATE_FEED_STORAGE_ID } from "./lib/templateStorage";

const CATALOG_FEED_DESCRIPTION = "Official OpenClaw plugins published on ClawHub.";
const CATALOG_FEED_PAGE_SIZE = 100;
const MAX_CATALOG_FEED_ENTRIES = 1000;
const CATALOG_FEED_FAMILIES = ["code-plugin", "bundle-plugin"] as const;
const CATALOG_TEMPLATE_FAMILY = "claw" as const;

type CatalogQueryCtx = Pick<QueryCtx, "db">;
type CatalogFeedPublicationResult = {
  publicationId: string;
  feedId: string;
  sequence: number;
  payloadSha256: string;
  publishedAt: number;
  entryCount: number;
};
type CatalogFeedPage<T> = {
  entries: T[];
  isDone: boolean;
  continueCursor: string;
};

async function collectFeedPages<T>(
  readPage: (cursor: string | null) => Promise<CatalogFeedPage<T>>,
): Promise<T[]> {
  const entries: T[] = [];
  let cursor: string | null = null;
  while (true) {
    const page = await readPage(cursor);
    entries.push(...page.entries);
    if (entries.length > MAX_CATALOG_FEED_ENTRIES) {
      throw new Error(`Catalog feed exceeds ${MAX_CATALOG_FEED_ENTRIES} entries`);
    }
    if (page.isDone) return entries;
    cursor = page.continueCursor;
  }
}

function appendEntriesWithinFeedLimit<T>(target: T[], entries: T[]) {
  const remaining = MAX_CATALOG_FEED_ENTRIES - target.length;
  if (remaining <= 0) return false;
  target.push(...entries.slice(0, remaining));
  return entries.length <= remaining;
}

const catalogFeedEntryFields = {
  id: v.string(),
  title: v.string(),
  description: v.optional(v.string()),
  icon: v.optional(v.string()),
  version: v.string(),
  state: v.union(
    v.literal("available"),
    v.literal("recommended"),
    v.literal("disabled"),
    v.literal("blocked"),
    v.literal("deprecated"),
  ),
  featured: v.optional(v.boolean()),
  featuredAt: v.optional(v.number()),
  publisher: v.object({
    id: v.string(),
    trust: v.union(v.literal("official"), v.literal("community")),
  }),
  install: v.object({
    candidates: v.array(
      v.object({
        sourceRef: v.string(),
        package: v.string(),
        version: v.string(),
        integrity: v.string(),
        github: v.optional(
          v.object({
            repo: v.string(),
            path: v.string(),
            commit: v.string(),
            contentHash: v.string(),
          }),
        ),
      }),
    ),
  }),
};
const catalogFeedEntryValidator = v.union(
  v.object({
    type: v.literal("plugin"),
    ...catalogFeedEntryFields,
    categories: v.optional(v.array(v.string())),
    downloads: v.optional(v.number()),
  }),
  v.object({ type: v.literal("skill"), ...catalogFeedEntryFields }),
);
const templateFeedEntryValidator = v.object({
  type: v.literal("template"),
  ...catalogFeedEntryFields,
  install: v.object({
    candidates: v.array(
      v.object({
        sourceRef: v.literal(CATALOG_FEED_SOURCE_REF),
        package: v.string(),
        version: v.string(),
        integrity: v.string(),
      }),
    ),
  }),
  templateManifestSummary: v.object({
    schemaVersion: v.literal(1),
    agent: v.object({
      id: v.string(),
      name: v.optional(v.string()),
      description: v.optional(v.string()),
    }),
    workspace: v.object({
      bootstrapFiles: v.array(v.string()),
      fileCount: v.number(),
    }),
    packages: v.object({ skillCount: v.number(), pluginCount: v.number() }),
    profiles: v.optional(v.object({ count: v.number(), hasOpenClaw: v.boolean() })),
    extensions: v.optional(v.object({ count: v.number() })),
    mcpServerCount: v.number(),
    cronJobCount: v.number(),
  }),
});

async function buildEntry(
  ctx: CatalogQueryCtx,
  pkg: Doc<"packages">,
  assignedPublisher?: Doc<"publishers">,
): Promise<CatalogFeedPluginEntry | ExperimentalTemplateFeedEntry | null> {
  if (
    pkg.consolidatedInto ||
    pkg.softDeletedAt ||
    pkg.channel !== "official" ||
    !pkg.latestReleaseId
  )
    return null;
  const release = await ctx.db.get(pkg.latestReleaseId);
  if (!isPublishedPackageRelease(release, pkg._id)) return null;

  // Keep ClawHub on RFC 19's canonical feed entry shape. OpenClaw's staged
  // consumer must land its legacy-catalog adapter before this URL is enabled.
  const scanStatus = resolvePackageReleaseScanStatus(release);
  if (isPackageBlockedFromPublic(scanStatus)) return null;
  const artifactSha256 = getPackageReleaseArtifactSha256(release);
  if (!artifactSha256) return null;

  const owner =
    assignedPublisher ??
    (await getOwnerPublisher(ctx, {
      ownerPublisherId: pkg.ownerPublisherId,
      ownerUserId: pkg.ownerUserId,
    }));
  if (!(await isOfficialPublisher(ctx, owner))) return null;
  if (
    pkg.family === "claw" &&
    (!isOpenClawTemplateName(pkg.normalizedName) || !isOpenClawTemplatePublisher(owner))
  ) {
    return null;
  }
  const publisherId = owner?.handle?.trim();
  if (!publisherId) return null;

  const packageName = pkg.name.trim();
  const id = pkg.normalizedName.trim();
  const title = stripPresentationEmoji(pkg.displayName.trim()) || packageName;
  const description = pkg.summary?.trim();
  const icon = pkg.icon?.trim();
  const version = release.version.trim();
  if (!packageName || !id || !title || !version) return null;

  if (pkg.family === "claw") {
    if (!release.clawManifestSummary) return null;
    return {
      type: "template",
      id,
      title,
      ...(icon && isHostedSkillPresentationIconPath(icon)
        ? { icon: catalogFeedIconUrl(icon) }
        : {}),
      version,
      state: "available",
      publisher: {
        id: publisherId,
        trust: "official",
      },
      templateManifestSummary: release.clawManifestSummary,
      install: {
        candidates: [
          {
            sourceRef: CATALOG_FEED_SOURCE_REF,
            package: packageName,
            version,
            integrity: `sha256:${artifactSha256}`,
          },
        ],
      },
    } satisfies ExperimentalTemplateFeedEntry;
  }

  // The count is read once per publication, so it is as old as the snapshot. Recording a
  // download must never republish the feed. A row whose count the serializer would reject
  // goes out without one instead of failing the whole publication.
  const downloads = pkg.stats.downloads;
  const highlighted = await ctx.db
    .query("packageBadges")
    .withIndex("by_package_kind", (q) => q.eq("packageId", pkg._id).eq("kind", "highlighted"))
    .unique();
  return {
    type: "plugin",
    id,
    title,
    ...(description ? { description } : {}),
    ...(icon ? { icon } : {}),
    version,
    state: "available",
    featured: Boolean(highlighted),
    ...(highlighted ? { featuredAt: highlighted.at } : {}),
    // Same resolver as the list API's `categories`, so both surfaces agree.
    categories: resolveStoredPluginCategories(pkg),
    ...(Number.isSafeInteger(downloads) && downloads >= 0 ? { downloads } : {}),
    publisher: {
      id: publisherId,
      trust: "official",
    },
    install: {
      candidates: [
        {
          sourceRef: CATALOG_FEED_SOURCE_REF,
          package: packageName,
          version,
          integrity: `sha256:${artifactSha256}`,
        },
      ],
    },
  };
}

async function listFamilyEntryPage(
  ctx: CatalogQueryCtx,
  family: (typeof CATALOG_FEED_FAMILIES)[number] | typeof CATALOG_TEMPLATE_FAMILY,
  cursor: string | null,
) {
  const entries: Array<CatalogFeedPluginEntry | ExperimentalTemplateFeedEntry> = [];
  const page = await ctx.db
    .query("packages")
    .withIndex("by_active_family_official_downloads", (q) =>
      q.eq("softDeletedAt", undefined).eq("family", family).eq("isOfficial", true),
    )
    .order("desc")
    .paginate({ cursor, numItems: CATALOG_FEED_PAGE_SIZE });

  for (const pkg of page.page) {
    const entry = await buildEntry(ctx, pkg);
    if (entry) entries.push(entry);
  }
  return { entries, isDone: page.isDone, continueCursor: page.continueCursor };
}

async function buildSkillEntry(
  ctx: CatalogQueryCtx,
  skill: Doc<"skills">,
  trustedOwner?: Doc<"publishers">,
): Promise<CatalogFeedSkillEntry | null> {
  if (
    !(await isPublicSkillWithSource(ctx, skill)) ||
    !skill.ownerPublisherId ||
    (trustedOwner && skill.ownerPublisherId !== trustedOwner._id)
  ) {
    return null;
  }

  const owner = trustedOwner ?? (await ctx.db.get(skill.ownerPublisherId));
  if (
    !owner ||
    (trustedOwner
      ? Boolean(owner.deletedAt || owner.deactivatedAt)
      : !(await isOfficialPublisher(ctx, owner)))
  ) {
    return null;
  }

  const publisherId = owner.handle?.trim();
  const slug = skill.slug.trim();
  const title = stripPresentationEmoji(skill.displayName.trim()) || slug;
  const description = skill.summary?.trim();
  const icon = catalogFeedIconUrl(skill.icon);
  const highlightedAt = skill.badges?.highlighted?.at;
  const packageName = `@${publisherId}/${slug}`;
  if (!publisherId || !slug || !title) return null;

  if (skill.installKind === "github") {
    if (
      !skill.githubSourceId ||
      !skill.githubPath ||
      !skill.githubCurrentCommit ||
      !skill.githubCurrentContentHash ||
      skill.githubCurrentStatus !== "present" ||
      !isSecurityScanStatusCompletedNonBlocked(skill.githubScanStatus) ||
      skill.githubRemovedAt
    ) {
      return null;
    }
    const source = await ctx.db.get(skill.githubSourceId);
    if (!source || source.ownerPublisherId !== skill.ownerPublisherId) return null;

    const repo = (skill.githubCurrentRepo ?? source.repo).trim();
    const path = skill.githubPath.trim();
    const commit = skill.githubCurrentCommit.trim();
    const contentHash = skill.githubCurrentContentHash.trim();
    if (!repo || !path || !commit || !contentHash) return null;

    return {
      type: "skill",
      id: packageName,
      title,
      ...(description ? { description } : {}),
      ...(icon ? { icon } : {}),
      version: commit,
      state: "available",
      featured: isSkillHighlighted(skill),
      ...(highlightedAt !== undefined ? { featuredAt: highlightedAt } : {}),
      publisher: {
        id: publisherId,
        trust: "official",
      },
      install: {
        candidates: [
          {
            sourceRef: CATALOG_FEED_GITHUB_SOURCE_REF,
            package: packageName,
            version: commit,
            integrity: `sha256:${contentHash}`,
            github: {
              repo,
              path,
              commit,
              contentHash,
            },
          },
        ],
      },
    };
  }

  if (!skill.latestVersionId) return null;
  const version = await ctx.db.get(skill.latestVersionId);
  if (
    !version ||
    !isPublicSkillVersionAvailableForSkill(version, skill._id) ||
    getPublicSkillVersionDownloadBlock(getSkillFileModerationInfoFromSkill(skill), version) ||
    !version.files.length ||
    !version.sha256hash
  ) {
    return null;
  }

  const versionName = version.version.trim();
  if (!versionName) return null;

  return {
    type: "skill",
    id: packageName,
    title,
    ...(description ? { description } : {}),
    ...(icon ? { icon } : {}),
    version: versionName,
    state: "available",
    featured: isSkillHighlighted(skill),
    ...(highlightedAt !== undefined ? { featuredAt: highlightedAt } : {}),
    publisher: {
      id: publisherId,
      trust: "official",
    },
    install: {
      candidates: [
        {
          sourceRef: CATALOG_FEED_SOURCE_REF,
          package: packageName,
          version: versionName,
          integrity: `sha256:${version.sha256hash}`,
        },
      ],
    },
  };
}

function catalogFeedIconUrl(value: string | undefined) {
  const icon = value?.trim();
  if (!icon) return undefined;
  if (isHostedSkillPresentationIconPath(icon)) {
    return `https://clawhub.ai${icon}`;
  }
  return icon.startsWith("https://") ? icon : undefined;
}

export const listOfficialPublisherPage = internalQuery({
  args: {
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("officialPublishers")
      .withIndex("by_created")
      .order("desc")
      .paginate({ cursor: args.cursor, numItems: CATALOG_FEED_PAGE_SIZE });
    const publishers: Doc<"publishers">[] = [];
    for (const row of page.page) {
      const publisher = await ctx.db.get(row.publisherId);
      if (publisher && !publisher.deletedAt && !publisher.deactivatedAt) {
        publishers.push(publisher);
      }
    }
    return {
      publishers,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

export const listOfficialEntries = internalQuery({
  args: {
    family: v.union(v.literal("code-plugin"), v.literal("bundle-plugin")),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    const page = await listFamilyEntryPage(ctx, args.family, args.cursor);
    if (page.entries.some((entry) => entry.type !== "plugin")) {
      throw new Error("Plugin feed projection returned a mismatched entry type");
    }
    return { ...page, entries: page.entries as CatalogFeedPluginEntry[] };
  },
});

export const listOfficialTemplateEntries = internalQuery({
  args: {
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    const page = await listFamilyEntryPage(ctx, CATALOG_TEMPLATE_FAMILY, args.cursor);
    if (page.entries.some((entry) => entry.type !== "template")) {
      throw new Error("Template feed projection returned a mismatched entry type");
    }
    return { ...page, entries: page.entries as ExperimentalTemplateFeedEntry[] };
  },
});

/** Resolve one exact canonical name under the live feed policy, never from a stored snapshot. */
export const resolveOfficialTemplateShortcut = query({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const name = `@openclaw/${slug}`;
    if (tryNormalizePackageName(name) !== name) return null;
    const [pkg, duplicate] = await ctx.db
      .query("packages")
      .withIndex("by_name", (q) => q.eq("normalizedName", name))
      .take(2);
    if (duplicate) return null;
    // These are the feed's index constraints. A legacy user-owner fallback is not an org.
    if (
      !pkg ||
      pkg.family !== "claw" ||
      pkg.name !== name ||
      !pkg.ownerPublisherId ||
      !pkg.isOfficial ||
      pkg.softDeletedAt !== undefined ||
      isPackageBlockedFromPublic(pkg.scanStatus)
    )
      return null;
    const publisher = await ctx.db.get(pkg.ownerPublisherId);
    if (!publisher) return null;
    const entry = await buildEntry(ctx, pkg, publisher);
    return entry?.type === "template" ? { name, version: entry.version } : null;
  },
});

export const listOfficialSkillEntries = internalQuery({
  args: {
    publisherId: v.id("publishers"),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    const owner = await ctx.db.get(args.publisherId);
    if (
      !owner ||
      owner.deletedAt ||
      owner.deactivatedAt ||
      !(await isOfficialPublisher(ctx, owner))
    ) {
      return { entries: [], isDone: true, continueCursor: "" };
    }

    const page = await ctx.db
      .query("skills")
      .withIndex("by_owner_publisher_active_updated", (q) =>
        q.eq("ownerPublisherId", args.publisherId).eq("softDeletedAt", undefined),
      )
      .order("desc")
      .paginate({ cursor: args.cursor, numItems: CATALOG_FEED_PAGE_SIZE });
    const entries: CatalogFeedSkillEntry[] = [];
    for (const skill of page.page) {
      const entry = await buildSkillEntry(ctx, skill, owner);
      if (entry) entries.push(entry);
    }
    return {
      entries,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

export const storePublication = internalMutation({
  args: {
    feedId: v.union(v.literal(CATALOG_FEED_ID), v.literal(CATALOG_SKILLS_FEED_ID)),
    description: v.string(),
    generatedAt: v.string(),
    expiresAt: v.string(),
    entries: v.array(catalogFeedEntryValidator),
  },
  handler: async (ctx, args) => {
    const expectedEntryType = args.feedId === CATALOG_SKILLS_FEED_ID ? "skill" : "plugin";
    if (args.entries.some((entry) => entry.type !== expectedEntryType)) {
      throw new Error(`Catalog ${expectedEntryType} feed received a mismatched entry type`);
    }
    const latest = await ctx.db
      .query("catalogFeedPublications")
      .withIndex("by_feed", (q) => q.eq("feedId", args.feedId))
      .unique();
    const sequence = (latest?.sequence ?? 0) + 1;
    const payload = serializeCatalogFeed({
      schemaVersion: CATALOG_FEED_SCHEMA_VERSION,
      id: args.feedId,
      generatedAt: args.generatedAt,
      sequence,
      expiresAt: args.expiresAt,
      description: args.description,
      entries: args.entries,
    });
    const payloadSha256 = await sha256Hex(new TextEncoder().encode(payload));
    const publishedAt = Date.now();
    const publication = {
      feedId: args.feedId,
      sequence,
      generatedAt: args.generatedAt,
      expiresAt: args.expiresAt,
      payload,
      payloadSha256,
      publishedAt,
    };
    const publicationId = latest
      ? (await ctx.db.patch(latest._id, publication), latest._id)
      : await ctx.db.insert("catalogFeedPublications", publication);
    return {
      publicationId,
      feedId: args.feedId,
      sequence,
      payloadSha256,
      publishedAt,
      entryCount: args.entries.length,
    };
  },
});

export const storeTemplatePublication = internalMutation({
  args: {
    generatedAt: v.string(),
    expiresAt: v.string(),
    entries: v.array(templateFeedEntryValidator),
  },
  handler: async (ctx, args) => {
    if (
      args.entries.some(
        (entry) =>
          !isOpenClawTemplateName(entry.id) ||
          entry.publisher.id !== "openclaw" ||
          entry.publisher.trust !== "official" ||
          entry.install.candidates.length === 0 ||
          entry.install.candidates.some(
            (candidate) => candidate.package !== entry.id || candidate.version !== entry.version,
          ),
      )
    ) {
      throw new Error("Experimental Template feed entries must be published by @openclaw");
    }
    const owner = args.entries.length
      ? await ctx.db
          .query("publishers")
          .withIndex("by_active_kind_handle", (q) =>
            q
              .eq("deletedAt", undefined)
              .eq("deactivatedAt", undefined)
              .eq("kind", "org")
              .eq("handle", "openclaw"),
          )
          .unique()
      : null;
    if (
      args.entries.length &&
      (!isOpenClawTemplatePublisher(owner) || !(await isOfficialPublisher(ctx, owner)))
    ) {
      throw new Error("Experimental Template feed publisher is unavailable");
    }
    const latest = await ctx.db
      .query("catalogFeedPublications")
      .withIndex("by_feed", (q) => q.eq("feedId", TEMPLATE_FEED_STORAGE_ID))
      .unique();
    const sequence = (latest?.sequence ?? 0) + 1;
    const payload = serializeExperimentalTemplateFeed({
      schemaVersion: EXPERIMENTAL_TEMPLATE_FEED_SCHEMA_VERSION,
      id: EXPERIMENTAL_TEMPLATE_FEED_ID,
      generatedAt: args.generatedAt,
      sequence,
      expiresAt: args.expiresAt,
      description: EXPERIMENTAL_TEMPLATE_FEED_DESCRIPTION,
      entries: args.entries,
    });
    const payloadSha256 = await sha256Hex(new TextEncoder().encode(payload));
    const publishedAt = Date.now();
    const publication = {
      feedId: TEMPLATE_FEED_STORAGE_ID,
      sequence,
      generatedAt: args.generatedAt,
      expiresAt: args.expiresAt,
      payload,
      payloadSha256,
      publishedAt,
      clawPolicyVersion: 1 as const,
      clawEntryCount: args.entries.length,
      clawPublisherId: owner?._id,
    };
    const publicationId = latest
      ? (await ctx.db.patch(latest._id, publication), latest._id)
      : await ctx.db.insert("catalogFeedPublications", publication);
    return {
      publicationId,
      feedId: EXPERIMENTAL_TEMPLATE_FEED_ID,
      sequence,
      payloadSha256,
      publishedAt,
      entryCount: args.entries.length,
    };
  },
});

export const publish = internalAction({
  args: {
    expiresAt: v.string(),
  },
  handler: async (ctx, args): Promise<CatalogFeedPublicationResult[]> => {
    const generatedAt = new Date().toISOString();
    const familyEntries: CatalogFeedPluginEntry[][] = await Promise.all(
      CATALOG_FEED_FAMILIES.map((family) =>
        collectFeedPages<CatalogFeedPluginEntry>((cursor) =>
          ctx.runQuery(internal.catalogFeed.listOfficialEntries, { family, cursor }),
        ),
      ),
    );
    const entries = familyEntries.flat();
    if (entries.length > MAX_CATALOG_FEED_ENTRIES) {
      throw new Error(`Catalog feed exceeds ${MAX_CATALOG_FEED_ENTRIES} entries`);
    }
    const skillEntries: CatalogFeedSkillEntry[] = [];
    const seenPublisherIds = new Set<string>();
    let publisherCursor: string | null = null;
    // The skills feed currently ships as one bounded snapshot. Cap it instead
    // of blocking the plugin feed refresh until skills pagination/sharding lands.
    publisherLoop: while (true) {
      const publisherPage: {
        publishers: Doc<"publishers">[];
        isDone: boolean;
        continueCursor: string;
      } = await ctx.runQuery(internal.catalogFeed.listOfficialPublisherPage, {
        cursor: publisherCursor,
      });
      for (const publisher of publisherPage.publishers) {
        if (seenPublisherIds.has(publisher._id)) continue;
        seenPublisherIds.add(publisher._id);
        let skillCursor: string | null = null;
        while (true) {
          const skillPage: {
            entries: CatalogFeedSkillEntry[];
            isDone: boolean;
            continueCursor: string;
          } = await ctx.runQuery(internal.catalogFeed.listOfficialSkillEntries, {
            publisherId: publisher._id,
            cursor: skillCursor,
          });
          if (!appendEntriesWithinFeedLimit(skillEntries, skillPage.entries)) break publisherLoop;
          if (skillPage.isDone) break;
          skillCursor = skillPage.continueCursor;
        }
      }
      if (publisherPage.isDone) break;
      publisherCursor = publisherPage.continueCursor;
    }

    const pluginResult: CatalogFeedPublicationResult = await ctx.runMutation(
      internal.catalogFeed.storePublication,
      {
        feedId: CATALOG_FEED_ID,
        description: CATALOG_FEED_DESCRIPTION,
        generatedAt,
        expiresAt: args.expiresAt,
        entries: entries.sort((left, right) => left.id.localeCompare(right.id)),
      },
    );
    const skillsResult: CatalogFeedPublicationResult = await ctx.runMutation(
      internal.catalogFeed.storePublication,
      {
        feedId: CATALOG_SKILLS_FEED_ID,
        description: CATALOG_SKILLS_FEED_DESCRIPTION,
        generatedAt,
        expiresAt: args.expiresAt,
        entries: skillEntries.sort((left, right) => left.id.localeCompare(right.id)),
      },
    );
    const templateEntries: ExperimentalTemplateFeedEntry[] =
      await collectFeedPages<ExperimentalTemplateFeedEntry>((cursor) =>
        ctx.runQuery(internal.catalogFeed.listOfficialTemplateEntries, { cursor }),
      );
    const templatesResult: CatalogFeedPublicationResult = await ctx.runMutation(
      internal.catalogFeed.storeTemplatePublication,
      {
        generatedAt,
        expiresAt: args.expiresAt,
        entries: templateEntries.sort((left, right) => left.id.localeCompare(right.id)),
      },
    );
    return [pluginResult, skillsResult, templatesResult];
  },
});

export const getLatestPublication = internalQuery({
  args: {
    feedId: v.union(
      v.literal(CATALOG_FEED_ID),
      v.literal(CATALOG_SKILLS_FEED_ID),
      v.literal(EXPERIMENTAL_TEMPLATE_FEED_ID),
      v.literal(PROMOTIONS_FEED_ID),
    ),
  },
  handler: async (ctx, args) => {
    const publication = await ctx.db
      .query("catalogFeedPublications")
      .withIndex("by_feed", (q) =>
        q.eq(
          "feedId",
          args.feedId === EXPERIMENTAL_TEMPLATE_FEED_ID ? TEMPLATE_FEED_STORAGE_ID : args.feedId,
        ),
      )
      .unique();
    if (args.feedId !== EXPERIMENTAL_TEMPLATE_FEED_ID || !publication) return publication;
    if (
      publication.clawPolicyVersion !== 1 ||
      publication.clawEntryCount === undefined ||
      !Number.isSafeInteger(publication.clawEntryCount) ||
      publication.clawEntryCount < 0
    ) {
      return null;
    }
    if (publication.clawEntryCount > 0) {
      if (!publication.clawPublisherId) return null;
      const owner = await ctx.db.get(publication.clawPublisherId);
      if (!isOpenClawTemplatePublisher(owner) || !(await isOfficialPublisher(ctx, owner)))
        return null;
    }
    // The physical row ID is stable storage, not permission to admit a retired
    // wire or package format. Serve only the canonical publication bytes.
    if (
      (await sha256Hex(new TextEncoder().encode(publication.payload))) !== publication.payloadSha256
    )
      return null;
    try {
      const feed = parseExperimentalTemplateFeed(JSON.parse(publication.payload));
      if (
        feed.entries.length !== publication.clawEntryCount ||
        feed.entries.some(
          (entry) => !isOpenClawTemplateName(entry.id) || entry.publisher.id !== "openclaw",
        )
      )
        return null;
      return { ...publication, feedId: EXPERIMENTAL_TEMPLATE_FEED_ID };
    } catch {
      return null;
    }
  },
});
