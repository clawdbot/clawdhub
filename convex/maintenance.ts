import { isTemplateCategorySlug } from "clawhub-schema/catalogMetadata";
import { ConvexError, type Infer, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  syncPackageSearchDigestForPackageId,
} from "./functions";
import { assertRole, requireUserFromAction } from "./lib/access";
import { assertFeaturedCapacity } from "./lib/featuredPolicy";
import { resolvePackageIcon } from "./lib/packageIcons";
import { hasNoPublishedPackageVersions } from "./lib/packageReleaseVisibility";
import { extractPackageDigestFields } from "./lib/packageSearchDigestProjection";
import { consolidationArgs, consolidateListings } from "./lib/pluginConsolidation";
import { retryFailedPublishAttemptChecks } from "./lib/publishAttemptOperationalRecovery";
import { ACTIVE_PUBLISH_ATTEMPT_STATUSES } from "./lib/publishAttemptState";
import {
  derivePersonalPublisherHandle,
  ensurePersonalPublisherForUser,
  getOwnerPublisher,
  getPersonalPublisherForUser,
  getPublisherByHandle,
  getUserByHandleOrPersonalPublisher,
  isPublisherActive,
} from "./lib/publishers";
import { recomputePublisherStats } from "./lib/publisherStats";
import { getRuntimeRolloutCapabilities } from "./lib/rolloutCapabilities";
import { buildSkillSummaryBackfillPatch, type ParsedSkillData } from "./lib/skillBackfill";
import { isSkillCardPath } from "./lib/skillCards";
import {
  NVIDIA_SKILL_EVALUATION_CONFIG,
  NVIDIA_SKILL_EVALUATION_CONFIG_KEY,
} from "./lib/skillEvaluationConfig";
import { isHostedSkillPresentationIconPath } from "./lib/skillPresentation";
import {
  computeQualitySignals,
  evaluateQuality,
  getTrustTier,
  type TrustTier,
} from "./lib/skillQuality";
import { qualitySummaryValidator } from "./lib/skillQualityContract";
import { hashSkillFiles } from "./lib/skills/fileHash";
import { getFrontmatterValue } from "./lib/skills/frontmatterValue";
import { computeIsSuspicious } from "./lib/skillSafety";
import { getFirstSearchToken, getMirrorFirstSearchToken } from "./lib/skillSearchDigestProjection";
import { skillsShMirrorGithubPublicationValidator } from "./lib/skillsShMirrorContract";
import {
  getSkillsShMirrorCooldownDays,
  isSkillsShMirrorGithubPublicationValid,
} from "./lib/skillsShMirrorCooldown";
import {
  buildSkillsShCanonicalGitHubRepo,
  getSkillsShMirrorScanTarget,
  isCurrentSkillsShMirrorScan,
} from "./lib/skillsShMirrorPublic";
import { readSkillsShMirrorScanAssessment } from "./lib/skillsShMirrorScan";
import { skillsShMirrorMaturedPublicationPatch } from "./lib/skillsShPublicVisibility";
import { getSkillsShSecurityHold } from "./lib/skillsShSecurityHold";
import { readCanonicalStat } from "./lib/skillStats";
import { generateSkillSummary } from "./lib/skillSummary";
import {
  applyArtwork,
  artworkApproval,
  checkArtworkFile,
  lastArtworkReceipt,
  listArtworkPackages,
  readArtworkPage,
  repairArtwork,
  rollbackArtwork,
} from "./lib/templateArtworkBackfill";
import {
  planTemplateCategoryBackfill,
  TEMPLATE_CATEGORY_BACKFILL,
  TEMPLATE_CATEGORY_BACKFILL_VERSION,
  type TemplateCategoryBackfillEntry,
} from "./lib/templateCategoryBackfill";
import { readStoredPluginManifests } from "./pluginCategoryRefresh";
import { requestSkillEvaluationDispatch } from "./skillEvaluationDispatch";
import { scheduleSkillsShMirrorMaturity } from "./skillsShMirrorVisibility";

const DEFAULT_BATCH_SIZE = 50;
const MAX_BATCH_SIZE = 200;
const DEFAULT_MAX_BATCHES = 20;
const MAX_MAX_BATCHES = 200;

// Reassess retained receipts and refresh publication evidence for exact pins.
// The caller owns the bounded manifest and resumes by digest ID.
export const refreshSkillsShMirrorGithubPublicationInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    confirm: v.string(),
    dryRun: v.optional(v.boolean()),
    entries: v.array(
      v.union(
        v.object({
          digestId: v.id("skillsShMirrorDigests"),
          externalId: v.string(),
          commit: v.string(),
          sourceContentHash: v.string(),
          githubContentHash: v.string(),
          requestId: v.id("skillScanRequests"),
          jobId: v.id("securityScanJobs"),
          publication: v.optional(skillsShMirrorGithubPublicationValidator),
          review: v.optional(
            v.object({
              state: v.union(v.literal("hold"), v.literal("approve")),
              reason: v.string(),
            }),
          ),
        }),
        v.object({
          digestId: v.id("skillsShMirrorDigests"),
          externalId: v.string(),
          repo: v.string(),
          path: v.string(),
          commit: v.union(v.string(), v.null()),
          sourceContentHash: v.union(v.string(), v.null()),
          review: v.object({ state: v.literal("hold"), reason: v.string() }),
        }),
      ),
    ),
  },
  handler: async (ctx, args) => {
    const { environment, skillsSh } = getRuntimeRolloutCapabilities();
    if (
      !skillsSh.runtimeEnabled ||
      !["local", "test", "production"].includes(environment) ||
      args.confirm !== `refresh-skills-sh-github-publication-${environment}`
    ) {
      throw new ConvexError("Invalid skills.sh publication refresh confirmation");
    }
    if (
      !args.entries.length ||
      args.entries.length > 32 ||
      new Set(args.entries.map((entry) => entry.digestId)).size !== args.entries.length
    ) {
      throw new ConvexError("Select 1–32 unique skills.sh digests");
    }
    const [actor, catalog, mirror] = await Promise.all([
      ctx.db.get(args.actorUserId),
      ctx.db
        .query("skillsShCatalogControls")
        .withIndex("by_key", (q) => q.eq("key", "global"))
        .unique(),
      ctx.db
        .query("skillsShMirrorControls")
        .withIndex("by_key", (q) => q.eq("key", "global"))
        .unique(),
    ]);
    if (!actor || actor.deletedAt !== undefined || actor.deactivatedAt !== undefined) {
      throw new ConvexError("Active admin actor is required");
    }
    assertRole(actor, ["admin"]);
    if (
      catalog?.mirrorPublicVisibilityEnabled === true ||
      !mirror ||
      mirror.enabled ||
      !mirror.paused ||
      mirror.activationLockToken
    ) {
      throw new ConvexError(
        "Publication refresh requires paused ingestion and a closed public gate",
      );
    }
    const dryRun = args.dryRun !== false;
    const now = Date.now();
    const cooldownDays = getSkillsShMirrorCooldownDays(environment);
    const changed: Array<{
      digestId: Id<"skillsShMirrorDigests">;
      eligible: boolean;
      status: NonNullable<Doc<"skillsShMirrorDigests">["scan"]>["status"] | "unscanned";
      externalId: string;
      repo: string;
      path: string;
      commit: string | null;
      requestId?: Id<"skillScanRequests">;
      jobId?: Id<"securityScanJobs">;
      sourceContentHash: string | null;
      githubContentHash?: string;
      review?: { state: "hold" | "approve"; reason: string };
    }> = [];
    const unchanged: Array<Id<"skillsShMirrorDigests">> = [];
    const rejected: Array<{ digestId: Id<"skillsShMirrorDigests">; reason: string }> = [];
    for (const entry of args.entries) {
      const digest = await ctx.db.get(entry.digestId);
      if (
        !digest ||
        digest.externalId !== entry.externalId ||
        (digest.githubCommit ?? null) !== entry.commit ||
        (digest.sourceContentHash ?? null) !== entry.sourceContentHash
      ) {
        rejected.push({ digestId: entry.digestId, reason: "pin-or-receipt-changed" });
        continue;
      }
      const review = entry.review;
      if (review && (!review.reason.trim() || review.reason.length > 500)) {
        rejected.push({ digestId: entry.digestId, reason: "review-reason-required" });
        continue;
      }
      // A native alias may be live before the mirror has any scan receipt.
      if ("repo" in entry) {
        if (
          buildSkillsShCanonicalGitHubRepo(digest) !== entry.repo ||
          digest.githubPath !== entry.path ||
          digest.securityHold === "leaderboardcoup" ||
          getSkillsShSecurityHold(digest)
        ) {
          rejected.push({ digestId: entry.digestId, reason: "pin-or-receipt-changed" });
          continue;
        }
        if (
          digest.securityHold === "manual-review" &&
          !digest.reviewedScan &&
          !digest.publicVisible &&
          !digest.installable &&
          digest.versionCooldownDueAt === undefined
        ) {
          unchanged.push(entry.digestId);
          continue;
        }
        const scan = isCurrentSkillsShMirrorScan(digest) ? digest.scan : undefined;
        changed.push({
          digestId: digest._id,
          eligible: false,
          status: scan?.status ?? "unscanned",
          externalId: digest.externalId,
          repo: entry.repo,
          path: entry.path,
          commit: entry.commit,
          sourceContentHash: entry.sourceContentHash,
          ...(scan
            ? {
                requestId: scan.requestId,
                ...(scan.jobId ? { jobId: scan.jobId } : {}),
                githubContentHash: scan.githubContentHash,
              }
            : {}),
          review: entry.review,
        });
        if (!dryRun) {
          await ctx.db.patch(digest._id, {
            securityHold: "manual-review",
            reviewedScan: undefined,
            publicVisible: false,
            installable: false,
            versionCooldownDueAt: undefined,
            updatedAt: now,
          });
        }
        continue;
      }
      const promotedReview =
        digest.claimStatus === "promoted" &&
        (digest.securityHold === "manual-review" || review?.state === "hold");
      const target =
        review?.state === "hold" && digest.securityHold !== "leaderboardcoup"
          ? { ...digest, securityHold: "manual-review" as const }
          : digest;
      if (
        digest.scan?.requestId !== entry.requestId ||
        digest.scan.jobId !== entry.jobId ||
        digest.scan.githubContentHash !== entry.githubContentHash ||
        digest.scan.kind !== "clawscan" ||
        (!Number.isFinite(digest.scan.completedAt) && review?.state !== "hold") ||
        digest.scan.displayName !== digest.displayName ||
        digest.scan.summary !== digest.searchSummary ||
        (!digest.active && !promotedReview) ||
        (digest.claimStatus !== undefined &&
          (digest.claimStatus !== "pending" || digest.claimAttempt !== 1) &&
          !promotedReview) ||
        !getSkillsShMirrorScanTarget(target) ||
        !isCurrentSkillsShMirrorScan(digest)
      ) {
        rejected.push({ digestId: entry.digestId, reason: "pin-or-receipt-changed" });
        continue;
      }
      if (
        entry.publication &&
        !isSkillsShMirrorGithubPublicationValid(digest, entry.publication, now)
      ) {
        rejected.push({ digestId: entry.digestId, reason: "publication-does-not-match-pin" });
        continue;
      }
      const assessment = await readSkillsShMirrorScanAssessment(ctx, digest);
      if (!assessment && review?.state !== "hold") {
        rejected.push({ digestId: entry.digestId, reason: "scan-report-unavailable" });
        continue;
      }
      if (
        review?.state === "approve" &&
        (digest.securityHold !== "manual-review" || assessment?.status !== "clean")
      ) {
        rejected.push({ digestId: entry.digestId, reason: "review-requires-held-clean-scan" });
        continue;
      }
      const scan = assessment ? { ...digest.scan, ...assessment } : digest.scan;
      const securityHold = review?.state === "hold" ? "manual-review" : digest.securityHold;
      const reviewedScan =
        review?.state === "approve"
          ? {
              requestId: entry.requestId,
              jobId: entry.jobId,
              githubContentHash: entry.githubContentHash,
            }
          : review?.state === "hold"
            ? undefined
            : digest.reviewedScan;
      const old = digest.githubPublication;
      const keep =
        !entry.publication ||
        (old &&
          isSkillsShMirrorGithubPublicationValid(digest, old, now) &&
          old.knownPublicAt <= entry.publication.knownPublicAt);
      const githubPublication = keep ? old : entry.publication;
      const patch = skillsShMirrorMaturedPublicationPatch(
        { ...digest, scan, securityHold, reviewedScan, githubPublication },
        now,
        cooldownDays,
      );
      if (
        keep &&
        (!assessment || digest.scan.checks) &&
        digest.scan.status === scan.status &&
        securityHold === digest.securityHold &&
        reviewedScan?.requestId === digest.reviewedScan?.requestId &&
        reviewedScan?.jobId === digest.reviewedScan?.jobId &&
        reviewedScan?.githubContentHash === digest.reviewedScan?.githubContentHash &&
        patch.versionCooldownSatisfiedAt === undefined &&
        patch.versionCooldownDueAt === digest.versionCooldownDueAt &&
        patch.publicVisible === digest.publicVisible &&
        patch.installable === digest.installable
      ) {
        unchanged.push(entry.digestId);
        continue;
      }
      changed.push({
        digestId: entry.digestId,
        eligible: patch.publicVisible,
        status: scan.status,
        externalId: entry.externalId,
        repo: scan.repo,
        path: scan.path,
        commit: entry.commit,
        requestId: entry.requestId,
        jobId: entry.jobId,
        sourceContentHash: entry.sourceContentHash,
        githubContentHash: entry.githubContentHash,
        ...(review ? { review } : {}),
      });
      if (!dryRun) {
        await scheduleSkillsShMirrorMaturity(ctx, digest, patch.versionCooldownDueAt);
        await ctx.db.patch(digest._id, {
          ...patch,
          scan,
          securityHold,
          reviewedScan,
          githubPublication,
          updatedAt: now,
        });
      }
    }
    if (!dryRun && changed.length) {
      await ctx.db.insert("auditLogs", {
        actorUserId: actor._id,
        action: "maintenance.skills-sh.publication.refresh",
        targetType: "skillsShMirrorDigests",
        targetId: changed[0]!.digestId,
        metadata: { changed },
        createdAt: now,
      });
    }
    return { dryRun, changed, unchanged, rejected };
  },
});

// Operator-only removal of one unwanted redirect left by a same-owner merge.
// The merged parent and its retained uploads must remain hidden and untouched.
export const removeMergedSkillSlugAliasInternal = internalMutation({
  args: {
    aliasId: v.id("skillSlugAliases"),
    sourceSkillId: v.id("skills"),
    targetSkillId: v.id("skills"),
    expectedSlug: v.string(),
    expectedOwnerUserId: v.id("users"),
    expectedOwnerPublisherId: v.optional(v.id("publishers")),
    expectedUpdatedAt: v.number(),
    actorUserId: v.id("users"),
    reason: v.string(),
    dryRun: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const actor = await ctx.db.get(args.actorUserId);
    if (!actor || actor.deletedAt !== undefined || actor.deactivatedAt !== undefined) {
      throw new ConvexError("Active admin actor is required");
    }
    assertRole(actor, ["admin"]);
    const reason = args.reason.trim();
    if (!reason || reason.length > 500 || !Number.isFinite(args.expectedUpdatedAt)) {
      throw new ConvexError("Supply a 1–500 character reason and the observed update time");
    }
    const dryRun = args.dryRun !== false;
    const rejected = (code: string) => ({ eligible: false, removed: false, dryRun, reason: code });
    const alias = await ctx.db.get(args.aliasId);
    if (!alias) return rejected("alias-not-found");
    if (
      alias.updatedAt !== args.expectedUpdatedAt ||
      alias.slug !== args.expectedSlug ||
      alias.skillId !== args.targetSkillId ||
      alias.ownerUserId !== args.expectedOwnerUserId ||
      alias.ownerPublisherId !== args.expectedOwnerPublisherId
    ) {
      return rejected("alias-changed");
    }
    const source = await ctx.db.get(args.sourceSkillId);
    const target = await ctx.db.get(args.targetSkillId);
    const sameOwner = (skill: Doc<"skills">) =>
      skill.ownerUserId === alias.ownerUserId && skill.ownerPublisherId === alias.ownerPublisherId;
    if (
      !source ||
      !target ||
      source._id === target._id ||
      source.slug !== alias.slug ||
      target.slug === alias.slug ||
      !sameOwner(source) ||
      !sameOwner(target) ||
      source.softDeletedAt === undefined ||
      source.moderationStatus !== "hidden" ||
      source.moderationReason !== "owner.merged" ||
      source.canonicalSkillId !== target._id ||
      source.forkOf?.skillId !== target._id ||
      source.forkOf.kind !== "duplicate" ||
      target.softDeletedAt !== undefined ||
      target.moderationStatus !== "active"
    ) {
      return rejected("merge-lineage-changed");
    }
    const owner = await ctx.db.get(alias.ownerUserId);
    const publisher = alias.ownerPublisherId ? await ctx.db.get(alias.ownerPublisherId) : null;
    if (
      !owner ||
      owner.deletedAt !== undefined ||
      owner.deactivatedAt !== undefined ||
      (alias.ownerPublisherId !== undefined && !isPublisherActive(publisher))
    ) {
      return rejected("owner-unavailable");
    }
    const aliases = alias.ownerPublisherId
      ? await ctx.db
          .query("skillSlugAliases")
          .withIndex("by_owner_publisher_slug", (q) =>
            q.eq("ownerPublisherId", alias.ownerPublisherId).eq("slug", alias.slug),
          )
          .take(2)
      : await ctx.db
          .query("skillSlugAliases")
          .withIndex("by_owner_slug", (q) =>
            q.eq("ownerUserId", alias.ownerUserId).eq("slug", alias.slug),
          )
          .take(2);
    if (aliases.length !== 1 || aliases[0]?._id !== alias._id) {
      return rejected("alias-scope-ambiguous");
    }
    if (!dryRun) {
      await ctx.db.delete(alias._id);
      await ctx.db.insert("auditLogs", {
        actorUserId: actor._id,
        action: "maintenance.skill.alias.remove",
        targetType: "skillSlugAlias",
        targetId: alias._id,
        metadata: { reason, alias, sourceSkillId: source._id },
        createdAt: Date.now(),
      });
    }
    return { eligible: true, removed: !dryRun, dryRun, aliasId: alias._id };
  },
});

export const retryFailedPublishAttemptChecksInternal = internalMutation({
  args: {
    attemptId: v.id("publishAttempts"),
    expectedArtifactFingerprint: v.string(),
    expectedUpdatedAt: v.number(),
    reason: v.string(),
    requiredScannerSource: v.optional(v.string()),
    dryRun: v.optional(v.boolean()),
  },
  handler: retryFailedPublishAttemptChecks,
});

