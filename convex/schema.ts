import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  canonicalTrendingCardValidator,
  canonicalTrendingSourceRefValidator,
} from "./lib/canonicalTrending";
import {
  catalogClassificationConfidenceValidator,
  catalogClassificationResultValidator,
} from "./lib/catalogClassificationContract";
import { displayManifestStatusValidator, displayManifestValidator } from "./lib/displayManifest";
import { analyticsBuildValidator, analyticsSnapshotValidator } from "./lib/downloadAnalytics";
import { EMBEDDING_DIMENSIONS } from "./lib/embeddings";
import { endorAnalysisValidator } from "./lib/endorAnalysis";
import { editorialSelection, featuredPublication } from "./lib/featuredSelections";
import { storedFilesValidator } from "./lib/fileValidators";
import { installSource } from "./lib/installSource";
import {
  packageLeaderboardEntryValidator,
  skillLeaderboardEntryValidator,
} from "./lib/leaderboardEntry";
import { packageInspectorIssueInputValidator } from "./lib/packageInspectorFinding";
import {
  packageInspectorFailureValidator,
  packageInspectorOutcomeValidator,
} from "./lib/packageInspectorOutcome";
import { packagePublishTokenFields } from "./lib/packagePublishTokenValidators";
import {
  bundleManifestFormatValidator,
  packagePublishActorValidator,
  packageTemplateInventoryValidator,
} from "./lib/packageReleaseValidators";
import { sdkUsageEntry, sdkUsageScan } from "./lib/packageSdkUsageContract";
import {
  pluginCategoryClassificationValidator,
  pluginCategoryReviewValidator,
} from "./lib/pluginCategoryClassificationContract";
import { pluginPortalFormat, pluginPortalReceipt } from "./lib/pluginPortalContract";
import {
  publicationOutcomeAlertRuleValidator,
  publicationOutcomeClassValidator,
  publicationOutcomeValidator,
} from "./lib/publicationOutcomeContract";
import { storedTemporalBenchmarkValidator } from "./lib/publisherAbuseBenchmark";
import { publisherAbusePortfolioEvidenceValidator } from "./lib/publisherAbuseOwnerSynchronyContract";
import {
  publisherAbuseModelConfigValidator,
  publisherAbuseTemporalScoreValidator,
} from "./lib/publisherAbuseScoreContract";
import { searchDigestValidator } from "./lib/searchDigestContract";
import {
  searchArtifactKind,
  searchClassification,
  searchInsightSource,
  searchScope,
} from "./lib/searchInsights";
import { reportRequest } from "./lib/searchReportContract";
import {
  aigAnalysisValidator,
  skillSpectorAnalysisValidator,
  staticScanValidator,
  vtAnalysisValidator,
} from "./lib/securityAnalysisValidators";
import { skillEvaluationMetricsValidator } from "./lib/skillEvaluationMetrics";
import { skillPresentationValidator } from "./lib/skillPresentationValidator";
import { qualityAssessmentValidator } from "./lib/skillQualityContract";
import {
  skillsShMirrorDetailValidator,
  skillsShMirrorGithubPublicationValidator,
  skillsShMirrorScanChecksValidator,
  skillsShMirrorSourceRowValidator,
  skillsShMirrorStoredRowValidator,
} from "./lib/skillsShMirrorContract";
import {
  clawManifestSummaryValidator,
  templateDisplayBindingValidator,
  templateDisplayDataValidator,
} from "./lib/templateDisplayData";

export { skillSpectorAnalysisValidator } from "./lib/securityAnalysisValidators";

const PLATFORM_SKILL_LICENSE = "MIT-0" as const;

export const skillParsedMetadataValidator = v.object({
  frontmatter: v.record(v.string(), v.any()),
  metadata: v.optional(v.any()),
  clawdis: v.optional(v.any()),
  moltbot: v.optional(v.any()),
  license: v.optional(v.literal(PLATFORM_SKILL_LICENSE)),
  presentation: v.optional(skillPresentationValidator),
});

export const skillSourceProvenanceValidator = v.object({
  kind: v.literal("github"),
  url: v.string(),
  repo: v.string(),
  ref: v.string(),
  commit: v.string(),
  path: v.optional(v.string()),
  importedAt: v.number(),
});

const manualModerationOverride = v.object({
  verdict: v.literal("clean"),
  note: v.string(),
  reviewerUserId: v.id("users"),
  updatedAt: v.number(),
});

const depRegistryStatusValidator = v.union(
  v.literal("clean"),
  v.literal("suspicious"),
  v.literal("error"),
);

const depRegistryValidator = v.union(v.literal("pypi"), v.literal("npm"), v.literal("cargo"));

const depRegistryAnalysisValidator = v.object({
  status: depRegistryStatusValidator,
  results: v.array(
    v.object({
      name: v.string(),
      registry: depRegistryValidator,
      source: v.string(),
      exists: v.boolean(),
      httpStatus: v.optional(v.number()),
    }),
  ),
  notFoundPackages: v.array(v.string()),
  unresolvedPackages: v.array(v.string()),
  summary: v.string(),
  checkedAt: v.number(),
});

const llmAgenticRiskEvidenceValidator = v.object({
  path: v.string(),
  snippet: v.string(),
  explanation: v.string(),
});

const llmAgenticRiskFindingValidator = v.object({
  categoryId: v.string(),
  categoryLabel: v.string(),
  riskBucket: v.union(
    v.literal("abnormal_behavior_control"),
    v.literal("permission_boundary"),
    v.literal("sensitive_data_protection"),
  ),
  status: v.union(v.literal("none"), v.literal("note"), v.literal("concern")),
  severity: v.string(),
  confidence: v.union(v.literal("high"), v.literal("medium"), v.literal("low")),
  evidence: v.optional(llmAgenticRiskEvidenceValidator),
  userImpact: v.string(),
  recommendation: v.string(),
});

const llmRiskSummaryBucketValidator = v.object({
  status: v.union(v.literal("none"), v.literal("note"), v.literal("concern")),
  summary: v.string(),
  highestSeverity: v.optional(v.string()),
});

export const llmAnalysisValidator = v.object({
  status: v.string(),
  verdict: v.optional(v.string()),
  confidence: v.optional(v.string()),
  summary: v.optional(v.string()),
  dimensions: v.optional(
    v.array(
      v.object({
        name: v.string(),
        label: v.string(),
        rating: v.string(),
        detail: v.string(),
      }),
    ),
  ),
  guidance: v.optional(v.string()),
  findings: v.optional(v.string()),
  agenticRiskFindings: v.optional(v.array(llmAgenticRiskFindingValidator)),
  riskSummary: v.optional(
    v.object({
      abnormal_behavior_control: llmRiskSummaryBucketValidator,
      permission_boundary: llmRiskSummaryBucketValidator,
      sensitive_data_protection: llmRiskSummaryBucketValidator,
    }),
  ),
  model: v.optional(v.string()),
  checkedAt: v.number(),
});

const users = defineTable({
  name: v.optional(v.string()),
  image: v.optional(v.string()),
  email: v.optional(v.string()),
  emailVerificationTime: v.optional(v.number()),
  phone: v.optional(v.string()),
  phoneVerificationTime: v.optional(v.number()),
  isAnonymous: v.optional(v.boolean()),
  handle: v.optional(v.string()),
  displayName: v.optional(v.string()),
  bio: v.optional(v.string()),
  role: v.optional(v.union(v.literal("admin"), v.literal("moderator"), v.literal("user"))),
  githubCreatedAt: v.optional(v.number()),
  githubFetchedAt: v.optional(v.number()),
  githubProfileSyncedAt: v.optional(v.number()),
  githubOrgMembershipsSyncedAt: v.optional(v.number()),
  githubOrgMembershipsTruncated: v.optional(v.boolean()),
  trustedPublisher: v.optional(v.boolean()),
  publishedSkills: v.optional(v.number()),
  totalStars: v.optional(v.number()),
  totalDownloads: v.optional(v.number()),
  personalPublisherId: v.optional(v.id("publishers")),
  requiresModerationAt: v.optional(v.number()),
  requiresModerationReason: v.optional(v.string()),
  deactivatedAt: v.optional(v.number()),
  purgedAt: v.optional(v.number()),
  deletedAt: v.optional(v.number()),
  banReason: v.optional(v.string()),
  createdAt: v.optional(v.number()),
  updatedAt: v.optional(v.number()),
})
  .index("email", ["email"])
  .index("phone", ["phone"])
  .index("handle", ["handle"])
  .index("by_ban_reason_deleted_at", ["banReason", "deletedAt"])
  .index("by_deactivated_purged_at", ["deactivatedAt", "purgedAt"])
  .index("by_active_handle", ["deletedAt", "deactivatedAt", "handle"]);

const authSessions = defineTable({
  userId: v.id("users"),
  expirationTime: v.number(),
})
  .index("userId", ["userId"])
  .index("by_expiration_time", ["expirationTime"]);

const authRefreshTokens = defineTable({
  sessionId: v.id("authSessions"),
  expirationTime: v.number(),
  firstUsedTime: v.optional(v.number()),
  parentRefreshTokenId: v.optional(v.id("authRefreshTokens")),
})
  .index("sessionId", ["sessionId"])
  .index("sessionIdAndParentRefreshTokenId", ["sessionId", "parentRefreshTokenId"])
  .index("by_expiration_time", ["expirationTime"]);

