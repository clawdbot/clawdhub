import { Migrations, runToCompletion } from "@convex-dev/migrations";
import {
  MAX_AGENT_PLUGIN_MANIFEST_BYTES,
  parseAgentPluginManifest,
} from "clawhub-schema/agentPluginManifest";
import {
  normalizeInferredCatalogTopics,
  normalizePluginCategories,
  normalizeSkillCategories,
} from "clawhub-schema/catalogMetadata";
import { convexToJson, ConvexError, type Infer, v } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import { internalAction, internalQuery } from "./_generated/server";
import {
  internalMutation as internalMutationWithTriggers,
  syncPackageSearchDigestForPackageId,
} from "./functions";
import { adjustGlobalPublicSkillsCount } from "./lib/globalStats";
import { sha256Hex } from "./lib/hash";
import { withThemeBackgrounds } from "./lib/packageIcons";
import { derivePluginManifestSummary, normalizePackageName } from "./lib/packageRegistry";
import { bundleManifestFormatValidator } from "./lib/packageReleaseValidators";
import { isPublishedPackageRelease } from "./lib/packageReleaseVisibility";
import {
  declaredThemeSourcePaths,
  MAX_THEME_SOURCE_BYTES,
  packageThemePreviewFields,
} from "./lib/pluginThemes";
import { adjustPublisherStatsForSkillChange, recomputePublisherStats } from "./lib/publisherStats";
import {
  buildSkillDownloadBackfillPatch,
  calculatePublishedWeeks,
  DOWNLOAD_BACKFILL_BASELINE,
  DOWNLOAD_BACKFILL_BASIS,
  DOWNLOAD_BACKFILL_MODEL_VERSION,
  NVIDIA_GITHUB_DOWNLOAD_BACKFILL_SOURCE_REPO,
} from "./lib/skillDownloadBackfill";
import {
  bumpHistoricalHourlySkillStats,
  getHistoricalEventHourlyDelta,
  getHistoricalStarHourlyDelta,
  HOURLY_STATS_STATE_KEY,
} from "./lib/skillHourlyStats";
import {
  buildSkillInstallBackfillPatch,
  INSTALL_BACKFILL_CLEAN_WINDOW,
  INSTALL_BACKFILL_CLEAN_WINDOW_READY_CURSOR_CREATION_TIME,
  INSTALL_BACKFILL_DEFAULTS,
} from "./lib/skillInstallBackfill";
import { getPublicSkillVisibilityDelta } from "./lib/skillSafety";
import { syncSkillSearchDigestForSkill } from "./lib/skillSearchDigest";
import { readCanonicalStat } from "./lib/skillStats";
import { readStorageText } from "./lib/storageText";
import { readStoredPluginLinks } from "./lib/storedPluginLinks";
import { adjustUserSkillStatsForSkillChange } from "./lib/userSkillStats";
import { readStoredBundleSummaryFiles, readStoredPluginManifests } from "./pluginCategoryRefresh";
import schema, { pluginManifestSummaryValidator } from "./schema";
import { buildScannerModerationPatchFromVersion, setSkillEmbeddingsSoftDeleted } from "./skills";

const CANONICALIZE_CATALOG_METADATA_CONFIRM = "canonicalize-catalog-metadata";
const APPLY_SKILL_INSTALL_BACKFILL_CONFIRM = "apply-skill-install-backfill";
const APPLY_NVIDIA_GITHUB_DOWNLOAD_BACKFILL_CONFIRM = "apply-nvidia-github-download-backfill";
const BACKFILL_PLUGIN_MANIFEST_SUMMARIES_CONFIRM = "backfill-plugin-manifest-summaries";
const BACKFILL_PLUGIN_LINKS_CONFIRM = "backfill-plugin-links";
const RECOVER_SUSPICIOUS_PUBLISH_ATTEMPTS_CONFIRM = "recover-suspicious-publish-attempts";
const APPLY_SKILL_HOURLY_STATS_BACKFILL_CONFIRM = "apply-skill-hourly-stats-backfill";
const REMOVE_SKILL_MANUAL_OVERRIDES_CONFIRM = "remove-skill-manual-overrides";
const SKILL_STAT_EVENTS_CURSOR_KEY = "skill_stat_events";
const MAX_PENDING_SKILL_STAT_EVENTS_PER_SKILL = 1_000;
const PLUGIN_PACKAGE_FAMILIES = ["code-plugin", "bundle-plugin"] as const;
const PLUGIN_MANIFEST_SUMMARY_BACKFILL_PAGE_SIZE = 50;
const PLUGIN_MANIFEST_SUMMARY_BACKFILL_MAX_PACKAGES = 5_000;
const pluginPackageFamilyValidator = v.union(v.literal("code-plugin"), v.literal("bundle-plugin"));

const nvidiaGitHubDownloadBackfillSampleValidator = v.object({
  slug: v.string(),
  skillId: v.id("skills"),
  publishedAt: v.number(),
  publishedWeeks: v.number(),
  currentDownloads: v.number(),
  targetDownloads: v.number(),
  proposedDelta: v.number(),
  githubScanStatus: v.optional(v.string()),
  alreadyMarked: v.boolean(),
});

const nvidiaGitHubDownloadBackfillPreviewValidator = v.object({
  sourceRepo: v.string(),
  sourceId: v.optional(v.id("githubSkillSources")),
  modelVersion: v.string(),
  basis: v.literal("public-hosted-downloads-per-published-week"),
  baselineCollectedAt: v.number(),
  baselinePublicHostedSkillCount: v.number(),
  baselinePublicHostedDownloads: v.number(),
  baselinePublicHostedSkillWeeks: v.number(),
  baselineAverageDownloadsPerSkillWeek: v.number(),
  eligibleSkills: v.number(),
  skillsWithDelta: v.number(),
  publishedSkillWeeks: v.number(),
  currentDownloads: v.number(),
  targetDownloads: v.number(),
  proposedDelta: v.number(),
  alreadyMarked: v.number(),
  ageBuckets: v.record(v.string(), v.number()),
  truncated: v.boolean(),
  samples: v.array(nvidiaGitHubDownloadBackfillSampleValidator),
});

export const migrations = new Migrations(components.migrations, {
  schema,
  defaultBatchSize: 25,
});

// Operator-run after deploy, before advertising capability deep links.
export const backfillPluginCapabilities = migrations.define({
  table: "packages",
  batchSize: 10,
  migrateOne: async (ctx, pkg) => {
    if (pkg.family === "code-plugin" || pkg.family === "bundle-plugin")
      await syncPackageSearchDigestForPackageId(ctx, pkg._id);
  },
});

// Optional acceleration only: unindexed Templates keep the authoritative legacy read.
export const backfillTemplateRankProjection = migrations.define({
  table: "packages",
  batchSize: 10,
  customRange: (q) =>
    q.withIndex("by_family_rank_coverage", (r) =>
      r.eq("family", "claw").eq("templateRankIndexed", undefined),
    ),
  migrateOne: async (ctx, pkg) => {
    await syncPackageSearchDigestForPackageId(ctx, pkg._id);
  },
});

// Only explicitly reviewed rows can change package metadata. Component cursors make apply resumable.
export const applyAcceptedPluginCategoryRefreshes = migrations.define({
  table: "pluginCategoryRefreshes",
  batchSize: 10,
  customRange: (query) => query.withIndex("by_status", (q) => q.eq("status", "accepted")),
  migrateOne: async (ctx, row) => {
    await ctx.runMutation(internal.pluginCategoryRefresh.applyAccepted, { id: row._id });
  },
});

export function shouldPreserveSkillModerationLock(skill: Doc<"skills">) {
  if (skill.softDeletedAt) return true;
  if (skill.moderationStatus !== "hidden") return false;
  const reason = skill.moderationReason;
  return !(
    reason === "pending.scan" ||
    reason === "pending.scan.stale" ||
    reason?.startsWith("scanner.") ||
    reason?.startsWith("manual.override.")
  );
}

function buildMissingVersionModerationPatch(
  skill: Doc<"skills">,
  now: number,
): Partial<Doc<"skills">> {
  if (
    skill.moderationVerdict === "malicious" ||
    skill.moderationFlags?.some((flag) => flag === "blocked.malware")
  ) {
    return {
      moderationStatus: "hidden",
      moderationReason: skill.moderationReason ?? "scanner.llm.malicious",
      moderationNotes: skill.moderationNotes,
      moderationFlags: skill.moderationFlags,
      moderationVerdict: "malicious",
      moderationReasonCodes: skill.moderationReasonCodes,
      moderationEvidence: skill.moderationEvidence,
      moderationSummary:
        skill.moderationSummary ?? "Malicious scanner verdict retained; source version is missing.",
      moderationEngineVersion: skill.moderationEngineVersion,
      moderationEvaluatedAt: now,
      moderationSourceVersionId: undefined,
      isSuspicious: true,
      hiddenAt: skill.hiddenAt ?? now,
      hiddenBy: skill.hiddenBy,
      lastReviewedAt: now,
    };
  }
  return {
    moderationStatus: "hidden",
    moderationReason: "pending.scan.stale",
    moderationNotes: undefined,
    moderationFlags: undefined,
    moderationVerdict: undefined,
    moderationReasonCodes: ["review.scanner_source_missing"],
    moderationEvidence: undefined,
    moderationSummary: "Scanner source version is unavailable; hidden pending a new scan.",
    moderationEngineVersion: undefined,
    moderationEvaluatedAt: now,
    moderationSourceVersionId: undefined,
    isSuspicious: false,
    hiddenAt: now,
    hiddenBy: undefined,
    lastReviewedAt: now,
  };
}