export const prioritizeQueuedSkillEvaluationsInternal = internalMutation({
  args: {
    runs: v.array(v.object({ runId: v.id("skillEvaluationRuns"), expectedAttempts: v.number() })),
    dryRun: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    if (
      args.runs.length < 1 ||
      args.runs.length > 20 ||
      new Set(args.runs.map((run) => run.runId)).size !== args.runs.length ||
      args.runs.some(
        (run) => !Number.isSafeInteger(run.expectedAttempts) || run.expectedAttempts < 0,
      )
    ) {
      throw new ConvexError("Select 1–20 unique runs with nonnegative integer attempt counts");
    }
    const now = Date.now();
    const selected: Array<Doc<"skillEvaluationRuns">> = [];
    const rejected: Array<{ runId: Id<"skillEvaluationRuns">; reason: string }> = [];
    for (const expected of args.runs) {
      const run = await ctx.db.get(expected.runId);
      let reason: string | undefined;
      if (!run || run.status !== "queued") reason = "not-queued";
      else if (run.source !== "backfill") reason = "not-backfill";
      else if (
        run.configKey !== NVIDIA_SKILL_EVALUATION_CONFIG_KEY ||
        run.sourceRepo !== NVIDIA_SKILL_EVALUATION_CONFIG.sourceRepo
      )
        reason = "configuration-changed";
      else if (run.attempts !== expected.expectedAttempts) reason = "attempts-changed";
      else if (run.nextRunAt > now) reason = "retry-not-due";
      else {
        const skill = await ctx.db.get(run.skillId);
        const source = skill?.githubSourceId ? await ctx.db.get(skill.githubSourceId) : null;
        const repo = (skill?.githubCurrentRepo ?? source?.repo)?.trim().toLowerCase();
        if (
          !skill ||
          skill.softDeletedAt ||
          skill.moderationStatus === "removed" ||
          skill.githubCurrentStatus !== "present" ||
          skill.githubCurrentContentHash !== run.contentHash ||
          repo !== run.sourceRepo
        )
          reason = "stale-version";
      }
      if (reason) rejected.push({ runId: expected.runId, reason });
      else if (run) selected.push(run);
    }
    // Validate the whole selection before writing; a concurrent claim or retry
    // must not turn a reviewed batch into a partial priority change.
    if (rejected.length) return { eligible: false, prioritized: 0, rejected, changes: [] };
    const changes = selected
      .filter((run) => run.nextRunAt !== 0)
      .map((run) => ({
        runId: run._id,
        sourcePath: run.sourcePath,
        attempts: run.attempts,
        previousNextRunAt: run.nextRunAt,
        nextRunAt: 0,
      }));
    if (args.dryRun !== false) return { eligible: true, prioritized: 0, rejected, changes };
    for (const change of changes) {
      // Priority only: retain status, attempt/error history, and evaluation inputs.
      await ctx.db.patch(change.runId, { nextRunAt: 0, updatedAt: now });
    }
    if (changes.length) await requestSkillEvaluationDispatch(ctx);
    return { eligible: true, prioritized: changes.length, rejected, changes };
  },
});

export const retryFailedSkillEvaluationInternal = internalMutation({
  args: {
    runId: v.id("skillEvaluationRuns"),
    expectedAttempts: v.number(),
    dryRun: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    const rejected = (reason: string) => ({ eligible: false, requeued: false, reason });
    if (!run || run.status !== "failed") return rejected("not-failed");
    if (run.configKey !== NVIDIA_SKILL_EVALUATION_CONFIG_KEY)
      return rejected("configuration-changed");
    if (run.attempts !== args.expectedAttempts) return rejected("attempts-changed");
    const skill = await ctx.db.get(run.skillId);
    const source = skill?.githubSourceId ? await ctx.db.get(skill.githubSourceId) : null;
    const repo = (skill?.githubCurrentRepo ?? source?.repo)?.trim().toLowerCase();
    if (
      !skill ||
      skill.softDeletedAt ||
      skill.moderationStatus === "removed" ||
      skill.githubCurrentStatus !== "present" ||
      skill.githubCurrentContentHash !== run.contentHash ||
      repo !== run.sourceRepo
    )
      return rejected("stale-version");
    if (args.dryRun !== false) return { eligible: true, requeued: false, attempts: run.attempts };
    const now = Date.now();
    // Preserve attempts and lastError: an operator retry must not erase history
    // or grant a fresh automatic retry budget after an infrastructure repair.
    await ctx.db.patch(run._id, {
      status: "queued",
      nextRunAt: now,
      completedAt: undefined,
      leaseToken: undefined,
      leaseExpiresAt: undefined,
      workerId: undefined,
      startedAt: undefined,
      updatedAt: now,
    });
    await requestSkillEvaluationDispatch(ctx);
    return { eligible: true, requeued: true, attempts: run.attempts };
  },
});

export const checkTemplateArtworkFileInternal = internalQuery({
  args: { storageId: v.id("_storage"), size: v.number(), sha256: v.string() },
  handler: checkArtworkFile,
});
const artworkCursor = v.optional(v.union(v.string(), v.null()));
export const listTemplateArtworkPackagesInternal = internalQuery({
  args: { cursor: artworkCursor },
  handler: listArtworkPackages,
});
export const readTemplateArtworkPageInternal = internalQuery({
  args: { packageId: v.id("packages"), cursor: artworkCursor },
  handler: readArtworkPage,
});
export const applyTemplateArtworkInternal = internalMutation({
  args: { packageId: v.id("packages"), approval: artworkApproval },
  handler: applyArtwork,
});
export const repairTemplateArtworkInternal = internalAction({
  args: {
    packageId: v.id("packages"),
    cursor: artworkCursor,
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
    approval: v.optional(artworkApproval),
  },
  handler: repairArtwork,
});
export const rollbackTemplateArtworkInternal = internalMutation({
  args: {
    receiptId: v.id("auditLogs"),
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
  },
  handler: rollbackArtwork,
});
export const getTemplateArtworkReceiptInternal = internalQuery({
  args: { releaseId: v.id("packageReleases") },
  handler: lastArtworkReceipt,
});

type PluginIconCandidate = {
  packageId: Id<"packages">;
  name: string;
  ownerPublisherId?: Id<"publishers">;
  release: Doc<"packageReleases">;
  icon?: string;
  trustedSource: boolean;
};

function hasExistingBundleArtwork(pkg: Doc<"packages">, release: Doc<"packageReleases">) {
  // Bundle backfills cannot distinguish a previous publisher choice from an inferred icon.
  return (
    pkg.family === "bundle-plugin" &&
    [
      pkg.icon,
      pkg.latestVersionSummary?.icon,
      release.icon,
      release.pluginManifestSummary?.icon,
    ].some((value) => value !== undefined)
  );
}

export const listPluginIconRepairCandidatesInternal = internalQuery({
  args: {
    family: v.union(v.literal("code-plugin"), v.literal("bundle-plugin")),
    cursor: v.union(v.string(), v.null()),
    limit: v.number(),
  },
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("packages")
      .withIndex("by_active_family_recommended_score", (q) =>
        q.eq("softDeletedAt", undefined).eq("family", args.family),
      )
      .paginate({ cursor: args.cursor, numItems: clampInt(args.limit, 1, 25) });
    const candidates: PluginIconCandidate[] = [];
    for (const pkg of page.page) {
      if (isHostedSkillPresentationIconPath(pkg.icon) || !pkg.latestReleaseId) continue;
      const release = await ctx.db.get(pkg.latestReleaseId);
      if (
        !release ||
        release.softDeletedAt !== undefined ||
        release.ownerDeletedAt !== undefined ||
        hasExistingBundleArtwork(pkg, release) ||
        (release.publicationStatus && release.publicationStatus !== "published")
      )
        continue;
      const owner = pkg.ownerPublisherId ? await ctx.db.get(pkg.ownerPublisherId) : null;
      candidates.push({
        packageId: pkg._id,
        name: pkg.normalizedName,
        ownerPublisherId: pkg.ownerPublisherId,
        release,
        icon: pkg.icon,
        trustedSource:
          pkg.normalizedName.startsWith("@openclaw/") &&
          owner?.handle === "openclaw" &&
          isPublisherActive(owner),
      });
    }
    return {
      candidates,
      scanned: page.page.length,
      cursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});

export const applyPluginIconRepairInternal = internalMutation({
  args: {
    packageId: v.id("packages"),
    releaseId: v.id("packageReleases"),
    ownerPublisherId: v.optional(v.id("publishers")),
    icon: v.string(),
    expectedIcon: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (!isHostedSkillPresentationIconPath(args.icon)) throw new ConvexError("Invalid plugin icon");
    const pkg = await ctx.db.get(args.packageId);
    const release = await ctx.db.get(args.releaseId);
    // A concurrent publish, ownership change, or deletion invalidates the prepared repair.
    if (
      !pkg ||
      isHostedSkillPresentationIconPath(pkg.icon) ||
      pkg.icon !== args.expectedIcon ||
      pkg.softDeletedAt !== undefined ||
      pkg.latestReleaseId !== args.releaseId ||
      pkg.ownerPublisherId !== args.ownerPublisherId ||
      !release ||
      release.packageId !== pkg._id ||
      release.softDeletedAt !== undefined ||
      release.ownerDeletedAt !== undefined ||
      hasExistingBundleArtwork(pkg, release) ||
      (release.publicationStatus && release.publicationStatus !== "published")
    )
      return false;
    await ctx.db.patch(release._id, {
      icon: args.icon,
      ...(release.pluginManifestSummary
        ? { pluginManifestSummary: { ...release.pluginManifestSummary, icon: args.icon } }
        : {}),
    });
    await ctx.db.patch(pkg._id, {
      icon: args.icon,
      ...(pkg.latestVersionSummary
        ? { latestVersionSummary: { ...pkg.latestVersionSummary, icon: args.icon } }
        : {}),
    });
    return true;
  },
});

// Storage reads, GitHub fetches and raster decoding require an action. Keep this repair
// bounded and cursor-resumable instead of scheduling untracked actions from migrateOne.
export const repairPluginIconsInternal = internalAction({
  args: {
    family: v.optional(v.union(v.literal("code-plugin"), v.literal("bundle-plugin"))),
    cursor: v.optional(v.union(v.string(), v.null())),
    limit: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{
    scanned: number;
    matched: number;
    patched: number;
    cursor: string;
    isDone: boolean;
    dryRun: boolean;
    samples: Array<{ name: string; icon: string }>;
  }> => {
    const dryRun = args.dryRun !== false;
    const page = await ctx.runQuery(internal.maintenance.listPluginIconRepairCandidatesInternal, {
      family: args.family ?? "code-plugin",
      cursor: args.cursor ?? null,
      limit: args.limit ?? 10,
    });
    const samples: Array<{ name: string; icon: string }> = [];
    let patched = 0;
    for (const candidate of page.candidates) {
      const manifests =
        args.family === "bundle-plugin"
          ? await readStoredPluginManifests(ctx, args.family, candidate.release).catch(() => null)
          : null;
      const bundleIconPaths = manifests?.bundlePresentation?.iconPaths;
      const icon = isHostedSkillPresentationIconPath(candidate.release.icon)
        ? candidate.release.icon
        : await resolvePackageIcon(ctx, {
            files: candidate.release.files,
            bundleIconPaths,
            ...(candidate.trustedSource ? { trustedSource: candidate.release.verification } : {}),
            dryRun,
          });
      if (!icon) continue;
      samples.push({ name: candidate.name, icon });
      if (
        !dryRun &&
        (await ctx.runMutation(internal.maintenance.applyPluginIconRepairInternal, {
          packageId: candidate.packageId,
          releaseId: candidate.release._id,
          ownerPublisherId: candidate.ownerPublisherId,
          expectedIcon: candidate.icon,
          icon,
        }))
      )
        patched += 1;
    }
    return {
      scanned: page.scanned,
      matched: samples.length,
      patched,
      cursor: page.cursor,
      isDone: page.isDone,
      dryRun,
      samples,
    };
  },
});

type StalePackagePublishAttempt = {
  attemptId: Id<"publishAttempts">;
  slug: string;
  version: string;
  status: Doc<"publishAttempts">["status"];
  packageId: Id<"packages">;
  releaseId: Id<"packageReleases">;
  createdNewParent: boolean;
  createdAt: number;
  lastError: string | null;
  releasePublicationStatus: Doc<"packageReleases">["publicationStatus"] | null;
};

export const listStalePackagePublishAttemptsInternal = internalQuery({
  args: {
    version: v.string(),
    slugPrefix: v.optional(v.string()),
    limit: v.optional(v.number()),
    attemptIds: v.optional(v.array(v.id("publishAttempts"))),
  },
  handler: async (ctx, args): Promise<StalePackagePublishAttempt[]> => {
    // Large attempt rows exhausted 16 MiB at ~600 reads. Share a 200-row default
    // budget across statuses; point reads let operators target attempts beyond it.
    const limit = clampInt(args.limit ?? 200, 1, 500);
    const attempts: Doc<"publishAttempts">[] = [];
    if (args.attemptIds) {
      const ids = [...new Set(args.attemptIds)];
      if (ids.length > limit) throw new ConvexError(`At most ${limit} attemptIds are allowed`);
      for (const id of ids) {
        const attempt = await ctx.db.get(id);
        if (attempt) attempts.push(attempt);
      }
    } else {
      for (const status of ACTIVE_PUBLISH_ATTEMPT_STATUSES) {
        if (attempts.length === limit) break;
        attempts.push(
          ...(await ctx.db
            .query("publishAttempts")
            .withIndex("by_status_and_created", (q) => q.eq("status", status))
            .take(limit - attempts.length)),
        );
      }
    }
    const candidates: StalePackagePublishAttempt[] = [];
    for (const attempt of attempts) {
      if (
        attempt.kind !== "package" ||
        attempt.version !== args.version ||
        !attempt.packageId ||
        !attempt.packageReleaseId ||
        !ACTIVE_PUBLISH_ATTEMPT_STATUSES.some((status) => status === attempt.status) ||
        (args.slugPrefix !== undefined && !attempt.slug.startsWith(args.slugPrefix))
      )
        continue;
      const release = await ctx.db.get(attempt.packageReleaseId);
      candidates.push({
        attemptId: attempt._id,
        slug: attempt.slug,
        version: attempt.version,
        status: attempt.status,
        packageId: attempt.packageId,
        releaseId: attempt.packageReleaseId,
        createdNewParent: attempt.createdNewParent ?? false,
        createdAt: attempt.createdAt,
        lastError: attempt.finalizationLastError ?? attempt.checkClaimLastError ?? null,
        releasePublicationStatus: release?.publicationStatus ?? null,
      });
    }
    return candidates;
  },
});

const discardStalePackagePublishAttemptsArgs = {
  version: v.string(),
  slugPrefix: v.optional(v.string()),
  attemptIds: v.optional(v.array(v.id("publishAttempts"))),
  reason: v.string(),
  dryRun: v.optional(v.boolean()),
};
type DiscardStalePackagePublishAttemptsResult = {
  dryRun: boolean;
  candidates: StalePackagePublishAttempt[];
  discarded: Array<{
    attemptId: Id<"publishAttempts">;
    releaseDeleted: boolean;
    parentDeleted: boolean;
  }>;
};

export const discardStalePackagePublishAttemptsInternal = internalAction({
  args: discardStalePackagePublishAttemptsArgs,
  handler: async (ctx, args): Promise<DiscardStalePackagePublishAttemptsResult> => {
    const reason = args.reason.trim();
    if (!reason) throw new ConvexError("Reason is required");
    if (reason.length > 500) throw new ConvexError("Reason too long (max 500 chars)");
    const dryRun = args.dryRun !== false;
    const candidates: StalePackagePublishAttempt[] = await ctx.runQuery(
      internal.maintenance.listStalePackagePublishAttemptsInternal,
      { version: args.version, slugPrefix: args.slugPrefix, attemptIds: args.attemptIds },
    );
    const discarded: DiscardStalePackagePublishAttemptsResult["discarded"] = [];
    if (!dryRun) {
      for (const candidate of candidates) {
        const result = await ctx.runMutation(
          internal.packages.discardPendingPackagePublicationInternal,
          {
            packageId: candidate.packageId,
            releaseId: candidate.releaseId,
            createdNewParent: candidate.createdNewParent,
            reason,
            attemptId: candidate.attemptId,
          },
        );
        if (result.retiredAttemptIds.includes(candidate.attemptId)) {
          discarded.push({
            attemptId: candidate.attemptId,
            releaseDeleted: result.deleted,
            parentDeleted: result.parentDeleted ?? false,
          });
        }
      }
    }
    return { dryRun, candidates, discarded };
  },
});

export const discardStalePackagePublishAttempts = action({
  args: discardStalePackagePublishAttemptsArgs,
  handler: async (ctx, args): Promise<DiscardStalePackagePublishAttemptsResult> => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    return ctx.runAction(internal.maintenance.discardStalePackagePublishAttemptsInternal, args);
  },
});

const DEFAULT_EMPTY_SKILL_MAX_README_BYTES = 8000;
const DEFAULT_EMPTY_SKILL_NOMINATION_THRESHOLD = 3;
const PLATFORM_SKILL_LICENSE = "MIT-0" as const;
const LEGACY_PLUGIN_SKILLSPECTOR_REPAIR_CONFIRM = "repair-legacy-plugin-skillspector";
const LEGACY_PLUGIN_SKILLSPECTOR_REPAIR_FAMILIES = ["code-plugin", "bundle-plugin"] as const;
const SKILL_LINEAGE_CYCLE_REPAIR_CONFIRM = "repair-skill-lineage-cycles-2026-07-23" as const;
const HEARTFLOW_DUPLICATE_REPAIR_CONFIRM = "merge-heartflow-duplicate-skills-2026-08-04" as const;
const HEARTFLOW_DUPLICATE_PAIRS = [
  {
    slug: "heartflow",
    sourceSkillId: "kd7d384mr4pc7ezmf0apvwmqtn8992b6" as Id<"skills">,
    targetSkillId: "kd7dmapx3bfr9j5capz3s3errh87hytn" as Id<"skills">,
    expectedSourceVersionId: "k97bfwtwqvs304xbwz4fb400a58a00fq" as Id<"skillVersions">,
    expectedTargetVersionId: "k97deresd77zj06xkvk5xxxh1h8bf900" as Id<"skillVersions">,
    expectedTargetVersion: "6.4.1",
  },
  {
    slug: "mark-heartflow-skill",
    sourceSkillId: "kd7bhw61fc55a9jd2yb4yfrsg588wmnx" as Id<"skills">,
    targetSkillId: "kd70mrrjtpgs0cw8vpf0vc0g558a5365" as Id<"skills">,
    expectedSourceVersionId: "k974gwc5wdwe6mh20veqk4j8e58a2w2m" as Id<"skillVersions">,
    expectedTargetVersionId: "k976jhrj92aa7fns2j39cm9q1s8b4t7r" as Id<"skillVersions">,
    expectedTargetVersion: "6.0.66",
  },
  {
    slug: "heartflow-engine",
    sourceSkillId: "kd78tjvftk71c2xcce7djd2znd88v17h" as Id<"skills">,
    targetSkillId: "kd72yfs8takacq1d8kefnmsv7h8aq1dg" as Id<"skills">,
    expectedSourceVersionId: "k970ak5ecrkqya71zf1tj6e1nd89xngx" as Id<"skillVersions">,
    expectedTargetVersionId: "k975bysehhqb3mzyjcp9s3mxys8arpkj" as Id<"skillVersions">,
    expectedTargetVersion: "6.0.22",
  },
] as const;
const activePublisherSlugScanRowValidator = v.object({
  skillId: v.id("skills"),
  ownerPublisherId: v.optional(v.id("publishers")),
  slug: v.string(),
  active: v.boolean(),
  latestVersionId: v.optional(v.id("skillVersions")),
  latestVersion: v.optional(v.string()),
  moderationStatus: v.string(),
  canonicalSkillId: v.optional(v.id("skills")),
  createdAt: v.number(),
  updatedAt: v.number(),
});
type ActivePublisherSlugScanRow = Infer<typeof activePublisherSlugScanRowValidator>;
type HeartflowDuplicateInspection = {
  slug: string;
  sourceSkillId: Id<"skills">;
  targetSkillId: Id<"skills">;
  expectedSourceVersionId: Id<"skillVersions">;
  expectedTargetVersionId: Id<"skillVersions">;
  expectedTargetVersion: string;
  status: "ready" | "already_repaired" | "blocked";
  source: unknown;
  target: unknown;
};
type HeartflowDuplicateRepairResult = {
  ok: true;
  dryRun: boolean;
  writesApplied: number;
  confirmRequired?: typeof HEARTFLOW_DUPLICATE_REPAIR_CONFIRM;
  pairs: HeartflowDuplicateInspection[];
};
const legacyPluginSkillSpectorRepairFamilyValidator = v.union(
  v.literal("code-plugin"),
  v.literal("bundle-plugin"),
);

type BackfillStats = {
  skillsScanned: number;
  skillsPatched: number;
  aiSummariesPatched: number;
  versionsPatched: number;
  missingLatestVersion: number;
  missingReadme: number;
  missingStorageBlob: number;
};

type UserStatsBackfillStats = {
  usersScanned: number;
  usersPatched: number;
};

type PublisherStatsBackfillStats = {
  publishersScanned: number;
  publishersPatched: number;
};

type BackfillPageItem =
  | {
      kind: "ok";
      skillId: Id<"skills">;
      skillSlug: string;
      skillDisplayName: string;
      versionId: Id<"skillVersions">;
      skillSummary: Doc<"skills">["summary"];
      versionParsed: Doc<"skillVersions">["parsed"];
      readmeStorageId: Id<"_storage">;
    }
  | { kind: "missingLatestVersion"; skillId: Id<"skills"> }
  | { kind: "missingVersionDoc"; skillId: Id<"skills">; versionId: Id<"skillVersions"> }
  | { kind: "missingReadme"; skillId: Id<"skills">; versionId: Id<"skillVersions"> };

type BackfillPageResult = {
  items: BackfillPageItem[];
  cursor: string | null;
  isDone: boolean;
};

type UserStatsBackfillPageResult = {
  items: Array<Pick<Doc<"users">, "_id">>;
  cursor: string | null;
  isDone: boolean;
};

type PublisherStatsBackfillPageResult = {
  items: Array<Pick<Doc<"publishers">, "_id">>;
  cursor: string | null;
  isDone: boolean;
};

type UserOwnedSkillsBackfillPageResult = {
  items: Array<{
    stats: Pick<Doc<"skills">["stats"], "stars" | "downloads">;
    softDeletedAt: Doc<"skills">["softDeletedAt"];
  }>;
  cursor: string | null;
  isDone: boolean;
};

type LegacyPublisherOwnershipTargetPhase = "skills" | "packages";

type LegacyPublisherOwnershipForUserRepairResult = {
  phase: LegacyPublisherOwnershipTargetPhase;
  dryRun: boolean;
  userId: Id<"users">;
  handle?: string;
  publisherId: Id<"publishers"> | null;
  scanned: number;
  repaired: number;
  skipped: number;
  errors: string[];
  cursor: string | null;
  isDone: boolean;
  nextPhase?: LegacyPublisherOwnershipTargetPhase;
};

type LegacyPluginSkillSpectorRepairFamily =
  (typeof LEGACY_PLUGIN_SKILLSPECTOR_REPAIR_FAMILIES)[number];

type LegacyPluginSkillSpectorRepairPageItem = {
  packageId: Id<"packages">;
  packageName: string;
  releaseId: Id<"packageReleases">;
  version: string;
  bundledSkillCount: number;
};

type LegacyPluginSkillSpectorRepairPageResult = {
  items: LegacyPluginSkillSpectorRepairPageItem[];
  scanned: number;
  cursor: string | null;
  isDone: boolean;
};

type LegacyPluginSkillSpectorRepairStats = {
  packagesScanned: number;
  staleReleases: number;
  staleReleasesWithoutBundledSkills: number;
  bundledSkillReleases: number;
  releasesCleared: number;
  rescansQueued: number;
  rescansAlreadyQueued: number;
};

type LegacyPluginSkillSpectorRepairActionResult = {
  ok: true;
  dryRun: boolean;
  confirmRequired?: typeof LEGACY_PLUGIN_SKILLSPECTOR_REPAIR_CONFIRM;
  family: LegacyPluginSkillSpectorRepairFamily | null;
  cursor: string | null;
  isDone: boolean;
  stats: LegacyPluginSkillSpectorRepairStats;
  samples: Array<{
    packageName: string;
    version: string;
    releaseId: Id<"packageReleases">;
    bundledSkillCount: number;
    action: "clear" | "rescan";
  }>;
};

type SkillLineageCycleRepairPageResult = {
  items: Array<{
    skillId: Id<"skills">;
    slug: string;
  }>;
  scanned: number;
  cursor: string | null;
  isDone: boolean;
};

type SkillLineageCycleInspection =
  | {
      status: "repairable";
      skillId: Id<"skills">;
      slug: string;
      sourceSkillId: Id<"skills">;
      sourceSlug: string;
    }
  | {
      status: "paired_source";
      skillId: Id<"skills">;
      slug: string;
      finalSkillId: Id<"skills">;
      finalSlug: string;
    }
  | {
      status: "uncertain";
      skillId: Id<"skills">;
      slug: string;
      reason:
        | "missing_skill"
        | "no_self_reference"
        | "unexpected_self_reference_shape"
        | "missing_linked_skill"
        | "pair_shape_mismatch"
        | "missing_matching_merge_audit";
      linkedSkillId?: Id<"skills">;
      linkedSlug?: string;
    };

type SkillLineageCycleRepairStats = {
  skillsScanned: number;
  selfReferencesFound: number;
  repairable: number;
  pairedSources: number;
  uncertain: number;
  repaired: number;
  changedBeforeApply: number;
};

export type SkillLineageCycleRepairArgs = {
  cursor?: string;
  dryRun?: boolean;
  confirm?: string;
  batchSize?: number;
  maxBatches?: number;
};

export type SkillLineageCycleRepairResult = {
  ok: true;
  dryRun: boolean;
  confirmRequired?: typeof SKILL_LINEAGE_CYCLE_REPAIR_CONFIRM;
  cursor: string | null;
  isDone: boolean;
  stats: SkillLineageCycleRepairStats;
  samples: Array<{
    status: SkillLineageCycleInspection["status"] | "repaired" | "changed_before_apply";
    skillId: Id<"skills">;
    slug: string;
    sourceSkillId?: Id<"skills">;
    sourceSlug?: string;
    finalSkillId?: Id<"skills">;
    finalSlug?: string;
    linkedSkillId?: Id<"skills">;
    linkedSlug?: string;
    reason?: Extract<SkillLineageCycleInspection, { status: "uncertain" }>["reason"];
  }>;
};

export const getSkillBackfillPageInternal = internalQuery({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<BackfillPageResult> => {
    const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
    const { page, isDone, continueCursor } = await ctx.db
      .query("skills")
      .order("asc")
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });

    const items: BackfillPageItem[] = [];
    for (const skill of page) {
      if (!skill.latestVersionId) {
        items.push({ kind: "missingLatestVersion", skillId: skill._id });
        continue;
      }

      const version = await ctx.db.get(skill.latestVersionId);
      if (!version) {
        items.push({
          kind: "missingVersionDoc",
          skillId: skill._id,
          versionId: skill.latestVersionId,
        });
        continue;
      }

      const readmeFile = version.files.find(
        (file) => file.path.toLowerCase() === "skill.md" || file.path.toLowerCase() === "skills.md",
      );
      if (!readmeFile) {
        items.push({ kind: "missingReadme", skillId: skill._id, versionId: version._id });
        continue;
      }

      items.push({
        kind: "ok",
        skillId: skill._id,
        skillSlug: skill.slug,
        skillDisplayName: skill.displayName,
        versionId: version._id,
        skillSummary: skill.summary,
        versionParsed: version.parsed,
        readmeStorageId: readmeFile.storageId,
      });
    }

    return { items, cursor: continueCursor, isDone };
  },
});