const publishers = defineTable({
  kind: v.union(v.literal("user"), v.literal("org")),
  handle: v.string(),
  displayName: v.string(),
  bio: v.optional(v.string()),
  image: v.optional(v.string()),
  imageStorageId: v.optional(v.id("_storage")),
  githubHandle: v.optional(v.string()),
  githubOrgId: v.optional(v.string()),
  githubVerifiedAt: v.optional(v.number()),
  githubVerifiedByUserId: v.optional(v.id("users")),
  linkedUserId: v.optional(v.id("users")),
  trustedPublisher: v.optional(v.boolean()),
  publishedSkills: v.optional(v.number()),
  publishedPackages: v.optional(v.number()),
  totalInstalls: v.optional(v.number()),
  totalDownloads: v.optional(v.number()),
  totalStars: v.optional(v.number()),
  skillTotalInstalls: v.optional(v.number()),
  skillTotalDownloads: v.optional(v.number()),
  skillTotalStars: v.optional(v.number()),
  deactivatedAt: v.optional(v.number()),
  deletedAt: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_handle", ["handle"])
  .index("by_linked_user", ["linkedUserId"])
  .index("by_kind_handle", ["kind", "handle"])
  .index("by_active_kind_handle", ["deletedAt", "deactivatedAt", "kind", "handle"])
  .index("by_active_total_downloads", ["deletedAt", "deactivatedAt", "totalDownloads", "updatedAt"])
  .index("by_active_kind_total_downloads", [
    "deletedAt",
    "deactivatedAt",
    "kind",
    "totalDownloads",
    "updatedAt",
  ])
  .index("by_active_total_installs", ["deletedAt", "deactivatedAt", "totalInstalls", "updatedAt"])
  .index("by_active_kind_total_installs", [
    "deletedAt",
    "deactivatedAt",
    "kind",
    "totalInstalls",
    "updatedAt",
  ]);

const githubOrgMemberships = defineTable({
  userId: v.id("users"),
  githubOrgId: v.string(),
  login: v.string(),
  avatarUrl: v.optional(v.string()),
  role: v.union(v.literal("admin"), v.literal("member")),
  syncedAt: v.number(),
})
  .index("by_user", ["userId"])
  .index("by_user_and_github_org", ["userId", "githubOrgId"]);

const publisherMembers = defineTable({
  publisherId: v.id("publishers"),
  userId: v.id("users"),
  role: v.union(v.literal("owner"), v.literal("admin"), v.literal("publisher")),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_publisher", ["publisherId"])
  .index("by_publisher_and_role", ["publisherId", "role"])
  .index("by_user", ["userId"])
  .index("by_publisher_user", ["publisherId", "userId"]);

const publisherInvites = defineTable({
  publisherId: v.id("publishers"),
  inviterUserId: v.id("users"),
  targetHandle: v.string(),
  targetUserId: v.optional(v.id("users")),
  role: v.union(v.literal("owner"), v.literal("admin"), v.literal("publisher")),
  status: v.union(
    v.literal("pending"),
    v.literal("accepted"),
    v.literal("declined"),
    v.literal("revoked"),
  ),
  createdAt: v.number(),
  updatedAt: v.number(),
  expiresAt: v.number(),
  acceptedAt: v.optional(v.number()),
  acceptedByUserId: v.optional(v.id("users")),
  declinedAt: v.optional(v.number()),
  declinedByUserId: v.optional(v.id("users")),
  revokedAt: v.optional(v.number()),
  revokedByUserId: v.optional(v.id("users")),
})
  .index("by_publisher_status_expires", ["publisherId", "status", "expiresAt"])
  .index("by_publisher_target_status_expires", [
    "publisherId",
    "targetHandle",
    "status",
    "expiresAt",
  ])
  .index("by_publisher_target_user_status_expires", [
    "publisherId",
    "targetUserId",
    "status",
    "expiresAt",
  ])
  .index("by_target_handle_status_expires", ["targetHandle", "status", "expiresAt"])
  .index("by_target_user_status_expires", ["targetUserId", "status", "expiresAt"])
  .index("by_expires_at", ["expiresAt"]);

const publisherImageUploadTickets = defineTable({
  publisherId: v.id("publishers"),
  userId: v.id("users"),
  createdAt: v.number(),
  expiresAt: v.number(),
  usedAt: v.optional(v.number()),
  storageId: v.optional(v.id("_storage")),
}).index("by_publisher_user", ["publisherId", "userId"]);

const skillPublishUploadTickets = defineTable({
  userId: v.id("users"),
  path: v.string(),
  size: v.number(),
  sha256: v.string(),
  contentType: v.optional(v.string()),
  storageId: v.optional(v.id("_storage")),
  createdAt: v.number(),
  expiresAt: v.number(),
  usedAt: v.optional(v.number()),
})
  .index("by_user", ["userId"])
  .index("by_expires_at", ["expiresAt"]);

const officialPublishers = defineTable({
  publisherId: v.id("publishers"),
  reason: v.optional(v.string()),
  createdByUserId: v.optional(v.id("users")),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_publisher", ["publisherId"])
  .index("by_created", ["createdAt"]);

const githubSkillSourceInvalidSkillValidator = v.object({
  slug: v.string(),
  path: v.string(),
  displayName: v.string(),
  error: v.string(),
});

const githubSkillSourceIssueValidator = v.object({
  slug: v.string(),
  path: v.string(),
  displayName: v.string(),
  kind: v.union(v.literal("invalid_slug"), v.literal("slug_conflict")),
  severity: v.union(v.literal("error"), v.literal("warning")),
  message: v.string(),
  existingOwnerHandle: v.optional(v.string()),
});

const githubSkillSources = defineTable({
  repo: v.string(),
  ownerPublisherId: v.optional(v.id("publishers")),
  // Retains the last owner across disconnects so generic sync cannot silently
  // transfer a source by reconnecting its ownerless row.
  disconnectedOwnerPublisherId: v.optional(v.id("publishers")),
  githubRepositoryId: v.optional(v.string()),
  githubOwnerId: v.optional(v.string()),
  authorizationStatus: v.optional(v.union(v.literal("active"), v.literal("revoked"))),
  authorizationCheckedAt: v.optional(v.number()),
  authorizationError: v.optional(v.string()),
  defaultBranch: v.optional(v.string()),
  lastSyncStatus: v.optional(v.union(v.literal("ok"), v.literal("failed"), v.literal("skipped"))),
  lastSyncError: v.optional(v.string()),
  lastSyncErrorAt: v.optional(v.number()),
  displayManifestKind: v.optional(v.literal("skills.sh")),
  displayManifestHash: v.optional(v.string()),
  displayManifestCommit: v.optional(v.string()),
  displayManifestFetchedAt: v.optional(v.number()),
  displayManifestStatus: v.optional(displayManifestStatusValidator),
  displayManifest: v.optional(displayManifestValidator),
  lastSyncIssues: v.optional(v.array(githubSkillSourceIssueValidator)),
  // Deprecated. Use lastSyncIssues; kept optional for deployed rows and rollback safety.
  lastSyncInvalidSkills: v.optional(v.array(githubSkillSourceInvalidSkillValidator)),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_repo", ["repo"])
  .index("by_github_repository_id", ["githubRepositoryId"])
  .index("by_owner_publisher", ["ownerPublisherId"])
  .index("by_owner_publisher_and_repo", ["ownerPublisherId", "repo"])
  .index("by_created", ["createdAt"])
  .index("by_updated", ["updatedAt"]);

const githubSkillContents = defineTable({
  skillId: v.id("skills"),
  githubSourceId: v.id("githubSkillSources"),
  githubPath: v.string(),
  skillMarkdownPath: v.string(),
  skillMarkdown: v.string(),
  skillCardMarkdownPath: v.optional(v.string()),
  skillCardMarkdown: v.optional(v.string()),
  githubCommit: v.string(),
  githubContentHash: v.string(),
  fetchedAt: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_skill", ["skillId"])
  .index("by_skill_and_content_hash", ["skillId", "githubContentHash"])
  .index("by_github_source", ["githubSourceId"]);

// Shared validator fragments used by both `skills` and `skillSearchDigest`.
const forkOfValidator = v.optional(
  v.object({
    skillId: v.id("skills"),
    kind: v.union(v.literal("fork"), v.literal("duplicate")),
    version: v.optional(v.string()),
    at: v.number(),
  }),
);

const badgeEntryValidator = v.optional(v.object({ byUserId: v.id("users"), at: v.number() }));

const badgesValidator = v.optional(
  v.object({
    redactionApproved: badgeEntryValidator,
    highlighted: badgeEntryValidator,
    official: badgeEntryValidator,
    deprecated: badgeEntryValidator,
  }),
);

/**
 * Nested stat fields on the `skills` document.
 *
 * The four migrated fields below are kept for backward compatibility only.
 * Always use the top-level fields (`statsDownloads`, `statsStars`,
 * `statsInstallsCurrent`, `statsInstallsAllTime`) as the source of truth,
 * and use `readCanonicalStat()` / `applySkillStatDeltas()` to read/write them.
 */
const statsValidator = v.object({
  /** @deprecated Use top-level `statsDownloads` instead. */
  downloads: v.number(),
  /** @deprecated Use top-level `statsInstallsCurrent` instead. */
  installsCurrent: v.optional(v.number()),
  /** @deprecated Use top-level `statsInstallsAllTime` instead. */
  installsAllTime: v.optional(v.number()),
  /** @deprecated Use top-level `statsStars` instead. */
  stars: v.number(),
  versions: v.number(),
  comments: v.number(),
});

const moderationStatusValidator = v.optional(
  v.union(v.literal("active"), v.literal("hidden"), v.literal("removed")),
);

const publicBrowseVersionStateValidator = v.union(
  v.object({
    status: v.literal("available"),
    versionId: v.id("skillVersions"),
  }),
  v.object({
    status: v.literal("unavailable"),
  }),
);

const githubSkillScanStatusValidator = v.union(
  v.literal("clean"),
  v.literal("suspicious"),
  v.literal("malicious"),
  v.literal("pending"),
  v.literal("failed"),
);

const githubSkillCurrentStatusValidator = v.union(
  v.literal("present"),
  v.literal("missing"),
  v.literal("unknown"),
);

const githubSkillCandidates = defineTable({
  skillId: v.id("skills"),
  githubSourceId: v.id("githubSkillSources"),
  // Optional only for rows created before version-safe candidate history landed.
  githubRepo: v.optional(v.string()),
  githubPath: v.string(),
  githubHasSkillCard: v.boolean(),
  githubCommit: v.string(),
  githubContentHash: v.string(),
  displayName: v.string(),
  summary: v.optional(v.string()),
  icon: v.optional(v.string()),
  upstreamVersion: v.optional(v.string()),
  skillMarkdownPath: v.optional(v.string()),
  skillMarkdown: v.optional(v.string()),
  skillCardMarkdownPath: v.optional(v.string()),
  skillCardMarkdown: v.optional(v.string()),
  scanStatus: githubSkillScanStatusValidator,
  lifecycleStatus: v.optional(
    v.union(
      v.literal("pending"),
      v.literal("promoted"),
      v.literal("superseded"),
      v.literal("rejected"),
      v.literal("failed"),
      v.literal("canceled"),
      v.literal("rolled_back"),
    ),
  ),
  verdictSourceScanId: v.optional(v.id("githubSkillScans")),
  previousCandidateId: v.optional(v.id("githubSkillCandidates")),
  supersededByCandidateId: v.optional(v.id("githubSkillCandidates")),
  promotedAt: v.optional(v.number()),
  supersededAt: v.optional(v.number()),
  rejectedAt: v.optional(v.number()),
  failedAt: v.optional(v.number()),
  canceledAt: v.optional(v.number()),
  rolledBackAt: v.optional(v.number()),
  cancellationReason: v.optional(v.string()),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_skill", ["skillId"])
  .index("by_skill_and_content_hash", ["skillId", "githubContentHash"])
  .index("by_skill_and_commit_and_content_hash", ["skillId", "githubCommit", "githubContentHash"])
  .index("by_skill_and_repo_source_commit_path_hash", [
    "skillId",
    "githubRepo",
    "githubSourceId",
    "githubCommit",
    "githubPath",
    "githubContentHash",
  ])
  .index("by_github_source", ["githubSourceId"])
  .index("by_github_source_and_lifecycle_status", ["githubSourceId", "lifecycleStatus"]);

const githubSkillScans = defineTable({
  skillId: v.id("skills"),
  githubSourceId: v.id("githubSkillSources"),
  contentHash: v.string(),
  commit: v.string(),
  path: v.string(),
  status: githubSkillScanStatusValidator,
  skillScanRequestId: v.optional(v.id("skillScanRequests")),
  // Retired static publish scan. Historical rows only: no longer written or displayed.
  staticScan: v.optional(staticScanValidator),
  aigAnalysis: v.optional(aigAnalysisValidator),
  skillSpectorAnalysis: v.optional(skillSpectorAnalysisValidator),
  llmAnalysis: v.optional(llmAnalysisValidator),
  lastError: v.optional(v.string()),
  runId: v.optional(v.string()),
  completedAt: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_skill_and_content_hash", ["skillId", "contentHash"])
  .index("by_github_source_and_updated_at", ["githubSourceId", "updatedAt"]);

// Live production rows and all derived indexes retain the physical "claw" tag.
// Public Template names are translated at the package boundary; do not narrow this without a staged data migration.
const packageFamilyValidator = v.union(
  v.literal("skill"),
  v.literal("code-plugin"),
  v.literal("bundle-plugin"),
  v.literal("claw"),
);

const packageChannelValidator = v.union(
  v.literal("official"),
  v.literal("community"),
  v.literal("private"),
);

const packageVerificationTierValidator = v.union(
  v.literal("structural"),
  v.literal("source-linked"),
  v.literal("provenance-verified"),
  v.literal("rebuild-verified"),
);

const packageVerificationScopeValidator = v.union(
  v.literal("artifact-only"),
  v.literal("dependency-graph-aware"),
);

const publisherAbuseDryRunLabelValidator = v.union(
  v.literal("pass"),
  v.literal("review"),
  v.literal("potential_ban_candidate"),
);

const publisherAbuseTriageStatusValidator = v.union(
  v.literal("pending"),
  v.literal("banned"),
  v.literal("reviewed_no_action"),
  v.literal("false_positive"),
  v.literal("needs_policy_discussion"),
  v.literal("candidate_for_future_action"),
);

const packageStatsValidator = v.object({
  downloads: v.number(),
  installs: v.number(),
  stars: v.number(),
  versions: v.number(),
});

const packageArtifactSummaryValidator = v.optional(
  v.object({
    kind: v.union(v.literal("legacy-zip"), v.literal("npm-pack")),
    sha256: v.optional(v.string()),
    size: v.optional(v.number()),
    format: v.optional(v.string()),
    npmIntegrity: v.optional(v.string()),
    npmShasum: v.optional(v.string()),
    npmTarballName: v.optional(v.string()),
    npmUnpackedSize: v.optional(v.number()),
    npmFileCount: v.optional(v.number()),
  }),
);

const packageCompatibilityValidator = v.optional(
  v.object({
    pluginApiRange: v.optional(v.string()),
    builtWithOpenClawVersion: v.optional(v.string()),
    pluginSdkVersion: v.optional(v.string()),
    minGatewayVersion: v.optional(v.string()),
  }),
);

// Portable OpenClaw palette subset read by ClawHub's theme chip and preview, in camelCase
// (muted-foreground -> mutedForeground). See convex/lib/pluginThemes.ts.
const themePreviewPaletteValidator = v.object({
  background: v.string(),
  foreground: v.string(),
  card: v.string(),
  primary: v.string(),
  primaryForeground: v.string(),
  secondary: v.string(),
  secondaryForeground: v.string(),
  mutedForeground: v.string(),
  accent: v.string(),
  accentForeground: v.string(),
  border: v.string(),
  fontSans: v.optional(v.string()),
  fontMono: v.optional(v.string()),
});

const themePreviewValidator = v.object({
  id: v.string(),
  name: v.string(),
  light: v.optional(themePreviewPaletteValidator),
  dark: v.optional(themePreviewPaletteValidator),
  backgrounds: v.optional(
    v.object({ light: v.optional(v.string()), dark: v.optional(v.string()) }),
  ),
});

const themeChipColorsValidator = v.object({
  background: v.string(),
  foreground: v.string(),
  accent: v.string(),
  primary: v.string(),
});

const themeChipValidator = v.object({
  id: v.string(),
  name: v.string(),
  light: v.optional(themeChipColorsValidator),
  dark: v.optional(themeChipColorsValidator),
});

export const pluginManifestSummaryValidator = v.object({
  schemaVersion: v.literal(1),
  homepage: v.optional(v.string()),
  privacyPolicyUrl: v.optional(v.string()),
  termsOfServiceUrl: v.optional(v.string()),
  presentation: v.optional(
    v.object({
      displayName: v.optional(v.string()),
      shortDescription: v.optional(v.string()),
      longDescription: v.optional(v.string()),
    }),
  ),
  contracts: v.optional(v.record(v.string(), v.array(v.string()))),
  providers: v.optional(v.array(v.string())),
  channels: v.optional(v.array(v.string())),
  categories: v.optional(v.array(v.string())),
  icon: v.optional(v.string()),
  recommendedPrompts: v.optional(v.array(v.string())),
  themes: v.optional(v.array(themePreviewValidator)),
  compatibility: v.optional(
    v.object({
      pluginApiRange: v.optional(v.string()),
      builtWithOpenClawVersion: v.optional(v.string()),
      pluginSdkVersion: v.optional(v.string()),
      minGatewayVersion: v.optional(v.string()),
    }),
  ),
  manifestIdentity: v.optional(
    v.object({
      name: v.optional(v.string()),
      description: v.optional(v.string()),
      version: v.optional(v.string()),
      family: v.optional(v.string()),
    }),
  ),
  configFields: v.array(
    v.object({
      name: v.string(),
      description: v.optional(v.string()),
      required: v.boolean(),
      sensitive: v.boolean(),
    }),
  ),
  mcpServers: v.array(
    v.object({
      name: v.string(),
      url: v.optional(v.string()),
      transport: v.optional(
        v.union(v.literal("streamable-http"), v.literal("sse"), v.literal("stdio")),
      ),
      auth: v.optional(v.union(v.literal("oauth"), v.literal("api-key"), v.literal("none"))),
      scope: v.optional(v.string()),
      setup: v.optional(v.string()),
      endpointRedacted: v.optional(v.boolean()),
    }),
  ),
  bundledSkills: v.array(
    v.object({
      name: v.string(),
      description: v.optional(v.string()),
      rootPath: v.string(),
      skillMdPath: v.string(),
      sha256: v.string(),
      size: v.number(),
    }),
  ),
});

// This immutable display projection is deliberately separate from release files and mutable trust.
const templateDisplaySnapshots = defineTable({
  schemaVersion: v.literal(1),
  packageId: v.id("packages"),
  releaseId: v.id("packageReleases"),
  binding: templateDisplayBindingValidator,
  data: templateDisplayDataValidator,
}).index("by_release", ["releaseId"]);

const packageVerificationValidator = v.optional(
  v.object({
    tier: packageVerificationTierValidator,
    scope: packageVerificationScopeValidator,
    summary: v.optional(v.string()),
    sourceRepo: v.optional(v.string()),
    sourceCommit: v.optional(v.string()),
    sourceTag: v.optional(v.string()),
    sourcePath: v.optional(v.string()),
    hasProvenance: v.optional(v.boolean()),
    trustedOpenClawPlugin: v.optional(v.boolean()),
    scanStatus: v.optional(
      v.union(
        v.literal("clean"),
        v.literal("suspicious"),
        v.literal("malicious"),
        v.literal("pending"),
        v.literal("not-run"),
      ),
    ),
  }),
);

const packageScanStatusValidator = v.optional(
  v.union(
    v.literal("clean"),
    v.literal("suspicious"),
    v.literal("malicious"),
    v.literal("pending"),
    v.literal("not-run"),
  ),
);

const packageReleaseModerationOverrideValidator = v.object({
  state: v.union(v.literal("approved"), v.literal("quarantined"), v.literal("revoked")),
  reason: v.string(),
  reviewerUserId: v.id("users"),
  updatedAt: v.number(),
});

const securityScanTargetKindValidator = v.union(
  v.literal("skillVersion"),
  v.literal("packageRelease"),
  v.literal("skillScanRequest"),
);
const securityScanJobStatusValidator = v.union(
  v.literal("queued"),
  v.literal("running"),
  v.literal("succeeded"),
  v.literal("failed"),
);
const skillEvaluationRunStatusValidator = v.union(
  v.literal("queued"),
  v.literal("running"),
  v.literal("succeeded"),
  v.literal("skipped"),
  v.literal("failed"),
);
const skillEvaluationRunSourceValidator = v.union(v.literal("sync"), v.literal("backfill"));
const securityScanJobSourceValidator = v.union(
  v.literal("publish"),
  // Retired: VirusTotal re-queue source. Nothing enqueues it; legacy rows remain valid.
  v.literal("vt-update"),
  v.literal("backfill"),
  v.literal("bulk-rescan"),
  v.literal("manual"),
  v.literal("skills-sh-catalog-test"),
);
const skillCardGenerationJobStatusValidator = v.union(
  v.literal("queued"),
  v.literal("running"),
  v.literal("succeeded"),
  v.literal("failed"),
);
const skillCardGenerationJobSourceValidator = v.union(
  v.literal("publish"),
  v.literal("scan"),
  v.literal("manual"),
);

const packageFilesValidator = storedFilesValidator;

const catalogClassificationApplyStatusValidator = v.union(
  v.literal("preview"),
  v.literal("applied"),
  v.literal("stale"),
  v.literal("skipped-author"),
  v.literal("error"),
);

const skillScanRequestSourceKindValidator = v.union(
  v.literal("upload"),
  v.literal("published"),
  v.literal("github"),
  v.literal("skills-sh-catalog"),
);

// Fields mirrored by the search digest use the source skill validators.
const skillSearchDigestSharedFields = {
  slug: v.string(),
  displayName: v.string(),
  summary: v.optional(v.string()),
  // Keep icons on the digest so card/list hydration avoids reading the full skill row.
  icon: v.optional(v.string()),
  ownerUserId: v.id("users"),
  ownerPublisherId: v.optional(v.id("publishers")),
  canonicalSkillId: v.optional(v.id("skills")),
  forkOf: forkOfValidator,
  installKind: v.optional(v.literal("github")),
  githubCurrentRepo: v.optional(v.string()),
  githubHasSkillCard: v.optional(v.boolean()),
  githubCurrentStatus: v.optional(githubSkillCurrentStatusValidator),
  githubScanStatus: v.optional(githubSkillScanStatusValidator),
  latestVersionId: v.optional(v.id("skillVersions")),
  latestVersionSummary: v.optional(
    v.object({
      version: v.string(),
      createdAt: v.number(),
      changelog: v.string(),
      changelogSource: v.optional(v.union(v.literal("auto"), v.literal("user"))),
      description: v.optional(v.string()),
      clawdis: v.optional(v.any()),
    }),
  ),
  tags: v.record(v.string(), v.id("skillVersions")),
  categories: v.optional(v.array(v.string())),
  topics: v.optional(v.array(v.string())),
  softDeletedAt: v.optional(v.number()),
  badges: badgesValidator,
  moderationStatus: moderationStatusValidator,
  moderationReason: v.optional(v.string()),
  moderationVerdict: v.optional(
    v.union(v.literal("clean"), v.literal("suspicious"), v.literal("malicious")),
  ),
  isSuspicious: v.optional(v.boolean()),
  moderationFlags: v.optional(v.array(v.string())),
  statsDownloads: v.optional(v.number()),
  statsStars: v.optional(v.number()),
  statsInstallsCurrent: v.optional(v.number()),
  statsInstallsAllTime: v.optional(v.number()),
  statsSkillsShInstalls: v.optional(v.number()),
  statsGithubStars: v.optional(v.number()),
  stats: statsValidator,
  createdAt: v.number(),
  updatedAt: v.number(),
};

const skills = defineTable({
  ...skillSearchDigestSharedFields,
  resourceId: v.optional(v.string()),
  githubSourceId: v.optional(v.id("githubSkillSources")),
  githubPath: v.optional(v.string()),
  githubCurrentCommit: v.optional(v.string()),
  githubCurrentContentHash: v.optional(v.string()),
  githubCurrentCheckedAt: v.optional(v.number()),
  githubRemovedAt: v.optional(v.number()),
  githubCurrentCandidateId: v.optional(v.id("githubSkillCandidates")),
  githubPendingCandidateId: v.optional(v.id("githubSkillCandidates")),
  inferredCategories: v.optional(v.array(v.string())),
  inferredTopics: v.optional(v.array(v.string())),
  inferredFromVersionId: v.optional(v.id("skillVersions")),
  inferredCategoryConfidence: v.optional(catalogClassificationConfidenceValidator),
  inferredTopicConfidence: v.optional(catalogClassificationConfidenceValidator),
  inferredClassifierVersion: v.optional(v.string()),
  inferredTopicClassifierVersion: v.optional(v.string()),
  inferredInputHash: v.optional(v.string()),
  inferredTopicInputHash: v.optional(v.string()),
  inferredAt: v.optional(v.number()),
  moderationNotes: v.optional(v.string()),
  moderationReasonCodes: v.optional(v.array(v.string())),
  moderationEvidence: v.optional(
    v.array(
      v.object({
        code: v.string(),
        severity: v.union(v.literal("info"), v.literal("warn"), v.literal("critical")),
        file: v.string(),
        line: v.number(),
        message: v.string(),
        evidence: v.string(),
      }),
    ),
  ),
  moderationSummary: v.optional(v.string()),
  moderationEngineVersion: v.optional(v.string()),
  moderationEvaluatedAt: v.optional(v.number()),
  moderationSourceVersionId: v.optional(v.id("skillVersions")),
  // Deprecated compatibility field. The cleanup migration removes stored
  // values before this field and its validator are removed in a follow-up.
  manualOverride: v.optional(manualModerationOverride),
  quality: v.optional(qualityAssessmentValidator.extend({ evaluatedAt: v.number() })),
  lastReviewedAt: v.optional(v.number()),
  // Retired VirusTotal polling bookkeeping. No longer written or read; kept
  // optional until existing rows are cleared and the fields can be dropped.
  scanLastCheckedAt: v.optional(v.number()),
  scanCheckCount: v.optional(v.number()),
  hiddenAt: v.optional(v.number()),
  hiddenBy: v.optional(v.id("users")),
  unpublishedSlugReservedUntil: v.optional(v.number()),
  unpublishedSlugReleasedAt: v.optional(v.number()),
  unpublishedOriginalSlug: v.optional(v.string()),
  reportCount: v.optional(v.number()),
  lastReportedAt: v.optional(v.number()),
  batch: v.optional(v.string()),
  installBackfill: v.optional(
    v.object({
      modelVersion: v.string(),
      totalDownloads: v.number(),
      pendingSkillDocDownloads: v.number(),
      previousInstallsAllTime: v.number(),
      targetInstallsAllTime: v.number(),
      estimatedBackfilledInstalls: v.number(),
      cleanWindowStartDay: v.number(),
      cleanWindowEndDay: v.number(),
      cleanDownloads: v.number(),
      cleanInstalls: v.number(),
      globalCleanRate: v.number(),
      priorDownloads: v.number(),
      minimumCleanDownloads: v.number(),
      maxSmoothedRate: v.number(),
      smoothedRate: v.number(),
      pendingSkillDocInstallsAllTime: v.number(),
      appliedAt: v.number(),
    }),
  ),
  downloadBackfill: v.optional(
    v.object({
      modelVersion: v.string(),
      sourceRepo: v.string(),
      basis: v.literal("public-hosted-downloads-per-published-week"),
      baselineCollectedAt: v.number(),
      baselinePublicHostedSkillCount: v.number(),
      baselinePublicHostedDownloads: v.number(),
      baselinePublicHostedSkillWeeks: v.number(),
      baselineAverageDownloadsPerSkillWeek: v.number(),
      publishedAt: v.number(),
      publishedWeeks: v.number(),
      previousDownloads: v.number(),
      targetDownloads: v.number(),
      estimatedBackfilledDownloads: v.number(),
      pendingSkillDocDownloads: v.number(),
      appliedAt: v.number(),
    }),
  ),
})
  .index("by_slug", ["slug"])
  .index("by_owner", ["ownerUserId"])
  .index("by_owner_publisher", ["ownerPublisherId"])
  .index("by_owner_slug", ["ownerUserId", "slug"])
  .index("by_owner_publisher_slug", ["ownerPublisherId", "slug"])
  .index("by_owner_active_updated", ["ownerUserId", "softDeletedAt", "updatedAt"])
  .index("by_owner_user_publisher_active_slug", {
    fields: ["ownerUserId", "ownerPublisherId", "softDeletedAt", "slug"],
    staged: true,
  })
  .index("by_owner_publisher_active_updated", ["ownerPublisherId", "softDeletedAt", "updatedAt"])
  .index("by_owner_publisher_active_downloads", [
    "ownerPublisherId",
    "softDeletedAt",
    "statsDownloads",
    "updatedAt",
  ])
  .index("by_owner_publisher_active_installs", [
    "ownerPublisherId",
    "softDeletedAt",
    "statsInstallsAllTime",
    "updatedAt",
  ])
  .index("by_updated", ["updatedAt"])
  .index("by_stats_downloads", ["statsDownloads", "updatedAt"])
  .index("by_stats_stars", ["statsStars", "updatedAt"])
  .index("by_stats_installs_current", ["statsInstallsCurrent", "updatedAt"])
  .index("by_stats_installs_all_time", ["statsInstallsAllTime", "updatedAt"])
  .index("by_batch", ["batch"])
  .index("by_active_updated", ["softDeletedAt", "updatedAt"])
  .index("by_active_created", ["softDeletedAt", "createdAt"])
  .index("by_active_name", ["softDeletedAt", "displayName"])
  .index("by_active_stats_downloads", ["softDeletedAt", "statsDownloads", "updatedAt"])
  .index("by_active_stats_stars", ["softDeletedAt", "statsStars", "updatedAt"])
  .index("by_active_stats_installs_all_time", [
    "softDeletedAt",
    "statsInstallsAllTime",
    "updatedAt",
  ])
  .index("by_canonical", ["canonicalSkillId"])
  .index("by_fork_of", ["forkOf.skillId"])
  .index("by_moderation", ["moderationStatus", "moderationReason"])
  .index("by_github_source", ["githubSourceId"])
  .index("by_nonsuspicious_updated", ["softDeletedAt", "isSuspicious", "updatedAt"])
  .index("by_nonsuspicious_created", ["softDeletedAt", "isSuspicious", "createdAt"])
  .index("by_nonsuspicious_name", ["softDeletedAt", "isSuspicious", "displayName"])
  .index("by_nonsuspicious_downloads", [
    "softDeletedAt",
    "isSuspicious",
    "statsDownloads",
    "updatedAt",
  ])
  .index("by_nonsuspicious_stars", ["softDeletedAt", "isSuspicious", "statsStars", "updatedAt"])
  .index("by_nonsuspicious_installs", [
    "softDeletedAt",
    "isSuspicious",
    "statsInstallsAllTime",
    "updatedAt",
  ]);

const skillSlugAliases = defineTable({
  slug: v.string(),
  skillId: v.id("skills"),
  ownerUserId: v.id("users"),
  ownerPublisherId: v.optional(v.id("publishers")),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_slug", ["slug"])
  .index("by_skill", ["skillId"])
  .index("by_owner", ["ownerUserId"])
  .index("by_owner_publisher", ["ownerPublisherId"])
  .index("by_owner_slug", ["ownerUserId", "slug"])
  .index("by_owner_publisher_slug", ["ownerPublisherId", "slug"]);

const operationalPublishRetryValidator = v.object({
  attemptId: v.id("publishAttempts"),
  actorUserId: v.id("users"),
  ownerUserId: v.id("users"),
  ownerPublisherId: v.optional(v.id("publishers")),
});

const skillVersions = defineTable({
  skillId: v.id("skills"),
  version: v.string(),
  publicationStatus: v.optional(
    v.union(v.literal("pending"), v.literal("published"), v.literal("blocked")),
  ),
  publishAttemptId: v.optional(v.id("publishAttempts")),
  operationalRetry: v.optional(operationalPublishRetryValidator),
  finalizationRecovery: v.optional(operationalPublishRetryValidator),
  pendingPublication: v.optional(v.any()),
  fingerprint: v.optional(v.string()),
  sourceProvenance: v.optional(skillSourceProvenanceValidator),
  changelog: v.string(),
  changelogSource: v.optional(v.union(v.literal("auto"), v.literal("user"))),
  icon: v.optional(v.string()),
  files: storedFilesValidator,
  skillCardGeneration: v.optional(v.object({ inputHash: v.string(), cardSha256: v.string() })),
  parsed: skillParsedMetadataValidator,
  createdBy: v.id("users"),
  createdAt: v.number(),
  softDeletedAt: v.optional(v.number()),
  ownerDeletedAt: v.optional(v.number()),
  ownerDeletedBy: v.optional(v.id("users")),
  manualRevocation: v.optional(
    v.object({
      reason: v.string(),
      reviewerUserId: v.id("users"),
      revokedAt: v.number(),
    }),
  ),
  sha256hash: v.optional(v.string()),
  scannerReportsStorageId: v.optional(v.id("_storage")),
  // Retired VirusTotal telemetry. Historical rows only: no longer written or read.
  vtAnalysis: v.optional(vtAnalysisValidator),
  aigAnalysis: v.optional(aigAnalysisValidator),
  skillSpectorAnalysis: v.optional(skillSpectorAnalysisValidator),
  llmAnalysis: v.optional(llmAnalysisValidator),
  depRegistryAnalysis: v.optional(depRegistryAnalysisValidator),
  depRegistryScanStatus: v.optional(depRegistryStatusValidator),
  // Retired static publish scan. Historical rows only: no longer written or displayed.
  staticScan: v.optional(staticScanValidator),
})
  .index("by_skill", ["skillId"])
  .index("by_skill_version", ["skillId", "version"])
  .index("by_skill_active_created", ["skillId", "softDeletedAt", "createdAt"])
  .index("by_skill_owner_deleted_created", ["skillId", "ownerDeletedBy", "createdAt"])
  .index("by_active_created", ["softDeletedAt", "createdAt"])
  // Retain the existing production index until a separately approved cleanup.
  // No active VirusTotal reader uses it; removing it blocks non-destructive deploys.
  .index("by_active_vt_status_created", ["softDeletedAt", "vtAnalysis.status", "createdAt"])
  .index("by_sha256hash", ["sha256hash"])
  .index("by_dep_registry_scan_status_and_created", ["depRegistryScanStatus", "createdAt"]);

const publishAttemptStatusValidator = v.union(
  v.literal("pending_checks"),
  v.literal("ready_to_finalize"),
  v.literal("finalizing"),
  v.literal("finalized"),
  v.literal("blocked"),
  v.literal("failed"),
  v.literal("expired"),
);

const skillPresentationAssets = defineTable({
  sha256: v.string(),
  storageId: v.id("_storage"),
  contentType: v.union(
    v.literal("image/png"),
    v.literal("image/jpeg"),
    v.literal("image/webp"),
    v.literal("image/svg+xml"),
  ),
  size: v.number(),
  createdAt: v.number(),
}).index("by_sha256", ["sha256"]);

const publishAttemptCheckStateValidator = v.object({
  status: v.union(
    v.literal("pending"),
    v.literal("clean"),
    v.literal("blocked"),
    v.literal("failed"),
  ),
  checkedAt: v.optional(v.number()),
  summary: v.optional(v.string()),
  redactedFindings: v.optional(v.array(v.string())),
});

const readyDiscoveryPosition = v.object({
  createdAt: v.number(),
  creationTime: v.number(),
  id: v.id("publishAttempts"),
});
const publishFinalizationCursors = defineTable({
  scope: v.string(),
  after: readyDiscoveryPosition,
  through: readyDiscoveryPosition,
  expirationTime: v.number(),
})
  .index("by_scope", ["scope"])
  .index("by_expiration_time", ["expirationTime"]);

const publishAttempts = defineTable({
  kind: v.union(v.literal("skill"), v.literal("package")),
  status: publishAttemptStatusValidator,
  userId: v.id("users"),
  ownerUserId: v.optional(v.id("users")),
  ownerPublisherId: v.optional(v.id("publishers")),
  sourceOwnerPublisherId: v.optional(v.id("publishers")),
  skillId: v.optional(v.id("skills")),
  skillVersionId: v.optional(v.id("skillVersions")),
  packageId: v.optional(v.id("packages")),
  packageReleaseId: v.optional(v.id("packageReleases")),
  createdNewParent: v.optional(v.boolean()),
  clawpackStorageId: v.optional(v.id("_storage")),
  slug: v.string(),
  displayName: v.string(),
  version: v.string(),
  idempotencyKey: v.string(),
  artifactFingerprint: v.string(),
  files: packageFilesValidator,
  checks: v.object({
    trufflehog: publishAttemptCheckStateValidator,
    clawscan: publishAttemptCheckStateValidator,
  }),
  skillInsertArgs: v.optional(v.any()),
  packageInsertArgs: v.optional(v.any()),
  scanContext: v.optional(v.any()),
  followup: v.optional(
    v.object({
      skipWebhook: v.optional(v.boolean()),
      ownerHandle: v.optional(v.string()),
    }),
  ),
  packageFollowup: v.optional(v.any()),
  checkClaimId: v.optional(v.string()),
  checkClaimedAt: v.optional(v.number()),
  checkClaimExpiresAt: v.optional(v.number()),
  checkClaimLastError: v.optional(v.string()),
  checkFailureCount: v.optional(v.number()),
  requiredScannerSource: v.optional(v.string()),
  // Latest scan lease's reported source; retained after completion for attribution.
  lastScannerSourceClaim: v.optional(
    v.object({ claimId: v.string(), source: v.string(), claimedAt: v.number() }),
  ),
  finalizationClaimId: v.optional(v.string()),
  finalizationClaimedAt: v.optional(v.number()),
  finalizationClaimExpiresAt: v.optional(v.number()),
  finalizationLastError: v.optional(v.string()),
  result: v.optional(v.any()),
  createdAt: v.number(),
  updatedAt: v.number(),
  expiresAt: v.number(),
  finalizedAt: v.optional(v.number()),
  blockedAt: v.optional(v.number()),
  failedAt: v.optional(v.number()),
})
  .index("by_idempotency_key", ["idempotencyKey"])
  .index("by_status_and_created", ["status", "createdAt"])
  .index("by_status_check_claim_expires_at_created", ["status", "checkClaimExpiresAt", "createdAt"])
  .index("by_expires_at", ["expiresAt"])
  .index("by_kind_status_slug_version_created", ["kind", "status", "slug", "version", "createdAt"])
  .index("by_user_status_created", ["userId", "status", "createdAt"])
  .index("by_owner_publisher_status_created", ["ownerPublisherId", "status", "createdAt"]);

// Hourly count of attempts reaching a terminal outcome, by normalized class.
// Written by the publishAttempts trigger; never holds error text or slugs.
// See specs/publication-outcome-alerts.md.
const publicationOutcomeRollups = defineTable({
  hourStart: v.number(),
  kind: v.union(v.literal("skill"), v.literal("package")),
  outcome: publicationOutcomeValidator,
  outcomeClass: publicationOutcomeClassValidator,
  // First terminal outcomes only; operator-retried attempts are repeatOutcomes.
  attempts: v.number(),
  repeatOutcomes: v.number(),
  // Distinct owner publisher/user IDs, capped; internal, never logged.
  publisherKeys: v.array(v.string()),
  updatedAt: v.number(),
})
  .index("by_hour_kind_outcome_class", ["hourStart", "kind", "outcome", "outcomeClass"])
  .index("by_class_and_hour", ["outcomeClass", "hourStart"]);

// Last time each terminal-outcome alert fired, so the 5-minute evaluation
// emits one alert event per incident window instead of one per run.
const publicationOutcomeAlerts = defineTable({
  rule: publicationOutcomeAlertRuleValidator,
  outcomeClass: publicationOutcomeClassValidator,
  lastFiredAt: v.number(),
}).index("by_rule_and_class", ["rule", "outcomeClass"]);

const skillVersionFingerprints = defineTable({
  skillId: v.id("skills"),
  versionId: v.id("skillVersions"),
  fingerprint: v.string(),
  kind: v.optional(v.union(v.literal("source"), v.literal("generated-bundle"))),
  createdAt: v.number(),
})
  .index("by_version", ["versionId"])
  .index("by_version_kind", ["versionId", "kind"])
  .index("by_fingerprint", ["fingerprint"])
  .index("by_skill_fingerprint", ["skillId", "fingerprint"]);

const skillBadges = defineTable({
  skillId: v.id("skills"),
  kind: v.union(
    v.literal("highlighted"),
    v.literal("official"),
    v.literal("deprecated"),
    v.literal("redactionApproved"),
  ),
  byUserId: v.id("users"),
  at: v.number(),
})
  .index("by_skill", ["skillId"])
  .index("by_skill_kind", ["skillId", "kind"])
  .index("by_kind_at", ["kind", "at"]);

// Two bounded catalog records; reservations are editable product data.
const featuredSelections = defineTable({
  artifactKind: searchArtifactKind,
  revision: v.number(),
  editorial: v.array(editorialSelection),
  // Staff selections only; the mirror continues to own visibility and source identity.
  externalSkills: v.optional(
    v.array(
      v.object({
        externalId: v.string(),
        at: v.number(),
        byUserId: v.id("users"),
      }),
    ),
  ),
  published: v.optional(featuredPublication),
  updatedAt: v.number(),
  updatedBy: v.id("users"),
}).index("by_artifact_kind", ["artifactKind"]);

const packageBadges = defineTable({
  packageId: v.id("packages"),
  kind: v.union(v.literal("highlighted")),
  byUserId: v.id("users"),
  at: v.number(),
})
  .index("by_package", ["packageId"])
  .index("by_package_kind", ["packageId", "kind"])
  .index("by_kind_at", ["kind", "at"]);

const skillEmbeddings = defineTable({
  skillId: v.id("skills"),
  versionId: v.id("skillVersions"),
  ownerId: v.id("users"),
  // Deprecated compatibility field. Ownership lives on skills/search digests;
  // keep this optional until old rows are pruned or migrated away.
  ownerPublisherId: v.optional(v.id("publishers")),
  embedding: v.array(v.number()),
  isLatest: v.boolean(),
  isApproved: v.boolean(),
  visibility: v.string(),
  updatedAt: v.number(),
})
  .index("by_skill", ["skillId"])
  .index("by_version", ["versionId"])
  .vectorIndex("by_embedding", {
    vectorField: "embedding",
    dimensions: EMBEDDING_DIMENSIONS,
    filterFields: ["visibility"],
  });

// Lightweight lookup: embeddingId → skillId (~100 bytes per doc).
// Avoids reading full skillEmbeddings docs (~12KB each with vector)
// during search hydration.
const embeddingSkillMap = defineTable({
  embeddingId: v.id("skillEmbeddings"),
  skillId: v.id("skills"),
}).index("by_embedding", ["embeddingId"]);

// Lightweight projection of skill docs for search hydration (~800 bytes vs ~3-5KB).
// Contains exactly the fields needed by toPublicSkill() + isPublicSkillDoc() + isSkillSuspicious().
const skillSearchDigest = defineTable({
  ...skillSearchDigestSharedFields,
  skillId: v.id("skills"),
  normalizedSlug: v.optional(v.string()),
  normalizedSlugFirstToken: v.optional(v.string()),
  normalizedDisplayName: v.optional(v.string()),
  normalizedDisplayNameFirstToken: v.optional(v.string()),
  ownerHandle: v.optional(v.string()),
  ownerKind: v.optional(v.union(v.literal("user"), v.literal("org"))),
  ownerName: v.optional(v.string()),
  ownerDisplayName: v.optional(v.string()),
  ownerImage: v.optional(v.string()),
  latestVersionSkillId: v.optional(v.id("skills")),
  // Missing means the rollout backfill has not reached this row. New writes
  // always store an explicit available or unavailable public-version state.
  publicVersion: v.optional(publicBrowseVersionStateValidator),
  recommendedScore: v.optional(v.number()),
  recommendedScoreVersion: v.optional(v.number()),
})
  .index("by_skill", ["skillId"])
  .index("by_active_updated", ["softDeletedAt", "updatedAt"])
  .index("by_active_created", ["softDeletedAt", "createdAt"])
  .index("by_active_name", ["softDeletedAt", "displayName"])
  .index("by_active_normalized_slug", ["softDeletedAt", "normalizedSlug"])
  .index("by_active_normalized_display_name", ["softDeletedAt", "normalizedDisplayName"])
  .index("by_active_normalized_slug_first_token", ["softDeletedAt", "normalizedSlugFirstToken"])
  .index("by_active_normalized_display_name_first_token", [
    "softDeletedAt",
    "normalizedDisplayNameFirstToken",
  ])
  .index("by_active_stats_downloads", ["softDeletedAt", "statsDownloads", "updatedAt"])
  .index("by_active_stats_stars", ["softDeletedAt", "statsStars", "updatedAt"])
  .index("by_active_stats_installs_all_time", [
    "softDeletedAt",
    "statsInstallsAllTime",
    "updatedAt",
  ])
  .index("by_active_recommended_rank", [
    "softDeletedAt",
    "statsStars",
    "statsDownloads",
    "updatedAt",
  ])
  .index("by_active_recommended_score", ["softDeletedAt", "recommendedScore", "updatedAt"])
  .index("by_active_recommended_score_version", ["softDeletedAt", "recommendedScoreVersion"])
  .index("by_nonsuspicious_updated", ["softDeletedAt", "isSuspicious", "updatedAt"])
  .index("by_nonsuspicious_created", ["softDeletedAt", "isSuspicious", "createdAt"])
  .index("by_nonsuspicious_name", ["softDeletedAt", "isSuspicious", "displayName"])
  .index("by_nonsuspicious_normalized_slug", ["softDeletedAt", "isSuspicious", "normalizedSlug"])
  .index("by_nonsuspicious_normalized_display_name", [
    "softDeletedAt",
    "isSuspicious",
    "normalizedDisplayName",
  ])
  .index("by_nonsuspicious_normalized_slug_first_token", [
    "softDeletedAt",
    "isSuspicious",
    "normalizedSlugFirstToken",
  ])
  .index("by_nonsuspicious_normalized_display_name_first_token", [
    "softDeletedAt",
    "isSuspicious",
    "normalizedDisplayNameFirstToken",
  ])
  .index("by_nonsuspicious_downloads", [
    "softDeletedAt",
    "isSuspicious",
    "statsDownloads",
    "updatedAt",
  ])
  .index("by_nonsuspicious_stars", ["softDeletedAt", "isSuspicious", "statsStars", "updatedAt"])
  .index("by_nonsuspicious_installs", [
    "softDeletedAt",
    "isSuspicious",
    "statsInstallsAllTime",
    "updatedAt",
  ])
  .index("by_nonsuspicious_recommended_rank", [
    "softDeletedAt",
    "isSuspicious",
    "statsStars",
    "statsDownloads",
    "updatedAt",
  ])
  .index("by_nonsuspicious_recommended_score", [
    "softDeletedAt",
    "isSuspicious",
    "recommendedScore",
    "updatedAt",
  ])
  .index("by_nonsuspicious_recommended_score_version", [
    "softDeletedAt",
    "isSuspicious",
    "recommendedScoreVersion",
  ])
  .searchIndex("search_by_display_name", {
    searchField: "displayName",
    filterFields: ["softDeletedAt", "isSuspicious"],
  })
  .searchIndex("search_by_slug", {
    searchField: "slug",
    filterFields: ["softDeletedAt", "isSuspicious"],
  });

const curatedSkillSearchDigest = defineTable({
  skillId: v.id("skills"),
  slug: v.string(),
  displayName: v.string(),
  summary: v.optional(v.string()),
  categories: v.optional(v.array(v.string())),
  topics: v.optional(v.array(v.string())),
  statsDownloads: v.optional(v.number()),
  statsStars: v.optional(v.number()),
  statsInstallsAllTime: v.optional(v.number()),
  recommendedScore: v.optional(v.number()),
  softDeletedAt: v.optional(v.number()),
  isSuspicious: v.optional(v.boolean()),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_skill", ["skillId"])
  .index("by_active_updated", ["softDeletedAt", "updatedAt"])
  .index("by_active_created", ["softDeletedAt", "createdAt"])
  .index("by_active_name", ["softDeletedAt", "displayName"])
  .index("by_active_downloads", ["softDeletedAt", "statsDownloads", "updatedAt"])
  .index("by_active_stars", ["softDeletedAt", "statsStars", "updatedAt"])
  .index("by_active_installs", ["softDeletedAt", "statsInstallsAllTime", "updatedAt"])
  .index("by_active_recommended_score", ["softDeletedAt", "recommendedScore", "updatedAt"])
  .index("by_nonsuspicious_updated", ["softDeletedAt", "isSuspicious", "updatedAt"])
  .index("by_nonsuspicious_created", ["softDeletedAt", "isSuspicious", "createdAt"])
  .index("by_nonsuspicious_name", ["softDeletedAt", "isSuspicious", "displayName"])
  .index("by_nonsuspicious_downloads", [
    "softDeletedAt",
    "isSuspicious",
    "statsDownloads",
    "updatedAt",
  ])
  .index("by_nonsuspicious_stars", ["softDeletedAt", "isSuspicious", "statsStars", "updatedAt"])
  .index("by_nonsuspicious_installs", [
    "softDeletedAt",
    "isSuspicious",
    "statsInstallsAllTime",
    "updatedAt",
  ])
  .index("by_nonsuspicious_recommended_score", [
    "softDeletedAt",
    "isSuspicious",
    "recommendedScore",
    "updatedAt",
  ]);

const skillTopicSearchDigest = defineTable({
  skillId: v.id("skills"),
  topic: v.string(),
  softDeletedAt: v.optional(v.number()),
  isSuspicious: v.optional(v.boolean()),
  normalizedDisplayName: v.optional(v.string()),
  statsDownloads: v.optional(v.number()),
  statsStars: v.optional(v.number()),
  statsInstallsAllTime: v.optional(v.number()),
  recommendedScore: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_skill", ["skillId", "topic"])
  .index("by_active_topic_updated", ["softDeletedAt", "topic", "updatedAt"])
  .index("by_active_topic_created", ["softDeletedAt", "topic", "createdAt", "updatedAt"])
  .index("by_active_topic_name", ["softDeletedAt", "topic", "normalizedDisplayName", "updatedAt"])
  .index("by_active_topic_downloads", ["softDeletedAt", "topic", "statsDownloads", "updatedAt"])
  .index("by_active_topic_stars", ["softDeletedAt", "topic", "statsStars", "updatedAt"])
  .index("by_active_topic_installs", [
    "softDeletedAt",
    "topic",
    "statsInstallsAllTime",
    "updatedAt",
  ])
  .index("by_active_topic_recommended_score", [
    "softDeletedAt",
    "topic",
    "recommendedScore",
    "updatedAt",
  ])
  .index("by_nonsuspicious_topic_updated", ["softDeletedAt", "isSuspicious", "topic", "updatedAt"])
  .index("by_nonsuspicious_topic_created", [
    "softDeletedAt",
    "isSuspicious",
    "topic",
    "createdAt",
    "updatedAt",
  ])
  .index("by_nonsuspicious_topic_name", [
    "softDeletedAt",
    "isSuspicious",
    "topic",
    "normalizedDisplayName",
    "updatedAt",
  ])
  .index("by_nonsuspicious_topic_downloads", [
    "softDeletedAt",
    "isSuspicious",
    "topic",
    "statsDownloads",
    "updatedAt",
  ])
  .index("by_nonsuspicious_topic_stars", [
    "softDeletedAt",
    "isSuspicious",
    "topic",
    "statsStars",
    "updatedAt",
  ])
  .index("by_nonsuspicious_topic_installs", [
    "softDeletedAt",
    "isSuspicious",
    "topic",
    "statsInstallsAllTime",
    "updatedAt",
  ])
  .index("by_nonsuspicious_topic_recommended_score", [
    "softDeletedAt",
    "isSuspicious",
    "topic",
    "recommendedScore",
    "updatedAt",
  ]);

const packages = defineTable({
  // Hidden predecessors remain addressable by exact package and version.
  consolidatedInto: v.optional(v.id("packages")),
  creditedDownloads: v.optional(v.number()),
  pluginConsolidation: v.optional(
    v.object({
      sources: v.array(v.id("packages")),
      originalLatest: v.id("packageReleases"),
    }),
  ),
  templateRankIndexed: v.optional(v.literal(true)),
  name: v.string(),
  normalizedName: v.string(),
  displayName: v.string(),
  summary: v.optional(v.string()),
  icon: v.optional(v.string()),
  ownerUserId: v.id("users"),
  ownerPublisherId: v.optional(v.id("publishers")),
  family: packageFamilyValidator,
  // Physical historical key: public DTOs expose templateProfilePolicyVersion.
  clawProfilePolicyVersion: v.optional(v.literal(1)),
  channel: packageChannelValidator,
  isOfficial: v.boolean(),
  runtimeId: v.optional(v.string()),
  sourceRepo: v.optional(v.string()),
  latestReleaseId: v.optional(v.id("packageReleases")),
  sdkUsageScanId: v.optional(v.id("packageInspectorScanStates")),
  latestVersionSummary: v.optional(
    v.object({
      version: v.string(),
      createdAt: v.number(),
      changelog: v.string(),
      icon: v.optional(v.string()),
      // Theme-only latest release: first theme for the card preview, one chip per theme.
      themePreview: v.optional(themePreviewValidator),
      themeChips: v.optional(v.array(themeChipValidator)),
      compatibility: packageCompatibilityValidator,
      verification: packageVerificationValidator,
      artifact: packageArtifactSummaryValidator,
    }),
  ),
  tags: v.record(v.string(), v.id("packageReleases")),
  categories: v.optional(v.array(v.string())),
  topics: v.optional(v.array(v.string())),
  inferredCategories: v.optional(v.array(v.string())),
  inferredTopics: v.optional(v.array(v.string())),
  inferredFromReleaseId: v.optional(v.id("packageReleases")),
  inferredCategoryConfidence: v.optional(catalogClassificationConfidenceValidator),
  inferredTopicConfidence: v.optional(catalogClassificationConfidenceValidator),
  inferredClassifierVersion: v.optional(v.string()),
  inferredTopicClassifierVersion: v.optional(v.string()),
  inferredInputHash: v.optional(v.string()),
  inferredTopicInputHash: v.optional(v.string()),
  inferredAt: v.optional(v.number()),
  compatibility: packageCompatibilityValidator,
  verification: packageVerificationValidator,
  scanStatus: packageScanStatusValidator,
  stats: packageStatsValidator,
  recommendedScore: v.optional(v.number()),
  recommendedScoreVersion: v.optional(v.number()),
  reportCount: v.optional(v.number()),
  lastReportedAt: v.optional(v.number()),
  softDeletedAt: v.optional(v.number()),
  softDeletedReason: v.optional(
    v.union(
      v.literal("user.banned"),
      v.literal("user.deactivated"),
      v.literal("publisher.deleted"),
    ),
  ),
  softDeletedBy: v.optional(v.id("users")),
  softDeletedByRole: v.optional(
    v.union(v.literal("admin"), v.literal("moderator"), v.literal("user")),
  ),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_name", ["normalizedName"])
  .index("by_owner", ["ownerUserId"])
  .index("by_owner_publisher", ["ownerPublisherId"])
  .index("by_owner_publisher_active_updated", ["ownerPublisherId", "softDeletedAt", "updatedAt"])
  .index("by_owner_publisher_active_downloads", [
    "ownerPublisherId",
    "softDeletedAt",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_owner_publisher_active_installs", [
    "ownerPublisherId",
    "softDeletedAt",
    "stats.installs",
    "updatedAt",
  ])
  .index("by_family_rank_coverage", ["family", "templateRankIndexed", "softDeletedAt"])
  .index("by_family_updated", ["family", "updatedAt"])
  .index("by_family_channel_updated", ["family", "channel", "updatedAt"])
  .index("by_family_official_updated", ["family", "isOfficial", "updatedAt"])
  .index("by_runtime_id", ["runtimeId"])
  .index("by_ownerUserId_ownerPublisherId_runtimeId_softDeletedAt", [
    "ownerUserId",
    "ownerPublisherId",
    "runtimeId",
    "softDeletedAt",
  ])
  .index("by_ownerPublisherId_runtimeId_softDeletedAt", [
    "ownerPublisherId",
    "runtimeId",
    "softDeletedAt",
  ])
  .index("by_active_updated", ["softDeletedAt", "updatedAt"])
  .index("by_active_downloads", ["softDeletedAt", "stats.downloads", "updatedAt"])
  .index("by_active_family_downloads", ["softDeletedAt", "family", "stats.downloads", "updatedAt"])
  .index("by_active_family_official_downloads", [
    "softDeletedAt",
    "family",
    "isOfficial",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_active_installs", ["softDeletedAt", "stats.installs", "updatedAt"])
  .index("by_active_family_installs", ["softDeletedAt", "family", "stats.installs", "updatedAt"])
  .index("by_active_family_official_installs", [
    "softDeletedAt",
    "family",
    "isOfficial",
    "stats.installs",
    "updatedAt",
  ])
  .index("by_active_recommended_rank", [
    "softDeletedAt",
    "stats.stars",
    "stats.downloads",
    "stats.installs",
    "updatedAt",
  ])
  .index("by_active_family_recommended_rank", [
    "softDeletedAt",
    "family",
    "stats.stars",
    "stats.downloads",
    "stats.installs",
    "updatedAt",
  ])
  .index("by_active_recommended_score", ["softDeletedAt", "recommendedScore", "updatedAt"])
  .index("by_active_recommended_score_version", ["softDeletedAt", "recommendedScoreVersion"])
  .index("by_active_family_recommended_score", [
    "softDeletedAt",
    "family",
    "recommendedScore",
    "updatedAt",
  ])
  .index("by_active_family_recommended_score_version", [
    "softDeletedAt",
    "family",
    "recommendedScoreVersion",
  ]);

const packageReleases = defineTable({
  packageId: v.id("packages"),
  // Immutable admitted plugin family; absent legacy releases use their parent.
  pluginFamily: v.optional(v.union(v.literal("code-plugin"), v.literal("bundle-plugin"))),
  version: v.string(),
  publicationStatus: v.optional(
    v.union(v.literal("pending"), v.literal("published"), v.literal("blocked")),
  ),
  publishAttemptId: v.optional(v.id("publishAttempts")),
  operationalRetry: v.optional(operationalPublishRetryValidator),
  finalizationRecovery: v.optional(operationalPublishRetryValidator),
  pendingPublication: v.optional(v.any()),
  changelog: v.string(),
  summary: v.optional(v.string()),
  icon: v.optional(v.string()),
  distTags: v.array(v.string()),
  files: packageFilesValidator,
  integritySha256: v.string(),
  artifactKind: v.optional(v.union(v.literal("legacy-zip"), v.literal("npm-pack"))),
  clawpackStorageId: v.optional(v.id("_storage")),
  clawpackSha256: v.optional(v.string()),
  clawpackSize: v.optional(v.number()),
  clawpackFormat: v.optional(v.literal("tgz")),
  npmIntegrity: v.optional(v.string()),
  npmShasum: v.optional(v.string()),
  npmTarballName: v.optional(v.string()),
  npmUnpackedSize: v.optional(v.number()),
  npmFileCount: v.optional(v.number()),
  extractedPackageJson: v.optional(v.any()),
  extractedPluginManifest: v.optional(v.any()),
  normalizedBundleManifest: v.optional(v.any()),
  bundleManifestFormat: bundleManifestFormatValidator,
  agentPluginSchema: v.optional(v.string()),
  manifestSearchTerms: v.optional(v.array(v.string())),
  pluginManifestSummary: v.optional(pluginManifestSummaryValidator),
  categoryClassification: v.optional(pluginCategoryClassificationValidator),
  // Preserve published releases and immutable archive lineage; expose templateManifestSummary on the wire.
  clawManifestSummary: v.optional(clawManifestSummaryValidator),
  templateInventory: packageTemplateInventoryValidator,
  compatibility: packageCompatibilityValidator,
  runtimeId: v.optional(v.string()),
  sourceRepo: v.optional(v.string()),
  verification: packageVerificationValidator,
  // Deprecated compatibility hash for exact /download ZIP bytes; use artifact.sha256 for installs.
  sha256hash: v.optional(v.string()),
  // Retired VirusTotal telemetry. Historical rows only: no longer written or read.
  vtAnalysis: v.optional(vtAnalysisValidator),
  aigAnalysis: v.optional(aigAnalysisValidator),
  skillSpectorAnalysis: v.optional(skillSpectorAnalysisValidator),
  endorAnalysis: v.optional(endorAnalysisValidator),
  llmAnalysis: v.optional(llmAnalysisValidator),
  // Retired static publish scan. Historical rows only: no longer written or displayed.
  // The package trust resolver still reads it to neutralize legacy static-derived
  // verification statuses (see resolvePackageReleaseScanStatus).
  staticScan: v.optional(staticScanValidator),
  manualModeration: v.optional(packageReleaseModerationOverrideValidator),
  source: v.optional(v.any()),
  createdBy: v.id("users"),
  publishActor: packagePublishActorValidator,
  createdAt: v.number(),
  softDeletedAt: v.optional(v.number()),
  ownerDeletedAt: v.optional(v.number()),
  ownerDeletedBy: v.optional(v.id("users")),
})
  .index("by_package", ["packageId"])
  .index("by_package_active_created", ["packageId", "softDeletedAt", "createdAt"])
  .index("by_package_owner_deleted_created", ["packageId", "ownerDeletedBy", "createdAt"])
  .index("by_active_created", ["softDeletedAt", "createdAt"])
  .index("by_package_version", ["packageId", "version"])
  .index("by_sha256hash", ["sha256hash"]);

// Retained as review/apply history: regenerating a preview never erases an accepted decision.
const pluginCategoryRefreshes = defineTable({
  runId: v.string(),
  packageId: v.id("packages"),
  releaseId: v.id("packageReleases"),
  packageName: v.string(),
  version: v.string(),
  beforeHash: v.string(),
  beforeCategories: v.optional(v.array(v.string())),
  beforeReleaseCategories: v.optional(v.array(v.string())),
  beforeHadSummary: v.boolean(),
  newReleaseSummary: v.optional(pluginManifestSummaryValidator),
  beforeClassification: v.optional(pluginCategoryClassificationValidator),
  review: v.optional(pluginCategoryReviewValidator),
  categories: v.array(v.string()),
  classification: pluginCategoryClassificationValidator,
  status: v.union(
    v.literal("preview"),
    v.literal("accepted"),
    v.literal("applied"),
    v.literal("stale"),
    v.literal("rolled-back"),
  ),
  createdAt: v.number(),
  acceptedAt: v.optional(v.number()),
  appliedAt: v.optional(v.number()),
  afterHash: v.optional(v.string()),
  rolledBackAt: v.optional(v.number()),
  reason: v.optional(v.string()),
})
  .index("by_run_package", ["runId", "packageId"])
  .index("by_run", ["runId"])
  .index("by_status", ["status"]);

const catalogClassificationResults = defineTable({
  ...catalogClassificationResultValidator.fields,
  applyStatus: catalogClassificationApplyStatusValidator,
  error: v.optional(v.string()),
  classifiedAt: v.number(),
  appliedAt: v.optional(v.number()),
})
  .index("by_skill", ["skillId"])
  .index("by_package", ["packageId"])
  .index("by_apply_status", ["applyStatus", "classifiedAt"])
  .index("by_category_confidence", ["categoryConfidence", "classifiedAt"])
  .index("by_topic_confidence", ["topicConfidence", "classifiedAt"]);

const packageInspectorWarnings = defineTable({
  packageId: v.id("packages"),
  releaseId: v.id("packageReleases"),
  ownerUserId: v.id("users"),
  ownerPublisherId: v.optional(v.id("publishers")),
  packageName: v.string(),
  version: v.string(),
  findingKind: v.optional(v.union(v.literal("warning"), v.literal("error"))),
  scanSource: v.optional(v.union(v.literal("publish"), v.literal("nightly"))),
  inspectorVersion: v.optional(v.string()),
  targetOpenClawVersion: v.optional(v.string()),
  ...packageInspectorIssueInputValidator.omit("id").fields,
  inspectorFindingId: v.optional(v.string()),
  createdAt: v.number(),
})
  .index("by_package_created", ["packageId", "createdAt"])
  .index("by_release", ["releaseId"])
  .index("by_release_created", ["releaseId", "createdAt"])
  .index("by_owner_user_created", ["ownerUserId", "createdAt"])
  .index("by_owner_publisher_created", ["ownerPublisherId", "createdAt"]);

const packageInspectorFindingNotifications = defineTable({
  packageId: v.id("packages"),
  releaseId: v.id("packageReleases"),
  ownerUserId: v.id("users"),
  ownerPublisherId: v.optional(v.id("publishers")),
  packageName: v.string(),
  version: v.string(),
  email: v.string(),
  findingCount: v.number(),
  sentAt: v.number(),
})
  .index("by_release", ["releaseId"])
  .index("by_owner_user_sent", ["ownerUserId", "sentAt"]);

const packageInspectorScanCursors = defineTable({
  name: v.string(),
  cursor: v.optional(v.union(v.string(), v.null())),
  pendingCursor: v.optional(v.union(v.string(), v.null())),
  runId: v.optional(v.string()),
  leaseExpiresAt: v.optional(v.number()),
  updatedAt: v.number(),
}).index("by_name", ["name"]);

const packageInspectorScanStates = defineTable({
  packageId: v.id("packages"),
  releaseId: v.id("packageReleases"),
  inspectorVersion: v.string(),
  targetOpenClawVersion: v.string(),
  completedAt: v.number(),
  notificationCompletedAt: v.optional(v.number()),
  // Set only when this tuple stored a findings scan. A later crash must not clear it.
  findingsCompletedAt: v.optional(v.number()),
  // The latest attempt crashed. Absent on rows written before this field existed.
  inspectionFailed: v.optional(v.boolean()),
  sdkUsage: v.optional(sdkUsageScan),
  // Legacy rows without a success marker cannot establish a clean inspection.
  outcome: v.optional(packageInspectorOutcomeValidator),
  // The most recent tool failure for this scan identity. On a completed
  // outcome it records a later failed rescan that left the verdict in place.
  failure: v.optional(packageInspectorFailureValidator),
  scanSource: v.optional(v.union(v.literal("publish"), v.literal("nightly"))),
})
  .index("by_release_and_inspector_version_and_target_openclaw_version", [
    "releaseId",
    "inspectorVersion",
    "targetOpenClawVersion",
  ])
  .index("by_release_and_completed_at", ["releaseId", "completedAt"]);

const packageSdkUsage = defineTable({
  ...sdkUsageEntry.fields,
  packageId: v.id("packages"),
  releaseId: v.id("packageReleases"),
  scanId: v.id("packageInspectorScanStates"),
  evidenceCount: v.number(),
})
  .index("by_key", ["key"])
  .index("by_packageId_and_key", ["packageId", "key"]);

const securityScanJobs = defineTable({
  // Absent on historical jobs. Only explicit plugin rescans may run ClawScan.
  scanMode: v.optional(v.literal("endor-report-only")),
  targetKind: securityScanTargetKindValidator,
  skillVersionId: v.optional(v.id("skillVersions")),
  packageReleaseId: v.optional(v.id("packageReleases")),
  skillScanRequestId: v.optional(v.id("skillScanRequests")),
  rolloutGate: v.optional(v.literal("github-skill-sync")),
  status: securityScanJobStatusValidator,
  source: securityScanJobSourceValidator,
  priority: v.number(),
  hasMaliciousSignal: v.boolean(),
  // Retired VirusTotal wait deadline. No longer written or read; optional until
  // existing rows are migrated and the field can be dropped.
  waitForVtUntil: v.optional(v.number()),
  nextRunAt: v.number(),
  attempts: v.number(),
  leaseToken: v.optional(v.string()),
  leaseExpiresAt: v.optional(v.number()),
  workerId: v.optional(v.string()),
  lastError: v.optional(v.string()),
  runId: v.optional(v.string()),
  completedAt: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_status_and_next_run_at", ["status", "nextRunAt"])
  .index("by_status_and_updated_at", ["status", "updatedAt"])
  .index("by_status_source_created_at", ["status", "source", "createdAt"])
  .index("by_status_source_next_run_at", ["status", "source", "nextRunAt"])
  .index("by_status_source_target_kind_created_at", ["status", "source", "targetKind", "createdAt"])
  .index("by_status_and_lease_expires_at", ["status", "leaseExpiresAt"])
  .index("by_status_malicious_signal_next_run_at", ["status", "hasMaliciousSignal", "nextRunAt"])
  .index("by_skill_version", ["skillVersionId"])
  .index("by_package_release", ["packageReleaseId"])
  .index("by_skill_scan_request", ["skillScanRequestId"]);

const securityScanDispatchState = defineTable({
  key: v.string(),
  scheduledToken: v.optional(v.string()),
  scheduledAt: v.optional(v.number()),
  leaseToken: v.optional(v.string()),
  leaseExpiresAt: v.optional(v.number()),
  lastDispatchAt: v.optional(v.number()),
  lastDispatchStatus: v.optional(
    v.union(v.literal("succeeded"), v.literal("failed"), v.literal("unknown")),
  ),
  lastError: v.optional(v.string()),
  updatedAt: v.number(),
}).index("by_key", ["key"]);

const skillEvaluationRuns = defineTable({
  skillId: v.id("skills"),
  sourceRepo: v.string(),
  sourceCommit: v.string(),
  sourcePath: v.string(),
  contentHash: v.string(),
  scanStatus: v.union(v.literal("clean"), v.literal("suspicious")),
  configKey: v.string(),
  evaluatorRepository: v.string(),
  evaluatorRelease: v.string(),
  evaluatorCommit: v.string(),
  agent: v.string(),
  agentModel: v.string(),
  judgeProvider: v.string(),
  judgeModel: v.string(),
  environment: v.string(),
  attemptsPerCase: v.number(),
  status: skillEvaluationRunStatusValidator,
  source: skillEvaluationRunSourceValidator,
  nextRunAt: v.number(),
  attempts: v.number(),
  leaseToken: v.optional(v.string()),
  leaseExpiresAt: v.optional(v.number()),
  workerId: v.optional(v.string()),
  lastError: v.optional(v.string()),
  skipReason: v.optional(v.string()),
  runId: v.optional(v.string()),
  durationMs: v.optional(v.number()),
  taskSource: v.optional(v.union(v.literal("evals_json"), v.literal("native_harbor"))),
  evalDirectory: v.optional(v.string()),
  evalDatasetPath: v.optional(v.string()),
  evalConfigPath: v.optional(v.string()),
  nativeResultStorageId: v.optional(v.id("_storage")),
  metrics: v.optional(skillEvaluationMetricsValidator),
  startedAt: v.optional(v.number()),
  completedAt: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_skill_content_hash_config_key", ["skillId", "contentHash", "configKey"])
  .index("by_skill_content_status_completed_at", [
    "skillId",
    "contentHash",
    "status",
    "completedAt",
  ])
  .index("by_status_next_run_at", ["status", "nextRunAt"])
  .index("by_status_source_next_run_at", ["status", "source", "nextRunAt"])
  .index("by_status_lease_expires_at", ["status", "leaseExpiresAt"]);

const skillScanRequests = defineTable({
  actorUserId: v.id("users"),
  sourceKind: skillScanRequestSourceKindValidator,
  update: v.boolean(),
  writtenBack: v.boolean(),
  status: securityScanJobStatusValidator,
  securityScanJobId: v.optional(v.id("securityScanJobs")),
  requestedJobSource: v.optional(securityScanJobSourceValidator),
  requestedJobPriority: v.optional(v.number()),
  slug: v.optional(v.string()),
  displayName: v.optional(v.string()),
  version: v.optional(v.string()),
  skillId: v.optional(v.id("skills")),
  skillVersionId: v.optional(v.id("skillVersions")),
  githubSkillScanId: v.optional(v.id("githubSkillScans")),
  skillsShCatalogAttemptId: v.optional(v.id("skillsShCatalogScanAttempts")),
  skillsShMirrorDigestId: v.optional(v.id("skillsShMirrorDigests")),
  files: packageFilesValidator,
  fileChunkCount: v.optional(v.number()),
  fileManifestBytes: v.optional(v.number()),
  parsed: v.optional(skillParsedMetadataValidator),
  sha256hash: v.optional(v.string()),
  // Retired VirusTotal / static publish scan results. Historical rows only.
  vtAnalysis: v.optional(vtAnalysisValidator),
  aigAnalysis: v.optional(aigAnalysisValidator),
  skillSpectorAnalysis: v.optional(skillSpectorAnalysisValidator),
  llmAnalysis: v.optional(llmAnalysisValidator),
  staticScan: v.optional(staticScanValidator),
  lastError: v.optional(v.string()),
  runId: v.optional(v.string()),
  completedAt: v.optional(v.number()),
  expiresAt: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_actor_user_id_and_created_at", ["actorUserId", "createdAt"])
  .index("by_security_scan_job_id", ["securityScanJobId"])
  .index("by_skill_version_id_and_created_at", ["skillVersionId", "createdAt"])
  .index("by_expires_at", ["expiresAt"]);

const skillScanRequestFileChunks = defineTable({
  skillScanRequestId: v.id("skillScanRequests"),
  chunkIndex: v.number(),
  files: packageFilesValidator,
  createdAt: v.number(),
}).index("by_skill_scan_request_id_and_chunk_index", ["skillScanRequestId", "chunkIndex"]);

const skillCardGenerationJobs = defineTable({
  skillId: v.id("skills"),
  skillVersionId: v.id("skillVersions"),
  status: skillCardGenerationJobStatusValidator,
  source: skillCardGenerationJobSourceValidator,
  priority: v.number(),
  nextRunAt: v.number(),
  attempts: v.number(),
  claimSlot: v.optional(v.number()),
  leaseToken: v.optional(v.string()),
  leaseExpiresAt: v.optional(v.number()),
  workerId: v.optional(v.string()),
  generationHash: v.optional(v.string()),
  inputHash: v.optional(v.string()),
  lastError: v.optional(v.string()),
  runId: v.optional(v.string()),
  completedAt: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_status_and_claim_slot", ["status", "claimSlot"])
  .index("by_status_and_next_run_at", ["status", "nextRunAt"])
  .index("by_status_and_lease_expires_at", ["status", "leaseExpiresAt"])
  .index("by_skill", ["skillId"])
  .index("by_skill_version_status", ["skillVersionId", "status"])
  .index("by_skill_version", ["skillVersionId"]);

// One replaceable report and one bounded in-flight cursor, never a download hot counter.
const downloadAnalyticsReports = defineTable({
  scope: v.literal("templates"),
  revision: v.number(),
  snapshot: v.optional(analyticsSnapshotValidator),
  build: v.optional(analyticsBuildValidator),
  lastError: v.optional(v.string()),
}).index("by_scope", ["scope"]);

const packageStatEvents = defineTable({
  packageId: v.id("packages"),
  kind: v.union(v.literal("download"), v.literal("install"), v.literal("install_clear")),
  occurredAt: v.number(),
  processedAt: v.optional(v.number()),
})
  .index("by_unprocessed", ["processedAt"])
  .index("by_occurred_at", ["occurredAt"])
  .index("by_package", ["packageId"]);

const pluginSearchObservations = defineTable({
  normalizedQuery: v.string(),
  observedAt: v.number(),
  source: v.union(v.literal("clawhub-web"), v.literal("openclaw-control-ui")),
  artifactKind: v.union(v.literal("plugin"), v.literal("skill")),
  scope: v.optional(v.union(v.literal("catalog"), v.literal("shelf"))),
  category: v.optional(v.string()),
  topic: v.optional(v.string()),
  resultCount: v.number(),
  officialResultCount: v.number(),
}).index("by_observed_at", ["observedAt"]);

const packageDailyStats = defineTable({
  packageId: v.id("packages"),
  day: v.number(),
  downloads: v.number(),
  installs: v.number(),
  bookmarks: v.optional(v.number()),
  rankingDatasetVersion: v.optional(v.string()),
  rankingImportedAt: v.optional(v.number()),
  updatedAt: v.number(),
})
  .index("by_package_day", ["packageId", "day"])
  .index("by_day", ["day"]);

const packageLeaderboards = defineTable({
  kind: v.string(),
  generatedAt: v.number(),
  rangeStartDay: v.number(),
  rangeEndDay: v.number(),
  rangeStartAt: v.optional(v.number()),
  rangeEndAt: v.optional(v.number()),
  items: v.array(packageLeaderboardEntryValidator),
}).index("by_kind", ["kind", "generatedAt"]);

const packageTrustedPublishers = defineTable({
  packageId: v.id("packages"),
  provider: v.literal("github-actions"),
  repository: v.string(),
  repositoryId: v.string(),
  repositoryOwner: v.string(),
  repositoryOwnerId: v.string(),
  workflowFilename: v.string(),
  environment: v.optional(v.string()),
  createdByUserId: v.id("users"),
  updatedByUserId: v.id("users"),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_package", ["packageId"])
  .index("by_repository", ["repository", "workflowFilename"]);

const packagePublishTokens = defineTable({
  ...packagePublishTokenFields,
  consumedAt: v.optional(v.number()),
  lastUsedAt: v.optional(v.number()),
  revokedAt: v.optional(v.number()),
  createdAt: v.number(),
})
  .index("by_hash", ["tokenHash"])
  .index("by_package", ["packageId", "version", "createdAt"])
  .index("by_package_revoked_created", ["packageId", "revokedAt", "createdAt"]);

const pluginPortalUploads = defineTable({
  userId: v.id("users"),
  reference: v.string(),
  format: pluginPortalFormat,
  size: v.number(),
  sha256: v.string(),
  contentType: v.string(),
  expirationTime: v.number(),
  storageId: v.optional(v.id("_storage")),
  target: v.optional(v.string()),
  claimUntil: v.optional(v.number()),
  receipt: v.optional(pluginPortalReceipt),
});

const packagePublishUploadTickets = defineTable({
  kind: v.union(v.literal("user"), v.literal("github-actions")),
  userId: v.optional(v.id("users")),
  publishTokenId: v.optional(v.id("packagePublishTokens")),
  authorizationTransactionKey: v.optional(v.string()),
  createdAt: v.number(),
  expiresAt: v.number(),
  usedAt: v.optional(v.number()),
  storageId: v.optional(v.id("_storage")),
}).index("by_publish_token", ["publishTokenId"]);

const packageSearchDigestSharedFields = {
  packageId: v.id("packages"),
  name: v.string(),
  normalizedName: v.string(),
  displayName: v.string(),
  family: packageFamilyValidator,
  channel: packageChannelValidator,
  isOfficial: v.boolean(),
  ownerUserId: v.id("users"),
  ownerPublisherId: v.optional(v.id("publishers")),
  ownerHandle: v.optional(v.string()),
  ownerKind: v.optional(v.union(v.literal("user"), v.literal("org"))),
  summary: v.optional(v.string()),
  icon: v.optional(v.string()),
  latestVersion: v.optional(v.string()),
  runtimeId: v.optional(v.string()),
  categories: v.optional(v.array(v.string())),
  topics: v.optional(v.array(v.string())),
  pluginCategoryTags: v.optional(v.array(v.string())),
  capabilitySlugs: v.optional(v.array(v.string())),
  verificationTier: v.optional(packageVerificationTierValidator),
  stats: v.optional(packageStatsValidator),
  recommendedScore: v.optional(v.number()),
  recommendedScoreVersion: v.optional(v.number()),
  scanStatus: packageScanStatusValidator,
  softDeletedAt: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
};

// Monotone, never-reused handles for frozen ranked pages; not credentials or package IDs.
const templateRankSequence = defineTable({ high: v.number() });

const packageSearchDigest = defineTable({
  ...packageSearchDigestSharedFields,
  templateRankTicket: v.optional(v.number()),
  templateFeaturedAt: v.optional(v.number()),
  manifestSearchTerms: v.optional(v.array(v.string())),
})
  .index("by_template_rank_ticket", ["templateRankTicket"])
  .index("by_package", ["packageId"])
  .index("by_active_updated", ["softDeletedAt", "updatedAt"])
  .index("by_active_channel_updated", ["softDeletedAt", "channel", "updatedAt"])
  .index("by_active_official_updated", ["softDeletedAt", "isOfficial", "updatedAt"])
  .index("by_active_channel_official_updated", [
    "softDeletedAt",
    "channel",
    "isOfficial",
    "updatedAt",
  ])
  .index("by_active_family_updated", ["softDeletedAt", "family", "updatedAt"])
  .index("by_active_family_created", ["softDeletedAt", "family", "createdAt"])
  .index("by_active_family_channel_updated", ["softDeletedAt", "family", "channel", "updatedAt"])
  .index("by_active_family_official_updated", [
    "softDeletedAt",
    "family",
    "isOfficial",
    "updatedAt",
  ])
  .index("by_active_normalized_name", ["softDeletedAt", "normalizedName", "updatedAt"])
  .index("by_active_family_normalized_name", [
    "softDeletedAt",
    "family",
    "normalizedName",
    "updatedAt",
  ])
  .index("by_active_runtime_id", ["softDeletedAt", "runtimeId", "updatedAt"])
  .index("by_active_family_runtime_id", ["softDeletedAt", "family", "runtimeId", "updatedAt"])
  .index("by_active_owner_handle", ["softDeletedAt", "ownerHandle", "updatedAt"])
  .index("by_active_family_owner_handle", ["softDeletedAt", "family", "ownerHandle", "updatedAt"])
  .index("by_active_name", ["softDeletedAt", "displayName"])
  .searchIndex("search_by_display_name", {
    searchField: "displayName",
    filterFields: ["softDeletedAt", "family"],
  });

const packageTopicSearchDigest = defineTable({
  ...packageSearchDigestSharedFields,
  topic: v.string(),
})
  .index("by_package", ["packageId", "topic"])
  .index("by_active_topic_updated", ["softDeletedAt", "topic", "updatedAt"])
  .index("by_active_topic_downloads", ["softDeletedAt", "topic", "stats.downloads", "updatedAt"])
  .index("by_active_topic_installs", ["softDeletedAt", "topic", "stats.installs", "updatedAt"])
  .index("by_active_topic_recommended_score", [
    "softDeletedAt",
    "topic",
    "recommendedScore",
    "updatedAt",
  ])
  .index("by_active_official_topic_downloads", [
    "softDeletedAt",
    "isOfficial",
    "topic",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_active_family_topic_downloads", [
    "softDeletedAt",
    "family",
    "topic",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_active_channel_topic_downloads", [
    "softDeletedAt",
    "channel",
    "topic",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_active_family_channel_topic_downloads", [
    "softDeletedAt",
    "family",
    "channel",
    "topic",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_active_family_official_topic_downloads", [
    "softDeletedAt",
    "family",
    "isOfficial",
    "topic",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_active_channel_official_topic_downloads", [
    "softDeletedAt",
    "channel",
    "isOfficial",
    "topic",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_active_family_channel_official_topic_downloads", [
    "softDeletedAt",
    "family",
    "channel",
    "isOfficial",
    "topic",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_active_official_topic_installs", [
    "softDeletedAt",
    "isOfficial",
    "topic",
    "stats.installs",
    "updatedAt",
  ])
  .index("by_active_official_topic_recommended_score", [
    "softDeletedAt",
    "isOfficial",
    "topic",
    "recommendedScore",
    "updatedAt",
  ])
  .index("by_active_family_topic_updated", ["softDeletedAt", "family", "topic", "updatedAt"])
  .index("by_active_channel_topic_updated", ["softDeletedAt", "channel", "topic", "updatedAt"])
  .index("by_active_official_topic_updated", ["softDeletedAt", "isOfficial", "topic", "updatedAt"])
  .index("by_active_family_channel_topic_updated", [
    "softDeletedAt",
    "family",
    "channel",
    "topic",
    "updatedAt",
  ])
  .index("by_active_family_official_topic_updated", [
    "softDeletedAt",
    "family",
    "isOfficial",
    "topic",
    "updatedAt",
  ])
  .index("by_active_channel_official_topic_updated", [
    "softDeletedAt",
    "channel",
    "isOfficial",
    "topic",
    "updatedAt",
  ]);

// Convex cannot index array elements. Each declared capability gets an ordered membership row.
const packageCapabilitySearchDigest = defineTable({
  ...packageSearchDigestSharedFields,
  capability: v.string(),
})
  .index("by_package", ["packageId", "capability"])
  .index("by_active_capability_downloads_name", [
    "softDeletedAt",
    "capability",
    "stats.downloads",
    "name",
  ])
  .index("by_family_capability_updated", ["softDeletedAt", "family", "capability", "updatedAt"])
  .index("by_family_capability_downloads", [
    "softDeletedAt",
    "family",
    "capability",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_family_capability_recommended", [
    "softDeletedAt",
    "family",
    "capability",
    "recommendedScore",
    "updatedAt",
  ]);

const packagePluginCategorySearchDigest = defineTable({
  ...packageSearchDigestSharedFields,
  pluginCategory: v.string(),
})
  .index("by_package", ["packageId", "pluginCategory"])
  .index("by_active_category_downloads_name", [
    "softDeletedAt",
    "pluginCategory",
    "stats.downloads",
    "name",
  ])
  .index("by_active_category_updated", ["softDeletedAt", "pluginCategory", "updatedAt"])
  .index("by_active_category_downloads", [
    "softDeletedAt",
    "pluginCategory",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_active_category_installs", [
    "softDeletedAt",
    "pluginCategory",
    "stats.installs",
    "updatedAt",
  ])
  .index("by_active_category_recommended_score", [
    "softDeletedAt",
    "pluginCategory",
    "recommendedScore",
    "updatedAt",
  ])
  .index("by_active_family_category_downloads", [
    "softDeletedAt",
    "family",
    "pluginCategory",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_active_channel_category_downloads", [
    "softDeletedAt",
    "channel",
    "pluginCategory",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_active_family_channel_category_downloads", [
    "softDeletedAt",
    "family",
    "channel",
    "pluginCategory",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_active_family_category_installs", [
    "softDeletedAt",
    "family",
    "pluginCategory",
    "stats.installs",
    "updatedAt",
  ])
  .index("by_active_family_category_recommended_score", [
    "softDeletedAt",
    "family",
    "pluginCategory",
    "recommendedScore",
    "updatedAt",
  ])
  .index("by_active_official_category_downloads", [
    "softDeletedAt",
    "isOfficial",
    "pluginCategory",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_active_official_category_installs", [
    "softDeletedAt",
    "isOfficial",
    "pluginCategory",
    "stats.installs",
    "updatedAt",
  ])
  .index("by_active_official_category_recommended_score", [
    "softDeletedAt",
    "isOfficial",
    "pluginCategory",
    "recommendedScore",
    "updatedAt",
  ])
  .index("by_active_family_official_category_downloads", [
    "softDeletedAt",
    "family",
    "isOfficial",
    "pluginCategory",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_active_channel_official_category_downloads", [
    "softDeletedAt",
    "channel",
    "isOfficial",
    "pluginCategory",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_active_family_channel_official_category_downloads", [
    "softDeletedAt",
    "family",
    "channel",
    "isOfficial",
    "pluginCategory",
    "stats.downloads",
    "updatedAt",
  ])
  .index("by_active_family_official_category_installs", [
    "softDeletedAt",
    "family",
    "isOfficial",
    "pluginCategory",
    "stats.installs",
    "updatedAt",
  ])
  .index("by_active_family_official_category_recommended_score", [
    "softDeletedAt",
    "family",
    "isOfficial",
    "pluginCategory",
    "recommendedScore",
    "updatedAt",
  ])
  .index("by_active_family_category_updated", [
    "softDeletedAt",
    "family",
    "pluginCategory",
    "updatedAt",
  ])
  .index("by_active_channel_category_updated", [
    "softDeletedAt",
    "channel",
    "pluginCategory",
    "updatedAt",
  ])
  .index("by_active_official_category_updated", [
    "softDeletedAt",
    "isOfficial",
    "pluginCategory",
    "updatedAt",
  ])
  .index("by_active_family_channel_category_updated", [
    "softDeletedAt",
    "family",
    "channel",
    "pluginCategory",
    "updatedAt",
  ])
  .index("by_active_family_official_category_updated", [
    "softDeletedAt",
    "family",
    "isOfficial",
    "pluginCategory",
    "updatedAt",
  ])
  .index("by_active_channel_official_category_updated", [
    "softDeletedAt",
    "channel",
    "isOfficial",
    "pluginCategory",
    "updatedAt",
  ]);

const skillDailyStats = defineTable({
  skillId: v.id("skills"),
  day: v.number(),
  downloads: v.number(),
  installs: v.number(),
  bookmarks: v.optional(v.number()),
  rankingDatasetVersion: v.optional(v.string()),
  rankingImportedAt: v.optional(v.number()),
  updatedAt: v.number(),
})
  .index("by_skill_day", ["skillId", "day"])
  .index("by_day", ["day"]);

const skillHourlyStats = defineTable({
  skillId: v.id("skills"),
  hour: v.number(),
  generation: v.number(),
  downloads: v.number(),
  installs: v.number(),
  bookmarks: v.number(),
  updatedAt: v.number(),
  expiresAt: v.number(),
})
  .index("by_skill_and_hour_and_generation", ["skillId", "hour", "generation"])
  .index("by_hour", ["hour"])
  .index("by_expires_at", ["expiresAt"]);

const skillHourlyStatStates = defineTable({
  key: v.string(),
  liveStartedAt: v.number(),
  eventBackfillThroughCreationTime: v.number(),
  activeGeneration: v.number(),
  backfillCompletedAt: v.optional(v.number()),
  lastAggregationCompletedAt: v.optional(v.number()),
  lastProcessedEventCreationTime: v.optional(v.number()),
  updatedAt: v.number(),
}).index("by_key", ["key"]);

const skillLeaderboards = defineTable({
  kind: v.string(),
  generatedAt: v.number(),
  rangeStartDay: v.number(),
  rangeEndDay: v.number(),
  items: v.array(skillLeaderboardEntryValidator),
}).index("by_kind", ["kind", "generatedAt"]);

const skillStatBackfillState = defineTable({
  key: v.string(),
  cursor: v.optional(v.string()),
  doneAt: v.optional(v.number()),
  updatedAt: v.number(),
}).index("by_key", ["key"]);

const globalStats = defineTable({
  key: v.string(),
  activeSkillsCount: v.number(),
  activeExternalSkillsCount: v.optional(v.number()),
  activePluginsCount: v.optional(v.number()),
  updatedAt: v.number(),
}).index("by_key", ["key"]);

const rankingMetricImports = defineTable({
  datasetVersion: v.string(),
  checksum: v.string(),
  generatedAt: v.string(),
  importedAt: v.number(),
  startDay: v.number(),
  endDay: v.number(),
  targetCount: v.number(),
  skillTargetCount: v.number(),
  packageTargetCount: v.number(),
  dailyRowCount: v.number(),
  importedSkillRows: v.number(),
  importedPackageRows: v.number(),
  unresolvedTargets: v.number(),
  skippedOverlayRows: v.number(),
})
  .index("by_dataset_version", ["datasetVersion"])
  .index("by_imported_at", ["importedAt"]);

const canonicalTrendingSnapshots = defineTable({
  snapshotId: v.string(),
  kind: v.literal("skills"),
  status: v.union(v.literal("building"), v.literal("ready"), v.literal("failed")),
  rankingVersion: v.string(),
  generatedAt: v.number(),
  completedAt: v.optional(v.number()),
  expiresAt: v.number(),
  windowHours: v.number(),
  windowStartDay: v.number(),
  windowEndDay: v.number(),
  windowStartHour: v.optional(v.number()),
  windowEndHour: v.optional(v.number()),
  nativePoolId: v.optional(v.string()),
  writtenItems: v.number(),
  totalItems: v.optional(v.number()),
  sourceCounts: v.optional(
    v.object({
      clawhubTrending: v.number(),
      clawhubRising: v.number(),
      skillsShTrending: v.number(),
    }),
  ),
  operations: v.optional(
    v.object({
      documentsRead: v.number(),
      documentsWritten: v.number(),
      functionCalls: v.number(),
    }),
  ),
  error: v.optional(v.string()),
})
  .index("by_snapshot_id", ["snapshotId"])
  .index("by_kind_and_status_and_expires_at", ["kind", "status", "expiresAt"])
  .index("by_expires_at", ["expiresAt"]);

const canonicalTrendingItems = defineTable({
  snapshotId: v.string(),
  position: v.number(),
  lane: v.union(
    v.literal("clawhub-trending"),
    v.literal("clawhub-rising"),
    v.literal("skills-sh-trending"),
  ),
  sourceRef: canonicalTrendingSourceRefValidator,
  card: canonicalTrendingCardValidator,
  expiresAt: v.number(),
})
  .index("by_snapshot_id_and_position", ["snapshotId", "position"])
  .index("by_expires_at", ["expiresAt"]);

const canonicalTrendingNativePools = defineTable({
  poolId: v.string(),
  status: v.union(v.literal("building"), v.literal("ready"), v.literal("failed")),
  rankingVersion: v.string(),
  generatedAt: v.number(),
  completedAt: v.optional(v.number()),
  expiresAt: v.number(),
  windowStartHour: v.number(),
  windowEndHour: v.number(),
  sealedGeneration: v.number(),
  writtenTrendingItems: v.number(),
  writtenRisingItems: v.number(),
  sourceCounts: v.optional(
    v.object({
      clawhubTrending: v.number(),
      clawhubRising: v.number(),
    }),
  ),
  operations: v.optional(
    v.object({
      documentsRead: v.number(),
      documentsWritten: v.number(),
      functionCalls: v.number(),
    }),
  ),
  error: v.optional(v.string()),
})
  .index("by_pool_id", ["poolId"])
  .index("by_status_and_generated_at", ["status", "generatedAt"])
  .index("by_expires_at", ["expiresAt"]);

const canonicalTrendingNativePoolItems = defineTable({
  poolId: v.string(),
  lane: v.union(v.literal("clawhub-trending"), v.literal("clawhub-rising")),
  position: v.number(),
  identity: v.string(),
  publisherKey: v.string(),
  // Optional only for pools materialized before downloads became the native ranking signal.
  downloads24h: v.optional(v.number()),
  installs24h: v.number(),
  bookmarks24h: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
  upstreamRank: v.union(v.number(), v.null()),
  sourceRef: canonicalTrendingSourceRefValidator,
  card: canonicalTrendingCardValidator,
  expiresAt: v.number(),
})
  .index("by_pool_id_and_lane_and_position", ["poolId", "lane", "position"])
  .index("by_expires_at", ["expiresAt"]);

const skillStatEvents = defineTable({
  skillId: v.id("skills"),
  kind: v.union(
    v.literal("download"),
    v.literal("star"),
    v.literal("unstar"),
    v.literal("comment"),
    v.literal("uncomment"),
    v.literal("install_new"),
    v.literal("install_reactivate"),
    v.literal("install_deactivate"),
    v.literal("install_clear"),
  ),
  delta: v.optional(
    v.object({
      allTime: v.number(),
      current: v.number(),
    }),
  ),
  occurredAt: v.number(),
  processedAt: v.optional(v.number()),
})
  .index("by_unprocessed", ["processedAt"])
  .index("by_skill", ["skillId"])
  .index("by_skill_processed", ["skillId", "processedAt"]);

const skillStatUpdateCursors = defineTable({
  key: v.string(),
  cursorCreationTime: v.optional(v.number()),
  // Opaque Convex pagination cursor for the creation-time index. It keeps
  // the id tie-break when a page ends inside one shared _creationTime.
  paginationCursor: v.optional(v.string()),
  paginationLowerBound: v.optional(v.number()),
  // Highest creation time already written while a pagination cursor is open.
  // An empty final page promotes this to cursorCreationTime.
  pendingCreationTime: v.optional(v.number()),
  updatedAt: v.number(),
}).index("by_key", ["key"]);

const skillStatDocSyncLeases = defineTable({
  key: v.string(),
  leaseOwner: v.string(),
  leaseExpiresAt: v.number(),
  updatedAt: v.number(),
  lastStartedAt: v.optional(v.number()),
  lastFinishedAt: v.optional(v.number()),
  lastProcessedAt: v.optional(v.number()),
  lastProcessedCount: v.optional(v.number()),
  lastError: v.optional(v.string()),
  lastErrorAt: v.optional(v.number()),
  lastErrorProcessedCount: v.optional(v.number()),
}).index("by_key", ["key"]);

const skillReports = defineTable({
  skillId: v.id("skills"),
  skillVersionId: v.optional(v.id("skillVersions")),
  version: v.optional(v.string()),
  userId: v.id("users"),
  reason: v.optional(v.string()),
  status: v.optional(
    v.union(
      v.literal("open"),
      v.literal("confirmed"),
      v.literal("dismissed"),
      v.literal("triaged"),
    ),
  ),
  triagedAt: v.optional(v.number()),
  triagedBy: v.optional(v.id("users")),
  triageNote: v.optional(v.string()),
  actionTaken: v.optional(v.union(v.literal("none"), v.literal("hide"))),
  createdAt: v.number(),
})
  .index("by_skill", ["skillId"])
  .index("by_skill_createdAt", ["skillId", "createdAt"])
  .index("by_createdAt", ["createdAt"])
  .index("by_skill_status_createdAt", ["skillId", "status", "createdAt"])
  .index("by_status_createdAt", ["status", "createdAt"])
  .index("by_user", ["userId"])
  .index("by_skill_user", ["skillId", "userId"]);

const skillAppeals = defineTable({
  skillId: v.id("skills"),
  skillVersionId: v.optional(v.id("skillVersions")),
  version: v.optional(v.string()),
  userId: v.id("users"),
  message: v.string(),
  status: v.union(v.literal("open"), v.literal("accepted"), v.literal("rejected")),
  resolvedAt: v.optional(v.number()),
  resolvedBy: v.optional(v.id("users")),
  resolutionNote: v.optional(v.string()),
  actionTaken: v.optional(v.union(v.literal("none"), v.literal("restore"))),
  createdAt: v.number(),
})
  .index("by_skill_status_createdAt", ["skillId", "status", "createdAt"])
  .index("by_createdAt", ["createdAt"])
  .index("by_status_createdAt", ["status", "createdAt"])
  .index("by_user_createdAt", ["userId", "createdAt"]);

const skillModerationEventLogs = defineTable({
  kind: v.union(v.literal("report"), v.literal("appeal")),
  reportId: v.optional(v.id("skillReports")),
  appealId: v.optional(v.id("skillAppeals")),
  actorUserId: v.id("users"),
  action: v.string(),
  metadata: v.optional(v.any()),
  createdAt: v.number(),
})
  .index("by_report_createdAt", ["reportId", "createdAt"])
  .index("by_appeal_createdAt", ["appealId", "createdAt"])
  .index("by_actor_createdAt", ["actorUserId", "createdAt"]);

const packageReports = defineTable({
  packageId: v.id("packages"),
  releaseId: v.optional(v.id("packageReleases")),
  version: v.optional(v.string()),
  userId: v.id("users"),
  reason: v.optional(v.string()),
  status: v.union(
    v.literal("open"),
    v.literal("confirmed"),
    v.literal("dismissed"),
    v.literal("triaged"),
  ),
  triagedAt: v.optional(v.number()),
  triagedBy: v.optional(v.id("users")),
  triageNote: v.optional(v.string()),
  actionTaken: v.optional(v.union(v.literal("none"), v.literal("quarantine"), v.literal("revoke"))),
  createdAt: v.number(),
})
  .index("by_package", ["packageId"])
  .index("by_package_createdAt", ["packageId", "createdAt"])
  .index("by_release", ["releaseId"])
  .index("by_createdAt", ["createdAt"])
  .index("by_status_createdAt", ["status", "createdAt"])
  .index("by_user", ["userId"])
  .index("by_package_user", ["packageId", "userId"]);

const packageAppeals = defineTable({
  packageId: v.id("packages"),
  releaseId: v.id("packageReleases"),
  version: v.string(),
  userId: v.id("users"),
  message: v.string(),
  status: v.union(v.literal("open"), v.literal("accepted"), v.literal("rejected")),
  resolvedAt: v.optional(v.number()),
  resolvedBy: v.optional(v.id("users")),
  resolutionNote: v.optional(v.string()),
  actionTaken: v.optional(v.union(v.literal("none"), v.literal("approve"))),
  createdAt: v.number(),
})
  .index("by_package", ["packageId"])
  .index("by_release_status_createdAt", ["releaseId", "status", "createdAt"])
  .index("by_createdAt", ["createdAt"])
  .index("by_status_createdAt", ["status", "createdAt"])
  .index("by_user_createdAt", ["userId", "createdAt"]);

const packageModerationEventLogs = defineTable({
  kind: v.union(v.literal("report"), v.literal("appeal")),
  reportId: v.optional(v.id("packageReports")),
  appealId: v.optional(v.id("packageAppeals")),
  actorUserId: v.id("users"),
  action: v.string(),
  metadata: v.optional(v.any()),
  createdAt: v.number(),
})
  .index("by_report_createdAt", ["reportId", "createdAt"])
  .index("by_appeal_createdAt", ["appealId", "createdAt"])
  .index("by_actor_createdAt", ["actorUserId", "createdAt"]);

const officialPluginMigrations = defineTable({
  bundledPluginId: v.string(),
  packageName: v.string(),
  packageId: v.optional(v.id("packages")),
  owner: v.optional(v.string()),
  sourceRepo: v.optional(v.string()),
  sourcePath: v.optional(v.string()),
  sourceCommit: v.optional(v.string()),
  phase: v.union(
    v.literal("planned"),
    v.literal("published"),
    v.literal("clawpack-ready"),
    v.literal("legacy-zip-only"),
    v.literal("metadata-ready"),
    v.literal("blocked"),
    v.literal("ready-for-openclaw"),
  ),
  blockers: v.array(v.string()),
  hostTargetsComplete: v.boolean(),
  scanClean: v.boolean(),
  moderationApproved: v.boolean(),
  runtimeBundlesReady: v.boolean(),
  notes: v.optional(v.string()),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_bundled_plugin", ["bundledPluginId"])
  .index("by_package_name", ["packageName"])
  .index("by_phase_updatedAt", ["phase", "updatedAt"])
  .index("by_updatedAt", ["updatedAt"]);

const catalogFeedPublications = defineTable({
  feedId: v.string(),
  sequence: v.number(),
  generatedAt: v.string(),
  expiresAt: v.string(),
  payload: v.string(),
  payloadSha256: v.string(),
  publishedAt: v.number(),
  // Historical storage markers also exist on published empty snapshots. Keep their physical names.
  clawPolicyVersion: v.optional(v.literal(1)),
  clawEntryCount: v.optional(v.number()),
  clawPublisherId: v.optional(v.id("publishers")),
}).index("by_feed", ["feedId"]);

const stars = defineTable({
  skillId: v.id("skills"),
  userId: v.id("users"),
  createdAt: v.number(),
  hourlyStatsRecordedAt: v.optional(v.number()),
})
  .index("by_skill", ["skillId"])
  .index("by_user", ["userId"])
  .index("by_skill_user", ["skillId", "userId"]);

const promotionStatusValidator = v.union(
  v.literal("draft"),
  v.literal("active"),
  v.literal("ended"),
);

// Declarative activation payload consumed by the OpenClaw CLI. The CLI
// validates authChoiceId/pluginNames against its local provider catalog and
// never executes anything from these records.
const promotionModelValidator = v.object({
  modelRef: v.string(),
  alias: v.optional(v.string()),
  suggestedDefault: v.optional(v.boolean()),
});

const promotions = defineTable({
  slug: v.string(),
  title: v.string(),
  blurb: v.string(),
  sponsor: v.optional(v.string()),
  status: promotionStatusValidator,
  startsAt: v.number(),
  endsAt: v.number(),
  provider: v.optional(v.string()),
  authChoiceId: v.optional(v.string()),
  pluginNames: v.optional(v.array(v.string())),
  models: v.array(promotionModelValidator),
  signupUrl: v.optional(v.string()),
  docsUrl: v.optional(v.string()),
  launchPageUrl: v.optional(v.string()),
  launchedAt: v.optional(v.number()),
  createdByUserId: v.id("users"),
  updatedByUserId: v.optional(v.id("users")),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_slug", ["slug"])
  .index("by_status_endsAt", ["status", "endsAt"]);

const auditLogs = defineTable({
  actorUserId: v.optional(v.id("users")),
  action: v.string(),
  targetType: v.string(),
  targetId: v.string(),
  metadata: v.optional(v.any()),
  createdAt: v.number(),
})
  .index("by_actor", ["actorUserId"])
  .index("by_target", ["targetType", "targetId"])
  .index("by_target_action", ["targetType", "targetId", "action"])
  .index("by_target_createdAt", ["targetType", "targetId", "createdAt"]);

const systemSettings = defineTable({
  key: v.literal("publisherAbuseAutobanEnabled"),
  enabled: v.boolean(),
  updatedAt: v.number(),
  updatedByUserId: v.optional(v.id("users")),
}).index("by_key_and_updated_at", ["key", "updatedAt"]);

const skillsShCatalogControls = defineTable({
  key: v.literal("global"),
  mode: v.union(v.literal("off"), v.literal("fixture"), v.literal("staging-live")),
  discoveryEnabled: v.boolean(),
  writesEnabled: v.boolean(),
  scanPlanningEnabled: v.boolean(),
  scanAdmissionEnabled: v.boolean(),
  publicVisibilityEnabled: v.boolean(),
  mirrorPublicVisibilityEnabled: v.optional(v.boolean()),
  paused: v.boolean(),
  maxEntriesPerRun: v.number(),
  maxEntriesPerBatch: v.number(),
  maxWritesPerBatch: v.number(),
  maxPlannedScans: v.number(),
  maxScanAdmissionsPerBatch: v.number(),
  maxScanAdmissionsPerRun: v.number(),
  maxScanAdmissionsPerDay: v.number(),
  maxCatalogQueued: v.number(),
  maxCatalogInFlight: v.number(),
  maxNativeQueued: v.number(),
  maxNativeInFlight: v.number(),
  realScanAllowlist: v.array(v.string()),
  updatedBy: v.string(),
  reason: v.string(),
  updatedAt: v.number(),
}).index("by_key", ["key"]);

const skillsShCatalogRunCountsValidator = v.object({
  observed: v.number(),
  wouldInsert: v.number(),
  wouldUpdate: v.number(),
  inserted: v.number(),
  updated: v.number(),
  unchanged: v.number(),
  rejected: v.number(),
  newExternal: v.optional(v.number()),
  exactNativeMatches: v.optional(v.number()),
  routeCollisions: v.optional(v.number()),
  claimOpportunities: v.optional(v.number()),
  scansPlanned: v.number(),
  scansAdmitted: v.number(),
  scansCompleted: v.number(),
  scansCanceled: v.number(),
});

const skillsShCatalogRuns = defineTable({
  fixtureId: v.union(
    v.literal("patrick-html-canary-v1"),
    v.literal("nvidia-small-v1"),
    v.literal("nvidia-small-v2"),
    v.literal("skills-sh-500-2026-07-21"),
    v.literal("skills-sh-500-2026-07-21-v2"),
    v.literal("synthetic-20000-v1"),
    v.literal("skills-sh-test-live-500"),
  ),
  snapshotId: v.string(),
  sourceKind: v.union(
    v.literal("fixture"),
    v.literal("frozen-snapshot"),
    v.literal("staging-live"),
  ),
  sourceCapturedAt: v.optional(v.string()),
  snapshotCaptureFetches: v.number(),
  githubVerification: v.optional(
    v.object({
      ownerId: v.number(),
      commit: v.string(),
      contentHash: v.string(),
      checkedAt: v.string(),
      fetches: v.number(),
    }),
  ),
  dryRun: v.boolean(),
  status: v.union(
    v.literal("running"),
    v.literal("paused"),
    v.literal("completed"),
    v.literal("budget-exhausted"),
    v.literal("failed"),
    v.literal("canceling"),
    v.literal("canceled"),
  ),
  cursor: v.number(),
  scanCursor: v.number(),
  fixtureLength: v.number(),
  counts: skillsShCatalogRunCountsValidator,
  budgets: v.object({
    maxEntriesPerRun: v.number(),
    maxEntriesPerBatch: v.number(),
    maxWritesPerBatch: v.number(),
    maxPlannedScans: v.number(),
    maxScanAdmissionsPerBatch: v.number(),
    maxScanAdmissionsPerRun: v.number(),
    maxScanAdmissionsPerDay: v.number(),
  }),
  operations: v.object({
    functionCalls: v.number(),
    dbReads: v.number(),
    dbWrites: v.number(),
  }),
  actor: v.string(),
  reason: v.string(),
  lastError: v.optional(v.string()),
  batchesProcessed: v.number(),
  scanAdmissionBatches: v.number(),
  lastBatchWrites: v.number(),
  lastBatchReads: v.number(),
  startedAt: v.number(),
  completedAt: v.optional(v.number()),
  updatedAt: v.number(),
})
  .index("by_started_at", ["startedAt"])
  .index("by_status_and_updated_at", ["status", "updatedAt"]);

const skillsShCatalogEntries = defineTable({
  externalId: v.string(),
  sourceKind: v.union(
    v.literal("fixture"),
    v.literal("frozen-snapshot"),
    v.literal("staging-live"),
  ),
  githubOwnerId: v.number(),
  owner: v.string(),
  repo: v.string(),
  slug: v.string(),
  displayName: v.string(),
  sourceUrl: v.string(),
  githubRepoUrl: v.string(),
  githubPath: v.optional(v.string()),
  githubCommit: v.optional(v.string()),
  githubContentHash: v.optional(v.string()),
  sourceContentHash: v.string(),
  installs: v.number(),
  githubStars: v.optional(v.number()),
  sourceSnapshotId: v.string(),
  reconciliation: v.optional(
    v.object({
      kind: v.union(v.literal("new"), v.literal("exact-native"), v.literal("route-collision")),
      nativeSkillId: v.optional(v.id("skills")),
      nativeSlug: v.optional(v.string()),
      nativeStatsDownloads: v.optional(v.number()),
      claimOpportunity: v.boolean(),
      claimPublisherHandle: v.optional(v.string()),
      observedAt: v.number(),
    }),
  ),
  publicVisible: v.boolean(),
  publishedScanAttemptId: v.optional(v.id("skillsShCatalogScanAttempts")),
  scanStatus: v.union(
    v.literal("not-planned"),
    v.literal("planned"),
    v.literal("queued"),
    v.literal("clean"),
    v.literal("suspicious"),
    v.literal("malicious"),
    v.literal("failed"),
    v.literal("canceled"),
  ),
  firstObservedAt: v.number(),
  lastObservedAt: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_external_id", ["externalId"])
  .index("by_owner_and_source_kind_and_github_owner_id", ["owner", "sourceKind", "githubOwnerId"])
  .index("by_source_kind_and_github_owner_id_and_owner", ["sourceKind", "githubOwnerId", "owner"])
  .index("by_scan_status_and_updated_at", ["scanStatus", "updatedAt"]);

const skillsShCatalogScanAttempts = defineTable({
  entryId: v.id("skillsShCatalogEntries"),
  runId: v.id("skillsShCatalogRuns"),
  externalId: v.string(),
  githubOwnerId: v.optional(v.number()),
  owner: v.optional(v.string()),
  repo: v.optional(v.string()),
  slug: v.optional(v.string()),
  githubPath: v.optional(v.string()),
  githubCommit: v.optional(v.string()),
  githubContentHash: v.optional(v.string()),
  sourceContentHash: v.string(),
  artifactContentHash: v.optional(v.string()),
  skillScanRequestId: v.optional(v.id("skillScanRequests")),
  securityScanJobId: v.optional(v.id("securityScanJobs")),
  source: v.union(v.literal("skills-sh-catalog-fixture"), v.literal("skills-sh-catalog-test")),
  dispatchKind: v.union(v.literal("deterministic"), v.literal("real")),
  priority: v.literal("low"),
  status: v.union(
    v.literal("queued"),
    v.literal("running"),
    v.literal("succeeded"),
    v.literal("failed"),
    v.literal("canceled"),
  ),
  verdict: v.optional(
    v.union(
      v.literal("clean"),
      v.literal("suspicious"),
      v.literal("malicious"),
      v.literal("failed"),
    ),
  ),
  publicationRolledBackAt: v.optional(v.number()),
  completedAt: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_entry_and_source_content_hash", ["entryId", "sourceContentHash"])
  .index("by_run", ["runId"])
  .index("by_run_and_status", ["runId", "status"])
  .index("by_run_dispatch_kind_status_created_at", ["runId", "dispatchKind", "status", "createdAt"])
  .index("by_created_at", ["createdAt"])
  .index("by_status_and_created_at", ["status", "createdAt"])
  .index("by_dispatch_kind_and_status_and_created_at", ["dispatchKind", "status", "createdAt"]);

const skillsShMirrorControls = defineTable({
  key: v.literal("global"),
  enabled: v.boolean(),
  paused: v.boolean(),
  maxRowsPerRun: v.number(),
  maxRowsPerBatch: v.number(),
  maxDetailBytes: v.number(),
  latestCompletedLeaderboardRunId: v.optional(v.id("skillsShMirrorRuns")),
  activationLockToken: v.optional(v.string()),
  activationLockedAt: v.optional(v.number()),
  activationLeaderboardRunId: v.optional(v.id("skillsShMirrorRuns")),
  activationTrendingRunId: v.optional(v.id("skillsShMirrorRuns")),
  updatedBy: v.string(),
  reason: v.string(),
  updatedAt: v.number(),
}).index("by_key", ["key"]);

const skillsShMirrorRunCountsValidator = v.object({
  observed: v.number(),
  inserted: v.number(),
  updated: v.number(),
  unchanged: v.number(),
  rejected: v.number(),
  quarantined: v.optional(v.number()),
  quarantinedPreserved: v.optional(v.number()),
  conflicts: v.number(),
  detailsInserted: v.number(),
  detailsUpdated: v.number(),
  detailsUnchanged: v.number(),
  detailsMissing: v.number(),
  detailsTruncated: v.number(),
  tombstoned: v.number(),
  reactivated: v.number(),
  trendingJoined: v.optional(v.number()),
  trendingUpdated: v.optional(v.number()),
  trendingUnchanged: v.optional(v.number()),
  trendingMissing: v.optional(v.number()),
  trendingStaleRejected: v.optional(v.number()),
  trendingHydrationAttempts: v.optional(v.number()),
  trendingHydrated: v.optional(v.number()),
  trendingHydrationFailed: v.optional(v.number()),
  scansPlanned: v.literal(0),
  scansAdmitted: v.literal(0),
});

const skillsShMirrorRuns = defineTable({
  snapshotId: v.string(),
  sourceView: v.optional(v.union(v.literal("leaderboard"), v.literal("trending"))),
  sourceSnapshotHash: v.optional(v.string()),
  sourceCaptureWrites: v.optional(v.number()),
  status: v.union(
    v.literal("running"),
    v.literal("paused"),
    v.literal("reconciling"),
    v.literal("completed"),
    v.literal("failed"),
    v.literal("canceled"),
  ),
  sourceTotal: v.number(),
  sourcePageSize: v.number(),
  sourceMeasuredAt: v.string(),
  sourceDurationMs: v.optional(v.number()),
  page: v.number(),
  offset: v.number(),
  batchLeaseToken: v.optional(v.string()),
  batchLeaseExpiresAt: v.optional(v.number()),
  reconcileCursor: v.optional(v.string()),
  counts: skillsShMirrorRunCountsValidator,
  operations: v.object({
    functionCalls: v.number(),
    dbReads: v.number(),
    dbWrites: v.number(),
    sourceRequests: v.number(),
    sourceBytes: v.number(),
  }),
  actor: v.string(),
  reason: v.string(),
  activatedTrendingRunId: v.optional(v.id("skillsShMirrorRuns")),
  activationSnapshotId: v.optional(v.string()),
  activatedAt: v.optional(v.number()),
  startedAt: v.number(),
  completedAt: v.optional(v.number()),
  updatedAt: v.number(),
})
  .index("by_started_at", ["startedAt"])
  .index("by_source_view_and_status_and_source_snapshot_hash", [
    "sourceView",
    "status",
    "sourceSnapshotHash",
  ])
  .index("by_status_and_updated_at", {
    fields: ["status", "updatedAt"],
  });

const skillsShMirrorSourcePages = defineTable({
  snapshotHash: v.string(),
  sourceView: v.optional(v.union(v.literal("leaderboard"), v.literal("trending"))),
  page: v.number(),
  sourceTotal: v.number(),
  pageLength: v.number(),
  hasMore: v.boolean(),
  identityHash: v.string(),
  contentHash: v.string(),
  sourceBytes: v.number(),
  serializedBytes: v.number(),
  rows: v.array(skillsShMirrorSourceRowValidator),
  createdAt: v.number(),
})
  .index("by_snapshot_hash_and_page", ["snapshotHash", "page"])
  .index("by_source_view_and_page_and_created_at", ["sourceView", "page", "createdAt"]);

const skillsShMirrorClaimStatusValidator = v.union(
  v.literal("pending"),
  v.literal("failed"),
  v.literal("promoted"),
);

const skillsShMirrorDigests = defineTable({
  ...skillsShMirrorStoredRowValidator.fields,
  securityHold: v.optional(v.union(v.literal("leaderboardcoup"), v.literal("manual-review"))),
  reviewedScan: v.optional(
    v.object({
      requestId: v.id("skillScanRequests"),
      jobId: v.id("securityScanJobs"),
      githubContentHash: v.string(),
    }),
  ),
  scan: v.optional(
    v.object({
      kind: v.union(v.literal("clawscan"), v.literal("local-fixture")),
      requestId: v.id("skillScanRequests"),
      jobId: v.optional(v.id("securityScanJobs")),
      repo: v.string(),
      path: v.string(),
      commit: v.string(),
      sourceContentHash: v.string(),
      githubContentHash: v.string(),
      markdownPath: v.string(),
      markdownSha256: v.string(),
      markdownBytes: v.optional(v.number()),
      displayName: v.string(),
      summary: v.optional(v.string()),
      status: v.union(
        v.literal("pending"),
        v.literal("clean"),
        v.literal("suspicious"),
        v.literal("malicious"),
        v.literal("failed"),
      ),
      checks: v.optional(skillsShMirrorScanChecksValidator),
      completedAt: v.optional(v.number()),
    }),
  ),
  normalizedSlug: v.string(),
  normalizedSlugFirstToken: v.string(),
  normalizedDisplayName: v.string(),
  normalizedDisplayNameFirstToken: v.string(),
  searchSummary: v.optional(v.string()),
  searchText: v.string(),
  trendingRank: v.optional(v.number()),
  trendingLifetimeInstalls: v.optional(v.number()),
  trendingObservedAt: v.optional(v.number()),
  trendingSnapshotId: v.optional(v.string()),
  trendingObservedRunId: v.optional(v.id("skillsShMirrorRuns")),
  sourceFreshnessStatus: v.union(v.literal("observed-only"), v.literal("stale")),
  staleQuarantineReason: v.optional(v.string()),
  detailStatus: v.union(v.literal("available"), v.literal("missing")),
  observationFingerprint: v.string(),
  sourceSnapshotId: v.string(),
  lastObservedRunId: v.id("skillsShMirrorRuns"),
  active: v.boolean(),
  // Importer-owned row eligibility. The catalog-wide publication control is the
  // atomic exposure/rollback gate; invalid rows keep both fields false.
  publicVisible: v.boolean(),
  installable: v.boolean(),
  // Version cooldown. The stored version fields (path, commit, content hash,
  // detail) publish only once versionCooldownSatisfiedAt is set. While a
  // published version is held, newer upstream content is tracked in the
  // pending fields and not stored. Rows from before the cooldown have none of
  // these fields.
  versionFirstObservedAt: v.optional(v.number()),
  versionCooldownSatisfiedAt: v.optional(v.number()),
  versionCooldownDueAt: v.optional(v.number()),
  versionGithubIdentity: v.optional(v.string()),
  pendingContentHash: v.optional(v.string()),
  pendingGithubIdentity: v.optional(v.string()),
  pendingFirstObservedAt: v.optional(v.number()),
  pendingGithubPublication: v.optional(skillsShMirrorGithubPublicationValidator),
  claimStatus: v.optional(skillsShMirrorClaimStatusValidator),
  claimSkillId: v.optional(v.id("skills")),
  claimPublisherId: v.optional(v.id("publishers")),
  claimGithubSourceId: v.optional(v.id("githubSkillSources")),
  claimGithubPath: v.optional(v.string()),
  claimGithubCommit: v.optional(v.string()),
  claimGithubContentHash: v.optional(v.string()),
  claimAttempt: v.optional(v.number()),
  claimStartedAt: v.optional(v.number()),
  claimFailedAt: v.optional(v.number()),
  claimedAt: v.optional(v.number()),
  tombstonedAt: v.optional(v.number()),
  firstObservedAt: v.number(),
  lastObservedAt: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_external_id", ["externalId"])
  .index("by_active_visible_installable_fresh_slug", {
    fields: ["active", "publicVisible", "installable", "sourceFreshnessStatus", "normalizedSlug"],
  })
  .index("by_active_visible_installable_fresh_display", {
    fields: [
      "active",
      "publicVisible",
      "installable",
      "sourceFreshnessStatus",
      "normalizedDisplayName",
    ],
  })
  .index("by_active_visible_installable_fresh_slug_token", {
    fields: [
      "active",
      "publicVisible",
      "installable",
      "sourceFreshnessStatus",
      "normalizedSlugFirstToken",
    ],
  })
  .index("by_active_visible_installable_fresh_display_token", {
    fields: [
      "active",
      "publicVisible",
      "installable",
      "sourceFreshnessStatus",
      "normalizedDisplayNameFirstToken",
    ],
  })
  .index("by_active_and_normalized_slug", {
    fields: ["active", "normalizedSlug"],
  })
  .index("by_active_and_normalized_display_name", {
    fields: ["active", "normalizedDisplayName"],
  })
  .index("by_active_and_normalized_slug_first_token", {
    fields: ["active", "normalizedSlugFirstToken"],
  })
  .index("by_active_and_normalized_display_name_first_token", {
    fields: ["active", "normalizedDisplayNameFirstToken"],
  })
  .index("by_active_and_source_type_and_owner_and_repo_and_external_id", {
    fields: ["active", "sourceType", "owner", "repo", "externalId"],
  })
  .index("by_active_and_upstream_installs", {
    fields: ["active", "upstreamInstalls"],
  })
  .index("by_source_type_and_external_id", {
    fields: ["sourceType", "externalId"],
  })
  .index("by_last_observed_at", {
    fields: ["lastObservedAt"],
  })
  .searchIndex("search_by_search_text", {
    searchField: "searchText",
    filterFields: ["active", "publicVisible", "installable", "sourceFreshnessStatus"],
  });

const skillsShMirrorDetails = defineTable({
  externalId: v.string(),
  digestId: v.id("skillsShMirrorDigests"),
  ...skillsShMirrorDetailValidator.fields,
  verifiedContent: v.optional(
    v.object({
      requestId: v.id("skillScanRequests"),
      path: v.string(),
      sha256: v.string(),
      markdown: v.string(),
      bytes: v.number(),
      truncated: v.boolean(),
    }),
  ),
  sourceContentHash: v.optional(v.string()),
  sourceSnapshotId: v.string(),
  lastObservedRunId: v.id("skillsShMirrorRuns"),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_external_id", ["externalId"])
  .index("by_digest_id", {
    fields: ["digestId"],
  });

const skillsShMirrorFacets = defineTable({
  digestId: v.id("skillsShMirrorDigests"),
  externalId: v.string(),
  kind: v.union(v.literal("category"), v.literal("topic")),
  term: v.string(),
  active: v.boolean(),
  installs: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_digest_id_and_kind_and_term", ["digestId", "kind", "term"])
  .index("by_active_and_kind_and_term_and_installs_and_external_id", [
    "active",
    "kind",
    "term",
    "installs",
    "externalId",
  ]);

const skillsShMirrorConflicts = defineTable({
  runId: v.id("skillsShMirrorRuns"),
  externalId: v.string(),
  kind: v.union(
    v.literal("same-run-drift"),
    v.literal("trending-same-observation-drift"),
    v.literal("identity-mismatch"),
    v.literal("source-quarantine"),
  ),
  reason: v.optional(v.string()),
  upstreamSourceType: v.optional(v.string()),
  previousFingerprint: v.optional(v.string()),
  observedFingerprint: v.string(),
  page: v.number(),
  offset: v.number(),
  createdAt: v.number(),
})
  .index("by_run_id", ["runId"])
  .index("by_external_id_and_created_at", {
    fields: ["externalId", "createdAt"],
  })
  .index("by_run_id_and_external_id_and_kind", {
    fields: ["runId", "externalId", "kind"],
  });

const publisherAbuseScoreRuns = defineTable({
  modelVersion: v.string(),
  modelConfig: publisherAbuseModelConfigValidator,
  trigger: v.union(v.literal("cron"), v.literal("manual")),
  actorUserId: v.optional(v.id("users")),
  status: v.union(v.literal("running"), v.literal("completed"), v.literal("failed")),
  phase: v.union(v.literal("collecting"), v.literal("finalizing"), v.literal("completed")),
  collectCursor: v.optional(v.string()),
  finalizeCursor: v.optional(v.string()),
  startedAt: v.number(),
  completedAt: v.optional(v.number()),
  updatedAt: v.number(),
  scannedPublishers: v.number(),
  scoredPublishers: v.number(),
  finalizedScores: v.number(),
  nominatedPublishers: v.number(),
  passCount: v.number(),
  reviewCount: v.number(),
  potentialBanCandidateCount: v.number(),
  sumLogPressure: v.number(),
  sumSquaredLogPressure: v.number(),
  meanLogPressure: v.optional(v.number()),
  stdDevLogPressure: v.optional(v.number()),
  temporalPipelineKind: v.optional(v.literal("signals")),
  temporalMode: v.optional(v.union(v.literal("current"), v.literal("backfill"))),
  temporalScanComplete: v.optional(v.boolean()),
  temporalPipelinePhase: v.optional(
    v.union(
      v.literal("collecting"),
      v.literal("downloads_percentiles"),
      v.literal("spike_percentiles"),
      v.literal("excess_percentiles"),
      v.literal("classifying"),
      v.literal("synchronizing"),
      v.literal("completed"),
    ),
  ),
  temporalTodayDay: v.optional(v.number()),
  temporalSourceCursor: v.optional(v.string()),
  temporalDownloadsCursor: v.optional(v.string()),
  temporalSpikeCursor: v.optional(v.string()),
  temporalExcessCursor: v.optional(v.string()),
  temporalCandidateCursor: v.optional(v.string()),
  temporalSynchronyCursor: v.optional(v.string()),
  temporalSampleSize: v.optional(v.number()),
  temporalDownloadsSum: v.optional(v.number()),
  temporalDownloadsProcessed: v.optional(v.number()),
  temporalSpikeProcessed: v.optional(v.number()),
  temporalExcessProcessed: v.optional(v.number()),
  temporalDownloadsMedian: v.optional(v.number()),
  temporalDownloadsP95: v.optional(v.number()),
  temporalDownloadsP99: v.optional(v.number()),
  temporalSpikeP95: v.optional(v.number()),
  temporalSpikeP99: v.optional(v.number()),
  temporalExcessP95: v.optional(v.number()),
  temporalExcessP99: v.optional(v.number()),
  temporalBenchmark: v.optional(storedTemporalBenchmarkValidator),
  errorMessage: v.optional(v.string()),
  // Distinguishes an intentional stop from a scan failure in the staff UI.
  canceledAt: v.optional(v.number()),
  transientErrorCount: v.optional(v.number()),
  lastTransientError: v.optional(v.string()),
  lastTransientErrorAt: v.optional(v.number()),
  nextTransientRetryAt: v.optional(v.number()),
})
  .index("by_status_and_updated_at", ["status", "updatedAt"])
  .index("by_model_version_and_started_at", ["modelVersion", "startedAt"])
  .index("by_model_version_and_status_and_updated_at", ["modelVersion", "status", "updatedAt"])
  .index("by_model_version_and_status_and_trigger_and_updated_at", [
    "modelVersion",
    "status",
    "trigger",
    "updatedAt",
  ])
  .index("by_temporal_pipeline_kind_and_status_and_updated_at", [
    "temporalPipelineKind",
    "status",
    "updatedAt",
  ])
  .index("by_temporal_pipeline_kind_and_started_at", ["temporalPipelineKind", "startedAt"])
  .index("by_model_version_and_temporal_pipeline_kind_and_phase_started_at", [
    "modelVersion",
    "temporalPipelineKind",
    "temporalPipelinePhase",
    "startedAt",
  ])
  .index("by_model_status_phase_temporal_complete_started_at", [
    "modelVersion",
    "status",
    "phase",
    "temporalMode",
    "temporalScanComplete",
    "startedAt",
  ])
  .index("by_started_at", ["startedAt"]);

const publisherAbuseTemporalScanSamples = defineTable({
  runId: v.id("publisherAbuseScoreRuns"),
  recent30Downloads: v.number(),
  spikeMultiplier: v.number(),
  excess7Downloads: v.optional(v.number()),
  expirationTime: v.number(),
})
  .index("by_run_id_and_recent30_downloads", ["runId", "recent30Downloads"])
  .index("by_run_id_and_spike_multiplier", ["runId", "spikeMultiplier"])
  .index("by_run_id_and_excess7_downloads", ["runId", "excess7Downloads"])
  .index("by_expiration_time", ["expirationTime"]);

// Historical scan rows can omit fields required by newly computed scores.
const publisherAbuseTemporalScanScoreValidator = v.object({
  ...publisherAbuseTemporalScoreValidator.fields,
  expected7Downloads: v.optional(v.number()),
  excess7Downloads: v.optional(v.number()),
  sustainedDaysAboveThreshold: v.optional(v.number()),
  sustainedWindowDays: v.optional(v.number()),
  sustainedDailyDownloadThreshold: v.optional(v.number()),
  sustainedExpectedDailyDownloads: v.optional(v.number()),
  sustainedWindowDownloads: v.optional(v.number()),
  sustainedWindowInstalls: v.optional(v.number()),
  sustainedDailyDownloads: v.optional(v.array(v.number())),
});

const publisherAbuseTemporalScanCandidates = defineTable({
  runId: v.id("publisherAbuseScoreRuns"),
  synchronyEligible: v.optional(v.boolean()),
  ownerKey: v.string(),
  ownerPublisherId: v.optional(v.id("publishers")),
  ownerUserId: v.optional(v.id("users")),
  handleSnapshot: v.string(),
  skillId: v.id("skills"),
  slug: v.string(),
  displayName: v.string(),
  totalDownloads: v.number(),
  totalInstalls: v.number(),
  synchronyDailyDownloads: v.optional(v.array(v.number())),
  temporalScore: publisherAbuseTemporalScanScoreValidator,
  expirationTime: v.number(),
})
  .index("by_run_id", ["runId"])
  .index("by_run_id_and_synchrony_eligible_and_owner_key", [
    "runId",
    "synchronyEligible",
    "ownerKey",
  ])
  .index("by_expiration_time", ["expirationTime"]);

const publisherAbuseScores = defineTable({
  runId: v.id("publisherAbuseScoreRuns"),
  ownerKey: v.string(),
  ownerPublisherId: v.optional(v.id("publishers")),
  ownerUserId: v.optional(v.id("users")),
  handleSnapshot: v.string(),
  modelVersion: v.string(),
  label: publisherAbuseDryRunLabelValidator,
  rank: v.number(),
  pressure: v.number(),
  logPressure: v.number(),
  zScore: v.number(),
  publishedSkills: v.number(),
  totalInstalls: v.number(),
  totalStars: v.number(),
  totalDownloads: v.number(),
  installsPerSkill: v.number(),
  starsPerSkill: v.number(),
  downloadsPerSkill: v.number(),
  reasonCodes: v.array(v.string()),
  temporalHighSkillCount: v.optional(v.number()),
  temporalP99SkillCount: v.optional(v.number()),
  temporalSpikeSkillCount: v.optional(v.number()),
  temporalSustainedSkillCount: v.optional(v.number()),
  temporalMaxPressure: v.optional(v.number()),
  temporalBenchmark: v.optional(storedTemporalBenchmarkValidator),
  temporalEvidence: v.optional(
    v.array(
      v.object({
        skillId: v.id("skills"),
        slug: v.string(),
        displayName: v.string(),
        spike: v.boolean(),
        sustained: v.boolean(),
        nearConversion: v.optional(v.boolean()),
        pressure: v.number(),
        recent7Downloads: v.number(),
        recent7Installs: v.number(),
        previous30Downloads: v.number(),
        baseline7Downloads: v.number(),
        spikeMultiplier: v.number(),
        expected7Downloads: v.optional(v.number()),
        excess7Downloads: v.optional(v.number()),
        recent30Downloads: v.number(),
        recent30Installs: v.number(),
        downloadInstallRatio30: v.number(),
        downloads30dCohortBand: v.optional(v.union(v.literal("p95"), v.literal("p99"))),
        spikeMultiplierCohortBand: v.optional(v.union(v.literal("p95"), v.literal("p99"))),
        excess7DownloadsCohortBand: v.optional(v.union(v.literal("p95"), v.literal("p99"))),
        downloads30dVsPeerP95: v.optional(v.number()),
        spikeMultiplierVsPeerP95: v.optional(v.number()),
        excess7DownloadsVsPeerP95: v.optional(v.number()),
        sustainedDaysAboveThreshold: v.optional(v.number()),
        sustainedWindowDays: v.optional(v.number()),
        sustainedDailyDownloadThreshold: v.optional(v.number()),
        sustainedExpectedDailyDownloads: v.optional(v.number()),
        sustainedWindowDownloads: v.optional(v.number()),
        sustainedWindowInstalls: v.optional(v.number()),
        installDownloadRatio7: v.optional(v.number()),
        installDownloadRatio30: v.optional(v.number()),
        installDownloadExcessZScore7: v.optional(v.number()),
        installDownloadExcessZScore30: v.optional(v.number()),
        spikeWindowStartDay: v.optional(v.number()),
        spikeWindowEndDay: v.optional(v.number()),
        sustainedWindowStartDay: v.optional(v.number()),
        sustainedWindowEndDay: v.optional(v.number()),
        nearConversionWindowStartDay: v.optional(v.number()),
        nearConversionWindowEndDay: v.optional(v.number()),
        reasonCodes: v.array(v.string()),
      }),
    ),
  ),
  createdAt: v.number(),
})
  .index("by_run_and_rank", ["runId", "rank"])
  .index("by_run_and_label_and_rank", ["runId", "label", "rank"])
  .index("by_run_and_pressure", ["runId", "pressure"])
  .index("by_run_and_owner_key", ["runId", "ownerKey"])
  .index("by_owner_key_and_created_at", ["ownerKey", "createdAt"])
  .index("by_owner_key_and_model_version", ["ownerKey", "modelVersion"])
  .index("by_label_and_z_score", ["label", "zScore"]);

const publisherAbuseReviewNominations = defineTable({
  ownerKey: v.string(),
  ownerPublisherId: v.optional(v.id("publishers")),
  ownerUserId: v.optional(v.id("users")),
  handleSnapshot: v.string(),
  latestScoreId: v.id("publisherAbuseScores"),
  modelVersion: v.string(),
  label: publisherAbuseDryRunLabelValidator,
  status: publisherAbuseTriageStatusValidator,
  openedAt: v.number(),
  openedByRunId: v.id("publisherAbuseScoreRuns"),
  lastScoredAt: v.number(),
  reviewedByUserId: v.optional(v.id("users")),
  reviewedAt: v.optional(v.number()),
  notes: v.optional(v.string()),
  warningSentAt: v.optional(v.number()),
  warningExpiresAt: v.optional(v.number()),
  warningScoreId: v.optional(v.id("publisherAbuseScores")),
  warningRunId: v.optional(v.id("publisherAbuseScoreRuns")),
  warningPendingAt: v.optional(v.number()),
  warningPendingScoreId: v.optional(v.id("publisherAbuseScores")),
  warningPendingRunId: v.optional(v.id("publisherAbuseScoreRuns")),
  updatedAt: v.number(),
})
  .index("by_owner_key_and_model_version", ["ownerKey", "modelVersion"])
  .index("by_status_and_last_scored_at", ["status", "lastScoredAt"])
  .index("by_status_and_updated_at", ["status", "updatedAt"])
  .index("by_status_and_reviewed_at", ["status", "reviewedAt"])
  .index("by_status_and_label_and_last_scored_at", ["status", "label", "lastScoredAt"])
  .index("by_status_and_model_version_and_label_and_last_scored_at", [
    "status",
    "modelVersion",
    "label",
    "lastScoredAt",
  ])
  .index("by_label_and_status_and_last_scored_at", ["label", "status", "lastScoredAt"])
  .index("by_last_scored_at", ["lastScoredAt"]);

const publisherAbuseReviewEvents = defineTable({
  nominationId: v.id("publisherAbuseReviewNominations"),
  ownerKey: v.string(),
  actorUserId: v.optional(v.id("users")),
  runId: v.optional(v.id("publisherAbuseScoreRuns")),
  scoreId: v.optional(v.id("publisherAbuseScores")),
  eventType: v.union(
    v.literal("nomination_opened"),
    v.literal("nomination_score_updated"),
    v.literal("autoban_warning_sent"),
    v.literal("triage_status_changed"),
  ),
  previousStatus: v.optional(publisherAbuseTriageStatusValidator),
  nextStatus: v.optional(publisherAbuseTriageStatusValidator),
  previousLabel: v.optional(publisherAbuseDryRunLabelValidator),
  nextLabel: v.optional(publisherAbuseDryRunLabelValidator),
  notes: v.optional(v.string()),
  createdAt: v.number(),
})
  .index("by_nomination_and_created_at", ["nominationId", "createdAt"])
  .index("by_owner_key_and_created_at", ["ownerKey", "createdAt"])
  .index("by_actor_and_created_at", ["actorUserId", "createdAt"]);

const publisherAbuseSignalTypeValidator = v.union(
  v.literal("high_install_download_ratio"),
  v.literal("sustained_downloads_flat_installs"),
  v.literal("download_spike_flat_installs"),
  v.literal("sustained_abnormal_download_days"),
  v.literal("owner_synchronized_download_trends"),
);

const publisherAbuseSignalReviewStatusValidator = v.union(
  v.literal("open"),
  v.literal("snoozed"),
  v.literal("dismissed"),
);

const publisherAbuseSignals = defineTable({
  signalType: publisherAbuseSignalTypeValidator,
  ownerKey: v.string(),
  ownerPublisherId: v.union(v.id("publishers"), v.null()),
  ownerUserId: v.union(v.id("users"), v.null()),
  handleSnapshot: v.string(),
  skillId: v.id("skills"),
  skillSlug: v.string(),
  skillDisplayName: v.string(),
  latestRunId: v.optional(v.id("publisherAbuseScoreRuns")),
  latestScoreId: v.optional(v.id("publisherAbuseScores")),
  firstSeenAt: v.number(),
  lastSeenAt: v.number(),
  seenCount: v.number(),
  recent7Downloads: v.number(),
  recent7Installs: v.number(),
  recent7InstallDownloadRatio: v.number(),
  recent30Downloads: v.number(),
  recent30Installs: v.number(),
  recent30InstallDownloadRatio: v.number(),
  allTimeDownloads: v.number(),
  allTimeInstalls: v.number(),
  allTimeInstallDownloadRatio: v.number(),
  temporalBenchmark: v.optional(storedTemporalBenchmarkValidator),
  expected7Downloads: v.optional(v.number()),
  excess7Downloads: v.optional(v.number()),
  spikeMultiplier: v.optional(v.number()),
  sustainedDaysAboveThreshold: v.optional(v.number()),
  sustainedWindowDays: v.optional(v.number()),
  sustainedDailyDownloadThreshold: v.optional(v.number()),
  sustainedExpectedDailyDownloads: v.optional(v.number()),
  sustainedWindowDownloads: v.optional(v.number()),
  sustainedWindowInstalls: v.optional(v.number()),
  reasonCodes: v.optional(v.array(v.string())),
  portfolioEvidence: v.optional(publisherAbusePortfolioEvidenceValidator),
  // The workflow is retired, but production rows keep this data until a
  // separately approved migration exports or removes it.
  reviewStatus: v.optional(publisherAbuseSignalReviewStatusValidator),
  snoozedUntil: v.optional(v.number()),
  evidenceAcknowledgedAt: v.optional(v.number()),
  evidenceBaselineDownloads: v.optional(v.number()),
  evidenceBaselineInstalls: v.optional(v.number()),
  freshDownloadsSinceSnooze: v.optional(v.number()),
  freshInstallsSinceSnooze: v.optional(v.number()),
  snoozeCount: v.optional(v.number()),
  recurrenceCount: v.optional(v.number()),
  notificationBaselineDownloads: v.optional(v.number()),
  notificationBaselineInstalls: v.optional(v.number()),
  reviewedByUserId: v.optional(v.id("users")),
  reviewedAt: v.optional(v.number()),
  reviewNote: v.optional(v.string()),
  lastChangedAt: v.optional(v.number()),
  needsNotification: v.optional(v.boolean()),
  notificationClaimedAt: v.optional(v.number()),
  lastNotifiedAt: v.optional(v.number()),
  lastNotificationError: v.optional(v.string()),
})
  .index("by_last_seen_at", ["lastSeenAt"])
  .index("by_signal_type_and_last_seen_at", ["signalType", "lastSeenAt"])
  .index("by_owner_key_and_last_seen_at", ["ownerKey", "lastSeenAt"])
  .index("by_owner_key_and_signal_type", ["ownerKey", "signalType"])
  .index("by_skill_and_signal_type", ["skillId", "signalType"])
  .index("by_skill_signal_type_and_owner_key", ["skillId", "signalType", "ownerKey"]);

const publisherAbuseSignalReviewEventTypeValidator = v.union(
  v.literal("snoozed"),
  v.literal("dismissed"),
  v.literal("reopened"),
);

// Kept only so existing audit rows remain valid. No active function reads or
// writes this table after the workflow retirement.
const publisherAbuseSignalReviewEvents = defineTable({
  signalId: v.id("publisherAbuseSignals"),
  ownerKey: v.string(),
  actorUserId: v.id("users"),
  eventType: publisherAbuseSignalReviewEventTypeValidator,
  previousStatus: publisherAbuseSignalReviewStatusValidator,
  nextStatus: publisherAbuseSignalReviewStatusValidator,
  note: v.optional(v.string()),
  snoozedUntil: v.optional(v.number()),
  createdAt: v.number(),
});

// Kept only so existing VirusTotal scan log rows remain valid. No active function
// reads or writes this table after the VirusTotal retirement.
const vtScanLogs = defineTable({
  type: v.union(v.literal("daily_rescan"), v.literal("backfill"), v.literal("pending_poll")),
  total: v.number(),
  updated: v.number(),
  unchanged: v.number(),
  errors: v.number(),
  flaggedSkills: v.optional(
    v.array(
      v.object({
        slug: v.string(),
        status: v.string(),
      }),
    ),
  ),
  durationMs: v.number(),
  createdAt: v.number(),
}).index("by_type_date", ["type", "createdAt"]);

const apiTokens = defineTable({
  userId: v.id("users"),
  label: v.string(),
  prefix: v.string(),
  tokenHash: v.string(),
  createdAt: v.number(),
  lastUsedAt: v.optional(v.number()),
  revokedAt: v.optional(v.number()),
})
  .index("by_user", ["userId"])
  .index("by_hash", ["tokenHash"]);

const cliDeviceCodes = defineTable({
  deviceCodeHash: v.string(),
  userCodeHash: v.string(),
  userCode: v.string(),
  label: v.string(),
  scope: v.string(),
  status: v.union(
    v.literal("pending"),
    v.literal("approved"),
    v.literal("denied"),
    v.literal("consumed"),
    v.literal("expired"),
  ),
  approvedByUserId: v.optional(v.id("users")),
  createdAt: v.number(),
  expiresAt: v.number(),
  approvedAt: v.optional(v.number()),
  consumedAt: v.optional(v.number()),
  deniedAt: v.optional(v.number()),
})
  .index("by_device_code_hash", ["deviceCodeHash"])
  .index("by_user_code_hash", ["userCodeHash"])
  .index("by_status_expires", ["status", "expiresAt"]);

const httpRateLimitKeys = defineTable({
  name: v.string(),
  key: v.string(),
  shard: v.optional(v.number()),
  lastTouchedAt: v.number(),
  expiresAt: v.number(),
})
  .index("by_name_and_key_and_shard", ["name", "key", "shard"])
  .index("by_name_and_key_and_expires_at", ["name", "key", "expiresAt"])
  .index("by_expires_at", ["expiresAt"]);

const downloadMetricTargetKind = v.union(v.literal("skill"), v.literal("package"));
const downloadMetricIdentityKind = v.union(v.literal("user"), v.literal("ip"));

const downloadMetricDedupes = defineTable({
  targetKind: downloadMetricTargetKind,
  targetId: v.string(),
  identityKind: downloadMetricIdentityKind,
  identityHash: v.string(),
  dayStart: v.number(),
  createdAt: v.number(),
})
  .index("by_target_identity_day", [
    "targetKind",
    "targetId",
    "identityKind",
    "identityHash",
    "dayStart",
  ])
  .index("by_day", ["dayStart"]);

const packageInstallMetricDedupes = defineTable({
  targetKind: v.literal("package"),
  targetId: v.id("packages"),
  metricKind: v.literal("install"),
  identityKind: downloadMetricIdentityKind,
  identityHash: v.string(),
  dayStart: v.number(),
  createdAt: v.number(),
})
  .index("by_target_metric_identity_day", [
    "targetKind",
    "targetId",
    "metricKind",
    "identityKind",
    "identityHash",
    "dayStart",
  ])
  .index("by_day", ["dayStart"]);

const packageInstallSourceMetricDedupes = defineTable({
  source: installSource,
  packageId: v.id("packages"),
  identityKind: downloadMetricIdentityKind,
  identityHash: v.string(),
  dayStart: v.number(),
  createdAt: v.number(),
})
  // Identity fields lead so one prefix answers "has this identity counted for the source today?".
  .index("by_source_identity_day_package", [
    "source",
    "identityKind",
    "identityHash",
    "dayStart",
    "packageId",
  ])
  .index("by_day", ["dayStart"]);

// The aggregates below hold counts only: no identity kind, hash, user or IP.
const installSourceHourlyStats = defineTable({
  source: installSource,
  dayStart: v.number(),
  hourStart: v.number(),
  identities: v.number(),
  downloads: v.number(),
  updatedAt: v.number(),
})
  .index("by_source_hour", ["source", "hourStart"])
  .index("by_day", ["dayStart"]);

const installSourceDailyStats = defineTable({
  source: installSource,
  dayStart: v.number(),
  identities: v.number(),
  downloads: v.number(),
  updatedAt: v.number(),
}).index("by_source_day", ["source", "dayStart"]);

const installSourceTotals = defineTable({
  source: installSource,
  identities: v.number(),
  downloads: v.number(),
  updatedAt: v.number(),
}).index("by_source", ["source"]);

const packageInstallSourceDailyStats = defineTable({
  source: installSource,
  dayStart: v.number(),
  packageId: v.id("packages"),
  downloads: v.number(),
  updatedAt: v.number(),
})
  .index("by_source_day_package", ["source", "dayStart", "packageId"])
  .index("by_package_day_source", ["packageId", "dayStart", "source"]);

const packageInstallSourceTotals = defineTable({
  source: installSource,
  packageId: v.id("packages"),
  // Stored so reports never hydrate package documents, which can be large.
  packageName: v.string(),
  downloads: v.number(),
  updatedAt: v.number(),
})
  .index("by_source_package", ["source", "packageId"])
  .index("by_source_downloads", ["source", "downloads"]);

const installTelemetryDedupes = defineTable({
  userId: v.id("users"),
  skillId: v.id("skills"),
  dayStart: v.number(),
  createdAt: v.number(),
})
  .index("by_user_skill_day", ["userId", "skillId", "dayStart"])
  .index("by_user", ["userId"])
  .index("by_user_createdAt", ["userId", "createdAt"])
  .index("by_skill", ["skillId"])
  .index("by_day", ["dayStart"]);

const reservedSlugs = defineTable({
  slug: v.string(),
  originalOwnerUserId: v.id("users"),
  originalOwnerPublisherId: v.optional(v.id("publishers")),
  deletedAt: v.number(),
  expiresAt: v.number(),
  reason: v.optional(v.string()),
  releasedAt: v.optional(v.number()),
})
  .index("by_slug", ["slug"])
  .index("by_slug_active_deletedAt", ["slug", "releasedAt", "deletedAt"])
  .index("by_owner", ["originalOwnerUserId"])
  .index("by_expiry", ["expiresAt"]);

const reservedHandles = defineTable({
  handle: v.string(),
  rightfulOwnerUserId: v.id("users"),
  reason: v.optional(v.string()),
  releasedAt: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_handle", ["handle"])
  .index("by_handle_active_updatedAt", ["handle", "releasedAt", "updatedAt"])
  .index("by_owner", ["rightfulOwnerUserId"]);

const registryArtifactBackupSyncState = defineTable({
  key: v.string(),
  cursor: v.optional(v.string()),
  isDone: v.optional(v.boolean()),
  updatedAt: v.number(),
}).index("by_key", ["key"]);

const registryArtifactBackupJobs = defineTable({
  targetKind: v.union(v.literal("skillVersion"), v.literal("packageRelease")),
  skillVersionId: v.optional(v.id("skillVersions")),
  packageReleaseId: v.optional(v.id("packageReleases")),
  status: v.union(
    v.literal("pending"),
    v.literal("running"),
    v.literal("succeeded"),
    v.literal("exhausted"),
    v.literal("missingArtifact"),
  ),
  reason: v.union(v.literal("publish"), v.literal("seed"), v.literal("retry"), v.literal("sync")),
  attempts: v.number(),
  nextRunAt: v.number(),
  leaseToken: v.optional(v.string()),
  leaseExpiresAt: v.optional(v.number()),
  claimedAt: v.optional(v.number()),
  lastAttemptAt: v.optional(v.number()),
  lastError: v.optional(v.string()),
  completedAt: v.optional(v.number()),
  exhaustedAt: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
})
  .index("by_status_nextRunAt", ["status", "nextRunAt"])
  .index("by_status_leaseExpiresAt", ["status", "leaseExpiresAt"])
  .index("by_status_attempts", ["status", "attempts"])
  .index("by_skill_version", ["skillVersionId"])
  .index("by_package_release", ["packageReleaseId"])
  .index("by_updatedAt", ["updatedAt"]);

const userSkillInstalls = defineTable({
  userId: v.id("users"),
  skillId: v.id("skills"),
  firstSeenAt: v.number(),
  lastSeenAt: v.number(),
  lastVersion: v.optional(v.string()),
})
  .index("by_user", ["userId"])
  .index("by_user_lastSeenAt", ["userId", "lastSeenAt"])
  .index("by_user_skill", ["userId", "skillId"])
  .index("by_skill", ["skillId"]);

const userPackageInstalls = defineTable({
  userId: v.id("users"),
  packageId: v.id("packages"),
  firstSeenAt: v.number(),
  lastSeenAt: v.number(),
  lastVersion: v.optional(v.string()),
  metricRecordedAt: v.optional(v.number()),
})
  .index("by_user", ["userId"])
  .index("by_user_lastSeenAt", ["userId", "lastSeenAt"])
  .index("by_user_package", ["userId", "packageId"])
  .index("by_package", ["packageId"]);

const skillOwnershipTransfers = defineTable({
  skillId: v.id("skills"),
  fromUserId: v.id("users"),
  toUserId: v.id("users"),
  status: v.union(
    v.literal("pending"),
    v.literal("accepted"),
    v.literal("rejected"),
    v.literal("cancelled"),
    v.literal("expired"),
  ),
  message: v.optional(v.string()),
  requestedAt: v.number(),
  respondedAt: v.optional(v.number()),
  expiresAt: v.number(),
})
  .index("by_skill", ["skillId"])
  .index("by_from_user", ["fromUserId"])
  .index("by_to_user", ["toUserId"])
  .index("by_to_user_status", ["toUserId", "status"])
  .index("by_from_user_status", ["fromUserId", "status"])
  .index("by_skill_status", ["skillId", "status"]);

const searchAggregateStates = defineTable({
  key: v.literal("plugin"),
  cursor: v.union(v.string(), v.null()),
  processedThrough: v.number(),
  revision: v.number(),
  coverageStart: v.number(),
  skillCoverageStart: v.optional(v.number()),
  coverageGapStart: v.optional(v.number()),
  coverageGapEnd: v.optional(v.number()),
}).index("by_key", ["key"]);
const searchDailyAggregates = defineTable({
  dayStart: v.number(),
  query: v.string(),
  source: searchInsightSource,
  artifactKind: searchArtifactKind,
  scope: v.optional(searchScope),
  category: v.string(),
  intent: v.string(),
  searches: v.number(),
  officialGaps: v.number(),
  zeroResults: v.number(),
  expirationTime: v.number(),
})
  .index("by_dayStart_and_source_and_query_and_category_and_intent", [
    "dayStart",
    "source",
    "query",
    "category",
    "intent",
  ])
  .index("by_artifact_day", ["artifactKind", "dayStart"])
  .index("by_artifact_source_day", ["artifactKind", "source", "dayStart"])
  .index("by_bucket", [
    "artifactKind",
    "scope",
    "dayStart",
    "source",
    "query",
    "category",
    "intent",
  ])
  .index("by_expirationTime", ["expirationTime"]);
const searchClassificationRuns = defineTable({
  artifactKind: v.optional(searchArtifactKind),
  weekStart: v.number(),
  weekEnd: v.number(),
  processedAt: v.number(),
  status: v.union(v.literal("available"), v.literal("unavailable")),
  expectedQualified: v.number(),
  classifiedCount: v.number(),
  truncated: v.optional(v.boolean()),
  model: v.string(),
  modelVersion: v.string(),
  failureCode: v.optional(v.string()),
  expirationTime: v.number(),
})
  .index("by_weekEnd", ["weekEnd"])
  .index("by_expirationTime", ["expirationTime"]);
const searchWeeklyClassifications = defineTable(
  searchClassification.extend({ expirationTime: v.number() }),
)
  .index("by_query_and_weekEnd", ["query", "weekEnd"])
  .index("by_weekEnd", ["weekEnd"])
  .index("by_expirationTime", ["expirationTime"]);
const searchWeeklyDigests = defineTable({
  weekEnd: v.number(),
  status: v.union(
    v.literal("claimed"),
    v.literal("sent"),
    v.literal("failed"),
    v.literal("exhausted"),
  ),
  attempts: v.number(),
  claimedUntil: v.number(),
  nextAttemptAt: v.number(),
  sentAt: v.optional(v.number()),
  failureCode: v.optional(v.string()),
  expirationTime: v.number(),
  payload: v.optional(searchDigestValidator),
})
  .index("by_weekEnd", ["weekEnd"])
  .index("by_status_and_nextAttemptAt", ["status", "nextAttemptAt"])
  .index("by_expiration_time", ["expirationTime"]);

const searchReportRuns = defineTable({
  request: reportRequest,
  requestKey: v.string(),
  sourceRevision: v.string(),
  reportVersion: v.union(
    v.literal("search-report-v1"),
    v.literal("search-report-v2"),
    v.literal("search-report-v3"),
  ),
  refreshOf: v.optional(v.id("searchReportRuns")),
  workId: v.optional(v.string()),
  requestedAt: v.number(),
  expirationTime: v.number(),
  completedAt: v.optional(v.number()),
  previousAttempts: v.optional(v.number()),
  state: v.union(v.literal("pending"), v.literal("ready"), v.literal("failed")),
  failureCode: v.optional(v.string()),
  chunkCount: v.optional(v.number()),
  resultBytes: v.optional(v.number()),
  resultHash: v.optional(v.string()),
})
  .index("by_requestKey", ["requestKey"])
  .index("by_refreshOf", ["refreshOf"])
  .index("by_expirationTime", ["expirationTime"]);
const searchReportChunks = defineTable({
  reportId: v.id("searchReportRuns"),
  index: v.number(),
  bytes: v.bytes(),
  expirationTime: v.number(),
})
  .index("by_reportId_index", ["reportId", "index"])
  .index("by_expirationTime", ["expirationTime"]);

// Membership only: metadata, ownership, moderation and releases are always read live.
const aiCatalogSnapshots = defineTable({
  publisherId: v.optional(v.id("publishers")),
  state: v.union(
    v.literal("building"),
    v.literal("ready"),
    v.literal("retired"),
    v.literal("failed"),
  ),
  section: v.union(v.literal("publishers"), v.literal("skills"), v.literal("packages")),
  cursor: v.union(v.string(), v.null()),
  step: v.number(),
  counts: v.object({ publishers: v.number(), skills: v.number(), packages: v.number() }),
  createdAt: v.number(),
  updatedAt: v.number(),
  completedAt: v.optional(v.number()),
  expirationTime: v.number(),
  scheduledId: v.optional(v.id("_scheduled_functions")),
  error: v.optional(v.string()),
})
  .index("by_publisher_state", ["publisherId", "state"])
  .index("by_expirationTime", ["expirationTime"]);

const catalogShardFields = { snapshotId: v.id("aiCatalogSnapshots"), ordinal: v.number() };
const aiCatalogShards = defineTable(
  v.union(
    v.object({
      ...catalogShardFields,
      section: v.literal("publishers"),
      ids: v.array(v.id("publishers")),
    }),
    v.object({ ...catalogShardFields, section: v.literal("skills"), ids: v.array(v.id("skills")) }),
    v.object({
      ...catalogShardFields,
      section: v.literal("packages"),
      ids: v.array(v.id("packages")),
    }),
  ),
).index("by_snapshot_section_ordinal", ["snapshotId", "section", "ordinal"]);

export default defineSchema({
  aiCatalogSnapshots,
  aiCatalogShards,
  searchReportRuns,
  searchReportChunks,
  searchAggregateStates,
  searchDailyAggregates,
  searchWeeklyClassifications,
  searchClassificationRuns,
  searchWeeklyDigests,
  ...authTables,
  authSessions,
  authRefreshTokens,
  users,
  publishers,
  githubOrgMemberships,
  publisherMembers,
  publisherInvites,
  publisherImageUploadTickets,
  skillPublishUploadTickets,
  officialPublishers,
  githubSkillSources,
  githubSkillContents,
  githubSkillCandidates,
  githubSkillScans,
  skills,
  skillSlugAliases,
  packages,
  packageReleases,
  catalogClassificationResults,
  pluginCategoryRefreshes,
  packageInspectorWarnings,
  packageInspectorFindingNotifications,
  packageInspectorScanCursors,
  packageInspectorScanStates,
  packageSdkUsage,
  securityScanJobs,
  securityScanDispatchState,
  skillEvaluationRuns,
  skillScanRequests,
  skillScanRequestFileChunks,
  skillCardGenerationJobs,
  packageStatEvents,
  downloadAnalyticsReports,
  pluginSearchObservations,
  packageDailyStats,
  packageLeaderboards,
  packageTrustedPublishers,
  packagePublishTokens,
  packagePublishUploadTickets,
  pluginPortalUploads,
  packageBadges,
  featuredSelections,
  packageSearchDigest,
  packageCapabilitySearchDigest,
  templateRankSequence,
  templateDisplaySnapshots,
  packageTopicSearchDigest,
  packagePluginCategorySearchDigest,
  skillVersions,
  skillPresentationAssets,
  publishAttempts,
  publishFinalizationCursors,
  publicationOutcomeRollups,
  publicationOutcomeAlerts,
  skillVersionFingerprints,
  skillBadges,
  skillEmbeddings,
  embeddingSkillMap,
  skillSearchDigest,
  curatedSkillSearchDigest,
  skillTopicSearchDigest,
  skillDailyStats,
  skillHourlyStats,
  skillHourlyStatStates,
  skillLeaderboards,
  skillStatBackfillState,
  globalStats,
  rankingMetricImports,
  canonicalTrendingSnapshots,
  canonicalTrendingItems,
  canonicalTrendingNativePools,
  canonicalTrendingNativePoolItems,
  skillStatEvents,
  skillStatUpdateCursors,
  skillStatDocSyncLeases,
  skillReports,
  skillAppeals,
  skillModerationEventLogs,
  packageReports,
  packageAppeals,
  packageModerationEventLogs,
  officialPluginMigrations,
  catalogFeedPublications,
  stars,
  promotions,
  auditLogs,
  systemSettings,
  skillsShCatalogControls,
  skillsShCatalogRuns,
  skillsShCatalogEntries,
  skillsShCatalogScanAttempts,
  skillsShMirrorControls,
  skillsShMirrorRuns,
  skillsShMirrorSourcePages,
  skillsShMirrorDigests,
  skillsShMirrorDetails,
  skillsShMirrorFacets,
  skillsShMirrorConflicts,
  publisherAbuseScoreRuns,
  publisherAbuseTemporalScanSamples,
  publisherAbuseTemporalScanCandidates,
  publisherAbuseScores,
  publisherAbuseReviewNominations,
  publisherAbuseReviewEvents,
  publisherAbuseSignals,
  publisherAbuseSignalReviewEvents,
  vtScanLogs,
  apiTokens,
  cliDeviceCodes,
  httpRateLimitKeysV2: httpRateLimitKeys,
  downloadMetricDedupes,
  packageInstallMetricDedupes,
  packageInstallSourceMetricDedupes,
  installSourceHourlyStats,
  installSourceDailyStats,
  installSourceTotals,
  packageInstallSourceDailyStats,
  packageInstallSourceTotals,
  installTelemetryDedupes,
  reservedSlugs,
  reservedHandles,
  registryArtifactBackupSyncState,
  registryArtifactBackupJobs,
  userSkillInstalls,
  userPackageInstalls,
  skillOwnershipTransfers,
});