export async function buildSkillModerationAfterOverrideRemoval(
  ctx: Pick<MutationCtx, "db"> | Pick<QueryCtx, "db">,
  skill: Doc<"skills">,
  now: number,
) {
  const [latestVersion, owner] = await Promise.all([
    skill.latestVersionId ? ctx.db.get(skill.latestVersionId) : null,
    skill.ownerUserId ? ctx.db.get(skill.ownerUserId) : null,
  ]);
  return {
    latestVersion: latestVersion?.version ?? null,
    patch: latestVersion
      ? buildScannerModerationPatchFromVersion({ owner, version: latestVersion, now })
      : buildMissingVersionModerationPatch(skill, now),
  };
}

export const removeSkillManualOverrides = migrations.define({
  table: "skills",
  batchSize: 25,
  migrateOne: async (ctx, skill) => {
    if (!skill.manualOverride) return;
    if (shouldPreserveSkillModerationLock(skill)) {
      await ctx.db.patch(skill._id, { manualOverride: undefined });
      return;
    }
    const now = Date.now();
    const { patch } = await buildSkillModerationAfterOverrideRemoval(ctx, skill, now);
    const nextSkill = { ...skill, ...patch, manualOverride: undefined } as Doc<"skills">;
    await ctx.db.patch(skill._id, { ...patch, manualOverride: undefined });

    const globalDelta = getPublicSkillVisibilityDelta(skill, nextSkill);
    await adjustGlobalPublicSkillsCount(ctx, globalDelta);
    if (skill.ownerPublisherId) {
      await ctx.db.patch(
        skill.ownerPublisherId,
        await recomputePublisherStats(ctx, skill.ownerPublisherId),
      );
    }
    await adjustUserSkillStatsForSkillChange(ctx, skill, nextSkill);
    await setSkillEmbeddingsSoftDeleted(
      ctx,
      skill._id,
      Boolean(nextSkill.softDeletedAt || nextSkill.moderationStatus === "hidden"),
      now,
    );
    await syncSkillSearchDigestForSkill(ctx, nextSkill);
  },
});

type SkillManualOverrideCleanupOutcome =
  | "preserved"
  | "clean"
  | "pending"
  | "error"
  | "review"
  | "suspicious"
  | "malicious";

type SkillManualOverrideCleanupPreviewPage = {
  scanned: number;
  affected: number;
  outcomes: Record<SkillManualOverrideCleanupOutcome, number>;
  samples: Array<{
    skillId: Id<"skills">;
    slug: string;
    latestVersion: string | null;
    currentVerdict: string;
    nextOutcome: SkillManualOverrideCleanupOutcome;
  }>;
  continueCursor: string;
  isDone: boolean;
};

type SkillManualOverrideCleanupPreview = Omit<
  SkillManualOverrideCleanupPreviewPage,
  "continueCursor" | "isDone"
>;

function classifySkillManualOverrideCleanupOutcome(
  patch: Partial<Doc<"skills">>,
): SkillManualOverrideCleanupOutcome {
  if (patch.moderationReason?.includes("error")) return "error";
  if (patch.moderationReason?.startsWith("pending.")) return "pending";
  if (patch.moderationVerdict === "malicious") return "malicious";
  if (patch.moderationVerdict === "suspicious") return "suspicious";
  if (patch.moderationReasonCodes?.some((code) => code.startsWith("review."))) return "review";
  return "clean";
}