export const applySkillBackfillPatchInternal = internalMutation({
  args: {
    skillId: v.id("skills"),
    versionId: v.id("skillVersions"),
    summary: v.optional(v.string()),
    parsed: v.optional(
      v.object({
        frontmatter: v.record(v.string(), v.any()),
        metadata: v.optional(v.any()),
        clawdis: v.optional(v.any()),
        license: v.optional(v.literal(PLATFORM_SKILL_LICENSE)),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    if (typeof args.summary === "string") {
      await ctx.db.patch(args.skillId, { summary: args.summary, updatedAt: now });
    }
    if (args.parsed) {
      await ctx.db.patch(args.versionId, { parsed: args.parsed });
    }
    return { ok: true as const };
  },
});

export const getUserStatsBackfillPageInternal = internalQuery({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<UserStatsBackfillPageResult> => {
    const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
    const { page, isDone, continueCursor } = await ctx.db
      .query("users")
      .order("asc")
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });
    return {
      items: page.map((user) => ({ _id: user._id })),
      cursor: continueCursor,
      isDone,
    };
  },
});

export const getPublisherStatsBackfillPageInternal = internalQuery({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<PublisherStatsBackfillPageResult> => {
    const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
    const { page, isDone, continueCursor } = await ctx.db
      .query("publishers")
      .order("asc")
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });
    return {
      items: page.map((publisher) => ({ _id: publisher._id })),
      cursor: continueCursor,
      isDone,
    };
  },
});

export const getUserOwnedSkillsBackfillPageInternal = internalQuery({
  args: {
    ownerUserId: v.id("users"),
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<UserOwnedSkillsBackfillPageResult> => {
    const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
    const { page, isDone, continueCursor } = await ctx.db
      .query("skills")
      .withIndex("by_owner", (q) => q.eq("ownerUserId", args.ownerUserId))
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });
    return {
      items: page.map((skill) => ({
        stats: {
          stars: readCanonicalStat(skill, "stars"),
          downloads: readCanonicalStat(skill, "downloads"),
        },
        softDeletedAt: skill.softDeletedAt,
      })),
      cursor: continueCursor,
      isDone,
    };
  },
});

export const applyUserStatsBackfillPatchInternal = internalMutation({
  args: {
    userId: v.id("users"),
    publishedSkills: v.number(),
    totalStars: v.number(),
    totalDownloads: v.number(),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.userId, {
      publishedSkills: args.publishedSkills,
      totalStars: args.totalStars,
      totalDownloads: args.totalDownloads,
    });
    return { ok: true as const };
  },
});

export const recomputePublisherStatsInternal = internalMutation({
  args: {
    publisherId: v.id("publishers"),
    dryRun: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const stats = await recomputePublisherStats(ctx, args.publisherId);
    if (!args.dryRun) {
      await ctx.db.patch(args.publisherId, stats);
    }
    return { ok: true as const, stats };
  },
});

export type BackfillActionArgs = {
  dryRun?: boolean;
  batchSize?: number;
  maxBatches?: number;
  useAi?: boolean;
  cursor?: string;
};

export type BackfillActionResult = {
  ok: true;
  stats: BackfillStats;
  isDone: boolean;
  cursor: string | null;
};

export type UserStatsBackfillActionArgs = {
  batchSize?: number;
  skillBatchSize?: number;
  maxBatches?: number;
  cursor?: string;
};

export type UserStatsBackfillActionResult = {
  ok: true;
  stats: UserStatsBackfillStats;
  isDone: boolean;
  cursor: string | null;
};

export type PublisherStatsBackfillActionArgs = {
  dryRun?: boolean;
  batchSize?: number;
  maxBatches?: number;
  cursor?: string;
};

export type PublisherStatsBackfillActionResult = {
  ok: true;
  stats: PublisherStatsBackfillStats;
  isDone: boolean;
  cursor: string | null;
};

export async function backfillSkillSummariesInternalHandler(
  ctx: ActionCtx,
  args: BackfillActionArgs,
): Promise<BackfillActionResult> {
  const dryRun = Boolean(args.dryRun);
  const useAi = Boolean(args.useAi);
  const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
  const maxBatches = clampInt(args.maxBatches ?? DEFAULT_MAX_BATCHES, 1, MAX_MAX_BATCHES);

  const totals: BackfillStats = {
    skillsScanned: 0,
    skillsPatched: 0,
    aiSummariesPatched: 0,
    versionsPatched: 0,
    missingLatestVersion: 0,
    missingReadme: 0,
    missingStorageBlob: 0,
  };

  let cursor: string | null = args.cursor ?? null;
  let isDone = false;

  for (let i = 0; i < maxBatches; i++) {
    const page = (await ctx.runQuery(internal.maintenance.getSkillBackfillPageInternal, {
      cursor: cursor ?? undefined,
      batchSize,
    })) as BackfillPageResult;

    cursor = page.cursor;
    isDone = page.isDone;

    for (const item of page.items) {
      totals.skillsScanned++;
      if (item.kind === "missingLatestVersion") {
        totals.missingLatestVersion++;
        continue;
      }
      if (item.kind === "missingVersionDoc") {
        totals.missingLatestVersion++;
        continue;
      }
      if (item.kind === "missingReadme") {
        totals.missingReadme++;
        continue;
      }

      const blob = await ctx.storage.get(item.readmeStorageId);
      if (!blob) {
        totals.missingStorageBlob++;
        continue;
      }

      const readmeText = await blob.text();
      const patch = buildSkillSummaryBackfillPatch({
        readmeText,
        currentSummary: item.skillSummary ?? undefined,
        currentParsed: item.versionParsed as ParsedSkillData,
      });

      let nextSummary = patch.summary;
      const missingSummary = !item.skillSummary?.trim();
      if (!nextSummary && useAi && missingSummary) {
        nextSummary = await generateSkillSummary({
          slug: item.skillSlug,
          displayName: item.skillDisplayName,
          readmeText,
        });
      }

      const shouldPatchSummary =
        typeof nextSummary === "string" && nextSummary.trim() && nextSummary !== item.skillSummary;

      if (!shouldPatchSummary && !patch.parsed) continue;
      if (shouldPatchSummary) {
        totals.skillsPatched++;
        if (!patch.summary) totals.aiSummariesPatched++;
      }
      if (patch.parsed) totals.versionsPatched++;

      if (dryRun) continue;

      await ctx.runMutation(internal.maintenance.applySkillBackfillPatchInternal, {
        skillId: item.skillId,
        versionId: item.versionId,
        summary: shouldPatchSummary ? nextSummary : undefined,
        parsed: patch.parsed,
      });
    }

    if (isDone) break;
  }

  return { ok: true as const, stats: totals, isDone, cursor };
}

export async function backfillUserStatsInternalHandler(
  ctx: ActionCtx,
  args: UserStatsBackfillActionArgs,
): Promise<UserStatsBackfillActionResult> {
  const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
  const skillBatchSize = clampInt(args.skillBatchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
  const maxBatches = clampInt(args.maxBatches ?? DEFAULT_MAX_BATCHES, 1, MAX_MAX_BATCHES);
  const totals: UserStatsBackfillStats = {
    usersScanned: 0,
    usersPatched: 0,
  };

  let cursor: string | null = args.cursor ?? null;
  let isDone = false;

  for (let i = 0; i < maxBatches; i++) {
    const page = (await ctx.runQuery(internal.maintenance.getUserStatsBackfillPageInternal, {
      cursor: cursor ?? undefined,
      batchSize,
    })) as UserStatsBackfillPageResult;

    cursor = page.cursor;
    isDone = page.isDone;

    for (const user of page.items) {
      totals.usersScanned++;
      let ownedSkillsCursor: string | null = null;
      let userPublishedSkills = 0;
      let userTotalStars = 0;
      let userTotalDownloads = 0;

      while (true) {
        const skillPage = (await ctx.runQuery(
          internal.maintenance.getUserOwnedSkillsBackfillPageInternal,
          {
            ownerUserId: user._id,
            cursor: ownedSkillsCursor ?? undefined,
            batchSize: skillBatchSize,
          },
        )) as UserOwnedSkillsBackfillPageResult;

        for (const skill of skillPage.items) {
          if (skill.softDeletedAt) continue;
          userPublishedSkills += 1;
          userTotalStars += skill.stats.stars;
          userTotalDownloads += skill.stats.downloads;
        }

        if (skillPage.isDone) break;
        ownedSkillsCursor = skillPage.cursor;
      }

      await ctx.runMutation(internal.maintenance.applyUserStatsBackfillPatchInternal, {
        userId: user._id,
        publishedSkills: userPublishedSkills,
        totalStars: userTotalStars,
        totalDownloads: userTotalDownloads,
      });
      totals.usersPatched++;
    }

    if (isDone) break;
  }

  return { ok: true as const, stats: totals, isDone, cursor };
}

export async function backfillPublisherStatsInternalHandler(
  ctx: ActionCtx,
  args: PublisherStatsBackfillActionArgs,
): Promise<PublisherStatsBackfillActionResult> {
  const dryRun = Boolean(args.dryRun);
  const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
  const maxBatches = clampInt(args.maxBatches ?? DEFAULT_MAX_BATCHES, 1, MAX_MAX_BATCHES);
  const totals: PublisherStatsBackfillStats = {
    publishersScanned: 0,
    publishersPatched: 0,
  };

  let cursor: string | null = args.cursor ?? null;
  let isDone = false;

  for (let i = 0; i < maxBatches; i++) {
    const page = (await ctx.runQuery(internal.maintenance.getPublisherStatsBackfillPageInternal, {
      cursor: cursor ?? undefined,
      batchSize,
    })) as PublisherStatsBackfillPageResult;

    cursor = page.cursor;
    isDone = page.isDone;

    for (const publisher of page.items) {
      totals.publishersScanned++;
      await ctx.runMutation(internal.maintenance.recomputePublisherStatsInternal, {
        publisherId: publisher._id,
        dryRun,
      });
      if (!dryRun) totals.publishersPatched++;
    }

    if (isDone) break;
  }

  return { ok: true as const, stats: totals, isDone, cursor };
}

export const backfillSkillSummariesInternal = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
    useAi: v.optional(v.boolean()),
    cursor: v.optional(v.string()),
  },
  handler: backfillSkillSummariesInternalHandler,
});

export const backfillUserStatsInternal = internalAction({
  args: {
    batchSize: v.optional(v.number()),
    skillBatchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
    cursor: v.optional(v.string()),
  },
  handler: backfillUserStatsInternalHandler,
});

export const backfillPublisherStatsInternal = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
    cursor: v.optional(v.string()),
  },
  handler: backfillPublisherStatsInternalHandler,
});

