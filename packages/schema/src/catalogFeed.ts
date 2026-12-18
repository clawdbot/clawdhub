import "./arkConfig.js";
import { type inferred, type } from "arktype";
import { isPluginCategorySlug } from "./catalogMetadata.js";
import { assertFeedTiming, serializeFeedEnvelope } from "./feedEnvelope.js";

export const CatalogFeedStateSchema = type(
  '"available"|"recommended"|"disabled"|"blocked"|"deprecated"',
);
export type CatalogFeedState = (typeof CatalogFeedStateSchema)[inferred];

export const CatalogFeedPublisherTrustSchema = type('"official"|"community"');
export type CatalogFeedPublisherTrust = (typeof CatalogFeedPublisherTrustSchema)[inferred];

export const CatalogFeedGitHubSourceSchema = type({
  "+": "reject",
  repo: "string",
  path: "string",
  commit: "string",
  contentHash: "string",
});
export type CatalogFeedGitHubSource = (typeof CatalogFeedGitHubSourceSchema)[inferred];

export const CatalogFeedInstallCandidateSchema = type({
  "+": "reject",
  sourceRef: "string",
  package: "string",
  version: "string",
  integrity: "string",
  github: CatalogFeedGitHubSourceSchema.optional(),
});
export type CatalogFeedInstallCandidate = (typeof CatalogFeedInstallCandidateSchema)[inferred];

const CatalogFeedEntryBaseSchema = {
  "+": "reject",
  id: "string",
  title: "string",
  description: "string?",
  icon: "string?",
  version: "string",
  state: CatalogFeedStateSchema,
  // Additive v1 metadata: existing hosted-feed consumers ignore unknown entry fields.
  featured: "boolean?",
  featuredAt: "number?",
  publisher: {
    "+": "reject",
    id: "string",
    trust: CatalogFeedPublisherTrustSchema,
  },
  install: {
    "+": "reject",
    candidates: CatalogFeedInstallCandidateSchema.array(),
  },
} as const;

export const CatalogFeedPluginEntrySchema = type({
  ...CatalogFeedEntryBaseSchema,
  type: '"plugin"',
  // Additive v1 plugin metadata, matching the list API's `categories` and `stats.downloads`.
  // `downloads` is the total at `generatedAt`, not a live count.
  categories: "string[]?",
  downloads: "number?",
});
export type CatalogFeedPluginEntry = (typeof CatalogFeedPluginEntrySchema)[inferred];

export const CatalogFeedSkillEntrySchema = type({
  ...CatalogFeedEntryBaseSchema,
  type: '"skill"',
});
export type CatalogFeedSkillEntry = (typeof CatalogFeedSkillEntrySchema)[inferred];

export const CatalogFeedEntrySchema = type(
  CatalogFeedPluginEntrySchema.or(CatalogFeedSkillEntrySchema),
);
export type CatalogFeedEntry = (typeof CatalogFeedEntrySchema)[inferred];

export const CatalogFeedSchema = type({
  "+": "reject",
  schemaVersion: "number",
  id: "string",
  generatedAt: "string",
  sequence: "number",
  expiresAt: "string",
  description: "string?",
  entries: CatalogFeedEntrySchema.array(),
});
export type CatalogFeed = (typeof CatalogFeedSchema)[inferred];

/**
 * Cross-repo wire contract with OpenClaw's hosted feed consumer. Bump this only
 * after the matching OpenClaw parser/validation support has shipped, otherwise
 * clients reject the hosted feed and fall back to bundled data.
 */
export const CATALOG_FEED_SCHEMA_VERSION = 1;
export const CATALOG_FEED_ID = "clawhub-official";
export const CATALOG_FEED_SOURCE_REF = "public-clawhub";
export const CATALOG_FEED_GITHUB_SOURCE_REF = "public-github";
export const CATALOG_SKILLS_FEED_ID = "clawhub-official-skills";
export const CATALOG_SKILLS_FEED_DESCRIPTION =
  "Skills published by verified OpenClaw publishers on ClawHub.";

export function parseCatalogFeed(value: unknown): CatalogFeed {
  const feed = CatalogFeedSchema.assert(value);
  if (feed.schemaVersion !== CATALOG_FEED_SCHEMA_VERSION) {
    throw new Error(`Unsupported catalog feed schema version: ${feed.schemaVersion}`);
  }
  assertFeedTiming(feed, "Catalog");
  for (const entry of feed.entries) {
    if (
      entry.featuredAt !== undefined &&
      (entry.featured !== true || !Number.isSafeInteger(entry.featuredAt) || entry.featuredAt < 0)
    ) {
      throw new Error("Catalog feed featuredAt requires a featured entry and epoch milliseconds");
    }
    if (entry.type !== "plugin") continue;
    if (
      entry.categories !== undefined &&
      (entry.categories.length === 0 ||
        new Set(entry.categories).size !== entry.categories.length ||
        !entry.categories.every((category) => isPluginCategorySlug(category)))
    ) {
      throw new Error("Catalog feed categories must be unique plugin category slugs");
    }
    if (
      entry.downloads !== undefined &&
      (!Number.isSafeInteger(entry.downloads) || entry.downloads < 0)
    ) {
      throw new Error("Catalog feed downloads must be a non-negative integer");
    }
  }
  return feed;
}

export function serializeCatalogFeed(feed: CatalogFeed): string {
  const parsed = parseCatalogFeed(feed);
  const entries = [...parsed.entries]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((entry) => ({
      type: entry.type,
      id: entry.id,
      title: entry.title,
      ...(entry.description === undefined ? {} : { description: entry.description }),
      ...(entry.icon === undefined ? {} : { icon: entry.icon }),
      version: entry.version,
      state: entry.state,
      ...(entry.featured === undefined ? {} : { featured: entry.featured }),
      ...(entry.featuredAt === undefined ? {} : { featuredAt: entry.featuredAt }),
      // Category order is the publisher's: the first slug is the primary category.
      ...(entry.type === "plugin" && entry.categories !== undefined
        ? { categories: [...entry.categories] }
        : {}),
      ...(entry.type === "plugin" && entry.downloads !== undefined
        ? { downloads: entry.downloads }
        : {}),
      publisher: {
        id: entry.publisher.id,
        trust: entry.publisher.trust,
      },
      install: {
        candidates: [...entry.install.candidates]
          .sort((left, right) =>
            [left.sourceRef, left.package, left.version, left.integrity]
              .join("\u0000")
              .localeCompare(
                [right.sourceRef, right.package, right.version, right.integrity].join("\u0000"),
              ),
          )
          .map((candidate) => ({
            sourceRef: candidate.sourceRef,
            package: candidate.package,
            version: candidate.version,
            integrity: candidate.integrity,
            ...(candidate.github
              ? {
                  github: {
                    repo: candidate.github.repo,
                    path: candidate.github.path,
                    commit: candidate.github.commit,
                    contentHash: candidate.github.contentHash,
                  },
                }
              : {}),
          })),
      },
    }));
  return serializeFeedEnvelope(parsed, entries);
}