export const previewSkillManualOverrideCleanupPageInternal = internalQuery({
  args: {
    cursor: v.optional(v.string()),
    pageSize: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<SkillManualOverrideCleanupPreviewPage> => {
    const result = await ctx.db.query("skills").paginate({
      cursor: args.cursor ?? null,
      numItems: Math.min(Math.max(Math.trunc(args.pageSize ?? 250), 10), 500),
    });
    const outcomes: Record<SkillManualOverrideCleanupOutcome, number> = {
      preserved: 0,
      clean: 0,
      pending: 0,
      error: 0,
      review: 0,
      suspicious: 0,
      malicious: 0,
    };
    const samples: SkillManualOverrideCleanupPreviewPage["samples"] = [];

    for (const skill of result.page) {
      if (!skill.manualOverride) continue;
      if (shouldPreserveSkillModerationLock(skill)) {
        outcomes.preserved += 1;
        if (samples.length < 20) {
          samples.push({
            skillId: skill._id,
            slug: skill.slug,
            latestVersion: null,
            currentVerdict: skill.moderationVerdict ?? "unknown",
            nextOutcome: "preserved",
          });
        }
        continue;
      }
      const { latestVersion, patch } = await buildSkillModerationAfterOverrideRemoval(
        ctx,
        skill,
        Date.now(),
      );
      const nextOutcome = classifySkillManualOverrideCleanupOutcome(patch);
      outcomes[nextOutcome] += 1;
      if (samples.length < 20) {
        samples.push({
          skillId: skill._id,
          slug: skill.slug,
          latestVersion,
          currentVerdict: skill.moderationVerdict ?? "unknown",
          nextOutcome,
        });
      }
    }

    return {
      scanned: result.page.length,
      affected: Object.values(outcomes).reduce((sum, count) => sum + count, 0),
      outcomes,
      samples,
      continueCursor: result.continueCursor,
      isDone: result.isDone,
    };
  },
});

async function previewSkillManualOverrideCleanup(
  ctx: Pick<ActionCtx, "runQuery">,
): Promise<SkillManualOverrideCleanupPreview> {
  let cursor: string | undefined;
  const preview: SkillManualOverrideCleanupPreview = {
    scanned: 0,
    affected: 0,
    outcomes: {
      preserved: 0,
      clean: 0,
      pending: 0,
      error: 0,
      review: 0,
      suspicious: 0,
      malicious: 0,
    },
    samples: [],
  };

  do {
    const page: SkillManualOverrideCleanupPreviewPage = await ctx.runQuery(
      internal.migrations.previewSkillManualOverrideCleanupPageInternal,
      { cursor, pageSize: 250 },
    );
    preview.scanned += page.scanned;
    preview.affected += page.affected;
    for (const outcome of [
      "preserved",
      "clean",
      "pending",
      "error",
      "review",
      "suspicious",
      "malicious",
    ] as const) {
      preview.outcomes[outcome] += page.outcomes[outcome];
    }
    preview.samples.push(...page.samples.slice(0, 20 - preview.samples.length));
    cursor = page.isDone ? undefined : page.continueCursor;
  } while (cursor);

  return preview;
}

async function requireSkillHourlyStatsBackfillState(ctx: Pick<MutationCtx, "db">) {
  const state = await ctx.db
    .query("skillHourlyStatStates")
    .withIndex("by_key", (q) => q.eq("key", HOURLY_STATS_STATE_KEY))
    .unique();
  if (!state) throw new ConvexError("Initialize hourly skill stats before running the backfill.");
  return state;
}

export const backfillSkillHourlyStatsFromEvents = migrations.define({
  table: "skillStatEvents",
  batchSize: 100,
  migrateOne: async (ctx, event) => {
    const state = await requireSkillHourlyStatsBackfillState(ctx);
    const delta = getHistoricalEventHourlyDelta(event, state, Date.now());
    if (!delta) return;
    await bumpHistoricalHourlySkillStats(ctx, {
      skillId: event.skillId,
      occurredAt: event.occurredAt,
      ...delta,
    });
  },
});

export const backfillSkillHourlyStatsFromStars = migrations.define({
  table: "stars",
  batchSize: 100,
  migrateOne: async (ctx, star) => {
    const state = await requireSkillHourlyStatsBackfillState(ctx);
    const delta = getHistoricalStarHourlyDelta(star, state, Date.now());
    if (!delta) return;
    const hourlyStatId = await bumpHistoricalHourlySkillStats(ctx, {
      skillId: star.skillId,
      occurredAt: star.createdAt,
      ...delta,
    });
    if (hourlyStatId) {
      await ctx.db.patch(star._id, { hourlyStatsRecordedAt: Date.now() });
    }
  },
});

type SuspiciousPublishAttemptRecoveryClassification =
  | "replay_missing"
  | "replay_identical"
  | "public_conflict"
  | "ineligible";

type SuspiciousPublishAttemptRecoveryPreview = {
  blockedScanned: number;
  replayMissing: number;
  replayIdentical: number;
  publicConflict: number;
  ineligible: number;
  samples: Array<{
    attemptId: Id<"publishAttempts">;
    kind: "skill" | "package";
    slug: string;
    version: string;
    classification: SuspiciousPublishAttemptRecoveryClassification;
  }>;
};

export function hasStoredSuspiciousClawscanVerdict(attempt: Doc<"publishAttempts">) {
  if (
    attempt.status !== "blocked" ||
    attempt.checks.trufflehog.status !== "clean" ||
    attempt.checks.clawscan.status !== "blocked"
  ) {
    return false;
  }
  const storedReviewText = [
    attempt.checks.clawscan.summary,
    ...(attempt.checks.clawscan.redactedFindings ?? []),
  ]
    .filter((value): value is string => Boolean(value))
    .join(" ")
    .toLowerCase();
  return (
    storedReviewText.includes("verdict=suspicious") &&
    !storedReviewText.includes("verdict=malicious")
  );
}

async function classifySuspiciousPublishAttemptPublicState(
  ctx: Pick<QueryCtx, "db"> | Pick<MutationCtx, "db">,
  attempt: Doc<"publishAttempts">,
): Promise<SuspiciousPublishAttemptRecoveryClassification> {
  if (!hasStoredSuspiciousClawscanVerdict(attempt)) return "ineligible";

  if (attempt.kind === "package") {
    const pkg = await ctx.db
      .query("packages")
      .withIndex("by_name", (q) => q.eq("normalizedName", normalizePackageName(attempt.slug)))
      .unique();
    if (!pkg) return "replay_missing";
    const ownerMatches = attempt.ownerPublisherId
      ? pkg.ownerPublisherId === attempt.ownerPublisherId
      : pkg.ownerUserId === attempt.ownerUserId;
    if (!ownerMatches) return "public_conflict";
    const release = await ctx.db
      .query("packageReleases")
      .withIndex("by_package_version", (q) =>
        q.eq("packageId", pkg._id).eq("version", attempt.version),
      )
      .unique();
    if (!release) return "replay_missing";
    const matchesArtifact =
      release.integritySha256 === attempt.artifactFingerprint ||
      (pkg.family === "claw" && release.clawpackSha256 === attempt.artifactFingerprint);
    if (release.softDeletedAt || !matchesArtifact) {
      return "public_conflict";
    }
    return "replay_identical";
  }

  let ownerPublisherId = attempt.ownerPublisherId;
  if (!ownerPublisherId) {
    const personalPublishers = await ctx.db
      .query("publishers")
      .withIndex("by_linked_user", (q) => q.eq("linkedUserId", attempt.userId))
      .take(5);
    ownerPublisherId = personalPublishers.find(
      (publisher) => publisher.kind === "user" && !publisher.deletedAt && !publisher.deactivatedAt,
    )?._id;
  }
  const skill = ownerPublisherId
    ? await ctx.db
        .query("skills")
        .withIndex("by_owner_publisher_slug", (q) =>
          q.eq("ownerPublisherId", ownerPublisherId).eq("slug", attempt.slug),
        )
        .unique()
    : await ctx.db
        .query("skills")
        .withIndex("by_owner_slug", (q) =>
          q.eq("ownerUserId", attempt.userId).eq("slug", attempt.slug),
        )
        .unique();
  if (!skill) return "replay_missing";
  const version = await ctx.db
    .query("skillVersions")
    .withIndex("by_skill_version", (q) => q.eq("skillId", skill._id).eq("version", attempt.version))
    .unique();
  if (!version) return "replay_missing";
  if (version.softDeletedAt || version.fingerprint !== attempt.artifactFingerprint) {
    return "public_conflict";
  }
  const embedding = await ctx.db
    .query("skillEmbeddings")
    .withIndex("by_version", (q) => q.eq("versionId", version._id))
    .unique();
  return embedding ? "replay_identical" : "public_conflict";
}

function recoveredSuspiciousAnalysis(attempt: Doc<"publishAttempts">) {
  return {
    status: "completed",
    verdict: "suspicious",
    summary:
      attempt.checks.clawscan.summary ??
      "ClawHub security review marked this staged artifact suspicious.",
    model: "prepublication-recovery",
    checkedAt: attempt.checks.clawscan.checkedAt ?? Date.now(),
  };
}

function withRecoveredSuspiciousAnalysis(insertArgs: unknown, attempt: Doc<"publishAttempts">) {
  if (!insertArgs || typeof insertArgs !== "object" || Array.isArray(insertArgs)) return insertArgs;
  return {
    ...insertArgs,
    llmAnalysis: recoveredSuspiciousAnalysis(attempt),
  };
}

export function buildSuspiciousPublishAttemptRecoveryPatch(
  attempt: Doc<"publishAttempts">,
  classification: SuspiciousPublishAttemptRecoveryClassification,
  now: number,
): Partial<Doc<"publishAttempts">> | undefined {
  if (classification === "ineligible") return undefined;
  if (classification === "public_conflict") {
    return {
      status: "failed",
      checkClaimLastError:
        "Recovery skipped: this version is already occupied by a different public artifact.",
      blockedAt: undefined,
      failedAt: now,
      updatedAt: now,
    };
  }
  return {
    status: "ready_to_finalize",
    checks: {
      ...attempt.checks,
      clawscan: {
        ...attempt.checks.clawscan,
        status: "clean",
      },
    },
    skillInsertArgs:
      attempt.kind === "skill"
        ? withRecoveredSuspiciousAnalysis(attempt.skillInsertArgs, attempt)
        : attempt.skillInsertArgs,
    packageInsertArgs:
      attempt.kind === "package"
        ? withRecoveredSuspiciousAnalysis(attempt.packageInsertArgs, attempt)
        : attempt.packageInsertArgs,
    checkClaimId: undefined,
    checkClaimedAt: undefined,
    checkClaimExpiresAt: undefined,
    checkClaimLastError: undefined,
    finalizationClaimId: undefined,
    finalizationClaimedAt: undefined,
    finalizationClaimExpiresAt: undefined,
    finalizationLastError: undefined,
    blockedAt: undefined,
    failedAt: undefined,
    updatedAt: now,
  };
}

export const recoverSuspiciousBlockedPublishAttempts = migrations.define({
  table: "publishAttempts",
  batchSize: 200,
  customRange: (query) =>
    query.withIndex("by_status_and_created", (q) => q.eq("status", "blocked")),
  migrateOne: async (ctx, attempt) => {
    const classification = await classifySuspiciousPublishAttemptPublicState(ctx, attempt);
    return buildSuspiciousPublishAttemptRecoveryPatch(attempt, classification, Date.now());
  },
});

export const previewSuspiciousPublishAttemptRecoveryInternal = internalQuery({
  args: {},
  handler: async (ctx) => {
    const attempts = await ctx.db
      .query("publishAttempts")
      .withIndex("by_status_and_created", (q) => q.eq("status", "blocked"))
      .take(1_000);
    const totals = {
      blockedScanned: attempts.length,
      replayMissing: 0,
      replayIdentical: 0,
      publicConflict: 0,
      ineligible: 0,
    };
    const samples: Array<{
      attemptId: Id<"publishAttempts">;
      kind: "skill" | "package";
      slug: string;
      version: string;
      classification: SuspiciousPublishAttemptRecoveryClassification;
    }> = [];
    for (const attempt of attempts) {
      const classification = await classifySuspiciousPublishAttemptPublicState(ctx, attempt);
      if (classification === "replay_missing") totals.replayMissing += 1;
      else if (classification === "replay_identical") totals.replayIdentical += 1;
      else if (classification === "public_conflict") totals.publicConflict += 1;
      else totals.ineligible += 1;
      if (classification !== "ineligible" && samples.length < 20) {
        samples.push({
          attemptId: attempt._id,
          kind: attempt.kind,
          slug: attempt.slug,
          version: attempt.version,
          classification,
        });
      }
    }
    return { ...totals, samples };
  },
});

type CanonicalCatalogMetadataFields = Pick<
  Doc<"skills">,
  | "categories"
  | "topics"
  | "inferredCategories"
  | "inferredTopics"
  | "inferredCategoryConfidence"
  | "inferredTopicConfidence"
  | "inferredClassifierVersion"
  | "inferredTopicClassifierVersion"
  | "inferredInputHash"
  | "inferredTopicInputHash"
  | "inferredAt"
>;

function normalizeInferredCategories(
  categoryKind: "skill" | "plugin" | "none",
  values: readonly string[] | null | undefined,
) {
  if (categoryKind === "none") return [];
  try {
    return categoryKind === "skill"
      ? normalizeSkillCategories(values)
      : normalizePluginCategories(values);
  } catch {
    return [];
  }
}

export function buildCanonicalCatalogMetadataPatch(
  input: CanonicalCatalogMetadataFields & {
    categoryKind: "skill" | "plugin" | "none";
    currentSourceId?: string | null;
    inferredSourceId?: string | null;
    hasPublisherCatalogIntent?: boolean;
  },
): Partial<CanonicalCatalogMetadataFields> | null {
  const hasInferredCatalogState =
    input.inferredSourceId !== undefined ||
    input.inferredCategories !== undefined ||
    input.inferredTopics !== undefined ||
    input.inferredCategoryConfidence !== undefined ||
    input.inferredTopicConfidence !== undefined ||
    input.inferredClassifierVersion !== undefined ||
    input.inferredTopicClassifierVersion !== undefined ||
    input.inferredInputHash !== undefined ||
    input.inferredTopicInputHash !== undefined ||
    input.inferredAt !== undefined;
  if (!hasInferredCatalogState) return null;

  // Stale inference described an older artifact and must not become publisher-owned metadata.
  const inferenceCurrent =
    Boolean(input.currentSourceId) && input.currentSourceId === input.inferredSourceId;
  const inferredCategories =
    input.categories === undefined && !input.hasPublisherCatalogIntent && inferenceCurrent
      ? normalizeInferredCategories(input.categoryKind, input.inferredCategories)
      : [];
  const inferredTopics =
    input.topics === undefined && !input.hasPublisherCatalogIntent && inferenceCurrent
      ? normalizeInferredCatalogTopics(input.inferredTopics)
      : [];

  return {
    ...(inferredCategories.length > 0 ? { categories: inferredCategories } : {}),
    ...(inferredTopics.length > 0 ? { topics: inferredTopics } : {}),
    inferredCategories: undefined,
    inferredTopics: undefined,
    inferredCategoryConfidence: undefined,
    inferredTopicConfidence: undefined,
    inferredClassifierVersion: undefined,
    inferredTopicClassifierVersion: undefined,
    inferredInputHash: undefined,
    inferredTopicInputHash: undefined,
    inferredAt: undefined,
  };
}

async function hasPublisherCatalogIntent(
  ctx: Pick<MutationCtx, "db">,
  targetType: "skill" | "package",
  targetId: string,
  action: "skill.catalog_metadata.set" | "package.catalog_metadata.set",
): Promise<boolean> {
  // Historical explicit topic clears were stored as an absent field, so any settings save wins.
  const auditLog = await ctx.db
    .query("auditLogs")
    .withIndex("by_target_action", (q) =>
      q.eq("targetType", targetType).eq("targetId", targetId).eq("action", action),
    )
    .first();
  return auditLog !== null;
}

export const canonicalizeSkillCatalogMetadata = migrations.define({
  table: "skills",
  batchSize: 10,
  migrateOne: async (ctx, skill) => {
    const publisherCatalogIntent =
      skill.latestVersionId === skill.inferredFromVersionId &&
      ((skill.categories === undefined && Boolean(skill.inferredCategories?.length)) ||
        (skill.topics === undefined && Boolean(skill.inferredTopics?.length)))
        ? await hasPublisherCatalogIntent(ctx, "skill", skill._id, "skill.catalog_metadata.set")
        : false;
    const catalogPatch = buildCanonicalCatalogMetadataPatch({
      categoryKind: "skill",
      categories: skill.categories,
      topics: skill.topics,
      inferredCategories: skill.inferredCategories,
      inferredTopics: skill.inferredTopics,
      currentSourceId: skill.latestVersionId,
      inferredSourceId: skill.inferredFromVersionId,
      inferredCategoryConfidence: skill.inferredCategoryConfidence,
      inferredTopicConfidence: skill.inferredTopicConfidence,
      inferredClassifierVersion: skill.inferredClassifierVersion,
      inferredTopicClassifierVersion: skill.inferredTopicClassifierVersion,
      inferredInputHash: skill.inferredInputHash,
      inferredTopicInputHash: skill.inferredTopicInputHash,
      inferredAt: skill.inferredAt,
      hasPublisherCatalogIntent: publisherCatalogIntent,
    });
    if (!catalogPatch) return;

    const patch: Partial<Doc<"skills">> = {
      ...catalogPatch,
      inferredFromVersionId: undefined,
    };
    const nextSkill: Doc<"skills"> = { ...skill, ...patch };
    await ctx.db.patch(skill._id, patch);
    await syncSkillSearchDigestForSkill(ctx, nextSkill);
  },
});

export const canonicalizePackageCatalogMetadata = migrations.define({
  table: "packages",
  batchSize: 10,
  migrateOne: async (ctx, pkg) => {
    const publisherCatalogIntent =
      pkg.latestReleaseId === pkg.inferredFromReleaseId &&
      ((pkg.categories === undefined && Boolean(pkg.inferredCategories?.length)) ||
        (pkg.topics === undefined && Boolean(pkg.inferredTopics?.length)))
        ? await hasPublisherCatalogIntent(ctx, "package", pkg._id, "package.catalog_metadata.set")
        : false;
    const catalogPatch = buildCanonicalCatalogMetadataPatch({
      categoryKind: pkg.family === "skill" ? "none" : "plugin",
      categories: pkg.categories,
      topics: pkg.topics,
      inferredCategories: pkg.inferredCategories,
      inferredTopics: pkg.inferredTopics,
      currentSourceId: pkg.latestReleaseId,
      inferredSourceId: pkg.inferredFromReleaseId,
      inferredCategoryConfidence: pkg.inferredCategoryConfidence,
      inferredTopicConfidence: pkg.inferredTopicConfidence,
      inferredClassifierVersion: pkg.inferredClassifierVersion,
      inferredTopicClassifierVersion: pkg.inferredTopicClassifierVersion,
      inferredInputHash: pkg.inferredInputHash,
      inferredTopicInputHash: pkg.inferredTopicInputHash,
      inferredAt: pkg.inferredAt,
      hasPublisherCatalogIntent: publisherCatalogIntent,
    });
    if (!catalogPatch) return;

    const patch: Partial<Doc<"packages">> = {
      ...catalogPatch,
      inferredFromReleaseId: undefined,
    };
    await ctx.db.patch(pkg._id, patch);
    await syncPackageSearchDigestForPackageId(ctx, pkg._id);
  },
});

async function readSkillInstallCleanWindowStats(
  ctx: Pick<MutationCtx, "db">,
  skillId: Id<"skills">,
) {
  let downloads = 0;
  let installs = 0;
  for (
    let day = INSTALL_BACKFILL_CLEAN_WINDOW.startDay;
    day <= INSTALL_BACKFILL_CLEAN_WINDOW.endDay;
    day += 1
  ) {
    const stat = await ctx.db
      .query("skillDailyStats")
      .withIndex("by_skill_day", (q) => q.eq("skillId", skillId).eq("day", day))
      .unique();
    downloads += stat?.downloads ?? 0;
    installs += stat?.installs ?? 0;
  }
  return { downloads, installs };
}

async function readAppliedPendingSkillDocDeltas(
  ctx: Pick<MutationCtx | QueryCtx, "db">,
  skillId: Id<"skills">,
  now: number,
  backfillName: string,
  options?: { includeEventsAfterCursor?: boolean },
) {
  const cursor = await ctx.db
    .query("skillStatUpdateCursors")
    .withIndex("by_key", (q) => q.eq("key", SKILL_STAT_EVENTS_CURSOR_KEY))
    .unique();
  const cursorCreationTime = cursor?.cursorCreationTime;
  if (cursorCreationTime === undefined) {
    throw new ConvexError(
      `${backfillName} requires skill stat daily aggregation through the clean window before applying.`,
    );
  }
  if (cursorCreationTime < INSTALL_BACKFILL_CLEAN_WINDOW_READY_CURSOR_CREATION_TIME) {
    if (now < INSTALL_BACKFILL_CLEAN_WINDOW_READY_CURSOR_CREATION_TIME) {
      throw new ConvexError(
        `${backfillName} requires skill stat daily aggregation through the clean window before applying.`,
      );
    }
    const nextEvent = await ctx.db
      .query("skillStatEvents")
      .withIndex("by_creation_time", (q) => q.gt("_creationTime", cursorCreationTime))
      .take(1);
    if (nextEvent.length > 0) {
      throw new ConvexError(
        `${backfillName} requires skill stat daily aggregation through the clean window before applying.`,
      );
    }
  }

  const pendingEvents = await ctx.db
    .query("skillStatEvents")
    .withIndex("by_skill_processed", (q) => q.eq("skillId", skillId).eq("processedAt", undefined))
    .take(MAX_PENDING_SKILL_STAT_EVENTS_PER_SKILL + 1);
  if (pendingEvents.length > MAX_PENDING_SKILL_STAT_EVENTS_PER_SKILL) {
    throw new ConvexError(`${backfillName} requires draining skill stat doc sync before applying.`);
  }

  let downloads = 0;
  let installsAllTime = 0;
  for (const event of pendingEvents) {
    if (!options?.includeEventsAfterCursor && event._creationTime > cursorCreationTime) continue;
    if (event.kind === "download") {
      downloads += 1;
    } else if (event.kind === "install_new") {
      installsAllTime += 1;
    } else if (event.kind === "install_clear") {
      installsAllTime += event.delta?.allTime ?? 0;
    }
  }
  return { downloads, installsAllTime };
}

export async function backfillOneSkillInstallEstimate(
  ctx: Pick<MutationCtx, "db">,
  skill: Doc<"skills">,
  now: number = Date.now(),
) {
  const cleanStats = await readSkillInstallCleanWindowStats(ctx, skill._id);
  const pendingSkillDocDeltas = await readAppliedPendingSkillDocDeltas(
    ctx,
    skill._id,
    now,
    "Skill install backfill",
  );
  const patch = buildSkillInstallBackfillPatch({
    skill,
    cleanStats,
    now,
    pendingSkillDocDownloads: pendingSkillDocDeltas.downloads,
    pendingSkillDocInstallsAllTime: pendingSkillDocDeltas.installsAllTime,
  });
  if (!patch) return false;

  const nextSkill: Doc<"skills"> = { ...skill, ...patch };
  await ctx.db.patch(skill._id, patch);
  // If pending stat events were already counted in daily stats, this writes the
  // temporary target-minus-pending value. The later doc-sync mutation uses the
  // trigger-wrapped internalMutation from ./functions, so its skill patch
  // resyncs publisher stats and search digests when those pending events land.
  await adjustPublisherStatsForSkillChange(ctx, skill, nextSkill);
  await syncSkillSearchDigestForSkill(ctx, nextSkill);
  return true;
}

export const backfillSkillInstallEstimates = migrations.define({
  table: "skills",
  batchSize: 10,
  migrateOne: async (ctx, skill) => {
    await backfillOneSkillInstallEstimate(ctx, skill);
  },
});

function isEligibleNvidiaGitHubDownloadBackfillSkill(
  skill: Doc<"skills">,
  source: Doc<"githubSkillSources"> | null,
) {
  return (
    source?.repo === NVIDIA_GITHUB_DOWNLOAD_BACKFILL_SOURCE_REPO &&
    skill.installKind === "github" &&
    skill.githubSourceId === source._id &&
    !skill.softDeletedAt &&
    (!skill.moderationStatus || skill.moderationStatus === "active") &&
    skill.moderationVerdict !== "malicious" &&
    !skill.moderationFlags?.includes("blocked.malware") &&
    skill.githubCurrentStatus === "present" &&
    !skill.githubRemovedAt
  );
}

export async function backfillOneNvidiaGitHubDownloadCount(
  ctx: Pick<MutationCtx, "db">,
  skill: Doc<"skills">,
  now: number = Date.now(),
) {
  const source = skill.githubSourceId ? await ctx.db.get(skill.githubSourceId) : null;
  if (!isEligibleNvidiaGitHubDownloadBackfillSkill(skill, source)) return false;

  const pendingSkillDocDeltas = await readAppliedPendingSkillDocDeltas(
    ctx,
    skill._id,
    now,
    "NVIDIA GitHub download backfill",
    { includeEventsAfterCursor: true },
  );
  const patch = buildSkillDownloadBackfillPatch({
    skill,
    now,
    pendingSkillDocDownloads: pendingSkillDocDeltas.downloads,
  });
  if (!patch) return false;

  const nextSkill: Doc<"skills"> = { ...skill, ...patch };
  await ctx.db.patch(skill._id, patch);
  await adjustPublisherStatsForSkillChange(ctx, skill, nextSkill);
  await adjustUserSkillStatsForSkillChange(ctx, skill, nextSkill);
  await syncSkillSearchDigestForSkill(ctx, nextSkill);
  return true;
}

export const backfillNvidiaGitHubDownloadCounts = migrations.define({
  table: "skills",
  batchSize: 10,
  migrateOne: async (ctx, skill) => {
    await backfillOneNvidiaGitHubDownloadCount(ctx, skill);
  },
});

export const previewNvidiaGitHubDownloadBackfillInternal = internalQuery({
  args: { limit: v.optional(v.number()) },
  returns: nvidiaGitHubDownloadBackfillPreviewValidator,
  handler: async (ctx, args) => {
    const source = await ctx.db
      .query("githubSkillSources")
      .withIndex("by_repo", (q) => q.eq("repo", NVIDIA_GITHUB_DOWNLOAD_BACKFILL_SOURCE_REPO))
      .unique();
    const sampleLimit = Math.max(0, Math.min(100, Math.trunc(args.limit ?? 20)));
    if (!source) {
      return {
        sourceRepo: NVIDIA_GITHUB_DOWNLOAD_BACKFILL_SOURCE_REPO,
        modelVersion: DOWNLOAD_BACKFILL_MODEL_VERSION,
        basis: DOWNLOAD_BACKFILL_BASIS,
        baselineCollectedAt: DOWNLOAD_BACKFILL_BASELINE.collectedAt,
        baselinePublicHostedSkillCount: DOWNLOAD_BACKFILL_BASELINE.publicHostedSkillCount,
        baselinePublicHostedDownloads: DOWNLOAD_BACKFILL_BASELINE.publicHostedDownloads,
        baselinePublicHostedSkillWeeks: DOWNLOAD_BACKFILL_BASELINE.publicHostedSkillWeeks,
        baselineAverageDownloadsPerSkillWeek:
          DOWNLOAD_BACKFILL_BASELINE.averageDownloadsPerSkillWeek,
        eligibleSkills: 0,
        skillsWithDelta: 0,
        publishedSkillWeeks: 0,
        currentDownloads: 0,
        targetDownloads: 0,
        proposedDelta: 0,
        alreadyMarked: 0,
        ageBuckets: {},
        truncated: false,
        samples: [],
      };
    }

    let eligibleSkills = 0;
    let skillsWithDelta = 0;
    let publishedSkillWeeks = 0;
    let currentDownloads = 0;
    let targetDownloads = 0;
    let proposedDelta = 0;
    let alreadyMarked = 0;
    const ageBuckets: Record<string, number> = {};
    const samples: Array<{
      slug: string;
      skillId: Id<"skills">;
      publishedAt: number;
      publishedWeeks: number;
      currentDownloads: number;
      targetDownloads: number;
      proposedDelta: number;
      githubScanStatus?: string;
      alreadyMarked: boolean;
    }> = [];

    for await (const skill of ctx.db
      .query("skills")
      .withIndex("by_github_source", (q) => q.eq("githubSourceId", source._id))) {
      if (!isEligibleNvidiaGitHubDownloadBackfillSkill(skill, source)) continue;

      eligibleSkills += 1;
      const now = Date.now();
      const pendingSkillDocDeltas = await readAppliedPendingSkillDocDeltas(
        ctx,
        skill._id,
        now,
        "NVIDIA GitHub download backfill",
        { includeEventsAfterCursor: true },
      );
      const publishedWeeks = calculatePublishedWeeks({ publishedAt: skill.createdAt, now });
      const patch = buildSkillDownloadBackfillPatch({
        skill,
        now,
        pendingSkillDocDownloads: pendingSkillDocDeltas.downloads,
      });
      const stableDownloads =
        readCanonicalStat(skill, "downloads") + pendingSkillDocDeltas.downloads;
      const skillTargetDownloads = Math.max(
        stableDownloads,
        Math.round(publishedWeeks * DOWNLOAD_BACKFILL_BASELINE.averageDownloadsPerSkillWeek),
      );
      const skillDelta = Math.max(0, skillTargetDownloads - stableDownloads);
      currentDownloads += stableDownloads;
      publishedSkillWeeks += publishedWeeks;
      targetDownloads += skillTargetDownloads;
      proposedDelta += skillDelta;
      ageBuckets[String(publishedWeeks)] = (ageBuckets[String(publishedWeeks)] ?? 0) + 1;
      if (skill.downloadBackfill?.modelVersion === DOWNLOAD_BACKFILL_MODEL_VERSION) {
        alreadyMarked += 1;
      }
      if (patch) skillsWithDelta += 1;
      if (patch && samples.length < sampleLimit) {
        samples.push({
          slug: skill.slug,
          skillId: skill._id,
          publishedAt: skill.createdAt,
          publishedWeeks,
          currentDownloads: stableDownloads,
          targetDownloads: skillTargetDownloads,
          proposedDelta: skillDelta,
          githubScanStatus: skill.githubScanStatus,
          alreadyMarked: skill.downloadBackfill?.modelVersion === DOWNLOAD_BACKFILL_MODEL_VERSION,
        });
      }
    }

    return {
      sourceRepo: NVIDIA_GITHUB_DOWNLOAD_BACKFILL_SOURCE_REPO,
      sourceId: source._id,
      modelVersion: DOWNLOAD_BACKFILL_MODEL_VERSION,
      basis: DOWNLOAD_BACKFILL_BASIS,
      baselineCollectedAt: DOWNLOAD_BACKFILL_BASELINE.collectedAt,
      baselinePublicHostedSkillCount: DOWNLOAD_BACKFILL_BASELINE.publicHostedSkillCount,
      baselinePublicHostedDownloads: DOWNLOAD_BACKFILL_BASELINE.publicHostedDownloads,
      baselinePublicHostedSkillWeeks: DOWNLOAD_BACKFILL_BASELINE.publicHostedSkillWeeks,
      baselineAverageDownloadsPerSkillWeek: DOWNLOAD_BACKFILL_BASELINE.averageDownloadsPerSkillWeek,
      eligibleSkills,
      skillsWithDelta,
      publishedSkillWeeks,
      currentDownloads,
      targetDownloads,
      proposedDelta,
      alreadyMarked,
      ageBuckets,
      truncated: samples.length >= sampleLimit && skillsWithDelta > sampleLimit,
      samples,
    };
  },
});

type PluginPackageFamily = (typeof PLUGIN_PACKAGE_FAMILIES)[number];

type LatestPluginManifestSummaryCandidate = {
  packageName: string;
  displayName: string;
  release: Doc<"packageReleases"> | null;
};

type LatestPluginManifestSummaryCandidatePage = {
  page: LatestPluginManifestSummaryCandidate[];
  isDone: boolean;
  continueCursor: string;
};

const pluginManifestSummaryBackfillResultValidator = v.object({
  ok: v.literal(true),
  dryRun: v.boolean(),
  confirmRequired: v.optional(v.string()),
  scannedPackages: v.number(),
  eligibleReleases: v.number(),
  changedReleases: v.number(),
  patchedReleases: v.number(),
  unchangedReleases: v.number(),
  skippedMissingRelease: v.number(),
  skippedMissingManifest: v.number(),
  linkReadFailures: v.optional(v.array(v.string())),
  skippedBundleSummaryReadErrorReleases: v.number(),
  skippedSkillMarkdownReadErrorReleases: v.number(),
  skillMarkdownReadErrors: v.number(),
  samples: v.array(
    v.object({
      packageName: v.string(),
      displayName: v.string(),
      version: v.string(),
      releaseId: v.id("packageReleases"),
      configFieldCount: v.number(),
      mcpServerCount: v.number(),
      bundledSkillCount: v.number(),
      bundleFormat: bundleManifestFormatValidator,
      presentationFields: v.optional(v.array(v.string())),
      recommendedPromptCount: v.optional(v.number()),
    }),
  ),
});

type PluginManifestSummaryBackfillResult = Infer<
  typeof pluginManifestSummaryBackfillResultValidator
>;

function isSkillMarkdownPath(path: string) {
  const lowerPath = path.toLowerCase();
  return lowerPath === "skill.md" || lowerPath.endsWith("/skill.md");
}

async function withSkillMarkdownTextsForPluginManifestSummaryBackfill(
  ctx: Pick<ActionCtx, "storage">,
  files: Doc<"packageReleases">["files"],
  pluginManifest: unknown,
) {
  // Theme JSON is read like SKILL.md so existing releases gain theme previews too.
  const themeSources = new Set(declaredThemeSourcePaths(pluginManifest));
  let readErrors = 0;
  const nextFiles = await Promise.all(
    files.map(async (file) => {
      const isThemeSource = themeSources.has(file.path) && file.size <= MAX_THEME_SOURCE_BYTES;
      if (!isSkillMarkdownPath(file.path) && !isThemeSource) return file;
      try {
        return {
          ...file,
          text: await readStorageText(ctx, file.storageId),
        };
      } catch {
        readErrors += 1;
        return file;
      }
    }),
  );
  return { files: nextFiles, readErrors };
}

function retainPluginSummaryPresentation(
  summary: NonNullable<Doc<"packageReleases">["pluginManifestSummary"]>,
  previous: Doc<"packageReleases">["pluginManifestSummary"],
) {
  // Icon repair and category classification own these fields. Existing presentation may
  // also include explicit publishing choices that have no separate provenance on disk.
  const { icon: _icon, categories: _categories, presentation, ...derived } = summary;
  return {
    ...derived,
    // The full-summary repair does not re-read all four listing-link manifests.
    ...(previous?.homepage && { homepage: previous.homepage }),
    ...(previous?.privacyPolicyUrl && { privacyPolicyUrl: previous.privacyPolicyUrl }),
    ...(previous?.termsOfServiceUrl && { termsOfServiceUrl: previous.termsOfServiceUrl }),
    ...(previous?.presentation || presentation
      ? { presentation: { ...presentation, ...previous?.presentation } }
      : {}),
    ...(previous?.icon !== undefined ? { icon: previous.icon } : {}),
    ...(previous?.categories !== undefined ? { categories: previous.categories } : {}),
  };
}

function hasSamePluginManifestSummary(
  release: Doc<"packageReleases">,
  pluginManifestSummary: NonNullable<Doc<"packageReleases">["pluginManifestSummary"]>,
) {
  return (
    JSON.stringify(convexToJson(release.pluginManifestSummary ?? null)) ===
    JSON.stringify(convexToJson(pluginManifestSummary))
  );
}

export const listLatestPluginManifestSummaryBackfillCandidates = internalQuery({
  args: {
    family: v.union(v.literal("code-plugin"), v.literal("bundle-plugin")),
    cursor: v.union(v.string(), v.null()),
    limit: v.number(),
    linksOnly: v.optional(v.boolean()),
  },
  returns: v.object({
    page: v.array(
      v.object({
        packageName: v.string(),
        displayName: v.string(),
        release: v.union(v.any(), v.null()),
      }),
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const numItems = Math.max(1, Math.min(args.linksOnly ? 5 : 100, Math.floor(args.limit)));
    const packages = ctx.db.query("packages");
    // Recommendation scores move between pages. The coverage index has no
    // traffic-dependent fields; include former Templates regardless of coverage.
    const range = args.linksOnly
      ? packages.withIndex("by_family_rank_coverage", (q) => q.eq("family", args.family))
      : packages.withIndex("by_active_family_recommended_score", (q) =>
          q.eq("softDeletedAt", undefined).eq("family", args.family),
        );
    const page = await range.paginate({ cursor: args.cursor, numItems });
    const candidates = await Promise.all(
      page.page.map(async (pkg) => {
        const release =
          pkg.softDeletedAt === undefined && pkg.latestReleaseId
            ? await ctx.db.get(pkg.latestReleaseId)
            : null;
        return {
          packageName: pkg.normalizedName,
          displayName: pkg.displayName,
          release: release?.packageId === pkg._id ? release : null,
        };
      }),
    );
    return {
      page: candidates,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

export const applyPluginManifestSummaryBackfillPatch = internalMutationWithTriggers({
  args: {
    releaseId: v.id("packageReleases"),
    pluginManifestSummary: v.optional(pluginManifestSummaryValidator),
    links: v.optional(
      v.object({
        homepage: v.optional(v.string()),
        privacyPolicyUrl: v.optional(v.string()),
        termsOfServiceUrl: v.optional(v.string()),
      }),
    ),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const release = await ctx.db.get(args.releaseId);
    if (!isActiveSummaryRelease(release)) return false;
    const pkg = await ctx.db.get(release.packageId);
    if (
      !pkg ||
      pkg.softDeletedAt !== undefined ||
      pkg.latestReleaseId !== release._id ||
      (pkg.family !== "code-plugin" && pkg.family !== "bundle-plugin")
    )
      return false;
    // A link-only update must merge with the live record, not overwrite concurrent edits.
    const base = args.links
      ? (release.pluginManifestSummary ?? args.pluginManifestSummary)
      : args.pluginManifestSummary;
    if (!base) return false;
    const summary = args.links
      ? { ...base, ...args.links }
      : retainPluginSummaryPresentation(base, release.pluginManifestSummary);
    if (hasSamePluginManifestSummary(release, summary)) return false;
    await ctx.db.patch(args.releaseId, { pluginManifestSummary: summary });
    // Catalog cards read the theme chip from the package's latest-version summary.
    if (!args.links && pkg.latestVersionSummary) {
      const {
        themePreview: _previous,
        themeChips: _previousChips,
        ...latestVersionSummary
      } = pkg.latestVersionSummary;
      const preview = packageThemePreviewFields(summary);
      if (
        JSON.stringify(convexToJson(_previous ?? null)) !==
          JSON.stringify(convexToJson(preview.themePreview ?? null)) ||
        JSON.stringify(convexToJson(_previousChips ?? null)) !==
          JSON.stringify(convexToJson(preview.themeChips ?? null))
      ) {
        await ctx.db.patch(pkg._id, {
          latestVersionSummary: { ...latestVersionSummary, ...preview },
        });
      }
    }
    return true;
  },
});

function createPluginManifestSummaryBackfillProgress(): Omit<
  PluginManifestSummaryBackfillResult,
  "ok" | "dryRun" | "confirmRequired"
> {
  return {
    scannedPackages: 0,
    eligibleReleases: 0,
    changedReleases: 0,
    patchedReleases: 0,
    unchangedReleases: 0,
    skippedMissingRelease: 0,
    skippedMissingManifest: 0,
    skippedBundleSummaryReadErrorReleases: 0,
    skippedSkillMarkdownReadErrorReleases: 0,
    skillMarkdownReadErrors: 0,
    samples: [],
  };
}

function isActiveSummaryRelease(
  release: Doc<"packageReleases"> | null,
): release is Doc<"packageReleases"> {
  return Boolean(
    release &&
    release.softDeletedAt === undefined &&
    release.ownerDeletedAt === undefined &&
    (release.publicationStatus === undefined || release.publicationStatus === "published"),
  );
}

async function readSummaryForBackfill(
  ctx: Pick<ActionCtx, "runAction" | "runMutation" | "runQuery" | "storage">,
  release: Doc<"packageReleases">,
  family: PluginPackageFamily,
  dryRun: boolean,
  progress: ReturnType<typeof createPluginManifestSummaryBackfillProgress>,
) {
  const manifests = await readStoredPluginManifests(ctx, family, release, true).catch(() => null);
  const pluginManifest =
    manifests?.pluginManifest ?? (manifests?.bundleFormat ? manifests.bundleManifest : undefined);
  if (!manifests || !pluginManifest) {
    progress.skippedMissingManifest += 1;
    return undefined;
  }

  progress.eligibleReleases += 1;
  const { bundleManifest: skillManifest, bundleFormat } = manifests;
  const inputs = {
    pluginManifest,
    skillManifest,
    bundleFormat,
    bundlePresentation: manifests.bundlePresentation,
  };
  const filesResult = bundleFormat
    ? await readStoredBundleSummaryFiles(ctx, release.files, {
        ...inputs,
        bundleFormat,
      }).then(
        (files) => ({ files, readErrors: 0 }),
        () => null,
      )
    : await withSkillMarkdownTextsForPluginManifestSummaryBackfill(
        ctx,
        release.files,
        pluginManifest,
      );
  if (!filesResult) {
    progress.skippedBundleSummaryReadErrorReleases++;
    return undefined;
  }
  progress.skillMarkdownReadErrors += filesResult.readErrors;
  if (filesResult.readErrors > 0) {
    progress.skippedSkillMarkdownReadErrorReleases += 1;
    return undefined;
  }
  const derived = derivePluginManifestSummary({
    ...inputs,
    compatibility: release.compatibility,
    files: filesResult.files,
  });
  // Dry runs validate background images but store nothing.
  const themes = await withThemeBackgrounds(ctx, {
    pluginManifest,
    files: release.files,
    themes: derived.themes,
    dryRun,
  });
  const summary = retainPluginSummaryPresentation(
    { ...derived, ...(themes ? { themes } : {}) },
    release.pluginManifestSummary,
  );
  return { summary, bundleFormat };
}

async function processPluginManifestSummaryBackfillCandidates(
  ctx: Pick<ActionCtx, "runAction" | "runMutation" | "runQuery" | "storage">,
  candidates: LatestPluginManifestSummaryCandidate[],
  family: PluginPackageFamily,
  dryRun: boolean,
  progress: ReturnType<typeof createPluginManifestSummaryBackfillProgress>,
  linksOnly = false,
) {
  for (const candidate of candidates) {
    progress.scannedPackages += 1;
    if (!isActiveSummaryRelease(candidate.release)) {
      progress.skippedMissingRelease += 1;
      continue;
    }

    const release = candidate.release;
    const links = linksOnly
      ? await readStoredPluginLinks(ctx, release.files).catch(() => null)
      : undefined;
    if (links === null) {
      (progress.linkReadFailures ??= []).push(candidate.packageName);
      continue;
    }
    if (links && !Object.keys(links).length) {
      progress.unchangedReleases++;
      continue;
    }
    // Never invent empty capabilities for a legacy release without a summary.
    const existing = links ? release.pluginManifestSummary : undefined;
    if (existing) progress.eligibleReleases++;
    const base = existing
      ? { summary: existing, bundleFormat: release.bundleManifestFormat }
      : await readSummaryForBackfill(ctx, release, family, dryRun, progress);
    if (!base) continue;
    const { bundleFormat } = base;
    const summary = { ...base.summary, ...links };
    if (hasSamePluginManifestSummary(candidate.release, summary)) {
      progress.unchangedReleases += 1;
      continue;
    }

    progress.changedReleases += 1;
    if (!dryRun) {
      const patched: boolean = await ctx.runMutation(
        internal.migrations.applyPluginManifestSummaryBackfillPatch,
        {
          releaseId: candidate.release._id,
          ...(!existing && { pluginManifestSummary: summary }),
          ...(links && { links }),
        },
      );
      if (patched) {
        progress.patchedReleases += 1;
        if (linksOnly) await new Promise<void>((resolve) => setTimeout(resolve, 200));
      }
    }
    if (progress.samples.length < 10) {
      progress.samples.push({
        packageName: candidate.packageName,
        displayName: candidate.displayName,
        version: candidate.release.version,
        releaseId: candidate.release._id,
        configFieldCount: summary.configFields.length,
        mcpServerCount: summary.mcpServers.length,
        bundledSkillCount: summary.bundledSkills.length,
        ...(bundleFormat && {
          bundleFormat,
          presentationFields: Object.keys(summary.presentation ?? {}).sort(),
          recommendedPromptCount: summary.recommendedPrompts?.length ?? 0,
        }),
      });
    }
  }
}

async function backfillLatestPluginManifestSummariesForFamily(
  ctx: Pick<ActionCtx, "runAction" | "runMutation" | "runQuery" | "storage">,
  family: PluginPackageFamily,
  dryRun: boolean,
  maxPackages: number,
) {
  let cursor: string | null = null;
  const progress = createPluginManifestSummaryBackfillProgress();

  while (progress.scannedPackages < maxPackages) {
    const page: LatestPluginManifestSummaryCandidatePage = await ctx.runQuery(
      internal.migrations.listLatestPluginManifestSummaryBackfillCandidates,
      {
        family,
        cursor,
        limit: Math.min(
          PLUGIN_MANIFEST_SUMMARY_BACKFILL_PAGE_SIZE,
          maxPackages - progress.scannedPackages,
        ),
      },
    );

    await processPluginManifestSummaryBackfillCandidates(ctx, page.page, family, dryRun, progress);

    if (page.isDone || progress.scannedPackages >= maxPackages) break;
    cursor = page.continueCursor;
  }

  return progress;
}

export const runPluginManifestSummaryBackfill = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
    maxPackages: v.optional(v.number()),
  },
  returns: pluginManifestSummaryBackfillResultValidator,
  handler: async (ctx, args): Promise<PluginManifestSummaryBackfillResult> => {
    const dryRun = args.dryRun !== false;
    if (!dryRun && args.confirm !== BACKFILL_PLUGIN_MANIFEST_SUMMARIES_CONFIRM) {
      throw new ConvexError(
        `Pass confirm="${BACKFILL_PLUGIN_MANIFEST_SUMMARIES_CONFIRM}" to apply.`,
      );
    }

    const maxPackages = Math.max(
      1,
      Math.min(
        PLUGIN_MANIFEST_SUMMARY_BACKFILL_MAX_PACKAGES,
        Math.floor(args.maxPackages ?? PLUGIN_MANIFEST_SUMMARY_BACKFILL_MAX_PACKAGES),
      ),
    );
    const totals: PluginManifestSummaryBackfillResult = {
      ok: true,
      dryRun,
      confirmRequired: dryRun ? BACKFILL_PLUGIN_MANIFEST_SUMMARIES_CONFIRM : undefined,
      scannedPackages: 0,
      eligibleReleases: 0,
      changedReleases: 0,
      patchedReleases: 0,
      unchangedReleases: 0,
      skippedMissingRelease: 0,
      skippedMissingManifest: 0,
      skippedBundleSummaryReadErrorReleases: 0,
      skippedSkillMarkdownReadErrorReleases: 0,
      skillMarkdownReadErrors: 0,
      samples: [],
    };

    for (const family of PLUGIN_PACKAGE_FAMILIES) {
      const result = await backfillLatestPluginManifestSummariesForFamily(
        ctx,
        family,
        dryRun,
        maxPackages - totals.scannedPackages,
      );
      totals.scannedPackages += result.scannedPackages;
      totals.eligibleReleases += result.eligibleReleases;
      totals.changedReleases += result.changedReleases;
      totals.patchedReleases += result.patchedReleases;
      totals.unchangedReleases += result.unchangedReleases;
      totals.skippedMissingRelease += result.skippedMissingRelease;
      totals.skippedMissingManifest += result.skippedMissingManifest;
      totals.skippedBundleSummaryReadErrorReleases += result.skippedBundleSummaryReadErrorReleases;
      totals.skippedSkillMarkdownReadErrorReleases += result.skippedSkillMarkdownReadErrorReleases;
      totals.skillMarkdownReadErrors += result.skillMarkdownReadErrors;
      totals.samples.push(...result.samples.slice(0, 10 - totals.samples.length));
      if (totals.scannedPackages >= maxPackages) break;
    }

    return totals;
  },
});

export const runPluginManifestSummaryBackfillPage = internalAction({
  args: {
    family: pluginPackageFamilyValidator,
    linksOnly: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    limit: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
  },
  returns: pluginManifestSummaryBackfillResultValidator.extend({
    family: pluginPackageFamilyValidator,
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const confirm = args.linksOnly
      ? BACKFILL_PLUGIN_LINKS_CONFIRM
      : BACKFILL_PLUGIN_MANIFEST_SUMMARIES_CONFIRM;
    if (!dryRun && args.confirm !== confirm)
      throw new ConvexError(`Pass confirm="${confirm}" to apply.`);

    const limit = Math.max(
      1,
      Math.min(
        args.linksOnly ? 5 : PLUGIN_MANIFEST_SUMMARY_BACKFILL_PAGE_SIZE,
        Math.floor(args.limit ?? PLUGIN_MANIFEST_SUMMARY_BACKFILL_PAGE_SIZE),
      ),
    );
    const page: LatestPluginManifestSummaryCandidatePage = await ctx.runQuery(
      internal.migrations.listLatestPluginManifestSummaryBackfillCandidates,
      {
        family: args.family,
        cursor: args.cursor ?? null,
        limit,
        ...(args.linksOnly && { linksOnly: true }),
      },
    );

    const progress = createPluginManifestSummaryBackfillProgress();

    await processPluginManifestSummaryBackfillCandidates(
      ctx,
      page.page,
      args.family,
      dryRun,
      progress,
      args.linksOnly,
    );

    return {
      ok: true as const,
      dryRun,
      confirmRequired: dryRun ? confirm : undefined,
      family: args.family,
      continueCursor: page.continueCursor,
      isDone: page.isDone,
      ...progress,
    };
  },
});

// The migrations component runs mutations, which cannot read storage blobs.
// Keep the storage step in a bounded action; operators resume from continueCursor.
const agentPluginCandidate = v.object({
  releaseId: v.id("packageReleases"),
  storageId: v.id("_storage"),
  sha256: v.string(),
});

async function agentPluginCandidateForRelease(
  ctx: Pick<QueryCtx, "db">,
  release: Doc<"packageReleases"> | null,
) {
  if (!isPublishedPackageRelease(release) || release.agentPluginSchema !== undefined) return null;
  const roots = release.files.filter(({ path }) => path === "plugin.json");
  if (roots.length !== 1 || roots[0].size > MAX_AGENT_PLUGIN_MANIFEST_BYTES) return null;
  const pkg = await ctx.db.get(release.packageId);
  if (
    !pkg ||
    pkg.softDeletedAt !== undefined ||
    (pkg.family !== "bundle-plugin" && pkg.family !== "code-plugin")
  )
    return null;
  return { releaseId: release._id, storageId: roots[0].storageId, sha256: roots[0].sha256 };
}

export const listAgentPluginBackfillCandidates = internalQuery({
  args: { cursor: v.union(v.string(), v.null()), limit: v.number() },
  returns: v.object({
    candidates: v.array(agentPluginCandidate),
    scanned: v.number(),
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, { cursor, limit }) => {
    // Leave room for parent lookups (up to 1 MiB each) in the same read budget.
    const page = await ctx.db
      .query("packageReleases")
      .withIndex("by_active_created", (q) => q.eq("softDeletedAt", undefined))
      .paginate({
        cursor,
        numItems: Math.max(1, Math.min(10, Math.floor(limit))),
        maximumBytesRead: 4 * 1024 * 1024,
      });
    const candidates = await Promise.all(
      page.page.map((release) => agentPluginCandidateForRelease(ctx, release)),
    );
    return {
      candidates: candidates.filter((candidate) => candidate !== null),
      scanned: page.page.length,
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});

export const applyAgentPluginBackfillPatch = internalMutationWithTriggers({
  args: { ...agentPluginCandidate.fields, agentPluginSchema: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const current = await agentPluginCandidateForRelease(ctx, await ctx.db.get(args.releaseId));
    if (!current || current.storageId !== args.storageId || current.sha256 !== args.sha256)
      return false;
    await ctx.db.patch(args.releaseId, { agentPluginSchema: args.agentPluginSchema });
    return true;
  },
});

const agentPluginBackfillResult = v.object({
  dryRun: v.boolean(),
  scanned: v.number(),
  candidates: v.number(),
  invalid: v.number(),
  missingOrMismatched: v.number(),
  matched: v.number(),
  patched: v.number(),
  continueCursor: v.string(),
  isDone: v.boolean(),
});

export const runAgentPluginBackfillPage = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
    cursor: v.optional(v.union(v.string(), v.null())),
    limit: v.optional(v.number()),
  },
  returns: agentPluginBackfillResult,
  handler: async (ctx, args): Promise<Infer<typeof agentPluginBackfillResult>> => {
    const dryRun = args.dryRun !== false;
    if (!dryRun && args.confirm !== "backfill-agent-plugins") {
      throw new ConvexError('Pass confirm="backfill-agent-plugins" to apply.');
    }
    const page = await ctx.runQuery(internal.migrations.listAgentPluginBackfillCandidates, {
      cursor: args.cursor ?? null,
      limit: args.limit ?? 10,
    });
    let invalid = 0;
    let missingOrMismatched = 0;
    let matched = 0;
    let patched = 0;
    for (const candidate of page.candidates) {
      const blob = await ctx.storage.get(candidate.storageId);
      const bytes =
        blob && blob.size <= MAX_AGENT_PLUGIN_MANIFEST_BYTES
          ? new Uint8Array(await blob.arrayBuffer())
          : null;
      if (!bytes || (await sha256Hex(bytes)) !== candidate.sha256) {
        missingOrMismatched++;
        continue;
      }
      const manifest = parseAgentPluginManifest(bytes);
      if (!manifest) {
        invalid++;
        continue;
      }
      matched++;
      if (
        !dryRun &&
        (await ctx.runMutation(internal.migrations.applyAgentPluginBackfillPatch, {
          ...candidate,
          agentPluginSchema: manifest.$schema,
        }))
      )
        patched++;
    }
    return {
      dryRun,
      scanned: page.scanned,
      candidates: page.candidates.length,
      invalid,
      missingOrMismatched,
      matched,
      patched,
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});

export const run = migrations.runner();

type SkillHourlyStatsBackfillRunResult = {
  ok: true;
  dryRun: boolean;
  confirmRequired?: string;
  liveStartedAt: number;
  eventBackfillThroughCreationTime: number;
  backfillCompletedAt?: number;
};

export const runSkillHourlyStatsBackfill: ReturnType<typeof internalAction> = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<SkillHourlyStatsBackfillRunResult> => {
    const dryRun = args.dryRun !== false;
    if (!dryRun && args.confirm !== APPLY_SKILL_HOURLY_STATS_BACKFILL_CONFIRM) {
      throw new ConvexError(
        `Pass confirm="${APPLY_SKILL_HOURLY_STATS_BACKFILL_CONFIRM}" to apply.`,
      );
    }

    const initialized: Doc<"skillHourlyStatStates"> = await ctx.runMutation(
      internal.skillHourlyStats.initializeInternal,
      {},
    );
    if (dryRun) {
      for (const fn of [
        "migrations:backfillSkillHourlyStatsFromEvents",
        "migrations:backfillSkillHourlyStatsFromStars",
      ]) {
        await ctx.runMutation(internal.migrations.run, {
          fn,
          dryRun: true,
          reset: true,
        });
      }
    } else {
      await runToCompletion(
        ctx,
        components.migrations,
        internal.migrations.backfillSkillHourlyStatsFromEvents,
      );
      await runToCompletion(
        ctx,
        components.migrations,
        internal.migrations.backfillSkillHourlyStatsFromStars,
      );
      await ctx.runMutation(internal.skillHourlyStats.markBackfillCompletedInternal, {});
    }
    const state: Doc<"skillHourlyStatStates"> | null = await ctx.runQuery(
      internal.skillHourlyStats.getStateInternal,
      {},
    );

    return {
      ok: true as const,
      dryRun,
      confirmRequired: dryRun ? APPLY_SKILL_HOURLY_STATS_BACKFILL_CONFIRM : undefined,
      liveStartedAt: initialized.liveStartedAt,
      eventBackfillThroughCreationTime: initialized.eventBackfillThroughCreationTime,
      backfillCompletedAt: state?.backfillCompletedAt,
    };
  },
});

export const runSuspiciousPublishAttemptRecovery: ReturnType<typeof internalAction> =
  internalAction({
    args: {
      dryRun: v.optional(v.boolean()),
      confirm: v.optional(v.string()),
    },
    handler: async (
      ctx,
      args,
    ): Promise<{
      ok: true;
      dryRun: boolean;
      confirmRequired?: string;
      before: SuspiciousPublishAttemptRecoveryPreview;
      after: SuspiciousPublishAttemptRecoveryPreview;
    }> => {
      const dryRun = args.dryRun !== false;
      if (!dryRun && args.confirm !== RECOVER_SUSPICIOUS_PUBLISH_ATTEMPTS_CONFIRM) {
        throw new ConvexError(
          `Pass confirm="${RECOVER_SUSPICIOUS_PUBLISH_ATTEMPTS_CONFIRM}" to apply.`,
        );
      }
      const before: SuspiciousPublishAttemptRecoveryPreview = await ctx.runQuery(
        internal.migrations.previewSuspiciousPublishAttemptRecoveryInternal,
        {},
      );
      if (dryRun) {
        await ctx.runMutation(internal.migrations.run, {
          fn: "migrations:recoverSuspiciousBlockedPublishAttempts",
          dryRun: true,
          reset: true,
        });
      } else {
        await runToCompletion(
          ctx,
          components.migrations,
          internal.migrations.recoverSuspiciousBlockedPublishAttempts,
          { cursor: null, batchSize: 200 },
        );
      }
      const after: SuspiciousPublishAttemptRecoveryPreview = dryRun
        ? before
        : await ctx.runQuery(
            internal.migrations.previewSuspiciousPublishAttemptRecoveryInternal,
            {},
          );
      return {
        ok: true as const,
        dryRun,
        confirmRequired: dryRun ? RECOVER_SUSPICIOUS_PUBLISH_ATTEMPTS_CONFIRM : undefined,
        before,
        after,
      };
    },
  });

export const runCatalogMetadataCanonicalization = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
  },
  returns: v.object({
    ok: v.literal(true),
    dryRun: v.boolean(),
    confirmRequired: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    if (!dryRun && args.confirm !== CANONICALIZE_CATALOG_METADATA_CONFIRM) {
      throw new ConvexError(`Pass confirm="${CANONICALIZE_CATALOG_METADATA_CONFIRM}" to apply.`);
    }
    if (dryRun) {
      for (const fn of [
        "migrations:canonicalizeSkillCatalogMetadata",
        "migrations:canonicalizePackageCatalogMetadata",
      ]) {
        await ctx.runMutation(internal.migrations.run, {
          fn,
          dryRun: true,
          reset: true,
        });
      }
    } else {
      await runToCompletion(
        ctx,
        components.migrations,
        internal.migrations.canonicalizeSkillCatalogMetadata,
      );
      await runToCompletion(
        ctx,
        components.migrations,
        internal.migrations.canonicalizePackageCatalogMetadata,
      );
    }
    return {
      ok: true as const,
      dryRun,
      confirmRequired: dryRun ? CANONICALIZE_CATALOG_METADATA_CONFIRM : undefined,
    };
  },
});

export const runSkillInstallBackfill = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
  },
  returns: v.object({
    ok: v.literal(true),
    dryRun: v.boolean(),
    confirmRequired: v.optional(v.string()),
    model: v.object({
      cleanWindowStartDay: v.number(),
      cleanWindowEndDay: v.number(),
      globalCleanDownloads: v.number(),
      globalCleanInstalls: v.number(),
      priorDownloads: v.number(),
      minimumCleanDownloads: v.number(),
      maxSmoothedRate: v.number(),
    }),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    if (!dryRun && args.confirm !== APPLY_SKILL_INSTALL_BACKFILL_CONFIRM) {
      throw new ConvexError(`Pass confirm="${APPLY_SKILL_INSTALL_BACKFILL_CONFIRM}" to apply.`);
    }
    if (dryRun) {
      await ctx.runMutation(internal.migrations.run, {
        fn: "migrations:backfillSkillInstallEstimates",
        dryRun: true,
        reset: true,
      });
    } else {
      await runToCompletion(
        ctx,
        components.migrations,
        internal.migrations.backfillSkillInstallEstimates,
      );
    }
    return {
      ok: true as const,
      dryRun,
      confirmRequired: dryRun ? APPLY_SKILL_INSTALL_BACKFILL_CONFIRM : undefined,
      model: {
        cleanWindowStartDay: INSTALL_BACKFILL_CLEAN_WINDOW.startDay,
        cleanWindowEndDay: INSTALL_BACKFILL_CLEAN_WINDOW.endDay,
        ...INSTALL_BACKFILL_DEFAULTS,
      },
    };
  },
});

export const runNvidiaGitHubDownloadBackfill = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
    previewLimit: v.optional(v.number()),
  },
  returns: v.object({
    ok: v.literal(true),
    dryRun: v.boolean(),
    confirmRequired: v.optional(v.string()),
    preview: nvidiaGitHubDownloadBackfillPreviewValidator,
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    if (!dryRun && args.confirm !== APPLY_NVIDIA_GITHUB_DOWNLOAD_BACKFILL_CONFIRM) {
      throw new ConvexError(
        `Pass confirm="${APPLY_NVIDIA_GITHUB_DOWNLOAD_BACKFILL_CONFIRM}" to apply.`,
      );
    }
    if (dryRun) {
      await ctx.runMutation(internal.migrations.run, {
        fn: "migrations:backfillNvidiaGitHubDownloadCounts",
        dryRun: true,
        reset: true,
      });
    } else {
      await runToCompletion(
        ctx,
        components.migrations,
        internal.migrations.backfillNvidiaGitHubDownloadCounts,
      );
    }
    const preview: typeof nvidiaGitHubDownloadBackfillPreviewValidator.type = await ctx.runQuery(
      internal.migrations.previewNvidiaGitHubDownloadBackfillInternal,
      { limit: args.previewLimit ?? 20 },
    );
    return {
      ok: true as const,
      dryRun,
      confirmRequired: dryRun ? APPLY_NVIDIA_GITHUB_DOWNLOAD_BACKFILL_CONFIRM : undefined,
      preview,
    };
  },
});

export const runSkillManualOverrideCleanup: ReturnType<typeof internalAction> = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{
    ok: true;
    dryRun: boolean;
    confirmRequired?: string;
    before?: SkillManualOverrideCleanupPreview;
    after?: SkillManualOverrideCleanupPreview;
  }> => {
    const dryRun = args.dryRun !== false;
    if (!dryRun && args.confirm !== REMOVE_SKILL_MANUAL_OVERRIDES_CONFIRM) {
      throw new ConvexError(`Pass confirm="${REMOVE_SKILL_MANUAL_OVERRIDES_CONFIRM}" to apply.`);
    }

    if (!dryRun) {
      await runToCompletion(
        ctx,
        components.migrations,
        internal.migrations.removeSkillManualOverrides,
      );
      return { ok: true as const, dryRun: false };
    }

    const before = await previewSkillManualOverrideCleanup(ctx);

    return {
      ok: true as const,
      dryRun: true,
      confirmRequired: REMOVE_SKILL_MANUAL_OVERRIDES_CONFIRM,
      before,
      after: before,
    };
  },
});