export const backfillSkillSummaries: ReturnType<typeof action> = action({
  args: {
    dryRun: v.optional(v.boolean()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
    useAi: v.optional(v.boolean()),
    cursor: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<BackfillActionResult> => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    return ctx.runAction(
      internal.maintenance.backfillSkillSummariesInternal,
      args,
    ) as Promise<BackfillActionResult>;
  },
});

export const backfillPublisherStats: ReturnType<typeof action> = action({
  args: {
    dryRun: v.optional(v.boolean()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
    cursor: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<PublisherStatsBackfillActionResult> => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    return ctx.runAction(
      internal.maintenance.backfillPublisherStatsInternal,
      args,
    ) as Promise<PublisherStatsBackfillActionResult>;
  },
});

export const scheduleBackfillPublisherStats: ReturnType<typeof action> = action({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    await ctx.scheduler.runAfter(0, internal.maintenance.backfillPublisherStatsInternal, {
      dryRun: Boolean(args.dryRun),
      batchSize: DEFAULT_BATCH_SIZE,
      maxBatches: DEFAULT_MAX_BATCHES,
    });
    return { ok: true as const };
  },
});

export const scheduleBackfillSkillSummaries: ReturnType<typeof action> = action({
  args: { dryRun: v.optional(v.boolean()), useAi: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    await ctx.scheduler.runAfter(0, internal.maintenance.backfillSkillSummariesInternal, {
      dryRun: Boolean(args.dryRun),
      batchSize: DEFAULT_BATCH_SIZE,
      maxBatches: DEFAULT_MAX_BATCHES,
      useAi: Boolean(args.useAi),
    });
    return { ok: true as const };
  },
});

export const continueSkillSummaryBackfillJobInternal = internalAction({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    useAi: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<BackfillActionResult> => {
    const result = await backfillSkillSummariesInternalHandler(ctx, {
      dryRun: false,
      cursor: args.cursor,
      batchSize: args.batchSize ?? DEFAULT_BATCH_SIZE,
      maxBatches: 1,
      useAi: Boolean(args.useAi),
    });

    if (!result.isDone && result.cursor) {
      await ctx.scheduler.runAfter(
        0,
        internal.maintenance.continueSkillSummaryBackfillJobInternal,
        {
          cursor: result.cursor,
          batchSize: args.batchSize ?? DEFAULT_BATCH_SIZE,
          useAi: Boolean(args.useAi),
        },
      );
    }

    return result;
  },
});

export const getLegacyPluginSkillSpectorRepairPageInternal = internalQuery({
  args: {
    family: legacyPluginSkillSpectorRepairFamilyValidator,
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<LegacyPluginSkillSpectorRepairPageResult> => {
    const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
    const page = await ctx.db
      .query("packages")
      .withIndex("by_family_updated", (q) => q.eq("family", args.family))
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });

    const items: LegacyPluginSkillSpectorRepairPageItem[] = [];
    for (const pkg of page.page) {
      if (pkg.softDeletedAt !== undefined || !pkg.latestReleaseId) continue;
      const release = await ctx.db.get(pkg.latestReleaseId);
      if (
        !release ||
        release.softDeletedAt !== undefined ||
        release.skillSpectorAnalysis === undefined
      ) {
        continue;
      }
      items.push({
        packageId: pkg._id,
        packageName: pkg.name,
        releaseId: release._id,
        version: release.version,
        bundledSkillCount: Array.isArray(release.pluginManifestSummary?.bundledSkills)
          ? release.pluginManifestSummary.bundledSkills.length
          : 0,
      });
    }

    return {
      items,
      scanned: page.page.length,
      cursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});

function emptyLegacyPluginSkillSpectorRepairStats(): LegacyPluginSkillSpectorRepairStats {
  return {
    packagesScanned: 0,
    staleReleases: 0,
    staleReleasesWithoutBundledSkills: 0,
    bundledSkillReleases: 0,
    releasesCleared: 0,
    rescansQueued: 0,
    rescansAlreadyQueued: 0,
  };
}

type LegacyPluginSkillSpectorRepairBatchArgs = {
  dryRun?: boolean;
  confirm?: string;
  family: LegacyPluginSkillSpectorRepairFamily;
  cursor?: string;
  batchSize?: number;
};

export async function repairLegacyPluginSkillSpectorBatchInternalHandler(
  ctx: Pick<MutationCtx, "runQuery" | "runMutation">,
  args: LegacyPluginSkillSpectorRepairBatchArgs,
): Promise<LegacyPluginSkillSpectorRepairActionResult> {
  const dryRun = args.dryRun !== false;
  if (!dryRun && args.confirm !== LEGACY_PLUGIN_SKILLSPECTOR_REPAIR_CONFIRM) {
    throw new ConvexError(`Pass confirm="${LEGACY_PLUGIN_SKILLSPECTOR_REPAIR_CONFIRM}" to apply.`);
  }

  const page = (await ctx.runQuery(
    internal.maintenance.getLegacyPluginSkillSpectorRepairPageInternal,
    {
      family: args.family,
      cursor: args.cursor,
      batchSize: args.batchSize,
    },
  )) as LegacyPluginSkillSpectorRepairPageResult;
  const stats = emptyLegacyPluginSkillSpectorRepairStats();
  stats.packagesScanned = page.scanned;
  stats.staleReleases = page.items.length;
  const samples: LegacyPluginSkillSpectorRepairActionResult["samples"] = [];

  for (const item of page.items) {
    const repairAction = item.bundledSkillCount > 0 ? "rescan" : "clear";
    if (item.bundledSkillCount > 0) {
      stats.bundledSkillReleases += 1;
    } else {
      stats.staleReleasesWithoutBundledSkills += 1;
    }
    if (samples.length < 20) {
      samples.push({
        packageName: item.packageName,
        version: item.version,
        releaseId: item.releaseId,
        bundledSkillCount: item.bundledSkillCount,
        action: repairAction,
      });
    }
    if (dryRun) continue;

    if (item.bundledSkillCount > 0) {
      const queued = (await ctx.runMutation(
        internal.securityScan.enqueuePackageReleaseScanInternal,
        {
          releaseId: item.releaseId,
          source: "backfill",
          priority: 40,
        },
      )) as { alreadyQueued?: boolean; jobId?: Id<"securityScanJobs"> };
      if (queued.alreadyQueued) {
        stats.rescansAlreadyQueued += 1;
      } else if (queued.jobId) {
        stats.rescansQueued += 1;
      }
    }

    await ctx.runMutation(internal.packages.updateReleaseSkillSpectorAnalysisInternal, {
      releaseId: item.releaseId,
    });
    stats.releasesCleared += 1;
  }

  return {
    ok: true as const,
    dryRun,
    confirmRequired: dryRun ? LEGACY_PLUGIN_SKILLSPECTOR_REPAIR_CONFIRM : undefined,
    family: args.family,
    cursor: page.cursor,
    isDone: page.isDone,
    stats,
    samples,
  };
}

export const repairLegacyPluginSkillSpectorBatchInternal = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
    family: legacyPluginSkillSpectorRepairFamilyValidator,
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
  },
  handler: repairLegacyPluginSkillSpectorBatchInternalHandler,
});

export const repairLegacyPluginSkillSpectorInternal = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
    family: v.optional(legacyPluginSkillSpectorRepairFamilyValidator),
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<LegacyPluginSkillSpectorRepairActionResult> => {
    const dryRun = args.dryRun !== false;
    const maxBatches = clampInt(args.maxBatches ?? 1, 1, MAX_MAX_BATCHES);
    let family: LegacyPluginSkillSpectorRepairFamily | null = args.family ?? "code-plugin";
    let cursor: string | null = args.cursor ?? null;
    const stats = emptyLegacyPluginSkillSpectorRepairStats();
    const samples: LegacyPluginSkillSpectorRepairActionResult["samples"] = [];

    for (let batchIndex = 0; family && batchIndex < maxBatches; batchIndex += 1) {
      const result = (await ctx.runMutation(
        internal.maintenance.repairLegacyPluginSkillSpectorBatchInternal,
        {
          dryRun,
          confirm: args.confirm,
          family,
          cursor: cursor ?? undefined,
          batchSize: args.batchSize,
        },
      )) as LegacyPluginSkillSpectorRepairActionResult;

      stats.packagesScanned += result.stats.packagesScanned;
      stats.staleReleases += result.stats.staleReleases;
      stats.staleReleasesWithoutBundledSkills += result.stats.staleReleasesWithoutBundledSkills;
      stats.bundledSkillReleases += result.stats.bundledSkillReleases;
      stats.releasesCleared += result.stats.releasesCleared;
      stats.rescansQueued += result.stats.rescansQueued;
      stats.rescansAlreadyQueued += result.stats.rescansAlreadyQueued;
      samples.push(...result.samples.slice(0, 20 - samples.length));

      if (!result.isDone) {
        cursor = result.cursor;
        break;
      }
      family =
        LEGACY_PLUGIN_SKILLSPECTOR_REPAIR_FAMILIES[
          LEGACY_PLUGIN_SKILLSPECTOR_REPAIR_FAMILIES.indexOf(family) + 1
        ] ?? null;
      cursor = null;
    }

    return {
      ok: true as const,
      dryRun,
      confirmRequired: dryRun ? LEGACY_PLUGIN_SKILLSPECTOR_REPAIR_CONFIRM : undefined,
      family,
      cursor,
      isDone: family === null,
      stats,
      samples,
    };
  },
});

const PLUGIN_CATALOG_METADATA_DIGEST_RESYNC_CONFIRM =
  "resync-plugin-catalog-metadata-digests" as const;
const PLUGIN_CATALOG_METADATA_DIGEST_RESYNC_FAMILIES = ["code-plugin", "bundle-plugin"] as const;
type PluginCatalogMetadataDigestResyncFamily =
  (typeof PLUGIN_CATALOG_METADATA_DIGEST_RESYNC_FAMILIES)[number];

const pluginCatalogMetadataDigestResyncFamilyValidator = v.union(
  v.literal("code-plugin"),
  v.literal("bundle-plugin"),
);

type PluginCatalogMetadataDigestResyncStats = Record<
  PluginCatalogMetadataDigestResyncFamily,
  { scanned: number; matched: number; mutated: number }
>;

type PluginCatalogMetadataDigestResyncBatchResult = {
  family: PluginCatalogMetadataDigestResyncFamily;
  cursor: string | null;
  isDone: boolean;
  scanned: number;
  matched: number;
  mutated: number;
};

type PluginCatalogMetadataDigestResyncActionResult = {
  ok: true;
  dryRun: boolean;
  confirmRequired?: typeof PLUGIN_CATALOG_METADATA_DIGEST_RESYNC_CONFIRM;
  family: PluginCatalogMetadataDigestResyncFamily | null;
  cursor: string | null;
  isDone: boolean;
  stats: PluginCatalogMetadataDigestResyncStats;
};

function emptyPluginCatalogMetadataDigestResyncStats(): PluginCatalogMetadataDigestResyncStats {
  return {
    "code-plugin": { scanned: 0, matched: 0, mutated: 0 },
    "bundle-plugin": { scanned: 0, matched: 0, mutated: 0 },
  };
}

function nextPluginCatalogMetadataDigestResyncFamily(
  family: PluginCatalogMetadataDigestResyncFamily,
) {
  const index = PLUGIN_CATALOG_METADATA_DIGEST_RESYNC_FAMILIES.indexOf(family);
  return PLUGIN_CATALOG_METADATA_DIGEST_RESYNC_FAMILIES[index + 1] ?? null;
}

function equalStringSets(left: string[] | undefined, right: string[] | undefined) {
  const leftSet = new Set(left ?? []);
  const rightSet = new Set(right ?? []);
  return (
    leftSet.size === rightSet.size && Array.from(leftSet).every((value) => rightSet.has(value))
  );
}

async function pluginCatalogMetadataDigestIsStale(
  ctx: Pick<MutationCtx, "db">,
  pkg: Doc<"packages">,
) {
  const expectedCategories = extractPackageDigestFields(pkg).pluginCategoryTags ?? [];
  const digest = await ctx.db
    .query("packageSearchDigest")
    .withIndex("by_package", (q) => q.eq("packageId", pkg._id))
    .unique();
  if (!digest || !equalStringSets(digest.pluginCategoryTags, expectedCategories)) return true;

  const categoryDigests = await ctx.db
    .query("packagePluginCategorySearchDigest")
    .withIndex("by_package", (q) => q.eq("packageId", pkg._id))
    .collect();
  if (
    !equalStringSets(
      categoryDigests.map((row) => row.pluginCategory),
      expectedCategories,
    )
  ) {
    return true;
  }
  return categoryDigests.some(
    (row) => !equalStringSets(row.pluginCategoryTags, expectedCategories),
  );
}

export const resyncPluginCatalogMetadataDigestsBatchInternal = internalMutation({
  args: {
    family: pluginCatalogMetadataDigestResyncFamilyValidator,
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<PluginCatalogMetadataDigestResyncBatchResult> => {
    const dryRun = args.dryRun !== false;
    if (!dryRun && args.confirm !== PLUGIN_CATALOG_METADATA_DIGEST_RESYNC_CONFIRM) {
      throw new ConvexError(
        `Pass confirm="${PLUGIN_CATALOG_METADATA_DIGEST_RESYNC_CONFIRM}" to apply.`,
      );
    }
    const numItems = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
    const page = await ctx.db
      .query("packages")
      .withIndex("by_family_updated", (q) => q.eq("family", args.family))
      .paginate({ cursor: args.cursor ?? null, numItems });
    let matched = 0;
    let mutated = 0;

    for (const pkg of page.page) {
      if (!(await pluginCatalogMetadataDigestIsStale(ctx, pkg))) continue;
      matched += 1;
      if (!dryRun) {
        await syncPackageSearchDigestForPackageId(ctx, pkg._id);
        mutated += 1;
      }
    }

    return {
      family: args.family,
      cursor: page.continueCursor,
      isDone: page.isDone,
      scanned: page.page.length,
      matched,
      mutated,
    };
  },
});

export const resyncPluginCatalogMetadataDigestsInternal: ReturnType<typeof internalAction> =
  internalAction({
    args: {
      dryRun: v.optional(v.boolean()),
      confirm: v.optional(v.string()),
      family: v.optional(pluginCatalogMetadataDigestResyncFamilyValidator),
      cursor: v.optional(v.string()),
      batchSize: v.optional(v.number()),
      maxBatches: v.optional(v.number()),
    },
    handler: async (ctx, args): Promise<PluginCatalogMetadataDigestResyncActionResult> => {
      const dryRun = args.dryRun !== false;
      const maxBatches = dryRun
        ? clampInt(args.maxBatches ?? DEFAULT_MAX_BATCHES, 1, MAX_MAX_BATCHES)
        : clampInt(args.maxBatches ?? 1, 1, MAX_MAX_BATCHES);
      const stats = emptyPluginCatalogMetadataDigestResyncStats();
      let family: PluginCatalogMetadataDigestResyncFamily | null = args.family ?? "code-plugin";
      let cursor: string | null = args.cursor ?? null;

      for (let batchIndex = 0; family && batchIndex < maxBatches; batchIndex += 1) {
        const result = (await ctx.runMutation(
          internal.maintenance.resyncPluginCatalogMetadataDigestsBatchInternal,
          {
            family,
            cursor: cursor ?? undefined,
            batchSize: args.batchSize,
            dryRun,
            confirm: args.confirm,
          },
        )) as PluginCatalogMetadataDigestResyncBatchResult;
        stats[family].scanned += result.scanned;
        stats[family].matched += result.matched;
        stats[family].mutated += result.mutated;
        if (!result.isDone) {
          cursor = result.cursor;
          break;
        }
        family = nextPluginCatalogMetadataDigestResyncFamily(family);
        cursor = null;
      }

      return {
        ok: true as const,
        dryRun,
        confirmRequired: dryRun ? PLUGIN_CATALOG_METADATA_DIGEST_RESYNC_CONFIRM : undefined,
        family,
        cursor,
        isDone: family === null,
        stats,
      };
    },
  });

export const resyncPluginCatalogMetadataDigests: ReturnType<typeof action> = action({
  args: {
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
    family: v.optional(pluginCatalogMetadataDigestResyncFamilyValidator),
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    return ctx.runAction(internal.maintenance.resyncPluginCatalogMetadataDigestsInternal, args);
  },
});

const TEMPLATE_CATEGORY_BACKFILL_CONFIRM = "backfill-template-categories";
// The unmapped-listing report reads the Template packages in one bounded page. Production had
// about 190 when this was written; a catalog past either bound is reported as incomplete.
const TEMPLATE_CATEGORY_REPORT_MAX_PACKAGES = 500;
const TEMPLATE_CATEGORY_REPORT_MAX_BYTES = 8_000_000;

type TemplateCategoryBackfillResult = {
  name: string;
  status: "would-change" | "changed" | "would-resync" | "resynced" | "unchanged" | "skipped";
  /** Why a listing was skipped. Skipped listings are never written. */
  reason?:
    | "not-found"
    | "not-a-template"
    | "first-party"
    | "owner-unavailable"
    | "owner-changed"
    | "categories-drifted";
  stored?: string[] | null;
  next: string[];
  /** Rewritten all the same, so a later restore returns it under the right category. */
  softDeleted?: true;
};

type TemplateCategoryUnmappedListing = {
  name: string;
  /** Null when the owner is missing, deleted or deactivated. */
  owner: string | null;
  stored: string[] | null;
  state: "listed" | "unpublished" | "soft-deleted";
};

type TemplateListingOwner = { firstParty: boolean; handle: string | null };

async function readTemplateListingOwner(
  ctx: Pick<MutationCtx, "db">,
  pkg: Doc<"packages">,
): Promise<TemplateListingOwner> {
  const storedPublisher = pkg.ownerPublisherId ? await ctx.db.get(pkg.ownerPublisherId) : null;
  // A deactivated openclaw publisher still marks its listings as first-party.
  if (storedPublisher?.handle === "openclaw") return { firstParty: true, handle: "openclaw" };
  // Legacy user-owned Templates have no publisher row; this resolves their personal publisher.
  const owner = await getOwnerPublisher(ctx, {
    ownerPublisherId: pkg.ownerPublisherId,
    ownerUserId: pkg.ownerUserId,
  });
  return { firstParty: owner?.handle === "openclaw", handle: owner?.handle ?? null };
}

// Template category reads use the package digest, and topic facet rows carry a copy.
async function templateCategoryProjectionsMatch(
  ctx: Pick<MutationCtx, "db">,
  pkg: Doc<"packages">,
) {
  const expected = JSON.stringify(extractPackageDigestFields(pkg).categories);
  const digest = await ctx.db
    .query("packageSearchDigest")
    .withIndex("by_package", (q) => q.eq("packageId", pkg._id))
    .unique();
  if (!digest || JSON.stringify(digest.categories) !== expected) return false;
  const topicDigests = await ctx.db
    .query("packageTopicSearchDigest")
    .withIndex("by_package", (q) => q.eq("packageId", pkg._id))
    .collect();
  return topicDigests.every((row) => JSON.stringify(row.categories) === expected);
}

async function backfillTemplateCategory(
  ctx: Pick<MutationCtx, "db">,
  entry: TemplateCategoryBackfillEntry,
  dryRun: boolean,
  now: number,
): Promise<TemplateCategoryBackfillResult> {
  const next = [...entry.next];
  const skipped = (
    reason: NonNullable<TemplateCategoryBackfillResult["reason"]>,
    stored?: string[] | null,
  ) => ({ name: entry.name, status: "skipped" as const, reason, stored, next });
  const pkg = await ctx.db
    .query("packages")
    .withIndex("by_name", (q) => q.eq("normalizedName", entry.name))
    .unique();
  if (!pkg) return skipped("not-found");
  const stored = pkg.categories ?? null;
  if (pkg.family !== "claw") return skipped("not-a-template", stored);
  const owner = await readTemplateListingOwner(ctx, pkg);
  // First-party listings keep their stored categories, whatever name they hold.
  if (owner.firstParty) return skipped("first-party", stored);
  // Without a current owner there is nobody to compare with the reviewed publisher.
  if (owner.handle === null) return skipped("owner-unavailable", stored);
  if (owner.handle !== entry.owner) return skipped("owner-changed", stored);

  const plan = planTemplateCategoryBackfill(pkg.categories, entry);
  if (plan === "drifted") return skipped("categories-drifted", stored);
  const listing = {
    name: entry.name,
    stored,
    next,
    ...(pkg.softDeletedAt === undefined ? {} : { softDeleted: true as const }),
  };
  if (plan === "applied") {
    if (await templateCategoryProjectionsMatch(ctx, pkg)) {
      return { ...listing, status: "unchanged" };
    }
    if (!dryRun) await syncPackageSearchDigestForPackageId(ctx, pkg._id);
    return { ...listing, status: dryRun ? "would-resync" : "resynced" };
  }
  if (!dryRun) {
    // The package trigger rewrites the search digest and topic facet rows in this transaction.
    // updatedAt stays put: the listing did not change, and it orders "recently updated" lists.
    await ctx.db.patch(pkg._id, { categories: next });
    // Not "package.catalog_metadata.set": that action records a publisher's own choice.
    await ctx.db.insert("auditLogs", {
      action: "package.template_categories.backfill",
      targetType: "package",
      targetId: pkg._id,
      metadata: {
        repairVersion: TEMPLATE_CATEGORY_BACKFILL_VERSION,
        name: pkg.name,
        previous: { categories: pkg.categories },
        next: { categories: next },
      },
      createdAt: now,
    });
  }
  return { ...listing, status: dryRun ? "would-change" : "changed" };
}

function isAssignedTemplateCategoryList(stored: readonly string[] | undefined) {
  const only = stored?.length === 1 ? stored[0] : undefined;
  return only !== undefined && (only === "other" || isTemplateCategorySlug(only));
}

// What the backfill cannot fix: Template listings outside the mapping, not first-party, whose
// stored categories are not exactly one current slug or ["other"]. A community Template
// published after the mapping was reviewed, or a release staged before the taxonomy deployed
// and promoted with a removed first category, shows up here. Read-only.
async function reportUnmappedTemplateCategories(ctx: Pick<MutationCtx, "db">) {
  const mapped = new Set(TEMPLATE_CATEGORY_BACKFILL.map(({ name }) => name));
  const page = await ctx.db
    .query("packages")
    .withIndex("by_family_updated", (q) => q.eq("family", "claw"))
    .paginate({
      cursor: null,
      numItems: TEMPLATE_CATEGORY_REPORT_MAX_PACKAGES,
      maximumBytesRead: TEMPLATE_CATEGORY_REPORT_MAX_BYTES,
    });
  const owners = new Map<string, Promise<TemplateListingOwner>>();
  const listings: TemplateCategoryUnmappedListing[] = [];
  for (const pkg of page.page) {
    if (isAssignedTemplateCategoryList(pkg.categories) || mapped.has(pkg.normalizedName)) continue;
    // Most listings in an old shape are first-party; resolve each owner once.
    const ownerKey = `${pkg.ownerPublisherId ?? ""}/${pkg.ownerUserId}`;
    let owner = owners.get(ownerKey);
    if (!owner) {
      owner = readTemplateListingOwner(ctx, pkg);
      owners.set(ownerKey, owner);
    }
    const { firstParty, handle } = await owner;
    if (firstParty) continue;
    listings.push({
      name: pkg.name,
      owner: handle,
      stored: pkg.categories ?? null,
      state:
        pkg.softDeletedAt !== undefined
          ? "soft-deleted"
          : hasNoPublishedPackageVersions(pkg)
            ? "unpublished"
            : "listed",
    });
  }
  listings.sort((left, right) => left.name.localeCompare(right.name));
  return {
    // False when the catalog outgrew the bounded page; the list is then partial.
    complete: page.isDone,
    scanned: page.page.length,
    listings,
  };
}

// Operator-only, run once after the 2026-11-18 Template taxonomy deploys. Writes only to the
// listings named in TEMPLATE_CATEGORY_BACKFILL, in one transaction, and is safe to repeat.
export const backfillTemplateCategoriesInternal = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    if (!dryRun && args.confirm !== TEMPLATE_CATEGORY_BACKFILL_CONFIRM) {
      throw new ConvexError(`Pass confirm="${TEMPLATE_CATEGORY_BACKFILL_CONFIRM}" to apply.`);
    }
    const now = Date.now();
    const results: TemplateCategoryBackfillResult[] = [];
    for (const entry of TEMPLATE_CATEGORY_BACKFILL) {
      results.push(await backfillTemplateCategory(ctx, entry, dryRun, now));
    }
    const totals: Record<TemplateCategoryBackfillResult["status"], number> = {
      "would-change": 0,
      changed: 0,
      "would-resync": 0,
      resynced: 0,
      unchanged: 0,
      skipped: 0,
    };
    for (const result of results) totals[result.status] += 1;
    return {
      ok: true as const,
      dryRun,
      confirmRequired: dryRun ? TEMPLATE_CATEGORY_BACKFILL_CONFIRM : undefined,
      version: TEMPLATE_CATEGORY_BACKFILL_VERSION,
      listings: results.length,
      totals,
      results,
      unmapped: await reportUnmappedTemplateCategories(ctx),
    };
  },
});

type FingerprintBackfillStats = {
  versionsScanned: number;
  versionsPatched: number;
  fingerprintsInserted: number;
  fingerprintMismatches: number;
};

type FingerprintBackfillPageItem = {
  skillId: Id<"skills">;
  versionId: Id<"skillVersions">;
  versionFingerprint?: string;
  files: Array<{ path: string; sha256: string }>;
  hasGeneratedBundleFingerprint?: boolean;
  existingEntries: Array<{
    id: Id<"skillVersionFingerprints">;
    fingerprint: string;
    kind?: "source" | "generated-bundle";
  }>;
};

type FingerprintBackfillPageResult = {
  items: FingerprintBackfillPageItem[];
  cursor: string | null;
  isDone: boolean;
};

type BadgeBackfillStats = {
  skillsScanned: number;
  skillsPatched: number;
  highlightsPatched: number;
};

type SkillBadgeTableBackfillStats = {
  skillsScanned: number;
  recordsInserted: number;
};

type BadgeBackfillPageItem = {
  skillId: Id<"skills">;
  ownerUserId: Id<"users">;
  createdAt?: number;
  updatedAt?: number;
  batch?: string;
  badges?: Doc<"skills">["badges"];
};

type BadgeBackfillPageResult = {
  items: BadgeBackfillPageItem[];
  cursor: string | null;
  isDone: boolean;
};

type BadgeKind = Doc<"skillBadges">["kind"];

export const getSkillFingerprintBackfillPageInternal = internalQuery({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<FingerprintBackfillPageResult> => {
    const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
    const { page, isDone, continueCursor } = await ctx.db
      .query("skillVersions")
      .order("asc")
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });

    const items: FingerprintBackfillPageItem[] = [];
    for (const version of page) {
      const existingEntries = await ctx.db
        .query("skillVersionFingerprints")
        .withIndex("by_version", (q) => q.eq("versionId", version._id))
        .take(20);

      const hasGeneratedBundleFingerprint = existingEntries.some(
        (entry) => entry.kind === "generated-bundle",
      );
      const normalizedFiles = version.files
        .filter((file) => !hasGeneratedBundleFingerprint || !isSkillCardPath(file.path))
        .map((file) => ({
          path: file.path,
          sha256: file.sha256,
        }));
      const sourceFingerprintEntries = existingEntries.filter(
        (entry) => entry.kind !== "generated-bundle",
      );

      const hasAnyEntry = sourceFingerprintEntries.length > 0;
      const entryFingerprints = new Set(sourceFingerprintEntries.map((entry) => entry.fingerprint));
      const hasFingerprintMismatch =
        typeof version.fingerprint === "string" &&
        hasAnyEntry &&
        (entryFingerprints.size !== 1 || !entryFingerprints.has(version.fingerprint));
      const needsFingerprintField = !version.fingerprint;
      const needsFingerprintEntry = !hasAnyEntry;

      if (!needsFingerprintField && !needsFingerprintEntry && !hasFingerprintMismatch) continue;

      items.push({
        skillId: version.skillId,
        versionId: version._id,
        versionFingerprint: version.fingerprint ?? undefined,
        files: normalizedFiles,
        hasGeneratedBundleFingerprint,
        existingEntries: sourceFingerprintEntries.map((entry) => ({
          id: entry._id,
          fingerprint: entry.fingerprint,
          kind: entry.kind === "source" ? "source" : undefined,
        })),
      });
    }

    return { items, cursor: continueCursor, isDone };
  },
});

export const applySkillFingerprintBackfillPatchInternal = internalMutation({
  args: {
    versionId: v.id("skillVersions"),
    fingerprint: v.string(),
    patchVersion: v.boolean(),
    replaceEntries: v.boolean(),
    existingEntryIds: v.optional(v.array(v.id("skillVersionFingerprints"))),
  },
  handler: async (ctx, args) => {
    const version = await ctx.db.get(args.versionId);
    if (!version) return { ok: false as const, reason: "missingVersion" as const };

    const now = Date.now();

    if (args.patchVersion) {
      await ctx.db.patch(version._id, { fingerprint: args.fingerprint });
    }

    if (args.replaceEntries) {
      const existing = args.existingEntryIds ?? [];
      for (const id of existing) {
        await ctx.db.delete(id);
      }

      await ctx.db.insert("skillVersionFingerprints", {
        skillId: version.skillId,
        versionId: version._id,
        fingerprint: args.fingerprint,
        kind: "source",
        createdAt: now,
      });
    }

    return { ok: true as const };
  },
});

export type FingerprintBackfillActionArgs = {
  dryRun?: boolean;
  batchSize?: number;
  maxBatches?: number;
};

export type FingerprintBackfillActionResult = { ok: true; stats: FingerprintBackfillStats };

export async function backfillSkillFingerprintsInternalHandler(
  ctx: ActionCtx,
  args: FingerprintBackfillActionArgs,
): Promise<FingerprintBackfillActionResult> {
  const dryRun = Boolean(args.dryRun);
  const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
  const maxBatches = clampInt(args.maxBatches ?? DEFAULT_MAX_BATCHES, 1, MAX_MAX_BATCHES);

  const totals: FingerprintBackfillStats = {
    versionsScanned: 0,
    versionsPatched: 0,
    fingerprintsInserted: 0,
    fingerprintMismatches: 0,
  };

  let cursor: string | null = null;
  let isDone = false;

  for (let i = 0; i < maxBatches; i++) {
    const page = (await ctx.runQuery(internal.maintenance.getSkillFingerprintBackfillPageInternal, {
      cursor: cursor ?? undefined,
      batchSize,
    })) as FingerprintBackfillPageResult;

    cursor = page.cursor;
    isDone = page.isDone;

    for (const item of page.items) {
      totals.versionsScanned++;

      const fingerprint = await hashSkillFiles(
        item.files.filter(
          (file) => !item.hasGeneratedBundleFingerprint || !isSkillCardPath(file.path),
        ),
      );

      const sourceEntries = item.existingEntries.filter(
        (entry) => entry.kind !== "generated-bundle",
      );
      const existingFingerprints = new Set(sourceEntries.map((entry) => entry.fingerprint));
      const hasAnyEntry = sourceEntries.length > 0;
      const entryIsCorrect =
        hasAnyEntry && existingFingerprints.size === 1 && existingFingerprints.has(fingerprint);
      const versionFingerprintIsCorrect = item.versionFingerprint === fingerprint;

      if (hasAnyEntry && !entryIsCorrect) totals.fingerprintMismatches++;

      const shouldPatchVersion = !versionFingerprintIsCorrect;
      const shouldReplaceEntries = !entryIsCorrect;
      if (!shouldPatchVersion && !shouldReplaceEntries) continue;

      if (shouldPatchVersion) totals.versionsPatched++;
      if (shouldReplaceEntries) totals.fingerprintsInserted++;

      if (dryRun) continue;

      await ctx.runMutation(internal.maintenance.applySkillFingerprintBackfillPatchInternal, {
        versionId: item.versionId,
        fingerprint,
        patchVersion: shouldPatchVersion,
        replaceEntries: shouldReplaceEntries,
        existingEntryIds: shouldReplaceEntries ? sourceEntries.map((entry) => entry.id) : [],
      });
    }

    if (isDone) break;
  }

  if (!isDone) {
    throw new ConvexError("Backfill incomplete (maxBatches reached)");
  }

  return { ok: true as const, stats: totals };
}

export const backfillSkillFingerprintsInternal = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
  },
  handler: backfillSkillFingerprintsInternalHandler,
});

export const backfillSkillFingerprints: ReturnType<typeof action> = action({
  args: {
    dryRun: v.optional(v.boolean()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<FingerprintBackfillActionResult> => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    return ctx.runAction(
      internal.maintenance.backfillSkillFingerprintsInternal,
      args,
    ) as Promise<FingerprintBackfillActionResult>;
  },
});

export const scheduleBackfillSkillFingerprints: ReturnType<typeof action> = action({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    await ctx.scheduler.runAfter(0, internal.maintenance.backfillSkillFingerprintsInternal, {
      dryRun: Boolean(args.dryRun),
      batchSize: DEFAULT_BATCH_SIZE,
      maxBatches: DEFAULT_MAX_BATCHES,
    });
    return { ok: true as const };
  },
});

export const getSkillBadgeBackfillPageInternal = internalQuery({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<BadgeBackfillPageResult> => {
    const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
    const { page, isDone, continueCursor } = await ctx.db
      .query("skills")
      .order("asc")
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });

    const items: BadgeBackfillPageItem[] = page.map((skill) => ({
      skillId: skill._id,
      ownerUserId: skill.ownerUserId,
      createdAt: skill.createdAt ?? undefined,
      updatedAt: skill.updatedAt ?? undefined,
      batch: skill.batch ?? undefined,
      badges: skill.badges ?? undefined,
    }));

    return { items, cursor: continueCursor, isDone };
  },
});

export const applySkillBadgeBackfillPatchInternal = internalMutation({
  args: {
    skillId: v.id("skills"),
    badges: v.optional(
      v.object({
        redactionApproved: v.optional(
          v.object({
            byUserId: v.id("users"),
            at: v.number(),
          }),
        ),
        highlighted: v.optional(
          v.object({
            byUserId: v.id("users"),
            at: v.number(),
          }),
        ),
        official: v.optional(
          v.object({
            byUserId: v.id("users"),
            at: v.number(),
          }),
        ),
        deprecated: v.optional(
          v.object({
            byUserId: v.id("users"),
            at: v.number(),
          }),
        ),
      }),
    ),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.skillId, { badges: args.badges ?? undefined, updatedAt: Date.now() });
    return { ok: true as const };
  },
});

export const upsertSkillBadgeRecordInternal = internalMutation({
  args: {
    skillId: v.id("skills"),
    kind: v.union(
      v.literal("highlighted"),
      v.literal("official"),
      v.literal("deprecated"),
      v.literal("redactionApproved"),
    ),
    byUserId: v.id("users"),
    at: v.number(),
  },
  handler: async (ctx, args) => {
    const skill = await ctx.db.get(args.skillId);
    const syncDenormalizedBadge = async () => {
      if (!skill) return;
      await ctx.db.patch(args.skillId, {
        badges: {
          ...(skill.badges as Record<string, unknown> | undefined),
          [args.kind]: { byUserId: args.byUserId, at: args.at },
        },
      });
    };

    const existing = await ctx.db
      .query("skillBadges")
      .withIndex("by_skill_kind", (q) => q.eq("skillId", args.skillId).eq("kind", args.kind))
      .unique();
    if (existing) {
      await syncDenormalizedBadge();
      return { inserted: false as const };
    }
    // Restore persisted legacy membership even above the cap. Only a new
    // selection consumes capacity; an upgrade must not silently drop selections.
    if (
      args.kind === "highlighted" &&
      !skill?.badges?.highlighted &&
      skill?.batch !== "highlighted"
    ) {
      await assertFeaturedCapacity(ctx, "skill");
    }
    await ctx.db.insert("skillBadges", {
      skillId: args.skillId,
      kind: args.kind,
      byUserId: args.byUserId,
      at: args.at,
    });
    await syncDenormalizedBadge();
    return { inserted: true as const };
  },
});

export type BadgeBackfillActionArgs = {
  dryRun?: boolean;
  batchSize?: number;
  maxBatches?: number;
};

export type BadgeBackfillActionResult = { ok: true; stats: BadgeBackfillStats };

export async function backfillSkillBadgesInternalHandler(
  ctx: ActionCtx,
  args: BadgeBackfillActionArgs,
): Promise<BadgeBackfillActionResult> {
  const dryRun = Boolean(args.dryRun);
  const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
  const maxBatches = clampInt(args.maxBatches ?? DEFAULT_MAX_BATCHES, 1, MAX_MAX_BATCHES);

  const totals: BadgeBackfillStats = {
    skillsScanned: 0,
    skillsPatched: 0,
    highlightsPatched: 0,
  };

  let cursor: string | null = null;
  let isDone = false;

  for (let i = 0; i < maxBatches; i++) {
    const page = (await ctx.runQuery(internal.maintenance.getSkillBadgeBackfillPageInternal, {
      cursor: cursor ?? undefined,
      batchSize,
    })) as BadgeBackfillPageResult;

    cursor = page.cursor;
    isDone = page.isDone;

    for (const item of page.items) {
      totals.skillsScanned++;

      const shouldHighlight = item.batch === "highlighted" && !item.badges?.highlighted;
      if (!shouldHighlight) continue;

      totals.skillsPatched++;
      totals.highlightsPatched++;

      if (dryRun) continue;

      const at = item.updatedAt ?? item.createdAt ?? Date.now();
      await ctx.runMutation(internal.maintenance.applySkillBadgeBackfillPatchInternal, {
        skillId: item.skillId,
        badges: {
          ...item.badges,
          highlighted: {
            byUserId: item.ownerUserId,
            at,
          },
        },
      });
    }

    if (isDone) break;
  }

  if (!isDone) {
    throw new ConvexError("Backfill incomplete (maxBatches reached)");
  }

  return { ok: true as const, stats: totals };
}

export const backfillSkillBadgesInternal = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
  },
  handler: backfillSkillBadgesInternalHandler,
});

export const backfillSkillBadges: ReturnType<typeof action> = action({
  args: {
    dryRun: v.optional(v.boolean()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<BadgeBackfillActionResult> => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    return ctx.runAction(
      internal.maintenance.backfillSkillBadgesInternal,
      args,
    ) as Promise<BadgeBackfillActionResult>;
  },
});

export const scheduleBackfillSkillBadges: ReturnType<typeof action> = action({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    await ctx.scheduler.runAfter(0, internal.maintenance.backfillSkillBadgesInternal, {
      dryRun: Boolean(args.dryRun),
      batchSize: DEFAULT_BATCH_SIZE,
      maxBatches: DEFAULT_MAX_BATCHES,
    });
    return { ok: true as const };
  },
});

export type SkillBadgeTableBackfillActionResult = {
  ok: true;
  stats: SkillBadgeTableBackfillStats;
};

export async function backfillSkillBadgeTableInternalHandler(
  ctx: ActionCtx,
  args: BadgeBackfillActionArgs,
): Promise<SkillBadgeTableBackfillActionResult> {
  const dryRun = Boolean(args.dryRun);
  const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
  const maxBatches = clampInt(args.maxBatches ?? DEFAULT_MAX_BATCHES, 1, MAX_MAX_BATCHES);

  const totals: SkillBadgeTableBackfillStats = {
    skillsScanned: 0,
    recordsInserted: 0,
  };

  let cursor: string | null = null;
  let isDone = false;

  for (let i = 0; i < maxBatches; i++) {
    const page = (await ctx.runQuery(internal.maintenance.getSkillBadgeBackfillPageInternal, {
      cursor: cursor ?? undefined,
      batchSize,
    })) as BadgeBackfillPageResult;

    cursor = page.cursor;
    isDone = page.isDone;

    for (const item of page.items) {
      totals.skillsScanned++;
      const badges = item.badges ?? {};
      const entries: Array<{ kind: BadgeKind; byUserId: Id<"users">; at: number }> = [];

      if (badges.redactionApproved) {
        entries.push({
          kind: "redactionApproved",
          byUserId: badges.redactionApproved.byUserId,
          at: badges.redactionApproved.at,
        });
      }

      if (badges.official) {
        entries.push({
          kind: "official",
          byUserId: badges.official.byUserId,
          at: badges.official.at,
        });
      }

      if (badges.deprecated) {
        entries.push({
          kind: "deprecated",
          byUserId: badges.deprecated.byUserId,
          at: badges.deprecated.at,
        });
      }

      const highlighted =
        badges.highlighted ??
        (item.batch === "highlighted"
          ? {
              byUserId: item.ownerUserId,
              at: item.updatedAt ?? item.createdAt ?? Date.now(),
            }
          : undefined);

      if (highlighted) {
        entries.push({
          kind: "highlighted",
          byUserId: highlighted.byUserId,
          at: highlighted.at,
        });
      }

      if (dryRun) continue;

      for (const entry of entries) {
        const result = await ctx.runMutation(internal.maintenance.upsertSkillBadgeRecordInternal, {
          skillId: item.skillId,
          kind: entry.kind,
          byUserId: entry.byUserId,
          at: entry.at,
        });
        if (result.inserted) {
          totals.recordsInserted++;
        }
      }
    }

    if (isDone) break;
  }

  if (!isDone) {
    throw new ConvexError("Backfill incomplete (maxBatches reached)");
  }

  return { ok: true as const, stats: totals };
}

export const backfillSkillBadgeTableInternal = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
  },
  handler: backfillSkillBadgeTableInternalHandler,
});

export const backfillSkillBadgeTable: ReturnType<typeof action> = action({
  args: {
    dryRun: v.optional(v.boolean()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<SkillBadgeTableBackfillActionResult> => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    return ctx.runAction(
      internal.maintenance.backfillSkillBadgeTableInternal,
      args,
    ) as Promise<SkillBadgeTableBackfillActionResult>;
  },
});

export const scheduleBackfillSkillBadgeTable: ReturnType<typeof action> = action({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    await ctx.scheduler.runAfter(0, internal.maintenance.backfillSkillBadgeTableInternal, {
      dryRun: Boolean(args.dryRun),
      batchSize: DEFAULT_BATCH_SIZE,
      maxBatches: DEFAULT_MAX_BATCHES,
    });
    return { ok: true as const };
  },
});

type EmptySkillCleanupPageItem = {
  skillId: Id<"skills">;
  slug: string;
  ownerUserId: Id<"users">;
  latestVersionId?: Id<"skillVersions">;
  softDeletedAt?: number;
  moderationReason?: string;
  summary?: string;
};

type EmptySkillCleanupPageResult = {
  items: EmptySkillCleanupPageItem[];
  cursor: string | null;
  isDone: boolean;
};

type EmptySkillCleanupStats = {
  skillsScanned: number;
  skillsEvaluated: number;
  emptyDetected: number;
  skillsDeleted: number;
  missingLatestVersion: number;
  missingVersionDoc: number;
  missingReadme: number;
  missingStorageBlob: number;
  skippedLargeReadme: number;
};

type EmptySkillCleanupNomination = {
  userId: Id<"users">;
  handle: string | null;
  emptySkillCount: number;
  sampleSlugs: string[];
};

export type EmptySkillCleanupActionArgs = {
  cursor?: string;
  dryRun?: boolean;
  batchSize?: number;
  maxBatches?: number;
  maxReadmeBytes?: number;
  nominationThreshold?: number;
};

export type EmptySkillCleanupActionResult = {
  ok: true;
  cursor: string | null;
  isDone: boolean;
  stats: EmptySkillCleanupStats;
  nominations: EmptySkillCleanupNomination[];
};

export const getEmptySkillCleanupPageInternal = internalQuery({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<EmptySkillCleanupPageResult> => {
    const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
    const { page, isDone, continueCursor } = await ctx.db
      .query("skills")
      .order("asc")
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });

    return {
      items: page.map((skill) => ({
        skillId: skill._id,
        slug: skill.slug,
        ownerUserId: skill.ownerUserId,
        latestVersionId: skill.latestVersionId,
        softDeletedAt: skill.softDeletedAt,
        moderationReason: skill.moderationReason,
        summary: skill.summary,
      })),
      cursor: continueCursor,
      isDone,
    };
  },
});

export const applyEmptySkillCleanupInternal = internalMutation({
  args: {
    skillId: v.id("skills"),
    reason: v.string(),
    quality: qualitySummaryValidator,
  },
  handler: async (ctx, args) => {
    const skill = await ctx.db.get(args.skillId);
    if (!skill) return { deleted: false as const, reason: "missing_skill" as const };
    if (skill.softDeletedAt) return { deleted: false as const, reason: "already_deleted" as const };

    const now = Date.now();
    await ctx.db.patch(skill._id, {
      softDeletedAt: now,
      moderationStatus: "hidden",
      moderationReason: "quality.empty.backfill",
      moderationNotes: args.reason,
      quality: {
        score: args.quality.score,
        decision: "reject",
        trustTier: args.quality.trustTier,
        similarRecentCount: 0,
        reason: args.reason,
        signals: args.quality.signals,
        evaluatedAt: now,
      },
      updatedAt: now,
    });

    await ctx.db.insert("auditLogs", {
      actorUserId: skill.ownerUserId,
      action: "skill.delete.empty.backfill",
      targetType: "skill",
      targetId: skill._id,
      metadata: {
        slug: skill.slug,
        score: args.quality.score,
        trustTier: args.quality.trustTier,
        signals: args.quality.signals,
      },
      createdAt: now,
    });

    return {
      deleted: true as const,
      ownerUserId: skill.ownerUserId,
      slug: skill.slug,
    };
  },
});

export const nominateUserForEmptySkillSpamInternal = internalMutation({
  args: {
    userId: v.id("users"),
    emptySkillCount: v.number(),
    sampleSlugs: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("auditLogs")
      .withIndex("by_target", (q) => q.eq("targetType", "user").eq("targetId", args.userId))
      .filter((q) => q.eq(q.field("action"), "user.ban.nomination.empty-skill-spam"))
      .first();
    if (existing) return { created: false as const };

    const now = Date.now();
    await ctx.db.insert("auditLogs", {
      actorUserId: args.userId,
      action: "user.ban.nomination.empty-skill-spam",
      targetType: "user",
      targetId: args.userId,
      metadata: {
        emptySkillCount: args.emptySkillCount,
        sampleSlugs: args.sampleSlugs.slice(0, 10),
      },
      createdAt: now,
    });

    return { created: true as const };
  },
});

export async function cleanupEmptySkillsInternalHandler(
  ctx: ActionCtx,
  args: EmptySkillCleanupActionArgs,
): Promise<EmptySkillCleanupActionResult> {
  const dryRun = args.dryRun !== false;
  const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
  const maxBatches = clampInt(args.maxBatches ?? DEFAULT_MAX_BATCHES, 1, MAX_MAX_BATCHES);
  const maxReadmeBytes = clampInt(
    args.maxReadmeBytes ?? DEFAULT_EMPTY_SKILL_MAX_README_BYTES,
    256,
    65536,
  );
  const nominationThreshold = clampInt(
    args.nominationThreshold ?? DEFAULT_EMPTY_SKILL_NOMINATION_THRESHOLD,
    1,
    100,
  );

  const totals: EmptySkillCleanupStats = {
    skillsScanned: 0,
    skillsEvaluated: 0,
    emptyDetected: 0,
    skillsDeleted: 0,
    missingLatestVersion: 0,
    missingVersionDoc: 0,
    missingReadme: 0,
    missingStorageBlob: 0,
    skippedLargeReadme: 0,
  };

  const ownerTrustCache = new Map<string, { trustTier: TrustTier; handle: string | null }>();
  const emptyByOwner = new Map<string, EmptySkillCleanupNomination>();

  let cursor: string | null = args.cursor ?? null;
  let isDone = false;
  const now = Date.now();

  for (let i = 0; i < maxBatches; i++) {
    const page = (await ctx.runQuery(internal.maintenance.getEmptySkillCleanupPageInternal, {
      cursor: cursor ?? undefined,
      batchSize,
    })) as EmptySkillCleanupPageResult;

    cursor = page.cursor;
    isDone = page.isDone;

    for (const item of page.items) {
      totals.skillsScanned++;
      if (item.softDeletedAt) continue;

      if (!item.latestVersionId) {
        totals.missingLatestVersion++;
        continue;
      }

      const version = (await ctx.runQuery(internal.skills.getVersionByIdInternal, {
        versionId: item.latestVersionId,
      })) as Doc<"skillVersions"> | null;
      if (!version) {
        totals.missingVersionDoc++;
        continue;
      }

      const readmeFile = version.files.find((file) => {
        const lower = file.path.toLowerCase();
        return lower === "skill.md" || lower === "skills.md";
      });
      if (!readmeFile) {
        totals.missingReadme++;
        continue;
      }

      if (readmeFile.size > maxReadmeBytes) {
        totals.skippedLargeReadme++;
        continue;
      }

      const blob = await ctx.storage.get(readmeFile.storageId);
      if (!blob) {
        totals.missingStorageBlob++;
        continue;
      }
      const readmeText = await blob.text();
      totals.skillsEvaluated++;

      const ownerKey = String(item.ownerUserId);
      let ownerTrust = ownerTrustCache.get(ownerKey);
      if (!ownerTrust) {
        const owner = (await ctx.runQuery(internal.users.getByIdInternal, {
          userId: item.ownerUserId,
        })) as Doc<"users"> | null;
        const ownerActivity = (await ctx.runQuery(internal.skills.getOwnerSkillActivityInternal, {
          ownerUserId: item.ownerUserId,
          limit: 60,
        })) as Array<{
          slug: string;
          summary?: string;
          createdAt: number;
          latestVersionId?: Id<"skillVersions">;
        }>;

        const ownerCreatedAt = owner?.createdAt ?? owner?._creationTime ?? now;
        ownerTrust = {
          trustTier: getTrustTier(now - ownerCreatedAt, ownerActivity.length),
          handle: owner?.handle ?? null,
        };
        ownerTrustCache.set(ownerKey, ownerTrust);
      }

      const qualitySignals = computeQualitySignals({
        readmeText,
        summary: item.summary ?? undefined,
      });
      const quality = evaluateQuality({
        signals: qualitySignals,
        trustTier: ownerTrust.trustTier,
        similarRecentCount: 0,
      });
      if (quality.decision !== "reject") continue;

      totals.emptyDetected++;

      const nomination = emptyByOwner.get(ownerKey) ?? {
        userId: item.ownerUserId,
        handle: ownerTrust.handle,
        emptySkillCount: 0,
        sampleSlugs: [],
      };
      nomination.emptySkillCount += 1;
      if (nomination.sampleSlugs.length < 10 && !nomination.sampleSlugs.includes(item.slug)) {
        nomination.sampleSlugs.push(item.slug);
      }
      emptyByOwner.set(ownerKey, nomination);

      if (dryRun) continue;

      const result = await ctx.runMutation(internal.maintenance.applyEmptySkillCleanupInternal, {
        skillId: item.skillId,
        reason: quality.reason,
        quality: {
          score: quality.score,
          trustTier: quality.trustTier,
          signals: quality.signals,
        },
      });
      if (result.deleted) totals.skillsDeleted++;
    }

    if (isDone) break;
  }

  const nominations = Array.from(emptyByOwner.values())
    .filter((entry) => entry.emptySkillCount >= nominationThreshold)
    .sort((a, b) => b.emptySkillCount - a.emptySkillCount);

  return {
    ok: true as const,
    cursor,
    isDone,
    stats: totals,
    nominations: nominations.slice(0, 200),
  };
}

export const cleanupEmptySkillsInternal = internalAction({
  args: {
    cursor: v.optional(v.string()),
    dryRun: v.optional(v.boolean()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
    maxReadmeBytes: v.optional(v.number()),
    nominationThreshold: v.optional(v.number()),
  },
  handler: cleanupEmptySkillsInternalHandler,
});

export const cleanupEmptySkills: ReturnType<typeof action> = action({
  args: {
    cursor: v.optional(v.string()),
    dryRun: v.optional(v.boolean()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
    maxReadmeBytes: v.optional(v.number()),
    nominationThreshold: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<EmptySkillCleanupActionResult> => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    return ctx.runAction(internal.maintenance.cleanupEmptySkillsInternal, args);
  },
});

type EmptySkillBanNominationStats = {
  skillsScanned: number;
  usersFlagged: number;
  nominationsCreated: number;
  nominationsExisting: number;
};

export type EmptySkillBanNominationActionArgs = {
  cursor?: string;
  batchSize?: number;
  maxBatches?: number;
  nominationThreshold?: number;
};

export type EmptySkillBanNominationActionResult = {
  ok: true;
  cursor: string | null;
  isDone: boolean;
  stats: EmptySkillBanNominationStats;
  nominations: EmptySkillCleanupNomination[];
};

export async function nominateEmptySkillSpammersInternalHandler(
  ctx: ActionCtx,
  args: EmptySkillBanNominationActionArgs,
): Promise<EmptySkillBanNominationActionResult> {
  const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
  const maxBatches = clampInt(args.maxBatches ?? DEFAULT_MAX_BATCHES, 1, MAX_MAX_BATCHES);
  const nominationThreshold = clampInt(
    args.nominationThreshold ?? DEFAULT_EMPTY_SKILL_NOMINATION_THRESHOLD,
    1,
    100,
  );

  const totals: EmptySkillBanNominationStats = {
    skillsScanned: 0,
    usersFlagged: 0,
    nominationsCreated: 0,
    nominationsExisting: 0,
  };

  const ownerHandleCache = new Map<string, string | null>();
  const emptyByOwner = new Map<string, EmptySkillCleanupNomination>();

  let cursor: string | null = args.cursor ?? null;
  let isDone = false;

  for (let i = 0; i < maxBatches; i++) {
    const page = (await ctx.runQuery(internal.maintenance.getEmptySkillCleanupPageInternal, {
      cursor: cursor ?? undefined,
      batchSize,
    })) as EmptySkillCleanupPageResult;

    cursor = page.cursor;
    isDone = page.isDone;

    for (const item of page.items) {
      totals.skillsScanned++;
      if (!item.softDeletedAt) continue;
      if (item.moderationReason !== "quality.empty.backfill") continue;

      const ownerKey = String(item.ownerUserId);
      let handle = ownerHandleCache.get(ownerKey);
      if (handle === undefined) {
        const owner = (await ctx.runQuery(internal.users.getByIdInternal, {
          userId: item.ownerUserId,
        })) as Doc<"users"> | null;
        handle = owner?.handle ?? null;
        ownerHandleCache.set(ownerKey, handle);
      }

      const nomination = emptyByOwner.get(ownerKey) ?? {
        userId: item.ownerUserId,
        handle,
        emptySkillCount: 0,
        sampleSlugs: [],
      };
      nomination.emptySkillCount += 1;
      if (nomination.sampleSlugs.length < 10 && !nomination.sampleSlugs.includes(item.slug)) {
        nomination.sampleSlugs.push(item.slug);
      }
      emptyByOwner.set(ownerKey, nomination);
    }

    if (isDone) break;
  }

  const nominations = Array.from(emptyByOwner.values())
    .filter((entry) => entry.emptySkillCount >= nominationThreshold)
    .sort((a, b) => b.emptySkillCount - a.emptySkillCount);
  totals.usersFlagged = nominations.length;

  if (isDone) {
    for (const nomination of nominations) {
      const result = await ctx.runMutation(
        internal.maintenance.nominateUserForEmptySkillSpamInternal,
        {
          userId: nomination.userId,
          emptySkillCount: nomination.emptySkillCount,
          sampleSlugs: nomination.sampleSlugs,
        },
      );
      if (result.created) totals.nominationsCreated++;
      else totals.nominationsExisting++;
    }
  }

  return {
    ok: true as const,
    cursor,
    isDone,
    stats: totals,
    nominations: nominations.slice(0, 200),
  };
}

export const nominateEmptySkillSpammersInternal = internalAction({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
    nominationThreshold: v.optional(v.number()),
  },
  handler: nominateEmptySkillSpammersInternalHandler,
});

export const nominateEmptySkillSpammers: ReturnType<typeof action> = action({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
    nominationThreshold: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<EmptySkillBanNominationActionResult> => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    return ctx.runAction(internal.maintenance.nominateEmptySkillSpammersInternal, args);
  },
});

// Sync skillBadges table → denormalized skill.badges field.
// Run after deploying the badge-read removal to ensure all skills
// have up-to-date badges on the skill doc itself.
export const backfillDenormalizedBadgesInternal = internalMutation({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const batchSize = clampInt(args.batchSize ?? 100, 10, 200);
    const { page, continueCursor, isDone } = await ctx.db
      .query("skills")
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });

    let patched = 0;
    for (const skill of page) {
      const records = await ctx.db
        .query("skillBadges")
        .withIndex("by_skill", (q) => q.eq("skillId", skill._id))
        .take(10);

      // Build canonical badge map from the table
      const canonical: Record<string, { byUserId: Id<"users">; at: number }> = {};
      for (const r of records) {
        canonical[r.kind] = { byUserId: r.byUserId, at: r.at };
      }

      // Compare with existing denormalized badges (keys + values)
      const existing = (skill.badges ?? {}) as Record<
        string,
        { byUserId?: Id<"users">; at?: number } | undefined
      >;
      const canonicalKeys = Object.keys(canonical);
      const existingKeys = Object.keys(existing).filter((k) => existing[k] !== undefined);
      const needsPatch =
        canonicalKeys.length !== existingKeys.length ||
        canonicalKeys.some((k) => {
          const current = existing[k];
          const next = canonical[k];
          return !current || current.byUserId !== next.byUserId || current.at !== next.at;
        });

      if (needsPatch) {
        await ctx.db.patch(skill._id, { badges: canonical });
        patched++;
      }
    }

    if (!isDone) {
      await ctx.scheduler.runAfter(0, internal.maintenance.backfillDenormalizedBadgesInternal, {
        cursor: continueCursor,
        batchSize: args.batchSize,
      });
    }

    return { patched, isDone, scanned: page.length };
  },
});

/**
 * Backfill `latestVersionSummary` on all skills. Cursor-based paginated mutation
 * that self-schedules until done. Reads each skill's latestVersionId, extracts
 * the summary fields, and patches the skill.
 *
 * Always reconciles against the current `latestVersionId` — if the summary is
 * stale (e.g. from a tag retarget), it will be rewritten. To force a full
 * re-backfill, simply re-run the function; every row is re-evaluated.
 */
export const backfillLatestVersionSummaryInternal = internalMutation({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const batchSize = clampInt(args.batchSize ?? 50, 10, 200);
    const { page, continueCursor, isDone } = await ctx.db
      .query("skills")
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });

    let patched = 0;
    for (const skill of page) {
      if (!skill.latestVersionId) continue;
      const version = await ctx.db.get(skill.latestVersionId);
      if (!version) continue;

      const expected = {
        version: version.version,
        createdAt: version.createdAt,
        changelog: version.changelog,
        changelogSource: version.changelogSource,
        description: version.parsed?.frontmatter
          ? getFrontmatterValue(version.parsed.frontmatter, "description")?.trim() || undefined
          : undefined,
        clawdis: version.parsed?.clawdis,
      };

      // Skip if already in sync
      const existing = skill.latestVersionSummary;
      if (
        existing &&
        existing.version === expected.version &&
        existing.createdAt === expected.createdAt &&
        existing.changelog === expected.changelog &&
        existing.changelogSource === expected.changelogSource &&
        existing.description === expected.description &&
        JSON.stringify(existing.clawdis ?? null) === JSON.stringify(expected.clawdis ?? null)
      ) {
        continue;
      }

      await ctx.db.patch(skill._id, { latestVersionSummary: expected });
      patched++;
    }

    if (!isDone) {
      await ctx.scheduler.runAfter(0, internal.maintenance.backfillLatestVersionSummaryInternal, {
        cursor: continueCursor,
        batchSize: args.batchSize,
      });
    }

    return { patched, isDone, scanned: page.length };
  },
});

export const backfillSkillSearchDigestModerationVerdictsInternal = internalMutation({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const batchSize = clampInt(args.batchSize ?? 100, 10, 200);
    const dryRun = args.dryRun ?? false;
    const { page, continueCursor, isDone } = await ctx.db
      .query("skillSearchDigest")
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });

    let patched = 0;
    let missingSkills = 0;
    for (const digest of page) {
      const skill = await ctx.db.get(digest.skillId);
      if (!skill) {
        missingSkills++;
        continue;
      }
      if (digest.moderationVerdict === skill.moderationVerdict) continue;

      patched++;
      if (!dryRun) {
        await ctx.db.patch(digest._id, {
          moderationVerdict: skill.moderationVerdict,
          updatedAt: skill.updatedAt,
        });
      }
    }

    if (!dryRun && !isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.maintenance.backfillSkillSearchDigestModerationVerdictsInternal,
        {
          cursor: continueCursor,
          batchSize: args.batchSize,
          dryRun,
        },
      );
    }

    return {
      scanned: page.length,
      patched,
      missingSkills,
      cursor: continueCursor,
      isDone,
      dryRun,
    };
  },
});

export const backfillSkillSearchDigestModerationVerdicts: ReturnType<typeof action> = action({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    return await ctx.runMutation(
      internal.maintenance.backfillSkillSearchDigestModerationVerdictsInternal,
      args,
    );
  },
});

const SKILL_SEARCH_DIGEST_FIRST_TOKEN_BACKFILL_CONFIRM =
  "backfill-skill-search-digest-first-tokens" as const;
const SKILLS_SH_MIRROR_DIGEST_FIRST_TOKEN_BACKFILL_CONFIRM =
  "backfill-skills-sh-mirror-digest-first-tokens" as const;

// Recompute the stored first-token fields on skillSearchDigest rows. Those values are
// produced by the search tokenizer, so a tokenizer change leaves already-written rows
// holding tokens the current search no longer looks for. Run once after deploying such a
// change, preview first:
//   npx convex run maintenance:backfillSkillSearchDigestFirstTokens --prod
//   npx convex run maintenance:backfillSkillSearchDigestFirstTokens \
//     '{"dryRun": false, "confirm": "backfill-skill-search-digest-first-tokens"}' --prod
export const backfillSkillSearchDigestFirstTokensInternal = internalMutation({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    delayMs: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const batchSize = clampInt(args.batchSize ?? 100, 10, 200);
    // Catalog search subscribes to skillSearchDigest, so batches are spaced out to keep the
    // backfill from driving reactive re-reads back to back.
    const delayMs = clampInt(args.delayMs ?? 500, 0, 60_000);
    // Preview unless the caller opts into applying, matching the catalog-digest resync
    // contract: an omitted argument must never start a table-wide write.
    const dryRun = args.dryRun !== false;
    if (!dryRun && args.confirm !== SKILL_SEARCH_DIGEST_FIRST_TOKEN_BACKFILL_CONFIRM) {
      throw new ConvexError(
        `Pass confirm="${SKILL_SEARCH_DIGEST_FIRST_TOKEN_BACKFILL_CONFIRM}" to apply.`,
      );
    }
    const { page, continueCursor, isDone } = await ctx.db
      .query("skillSearchDigest")
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });

    let patched = 0;
    let missingSkills = 0;
    for (const digest of page) {
      const skill = await ctx.db.get(digest.skillId);
      if (!skill) {
        missingSkills++;
        continue;
      }

      const normalizedSlugFirstToken = getFirstSearchToken(skill.slug);
      const normalizedDisplayNameFirstToken = getFirstSearchToken(skill.displayName);
      if (
        digest.normalizedSlugFirstToken === normalizedSlugFirstToken &&
        digest.normalizedDisplayNameFirstToken === normalizedDisplayNameFirstToken
      ) {
        continue;
      }

      patched++;
      if (!dryRun) {
        await ctx.db.patch(digest._id, {
          normalizedSlugFirstToken,
          normalizedDisplayNameFirstToken,
        });
      }
    }

    if (!dryRun && !isDone) {
      await ctx.scheduler.runAfter(
        delayMs,
        internal.maintenance.backfillSkillSearchDigestFirstTokensInternal,
        {
          cursor: continueCursor,
          batchSize: args.batchSize,
          delayMs: args.delayMs,
          dryRun,
          // Continuations re-enter the same guard, so the token has to travel with them.
          confirm: args.confirm,
        },
      );
    }

    return {
      scanned: page.length,
      patched,
      missingSkills,
      cursor: continueCursor,
      isDone,
      dryRun,
      confirmRequired: dryRun ? SKILL_SEARCH_DIGEST_FIRST_TOKEN_BACKFILL_CONFIRM : undefined,
    };
  },
});

export const backfillSkillSearchDigestFirstTokens: ReturnType<typeof action> = action({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    delayMs: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    return await ctx.runMutation(
      internal.maintenance.backfillSkillSearchDigestFirstTokensInternal,
      args,
    );
  },
});

// Recompute the stored first-token fields on skillsShMirrorDigests rows. The skills.sh
// mirror derives them through the same tokenizer as the native digest above, and external
// candidate search range-scans them, so a tokenizer change strands mirrored rows the same
// way. Run once after deploying such a change, preview first:
//   npx convex run maintenance:backfillSkillsShMirrorDigestFirstTokens --prod
//   npx convex run maintenance:backfillSkillsShMirrorDigestFirstTokens \
//     '{"dryRun": false, "confirm": "backfill-skills-sh-mirror-digest-first-tokens"}' --prod
export const backfillSkillsShMirrorDigestFirstTokensInternal = internalMutation({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    delayMs: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const batchSize = clampInt(args.batchSize ?? 100, 10, 200);
    // The catalog subscribes to mirrored rows too, so pages are spaced apart here as well.
    const delayMs = clampInt(args.delayMs ?? 500, 0, 60_000);
    // Same preview-then-confirm contract as the native backfill above.
    const dryRun = args.dryRun !== false;
    if (!dryRun && args.confirm !== SKILLS_SH_MIRROR_DIGEST_FIRST_TOKEN_BACKFILL_CONFIRM) {
      throw new ConvexError(
        `Pass confirm="${SKILLS_SH_MIRROR_DIGEST_FIRST_TOKEN_BACKFILL_CONFIRM}" to apply.`,
      );
    }
    const { page, continueCursor, isDone } = await ctx.db
      .query("skillsShMirrorDigests")
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });

    let patched = 0;
    for (const digest of page) {
      const normalizedSlugFirstToken = getMirrorFirstSearchToken(digest.slug);
      const normalizedDisplayNameFirstToken = getMirrorFirstSearchToken(digest.displayName);
      if (
        digest.normalizedSlugFirstToken === normalizedSlugFirstToken &&
        digest.normalizedDisplayNameFirstToken === normalizedDisplayNameFirstToken
      ) {
        continue;
      }

      patched++;
      if (!dryRun) {
        await ctx.db.patch(digest._id, {
          normalizedSlugFirstToken,
          normalizedDisplayNameFirstToken,
        });
      }
    }

    if (!dryRun && !isDone) {
      await ctx.scheduler.runAfter(
        delayMs,
        internal.maintenance.backfillSkillsShMirrorDigestFirstTokensInternal,
        {
          cursor: continueCursor,
          batchSize: args.batchSize,
          delayMs: args.delayMs,
          dryRun,
          confirm: args.confirm,
        },
      );
    }

    return {
      scanned: page.length,
      patched,
      cursor: continueCursor,
      isDone,
      dryRun,
      confirmRequired: dryRun ? SKILLS_SH_MIRROR_DIGEST_FIRST_TOKEN_BACKFILL_CONFIRM : undefined,
    };
  },
});

export const backfillSkillsShMirrorDigestFirstTokens: ReturnType<typeof action> = action({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    delayMs: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    return await ctx.runMutation(
      internal.maintenance.backfillSkillsShMirrorDigestFirstTokensInternal,
      args,
    );
  },
});

// Repair stale skill-level moderation that was sourced from a non-latest version.
// Run once after deploying the latest-version moderation fix:
//   npx convex run maintenance:backfillLatestSkillModeration --prod
export const backfillLatestSkillModeration: ReturnType<typeof action> = action({
  args: {
    batchSize: v.optional(v.number()),
    force: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    return await ctx.runMutation(internal.skills.backfillLatestSkillModerationInternal, args);
  },
});

/**
 * Backfill `isSuspicious` on all skills. Cursor-based paginated mutation
 * that self-schedules until done.
 */
export const backfillIsSuspiciousInternal = internalMutation({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const batchSize = clampInt(args.batchSize ?? 100, 10, 200);
    const { page, continueCursor, isDone } = await ctx.db
      .query("skills")
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });

    let patched = 0;
    for (const skill of page) {
      const expected = computeIsSuspicious(skill);
      if (skill.isSuspicious !== expected) {
        await ctx.db.patch(skill._id, { isSuspicious: expected });
        patched++;
      }
    }

    if (!isDone) {
      await ctx.scheduler.runAfter(0, internal.maintenance.backfillIsSuspiciousInternal, {
        cursor: continueCursor,
        batchSize: args.batchSize,
      });
    }

    return { patched, isDone, scanned: page.length };
  },
});

export const getSkillLineageCycleRepairPageInternal = internalQuery({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<SkillLineageCycleRepairPageResult> => {
    const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
    const { page, continueCursor, isDone } = await ctx.db
      .query("skills")
      .order("asc")
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });

    return {
      items: page
        .filter(
          (skill) => skill.canonicalSkillId === skill._id || skill.forkOf?.skillId === skill._id,
        )
        .map((skill) => ({ skillId: skill._id, slug: skill.slug })),
      scanned: page.length,
      cursor: continueCursor,
      isDone,
    };
  },
});

function parseSkillMergeTargetId(metadata: unknown): string | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const targetSkillId = (metadata as Record<string, unknown>).targetSkillId;
  return typeof targetSkillId === "string" ? targetSkillId : null;
}

export async function inspectSkillLineageCycleInternalHandler(
  ctx: Pick<QueryCtx | MutationCtx, "db">,
  skillId: Id<"skills">,
): Promise<SkillLineageCycleInspection> {
  const skill = await ctx.db.get(skillId);
  if (!skill) {
    return {
      status: "uncertain",
      skillId,
      slug: "<missing>",
      reason: "missing_skill",
    };
  }

  const hasSelfReference =
    skill.canonicalSkillId === skill._id || skill.forkOf?.skillId === skill._id;
  if (!hasSelfReference) {
    return {
      status: "uncertain",
      skillId,
      slug: skill.slug,
      reason: "no_self_reference",
    };
  }

  const isFinalShape =
    skill.softDeletedAt === undefined &&
    skill.canonicalSkillId !== undefined &&
    skill.canonicalSkillId !== skill._id &&
    skill.forkOf?.skillId === skill._id &&
    skill.forkOf.kind === "duplicate";
  const isSourceShape =
    skill.softDeletedAt !== undefined &&
    skill.moderationStatus === "hidden" &&
    skill.moderationReason === "owner.merged" &&
    skill.canonicalSkillId === skill._id &&
    skill.forkOf !== undefined &&
    skill.forkOf.skillId !== skill._id &&
    skill.forkOf.kind === "duplicate";
  if (!isFinalShape && !isSourceShape) {
    return {
      status: "uncertain",
      skillId,
      slug: skill.slug,
      reason: "unexpected_self_reference_shape",
    };
  }

  const linkedSkillId: Id<"skills"> | undefined = isFinalShape
    ? skill.canonicalSkillId
    : skill.forkOf?.skillId;
  if (!linkedSkillId || linkedSkillId === skill._id) {
    return {
      status: "uncertain",
      skillId,
      slug: skill.slug,
      reason: "unexpected_self_reference_shape",
    };
  }
  const linkedSkill: Doc<"skills"> | null = await ctx.db.get(linkedSkillId);
  if (linkedSkill === null) {
    return {
      status: "uncertain",
      skillId,
      slug: skill.slug,
      reason: "missing_linked_skill",
      linkedSkillId,
    };
  }

  const finalSkill: Doc<"skills"> = isFinalShape ? skill : linkedSkill;
  const sourceSkill: Doc<"skills"> = isSourceShape ? skill : linkedSkill;
  const pairMatches =
    finalSkill.softDeletedAt === undefined &&
    finalSkill.canonicalSkillId === sourceSkill._id &&
    finalSkill.forkOf?.skillId === finalSkill._id &&
    finalSkill.forkOf.kind === "duplicate" &&
    sourceSkill.softDeletedAt !== undefined &&
    sourceSkill.moderationStatus === "hidden" &&
    sourceSkill.moderationReason === "owner.merged" &&
    sourceSkill.canonicalSkillId === sourceSkill._id &&
    sourceSkill.forkOf?.skillId === finalSkill._id &&
    sourceSkill.forkOf.kind === "duplicate";
  if (!pairMatches) {
    return {
      status: "uncertain",
      skillId,
      slug: skill.slug,
      reason: "pair_shape_mismatch",
      linkedSkillId: linkedSkill._id,
      linkedSlug: linkedSkill.slug,
    };
  }

  const mergeAuditLogs = await ctx.db
    .query("auditLogs")
    .withIndex("by_target_action", (q) =>
      q.eq("targetType", "skill").eq("targetId", sourceSkill._id).eq("action", "skill.merge"),
    )
    .order("desc")
    .take(10);
  const matchingAudit = mergeAuditLogs.some(
    (log) =>
      log.createdAt === sourceSkill.forkOf?.at &&
      parseSkillMergeTargetId(log.metadata) === finalSkill._id,
  );
  if (!matchingAudit) {
    return {
      status: "uncertain",
      skillId,
      slug: skill.slug,
      reason: "missing_matching_merge_audit",
      linkedSkillId: linkedSkill._id,
      linkedSlug: linkedSkill.slug,
    };
  }

  if (isSourceShape) {
    return {
      status: "paired_source",
      skillId: sourceSkill._id,
      slug: sourceSkill.slug,
      finalSkillId: finalSkill._id,
      finalSlug: finalSkill.slug,
    };
  }

  return {
    status: "repairable",
    skillId: finalSkill._id,
    slug: finalSkill.slug,
    sourceSkillId: sourceSkill._id,
    sourceSlug: sourceSkill.slug,
  };
}

export const inspectSkillLineageCycleInternal = internalQuery({
  args: { skillId: v.id("skills") },
  handler: async (ctx, args): Promise<SkillLineageCycleInspection> =>
    inspectSkillLineageCycleInternalHandler(ctx, args.skillId),
});

export async function applySkillLineageCycleRepairInternalHandler(
  ctx: MutationCtx,
  args: {
    skillId: Id<"skills">;
    sourceSkillId: Id<"skills">;
  },
): Promise<{ repaired: true } | { repaired: false; reason: "changed_before_apply" }> {
  const inspection = await inspectSkillLineageCycleInternalHandler(ctx, args.skillId);
  if (inspection.status !== "repairable" || inspection.sourceSkillId !== args.sourceSkillId) {
    return {
      repaired: false as const,
      reason: "changed_before_apply" as const,
    };
  }

  const [finalSkill, sourceSkill] = await Promise.all([
    ctx.db.get(args.skillId),
    ctx.db.get(args.sourceSkillId),
  ]);
  if (!finalSkill || !sourceSkill || !sourceSkill.forkOf) {
    return {
      repaired: false as const,
      reason: "changed_before_apply" as const,
    };
  }

  const now = Date.now();
  await ctx.db.patch(finalSkill._id, {
    canonicalSkillId: undefined,
    forkOf: undefined,
    updatedAt: now,
  });
  await ctx.db.patch(sourceSkill._id, {
    canonicalSkillId: finalSkill._id,
    forkOf: {
      ...sourceSkill.forkOf,
      skillId: finalSkill._id,
    },
    updatedAt: now,
  });
  await ctx.db.insert("auditLogs", {
    action: "skill.lineage_cycle.repair",
    targetType: "skill",
    targetId: finalSkill._id,
    metadata: {
      repairVersion: "skill-lineage-cycle-2026-07-23",
      slug: finalSkill.slug,
      sourceSkillId: inspection.sourceSkillId,
      sourceSlug: inspection.sourceSlug,
      previousFinalCanonicalSkillId: finalSkill.canonicalSkillId,
      previousFinalForkOf: finalSkill.forkOf,
      previousSourceCanonicalSkillId: sourceSkill.canonicalSkillId,
      previousSourceForkOf: sourceSkill.forkOf,
    },
    createdAt: now,
  });

  return { repaired: true as const };
}

export const applySkillLineageCycleRepairInternal = internalMutation({
  args: {
    skillId: v.id("skills"),
    sourceSkillId: v.id("skills"),
  },
  handler: applySkillLineageCycleRepairInternalHandler,
});

// This is a paired relationship repair, not a table-wide shape migration. It stays in
// maintenance.ts so every write can revalidate both skill records and the merge audit.
export async function repairSkillLineageCyclesInternalHandler(
  ctx: ActionCtx,
  args: SkillLineageCycleRepairArgs,
): Promise<SkillLineageCycleRepairResult> {
  const dryRun = args.dryRun !== false;
  if (!dryRun && args.confirm !== SKILL_LINEAGE_CYCLE_REPAIR_CONFIRM) {
    throw new ConvexError(`Pass confirm="${SKILL_LINEAGE_CYCLE_REPAIR_CONFIRM}" to apply.`);
  }

  const batchSize = clampInt(args.batchSize ?? DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
  const maxBatches = clampInt(args.maxBatches ?? DEFAULT_MAX_BATCHES, 1, MAX_MAX_BATCHES);
  const stats: SkillLineageCycleRepairStats = {
    skillsScanned: 0,
    selfReferencesFound: 0,
    repairable: 0,
    pairedSources: 0,
    uncertain: 0,
    repaired: 0,
    changedBeforeApply: 0,
  };
  const samples: SkillLineageCycleRepairResult["samples"] = [];
  let cursor: string | null = args.cursor ?? null;
  let isDone = false;

  for (let batch = 0; batch < maxBatches; batch++) {
    const page = (await ctx.runQuery(internal.maintenance.getSkillLineageCycleRepairPageInternal, {
      cursor: cursor ?? undefined,
      batchSize,
    })) as SkillLineageCycleRepairPageResult;
    cursor = page.cursor;
    isDone = page.isDone;
    stats.skillsScanned += page.scanned;
    stats.selfReferencesFound += page.items.length;

    for (const item of page.items) {
      const inspection = (await ctx.runQuery(
        internal.maintenance.inspectSkillLineageCycleInternal,
        { skillId: item.skillId },
      )) as SkillLineageCycleInspection;

      if (inspection.status === "uncertain") {
        stats.uncertain++;
        if (samples.length < 200) samples.push(inspection);
        continue;
      }
      if (inspection.status === "paired_source") {
        stats.pairedSources++;
        if (samples.length < 200) samples.push(inspection);
        continue;
      }

      stats.repairable++;
      if (dryRun) {
        if (samples.length < 200) samples.push(inspection);
        continue;
      }

      const result = (await ctx.runMutation(
        internal.maintenance.applySkillLineageCycleRepairInternal,
        {
          skillId: inspection.skillId,
          sourceSkillId: inspection.sourceSkillId,
        },
      )) as { repaired: true } | { repaired: false; reason: "changed_before_apply" };
      if (result.repaired) {
        stats.repaired++;
        if (samples.length < 200) {
          samples.push({
            status: "repaired",
            skillId: inspection.skillId,
            slug: inspection.slug,
            sourceSkillId: inspection.sourceSkillId,
            sourceSlug: inspection.sourceSlug,
          });
        }
      } else {
        stats.changedBeforeApply++;
        if (samples.length < 200) {
          samples.push({
            status: "changed_before_apply",
            skillId: inspection.skillId,
            slug: inspection.slug,
            sourceSkillId: inspection.sourceSkillId,
            sourceSlug: inspection.sourceSlug,
          });
        }
      }
    }

    if (isDone) break;
  }

  return {
    ok: true,
    dryRun,
    ...(dryRun ? { confirmRequired: SKILL_LINEAGE_CYCLE_REPAIR_CONFIRM } : {}),
    cursor,
    isDone,
    stats,
    samples,
  };
}

export const repairSkillLineageCyclesInternal = internalAction({
  args: {
    cursor: v.optional(v.string()),
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
  },
  handler: repairSkillLineageCyclesInternalHandler,
});

export const getActivePublisherSlugInvariantPageInternal = internalQuery({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.number(),
  },
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("skills")
      .withIndex("by_owner_publisher_slug")
      .paginate({ cursor: args.cursor ?? null, numItems: clampInt(args.batchSize, 1, 200) });
    return {
      items: page.page.map((skill): ActivePublisherSlugScanRow => ({
        skillId: skill._id,
        ownerPublisherId: skill.ownerPublisherId,
        slug: skill.slug,
        active: !skill.softDeletedAt,
        latestVersionId: skill.latestVersionId,
        latestVersion: skill.latestVersionSummary?.version,
        moderationStatus: skill.moderationStatus ?? "unknown",
        canonicalSkillId: skill.canonicalSkillId,
        createdAt: skill.createdAt,
        updatedAt: skill.updatedAt,
      })),
      cursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});

function activePublisherSlugGroupKey(row: ActivePublisherSlugScanRow) {
  return row.ownerPublisherId ? `${row.ownerPublisherId}\u0000${row.slug}` : null;
}

function formatActivePublisherSlugDuplicateGroup(rows: ActivePublisherSlugScanRow[]) {
  const activeRows = rows.filter((row) => row.active);
  if (activeRows.length < 2 || !activeRows[0]?.ownerPublisherId) return null;
  return {
    ownerPublisherId: activeRows[0].ownerPublisherId,
    slug: activeRows[0].slug,
    activeSkillIds: activeRows.map((row) => row.skillId),
    skills: activeRows.map(({ active: _active, ...row }) => row),
  };
}

export const scanActivePublisherSlugDuplicatesInternal = internalAction({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    maxBatches: v.optional(v.number()),
    continuation: v.optional(
      v.object({
        key: v.string(),
        rows: v.array(activePublisherSlugScanRowValidator),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const batchSize = clampInt(args.batchSize ?? 200, 1, 200);
    const maxBatches = clampInt(args.maxBatches ?? 200, 1, 200);
    const findings: NonNullable<ReturnType<typeof formatActivePublisherSlugDuplicateGroup>>[] = [];
    let cursor: string | null = args.cursor ?? null;
    let currentKey = args.continuation?.key ?? null;
    let currentRows = (args.continuation?.rows ?? []) as ActivePublisherSlugScanRow[];
    let rowsScanned = 0;
    let isDone = false;

    const finishCurrentGroup = () => {
      const finding = formatActivePublisherSlugDuplicateGroup(currentRows);
      if (finding) findings.push(finding);
      currentRows = [];
    };

    for (let batch = 0; batch < maxBatches; batch++) {
      const page = (await ctx.runQuery(
        internal.maintenance.getActivePublisherSlugInvariantPageInternal,
        { cursor: cursor ?? undefined, batchSize },
      )) as {
        items: ActivePublisherSlugScanRow[];
        cursor: string | null;
        isDone: boolean;
      };
      cursor = page.cursor;
      isDone = page.isDone;
      rowsScanned += page.items.length;

      for (const row of page.items) {
        const key = activePublisherSlugGroupKey(row);
        if (key !== currentKey) {
          finishCurrentGroup();
          currentKey = key;
        }
        if (key && row.active) currentRows.push(row);
      }
      if (isDone) break;
    }

    if (isDone) finishCurrentGroup();
    return {
      ok: true as const,
      invariant: "one active skill per ownerPublisherId and slug",
      rowsScanned,
      duplicateGroupsFound: findings.length,
      findings,
      cursor,
      isDone,
      ...(!isDone && currentKey ? { continuation: { key: currentKey, rows: currentRows } } : {}),
    };
  },
});

export const inspectHeartflowDuplicateSkillsInternal = internalQuery({
  args: {},
  handler: async (ctx) => {
    return await Promise.all(
      HEARTFLOW_DUPLICATE_PAIRS.map(async (pair) => {
        const [source, target] = await Promise.all([
          ctx.db.get(pair.sourceSkillId),
          ctx.db.get(pair.targetSkillId),
        ]);
        const [sourceVersion, targetVersion] = await Promise.all([
          source?.latestVersionId ? ctx.db.get(source.latestVersionId) : null,
          target?.latestVersionId ? ctx.db.get(target.latestVersionId) : null,
        ]);
        const alreadyRepaired = Boolean(
          source?.softDeletedAt &&
          source.canonicalSkillId === target?._id &&
          source.forkOf?.skillId === target?._id,
        );
        const ready = Boolean(
          source &&
          target &&
          !source.softDeletedAt &&
          !target.softDeletedAt &&
          source.ownerPublisherId &&
          source.ownerPublisherId === target.ownerPublisherId &&
          source.slug === pair.slug &&
          target.slug === pair.slug &&
          source.latestVersionId === pair.expectedSourceVersionId &&
          target.latestVersionId === pair.expectedTargetVersionId &&
          targetVersion?.version === pair.expectedTargetVersion,
        );
        return {
          ...pair,
          status: alreadyRepaired
            ? ("already_repaired" as const)
            : ready
              ? ("ready" as const)
              : ("blocked" as const),
          source: source
            ? {
                skillId: source._id,
                ownerUserId: source.ownerUserId,
                ownerPublisherId: source.ownerPublisherId ?? null,
                slug: source.slug,
                version: sourceVersion?.version ?? null,
                softDeletedAt: source.softDeletedAt ?? null,
                canonicalSkillId: source.canonicalSkillId ?? null,
                stats: source.stats,
                statsInstallsAllTime: source.statsInstallsAllTime ?? null,
                createdAt: source.createdAt,
                updatedAt: source.updatedAt,
              }
            : null,
          target: target
            ? {
                skillId: target._id,
                ownerUserId: target.ownerUserId,
                ownerPublisherId: target.ownerPublisherId ?? null,
                slug: target.slug,
                version: targetVersion?.version ?? null,
                softDeletedAt: target.softDeletedAt ?? null,
                canonicalSkillId: target.canonicalSkillId ?? null,
                stats: target.stats,
                statsInstallsAllTime: target.statsInstallsAllTime ?? null,
                createdAt: target.createdAt,
                updatedAt: target.updatedAt,
              }
            : null,
        };
      }),
    );
  },
});

// Incident-specific and temporary: dry-run first, then apply only with the exact token.
// npx convex run maintenance:repairHeartflowDuplicateSkillsInternal '{}' --prod
export async function repairHeartflowDuplicateSkillsInternalHandler(
  ctx: ActionCtx,
  args: { dryRun?: boolean; confirm?: string },
): Promise<HeartflowDuplicateRepairResult> {
  const dryRun = args.dryRun !== false;
  if (!dryRun && args.confirm !== HEARTFLOW_DUPLICATE_REPAIR_CONFIRM) {
    throw new ConvexError(`Pass confirm="${HEARTFLOW_DUPLICATE_REPAIR_CONFIRM}" to apply.`);
  }
  const pairs = (await ctx.runQuery(
    internal.maintenance.inspectHeartflowDuplicateSkillsInternal,
    {},
  )) as HeartflowDuplicateInspection[];
  const blocked = pairs.filter((pair) => pair.status === "blocked");
  if (blocked.length > 0) {
    throw new ConvexError(`HeartFlow repair preflight blocked for ${blocked.length} pair(s).`);
  }
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      writesApplied: 0,
      confirmRequired: HEARTFLOW_DUPLICATE_REPAIR_CONFIRM,
      pairs,
    };
  }

  let writesApplied = 0;
  for (const pair of pairs) {
    if (pair.status === "already_repaired") continue;
    await ctx.runMutation(internal.skills.mergeSamePublisherDuplicateSkillByIdInternal, {
      sourceSkillId: pair.sourceSkillId,
      targetSkillId: pair.targetSkillId,
      expectedSlug: pair.slug,
      expectedSourceVersionId: pair.expectedSourceVersionId,
      expectedTargetVersionId: pair.expectedTargetVersionId,
      expectedTargetVersion: pair.expectedTargetVersion,
    });
    writesApplied++;
  }
  return { ok: true, dryRun: false, writesApplied, pairs };
}

export const repairHeartflowDuplicateSkillsInternal = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    confirm: v.optional(v.string()),
  },
  handler: repairHeartflowDuplicateSkillsInternalHandler,
});

function isActiveLegacyPublisherRepairUser(
  user: Doc<"users"> | null | undefined,
): user is Doc<"users"> {
  return Boolean(user && !user.deletedAt && !user.deactivatedAt && !user.purgedAt);
}

function nextLegacyPublisherOwnershipTargetPhase(
  phase: LegacyPublisherOwnershipTargetPhase,
): LegacyPublisherOwnershipTargetPhase | undefined {
  return phase === "skills" ? "packages" : undefined;
}

async function getExistingActivePersonalPublisher(
  ctx: Pick<MutationCtx, "db">,
  user: Doc<"users">,
) {
  if (user.personalPublisherId) {
    const publisher = await ctx.db.get(user.personalPublisherId);
    if (isPublisherActive(publisher)) return publisher;
  }
  const publisher = await getPersonalPublisherForUser(ctx, user._id);
  return isPublisherActive(publisher) ? publisher : null;
}

async function resolvePersonalPublisherForOwnershipRepair(
  ctx: Pick<MutationCtx, "db">,
  user: Doc<"users">,
  dryRun: boolean,
) {
  if (dryRun) {
    const existing = await getExistingActivePersonalPublisher(ctx, user);
    if (existing) return existing;
    const handle = derivePersonalPublisherHandle(user);
    const conflict = await getPublisherByHandle(ctx, handle);
    if (conflict && conflict.linkedUserId !== user._id) {
      throw new ConvexError(`Publisher handle "@${handle}" is already claimed`);
    }
    return null;
  }
  return await ensurePersonalPublisherForUser(ctx, user, {
    source: "maintenance.legacy_publisher_ownership",
  });
}

async function resolveLegacyPublisherOwnershipTargetUser(
  ctx: Pick<MutationCtx, "db">,
  args: { userId?: Id<"users">; handle?: string },
) {
  const user = args.userId
    ? await ctx.db.get(args.userId)
    : await getUserByHandleOrPersonalPublisher(ctx, args.handle);
  if (!user) throw new ConvexError("Target user not found");
  if (!isActiveLegacyPublisherRepairUser(user)) throw new ConvexError("Target user is inactive");
  return user;
}

async function patchLegacySkillOwnerPublisher(
  ctx: Pick<MutationCtx, "db">,
  skill: Doc<"skills">,
  publisherId: Id<"publishers">,
) {
  await ctx.db.patch(skill._id, { ownerPublisherId: publisherId });

  const aliases = await ctx.db
    .query("skillSlugAliases")
    .withIndex("by_skill", (q) => q.eq("skillId", skill._id))
    .collect();
  for (const alias of aliases) {
    if (alias.ownerPublisherId === publisherId) continue;
    await ctx.db.patch(alias._id, { ownerPublisherId: publisherId });
  }
}

async function patchLegacyPackageOwnerPublisher(
  ctx: Pick<MutationCtx, "db">,
  pkg: Doc<"packages">,
  publisherId: Id<"publishers">,
) {
  await ctx.db.patch(pkg._id, { ownerPublisherId: publisherId });
}

export async function repairLegacyPublisherOwnershipForUserHandler(
  ctx: MutationCtx,
  args: {
    userId?: Id<"users">;
    handle?: string;
    phase?: LegacyPublisherOwnershipTargetPhase;
    cursor?: string;
    batchSize?: number;
    delayMs?: number;
    dryRun?: boolean;
    scheduleNext?: boolean;
  },
): Promise<LegacyPublisherOwnershipForUserRepairResult> {
  const phase = args.phase ?? "skills";
  const dryRun = args.dryRun === true;
  const batchSize = clampInt(args.batchSize ?? 50, 1, 200);
  const delayMs = clampInt(args.delayMs ?? 500, 0, 60_000);
  const user = await resolveLegacyPublisherOwnershipTargetUser(ctx, args);
  const publisher = await resolvePersonalPublisherForOwnershipRepair(ctx, user, dryRun);
  if (!dryRun && !isPublisherActive(publisher)) {
    throw new ConvexError("Target personal publisher could not be repaired");
  }

  let scanned = 0;
  let repaired = 0;
  let skipped = 0;

  const page =
    phase === "skills"
      ? await ctx.db
          .query("skills")
          .withIndex("by_owner", (q) => q.eq("ownerUserId", user._id))
          .paginate({ cursor: args.cursor ?? null, numItems: batchSize })
      : await ctx.db
          .query("packages")
          .withIndex("by_owner", (q) => q.eq("ownerUserId", user._id))
          .paginate({ cursor: args.cursor ?? null, numItems: batchSize });

  for (const item of page.page) {
    scanned++;
    if (item.ownerPublisherId) {
      skipped++;
      continue;
    }
    if (dryRun) {
      repaired++;
      continue;
    }
    if (phase === "skills") {
      await patchLegacySkillOwnerPublisher(ctx, item as Doc<"skills">, publisher!._id);
    } else {
      await patchLegacyPackageOwnerPublisher(ctx, item as Doc<"packages">, publisher!._id);
    }
    repaired++;
  }

  const nextPhase = page.isDone ? nextLegacyPublisherOwnershipTargetPhase(phase) : phase;
  if (!dryRun && args.scheduleNext !== false && nextPhase) {
    await ctx.scheduler.runAfter(
      delayMs,
      internal.maintenance.repairLegacyPublisherOwnershipForUser,
      {
        userId: user._id,
        phase: nextPhase,
        cursor: page.isDone ? undefined : (page.continueCursor ?? undefined),
        batchSize: args.batchSize,
        delayMs: args.delayMs,
        scheduleNext: args.scheduleNext,
      },
    );
  }

  return {
    phase,
    dryRun,
    userId: user._id,
    handle: user.handle,
    publisherId: publisher?._id ?? null,
    scanned,
    repaired,
    skipped,
    errors: [],
    cursor: page.continueCursor,
    isDone: page.isDone,
    ...(nextPhase ? { nextPhase } : {}),
  };
}

// Targeted variant for production canaries and one-off account repair.
// Example:
//   npx convex run maintenance:repairLegacyPublisherOwnershipForUser '{"handle":"harrylabsj","dryRun":true,"scheduleNext":false}' --prod
export const repairLegacyPublisherOwnershipForUser = internalMutation({
  args: {
    userId: v.optional(v.id("users")),
    handle: v.optional(v.string()),
    phase: v.optional(v.union(v.literal("skills"), v.literal("packages"))),
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    delayMs: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
    scheduleNext: v.optional(v.boolean()),
  },
  handler: repairLegacyPublisherOwnershipForUserHandler,
});

function clampInt(value: number, min: number, max: number) {
  const rounded = Math.trunc(value);
  if (!Number.isFinite(rounded)) return min;
  return Math.min(max, Math.max(min, rounded));
}

// A bounded group must flip together: a table-wide migration would expose partial state.
export const consolidatePluginListings = internalMutation({
  args: consolidationArgs,
  handler: consolidateListings,
});
