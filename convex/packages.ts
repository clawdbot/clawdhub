import { getAuthUserId } from "@convex-dev/auth/server";
import type {
  ApiV1PackageVersionPublicationResponse,
  PackageChannel,
  PackageFamily as PublicPackageFamily,
  PluginCategorySlug,
  PackageModerationQueueStatus,
  PackageOfficialMigrationListPhase,
  PackageOfficialMigrationPhase,
  ServerPackagePublishRequest,
} from "clawhub-schema";
import {
  INTERNAL_UNCATEGORIZED_CATEGORY,
  isPluginCategorySlug,
  isTemplateCategoryFilterSlug,
  normalizeCatalogTopic,
  normalizeCatalogTopics,
  normalizePluginCategories,
  resolveDeclaredTemplateCategory,
  resolvePluginCategories,
} from "clawhub-schema/catalogMetadata";
import { MANAGED_MCP_DEFINITION_PATH } from "clawhub-schema/managedMcpUrls";
import { validateOpenClawExternalCodePluginPackageContents } from "clawhub-schema/openclawContract";
import { PACKAGE_CATEGORY_BATCH_LIMIT } from "clawhub-schema/packageLimits";
import { getPackageScopeOwnerMismatch } from "clawhub-schema/packageNames";
import {
  getPluginDiscoveryExclusion,
  resolveStoredPluginCategories,
} from "clawhub-schema/pluginCategories";
import {
  findPluginBundleManifest,
  isAgentPluginManifest,
  isAgentPluginV11,
  selectPluginManifest,
} from "clawhub-schema/pluginInput";
import { getPage, type IndexKey } from "convex-helpers/server/pagination";
import { paginationOptsValidator, type PaginationOptions } from "convex/server";
import { ConvexError, v } from "convex/values";
import semver from "semver";
import { buildPluginDetailHref, parseScopedPackageName } from "../src/lib/pluginRoutes";
import { buildTemplateDetailHref } from "../src/lib/templateRoutes";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  syncPackageSearchDigestForPackageId,
} from "./functions";
import {
  assertAdmin,
  assertModerator,
  assertRole,
  getOptionalActiveAuthUserId,
  requireActiveUserById,
  requireUserFromAction,
  requireUser,
} from "./lib/access";
import {
  assertArtifactAppealFinalAction,
  assertArtifactAppealTransition,
  assertArtifactReportFinalAction,
  assertArtifactReportTransition,
  readArtifactReportStatus,
  appendPackageModerationEventLog,
} from "./lib/artifactModeration";
import { setPackageFeaturedForActor } from "./lib/badgeWrites";
import {
  type CatalogTextMatch as PackageSearchMatch,
  matchCatalogText,
} from "./lib/catalogTextMatch";
import { generatePackageChangelogPreview } from "./lib/changelog";
import {
  ACTIVITY_TREND_DAYS,
  buildDailyMetricTrends,
  clampActivityTrendEndDay,
  getActivityTrendRangeForEndDay,
} from "./lib/downloadTrend";
import {
  buildPackageInspectorFindingsEmail,
  buildPackageInspectorValidationUrl,
} from "./lib/emails";
import { endorAnalysisSchema, endorAnalysisValidator } from "./lib/endorAnalysis";
import { storedFilesValidator } from "./lib/fileValidators";
import { runActionRef, runMutationRef, runQueryRef } from "./lib/functionRefs";
import { requireGitHubAccountAge } from "./lib/githubAccount";
import { normalizeGitHubRepository } from "./lib/githubActionsOidc";
import { readGlobalPublicPluginsCount } from "./lib/globalStats";
import { sha256Hex } from "./lib/hash";
import {
  decodeIndexCursor as decodePackageIndexCursor,
  decodeIndexKeyValue as decodePackageIndexKeyValue,
  encodeIndexCursor as encodePackageIndexCursor,
  encodeIndexKeyValue as encodePackageIndexKeyValue,
} from "./lib/indexCursor";
import {
  readInitialPluginFamilyPage,
  canReadInitialPluginFamilyPage,
} from "./lib/initialPluginFamilyRead";
import { toDayKey } from "./lib/leaderboards";
import { officialBrandMatch, officialBrandPrefixes, officialBrandKey } from "./lib/officialBrand";
import { isOfficialPublisher, toPublicPublisherWithOfficial } from "./lib/officialPublishers";
import { verifyOpenClawPublishAuthorization } from "./lib/openClawPublishAuthorization";
import { getPackageReleaseArtifactSha256, packageArtifactSummary } from "./lib/packageArtifacts";
import {
  createPackageListReadCache,
  readPackageCapabilities,
  matchesCatalogOfficial,
  packageMatchesListFilters,
  toPublicPackageListItemFromPackage,
  MAX_PUBLIC_LIST_PAGE_SIZE,
  MAX_PUBLIC_LIST_FILTER_SCAN_DOCUMENTS,
  packageListScanStatusValidator,
  type PackageListScanStatus,
  type PublicPackageListItem,
  type PackageDigestLike,
  type PackageOwnerAccessRef,
  type PublicPackageListPage,
  viewerCanAccessPackageOwner,
  canViewerReadPackage,
  digestMatchesFilters,
  isTemplateCatalogPublisherAvailable,
  digestMatchesSearchFilters,
  toPublicPackageListItem,
  getPackageByNormalizedName,
} from "./lib/packageCatalogRead";
import { verifyPublishFileStorageMetadata } from "./lib/packageFileVerification";
import {
  resolvePackageIcon,
  resolveTemplatePackageIcon,
  withThemeBackgrounds,
} from "./lib/packageIcons";
import {
  filterPackageInspectorFindingsForFamily,
  packageInspectorIssueInputValidator,
  type PackageInspectorFinding,
  type PackageInspectorAuthorRemediation,
} from "./lib/packageInspectorFinding";
import {
  isPackageInspectorFailureOutcome,
  type PackageInspectorFailure,
  packageInspectorFailureValidator,
  type PackageInspectorOutcome,
  packageInspectorOutcomeValidator,
  UNRESOLVED_OPENCLAW_TARGET_VERSION,
} from "./lib/packageInspectorOutcome";
import { decodePublicPageCursor, encodePublicPageCursor } from "./lib/packagePageCursor";
import {
  assertManualRecoveryFinalization,
  assertPackageRecoveryEligibility,
  manualPackageRecovery,
} from "./lib/packagePublishRecovery";
import { tryNormalizePackageName } from "./lib/packageReadName";
import { hasMissingPackageRecommendedScore } from "./lib/packageRecommendationRead";
import {
  assertPackageVersion,
  bundleMcpInventoryPath,
  MAX_BUNDLE_MCP_INVENTORY_BYTES,
  derivePluginManifestSummary,
  ensurePluginNameMatchesPackage,
  extractBundlePluginArtifacts,
  extractCodePluginArtifacts,
  maybeParseJson,
  normalizePackageName,
  normalizePublishFiles,
  resolveBundleReleasePresentation,
  summarizePackageForSearch,
  toConvexSafeJsonValue,
} from "./lib/packageRegistry";
import {
  comparePackageReleaseOrder,
  resolvePackageReleaseFamily,
} from "./lib/packageReleaseFamily";
import {
  type PackagePublishActor,
  bundleManifestFormatValidator,
  packagePublishActorValidator,
  packageTemplateInventoryValidator,
} from "./lib/packageReleaseValidators";
import {
  hasNoPublishedPackageVersions,
  isPublishedPackageRelease,
} from "./lib/packageReleaseVisibility";
import {
  assertOfficialPluginIdAvailable,
  assertPackageRuntimeIdAvailable,
  findConflictingOfficialPlugin,
} from "./lib/packageRuntimeIdentity";
import {
  isPublicSdkUsageRelease,
  recordPackageInspectorScan,
  sdkUsageArtifactSha256,
} from "./lib/packageSdkUsage";
import {
  MAX_SDK_USAGE_ENTRIES,
  sdkUsageReport,
  type SdkUsageReport,
} from "./lib/packageSdkUsageContract";
import { readStagedSdkUsageReport } from "./lib/packageSdkUsageStorage";
import { extractPackageDigestFields } from "./lib/packageSearchDigestProjection";
import {
  getPackageTrustReasons,
  isPackageBlockedFromPublic,
  normalizePackageScanStatus,
  resolvePackageReleaseScanStatus,
  resolvePublicPackageScanStatus,
  getPackageDownloadSecurityBlock,
} from "./lib/packageSecurity";
import {
  toPublicPackage,
  toPublicPackageRelease,
  toPublicPluginRelease,
  getReadablePackageByName,
  selectPublishedPackageRelease,
  readPublishedPackageTags,
  readPackageForViewer,
  resolvePluginUpdateSource,
  readPackageSnapshotForViewer,
  readPackageReleaseSnapshotForViewer,
  readPackageVersionForViewer,
} from "./lib/packageViewerRead";
import {
  collectPluginApiRetirements,
  pluginApiRetirement,
  type PluginApiRetirement,
} from "./lib/pluginApiRetirements";
import {
  classifyPluginCategories,
  readPluginCategoryDocumentation,
} from "./lib/pluginCategoryClassification";
import {
  pluginCategoryClassificationValidator,
  type PluginCategoryClassification,
} from "./lib/pluginCategoryClassificationContract";
import { assertConsolidatedRelease, downloadPatch } from "./lib/pluginConsolidation";
import { isEnglishPluginListing } from "./lib/pluginDiscovery";
import { isPluginInspectorReleaseScanDispatchEnabled } from "./lib/pluginInspectorReleaseScan";
import {
  assertPluginScanEvidence,
  isExplicitPluginScanSource,
  isSingleScanPlugin,
} from "./lib/pluginScanRouting";
import {
  declaredThemeSourcePaths,
  MAX_THEME_SOURCE_BYTES,
  packageThemePreviewFields,
} from "./lib/pluginThemes";
import { toPublicPublisher } from "./lib/public";
import { assertOperationalPackageRetryFinalization } from "./lib/publishAttemptOperationalRecovery";
import {
  ACTIVE_PUBLISH_ATTEMPT_STATUSES,
  failedPublishAttemptPatch,
} from "./lib/publishAttemptState";
import {
  assertCanManageOwnedResource,
  canAccessPublisherOwnerScope,
  getPublisherByHandle,
  getPersonalPublisherForUser,
  getOwnerPublisher,
  getPublisherMembership,
  isPublisherActive,
  isPublisherRoleAllowed,
  PUBLISHER_HANDLE_PATTERN,
  normalizePublisherHandle,
} from "./lib/publishers";
import {
  findOversizedPublishFile,
  getPublishFileSizeError,
  getPublishTotalSizeError,
  MAX_PUBLISH_TOTAL_BYTES,
} from "./lib/publishLimits";
import { stripUndefinedForStoredPublish } from "./lib/publishStorage";
import { assertRankingMetricWritesAllowed } from "./lib/rankingMetricsImportLock";
import {
  computeRecommendationScore,
  RECOMMENDATION_SCORE_VERSION,
} from "./lib/recommendationScore";
import { MAX_ACTIVE_REPORTS_PER_USER, MAX_REPORT_REASON_LENGTH } from "./lib/reporting";
import {
  compareRankedSearchKeys,
  isDemotedExactMatch,
  rankedSearchKey,
  verificationRank,
  type SearchTrustSignals,
} from "./lib/searchRanking";
import { tokenize } from "./lib/searchText";
import {
  aigAnalysisValidator,
  skillSpectorAnalysisValidator,
} from "./lib/securityAnalysisValidators";
import { hashSkillFiles } from "./lib/skills/fileHash";
import { buildPackageInventoryDigest } from "./lib/skills/skillMarkdown";
import { buildDeterministicPackageZip } from "./lib/skillZip";
import { matchesStorageSha256 } from "./lib/storageDigests";
import { readOptionalTextFile, readStorageText } from "./lib/storageText";
import { classifyTemplateCategories } from "./lib/templateCategoryClassification";
import { selectTemplateDetailRelease } from "./lib/templateDetailView";
import {
  MAX_TEMPLATE_DISPLAY_ARCHIVE_BYTES,
  templateDisplayBindingValidator,
  templateDisplayDataValidator,
} from "./lib/templateDisplayData";
import {
  sameTemplateDisplayBinding,
  templateDisplayBinding,
  writeTemplateDisplaySnapshot,
} from "./lib/templateDisplaySnapshot";
import {
  toStoredPackageFamily,
  toPublicPackageFamily,
  withStoredPackageFamily,
  type StoredPackageFamily,
} from "./lib/templateStorage";
import { PACKAGE_TRENDING_LEADERBOARD_KIND } from "./packageLeaderboards";
import schema, { llmAnalysisValidator } from "./schema";
type PackageFamily = StoredPackageFamily;

const MAX_PUBLIC_LIST_FILTER_SCAN_PAGES = 6;
const MAX_PLUGIN_EXPORT_LIST_LIMIT = 250;
const MAX_PLUGIN_VALIDATION_REPORT_PAGE_SIZE = 50;
const MAX_SEARCH_PAGE_SIZE = 200;
const MAX_DIRECT_PACKAGE_SEARCH_CANDIDATES = 20;
const MAX_DIRECT_PACKAGE_FULL_TEXT_CANDIDATES = 40;
const STABLE_PACKAGE_FAMILIES = ["skill", "code-plugin", "bundle-plugin"] as const;
const MAX_PACKAGE_VERSION_DELETE_LOOKUP_CANDIDATES = 4;
const MAX_POINTERLESS_RELEASE_SURVIVOR_SCAN = 100;
// Release rows can approach 1 MiB, and trigger-wrapped patches materialize full documents.
const PACKAGE_RELEASE_TAG_CLEANUP_BATCH_SIZE = 4;
// The recent scan probe reads full release rows plus each parent package in one transaction.
const MAX_PACKAGE_RELEASE_SCAN_RECENT_CANDIDATES = 4;
const MAX_PACKAGE_RELEASE_SCAN_BACKLOG_CANDIDATES = 8;
const MAX_APPEAL_MESSAGE_LENGTH = 2_000;
const MAX_OFFICIAL_MIGRATION_BLOCKERS = 20;
const MAX_OFFICIAL_MIGRATION_FIELD_LENGTH = 300;
const MAX_OFFICIAL_MIGRATION_NOTES_LENGTH = 2_000;
const MAX_STORED_PACKAGE_METADATA_DEPTH = 10;
const CURRENT_TEMPLATE_PROFILE_POLICY_VERSION = 1;
const PLUGIN_EXPORT_FAMILIES = ["code-plugin", "bundle-plugin"] as const;

function computePackageRecommendationScore(
  stats: Doc<"packages">["stats"],
  context?: { createdAt?: number; updatedAt?: number; now?: number },
) {
  return computeRecommendationScore(
    {
      downloads: stats.downloads,
      installs: stats.installs,
      stars: stats.stars,
    },
    context,
  );
}

function computePackageRecommendationPatch(
  stats: Doc<"packages">["stats"],
  context?: { createdAt?: number; updatedAt?: number; now?: number },
) {
  return {
    recommendedScore: computePackageRecommendationScore(stats, context),
    recommendedScoreVersion: RECOMMENDATION_SCORE_VERSION,
  };
}

function getPackageRecommendedScoreIndexName(family: Doc<"packages">["family"] | undefined) {
  return family ? "by_active_family_recommended_score" : "by_active_recommended_score";
}

async function getPackageRecommendedIndexName(
  ctx: Pick<QueryCtx, "db">,
  family: Doc<"packages">["family"] | undefined,
) {
  const missingScore = await hasMissingPackageRecommendedScore(ctx, family);
  if (missingScore) return null;
  return getPackageRecommendedScoreIndexName(family);
}

const packageOfficialMigrationPhaseValidator = v.union(
  v.literal("planned"),
  v.literal("published"),
  v.literal("clawpack-ready"),
  v.literal("legacy-zip-only"),
  v.literal("metadata-ready"),
  v.literal("blocked"),
  v.literal("ready-for-openclaw"),
);

const PACKAGE_STAT_EVENT_BATCH_SIZE = 100;
export const PROCESSED_PACKAGE_STAT_EVENT_PRUNE_CONFIRMATION_TOKEN =
  "PRUNE_PROCESSED_PACKAGE_STAT_EVENTS";
const DEFAULT_PROCESSED_PACKAGE_STAT_EVENT_RETENTION_DAYS = 7;
// A completed 24-hour window can start almost 25 hours before the current time.
const MIN_PROCESSED_PACKAGE_STAT_EVENT_RETENTION_DAYS = 2;
const MAX_PROCESSED_PACKAGE_STAT_EVENT_RETENTION_DAYS = 90;
const DEFAULT_PROCESSED_PACKAGE_STAT_EVENT_PRUNE_BATCH_SIZE = 1_000;
const MAX_PROCESSED_PACKAGE_STAT_EVENT_PRUNE_BATCH_SIZE = 5_000;
const DEFAULT_PROCESSED_PACKAGE_STAT_EVENT_PRUNE_MAX_BATCHES = 20;
const MAX_PROCESSED_PACKAGE_STAT_EVENT_PRUNE_MAX_BATCHES = 100;

type ProcessedPackageStatEventPruneBatchResult = {
  cutoffProcessedAt: number;
  dryRun: boolean;
  matched: number;
  deleted: number;
  hasMore: boolean;
};

type ProcessedPackageStatEventPruneResult = {
  cutoffProcessedAt: number;
  retentionDays: number;
  dryRun: boolean;
  batches: number;
  matched: number;
  deleted: number;
  stoppedReason: "empty" | "max_batches";
  scheduledContinuation: boolean;
};

function clampPackageStatInt(value: number, min: number, max: number) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(Math.floor(value), max));
}

function normalizeProcessedPackageStatEventRetentionDays(retentionDays: number | undefined) {
  return clampPackageStatInt(
    retentionDays ?? DEFAULT_PROCESSED_PACKAGE_STAT_EVENT_RETENTION_DAYS,
    MIN_PROCESSED_PACKAGE_STAT_EVENT_RETENTION_DAYS,
    MAX_PROCESSED_PACKAGE_STAT_EVENT_RETENTION_DAYS,
  );
}

function normalizeProcessedPackageStatEventPruneBatchSize(batchSize: number | undefined) {
  return clampPackageStatInt(
    batchSize ?? DEFAULT_PROCESSED_PACKAGE_STAT_EVENT_PRUNE_BATCH_SIZE,
    1,
    MAX_PROCESSED_PACKAGE_STAT_EVENT_PRUNE_BATCH_SIZE,
  );
}

function normalizeProcessedPackageStatEventPruneMaxBatches(maxBatches: number | undefined) {
  return clampPackageStatInt(
    maxBatches ?? DEFAULT_PROCESSED_PACKAGE_STAT_EVENT_PRUNE_MAX_BATCHES,
    1,
    MAX_PROCESSED_PACKAGE_STAT_EVENT_PRUNE_MAX_BATCHES,
  );
}

function inferOwnerHandleFromScopedPackageName(name: string) {
  const match = /^@([^/]+)\//.exec(name);
  return match?.[1] || undefined;
}

function getPackageSlugFromName(name: string) {
  return name.split("/").pop()?.trim() || "plugin-name";
}

function getClawHubPublisherHandleSuggestion(handle: string) {
  const suggestion = handle
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 40)
    .replace(/[._-]+$/g, "");
  return PUBLISHER_HANDLE_PATTERN.test(suggestion) ? suggestion : null;
}

function getScopedPackageMissingPublisherMessage(params: {
  scopedOwnerHandle: string;
  packageName: string;
  legacyPersonalOwnerHandle?: string;
}) {
  if (!PUBLISHER_HANDLE_PATTERN.test(params.scopedOwnerHandle)) {
    const suggestedOwnerHandle = getClawHubPublisherHandleSuggestion(params.scopedOwnerHandle);
    const packageSlug = getPackageSlugFromName(params.packageName);
    const renameGuidance = suggestedOwnerHandle
      ? ` Rename package.json to a ClawHub-compatible scope, such as "@${suggestedOwnerHandle}/${packageSlug}", then publish again.`
      : " Rename package.json to a ClawHub-compatible scope that starts and ends with a lowercase letter or number and uses lowercase letters, numbers, hyphens, dots, or underscores, then publish again.";
    return `Cannot publish ${params.packageName}: package.json name is scoped to "@${params.scopedOwnerHandle}", but ClawHub publisher handles must start and end with a lowercase letter or number and may only use lowercase letters, numbers, hyphens, dots, or underscores.${renameGuidance}`;
  }
  if (params.legacyPersonalOwnerHandle) {
    const displayName = params.scopedOwnerHandle
      .split(/[-_]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
    return `Cannot publish ${params.packageName}: package.json name is scoped to "@${params.scopedOwnerHandle}", but ClawHub has no "@${params.scopedOwnerHandle}" publisher.\n\nThis package already exists under your personal publisher "@${params.legacyPersonalOwnerHandle}". To move it into the matching org publisher, run:\n\n  clawhub publisher create ${params.scopedOwnerHandle} --display-name "${displayName || params.scopedOwnerHandle}"\n  clawhub package transfer ${params.packageName} --to ${params.scopedOwnerHandle} --reason "Move legacy personal package into @${params.scopedOwnerHandle}"\n\nThen rerun publish.`;
  }
  return `Cannot publish ${params.packageName}: package.json name is scoped to "@${params.scopedOwnerHandle}", but ClawHub has no "@${params.scopedOwnerHandle}" publisher. Create it with "clawhub publisher create ${params.scopedOwnerHandle}".`;
}

function getScopedPackagePublishAccessMessage(params: {
  scopedOwnerHandle: string;
  packageName: string;
}) {
  return [
    `Cannot publish ${params.packageName}: package.json name is scoped to "@${params.scopedOwnerHandle}", but your account does not have publish rights to the "@${params.scopedOwnerHandle}" ClawHub organization.`,
    "Create the matching ClawHub organization if it does not exist, get publish rights to that organization, or rename package.json name to use an organization scope you control.",
  ].join("\n\n");
}

function isTrustedOpenClawPluginPackage(params: {
  family: PackageFamily;
  normalizedName: string;
  ownerPublisher?: Pick<Doc<"publishers">, "handle" | "deletedAt"> | null;
}) {
  if (params.family !== "code-plugin" && params.family !== "bundle-plugin") return false;
  if (!params.normalizedName.startsWith("@openclaw/")) return false;
  const ownerHandle = params.ownerPublisher?.handle?.trim().toLowerCase();
  return ownerHandle === "openclaw" && params.ownerPublisher?.deletedAt === undefined;
}

const internalRefs = internal as unknown as {
  packages: {
    backfillPackageReleaseScansInternal: unknown;
    insertReleaseInternal: unknown;
    getPackageByNameInternal: unknown;
    findPackagePublishResultInternal: unknown;
    getTrustedPublisherByPackageIdInternal: unknown;
    getByNameForViewerInternal: unknown;
    getPackageByIdInternal: unknown;
    getReleaseByIdInternal: unknown;
    assertCanGenerateChangelogPreviewInternal: unknown;
    getReleaseByPackageAndVersionInternal: unknown;
    getPackageReleaseScanBackfillBatchInternal: unknown;
    listVersionsForViewerInternal: unknown;
    getVersionByNameForViewerInternal: unknown;
    publishPackageForUserInternal: unknown;
    insertAuditLogInternal: unknown;
    backfillLatestPackageScanStatusInternal: unknown;
    normalizeOfficialPublisherPackagesInternal: unknown;
    insertPackageInspectorWarningsInternal: unknown;
    sendPackageInspectorFindingsEmailInternal: unknown;
    getPackageInspectorEmailContextInternal: unknown;
    markPackageInspectorFindingsEmailedInternal: unknown;
    claimPackageInspectorScanBatchInternal: unknown;
    ingestPackageInspectorScanResultsInternal: unknown;
    discardPendingPackagePublicationInternal: unknown;
    cleanupReassignedPackageReleaseTagsInternal: unknown;
    publishPendingReleaseInternal: unknown;
  };
  pluginInspectorDispatch: {
    dispatchPluginInspectorReleaseScanInternal: unknown;
  };
  packagePublishTokens: {
    createInternal: unknown;
    getByIdInternal: unknown;
    revokeInternal: unknown;
  };
  skills: {
    getSkillBySlugInternal: unknown;
  };
  users: {
    getByIdInternal: unknown;
    getByHandleInternal: unknown;
  };
  publishers: {
    getByIdInternal: unknown;
    resolvePublishTargetForUserInternal: unknown;
  };
  publishAttempts: {
    createPackagePublishAttemptInternal: unknown;
    findExistingPublishAttemptForArtifactInternal: unknown;
    claimPackagePublishAttemptForFinalizationInternal: unknown;
    releasePackagePublishAttemptFinalizationClaimInternal: unknown;
    recordPackagePublishAttemptFinalizedInternal: unknown;
  };
  securityScan: {
    enqueuePackageReleaseScanInternal: unknown;
  };
};

type PackageInspectorMetadata = {
  inspectorVersion?: string;
  targetOpenClawVersion?: string;
};

function hasAuthorRemediation(finding: PackageInspectorFinding) {
  return Boolean(finding.authorRemediation?.summary || pluginApiRetirement(finding));
}
type DbReaderCtx = Pick<QueryCtx | MutationCtx, "db">;
const BAN_USER_PACKAGES_BATCH_SIZE = 25;
const PACKAGE_PUBLISH_TOKEN_REVOKE_BATCH_SIZE = 25;
type PackageSoftDeletedReason = "user.banned" | "user.deactivated" | "publisher.deleted";
const ownedPackageScanScopeValidator = v.optional(
  v.union(v.literal("ownerUserId"), v.literal("personalPublisher")),
);
const hardDeletePackageSourceValidator = v.union(
  v.literal("admin"),
  v.literal("account.delete"),
  v.literal("publisher.delete"),
);
type OwnedPackageScanScope = "ownerUserId" | "personalPublisher";
type PackagePublishAuthContext =
  | {
      kind: "user";
      actorUserId: Id<"users">;
      manualOverrideReason?: string;
    }
  | {
      kind: "github-actions";
      publishToken: Doc<"packagePublishTokens">;
    };
type PackageTrustedPublisherDoc = Doc<"packageTrustedPublishers">;
type VerifiedPortalZip = { storageId: Id<"_storage">; sha256: string; size: number };
type PackagePublishOptions = {
  verifiedPortalZip?: VerifiedPortalZip;
  portalArchiveSha256?: string;
  requireSecurityChecks?: boolean;
  onFilesAdopted?: () => void;
};
type PackageDoc = Doc<"packages">;
type PackageReleaseScanStatus = ReturnType<typeof resolvePackageReleaseScanStatus>;
type PackageReleaseModerationQueueDoc = Omit<Doc<"packageReleases">, "createdAt"> & {
  createdAt?: number;
};
type PackageReportStatus = "open" | "confirmed" | "dismissed";
type PackageReportFinalAction = "none" | "quarantine" | "revoke";
type PackageAppealFinalAction = "none" | "approve";
type PackageModerationQueueItem = {
  packageId: Id<"packages">;
  releaseId: Id<"packageReleases">;
  name: string;
  displayName: string;
  family: PublicPackageFamily;
  channel: PackageChannel;
  isOfficial: boolean;
  version: string;
  createdAt: number;
  artifactKind?: Doc<"packageReleases">["artifactKind"] | null;
  scanStatus: PackageReleaseScanStatus;
  moderationState?: NonNullable<Doc<"packageReleases">["manualModeration"]>["state"] | null;
  moderationReason?: string | null;
  sourceRepo?: string | null;
  sourceCommit?: string | null;
  reportCount: number;
  lastReportedAt?: number | null;
  reasons: string[];
};
type PackageReportListItem = {
  reportId: Id<"packageReports">;
  packageId: Id<"packages">;
  releaseId?: Id<"packageReleases"> | null;
  name: string;
  displayName: string;
  family: PublicPackageFamily;
  version?: string | null;
  reason?: string | null;
  status: PackageReportStatus;
  createdAt: number;
  reporter: {
    userId: Id<"users">;
    handle?: string | null;
    displayName?: string | null;
  };
  triagedAt?: number | null;
  triagedBy?: Id<"users"> | null;
  triageNote?: string | null;
  actionTaken?: PackageReportFinalAction | null;
};
type PackageAppealStatus = "open" | "accepted" | "rejected";
type PackageAppealListItem = {
  appealId: Id<"packageAppeals">;
  packageId: Id<"packages">;
  releaseId: Id<"packageReleases">;
  name: string;
  displayName: string;
  family: PublicPackageFamily;
  version: string;
  message: string;
  status: PackageAppealStatus;
  createdAt: number;
  submitter: {
    userId: Id<"users">;
    handle?: string | null;
    displayName?: string | null;
  };
  resolvedAt?: number | null;
  resolvedBy?: Id<"users"> | null;
  resolutionNote?: string | null;
  actionTaken?: PackageAppealFinalAction | null;
};
type PackageOfficialMigrationListItem = {
  migrationId: Id<"officialPluginMigrations">;
  bundledPluginId: string;
  packageName: string;
  packageId?: Id<"packages"> | null;
  owner?: string | null;
  sourceRepo?: string | null;
  sourcePath?: string | null;
  sourceCommit?: string | null;
  phase: PackageOfficialMigrationPhase;
  blockers: string[];
  hostTargetsComplete: boolean;
  scanClean: boolean;
  moderationApproved: boolean;
  runtimeBundlesReady: boolean;
  notes?: string | null;
  createdAt: number;
  updatedAt: number;
};
type PackageModerationStatus = {
  package: {
    packageId: Id<"packages">;
    name: string;
    displayName: string;
    family: PublicPackageFamily;
    channel: PackageChannel;
    isOfficial: boolean;
    reportCount: number;
    lastReportedAt?: number | null;
    scanStatus?: Doc<"packages">["scanStatus"];
  };
  latestRelease: {
    releaseId: Id<"packageReleases">;
    version: string;
    artifactKind?: Doc<"packageReleases">["artifactKind"] | null;
    scanStatus: PackageReleaseScanStatus;
    moderationState?: NonNullable<Doc<"packageReleases">["manualModeration"]>["state"] | null;
    moderationReason?: string | null;
    blockedFromDownload: boolean;
    reasons: string[];
    createdAt: number;
  } | null;
};

function isLinkedPersonalPublisher(
  ownerUserId: Id<"users">,
  publisher: Doc<"publishers"> | null | undefined,
) {
  return publisher?.kind === "user" && publisher.linkedUserId === ownerUserId;
}

function getPackageOwnerKey(
  pkg: Pick<PackageDoc, "ownerUserId" | "ownerPublisherId">,
  options?: {
    nextOwnerPublisherId?: Id<"publishers">;
    ownerPublisher?: Doc<"publishers"> | null;
  },
) {
  if (pkg.ownerPublisherId) return `publisher:${pkg.ownerPublisherId}`;
  if (
    options?.nextOwnerPublisherId &&
    isLinkedPersonalPublisher(pkg.ownerUserId, options.ownerPublisher)
  ) {
    return `publisher:${options.nextOwnerPublisherId}`;
  }
  return `user:${pkg.ownerUserId}`;
}

function getRequestedPackageOwnerKey(args: {
  ownerUserId: Id<"users">;
  ownerPublisherId?: Id<"publishers">;
}) {
  return args.ownerPublisherId ? `publisher:${args.ownerPublisherId}` : `user:${args.ownerUserId}`;
}

const PRIVATE_NON_LATEST_PUBLISH_ERROR =
  "A private package release cannot publish while a newer public release stays latest.";

function privateReleaseWouldPublishUnderPublicPackage(args: {
  shouldPromoteLatest: boolean;
  packageChannel: string | undefined;
  releaseChannel: string | undefined;
}) {
  return (
    !args.shouldPromoteLatest &&
    args.releaseChannel === "private" &&
    args.packageChannel !== "private"
  );
}

function derivePackagePublisherChannel(args: {
  requestedChannel?: PackageChannel;
  currentChannel?: PackageChannel;
  currentIsReservation?: boolean;
  publisherOfficial: boolean;
}) {
  if (
    args.currentChannel === "private" &&
    !args.currentIsReservation &&
    args.requestedChannel === undefined
  ) {
    return "private";
  }
  if (args.publisherOfficial) {
    return args.requestedChannel === "private" ? "private" : "official";
  }
  return args.requestedChannel ?? "community";
}

function isReservedPackagePlaceholder(pkg: PackageDoc | null | undefined) {
  return Boolean(pkg && !pkg.latestReleaseId && !pkg.latestVersionSummary);
}

function shouldIncludePackageReportsInModerationQueue(
  reportCount: number,
  status: PackageModerationQueueStatus,
) {
  return reportCount > 0 && (status === "open" || status === "all");
}

function shouldIncludeReleaseInModerationQueue(
  release: Doc<"packageReleases">,
  scanStatus: PackageReleaseScanStatus,
  status: PackageModerationQueueStatus,
) {
  const manualState = release.manualModeration?.state;
  if (status === "manual") return Boolean(manualState);
  if (status === "blocked") {
    return manualState === "quarantined" || manualState === "revoked" || scanStatus === "malicious";
  }
  if (status === "all") return Boolean(manualState) || scanStatus !== "clean";
  return (
    manualState === "quarantined" ||
    manualState === "revoked" ||
    scanStatus === "suspicious" ||
    scanStatus === "malicious" ||
    scanStatus === "pending"
  );
}

function getPackageReleaseCreatedAt(release: PackageReleaseModerationQueueDoc) {
  return typeof release.createdAt === "number" ? release.createdAt : release._creationTime;
}

function toPackageModerationQueueItem(
  pkg: Doc<"packages">,
  release: PackageReleaseModerationQueueDoc,
): PackageModerationQueueItem {
  const scanStatus = resolvePackageReleaseScanStatus(release);
  const reportCount = pkg.reportCount ?? 0;
  const source = (release.source && typeof release.source === "object" ? release.source : {}) as {
    repo?: unknown;
    commit?: unknown;
  };

  return {
    packageId: pkg._id,
    releaseId: release._id,
    name: pkg.name,
    displayName: pkg.displayName,
    family: toPublicPackageFamily(pkg.family),
    channel: pkg.channel,
    isOfficial: pkg.isOfficial,
    version: release.version,
    createdAt: getPackageReleaseCreatedAt(release),
    artifactKind: release.artifactKind ?? null,
    scanStatus,
    moderationState: release.manualModeration?.state ?? null,
    moderationReason: release.manualModeration?.reason ?? null,
    sourceRepo: typeof source.repo === "string" ? source.repo : null,
    sourceCommit: typeof source.commit === "string" ? source.commit : null,
    reportCount,
    lastReportedAt: pkg.lastReportedAt ?? null,
    reasons: getPackageTrustReasons(release, scanStatus, reportCount),
  };
}

type OfficialFirstPackageCategoryCursorState = {
  phase: "official" | "community";
  cursor: string | null;
};
const STABLE_PACKAGE_DISCOVERY_CURSOR_PREFIX = "pkgstable:";
type StablePackageFamily = (typeof STABLE_PACKAGE_FAMILIES)[number];
type StablePackageDiscoverySourceState = { key: IndexKey | null; done: boolean };
type StablePackageDiscoveryCursorState = {
  sort: "updated" | "created" | "downloads" | "recommended" | "installs";
  sources: Record<StablePackageFamily, StablePackageDiscoverySourceState>;
};
const OFFICIAL_FIRST_PACKAGE_CATEGORY_CURSOR_PREFIX = "pkgofficialfirst:";

async function runAfterRef(
  ctx: {
    scheduler: {
      runAfter: (delayMs: number, ref: never, args: never) => Promise<unknown>;
    };
  },
  delayMs: number,
  ref: unknown,
  args: unknown,
) {
  return await ctx.scheduler.runAfter(delayMs, ref as never, args as never);
}

type DashboardPackageListItem = {
  _id: Id<"packages">;
  name: string;
  displayName: string;
  family: PublicPackageFamily;
  channel: PackageChannel;
  isOfficial: boolean;
  runtimeId: string | null;
  sourceRepo: string | null;
  summary: string | null;
  categories?: string[];
  topics?: string[];
  ownerUserId: Id<"users">;
  ownerPublisherId?: Id<"publishers">;
  latestVersion: string | null;
  inspectorWarningCount: number;
  apiRetirements: PluginApiRetirement[];
  topInspectorFinding?: {
    message: string;
    remediation?: string;
  };
  stats: Doc<"packages">["stats"];
  verification: Doc<"packages">["verification"];
  scanStatus: Doc<"packages">["scanStatus"];
  createdAt: number;
  updatedAt: number;
  pendingReview?: true;
  latestRelease: {
    version: string;
    createdAt: number;
    llmStatus: string | null;
  } | null;
};

async function viewerCanManagePackageOwner(
  ctx: DbReaderCtx,
  digest: PackageOwnerAccessRef,
  viewerUserId: Id<"users"> | undefined,
) {
  if (!viewerUserId) return false;
  if (!digest.ownerPublisherId) return digest.ownerUserId === viewerUserId;

  const ownerPublisher = await ctx.db.get(digest.ownerPublisherId);
  return await canAccessPublisherOwnerScope(ctx, {
    publisher: ownerPublisher,
    userId: viewerUserId,
    allowedPublisherRoles: ["admin"],
    legacyOwnerUserId: digest.ownerUserId,
  });
}

function toManagerPackageRelease(release: Doc<"packageReleases">, family: PackageFamily) {
  return {
    ...toPublicPackageRelease(release, family),
    softDeletedAt: release.softDeletedAt,
    ownerDeletedAt: release.ownerDeletedAt,
  };
}

async function paginatePublishedPackageReleases(
  ctx: QueryCtx,
  packageId: Id<"packages">,
  paginationOpts: PaginationOptions,
) {
  const numItems = Math.max(1, Math.min(paginationOpts.numItems, MAX_PUBLIC_LIST_PAGE_SIZE));
  const scanLimit = Math.min(
    MAX_PUBLIC_LIST_FILTER_SCAN_DOCUMENTS,
    numItems * MAX_PUBLIC_LIST_FILTER_SCAN_PAGES,
  );
  // Convex allows one native pagination call per query, including filtered pages.
  return await ctx.db
    .query("packageReleases")
    .withIndex("by_package_active_created", (q) =>
      q.eq("packageId", packageId).eq("softDeletedAt", undefined),
    )
    .filter((q) =>
      q.and(
        q.eq(q.field("ownerDeletedAt"), undefined),
        q.or(
          q.eq(q.field("publicationStatus"), undefined),
          q.eq(q.field("publicationStatus"), "published"),
        ),
      ),
    )
    .order("desc")
    .paginate({
      ...paginationOpts,
      numItems,
      maximumRowsRead: Math.min(paginationOpts.maximumRowsRead ?? scanLimit, scanLimit),
    });
}

async function getDashboardRelease(ctx: DbReaderCtx, pkg: Doc<"packages">) {
  let releaseId = pkg.latestReleaseId ?? pkg.tags.latest;
  if (!releaseId) {
    // A prerelease-only package can have aliases, but no default release. Don't
    // guess between distinct tag targets or fan out across them for every row.
    const targets = new Set(Object.values(pkg.tags));
    if (targets.size !== 1) return null;
    [releaseId] = targets;
  }
  return selectPublishedPackageRelease(ctx, pkg, { releaseId });
}

function dashboardScanStatus(pkg: Doc<"packages">, release: Doc<"packageReleases"> | null) {
  if (!release) return pkg.scanStatus;
  const status = resolvePackageReleaseScanStatus(release);
  if (status === "malicious" || pkg.scanStatus === "malicious") return "malicious";
  if (status === "suspicious" || pkg.scanStatus === "suspicious") return "suspicious";
  // The package scan summary is maintained for latest, not for other dist-tags.
  if (
    release._id === pkg.latestReleaseId &&
    (status === "not-run" || pkg.scanStatus === "pending")
  ) {
    return pkg.scanStatus ?? status;
  }
  return status === "not-run" && pkg.scanStatus === "pending" ? "pending" : status;
}

async function toDashboardPackageListItem(
  ctx: DbReaderCtx,
  pkg: Doc<"packages">,
  _viewerUserId: Id<"users">,
): Promise<DashboardPackageListItem | null> {
  if (pkg.softDeletedAt) return null;
  const release = await getDashboardRelease(ctx, pkg);
  const scanStatus = dashboardScanStatus(pkg, release);
  const inspectorAttention = await getInspectorAttentionForRelease(ctx, pkg.family, release?._id);
  return {
    _id: pkg._id,
    name: pkg.name,
    displayName: pkg.displayName,
    family: toPublicPackageFamily(pkg.family),
    channel: pkg.channel,
    isOfficial: pkg.isOfficial,
    runtimeId: pkg.runtimeId ?? null,
    sourceRepo: pkg.sourceRepo ?? null,
    summary: pkg.summary ?? null,
    ownerUserId: pkg.ownerUserId,
    ownerPublisherId: pkg.ownerPublisherId,
    latestVersion: release?.version ?? null,
    inspectorWarningCount: inspectorAttention.count,
    apiRetirements: inspectorAttention.apiRetirements,
    topInspectorFinding: inspectorAttention.topFinding,
    stats: pkg.stats,
    verification: pkg.verification,
    scanStatus,
    createdAt: pkg.createdAt,
    updatedAt: pkg.updatedAt,
    pendingReview: scanStatus === "pending" ? true : undefined,
    latestRelease: release
      ? {
          version: release.version,
          createdAt: release.createdAt,
          llmStatus: release.llmAnalysis?.status ?? null,
        }
      : null,
  };
}

async function getInspectorAttentionForRelease(
  ctx: DbReaderCtx,
  family: Doc<"packages">["family"],
  latestReleaseId?: Id<"packageReleases">,
): Promise<{
  count: number;
  apiRetirements: PluginApiRetirement[];
  topFinding?: {
    message: string;
    remediation?: string;
  };
}> {
  if (!latestReleaseId) return { count: 0, apiRetirements: [] };
  const findings = await takeAuthorRemediationWarningsByRelease(ctx, family, latestReleaseId, 101);
  const apiRetirements = collectPluginApiRetirements(findings);
  const otherFindings = findings.filter((finding) => !pluginApiRetirement(finding));
  const count = Math.min(otherFindings.length, 100);
  const top = otherFindings[0];
  if (!top) return { count, apiRetirements };
  const remediation = top.authorRemediation?.summary?.trim();
  return {
    count,
    apiRetirements,
    topFinding: {
      message: top.message,
      remediation: remediation || undefined,
    },
  };
}

async function listDashboardPackagesForOwnerPublisher(
  ctx: QueryCtx,
  ownerPublisherId: Id<"publishers">,
  viewerUserId: Id<"users">,
  limit: number,
) {
  const takeLimit = Math.min(limit * 5, 500);
  const ownerPublisher = await ctx.db.get(ownerPublisherId);
  const owner =
    ownerPublisher?.kind === "user" && !ownerPublisher.linkedUserId
      ? await ctx.db.get(viewerUserId)
      : null;
  const isOwnDashboard =
    (await canAccessPublisherOwnerScope(ctx, {
      publisher: ownerPublisher,
      userId: viewerUserId,
    })) ||
    (ownerPublisher?.kind === "user" &&
      isPublisherActive(ownerPublisher) &&
      !ownerPublisher.linkedUserId &&
      owner?.personalPublisherId === ownerPublisherId);
  if (!isOwnDashboard) return [];

  const scopedEntries = await ctx.db
    .query("packages")
    .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", ownerPublisherId))
    .order("desc")
    .take(takeLimit);
  const legacyPersonalOwnerUserId =
    ownerPublisher?.kind === "user"
      ? (ownerPublisher.linkedUserId ?? (isOwnDashboard ? viewerUserId : undefined))
      : undefined;
  const legacyEntries = legacyPersonalOwnerUserId
    ? await ctx.db
        .query("packages")
        .withIndex("by_owner", (q) => q.eq("ownerUserId", legacyPersonalOwnerUserId))
        .order("desc")
        .take(takeLimit)
    : [];

  const combined = [...scopedEntries, ...legacyEntries].filter(
    (pkg, index, all) =>
      !pkg.softDeletedAt &&
      (!pkg.ownerPublisherId || pkg.ownerPublisherId === ownerPublisherId) &&
      all.findIndex((candidate) => candidate._id === pkg._id) === index,
  );
  const limited = combined.slice(0, limit);
  return (
    await Promise.all(
      limited.map(async (pkg) => await toDashboardPackageListItem(ctx, pkg, viewerUserId)),
    )
  ).filter((pkg): pkg is DashboardPackageListItem => Boolean(pkg));
}

async function packageBelongsToOwnerUserDashboardScope(
  ctx: Pick<QueryCtx, "db">,
  pkg: Pick<Doc<"packages">, "ownerUserId" | "ownerPublisherId">,
  ownerUserId: Id<"users">,
) {
  if (pkg.ownerUserId !== ownerUserId) return false;
  if (!pkg.ownerPublisherId) return true;
  const ownerPublisher = await ctx.db.get(pkg.ownerPublisherId);
  if (!ownerPublisher || !isPublisherActive(ownerPublisher) || ownerPublisher.kind !== "user") {
    return false;
  }
  return ownerPublisher.linkedUserId ? ownerPublisher.linkedUserId === ownerUserId : true;
}

async function filterPackagesForOwnerUserDashboard(
  ctx: Pick<QueryCtx, "db">,
  packages: Doc<"packages">[],
  ownerUserId: Id<"users">,
) {
  const scoped = await Promise.all(
    packages.map(async (pkg) =>
      (await packageBelongsToOwnerUserDashboardScope(ctx, pkg, ownerUserId)) ? pkg : null,
    ),
  );
  return scoped.filter((pkg): pkg is Doc<"packages"> => Boolean(pkg));
}

async function listDashboardPackagesForOwnerUser(
  ctx: QueryCtx,
  ownerUserId: Id<"users">,
  viewerUserId: Id<"users">,
  limit: number,
) {
  if (ownerUserId !== viewerUserId) return [];
  const takeLimit = Math.min(limit * 5, 500);
  const entries = await ctx.db
    .query("packages")
    .withIndex("by_owner", (q) => q.eq("ownerUserId", ownerUserId))
    .order("desc")
    .take(takeLimit);
  const scoped = await filterPackagesForOwnerUserDashboard(ctx, entries, ownerUserId);
  const filtered = scoped.filter((pkg) => !pkg.softDeletedAt).slice(0, limit);
  return (
    await Promise.all(
      filtered.map(async (pkg) => await toDashboardPackageListItem(ctx, pkg, viewerUserId)),
    )
  ).filter((pkg): pkg is DashboardPackageListItem => Boolean(pkg));
}

function encodeOfficialFirstPackageCategoryCursor(state: OfficialFirstPackageCategoryCursorState) {
  return `${OFFICIAL_FIRST_PACKAGE_CATEGORY_CURSOR_PREFIX}${JSON.stringify(state)}`;
}

function decodeOfficialFirstPackageCategoryCursor(
  raw: string | null | undefined,
): OfficialFirstPackageCategoryCursorState {
  if (!raw) return { phase: "official", cursor: null };
  if (!raw.startsWith(OFFICIAL_FIRST_PACKAGE_CATEGORY_CURSOR_PREFIX)) {
    return { phase: "community", cursor: raw };
  }
  try {
    const parsed = JSON.parse(
      raw.slice(OFFICIAL_FIRST_PACKAGE_CATEGORY_CURSOR_PREFIX.length),
    ) as Partial<OfficialFirstPackageCategoryCursorState>;
    return {
      phase: parsed.phase === "community" ? "community" : "official",
      cursor: typeof parsed.cursor === "string" ? parsed.cursor : null,
    };
  } catch {
    return { phase: "official", cursor: null };
  }
}

async function getOptionalViewerUserId(ctx: QueryCtx | MutationCtx) {
  return await getOptionalActiveAuthUserId(ctx);
}

function packageSearchMatch(
  digest: PackageDigestLike,
  queryText: string,
): PackageSearchMatch | null {
  return matchCatalogText(
    {
      name: digest.normalizedName,
      displayName: digest.displayName,
      runtimeId: digest.runtimeId,
      ownerHandle: digest.ownerHandle,
      categories: digest.family === "claw" ? digest.categories : digest.pluginCategoryTags,
      topics: digest.topics,
      summary: digest.summary,
    },
    queryText,
  );
}

function packageTrustSignals(
  pkg: {
    isOfficial: boolean;
    featuredAt?: number;
    verificationTier?: PackageDigestLike["verificationTier"] | null;
    stats?: { downloads: number; installs: number; stars: number } | null;
  },
  rankingOfficial = pkg.isOfficial,
): SearchTrustSignals {
  return {
    isOfficial: rankingOfficial,
    featured: typeof pkg.featuredAt === "number",
    verificationTier: pkg.verificationTier,
    downloads: pkg.stats?.downloads,
    installs: pkg.stats?.installs,
  };
}

function comparePackageSearchMatches<
  T extends PackageSearchMatch & {
    rankingOfficial?: boolean;
    package: {
      isOfficial: boolean;
      featuredAt?: number;
      updatedAt: number;
      verificationTier?: PackageDigestLike["verificationTier"] | null;
      stats?: { downloads: number; installs: number; stars: number } | null;
    };
  },
>(a: T, b: T) {
  return (
    compareRankedSearchKeys(
      rankedSearchKey(a, packageTrustSignals(a.package, a.rankingOfficial)),
      rankedSearchKey(b, packageTrustSignals(b.package, b.rankingOfficial)),
    ) ||
    Number(b.rankingOfficial ?? b.package.isOfficial) -
      Number(a.rankingOfficial ?? a.package.isOfficial) ||
    verificationRank(b.package.verificationTier) - verificationRank(a.package.verificationTier) ||
    (b.package.stats?.stars ?? 0) - (a.package.stats?.stars ?? 0) ||
    (b.package.stats?.installs ?? 0) - (a.package.stats?.installs ?? 0) ||
    (b.package.stats?.downloads ?? 0) - (a.package.stats?.downloads ?? 0) ||
    b.package.updatedAt - a.package.updatedAt
  );
}

function toPublicPackageSearchEntry(
  entry: PackageSearchMatch & { package: PublicPackageListItem },
) {
  return {
    score: entry.score,
    package: entry.package,
  };
}

function prefixUpperBound(value: string) {
  return `${value}\uffff`;
}

function maybeNormalizePackageQuery(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return normalizePackageName(trimmed);
  } catch {
    return null;
  }
}

async function resolveDirectPackageSearchDigests(
  ctx: DbReaderCtx,
  queryText: string,
  family?: PackageFamily,
): Promise<PackageDigestLike[]> {
  const normalizedQuery = maybeNormalizePackageQuery(queryText);
  const topicQuery = normalizeCatalogTopic(queryText);
  const categoryQuery =
    topicQuery !== INTERNAL_UNCATEGORIZED_CATEGORY && isPluginCategorySlug(topicQuery)
      ? topicQuery
      : undefined;
  const queryTokens = tokenize(queryText).filter((token) => token.length > 1);
  const runtimePrefix = queryTokens.length === 1 ? queryTokens[0] : queryText;
  const ownerHandlePrefix = queryTokens.length === 1 ? queryTokens[0] : null;
  const [
    nameDigests,
    runtimeDigests,
    displayNameDigests,
    ownerHandleDigests,
    exactTopicDigests,
    categoryDigests,
  ] = await Promise.all([
    normalizedQuery
      ? family
        ? ctx.db
            .query("packageSearchDigest")
            .withIndex("by_active_family_normalized_name", (q) =>
              q
                .eq("softDeletedAt", undefined)
                .eq("family", family)
                .gte("normalizedName", normalizedQuery)
                .lt("normalizedName", prefixUpperBound(normalizedQuery)),
            )
            .take(MAX_DIRECT_PACKAGE_SEARCH_CANDIDATES)
        : ctx.db
            .query("packageSearchDigest")
            .withIndex("by_active_normalized_name", (q) =>
              q
                .eq("softDeletedAt", undefined)
                .gte("normalizedName", normalizedQuery)
                .lt("normalizedName", prefixUpperBound(normalizedQuery)),
            )
            .take(MAX_DIRECT_PACKAGE_SEARCH_CANDIDATES)
      : Promise.resolve([]),
    runtimePrefix
      ? family
        ? ctx.db
            .query("packageSearchDigest")
            .withIndex("by_active_family_runtime_id", (q) =>
              q
                .eq("softDeletedAt", undefined)
                .eq("family", family)
                .gte("runtimeId", runtimePrefix)
                .lt("runtimeId", prefixUpperBound(runtimePrefix)),
            )
            .take(MAX_DIRECT_PACKAGE_SEARCH_CANDIDATES)
        : ctx.db
            .query("packageSearchDigest")
            .withIndex("by_active_runtime_id", (q) =>
              q
                .eq("softDeletedAt", undefined)
                .gte("runtimeId", runtimePrefix)
                .lt("runtimeId", prefixUpperBound(runtimePrefix)),
            )
            .take(MAX_DIRECT_PACKAGE_SEARCH_CANDIDATES)
      : Promise.resolve([]),
    ctx.db
      .query("packageSearchDigest")
      .withSearchIndex("search_by_display_name", (q) => {
        const search = q.search("displayName", queryText).eq("softDeletedAt", undefined);
        return family ? search.eq("family", family) : search;
      })
      .take(MAX_DIRECT_PACKAGE_FULL_TEXT_CANDIDATES),
    ownerHandlePrefix
      ? family
        ? ctx.db
            .query("packageSearchDigest")
            .withIndex("by_active_family_owner_handle", (q) =>
              q
                .eq("softDeletedAt", undefined)
                .eq("family", family)
                .gte("ownerHandle", ownerHandlePrefix)
                .lt("ownerHandle", prefixUpperBound(ownerHandlePrefix)),
            )
            .take(MAX_DIRECT_PACKAGE_SEARCH_CANDIDATES)
        : ctx.db
            .query("packageSearchDigest")
            .withIndex("by_active_owner_handle", (q) =>
              q
                .eq("softDeletedAt", undefined)
                .gte("ownerHandle", ownerHandlePrefix)
                .lt("ownerHandle", prefixUpperBound(ownerHandlePrefix)),
            )
            .take(MAX_DIRECT_PACKAGE_SEARCH_CANDIDATES)
      : Promise.resolve([]),
    topicQuery
      ? ctx.db
          .query("packageTopicSearchDigest")
          .withIndex(family ? "by_active_family_topic_updated" : "by_active_topic_updated", (q) =>
            family
              ? q.eq("softDeletedAt", undefined).eq("family", family).eq("topic", topicQuery)
              : q.eq("softDeletedAt", undefined).eq("topic", topicQuery),
          )
          .order("desc")
          .take(MAX_DIRECT_PACKAGE_SEARCH_CANDIDATES)
      : Promise.resolve([]),
    categoryQuery
      ? ctx.db
          .query("packagePluginCategorySearchDigest")
          .withIndex(
            family ? "by_active_family_category_updated" : "by_active_category_updated",
            (q) =>
              family
                ? q
                    .eq("softDeletedAt", undefined)
                    .eq("family", family)
                    .eq("pluginCategory", categoryQuery)
                : q.eq("softDeletedAt", undefined).eq("pluginCategory", categoryQuery),
          )
          .order("desc")
          .take(MAX_DIRECT_PACKAGE_SEARCH_CANDIDATES)
      : Promise.resolve([]),
  ]);
  const prefixTopicDigests =
    topicQuery && exactTopicDigests.length < MAX_DIRECT_PACKAGE_SEARCH_CANDIDATES
      ? await ctx.db
          .query("packageTopicSearchDigest")
          .withIndex(family ? "by_active_family_topic_updated" : "by_active_topic_updated", (q) =>
            family
              ? q
                  .eq("softDeletedAt", undefined)
                  .eq("family", family)
                  .gte("topic", topicQuery)
                  .lt("topic", prefixUpperBound(topicQuery))
              : q
                  .eq("softDeletedAt", undefined)
                  .gte("topic", topicQuery)
                  .lt("topic", prefixUpperBound(topicQuery)),
          )
          .order("desc")
          .take(MAX_DIRECT_PACKAGE_SEARCH_CANDIDATES - exactTopicDigests.length)
      : [];
  return [
    ...nameDigests,
    ...runtimeDigests,
    ...displayNameDigests,
    ...ownerHandleDigests,
    ...exactTopicDigests,
    ...prefixTopicDigests,
    ...categoryDigests,
  ].filter(
    (digest, index, all) =>
      all.findIndex((candidate) => candidate?.packageId === digest?.packageId) === index,
  ) as PackageDigestLike[];
}

function buildPackageDigestQuery(
  ctx: DbReaderCtx,
  args: {
    family?: PackageFamily;
    channel?: PackageChannel;
    isOfficial?: boolean;
  },
) {
  const family = args.family;
  const channel = args.channel;
  const isOfficial = args.isOfficial;

  if (family && channel) {
    return ctx.db
      .query("packageSearchDigest")
      .withIndex("by_active_family_channel_updated", (q) =>
        q.eq("softDeletedAt", undefined).eq("family", family).eq("channel", channel),
      );
  }
  if (family && typeof isOfficial === "boolean") {
    return ctx.db
      .query("packageSearchDigest")
      .withIndex("by_active_family_official_updated", (q) =>
        q.eq("softDeletedAt", undefined).eq("family", family).eq("isOfficial", isOfficial),
      );
  }
  if (family) {
    return ctx.db
      .query("packageSearchDigest")
      .withIndex("by_active_family_updated", (q) =>
        q.eq("softDeletedAt", undefined).eq("family", family),
      );
  }
  if (channel && typeof isOfficial === "boolean") {
    return ctx.db
      .query("packageSearchDigest")
      .withIndex("by_active_channel_official_updated", (q) =>
        q.eq("softDeletedAt", undefined).eq("channel", channel).eq("isOfficial", isOfficial),
      );
  }
  if (channel) {
    return ctx.db
      .query("packageSearchDigest")
      .withIndex("by_active_channel_updated", (q) =>
        q.eq("softDeletedAt", undefined).eq("channel", channel),
      );
  }
  if (typeof isOfficial === "boolean") {
    return ctx.db
      .query("packageSearchDigest")
      .withIndex("by_active_official_updated", (q) =>
        q.eq("softDeletedAt", undefined).eq("isOfficial", isOfficial),
      );
  }
  return ctx.db
    .query("packageSearchDigest")
    .withIndex("by_active_updated", (q) => q.eq("softDeletedAt", undefined));
}

function buildPackagePluginCategoryDigestQuery(
  ctx: DbReaderCtx,
  args: {
    category: PluginCategorySlug;
    family?: PackageFamily;
    channel?: PackageChannel;
    isOfficial?: boolean;
    sort?: "updated" | "downloads" | "recommended" | "installs" | "trending";
  },
) {
  const family = args.family;
  const channel = args.channel;
  const isOfficial = args.isOfficial;
  const digests = ctx.db.query("packagePluginCategorySearchDigest");
  if (args.sort === "installs" || args.sort === "recommended") {
    const scoreSort = args.sort === "installs" ? "installs" : "recommended_score";
    if (family && typeof isOfficial === "boolean") {
      return digests.withIndex(`by_active_family_official_category_${scoreSort}`, (q) =>
        q
          .eq("softDeletedAt", undefined)
          .eq("family", family)
          .eq("isOfficial", isOfficial)
          .eq("pluginCategory", args.category),
      );
    }
    if (family) {
      return digests.withIndex(`by_active_family_category_${scoreSort}`, (q) =>
        q.eq("softDeletedAt", undefined).eq("family", family).eq("pluginCategory", args.category),
      );
    }
    if (typeof isOfficial === "boolean") {
      return digests.withIndex(`by_active_official_category_${scoreSort}`, (q) =>
        q
          .eq("softDeletedAt", undefined)
          .eq("isOfficial", isOfficial)
          .eq("pluginCategory", args.category),
      );
    }
    return digests.withIndex(`by_active_category_${scoreSort}`, (q) =>
      q.eq("softDeletedAt", undefined).eq("pluginCategory", args.category),
    );
  }
  const sort = args.sort === "downloads" ? "downloads" : "updated";
  if (sort === "downloads" && family && channel && typeof isOfficial === "boolean") {
    return digests.withIndex("by_active_family_channel_official_category_downloads", (q) =>
      q
        .eq("softDeletedAt", undefined)
        .eq("family", family)
        .eq("channel", channel)
        .eq("isOfficial", isOfficial)
        .eq("pluginCategory", args.category),
    );
  }
  if (family && channel) {
    return digests.withIndex(`by_active_family_channel_category_${sort}`, (q) =>
      q
        .eq("softDeletedAt", undefined)
        .eq("family", family)
        .eq("channel", channel)
        .eq("pluginCategory", args.category),
    );
  }
  if (family && typeof isOfficial === "boolean") {
    return digests.withIndex(`by_active_family_official_category_${sort}`, (q) =>
      q
        .eq("softDeletedAt", undefined)
        .eq("family", family)
        .eq("isOfficial", isOfficial)
        .eq("pluginCategory", args.category),
    );
  }
  if (channel && typeof isOfficial === "boolean") {
    return digests.withIndex(`by_active_channel_official_category_${sort}`, (q) =>
      q
        .eq("softDeletedAt", undefined)
        .eq("channel", channel)
        .eq("isOfficial", isOfficial)
        .eq("pluginCategory", args.category),
    );
  }
  if (family) {
    return digests.withIndex(`by_active_family_category_${sort}`, (q) =>
      q.eq("softDeletedAt", undefined).eq("family", family).eq("pluginCategory", args.category),
    );
  }
  if (channel) {
    return digests.withIndex(`by_active_channel_category_${sort}`, (q) =>
      q.eq("softDeletedAt", undefined).eq("channel", channel).eq("pluginCategory", args.category),
    );
  }
  if (typeof isOfficial === "boolean") {
    return digests.withIndex(`by_active_official_category_${sort}`, (q) =>
      q
        .eq("softDeletedAt", undefined)
        .eq("isOfficial", isOfficial)
        .eq("pluginCategory", args.category),
    );
  }
  return digests.withIndex(`by_active_category_${sort}`, (q) =>
    q.eq("softDeletedAt", undefined).eq("pluginCategory", args.category),
  );
}

function buildCapabilityDigestQuery(
  ctx: DbReaderCtx,
  family: PackageFamily,
  capability: string,
  sort?: string,
) {
  const order =
    sort === "recommended" ? "recommended" : sort === "downloads" ? "downloads" : "updated";
  return ctx.db
    .query("packageCapabilitySearchDigest")
    .withIndex(`by_family_capability_${order}`, (q) =>
      q.eq("softDeletedAt", undefined).eq("family", family).eq("capability", capability),
    );
}

function buildPackageTopicDigestQuery(
  ctx: DbReaderCtx,
  args: {
    topic: string;
    family?: PackageFamily;
    channel?: PackageChannel;
    isOfficial?: boolean;
    sort?: "updated" | "downloads" | "recommended" | "installs" | "trending";
  },
) {
  const family = args.family;
  const channel = args.channel;
  const isOfficial = args.isOfficial;
  const digests = ctx.db.query("packageTopicSearchDigest");
  if (args.sort === "installs" || args.sort === "recommended") {
    const scoreSort = args.sort === "installs" ? "installs" : "recommended_score";
    if (typeof isOfficial === "boolean") {
      return digests.withIndex(`by_active_official_topic_${scoreSort}`, (q) =>
        q.eq("softDeletedAt", undefined).eq("isOfficial", isOfficial).eq("topic", args.topic),
      );
    }
    return digests.withIndex(`by_active_topic_${scoreSort}`, (q) =>
      q.eq("softDeletedAt", undefined).eq("topic", args.topic),
    );
  }

  const sort = args.sort === "downloads" ? "downloads" : "updated";
  if (sort === "downloads" && family && channel && typeof isOfficial === "boolean") {
    return digests.withIndex("by_active_family_channel_official_topic_downloads", (q) =>
      q
        .eq("softDeletedAt", undefined)
        .eq("family", family)
        .eq("channel", channel)
        .eq("isOfficial", isOfficial)
        .eq("topic", args.topic),
    );
  }
  if (family && channel) {
    return digests.withIndex(`by_active_family_channel_topic_${sort}`, (q) =>
      q
        .eq("softDeletedAt", undefined)
        .eq("family", family)
        .eq("channel", channel)
        .eq("topic", args.topic),
    );
  }
  if (family && typeof isOfficial === "boolean") {
    return digests.withIndex(`by_active_family_official_topic_${sort}`, (q) =>
      q
        .eq("softDeletedAt", undefined)
        .eq("family", family)
        .eq("isOfficial", isOfficial)
        .eq("topic", args.topic),
    );
  }
  if (channel && typeof isOfficial === "boolean") {
    return digests.withIndex(`by_active_channel_official_topic_${sort}`, (q) =>
      q
        .eq("softDeletedAt", undefined)
        .eq("channel", channel)
        .eq("isOfficial", isOfficial)
        .eq("topic", args.topic),
    );
  }
  if (family) {
    return digests.withIndex(`by_active_family_topic_${sort}`, (q) =>
      q.eq("softDeletedAt", undefined).eq("family", family).eq("topic", args.topic),
    );
  }
  if (channel) {
    return digests.withIndex(`by_active_channel_topic_${sort}`, (q) =>
      q.eq("softDeletedAt", undefined).eq("channel", channel).eq("topic", args.topic),
    );
  }
  if (typeof isOfficial === "boolean") {
    return digests.withIndex(`by_active_official_topic_${sort}`, (q) =>
      q.eq("softDeletedAt", undefined).eq("isOfficial", isOfficial).eq("topic", args.topic),
    );
  }
  return digests.withIndex(`by_active_topic_${sort}`, (q) =>
    q.eq("softDeletedAt", undefined).eq("topic", args.topic),
  );
}

async function mayHaveVisiblePackageCategoryDigest(
  ctx: DbReaderCtx,
  args: {
    family?: PackageFamily;
    channel?: PackageChannel;
    isOfficial?: boolean;
    category: PluginCategorySlug;
    topic?: string;
    excludedScanStatuses?: PackageListScanStatus[];
    sort?: "updated" | "downloads" | "recommended" | "installs" | "trending";
    viewerUserId?: Id<"users">;
  },
) {
  const membershipCache = new Map<string, Promise<boolean>>();
  const readCache = createPackageListReadCache();
  const digests = await (
    args.topic
      ? buildPackageTopicDigestQuery(ctx, {
          topic: args.topic,
          family: args.family,
          channel: args.channel,
          sort: args.sort,
        })
      : buildPackagePluginCategoryDigestQuery(ctx, {
          category: args.category,
          family: args.family,
          channel: args.channel,
          sort: args.sort,
        })
  )
    .order("desc")
    .take(MAX_PUBLIC_LIST_PAGE_SIZE);

  for (const digest of digests as PackageDigestLike[]) {
    if (!(await digestMatchesSearchFilters(ctx, digest, args, readCache))) continue;
    if (!(await canViewerReadPackage(ctx, digest, args.viewerUserId, membershipCache))) continue;
    if (!(await isTemplateCatalogPublisherAvailable(ctx, digest, readCache.publishers))) continue;
    return true;
  }
  // A saturated bounded probe cannot prove that later rows are also invisible.
  return digests.length >= MAX_PUBLIC_LIST_PAGE_SIZE;
}

async function takeVisiblePackageCategoryDigestPage(
  ctx: DbReaderCtx,
  args: {
    family?: PackageFamily;
    channel?: PackageChannel;
    isOfficial?: boolean;
    category: PluginCategorySlug;
    topic?: string;
    excludedScanStatuses?: PackageListScanStatus[];
    sort?: "updated" | "downloads" | "recommended" | "installs" | "trending";
    viewerUserId?: Id<"users">;
    numItems: number;
  },
): Promise<PublicPackageListPage> {
  const targetCount = Math.max(0, Math.min(args.numItems, MAX_PUBLIC_LIST_PAGE_SIZE));
  if (targetCount === 0) {
    return { page: [], isDone: true, continueCursor: "" };
  }
  const membershipCache = new Map<string, Promise<boolean>>();
  const readCache = createPackageListReadCache();
  const scanPageSize = MAX_PUBLIC_LIST_PAGE_SIZE;
  const digests = await (
    args.topic
      ? buildPackageTopicDigestQuery(ctx, {
          topic: args.topic,
          family: args.family,
          channel: args.channel,
          sort: args.sort,
        })
      : buildPackagePluginCategoryDigestQuery(ctx, {
          category: args.category,
          family: args.family,
          channel: args.channel,
          sort: args.sort,
        })
  )
    .order("desc")
    .take(scanPageSize);

  const page: PublicPackageListItem[] = [];
  let consumed = 0;
  for (let index = 0; index < digests.length; index += 1) {
    consumed = index + 1;
    const digest = digests[index] as PackageDigestLike;
    if (!(await digestMatchesSearchFilters(ctx, digest, args, readCache))) continue;
    if (!(await canViewerReadPackage(ctx, digest, args.viewerUserId, membershipCache))) continue;
    if (!(await isTemplateCatalogPublisherAvailable(ctx, digest, readCache.publishers))) continue;
    page.push(await toPublicPackageListItem(ctx, digest, undefined, readCache));
    if (page.length >= targetCount) break;
  }

  const hasMore = consumed < digests.length || digests.length >= scanPageSize;
  return {
    page,
    isDone: !hasMore,
    continueCursor: hasMore
      ? encodePublicPageCursor({
          cursor: null,
          offset: consumed,
          pageSize: scanPageSize,
          done: false,
          mode: "digest",
          effectiveOfficial: true,
          sort: args.sort,
        })
      : "",
  };
}

async function fetchHighlightedPackageEntries(
  ctx: DbReaderCtx,
  args: {
    family?: PackageFamily;
    families?: PackageFamily[];
    channel?: PackageChannel;
    isOfficial?: boolean;
    category?: string;
    topic?: string;
    viewerUserId?: Id<"users">;
  },
  selection: "explicit-featured" | "automatic",
  readCache = createPackageListReadCache(),
  badgePage?: Doc<"packageBadges">[],
) {
  const viewerUserId = args.viewerUserId;
  const membershipCache = new Map<string, Promise<boolean>>();
  const badges =
    badgePage ??
    ctx.db
      .query("packageBadges")
      .withIndex("by_kind_at", (q) => q.eq("kind", "highlighted"))
      .order("desc");
  const entries: Array<{ digest: PackageDigestLike; featuredAt: number }> = [];
  // Count visible selections, not excluded legacy badges, toward the response limit.
  for await (const badge of badges) {
    const digest = await ctx.db
      .query("packageSearchDigest")
      .withIndex("by_package", (q) => q.eq("packageId", badge.packageId))
      .unique();
    if (!digest || digest.softDeletedAt) continue;
    const isPlugin = digest.family === "code-plugin" || digest.family === "bundle-plugin";
    if (
      getPluginDiscoveryExclusion(digest.categories, isPlugin ? selection : "automatic") ||
      !isEnglishPluginListing(digest)
    )
      continue;
    if (!(await canViewerReadPackage(ctx, digest, viewerUserId, membershipCache))) continue;
    if (!(await digestMatchesSearchFilters(ctx, digest, args, readCache))) continue;
    if (!(await isTemplateCatalogPublisherAvailable(ctx, digest, readCache.publishers))) continue;
    entries.push({ digest, featuredAt: badge.at });
    if (entries.length >= MAX_PUBLIC_LIST_PAGE_SIZE) break;
  }
  return entries;
}

async function fetchHighlightedPackagePage(
  ctx: DbReaderCtx,
  args: {
    family?: PackageFamily;
    families?: PackageFamily[];
    channel?: PackageChannel;
    isOfficial?: boolean;
    category?: string;
    topic?: string;
    officialFirst?: boolean;
    sort?: "updated" | "downloads" | "recommended" | "installs" | "trending";
    viewerUserId?: Id<"users">;
    numItems: number;
  },
) {
  // Badge recency owns public order, including manual additions after a published lineup.
  const readCache = createPackageListReadCache();
  const entries = await fetchHighlightedPackageEntries(ctx, args, "explicit-featured", readCache);
  const items = await Promise.all(
    entries.map(
      async ({ digest, featuredAt }) =>
        await toPublicPackageListItem(ctx, digest, featuredAt, readCache),
    ),
  );
  // Explicit official-first requests group entries without changing recency within each group.
  if (!args.officialFirst) {
    return items.slice(0, args.numItems);
  }
  const official = items.filter((item) => item.isOfficial);
  const community = items.filter((item) => !item.isOfficial);
  return [...official, ...community].slice(0, args.numItems);
}

export const getTagsForViewerInternal = internalQuery({
  args: {
    name: v.string(),
    packageId: v.optional(v.id("packages")),
    viewerUserId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    const original = await getReadablePackageByName(ctx, args.name, args.viewerUserId);
    const pkg =
      original?.consolidatedInto && args.packageId === original.consolidatedInto
        ? await resolvePluginUpdateSource(ctx, original)
        : original;
    return pkg && (!args.packageId || pkg._id === args.packageId)
      ? await readPublishedPackageTags(ctx, pkg)
      : {};
  },
});

async function getPackageReadableForPublicTrust(
  ctx: DbReaderCtx,
  name: string,
  viewerUserId?: Id<"users">,
) {
  const pkg = await getPackageByNormalizedName(ctx, normalizePackageName(name));
  if (!pkg || pkg.softDeletedAt !== undefined) return null;
  if (pkg.channel === "private" && !(await viewerCanAccessPackageOwner(ctx, pkg, viewerUserId))) {
    return null;
  }
  return pkg;
}

async function getPackageTrustedPublisherByPackageId(ctx: DbReaderCtx, packageId: Id<"packages">) {
  return await ctx.db
    .query("packageTrustedPublishers")
    .withIndex("by_package", (q) => q.eq("packageId", packageId))
    .unique();
}

function normalizeWorkflowFilenameOrThrow(value: string) {
  const trimmed = value.trim();
  if (!trimmed) throw new ConvexError("Workflow filename is required");
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    throw new ConvexError("Workflow filename must not include a path");
  }
  return trimmed;
}

function normalizeManualOverrideReason(reason: string | undefined) {
  const normalized = reason?.trim();
  return normalized || undefined;
}

async function requireTrustedPublisherEditor(
  ctx: Pick<MutationCtx, "db">,
  pkg: Doc<"packages">,
  actorUserId: Id<"users">,
) {
  await assertCanManageOwnedResource(ctx, {
    actor: { _id: actorUserId },
    ownerUserId: pkg.ownerUserId,
    ownerPublisherId: pkg.ownerPublisherId,
    allowPlatformAdmin: false,
  });
}

type PackageManageContext = {
  package: Pick<Doc<"packages">, "_id" | "name" | "displayName" | "categories" | "topics">;
  latestRelease: Pick<Doc<"packageReleases">, "_id" | "version">;
  suggestedCategories: PluginCategorySlug[];
};

function toPackageManageContext(
  pkg: Doc<"packages">,
  latestRelease: Doc<"packageReleases">,
): PackageManageContext {
  return {
    package: {
      _id: pkg._id,
      name: pkg.name,
      displayName: pkg.displayName,
      categories: pkg.categories,
      topics: pkg.topics,
    },
    latestRelease: {
      _id: latestRelease._id,
      version: latestRelease.version,
    },
    // Historical artifacts may predate declaration validation; management reads persisted metadata.
    suggestedCategories: resolveStoredPluginCategories(pkg),
  };
}

export const getByName = query({
  args: { name: v.string() },
  handler: async (ctx, args) => {
    const viewerUserId = await getOptionalViewerUserId(ctx);
    const snapshot = await readPackageSnapshotForViewer(ctx, { name: args.name, viewerUserId });
    if (!snapshot) return null;
    const {
      pkg,
      latestRelease,
      owner,
      publicPackage: { inheritsOfficial, ...publicPackage },
    } = snapshot;
    return {
      package: {
        ...publicPackage,
        isOfficial: publicPackage.isOfficial || inheritsOfficial === true,
      },
      latestRelease: isPublishedPackageRelease(latestRelease)
        ? toPublicPackageRelease(latestRelease, pkg.family)
        : null,
      owner,
    };
  },
});

async function getPendingListingPublisher(
  ctx: DbReaderCtx,
  pkg: Doc<"packages">,
  handle: string,
  viewer: Doc<"users">,
) {
  // Never fall back from an unavailable organization to the human who uploaded the package.
  const publisher = pkg.ownerPublisherId
    ? await ctx.db.get(pkg.ownerPublisherId)
    : await getOwnerPublisher(ctx, pkg);
  if (
    !publisher ||
    publisher.deletedAt !== undefined ||
    publisher.deactivatedAt !== undefined ||
    normalizePublisherHandle(publisher.handle) !== handle
  )
    return null;
  if (publisher.kind === "user") {
    const ownerId = publisher.linkedUserId ?? pkg.ownerUserId;
    const owner = ownerId === viewer._id ? viewer : await ctx.db.get(ownerId);
    if (
      !owner ||
      owner.deletedAt !== undefined ||
      owner.deactivatedAt !== undefined ||
      (!pkg.ownerPublisherId && ownerId !== pkg.ownerUserId)
    )
      return null;
  } else if (!pkg.ownerPublisherId) return null;
  if (
    viewer.role !== "admin" &&
    viewer.role !== "moderator" &&
    !(await canAccessPublisherOwnerScope(ctx, {
      publisher,
      userId: viewer._id,
      legacyOwnerUserId: pkg.ownerUserId,
    }))
  )
    return null;
  return publisher;
}

async function getPendingListingSummary(
  ctx: DbReaderCtx,
  pkg: Doc<"packages">,
  listingPublisherId: Id<"publishers">,
  viewer: Doc<"users">,
) {
  // Check the most recent submission, not the most recent *pending* row: a later
  // publication, block or withdrawal must not resurrect a historical upload.
  const release = await ctx.db
    .query("packageReleases")
    .withIndex("by_package", (q) => q.eq("packageId", pkg._id))
    .order("desc")
    .first();
  if (
    !release ||
    release.publicationStatus !== "pending" ||
    release.softDeletedAt !== undefined ||
    release.ownerDeletedAt !== undefined ||
    isPackageBlockedFromPublic(resolvePackageReleaseScanStatus(release)) ||
    !release.publishAttemptId
  )
    return null;
  const attempt = await ctx.db.get(release.publishAttemptId);
  if (
    !attempt ||
    attempt.kind !== "package" ||
    attempt.packageId !== pkg._id ||
    attempt.packageReleaseId !== release._id ||
    attempt.version !== release.version ||
    attempt.slug !== pkg.name ||
    (!pkg.ownerPublisherId && attempt.ownerUserId !== pkg.ownerUserId) ||
    !ACTIVE_PUBLISH_ATTEMPT_STATUSES.includes(attempt.status) ||
    Object.values(attempt.checks).some(
      (check) => check.status === "blocked" || check.status === "failed",
    )
  )
    return null;
  if (attempt.ownerPublisherId !== pkg.ownerPublisherId) {
    // Staging a personal update can bind the publisher before the legacy parent does.
    // A synthesized display publisher is not proof of a live personal link.
    if (pkg.ownerPublisherId || attempt.ownerPublisherId !== listingPublisherId) return null;
    const ownerPublisher = await ctx.db.get(listingPublisherId);
    if (
      !isLinkedPersonalPublisher(pkg.ownerUserId, ownerPublisher) ||
      ownerPublisher?.deletedAt !== undefined ||
      ownerPublisher?.deactivatedAt !== undefined
    )
      return null;
  }
  const metadata = pendingPackagePublicationMetadata(release);
  if (
    metadata.family !== pkg.family ||
    (metadata.channel !== "official" && metadata.channel !== "community")
  )
    return null;
  const latestId = getPackageTagReleaseId(pkg, "latest");
  if (latestId) {
    const latest = await selectPublishedPackageRelease(ctx, pkg, { releaseId: latestId });
    if (
      !latest ||
      isPackageBlockedFromPublic(resolvePackageReleaseScanStatus(latest)) ||
      comparePackageReleaseOrder(pkg.family, release, latest) <= 0
    )
      return null;
  }
  return {
    name: pkg.name,
    displayName: stringPendingField(metadata, "displayName") ?? pkg.displayName,
    summary: release.summary ?? null,
    version: release.version,
    // Both Template outcome mailers use the active submitter’s trimmed account email.
    isAuditEmailRecipient:
      pkg.family === "claw" && attempt.userId === viewer._id && Boolean(viewer.email?.trim()),
  };
}

export const getPendingListingForViewer = query({
  args: {
    owner: v.string(),
    slug: v.string(),
    routeKind: v.union(v.literal("plugin"), v.literal("template")),
  },
  returns: v.union(
    v.null(),
    v.object({
      name: v.string(),
      displayName: v.string(),
      summary: v.union(v.null(), v.string()),
      version: v.string(),
      isAuditEmailRecipient: v.boolean(),
      owner: v.object({
        handle: v.string(),
        displayName: v.union(v.null(), v.string()),
        image: v.union(v.null(), v.string()),
      }),
    }),
  ),
  handler: async (ctx, args) => {
    // A local impersonation or a caller-supplied owner is not a session identity.
    const authId = await getAuthUserId(ctx);
    const viewerId = authId && ctx.db.normalizeId("users", authId);
    const viewer = viewerId && (await ctx.db.get(viewerId));
    if (!viewer || viewer.deletedAt !== undefined || viewer.deactivatedAt !== undefined)
      return null;
    const handle = normalizePublisherHandle(args.owner);
    const slug = tryNormalizePackageName(args.slug);
    if (!handle || !PUBLISHER_HANDLE_PATTERN.test(handle) || !slug || slug.includes("/"))
      return null;

    // Live exact names take precedence; an unscoped alias is valid only at its real owner.
    const exact = await getPackageByNormalizedName(ctx, `@${handle}/${slug}`);
    const pkg =
      exact && exact.softDeletedAt === undefined
        ? exact
        : await getPackageByNormalizedName(ctx, slug);
    if (
      !pkg ||
      pkg.softDeletedAt !== undefined ||
      pkg.channel === "private" ||
      isPackageBlockedFromPublic(pkg.scanStatus) ||
      (args.routeKind === "template"
        ? pkg.family !== "claw"
        : pkg.family !== "code-plugin" && pkg.family !== "bundle-plugin")
    )
      return null;
    const publisher = await getPendingListingPublisher(ctx, pkg, handle, viewer);
    if (!publisher) return null;

    const summary = await getPendingListingSummary(ctx, pkg, publisher._id, viewer);
    if (!summary) return null;
    return {
      ...summary,
      owner: {
        handle: publisher.handle,
        displayName: publisher.displayName ?? null,
        image: publisher.image ?? null,
      },
    };
  },
});

export const getManageContext = query({
  args: {
    name: v.string(),
    candidateNames: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const viewerUserId = await getOptionalViewerUserId(ctx);
    if (!viewerUserId) return null;

    const candidates = [args.name, ...(args.candidateNames ?? [])]
      .map((name) => normalizePackageName(name))
      .filter(Boolean);
    const uniqueCandidates = Array.from(new Set(candidates));

    let pkg: Doc<"packages"> | null = null;
    for (const candidate of uniqueCandidates) {
      pkg = await getPackageByNormalizedName(ctx, candidate);
      if (pkg && !pkg.softDeletedAt && pkg.family !== "skill") break;
      pkg = null;
    }
    if (!pkg || !pkg.latestReleaseId) return null;

    const actor = await ctx.db.get(viewerUserId);
    if (!actor || actor.deletedAt || actor.deactivatedAt) return null;
    if (actor.role !== "admin" && actor.role !== "moderator") {
      const canAccess = await viewerCanManagePackageOwner(ctx, pkg, viewerUserId);
      if (!canAccess) return null;
    }

    const latestRelease = await ctx.db.get(pkg.latestReleaseId);
    if (!latestRelease || latestRelease.softDeletedAt) return null;

    return toPackageManageContext(pkg, latestRelease);
  },
});

export const assertCanGenerateChangelogPreviewInternal = internalQuery({
  args: {
    actorUserId: v.id("users"),
    name: v.string(),
  },
  handler: async (ctx, args) => {
    const actor = await ctx.db.get(args.actorUserId);
    if (!actor || actor.deletedAt || actor.deactivatedAt) {
      throw new ConvexError("Unauthorized");
    }

    const pkg = await getPackageByNormalizedName(ctx, args.name);
    if (!pkg || pkg.softDeletedAt) return { ok: true as const, latestReleaseId: null };
    if (pkg.family === "skill") throw new ConvexError("Forbidden");
    const result = { ok: true as const, latestReleaseId: pkg.latestReleaseId ?? null };
    if (actor.role === "admin" || actor.role === "moderator") return result;

    const canPublish = await viewerCanAccessPackageOwner(ctx, pkg, args.actorUserId);
    if (!canPublish) throw new ConvexError("Forbidden");
    return result;
  },
});

export const canDeleteVersions = query({
  args: {
    name: v.string(),
    candidateNames: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const viewerUserId = await getOptionalViewerUserId(ctx);
    if (!viewerUserId) return false;

    const candidates = [args.name, ...(args.candidateNames ?? [])]
      .map((name) => normalizePackageName(name))
      .filter(Boolean);
    const uniqueCandidates = Array.from(new Set(candidates)).slice(
      0,
      MAX_PACKAGE_VERSION_DELETE_LOOKUP_CANDIDATES,
    );

    let pkg: Doc<"packages"> | null = null;
    for (const candidate of uniqueCandidates) {
      pkg = await getPackageByNormalizedName(ctx, candidate);
      if (pkg && !pkg.softDeletedAt && pkg.family !== "skill") break;
      pkg = null;
    }
    if (!pkg || isPackageBlockedFromPublic(pkg.scanStatus)) return false;

    const actor = await ctx.db.get(viewerUserId);
    if (!actor || actor.deletedAt || actor.deactivatedAt) return false;

    return await viewerCanManagePackageOwner(ctx, pkg, viewerUserId);
  },
});

function toPublicPackageInspectorFinding(warning: Doc<"packageInspectorWarnings">) {
  const findingKind =
    warning.findingKind ??
    (warning.level === "breakage" || warning.severity === "P0" ? "error" : "warning");
  return {
    _id: warning._id,
    packageName: warning.packageName,
    version: warning.version,
    findingKind,
    code: warning.code,
    severity: warning.severity,
    level: warning.level,
    issueClass: warning.issueClass,
    compatStatus: warning.compatStatus,
    deprecated: warning.deprecated,
    deprecatedApi: warning.deprecatedApi,
    replacement: warning.replacement,
    removeAfter: warning.removeAfter,
    message: warning.message,
    evidence: warning.evidence ?? [],
    authorRemediation: warning.authorRemediation,
    fixture: warning.fixture,
    decision: warning.decision,
    inspectorVersion: warning.inspectorVersion,
    targetOpenClawVersion: warning.targetOpenClawVersion,
    scanSource: warning.scanSource ?? "publish",
    createdAt: warning.createdAt,
  };
}

export const listPackageInspectorFindingsPublic = query({
  args: {
    name: v.string(),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const viewerUserId = await getOptionalActiveAuthUserId(ctx);
    if (!viewerUserId) return [];
    const pkg = await getReadablePackageByName(ctx, args.name, viewerUserId);
    if (!pkg || pkg.softDeletedAt || pkg.family === "skill") return [];
    const actor = await ctx.db.get(viewerUserId);
    if (!actor || actor.deletedAt || actor.deactivatedAt) return [];
    if (actor.role !== "admin" && actor.role !== "moderator") {
      const canManage = await viewerCanManagePackageOwner(ctx, pkg, viewerUserId);
      if (!canManage) return [];
    }

    if (!pkg.latestReleaseId) return [];
    const limit = Math.max(1, Math.min(args.limit ?? 50, 100));
    const warnings = await takeAuthorRemediationWarningsByRelease(
      ctx,
      pkg.family,
      pkg.latestReleaseId,
      limit,
    );
    return warnings.map(toPublicPackageInspectorFinding);
  },
});

export const getPackageInspectorValidationSummaryPublic = query({
  args: {
    name: v.string(),
  },
  handler: async (ctx, args) => {
    const viewerUserId = await getOptionalActiveAuthUserId(ctx);
    const pkg = await getReadablePackageByName(ctx, args.name, viewerUserId ?? undefined);
    if (!pkg || pkg.softDeletedAt || pkg.family === "skill") {
      return {
        findingCount: 0,
        errorCount: 0,
        warningCount: 0,
        incompatibleAfterOpenClawVersion: null,
        apiRetirements: [],
      };
    }

    const findings = pkg.latestReleaseId
      ? await takeAuthorRemediationWarningsByRelease(ctx, pkg.family, pkg.latestReleaseId, 100)
      : [];
    const errorFindings = findings.filter((finding) => {
      const kind =
        finding.findingKind ??
        (finding.level === "breakage" || finding.severity === "P0" ? "error" : "warning");
      return kind === "error";
    });
    return {
      findingCount: findings.length,
      errorCount: errorFindings.length,
      warningCount: findings.length - errorFindings.length,
      apiRetirements: collectPluginApiRetirements(findings),
      incompatibleAfterOpenClawVersion:
        errorFindings.find((finding) => finding.targetOpenClawVersion)?.targetOpenClawVersion ??
        null,
    };
  },
});

export const listPackageInspectorWarningsForManager = query({
  args: {
    name: v.string(),
    version: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const viewerUserId = await getOptionalActiveAuthUserId(ctx);
    if (!viewerUserId) return [];
    const pkg = await getPackageByNormalizedName(ctx, normalizePackageName(args.name));
    if (!pkg || pkg.softDeletedAt || pkg.family === "skill") return [];
    const actor = await ctx.db.get(viewerUserId);
    if (!actor || actor.deletedAt || actor.deactivatedAt) return [];
    if (actor.role !== "admin" && actor.role !== "moderator") {
      const canManage = await viewerCanManagePackageOwner(ctx, pkg, viewerUserId);
      if (!canManage) return [];
    }
    let releaseId = pkg.latestReleaseId;
    if (args.version !== undefined) {
      const release = await getDashboardRelease(ctx, pkg);
      if (!release || release.version !== args.version) return [];
      releaseId = release._id;
    }
    if (!releaseId) return [];
    const limit = Math.max(1, Math.min(args.limit ?? 50, 100));
    const warnings = await takeAuthorRemediationWarningsByRelease(
      ctx,
      pkg.family,
      releaseId,
      limit,
    );
    return warnings.map(toPublicPackageInspectorFinding);
  },
});

async function takeAuthorRemediationWarningsByRelease(
  ctx: DbReaderCtx,
  family: Doc<"packages">["family"],
  releaseId: Id<"packageReleases">,
  limit: number,
) {
  const findings = await ctx.db
    .query("packageInspectorWarnings")
    .withIndex("by_release_created", (q) => q.eq("releaseId", releaseId))
    .order("desc")
    .take(authorRemediationScanLimit(limit));
  return selectPackageValidationFindings(family, findings, limit);
}

async function takeExactNightlyAuthorRemediationWarningsByRelease(
  ctx: DbReaderCtx,
  family: Doc<"packages">["family"],
  releaseId: Id<"packageReleases">,
  inspectorVersion: string,
  targetOpenClawVersion: string,
  limit: number,
) {
  const findings = await ctx.db
    .query("packageInspectorWarnings")
    .withIndex("by_release_created", (q) => q.eq("releaseId", releaseId))
    .filter((q) =>
      q.and(
        q.eq(q.field("scanSource"), "nightly"),
        q.eq(q.field("inspectorVersion"), inspectorVersion),
        q.eq(q.field("targetOpenClawVersion"), targetOpenClawVersion),
      ),
    )
    .order("desc")
    .take(authorRemediationScanLimit(limit));
  return selectPackageValidationFindings(family, findings, limit);
}

function selectPackageValidationFindings(
  family: Doc<"packages">["family"],
  findings: Doc<"packageInspectorWarnings">[],
  limit: number,
) {
  return filterPackageInspectorFindingsForFamily(family, findings)
    .filter(hasStoredAuthorRemediation)
    .slice(0, limit);
}

function authorRemediationScanLimit(limit: number) {
  return Math.min(500, Math.max(limit * 5, 50));
}

function hasStoredAuthorRemediation(warning: Doc<"packageInspectorWarnings">) {
  return Boolean(warning.authorRemediation?.summary || pluginApiRetirement(warning));
}

export const getByNameForStaff = query({
  args: { name: v.string() },
  handler: async (ctx, args) => {
    const { user } = await requireUser(ctx);
    assertModerator(user);

    const pkg = await getPackageByNormalizedName(ctx, normalizePackageName(args.name));
    if (!pkg || pkg.softDeletedAt || pkg.family === "skill") return null;

    const highlighted = await ctx.db
      .query("packageBadges")
      .withIndex("by_package_kind", (q) => q.eq("packageId", pkg._id).eq("kind", "highlighted"))
      .unique();
    const latestRelease = pkg.latestReleaseId ? await ctx.db.get(pkg.latestReleaseId) : null;
    const owner = await toPublicPublisherWithOfficial(ctx, await getOwnerPublisher(ctx, pkg));

    return {
      package: (() => {
        const { clawProfilePolicyVersion, ...record } = pkg;
        return {
          ...record,
          family: toPublicPackageFamily(pkg.family),
          templateProfilePolicyVersion: clawProfilePolicyVersion,
        };
      })(),
      latestRelease: isPublishedPackageRelease(latestRelease)
        ? toPublicPackageRelease(latestRelease, pkg.family)
        : null,
      owner,
      highlighted: highlighted
        ? {
            byUserId: highlighted.byUserId,
            at: highlighted.at,
          }
        : null,
    };
  },
});

/** Display-only public read. Never inherit manager access from the request. Resolve
 * the effective latest scan, exact release, moderation and tags in one snapshot. */
export const getPublicTemplateInventoryInternal = internalQuery({
  args: { name: v.string(), version: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const snapshot = await readPackageSnapshotForViewer(ctx, { name: args.name });
    if (
      !snapshot ||
      snapshot.pkg.family !== "claw" ||
      snapshot.pkg.channel === "private" ||
      !snapshot.owner?.handle ||
      isPackageBlockedFromPublic(snapshot.publicPackage.scanStatus)
    )
      return null;
    const { pkg, latestRelease, publicPackage, owner } = snapshot;
    const release =
      args.version === undefined || args.version === latestRelease?.version
        ? latestRelease
        : await selectPublishedPackageRelease(ctx, pkg, { version: args.version });
    if (
      !isPublishedPackageRelease(release, pkg._id) ||
      (args.version !== undefined && release.version !== args.version)
    )
      return null;
    if (getPackageDownloadSecurityBlock(release)) return { blocked: true as const };
    // Authority, exact release selection and immutable display data share the same DB snapshot.
    // A stale row is a binding error, not permission to try alternate bytes.
    const stored = await ctx.db
      .query("templateDisplaySnapshots")
      .withIndex("by_release", (q) => q.eq("releaseId", release._id))
      .unique();
    let projection = !stored
      ? null
      : stored.packageId === pkg._id &&
          stored.schemaVersion === 1 &&
          sameTemplateDisplayBinding(templateDisplayBinding(pkg.name, release), stored.binding)
        ? stored.data
        : ("invalid" as const);
    // A large legacy archive cannot be opened for display. Check its immutable storage
    // size and SHA-256 without retrieving the bytes; mismatches are never capacity fallbacks.
    if (
      !stored &&
      release.clawpackSize &&
      release.clawpackSize > MAX_TEMPLATE_DISPLAY_ARCHIVE_BYTES &&
      release.clawpackStorageId
    ) {
      const file = await ctx.db.system.get("_storage", release.clawpackStorageId);
      if (
        !file ||
        file.size !== release.clawpackSize ||
        !release.clawpackSha256 ||
        !matchesStorageSha256(file.sha256, release.clawpackSha256)
      )
        projection = "invalid";
    }
    const {
      _id,
      version,
      createdAt,
      icon,
      artifactKind,
      clawpackStorageId,
      clawpackSize,
      clawpackSha256,
      npmIntegrity,
      npmShasum,
      npmTarballName,
      sha256hash,
      llmAnalysis,
      verification,
      staticScan,
      manualModeration,
    } = release;
    const unpinnedPreview =
      !projection && args.version === undefined && release.clawManifestSummary?.schemaVersion === 1
        ? selectTemplateDetailRelease(publicPackage, release)
        : null;
    return {
      projection,
      // For an unprojected release, the trusted publication summary and exact manifest
      // envelope are the evidence of supported grammar when bounded inflation cannot finish.
      legacyPreview: unpinnedPreview?.file
        ? {
            profileCount: release.clawManifestSummary?.profiles?.count ?? 0,
            size: unpinnedPreview.file.size,
            sha256: unpinnedPreview.file.sha256,
          }
        : null,
      capacityMetadataEligible:
        args.version === undefined &&
        release.clawManifestSummary?.schemaVersion === 1 &&
        (projection !== null || unpinnedPreview !== null),
      package: publicPackage,
      owner,
      tags: await readPublishedPackageTags(ctx, pkg, latestRelease),
      release: {
        _id,
        version,
        createdAt,
        icon,
        artifactKind,
        clawpackStorageId,
        clawpackSize,
        clawpackSha256,
        npmIntegrity,
        npmShasum,
        npmTarballName,
        sha256hash,
        llmAnalysis,
        verification,
        staticScan,
        manualModeration,
      },
    };
  },
});

export const getByNameForViewerInternal = internalQuery({
  args: {
    name: v.string(),
    viewerUserId: v.optional(v.id("users")),
    includeTemplateDetail: v.optional(v.boolean()),
    resolvePluginRef: v.optional(v.boolean()),
  },
  handler: readPackageForViewer,
});

export const getPluginDetailForViewerInternal = internalQuery({
  args: {
    name: v.string(),
    version: v.optional(v.string()),
    viewerUserId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    const snapshot = await readPackageSnapshotForViewer(ctx, args);
    if (!snapshot) return null;
    const { pkg, publicPackage, owner } = snapshot;
    if (pkg.family !== "code-plugin" && pkg.family !== "bundle-plugin") return null;
    const selectedRelease = await selectPublishedPackageRelease(ctx, pkg, {
      version: args.version,
    });
    // Metadata, history and tags share a snapshot; download safety remains separate.
    const [versions, tags, publicDownloadBlocked] = await Promise.all([
      paginatePublishedPackageReleases(ctx, pkg._id, { cursor: null, numItems: 10 }),
      readPublishedPackageTags(ctx, pkg),
      isPackageBlockedFromPublic(publicPackage.scanStatus)
        ? viewerCanAccessPackageOwner(ctx, pkg, args.viewerUserId).then((allowed) => !allowed)
        : false,
    ]);
    return {
      package: {
        ...publicPackage,
        family: toPublicPackageFamily(resolvePackageReleaseFamily(pkg.family, selectedRelease)),
        publicDownloadBlocked,
      },
      owner,
      tags,
      release: selectedRelease ? toPublicPluginRelease(selectedRelease) : null,
      versions: {
        items: versions.page.map(({ version, createdAt, changelog, distTags }) => ({
          version,
          createdAt,
          changelog,
          distTags: distTags ?? [],
        })),
        nextCursor: versions.isDone ? null : versions.continueCursor,
      },
    };
  },
});

export const listVersions = query({
  args: {
    name: v.string(),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const viewerUserId = await getOptionalViewerUserId(ctx);
    const pkg = await getReadablePackageByName(ctx, args.name, viewerUserId);
    if (!pkg) return { page: [], isDone: true, continueCursor: "" };
    const result = await paginatePublishedPackageReleases(ctx, pkg._id, args.paginationOpts);
    return {
      ...result,
      page: result.page.map((release) => toPublicPackageRelease(release, pkg.family)),
    };
  },
});

export const listVersionsForViewerInternal = internalQuery({
  args: {
    name: v.string(),
    viewerUserId: v.optional(v.id("users")),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const pkg = await getReadablePackageByName(ctx, args.name, args.viewerUserId);
    if (!pkg) return { page: [], isDone: true, continueCursor: "" };
    const result = await paginatePublishedPackageReleases(ctx, pkg._id, args.paginationOpts);
    return {
      ...result,
      page: result.page.map((release) => ({
        ...toPublicPackageRelease(release, pkg.family),
        // Internal HTTP handlers need the opaque storage id to stream exact ClawPack bytes.
        ...(release.clawpackStorageId ? { clawpackStorageId: release.clawpackStorageId } : {}),
      })),
    };
  },
});

export const listVersionsForManager = query({
  args: {
    name: v.string(),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const viewerUserId = await getOptionalViewerUserId(ctx);
    if (!viewerUserId) return { page: [], isDone: true, continueCursor: "" };
    const actor = await ctx.db.get(viewerUserId);
    if (!actor || actor.deletedAt || actor.deactivatedAt) {
      return { page: [], isDone: true, continueCursor: "" };
    }

    const pkg = await getPackageByNormalizedName(ctx, normalizePackageName(args.name));
    if (
      !pkg ||
      pkg.softDeletedAt ||
      pkg.family === "skill" ||
      isPackageBlockedFromPublic(pkg.scanStatus)
    ) {
      return { page: [], isDone: true, continueCursor: "" };
    }
    if (!(await viewerCanManagePackageOwner(ctx, pkg, viewerUserId))) {
      return { page: [], isDone: true, continueCursor: "" };
    }

    const result = await ctx.db
      .query("packageReleases")
      .withIndex("by_package_owner_deleted_created", (q) =>
        q.eq("packageId", pkg._id).eq("ownerDeletedBy", actor._id),
      )
      .order("desc")
      .paginate(args.paginationOpts);
    return {
      ...result,
      page: result.page
        .filter((release) => isPackageReleaseRestorableByOwner(release, pkg._id, actor._id))
        .map((release) => toManagerPackageRelease(release, pkg.family)),
    };
  },
});

export const getVersionByName = query({
  args: {
    name: v.string(),
    version: v.string(),
  },
  handler: async (ctx, args) => {
    const viewerUserId = await getOptionalViewerUserId(ctx);
    const snapshot = await readPackageReleaseSnapshotForViewer(ctx, { ...args, viewerUserId });
    if (!snapshot) return null;
    return {
      package: snapshot.package,
      version: toPublicPackageRelease(
        snapshot.release,
        toStoredPackageFamily(snapshot.package.family),
      ),
    };
  },
});

export const getVersionByNameForViewerInternal = internalQuery({
  args: {
    name: v.string(),
    version: v.string(),
    viewerUserId: v.optional(v.id("users")),
  },
  handler: readPackageVersionForViewer,
});

export const getVersionPublicationStateInternal = internalQuery({
  args: {
    name: v.string(),
    version: v.string(),
    viewerUserId: v.optional(v.id("users")),
  },
  handler: async (
    ctx,
    args,
  ): Promise<
    ApiV1PackageVersionPublicationResponse | { error: "Package not found" | "Version not found" }
  > => {
    const snapshot = await readPackageSnapshotForViewer(ctx, args);
    if (!snapshot || snapshot.pkg.family === "skill") return { error: "Package not found" };
    const { pkg } = snapshot;
    const identity = { name: pkg.name, version: args.version };
    const release = await ctx.db
      .query("packageReleases")
      .withIndex("by_package_version", (q) =>
        q.eq("packageId", pkg._id).eq("version", args.version),
      )
      .unique();
    if (!release) return { ...identity, state: "absent" };
    if (release.publicationStatus === undefined || release.publicationStatus === "published") {
      return isPublishedPackageRelease(release, pkg._id)
        ? { ...identity, state: "published" }
        : { error: "Version not found" };
    }
    const attempt = release.publishAttemptId ? await ctx.db.get(release.publishAttemptId) : null;
    const binding = attempt ? { attemptId: attempt._id } : {};
    if (release.publicationStatus === "blocked")
      return { ...identity, ...binding, state: "failed", recoverable: false };
    if (!attempt) return { ...identity, state: "pending", stage: "staging" };
    if (attempt.status === "failed") {
      let recoverable = false;
      try {
        await assertPackageRecoveryEligibility(ctx, pkg, release, attempt);
        recoverable = true;
      } catch (error) {
        if (!(error instanceof ConvexError)) throw error;
      }
      return { ...identity, attemptId: attempt._id, state: "failed", recoverable };
    }
    if (attempt.status === "blocked" || attempt.status === "expired")
      return { ...identity, attemptId: attempt._id, state: "failed", recoverable: false };
    return {
      ...identity,
      attemptId: attempt._id,
      state: "pending",
      stage: attempt.status === "pending_checks" ? "checks" : "finalization",
    };
  },
});

export const getReleaseForViewerInternal = internalQuery({
  args: {
    name: v.string(),
    packageId: v.optional(v.id("packages")),
    version: v.optional(v.string()),
    tag: v.optional(v.string()),
    viewerUserId: v.optional(v.id("users")),
  },
  handler: readPackageReleaseSnapshotForViewer,
});

// Revalidate export selections after pagination, before an action reads storage.
// Small batches bound full release-document reads; IDs never confer public access.
export const getPublicReleaseSelectionsInternal = internalQuery({
  args: {
    selections: v.array(
      v.object({ packageId: v.id("packages"), releaseId: v.id("packageReleases") }),
    ),
  },
  handler: async (ctx, args) => {
    if (args.selections.length > 5) throw new ConvexError("At most 5 release selections per batch");
    const packages = new Map<string, Promise<Doc<"packages"> | null>>();
    const releases = new Map<string, Promise<Doc<"packageReleases"> | null>>();
    return await Promise.all(
      args.selections.map(async ({ packageId, releaseId }) => {
        let packageRead = packages.get(packageId);
        if (!packageRead) {
          packageRead = ctx.db.get(packageId);
          packages.set(packageId, packageRead);
        }
        const pkg = await packageRead;
        if (
          !pkg ||
          pkg.softDeletedAt !== undefined ||
          !(await canViewerReadPackage(ctx, pkg, undefined))
        )
          return null;
        let releaseRead = releases.get(releaseId);
        if (!releaseRead) {
          releaseRead = ctx.db.get(releaseId);
          releases.set(releaseId, releaseRead);
        }
        const release = await releaseRead;
        return isPublishedPackageRelease(release, pkg._id) ? release : null;
      }),
    );
  },
});

export const resolveVersionCategoriesBatchInternal = internalQuery({
  args: {
    packages: v.array(
      v.object({
        name: v.string(),
        version: v.string(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    if (args.packages.length > PACKAGE_CATEGORY_BATCH_LIMIT) {
      throw new ConvexError(
        `Package category batches are limited to ${PACKAGE_CATEGORY_BATCH_LIMIT} packages`,
      );
    }
    const identityKey = (identity: { name: string; version: string }) =>
      JSON.stringify([identity.name, identity.version]);
    const uniqueIdentities = [
      ...new Map(args.packages.map((identity) => [identityKey(identity), identity])).values(),
    ];
    const resolved = await Promise.all(
      uniqueIdentities.map(async (identity) => {
        const pkg = await getReadablePackageByName(ctx, identity.name, undefined);
        if (!pkg || (pkg.family !== "code-plugin" && pkg.family !== "bundle-plugin")) {
          return [identityKey(identity), null] as const;
        }
        const release = await ctx.db
          .query("packageReleases")
          .withIndex("by_package_version", (q) =>
            q.eq("packageId", pkg._id).eq("version", identity.version),
          )
          .unique();
        return [
          identityKey(identity),
          isPublishedPackageRelease(release) && release.pluginManifestSummary?.categories
            ? [...release.pluginManifestSummary.categories]
            : null,
        ] as const;
      }),
    );
    const categoriesByIdentity = new Map(resolved);

    return args.packages.map((identity) => ({
      ...identity,
      categories: categoriesByIdentity.get(identityKey(identity)) ?? null,
    }));
  },
});

// Scoped names already identify the web route. For unscoped packages the
// publisher (not necessarily the user who uploaded the package) supplies it.
async function getUnscopedPackageLinkOwnerHandle(ctx: DbReaderCtx, pkg: Doc<"packages">) {
  return parseScopedPackageName(pkg.name)
    ? null
    : ((await getOwnerPublisher(ctx, pkg))?.handle ?? null);
}

export const getVersionSecurityByNameForViewerInternal = internalQuery({
  args: {
    name: v.string(),
    version: v.string(),
    viewerUserId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    const original = await getPackageReadableForPublicTrust(ctx, args.name, args.viewerUserId);
    if (!original) return null;
    const pkg = original.consolidatedInto
      ? await resolvePluginUpdateSource(ctx, original, args.version)
      : original;
    const release = await selectPublishedPackageRelease(ctx, pkg, { version: args.version });
    if (!release) return null;
    const latestRelease =
      pkg.latestReleaseId === release._id
        ? release
        : pkg.latestReleaseId
          ? await ctx.db.get(pkg.latestReleaseId)
          : null;
    const publicPackage = toPublicPackage(pkg, latestRelease);
    if (!publicPackage) return null;
    const publicDownloadBlocked =
      isPackageBlockedFromPublic(publicPackage.scanStatus) &&
      !(await viewerCanAccessPackageOwner(ctx, pkg, args.viewerUserId));
    const family = toPublicPackageFamily(resolvePackageReleaseFamily(pkg.family, release));
    const ownerHandle = await getUnscopedPackageLinkOwnerHandle(ctx, pkg);
    return {
      package: {
        ...publicPackage,
        family,
        publicDownloadBlocked,
      },
      version: toPublicPackageRelease(release, pkg.family),
      ownerHandle,
    };
  },
});

export const list = query({
  args: {
    ownerUserId: v.optional(v.id("users")),
    ownerPublisherId: v.optional(v.id("publishers")),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const viewerUserId = await getOptionalActiveAuthUserId(ctx);
    if (!viewerUserId) return [];
    const limit = Math.max(1, Math.min(args.limit ?? 50, 100));
    if (args.ownerPublisherId) {
      return await listDashboardPackagesForOwnerPublisher(
        ctx,
        args.ownerPublisherId,
        viewerUserId,
        limit,
      );
    }
    if (args.ownerUserId) {
      return await listDashboardPackagesForOwnerUser(ctx, args.ownerUserId, viewerUserId, limit);
    }
    return await listDashboardPackagesForOwnerUser(ctx, viewerUserId, viewerUserId, limit);
  },
});

export const listPublicPage = query({
  args: {
    family: v.optional(
      v.union(
        v.literal("skill"),
        v.literal("code-plugin"),
        v.literal("bundle-plugin"),
        v.literal("template"),
      ),
    ),
    channel: v.optional(
      v.union(v.literal("official"), v.literal("community"), v.literal("private")),
    ),
    isOfficial: v.optional(v.boolean()),
    highlightedOnly: v.optional(v.boolean()),
    category: v.optional(v.string()),
    topic: v.optional(v.string()),
    officialFirst: v.optional(v.boolean()),
    excludedScanStatuses: v.optional(v.array(packageListScanStatusValidator)),
    sort: v.optional(
      v.union(
        v.literal("updated"),
        v.literal("downloads"),
        v.literal("recommended"),
        v.literal("installs"),
        v.literal("trending"),
      ),
    ),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    return await listPackagePageImpl(ctx, withStoredPackageFamily(args));
  },
});

export const listPublicNewPluginsPage = query({
  args: {
    category: v.optional(v.string()),
    createdAfter: v.number(),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const category = isPluginCategorySlug(args.category) ? args.category : undefined;
    if (args.category && !category) {
      return { page: [], isDone: true, continueCursor: "" };
    }
    return await listStablePackageDiscoveryPage(ctx, {
      families: ["code-plugin", "bundle-plugin"],
      category,
      sort: "created",
      createdAfter: args.createdAfter,
      paginationOpts: args.paginationOpts,
    });
  },
});

export const listAuditPage = query({
  args: {
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const numItems = Math.max(1, Math.min(args.paginationOpts.numItems, MAX_PUBLIC_LIST_PAGE_SIZE));
    const result = await ctx.db
      .query("packages")
      .withIndex("by_active_downloads", (q) => q.eq("softDeletedAt", undefined))
      .order("desc")
      .paginate({ cursor: args.paginationOpts.cursor, numItems });

    const page = [];
    const membershipCache = new Map<string, Promise<boolean>>();
    for (const pkg of result.page) {
      if (pkg.family !== "code-plugin" && pkg.family !== "bundle-plugin") continue;
      if (pkg.consolidatedInto || hasNoPublishedPackageVersions(pkg)) continue;
      if (!(await canViewerReadPackage(ctx, pkg, undefined, membershipCache))) continue;

      const owner = toPublicPublisher(
        await getOwnerPublisher(ctx, {
          ownerPublisherId: pkg.ownerPublisherId,
          ownerUserId: pkg.ownerUserId,
        }),
      );
      const latestRelease = pkg.latestReleaseId ? await ctx.db.get(pkg.latestReleaseId) : null;
      page.push({
        kind: "plugin" as const,
        package: {
          name: pkg.name,
          displayName: pkg.displayName,
          family: toPublicPackageFamily(pkg.family),
          channel: pkg.channel,
          isOfficial: pkg.isOfficial,
          summary: pkg.summary ?? null,
          icon: pkg.icon ?? null,
          ownerHandle: owner?.handle ?? null,
          createdAt: pkg.createdAt,
          updatedAt: pkg.updatedAt,
          latestVersion: pkg.latestVersionSummary?.version ?? null,
          stats: pkg.stats,
          verificationTier: pkg.verification?.tier ?? null,
        },
        owner,
        latestRelease: isPublishedPackageRelease(latestRelease)
          ? {
              version: latestRelease.version,
              createdAt: latestRelease.createdAt,
              endorAnalysis: latestRelease.endorAnalysis,
              llmAnalysis: latestRelease.llmAnalysis,
            }
          : null,
      });
    }

    return {
      page,
      isDone: result.isDone,
      continueCursor: result.isDone ? "" : result.continueCursor,
    };
  },
});

type PluginExportFamily = (typeof PLUGIN_EXPORT_FAMILIES)[number];

type PluginExportDigest = {
  packageId: Id<"packages">;
  name: string;
  displayName: string;
  family: PluginExportFamily;
  latestReleaseId?: Id<"packageReleases">;
  latestVersion?: string | null;
  createdAt: number;
  updatedAt: number;
  stats?: Doc<"packages">["stats"] | null;
  ownerUserId: Id<"users">;
  ownerHandle?: string | null;
};

type PluginExportFamilyPage = {
  page: PluginExportDigest[];
  nextCursor: string | null;
  hasMore: boolean;
};

type PluginExportSourceState = {
  cursor: string | null;
  offset: number;
  pageSize?: number;
  done: boolean;
};

type PluginExportMergedCursor = {
  codePlugins: PluginExportSourceState;
  bundlePlugins: PluginExportSourceState;
};

function emptyPluginExportSourceState(): PluginExportSourceState {
  return { cursor: null, offset: 0, done: false };
}

function emptyPluginExportMergedCursor(): PluginExportMergedCursor {
  return {
    codePlugins: emptyPluginExportSourceState(),
    bundlePlugins: emptyPluginExportSourceState(),
  };
}

function emptyStablePackageDiscoveryCursor(
  sort: StablePackageDiscoveryCursorState["sort"],
): StablePackageDiscoveryCursorState {
  return {
    sort,
    sources: {
      skill: { key: null, done: false },
      "code-plugin": { key: null, done: false },
      "bundle-plugin": { key: null, done: false },
    },
  };
}

function encodeStablePackageDiscoveryCursor(state: StablePackageDiscoveryCursorState) {
  const sources = Object.fromEntries(
    STABLE_PACKAGE_FAMILIES.map((family) => [
      family,
      {
        key: state.sources[family].key?.map(encodePackageIndexKeyValue) ?? null,
        done: state.sources[family].done,
      },
    ]),
  );
  return `${STABLE_PACKAGE_DISCOVERY_CURSOR_PREFIX}${JSON.stringify({
    v: 1,
    sort: state.sort,
    sources,
  })}`;
}

function readStablePackageDiscoveryCursorSort(
  raw: string | null | undefined,
): "updated" | "created" | "recommended" | null {
  if (!raw?.startsWith(STABLE_PACKAGE_DISCOVERY_CURSOR_PREFIX)) return null;
  try {
    const parsed = JSON.parse(raw.slice(STABLE_PACKAGE_DISCOVERY_CURSOR_PREFIX.length)) as {
      v?: unknown;
      sort?: unknown;
    };
    return parsed.v === 1 &&
      (parsed.sort === "updated" || parsed.sort === "created" || parsed.sort === "recommended")
      ? parsed.sort
      : null;
  } catch {
    return null;
  }
}

function decodeStablePackageDiscoveryCursor(
  raw: string | null | undefined,
  sort: StablePackageDiscoveryCursorState["sort"],
): StablePackageDiscoveryCursorState {
  const fallback = emptyStablePackageDiscoveryCursor(sort);
  if (!raw?.startsWith(STABLE_PACKAGE_DISCOVERY_CURSOR_PREFIX)) return fallback;
  try {
    const parsed = JSON.parse(raw.slice(STABLE_PACKAGE_DISCOVERY_CURSOR_PREFIX.length)) as {
      v?: unknown;
      sort?: unknown;
      sources?: unknown;
    };
    if (
      parsed.v !== 1 ||
      parsed.sort !== sort ||
      !parsed.sources ||
      typeof parsed.sources !== "object"
    ) {
      return fallback;
    }
    const sources = parsed.sources as Record<string, unknown>;
    const decoded = emptyStablePackageDiscoveryCursor(sort);
    for (const family of STABLE_PACKAGE_FAMILIES) {
      const value = sources[family];
      if (!value || typeof value !== "object") return fallback;
      const source = value as { key?: unknown; done?: unknown };
      if (source.key !== null && !Array.isArray(source.key)) return fallback;
      decoded.sources[family] = {
        key: Array.isArray(source.key) ? source.key.map(decodePackageIndexKeyValue) : null,
        done: source.done === true,
      };
    }
    return decoded;
  } catch {
    return fallback;
  }
}

function encodePluginExportMergedCursor(state: PluginExportMergedCursor): string {
  return `pkgpluginexport:${JSON.stringify({ v: 1, ...state })}`;
}

function parsePluginExportSourceState(value: unknown): PluginExportSourceState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.cursor !== null && typeof record.cursor !== "string") return null;
  if (typeof record.offset !== "number" || record.offset < 0) return null;
  if (record.pageSize !== undefined && typeof record.pageSize !== "number") return null;
  if (typeof record.done !== "boolean") return null;
  return {
    cursor: record.cursor,
    offset: Math.floor(record.offset),
    pageSize: record.pageSize === undefined ? undefined : Math.floor(record.pageSize),
    done: record.done,
  };
}

function decodePluginExportMergedCursor(cursor?: string | null): PluginExportMergedCursor | null {
  if (!cursor) return emptyPluginExportMergedCursor();
  if (!cursor.startsWith("pkgpluginexport:")) return null;
  try {
    const parsed = JSON.parse(cursor.slice("pkgpluginexport:".length)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (record.v !== 1) return null;
    const codePlugins = parsePluginExportSourceState(record.codePlugins);
    const bundlePlugins = parsePluginExportSourceState(record.bundlePlugins);
    if (!codePlugins || !bundlePlugins) return null;
    return { codePlugins, bundlePlugins };
  } catch {
    return null;
  }
}

function comparePluginExportDigests(a: PluginExportDigest, b: PluginExportDigest) {
  const updatedDiff = b.updatedAt - a.updatedAt;
  if (updatedDiff !== 0) return updatedDiff;
  return a.name.localeCompare(b.name);
}

function getPluginExportSourcePageSize(source: PluginExportSourceState, targetCount: number) {
  return Math.min(
    MAX_PLUGIN_EXPORT_LIST_LIMIT,
    Math.max(targetCount, source.pageSize ?? 0, source.offset + targetCount),
  );
}

function finalizePluginExportSourceState(params: {
  source: PluginExportSourceState;
  index: number;
  pageLength: number;
  pageSize: number;
  nextCursor: string | null;
  hasMore: boolean;
}): PluginExportSourceState {
  if (params.index < params.pageLength) {
    return {
      cursor: params.source.cursor,
      offset: params.index,
      pageSize: params.pageSize,
      done: false,
    };
  }
  return {
    cursor: params.nextCursor,
    offset: 0,
    pageSize: params.pageSize,
    done: !params.hasMore,
  };
}

async function listPluginExportFamilyPage(
  ctx: DbReaderCtx,
  args: {
    family: PluginExportFamily;
    startDate: number;
    endDate: number;
    cursor?: string | null;
    numItems: number;
  },
): Promise<PluginExportFamilyPage> {
  const indexName = "by_active_family_updated";
  const eqPrefix: IndexKey = [undefined, args.family];
  const decodedCursor = args.cursor
    ? decodePackageIndexCursor({
        cursor: args.cursor,
        indexName,
        maxIndexKeyLength: 3,
        eqPrefix,
      })
    : null;
  if (args.cursor && !decodedCursor) {
    throw new Error("Invalid cursor format");
  }

  const result = await getPage(ctx, {
    table: "packageSearchDigest",
    index: indexName,
    startIndexKey: decodedCursor ?? [undefined, args.family, args.endDate],
    startInclusive: !decodedCursor,
    endIndexKey: [undefined, args.family, args.startDate],
    endInclusive: true,
    order: "desc",
    absoluteMaxRows: args.numItems,
    schema,
  });

  const page: PluginExportDigest[] = [];
  const membershipCache = new Map<string, Promise<boolean>>();
  for (const digest of result.page) {
    if (!(await canViewerReadPackage(ctx, digest, undefined, membershipCache))) continue;
    const pkg = await ctx.db.get(digest.packageId);
    if (
      !pkg ||
      pkg.softDeletedAt !== undefined ||
      pkg.family !== args.family ||
      !pkg.latestReleaseId
    )
      continue;
    if (!(await canViewerReadPackage(ctx, pkg, undefined, membershipCache))) continue;
    page.push({
      packageId: digest.packageId,
      name: digest.name,
      displayName: digest.displayName,
      family: args.family,
      latestReleaseId: pkg.latestReleaseId,
      latestVersion: digest.latestVersion ?? pkg.latestVersionSummary?.version ?? null,
      createdAt: digest.createdAt,
      updatedAt: digest.updatedAt,
      stats: pkg.stats ?? digest.stats ?? null,
      ownerUserId: digest.ownerUserId,
      ownerHandle: digest.ownerHandle ?? null,
    });
  }

  const nextCursor =
    result.hasMore && result.indexKeys.length > 0
      ? encodePackageIndexCursor(indexName, result.indexKeys[result.indexKeys.length - 1])
      : null;
  return { page, nextCursor, hasMore: result.hasMore };
}

async function listMergedPluginExportPage(
  ctx: DbReaderCtx,
  args: {
    startDate: number;
    endDate: number;
    cursor?: string | null;
    numItems: number;
  },
) {
  const decodedCursor = decodePluginExportMergedCursor(args.cursor);
  if (!decodedCursor) throw new Error("Invalid cursor format");

  const codePageSize = getPluginExportSourcePageSize(decodedCursor.codePlugins, args.numItems);
  const bundlePageSize = getPluginExportSourcePageSize(decodedCursor.bundlePlugins, args.numItems);
  const [codePlugins, bundlePlugins] = await Promise.all([
    decodedCursor.codePlugins.done
      ? Promise.resolve({
          page: [],
          nextCursor: null,
          hasMore: false,
        } satisfies PluginExportFamilyPage)
      : listPluginExportFamilyPage(ctx, {
          family: "code-plugin",
          startDate: args.startDate,
          endDate: args.endDate,
          cursor: decodedCursor.codePlugins.cursor,
          numItems: codePageSize,
        }),
    decodedCursor.bundlePlugins.done
      ? Promise.resolve({
          page: [],
          nextCursor: null,
          hasMore: false,
        } satisfies PluginExportFamilyPage)
      : listPluginExportFamilyPage(ctx, {
          family: "bundle-plugin",
          startDate: args.startDate,
          endDate: args.endDate,
          cursor: decodedCursor.bundlePlugins.cursor,
          numItems: bundlePageSize,
        }),
  ]);

  let codeIndex = decodedCursor.codePlugins.offset;
  let bundleIndex = decodedCursor.bundlePlugins.offset;
  const page: PluginExportDigest[] = [];
  while (page.length < args.numItems) {
    const codeCandidate = codePlugins.page[codeIndex];
    const bundleCandidate = bundlePlugins.page[bundleIndex];
    if (!codeCandidate && !bundleCandidate) break;
    if (
      !bundleCandidate ||
      (codeCandidate && comparePluginExportDigests(codeCandidate, bundleCandidate) <= 0)
    ) {
      page.push(codeCandidate);
      codeIndex += 1;
    } else {
      page.push(bundleCandidate);
      bundleIndex += 1;
    }
  }

  const nextState: PluginExportMergedCursor = {
    codePlugins: finalizePluginExportSourceState({
      source: decodedCursor.codePlugins,
      index: codeIndex,
      pageLength: codePlugins.page.length,
      pageSize: codePageSize,
      nextCursor: codePlugins.nextCursor,
      hasMore: codePlugins.hasMore,
    }),
    bundlePlugins: finalizePluginExportSourceState({
      source: decodedCursor.bundlePlugins,
      index: bundleIndex,
      pageLength: bundlePlugins.page.length,
      pageSize: bundlePageSize,
      nextCursor: bundlePlugins.nextCursor,
      hasMore: bundlePlugins.hasMore,
    }),
  };
  const isDone =
    nextState.codePlugins.done &&
    nextState.codePlugins.offset === 0 &&
    nextState.bundlePlugins.done &&
    nextState.bundlePlugins.offset === 0;
  return {
    page,
    nextCursor: isDone ? null : encodePluginExportMergedCursor(nextState),
    hasMore: !isDone,
  };
}

export const listPluginExportPageInternal = internalQuery({
  args: {
    startDate: v.number(),
    endDate: v.number(),
    cursor: v.optional(v.string()),
    numItems: v.optional(v.number()),
    family: v.optional(v.union(v.literal("code-plugin"), v.literal("bundle-plugin"))),
  },
  handler: async (ctx, args) => {
    const numItems = Math.max(
      1,
      Math.min(args.numItems ?? MAX_PLUGIN_EXPORT_LIST_LIMIT, MAX_PLUGIN_EXPORT_LIST_LIMIT),
    );
    if (args.family) {
      return await listPluginExportFamilyPage(ctx, {
        family: args.family,
        startDate: args.startDate,
        endDate: args.endDate,
        cursor: args.cursor,
        numItems,
      });
    }
    return await listMergedPluginExportPage(ctx, {
      startDate: args.startDate,
      endDate: args.endDate,
      cursor: args.cursor,
      numItems,
    });
  },
});

async function latestCompletedFindingsScans(
  ctx: Pick<QueryCtx, "db">,
  releaseId: Id<"packageReleases">,
  warnings: Doc<"packageInspectorWarnings">[],
) {
  type Scan = Doc<"packageInspectorScanStates">;
  let scanState: Scan | null = null;
  let nightlyScanState: Scan | null = null;
  let failedScanState: Scan | null = null;
  let scannedAt = -1;
  let nightlyScannedAt = -1;
  const findingsTimes = new Map<string, number>();
  const tupleKey = (state: { inspectorVersion?: string; targetOpenClawVersion?: string }) =>
    JSON.stringify([state.inspectorVersion, state.targetOpenClawVersion]);
  for (const warning of warnings) {
    if (warning.scanSource !== "nightly") continue;
    const key = tupleKey(warning);
    findingsTimes.set(key, Math.max(findingsTimes.get(key) ?? -1, warning.createdAt));
  }
  const hasNightlyFindings = findingsTimes.size > 0;
  // Native pagination cannot run once per release in this report. Walk the
  // index with getPage so any number of newer failures cannot hide a success.
  let startIndexKey: IndexKey = [releaseId];
  let startInclusive = true;
  while (true) {
    const page = await getPage(ctx, {
      table: "packageInspectorScanStates",
      index: "by_release_and_completed_at",
      startIndexKey,
      startInclusive,
      endIndexKey: [releaseId],
      endInclusive: true,
      order: "desc",
      absoluteMaxRows: 25,
      schema,
    });
    for (const state of page.page) {
      if (
        !failedScanState &&
        (state.inspectionFailed === true || isPackageInspectorFailureOutcome(state.outcome))
      ) {
        failedScanState = state;
      }
      // Historical attempt timestamps alone cannot prove clean. Actual stored
      // findings remain useful evidence even if their old run has no marker.
      const completed =
        state.findingsCompletedAt ??
        (state.outcome === "clean" || state.outcome === "findings"
          ? state.completedAt
          : findingsTimes.get(tupleKey(state)));
      if (completed === undefined) continue;
      if (completed > scannedAt) {
        scanState = state;
        scannedAt = completed;
      }
      if (state.scanSource !== "publish" && completed > nightlyScannedAt) {
        nightlyScanState = state;
        nightlyScannedAt = completed;
      }
    }
    const oldest = page.page.at(-1);
    // With no nightly findings to select, only the overall verdict matters.
    const oldestNeededAt = hasNightlyFindings ? nightlyScannedAt : scannedAt;
    if (
      scanState &&
      (!hasNightlyFindings || nightlyScanState) &&
      oldest &&
      oldest.completedAt <= oldestNeededAt
    )
      break;
    const nextKey = page.indexKeys.at(-1);
    if (!page.hasMore || !nextKey) break;
    startIndexKey = nextKey;
    startInclusive = false;
  }
  return { scanState, nightlyScanState, failedScanState, scannedAt };
}

function normalizePackageValidationFinding(warning: Doc<"packageInspectorWarnings">) {
  const severity =
    warning.findingKind === "error" ||
    warning.level === "breakage" ||
    warning.level === "error" ||
    warning.severity === "P0"
      ? ("error" as const)
      : warning.severity?.toLowerCase() === "info"
        ? ("info" as const)
        : ("warning" as const);
  return { severity, code: warning.code, message: warning.message };
}

async function buildPluginValidationReportHref(ctx: DbReaderCtx, digest: PluginExportDigest) {
  let ownerHandle = digest.ownerHandle;
  // Older digests may lack the publisher; only the web link needs this fallback.
  if (!ownerHandle && !parseScopedPackageName(digest.name)) {
    const pkg = await ctx.db.get(digest.packageId);
    if (pkg) ownerHandle = (await getOwnerPublisher(ctx, pkg))?.handle;
  }
  return buildPluginDetailHref(digest.name, { ownerHandle });
}

export const listPluginValidationReportPageInternal = internalQuery({
  args: {
    cursor: v.optional(v.string()),
    numItems: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const numItems = Math.max(
      1,
      Math.min(
        args.numItems ?? MAX_PLUGIN_VALIDATION_REPORT_PAGE_SIZE,
        MAX_PLUGIN_VALIDATION_REPORT_PAGE_SIZE,
      ),
    );
    const result = await listMergedPluginExportPage(ctx, {
      startDate: 0,
      endDate: Number.MAX_SAFE_INTEGER,
      cursor: args.cursor,
      numItems,
    });
    const items = [];
    for (const digest of result.page) {
      if (!digest.latestReleaseId) continue;
      const release = await ctx.db.get(digest.latestReleaseId);
      if (!isPublishedPackageRelease(release, digest.packageId)) continue;
      // CLAW-626 reconciles nightly findings per release and preserves publish/static findings.
      // Matching the selected tuple also fails closed if stale nightly rows survive a partial rollout.
      const storedWarnings = await ctx.db
        .query("packageInspectorWarnings")
        .withIndex("by_release_created", (q) => q.eq("releaseId", release._id))
        .order("asc")
        .collect();
      const { scanState, nightlyScanState, failedScanState, scannedAt } =
        await latestCompletedFindingsScans(ctx, release._id, storedWarnings);
      const warnings = storedWarnings.filter(
        (warning) =>
          warning.scanSource !== "nightly" ||
          (nightlyScanState !== null &&
            warning.inspectorVersion === nightlyScanState.inspectorVersion &&
            warning.targetOpenClawVersion === nightlyScanState.targetOpenClawVersion),
      );
      const findings = filterPackageInspectorFindingsForFamily(digest.family, warnings).map(
        normalizePackageValidationFinding,
      );
      const status = findings.some((finding) => finding.severity === "error")
        ? ("error" as const)
        : findings.length > 0
          ? ("warning" as const)
          : scanState
            ? ("clean" as const)
            : failedScanState
              ? ("skipped" as const)
              : ("not-scanned" as const);
      items.push({
        package: {
          id: String(digest.packageId),
          name: digest.name,
          displayName: digest.displayName,
        },
        release: {
          id: String(release._id),
          version: release.version,
          createdAt: release.createdAt,
        },
        references: {
          packagePage: await buildPluginValidationReportHref(ctx, digest),
          release: `${digest.name}@${release.version}`,
        },
        scan: {
          status,
          // A later crash refreshes completedAt. The report shows when the
          // findings scan finished, which stays on findingsCompletedAt.
          scannedAt: scanState ? scannedAt : null,
          target: scanState
            ? {
                channel: scanState.scanSource === "publish" ? "latest" : "beta",
                version: scanState.targetOpenClawVersion,
              }
            : null,
          inspectorVersion: scanState?.inspectorVersion ?? null,
          skipReason:
            status === "skipped" && failedScanState
              ? failedScanState.outcome === "timeout"
                ? "inspector-timeout"
                : "inspector-tool-failure"
              : null,
        },
        findings,
      });
    }
    return {
      items,
      nextCursor: result.nextCursor,
      done: !result.hasMore,
    };
  },
});

// A single standings transaction needs both family heads. Convex permits only
// one native paginate() per transaction, so these cursorless heads use take(n+1).
export const getOtherPluginFamilyHeadInternal = internalQuery({
  args: { family: v.union(v.literal("code-plugin"), v.literal("bundle-plugin")) },
  handler: (ctx, { family }) =>
    listPackagePageImpl(
      ctx,
      {
        family,
        category: "other",
        sort: "downloads",
        paginationOpts: { cursor: null, numItems: 25 },
      },
      true,
    ),
});

export const listPageForViewerInternal = internalQuery({
  args: {
    family: v.optional(
      v.union(
        v.literal("skill"),
        v.literal("code-plugin"),
        v.literal("bundle-plugin"),
        v.literal("template"),
      ),
    ),
    families: v.optional(
      v.array(v.union(v.literal("skill"), v.literal("code-plugin"), v.literal("bundle-plugin"))),
    ),
    channel: v.optional(
      v.union(v.literal("official"), v.literal("community"), v.literal("private")),
    ),
    isOfficial: v.optional(v.boolean()),
    highlightedOnly: v.optional(v.boolean()),
    category: v.optional(v.string()),
    capabilities: v.optional(v.array(v.string())),
    capabilityIndex: v.optional(v.boolean()),
    topic: v.optional(v.string()),
    officialFirst: v.optional(v.boolean()),
    excludedScanStatuses: v.optional(v.array(packageListScanStatusValidator)),
    sort: v.optional(
      v.union(
        v.literal("updated"),
        v.literal("downloads"),
        v.literal("recommended"),
        v.literal("installs"),
        v.literal("trending"),
      ),
    ),
    viewerUserId: v.optional(v.id("users")),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    return await listPackagePageImpl(ctx, withStoredPackageFamily(args));
  },
});

// Preserve the publishing-module paths while sharing the lightweight read queries.
export {
  listPluginDiscoveryCategoryInternal,
  listPluginOverviewCategoryInternal,
} from "./publicPluginDiscovery";

export const countPublicPluginsInternal = internalQuery({
  args: {},
  handler: async (ctx) => {
    return await readGlobalPublicPluginsCount(ctx);
  },
});

export const hasMissingRecommendationScoresInternal = internalQuery({
  args: {
    families: v.optional(
      v.array(v.union(v.literal("skill"), v.literal("code-plugin"), v.literal("bundle-plugin"))),
    ),
  },
  handler: async (ctx, args) => {
    if (!args.families || args.families.length === 0) {
      return await hasMissingPackageRecommendedScore(ctx, undefined);
    }
    for (const family of args.families) {
      if (await hasMissingPackageRecommendedScore(ctx, family)) return true;
    }
    return false;
  },
});

export const countPublicPlugins = query({
  args: {},
  handler: async (ctx) => {
    const statsCount = await readGlobalPublicPluginsCount(ctx);
    return statsCount ?? 0;
  },
});

type PackageDiscoverySortable = Pick<
  PackageDigestLike,
  "stats" | "recommendedScore" | "createdAt" | "updatedAt" | "family" | "name"
>;

function compareStablePackageDiscoveryCandidates(
  a: PackageDiscoverySortable,
  b: PackageDiscoverySortable,
  sort: "updated" | "created" | "downloads" | "recommended" | "installs",
) {
  const metric = (candidate: PackageDiscoverySortable) => {
    if (sort === "downloads") return candidate.stats?.downloads ?? 0;
    if (sort === "installs") return candidate.stats?.installs ?? 0;
    if (sort === "recommended") return candidate.recommendedScore ?? 0;
    if (sort === "created") return candidate.createdAt;
    return candidate.updatedAt;
  };
  const metricDiff = metric(b) - metric(a);
  if (metricDiff !== 0) return metricDiff;
  const updatedDiff = b.updatedAt - a.updatedAt;
  if (updatedDiff !== 0) return updatedDiff;
  const familyDiff = a.family.localeCompare(b.family);
  if (familyDiff !== 0) return familyDiff;
  return a.name.localeCompare(b.name);
}

async function listStablePackageDiscoveryPage(
  ctx: DbReaderCtx,
  args: {
    families?: StablePackageFamily[];
    channel?: PackageChannel;
    isOfficial?: boolean;
    category?: PluginCategorySlug;
    topic?: string;
    excludedScanStatuses?: PackageListScanStatus[];
    sort?: "updated" | "created" | "downloads" | "recommended" | "installs";
    createdAfter?: number;
    viewerUserId?: Id<"users">;
    paginationOpts: { cursor: string | null; numItems: number };
  },
): Promise<PublicPackageListPage> {
  const targetCount = Math.max(
    1,
    Math.min(args.paginationOpts.numItems, MAX_PUBLIC_LIST_PAGE_SIZE),
  );
  const requestedSort = args.sort ?? "updated";
  const cursorSort =
    requestedSort === "recommended"
      ? readStablePackageDiscoveryCursorSort(args.paginationOpts.cursor)
      : null;
  let sort = cursorSort ?? requestedSort;
  if (!cursorSort && requestedSort === "recommended") {
    const recommendationScoresMissing = (
      await Promise.all(
        STABLE_PACKAGE_FAMILIES.map(
          async (family) => await hasMissingPackageRecommendedScore(ctx, family),
        ),
      )
    ).some(Boolean);
    if (recommendationScoresMissing) sort = "updated";
  }
  const cursor = decodeStablePackageDiscoveryCursor(args.paginationOpts.cursor, sort);
  const families = args.families ?? [...STABLE_PACKAGE_FAMILIES];
  for (const family of STABLE_PACKAGE_FAMILIES) {
    if (!families.includes(family)) cursor.sources[family].done = true;
  }
  const scanLimit = Math.min(MAX_PUBLIC_LIST_PAGE_SIZE, Math.max(targetCount * 5, 50));
  const loadFamily = async (family: StablePackageFamily) => {
    const state = cursor.sources[family];
    if (state.done) {
      return { family, rows: [] as PackageDigestLike[], keys: [] as IndexKey[], hasMore: false };
    }
    const eqPrefix: IndexKey = [undefined, family];
    if (sort === "updated" || sort === "created") {
      const index = sort === "created" ? "by_active_family_created" : "by_active_family_updated";
      const result = await getPage(ctx, {
        table: "packageSearchDigest",
        index,
        startIndexKey: state.key ?? eqPrefix,
        startInclusive: state.key === null,
        endIndexKey:
          sort === "created" && args.createdAfter !== undefined
            ? [undefined, family, args.createdAfter]
            : eqPrefix,
        endInclusive: true,
        order: "desc",
        absoluteMaxRows: scanLimit,
        schema,
      });
      return {
        family,
        rows: result.page as PackageDigestLike[],
        keys: result.indexKeys,
        hasMore: result.hasMore,
      };
    }
    const index =
      sort === "downloads"
        ? "by_active_family_downloads"
        : sort === "installs"
          ? "by_active_family_installs"
          : "by_active_family_recommended_score";
    const result = await getPage(ctx, {
      table: "packages",
      index,
      startIndexKey: state.key ?? eqPrefix,
      startInclusive: state.key === null,
      endIndexKey: eqPrefix,
      endInclusive: true,
      order: "desc",
      absoluteMaxRows: scanLimit,
      schema,
    });
    return {
      family,
      rows: result.page.map(extractPackageDigestFields),
      keys: result.indexKeys,
      hasMore: result.hasMore,
    };
  };
  const familyPages = await Promise.all(families.map(async (family) => await loadFamily(family)));
  const readCache = createPackageListReadCache();
  const membershipCache = new Map<string, Promise<boolean>>();
  const page: PublicPackageListItem[] = [];
  const consumedByFamily = new Map<StablePackageFamily, number>();
  while (page.length < targetCount) {
    // Merge only the current head from each source so every persisted source
    // cursor advances through a contiguous prefix of that source's index order.
    const candidate = familyPages
      .flatMap((source) => {
        const index = consumedByFamily.get(source.family) ?? 0;
        const row = source.rows[index];
        return row ? [{ family: source.family, row, key: source.keys[index] }] : [];
      })
      .sort((a, b) => compareStablePackageDiscoveryCandidates(a.row, b.row, sort))[0];
    if (!candidate) break;
    const digest = candidate.row;
    consumedByFamily.set(candidate.family, (consumedByFamily.get(candidate.family) ?? 0) + 1);
    cursor.sources[candidate.family].key = candidate.key;
    if (!(await digestMatchesSearchFilters(ctx, digest, args, readCache))) continue;
    if (!(await canViewerReadPackage(ctx, digest, args.viewerUserId, membershipCache))) continue;
    if (
      sort !== "updated" &&
      sort !== "created" &&
      (digest.family === "code-plugin" || digest.family === "bundle-plugin")
    ) {
      // Metric indexes above project a raw package, not a stored search digest.
      digest.capabilitySlugs = await readPackageCapabilities(ctx, digest.packageId, readCache);
    }
    page.push(await toPublicPackageListItem(ctx, digest, undefined, readCache));
  }
  for (const source of familyPages) {
    const consumed = consumedByFamily.get(source.family) ?? 0;
    cursor.sources[source.family].done = consumed === source.rows.length && !source.hasMore;
  }
  const hasMore = families.some((family) => !cursor.sources[family].done);
  return {
    page,
    isDone: !hasMore,
    continueCursor: hasMore ? encodeStablePackageDiscoveryCursor(cursor) : "",
  };
}

async function listPackagePageImpl(
  ctx: DbReaderCtx,
  args: {
    family?: PackageFamily;
    families?: PackageFamily[];
    channel?: PackageChannel;
    isOfficial?: boolean;
    highlightedOnly?: boolean;
    category?: string;
    capabilities?: string[];
    capabilityIndex?: boolean;
    topic?: string;
    officialFirst?: boolean;
    excludedScanStatuses?: PackageListScanStatus[];
    sort?: "updated" | "downloads" | "recommended" | "installs" | "trending";
    viewerUserId?: Id<"users">;
    paginationOpts: { cursor: string | null; numItems: number };
  },
  firstCategoryHeadOnly = false,
): Promise<PublicPackageListPage> {
  if (args.channel === "private" && !args.viewerUserId) {
    return { page: [], isDone: true, continueCursor: "" };
  }
  if (args.families?.length && !args.highlightedOnly && args.sort !== "trending") {
    throw new Error("families is only supported for highlighted or trending package pages");
  }
  const category =
    args.family === "claw"
      ? args.category && isTemplateCategoryFilterSlug(args.category)
        ? args.category
        : undefined
      : isPluginCategorySlug(args.category)
        ? args.category
        : undefined;
  if (args.category && !category) {
    return { page: [], isDone: true, continueCursor: "" };
  }
  const viewerUserId = args.viewerUserId;
  const membershipCache = new Map<string, Promise<boolean>>();
  const canViewPackage = async (digest: PackageDigestLike) =>
    await canViewerReadPackage(ctx, digest, viewerUserId, membershipCache);
  const readCache = createPackageListReadCache();
  const targetCount = args.paginationOpts.numItems;
  if (canReadInitialPluginFamilyPage(args)) {
    const initialPage = await readInitialPluginFamilyPage(ctx, args);
    if (initialPage) return initialPage;
  }
  const topic = args.topic ? normalizeCatalogTopic(args.topic) : undefined;
  const capability = args.capabilities?.[0];
  const hasCatalogMetadataFilter = Boolean(category || topic || capability);
  if (args.topic !== undefined && !topic) {
    return { page: [], isDone: true, continueCursor: "" };
  }

  if (args.sort === "trending") {
    const currentLeaderboard = await ctx.db
      .query("packageLeaderboards")
      .withIndex("by_kind", (q) => q.eq("kind", PACKAGE_TRENDING_LEADERBOARD_KIND))
      .order("desc")
      .first();
    // Keep the existing feed until the first completed 24-hour snapshot is ready.
    // Legacy entries have no window metrics and must never be labeled as 24-hour counts.
    const leaderboard =
      currentLeaderboard ??
      (await ctx.db
        .query("packageLeaderboards")
        .withIndex("by_kind", (q) => q.eq("kind", "package_trending"))
        .order("desc")
        .first());
    if (!leaderboard) return { page: [], isDone: true, continueCursor: "" };

    const cursorState = decodePublicPageCursor(args.paginationOpts.cursor);
    const startIndex = cursorState.sort === "trending" ? cursorState.offset : 0;
    const page: PublicPackageListItem[] = [];
    let nextOffset = startIndex;
    for (let index = startIndex; index < leaderboard.items.length; index += 1) {
      const entry = leaderboard.items[index];
      nextOffset = index + 1;
      const pkg = await ctx.db.get(entry.packageId);
      if (!pkg || pkg.softDeletedAt) continue;
      if (getPluginDiscoveryExclusion(pkg.categories) || !isEnglishPluginListing(pkg)) continue;
      if (!(await canViewerReadPackage(ctx, pkg, viewerUserId, membershipCache))) continue;
      if (!(await packageMatchesListFilters(ctx, pkg, { ...args, category, topic }, readCache)))
        continue;
      if (!(await isTemplateCatalogPublisherAvailable(ctx, pkg, readCache.publishers))) continue;
      page.push({
        ...(await toPublicPackageListItemFromPackage(ctx, pkg, readCache)),
        ...(currentLeaderboard &&
        leaderboard.rangeStartAt !== undefined &&
        leaderboard.rangeEndAt !== undefined
          ? {
              trending24h: {
                downloads: entry.downloads,
                installs: entry.installs,
                windowStart: leaderboard.rangeStartAt,
                windowEnd: leaderboard.rangeEndAt,
              },
            }
          : {}),
      });
      if (page.length >= targetCount) break;
    }
    const isDone = nextOffset >= leaderboard.items.length;
    return {
      page,
      isDone,
      continueCursor: isDone
        ? ""
        : encodePublicPageCursor({
            cursor: null,
            offset: nextOffset,
            pageSize: targetCount,
            done: false,
            mode: "packages",
            sort: "trending",
          }),
    };
  }

  if (
    args.officialFirst &&
    category &&
    args.family !== "claw" &&
    isPluginCategorySlug(category) &&
    typeof args.isOfficial !== "boolean"
  ) {
    return await listOfficialFirstPackageCategoryPage(ctx, {
      ...args,
      category,
      topic,
    });
  }

  if (args.highlightedOnly) {
    if (capability && !args.officialFirst) {
      // Legacy Featured is a single bounded selection. Filtered clients can follow
      // a sparse badge page without scanning the entire selection in one read.
      const badges = await ctx.db
        .query("packageBadges")
        .withIndex("by_kind_at", (q) => q.eq("kind", "highlighted"))
        .order("desc")
        .paginate(args.paginationOpts);
      const eligible = await fetchHighlightedPackageEntries(
        ctx,
        { ...args, category, topic },
        "explicit-featured",
        readCache,
        badges.page,
      );
      return {
        ...badges,
        page: await Promise.all(
          eligible.map(({ digest, featuredAt }) =>
            toPublicPackageListItem(ctx, digest, featuredAt, readCache),
          ),
        ),
      };
    }
    const page = await fetchHighlightedPackagePage(ctx, {
      ...args,
      category,
      topic,
      numItems: targetCount,
    });
    return { page, isDone: true, continueCursor: "" };
  }

  if (
    !args.family &&
    !capability &&
    args.paginationOpts.cursor?.startsWith(STABLE_PACKAGE_DISCOVERY_CURSOR_PREFIX)
  ) {
    return await listStablePackageDiscoveryPage(ctx, {
      channel: args.channel,
      isOfficial: args.isOfficial,
      category: isPluginCategorySlug(category) ? category : undefined,
      topic,
      excludedScanStatuses: args.excludedScanStatuses,
      sort: args.sort,
      viewerUserId: args.viewerUserId,
      paginationOpts: args.paginationOpts,
    });
  }

  const collected: PublicPackageListItem[] = [];
  const family = args.family;
  const channel = args.channel;
  const isOfficial = args.isOfficial;
  const decodedCursor = decodePublicPageCursor(args.paginationOpts.cursor);
  if (decodedCursor.done && decodedCursor.offset === 0) {
    return { page: collected, isDone: true, continueCursor: "" };
  }
  // Native cursors are bound to the selected index. Finish old filtered
  // cursors on their stored-endorsement index; fresh pages scan by the other
  // facets so both newly granted and revoked organization badges are visible.
  const effectiveOfficial =
    (typeof isOfficial === "boolean" &&
      (!args.paginationOpts.cursor || decodedCursor.effectiveOfficial)) ||
    undefined;
  const indexedOfficial = effectiveOfficial ? undefined : isOfficial;
  const pageCursor = decodedCursor.cursor;
  const offset = decodedCursor.offset;
  const sortedPackageIndex =
    family &&
    args.sort === "downloads" &&
    typeof indexedOfficial === "boolean" &&
    decodedCursor.packageIndex === "family-official-downloads"
      ? ("family-official-downloads" as const)
      : undefined;
  const effectivePageSize = Math.min(
    MAX_PUBLIC_LIST_PAGE_SIZE,
    Math.max(
      targetCount,
      decodedCursor.pageSize ?? 0,
      offset > 0 ? offset + targetCount : targetCount,
    ),
  );

  const keepDigestCursor = args.sort === "recommended" && decodedCursor.mode === "digest";
  const keepRecommendedPackageCursor =
    args.sort === "recommended" &&
    Boolean(args.paginationOpts.cursor) &&
    decodedCursor.mode !== "digest";
  const recommendedIndexName =
    args.sort === "recommended" && !keepDigestCursor
      ? keepRecommendedPackageCursor
        ? getPackageRecommendedScoreIndexName(family)
        : await getPackageRecommendedIndexName(ctx, family)
      : null;
  // Digest cursors created before sort persistence always came from updated indexes.
  const effectiveDigestSort =
    decodedCursor.mode === "digest"
      ? (decodedCursor.sort ?? "updated")
      : args.sort === "recommended"
        ? recommendedIndexName
          ? "recommended"
          : "updated"
        : args.sort;

  if (
    !hasCatalogMetadataFilter &&
    (args.sort === "downloads" || args.sort === "installs" || recommendedIndexName)
  ) {
    let cursor = pageCursor;
    let pageOffset = offset;
    let pageSize: number | null = decodedCursor.pageSize ?? null;
    let done = decodedCursor.done;
    const buildSortedQuery = () => {
      if (family) {
        if (sortedPackageIndex === "family-official-downloads" && typeof isOfficial === "boolean") {
          return ctx.db
            .query("packages")
            .withIndex("by_active_family_official_downloads", (q) =>
              q.eq("softDeletedAt", undefined).eq("family", family).eq("isOfficial", isOfficial),
            );
        }
        if (args.sort === "installs" && typeof indexedOfficial === "boolean") {
          return ctx.db
            .query("packages")
            .withIndex("by_active_family_official_installs", (q) =>
              q
                .eq("softDeletedAt", undefined)
                .eq("family", family)
                .eq("isOfficial", indexedOfficial),
            );
        }
        const indexName =
          args.sort === "installs"
            ? "by_active_family_installs"
            : (recommendedIndexName ?? "by_active_family_downloads");
        return ctx.db
          .query("packages")
          .withIndex(indexName, (q) => q.eq("softDeletedAt", undefined).eq("family", family));
      }
      const indexName =
        args.sort === "installs"
          ? "by_active_installs"
          : (recommendedIndexName ?? "by_active_downloads");
      return ctx.db.query("packages").withIndex(indexName, (q) => q.eq("softDeletedAt", undefined));
    };

    // Convex permits only one native pagination call per query. The caller follows
    // this public cursor when hidden rows leave the filtered page short.
    if (pageOffset > 0 || !done) {
      const scanPageSize = Math.min(
        MAX_PUBLIC_LIST_PAGE_SIZE,
        pageOffset > 0 && pageSize
          ? Math.max(pageSize, pageOffset + targetCount)
          : Math.max(targetCount * 5, targetCount, 50),
      );
      const currentCursor = cursor;
      const page = await buildSortedQuery()
        .order("desc")
        .paginate({ cursor: currentCursor, numItems: scanPageSize });

      for (let index = pageOffset; index < page.page.length; index += 1) {
        const pkg = page.page[index];
        if (!(await canViewerReadPackage(ctx, pkg, viewerUserId, membershipCache))) continue;
        if (!(await packageMatchesListFilters(ctx, pkg, { ...args, category, topic }, readCache)))
          continue;
        if (!(await isTemplateCatalogPublisherAvailable(ctx, pkg, readCache.publishers))) continue;
        collected.push(await toPublicPackageListItemFromPackage(ctx, pkg, readCache));
        if (collected.length >= targetCount) {
          const nextOffset = index + 1;
          const hasMoreInPage = nextOffset < page.page.length;
          const nextState = {
            cursor: hasMoreInPage ? currentCursor : page.continueCursor,
            offset: hasMoreInPage ? nextOffset : 0,
            pageSize: scanPageSize,
            done: page.isDone,
            mode: "packages" as const,
            packageIndex: sortedPackageIndex,
            effectiveOfficial,
          };
          return {
            page: collected,
            isDone: nextState.done && nextState.offset === 0,
            continueCursor: encodePublicPageCursor(nextState),
          };
        }
      }

      done = page.isDone;
      cursor = page.continueCursor;
      pageOffset = 0;
      pageSize = scanPageSize;
    }

    return {
      page: collected,
      isDone: done,
      continueCursor: encodePublicPageCursor({
        cursor,
        offset: pageOffset,
        pageSize,
        done,
        mode: "packages",
        packageIndex: sortedPackageIndex,
        effectiveOfficial,
      }),
    };
  }

  const buildDigestQuery = () =>
    capability && family && (!category || args.capabilityIndex)
      ? buildCapabilityDigestQuery(ctx, family, capability, effectiveDigestSort)
      : topic
        ? buildPackageTopicDigestQuery(ctx, {
            topic,
            family,
            channel,
            isOfficial: indexedOfficial,
            sort: effectiveDigestSort,
          })
        : category && family !== "claw" && isPluginCategorySlug(category)
          ? buildPackagePluginCategoryDigestQuery(ctx, {
              category,
              family,
              channel,
              isOfficial: indexedOfficial,
              sort: effectiveDigestSort,
            })
          : buildPackageDigestQuery(ctx, {
              family,
              channel,
              isOfficial: indexedOfficial,
            });
  let cursor = pageCursor;
  let pageOffset = offset;
  let pageSize: number | null = decodedCursor.pageSize ?? null;
  let done = decodedCursor.done;

  // A short filtered page carries its raw continuation for another query call.
  if ((pageOffset > 0 || !done) && collected.length < targetCount) {
    const scanPageSize = Math.min(
      MAX_PUBLIC_LIST_PAGE_SIZE,
      pageOffset > 0 && pageSize
        ? Math.max(pageSize, pageOffset + targetCount)
        : family === "claw" || capability
          ? MAX_PUBLIC_LIST_PAGE_SIZE
          : effectiveOfficial
            ? Math.max(effectivePageSize, targetCount * 5, 50)
            : Math.max(effectivePageSize, targetCount),
    );
    if (scanPageSize > 0) {
      const currentCursor = cursor;
      const indexed = buildDigestQuery().order("desc");
      const page = firstCategoryHeadOnly
        ? await indexed.take(scanPageSize + 1).then((rows) => ({
            page: rows.slice(0, scanPageSize),
            isDone: rows.length <= scanPageSize,
            continueCursor: "",
          }))
        : await indexed.paginate({ cursor: currentCursor, numItems: scanPageSize });

      const selected: PackageDigestLike[] = [];
      const projectSelected = async () => {
        collected.push(
          ...(await Promise.all(
            selected.map((digest) => toPublicPackageListItem(ctx, digest, undefined, readCache)),
          )),
        );
      };
      for (let index = pageOffset; index < page.page.length; index += 1) {
        const digest = page.page[index] as PackageDigestLike;
        // Avoid owner reads for unrelated categories in the shared Template page.
        if (!digestMatchesFilters(digest, { ...args, category, topic })) continue;
        if (!(await canViewPackage(digest))) continue;
        if (family && digest.family !== family) continue;
        if (channel && digest.channel !== channel) continue;
        if (!(await matchesCatalogOfficial(ctx, digest, isOfficial, readCache))) {
          continue;
        }
        if (!(await isTemplateCatalogPublisherAvailable(ctx, digest, readCache.publishers)))
          continue;
        selected.push(digest);
        if (selected.length >= targetCount) {
          await projectSelected();
          const nextOffset = index + 1;
          const hasMoreInPage = nextOffset < page.page.length;
          const nextState = {
            cursor: hasMoreInPage ? currentCursor : page.continueCursor,
            offset: hasMoreInPage ? nextOffset : 0,
            pageSize: scanPageSize,
            done: page.isDone,
            mode: "digest" as const,
            effectiveOfficial,
            sort: effectiveDigestSort,
          };
          return {
            page: collected,
            isDone: nextState.done && nextState.offset === 0,
            continueCursor: encodePublicPageCursor(nextState),
          };
        }
      }

      await projectSelected();
      done = page.isDone;
      cursor = page.continueCursor;
      pageOffset = 0;
      pageSize = scanPageSize;
    }
  }

  return {
    page: collected,
    isDone: done,
    continueCursor: encodePublicPageCursor({
      cursor,
      offset: pageOffset,
      pageSize,
      done,
      mode: "digest",
      effectiveOfficial,
      sort: effectiveDigestSort,
    }),
  };
}

async function listOfficialFirstPackageCategoryPage(
  ctx: DbReaderCtx,
  args: {
    family?: PackageFamily;
    channel?: PackageChannel;
    highlightedOnly?: boolean;
    category: PluginCategorySlug;
    topic?: string;
    excludedScanStatuses?: PackageListScanStatus[];
    sort?: "updated" | "downloads" | "recommended" | "installs" | "trending";
    viewerUserId?: Id<"users">;
    paginationOpts: { cursor: string | null; numItems: number };
  },
): Promise<PublicPackageListPage> {
  const state = decodeOfficialFirstPackageCategoryCursor(args.paginationOpts.cursor);
  const targetCount = args.paginationOpts.numItems;
  const collected: PublicPackageListItem[] = [];

  if (state.phase === "official") {
    const officialPage =
      // Digest cursors resume through the family-scoped category reader below.
      // Family-less reads use stable multi-family cursors and must stay on that path.
      !args.highlightedOnly && args.family !== undefined && state.cursor === null
        ? await takeVisiblePackageCategoryDigestPage(ctx, {
            ...args,
            isOfficial: true,
            numItems: targetCount,
          })
        : await listPackagePageImpl(ctx, {
            ...args,
            officialFirst: false,
            isOfficial: true,
            paginationOpts: {
              cursor: state.cursor,
              numItems: targetCount,
            },
          });
    collected.push(...officialPage.page);
    if (!officialPage.isDone) {
      return {
        page: collected,
        isDone: false,
        continueCursor: encodeOfficialFirstPackageCategoryCursor({
          phase: "official",
          cursor: officialPage.continueCursor,
        }),
      };
    }
    if (collected.length >= targetCount) {
      const mayHaveCommunityPage = args.highlightedOnly
        ? (
            await listPackagePageImpl(ctx, {
              ...args,
              officialFirst: false,
              isOfficial: false,
              paginationOpts: {
                cursor: null,
                numItems: 1,
              },
            })
          ).page.length > 0
        : await mayHaveVisiblePackageCategoryDigest(ctx, {
            ...args,
            isOfficial: false,
          });
      return {
        page: collected,
        isDone: !mayHaveCommunityPage,
        continueCursor: mayHaveCommunityPage
          ? encodeOfficialFirstPackageCategoryCursor({
              phase: "community",
              cursor: null,
            })
          : "",
      };
    }
    // The Official phase may already have used the transaction's native
    // pagination call. Begin the community phase with a bounded take instead.
    const communityPage = args.highlightedOnly
      ? await listPackagePageImpl(ctx, {
          ...args,
          officialFirst: false,
          isOfficial: false,
          paginationOpts: {
            cursor: null,
            numItems: targetCount - collected.length,
          },
        })
      : await takeVisiblePackageCategoryDigestPage(ctx, {
          ...args,
          isOfficial: false,
          numItems: targetCount - collected.length,
        });
    collected.push(...communityPage.page);
    return {
      page: collected,
      isDone: communityPage.isDone,
      continueCursor: communityPage.isDone
        ? ""
        : encodeOfficialFirstPackageCategoryCursor({
            phase: "community",
            cursor: communityPage.continueCursor,
          }),
    };
  }

  const communityPage = await listPackagePageImpl(ctx, {
    ...args,
    officialFirst: false,
    isOfficial: false,
    paginationOpts: {
      cursor: state.phase === "community" ? state.cursor : null,
      numItems: targetCount - collected.length,
    },
  });
  collected.push(...communityPage.page);
  return {
    page: collected,
    isDone: communityPage.isDone,
    continueCursor: communityPage.isDone
      ? ""
      : encodeOfficialFirstPackageCategoryCursor({
          phase: "community",
          cursor: communityPage.continueCursor,
        }),
  };
}

export const searchPublic = query({
  args: {
    query: v.string(),
    limit: v.optional(v.number()),
    family: v.optional(
      v.union(
        v.literal("skill"),
        v.literal("code-plugin"),
        v.literal("bundle-plugin"),
        v.literal("template"),
      ),
    ),
    channel: v.optional(
      v.union(v.literal("official"), v.literal("community"), v.literal("private")),
    ),
    isOfficial: v.optional(v.boolean()),
    highlightedOnly: v.optional(v.boolean()),
    category: v.optional(v.string()),
    topic: v.optional(v.string()),
    createdAfter: v.optional(v.number()),
    excludedScanStatuses: v.optional(v.array(packageListScanStatusValidator)),
  },
  handler: async (ctx, args) => {
    return (await searchPackagesImpl(ctx, withStoredPackageFamily(args))).map(
      toPublicPackageSearchEntry,
    );
  },
});

export const searchForViewerInternal = internalQuery({
  args: {
    query: v.string(),
    pluginsOnly: v.optional(v.boolean()),
    limit: v.optional(v.number()),
    family: v.optional(
      v.union(
        v.literal("skill"),
        v.literal("code-plugin"),
        v.literal("bundle-plugin"),
        v.literal("template"),
      ),
    ),
    channel: v.optional(
      v.union(v.literal("official"), v.literal("community"), v.literal("private")),
    ),
    isOfficial: v.optional(v.boolean()),
    highlightedOnly: v.optional(v.boolean()),
    category: v.optional(v.string()),
    capabilities: v.optional(v.array(v.string())),
    topic: v.optional(v.string()),
    createdAfter: v.optional(v.number()),
    excludedScanStatuses: v.optional(v.array(packageListScanStatusValidator)),
    viewerUserId: v.optional(v.id("users")),
  },
  handler: async (ctx, args) => {
    return await searchPackagesImpl(ctx, withStoredPackageFamily(args));
  },
});

type PackageSearchBatchReads = {
  highlighted?: Promise<Array<{ digest: PackageDigestLike; featuredAt: number }>>;
  official?: Promise<PackageDigestLike[][]>;
  fallback?: Promise<PackageDigestLike[]>;
  publicItems: Map<string, Promise<PublicPackageListItem>>;
};

export const searchPublicDiscoveryBatchInternal = internalQuery({
  args: { queries: v.array(v.string()), limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const limit = args.limit ?? 3;
    if (args.queries.length > 10 || !Number.isInteger(limit) || limit < 1 || limit > 3) {
      throw new ConvexError("Discovery search accepts at most 10 queries and 1–3 results each.");
    }
    // Share only within this transaction and identical family/filter/limit scope.
    // Each term retains canonical recall and ranking without rereading common catalog rows.
    const reads: PackageSearchBatchReads = { publicItems: new Map() };
    const results = [];
    for (const queryText of args.queries) {
      const entries = await searchPackagesImpl(
        ctx,
        { query: queryText, pluginsOnly: true, limit },
        reads,
      );
      results.push({
        query: queryText,
        identities: entries.map((entry) => `plugin:${entry.package.name}`),
      });
    }
    return results;
  },
});

type PackageSearchArgs = {
  query: string;
  limit?: number;
  family?: PackageFamily;
  pluginsOnly?: boolean;
  channel?: PackageChannel;
  isOfficial?: boolean;
  highlightedOnly?: boolean;
  category?: string;
  capabilities?: string[];
  topic?: string;
  createdAfter?: number;
  excludedScanStatuses?: PackageListScanStatus[];
  viewerUserId?: Id<"users">;
};

function pluginBrandNames(pkg: {
  name: string;
  displayName: string;
  runtimeId?: string | null;
  ownerHandle?: string | null;
}) {
  return [pkg.displayName, pkg.runtimeId, pkg.name.split("/").at(-1), pkg.ownerHandle];
}

async function searchPackagesImpl(
  ctx: DbReaderCtx,
  args: PackageSearchArgs,
  batchReads: PackageSearchBatchReads = { publicItems: new Map() },
) {
  const queryText = args.query.trim().toLowerCase();
  if (!queryText) return [];
  const category =
    args.family === "claw"
      ? args.category && isTemplateCategoryFilterSlug(args.category)
        ? args.category
        : undefined
      : isPluginCategorySlug(args.category)
        ? args.category
        : undefined;
  if (args.category && !category) return [];
  if (args.channel === "private" && !args.viewerUserId) return [];
  const targetCount = Math.max(1, Math.min(args.limit ?? 20, 100));
  const viewerUserId = args.viewerUserId;
  const membershipCache = new Map<string, Promise<boolean>>();
  const readCache = createPackageListReadCache();
  let skippedUnavailableTemplate = false;
  const canViewPackage = async (digest: PackageDigestLike) =>
    await canViewerReadPackage(ctx, digest, viewerUserId, membershipCache);
  const topic = args.topic ? normalizeCatalogTopic(args.topic) : undefined;
  if (args.topic !== undefined && !topic) return [];
  const publicItem = (digest: PackageDigestLike, featuredAt?: number) => {
    const id = String(digest.packageId);
    let item = batchReads.publicItems.get(id);
    if (!item) {
      item = toPublicPackageListItem(ctx, digest, featuredAt, readCache);
      batchReads.publicItems.set(id, item);
    }
    return item;
  };
  const pluginFamilies = ["code-plugin", "bundle-plugin"] as const;
  const searchFamilies = args.pluginsOnly ? pluginFamilies : [args.family];
  const buildSearchDigestQuery = (family: PackageFamily | undefined, isOfficial?: boolean) =>
    args.capabilities?.[0] && family
      ? buildCapabilityDigestQuery(ctx, family, args.capabilities[0])
      : topic
        ? buildPackageTopicDigestQuery(ctx, {
            topic,
            family,
            channel: args.channel,
            isOfficial,
          })
        : category && family !== "claw" && isPluginCategorySlug(category)
          ? buildPackagePluginCategoryDigestQuery(ctx, {
              category,
              family,
              channel: args.channel,
              isOfficial,
            })
          : buildPackageDigestQuery(ctx, {
              family,
              channel: args.channel,
              isOfficial,
            });
  type RankedMatch = PackageSearchMatch & {
    rankingOfficial: boolean;
    package: PublicPackageListItem;
  };
  const matches = new Map<string, RankedMatch>();
  const candidates = new Map<string, PackageDigestLike>();
  let canonicalQuery: string | undefined;
  const shouldRecallOfficial =
    args.isOfficial === true ||
    (args.isOfficial === undefined && args.channel !== "community" && args.channel !== "private");
  const highlighted =
    batchReads.highlighted ??
    fetchHighlightedPackageEntries(
      ctx,
      { ...args, families: args.pluginsOnly ? [...pluginFamilies] : undefined, category, topic },
      args.highlightedOnly ? "explicit-featured" : "automatic",
      readCache,
    );
  const official =
    batchReads.official ??
    (!args.highlightedOnly && shouldRecallOfficial
      ? Promise.all(
          searchFamilies.map(async (family) =>
            buildSearchDigestQuery(family, true).order("desc").take(MAX_PUBLIC_LIST_PAGE_SIZE),
          ),
        )
      : Promise.resolve([]));
  batchReads.highlighted = highlighted;
  batchReads.official = official;
  const skipDirect =
    args.highlightedOnly ||
    (!args.capabilities?.length && category && !topic && args.family !== "claw");
  const readDirect = (term: string) =>
    skipDirect
      ? Promise.resolve([])
      : Promise.all(
          searchFamilies.map(
            async (family) => await resolveDirectPackageSearchDigests(ctx, term, family),
          ),
        ).then((results) => results.flat());
  const [highlightedEntries, officialDigestGroups, directDigests] = await Promise.all([
    highlighted,
    official,
    readDirect(queryText),
  ]);
  const featuredAtByPackage = new Map(
    highlightedEntries.map(({ digest, featuredAt }) => [String(digest.packageId), featuredAt]),
  );
  // Curated recall is still subject to the same filters and text matcher below.
  // It only ensures Official and Featured matches are present before the result limit is applied.
  const candidateDigests = [
    ...highlightedEntries.map(({ digest }) => digest),
    ...officialDigestGroups.flat().filter((digest) => digest.isOfficial),
    ...directDigests,
  ];
  const explicitComposio = tokenize(queryText).includes("composio");
  let composioPublisher: ReturnType<typeof getPublisherByHandle> | undefined;
  const composioNames = new Set<string>();
  let preferAlternatives = false;
  let foundBrand = false;
  const collectDigestMatches = async (digests: Iterable<PackageDigestLike>, term: string) => {
    for (const digest of digests) {
      const plugin = digest.family === "code-plugin" || digest.family === "bundle-plugin";
      if (args.pluginsOnly && !plugin) continue;
      const lexical = packageSearchMatch(digest, term);
      const brand = plugin && officialBrandMatch(term, ...pluginBrandNames(digest));
      if (!lexical && !brand && (args.isOfficial !== undefined || digest.family !== "claw"))
        continue;
      if (!(await canViewPackage(digest))) continue;
      if (!(await digestMatchesSearchFilters(ctx, digest, { ...args, topic }, readCache))) continue;
      if (!(await isTemplateCatalogPublisherAvailable(ctx, digest, readCache.publishers))) {
        skippedUnavailableTemplate = true;
        continue;
      }
      if (!lexical && !brand) continue;
      const item = await publicItem(digest, featuredAtByPackage.get(String(digest.packageId)));
      const rankTier = item.isOfficial && brand ? (brand === "exact" ? -2 : -1) : lexical?.rankTier;
      if (rankTier === undefined) continue;
      const entry = {
        score: lexical?.score ?? 0,
        rankTier,
        rankingOfficial: plugin ? item.isOfficial : digest.isOfficial,
        package: item,
      };
      const prior = matches.get(digest.packageId);
      if (!prior || comparePackageSearchMatches(entry, prior) < 0)
        matches.set(digest.packageId, entry);
      if (plugin) {
        const fromComposio =
          !explicitComposio &&
          digest.ownerPublisherId &&
          digest.ownerPublisherId ===
            (await (composioPublisher ??= getPublisherByHandle(ctx, "composio")))?._id;
        if (fromComposio) composioNames.add(item.name);
        else if (item.isOfficial) {
          preferAlternatives = true;
          if (brand) foundBrand = true;
        }
      }
    }
  };
  const collectCandidates = async (digests: PackageDigestLike[]) => {
    const fresh = digests.filter((digest) => {
      if (candidates.has(digest.packageId)) return false;
      candidates.set(digest.packageId, digest);
      return true;
    });
    await collectDigestMatches(fresh, queryText);
    if (canonicalQuery) await collectDigestMatches(fresh, canonicalQuery);
  };
  const eligibleMatches = () =>
    [...matches.values()].filter(
      (entry) => !preferAlternatives || !composioNames.has(entry.package.name),
    );
  await collectCandidates(candidateDigests);
  if (
    !foundBrand &&
    !skipDirect &&
    args.isOfficial !== false &&
    (!args.family || args.family === "code-plugin" || args.family === "bundle-plugin")
  ) {
    const brandFamilies = args.family ? [args.family] : pluginFamilies;
    const groups = await Promise.all(
      officialBrandPrefixes(queryText).flatMap((prefix) =>
        brandFamilies.map((family) =>
          ctx.db
            .query("packageSearchDigest")
            .withSearchIndex("search_by_display_name", (q) =>
              q.search("displayName", prefix).eq("softDeletedAt", undefined).eq("family", family),
            )
            .take(8),
        ),
      ),
    );
    await collectCandidates(groups.flat());
  }

  // Demoted exact hits never satisfy the collection quota: the fallback scan
  // must still gather the adopted lexical alternatives they are ranked against
  // (top-1 queries would otherwise return a name squat unchallenged).
  const authoritativeMatchCount = () =>
    eligibleMatches().filter(
      (entry) =>
        !isDemotedExactMatch(entry, packageTrustSignals(entry.package, entry.rankingOfficial)),
    ).length;

  let collectedFamilyRecovery = false;
  const collectFallback = async () => {
    if (
      args.highlightedOnly ||
      (authoritativeMatchCount() >= targetCount && !(composioNames.size > 0 && !preferAlternatives))
    )
      return;
    const requiresWideScan =
      Boolean(args.capabilities?.length) ||
      typeof args.isOfficial === "boolean" ||
      args.family === "claw" ||
      (topic !== undefined && category !== undefined) ||
      args.createdAfter !== undefined;
    const scanLimit = requiresWideScan
      ? Math.floor(MAX_PUBLIC_LIST_FILTER_SCAN_DOCUMENTS / searchFamilies.length)
      : Math.min(MAX_SEARCH_PAGE_SIZE, Math.max(targetCount * 5, 50));
    // Search is a ranked, non-paginated result. A bounded take keeps the full
    // candidate window in one Convex query, including hidden legacy Templates.
    const fallback =
      batchReads.fallback ??
      Promise.all(
        searchFamilies.map(
          async (family) =>
            (await buildSearchDigestQuery(family)
              .order("desc")
              .take(scanLimit)) as PackageDigestLike[],
        ),
      ).then((groups) => groups.flat());
    batchReads.fallback = fallback;
    const fallbackDigests = await fallback;
    await collectCandidates(fallbackDigests);
    if (
      !collectedFamilyRecovery &&
      !args.family &&
      !args.pluginsOnly &&
      (fallbackDigests.some((digest) => digest.family === "claw") || skippedUnavailableTemplate) &&
      authoritativeMatchCount() < targetCount
    ) {
      // Templates may exhaust the shared candidate window without matching the
      // query. Give each family its own bounded recovery window.
      const recoveryGroups = await Promise.all(
        [...STABLE_PACKAGE_FAMILIES, "claw" as const].map(
          async (family) =>
            (await buildSearchDigestQuery(family)
              .order("desc")
              .take(
                family === "claw" ? MAX_PUBLIC_LIST_FILTER_SCAN_DOCUMENTS : scanLimit,
              )) as PackageDigestLike[],
        ),
      );
      collectedFamilyRecovery = true;
      await collectCandidates(recoveryGroups.flat());
    }
  };
  await collectFallback();

  const pluginSearch =
    args.pluginsOnly || args.family === "code-plugin" || args.family === "bundle-plugin";
  const rankedMatches = () =>
    eligibleMatches().sort(
      (a, b) =>
        (pluginSearch ? Number(b.package.isOfficial) - Number(a.package.isOfficial) : 0) ||
        comparePackageSearchMatches(a, b),
    );
  const ranked = rankedMatches();
  const best = ranked[0];
  if (best && best.rankTier < 0 && !queryText.startsWith("@") && !explicitComposio) {
    const label = pluginBrandNames(best.package).find(
      (name) =>
        name && officialBrandMatch(queryText, name) === (best.rankTier === -2 ? "exact" : "typo"),
    );
    const canonical = label && officialBrandKey(label);
    if (canonical && canonical !== queryText) {
      canonicalQuery = canonical;
      await collectDigestMatches(candidates.values(), canonical);
      await collectCandidates(await readDirect(canonical));
      await collectFallback();
      return rankedMatches().slice(0, targetCount);
    }
  }
  return ranked.slice(0, targetCount);
}

export const getPackageByNameInternal = internalQuery({
  args: { name: v.string() },
  handler: async (ctx, args) => {
    return await getPackageByNormalizedName(ctx, normalizePackageName(args.name));
  },
});

export const findPackagePublishResultInternal = internalQuery({
  args: {
    name: v.string(),
    version: v.string(),
    integritySha256: v.string(),
    clawpackSha256: v.optional(v.string()),
    ownerUserId: v.id("users"),
    ownerPublisherId: v.optional(v.id("publishers")),
  },
  handler: async (ctx, args) => {
    const pkg = await getPackageByNormalizedName(ctx, normalizePackageName(args.name));
    if (!pkg) return null;
    if (getPackageOwnerKey(pkg) !== getRequestedPackageOwnerKey(args)) return null;
    const release = await ctx.db
      .query("packageReleases")
      .withIndex("by_package_version", (q) =>
        q.eq("packageId", pkg._id).eq("version", args.version),
      )
      .unique();
    const matchesExactTemplateArtifact =
      pkg.family !== "claw" ||
      (typeof args.clawpackSha256 === "string" && release?.clawpackSha256 === args.clawpackSha256);
    if (
      !isPublishedPackageRelease(release) ||
      release.integritySha256 !== args.integritySha256 ||
      !matchesExactTemplateArtifact
    ) {
      return null;
    }
    return { ok: true as const, packageId: pkg._id, releaseId: release._id };
  },
});

async function buildPackageActivityTrend(ctx: DbReaderCtx, pkg: Doc<"packages">, endDay: number) {
  const safeEndDay = clampActivityTrendEndDay(endDay, Date.now());
  const { startDay, endDay: normalizedEndDay } = getActivityTrendRangeForEndDay(safeEndDay);
  const rows = await ctx.db
    .query("packageDailyStats")
    .withIndex("by_package_day", (q) =>
      q.eq("packageId", pkg._id).gte("day", startDay).lte("day", normalizedEndDay),
    )
    .take(ACTIVITY_TREND_DAYS);

  return buildDailyMetricTrends(rows, normalizedEndDay);
}

export const getActivityTrendForName = query({
  args: { name: v.string(), endDay: v.number() },
  handler: async (ctx, args) => {
    const viewerUserId = await getOptionalViewerUserId(ctx);
    const pkg = await getReadablePackageByName(ctx, args.name, viewerUserId);
    if (!pkg) return null;

    return await buildPackageActivityTrend(ctx, pkg, args.endDay);
  },
});

export const recordPackageDownloadInternal = internalMutation({
  args: { packageId: v.id("packages") },
  handler: async (ctx, args) => {
    await ctx.db.insert("packageStatEvents", {
      packageId: args.packageId,
      kind: "download",
      occurredAt: Date.now(),
      processedAt: undefined,
    });
  },
});

async function bumpDailyPackageStats(
  ctx: MutationCtx,
  params: {
    packageId: Id<"packages">;
    day: number;
    downloads: number;
    installs: number;
    now: number;
  },
) {
  if (params.downloads === 0 && params.installs === 0) return;
  assertRankingMetricWritesAllowed();

  const existing = await ctx.db
    .query("packageDailyStats")
    .withIndex("by_package_day", (q) => q.eq("packageId", params.packageId).eq("day", params.day))
    .unique();

  if (existing) {
    await ctx.db.patch(existing._id, {
      downloads: Math.max(0, existing.downloads + params.downloads),
      installs: Math.max(0, existing.installs + params.installs),
      updatedAt: params.now,
    });
    return;
  }

  await ctx.db.insert("packageDailyStats", {
    packageId: params.packageId,
    day: params.day,
    downloads: Math.max(0, params.downloads),
    installs: Math.max(0, params.installs),
    updatedAt: params.now,
  });
}

type PackageDailyStatsDelta = {
  packageId: Id<"packages">;
  day: number;
  downloads: number;
  installs: number;
};

export const processPackageStatEventsInternal = internalMutation({
  args: { batchSize: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const batchSize = Math.max(
      1,
      Math.min(args.batchSize ?? PACKAGE_STAT_EVENT_BATCH_SIZE, PACKAGE_STAT_EVENT_BATCH_SIZE),
    );
    const now = Date.now();
    const events = await ctx.db
      .query("packageStatEvents")
      .withIndex("by_unprocessed", (q) => q.eq("processedAt", undefined))
      .take(batchSize);

    if (events.length === 0) return { processed: 0, packagesUpdated: 0 };

    const statsByPackage = new Map<Id<"packages">, { downloads: number; installs: number }>();
    const dailyStatsByPackageDay = new Map<string, PackageDailyStatsDelta>();
    const dailyStatsByPackage = new Map<Id<"packages">, PackageDailyStatsDelta[]>();
    for (const event of events) {
      const stats = statsByPackage.get(event.packageId) ?? { downloads: 0, installs: 0 };
      const day = toDayKey(event.occurredAt);
      const dailyKey = `${event.packageId}:${day}`;
      let dailyStats = dailyStatsByPackageDay.get(dailyKey);
      if (!dailyStats) {
        dailyStats = {
          packageId: event.packageId,
          day,
          downloads: 0,
          installs: 0,
        };
        dailyStatsByPackageDay.set(dailyKey, dailyStats);
        const packageDailyStats = dailyStatsByPackage.get(event.packageId);
        if (packageDailyStats) {
          packageDailyStats.push(dailyStats);
        } else {
          dailyStatsByPackage.set(event.packageId, [dailyStats]);
        }
      }
      if (event.kind === "install") {
        stats.installs += 1;
        dailyStats.installs += 1;
      } else if (event.kind === "install_clear") {
        stats.installs -= 1;
        dailyStats.installs -= 1;
      } else {
        stats.downloads += 1;
        dailyStats.downloads += 1;
      }
      statsByPackage.set(event.packageId, stats);
    }

    let packagesUpdated = 0;
    for (const [packageId, stats] of statsByPackage) {
      const pkg = await ctx.db.get(packageId);
      if (!pkg) continue;
      for (const dailyStats of dailyStatsByPackage.get(packageId) ?? []) {
        await bumpDailyPackageStats(ctx, { ...dailyStats, now });
      }
      // Keep historical daily events on the original package; only the all-time
      // credit moves. Record later downloads too so undo preserves both ledgers.
      let creditedDownloads = pkg.creditedDownloads;
      let localDownloads = stats.downloads;
      if (pkg.consolidatedInto && stats.downloads) {
        const target = await ctx.db.get(pkg.consolidatedInto);
        // A removed or reassigned target must never stall the global event queue.
        if (
          target?.pluginConsolidation?.sources.includes(pkg._id) &&
          target.ownerPublisherId === pkg.ownerPublisherId &&
          target.softDeletedAt === undefined
        ) {
          await ctx.db.patch(
            target._id,
            downloadPatch(target, target.stats.downloads + stats.downloads, now),
          );
          creditedDownloads = (creditedDownloads ?? 0) + stats.downloads;
          localDownloads = 0;
        }
      }
      const nextStats = {
        downloads: (pkg.stats?.downloads ?? 0) + localDownloads,
        installs: Math.max(0, (pkg.stats?.installs ?? 0) + stats.installs),
        stars: pkg.stats?.stars ?? 0,
        versions: pkg.stats?.versions ?? 0,
      };
      await ctx.db.patch(pkg._id, {
        stats: nextStats,
        ...(creditedDownloads !== undefined ? { creditedDownloads } : {}),
        ...computePackageRecommendationPatch(nextStats, {
          createdAt: pkg.createdAt ?? pkg._creationTime,
          updatedAt: pkg.updatedAt,
          now,
        }),
      });
      packagesUpdated += 1;
    }

    for (const event of events) {
      await ctx.db.patch(event._id, { processedAt: now });
    }

    if (events.length === batchSize) {
      await ctx.scheduler.runAfter(0, internal.packages.processPackageStatEventsInternal, {
        batchSize,
      });
    }

    return { processed: events.length, packagesUpdated };
  },
});

export const pruneProcessedPackageStatEventBatchInternal = internalMutation({
  args: {
    cutoffProcessedAt: v.number(),
    dryRun: v.boolean(),
    batchSize: v.optional(v.number()),
    confirmationToken: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<ProcessedPackageStatEventPruneBatchResult> => {
    if (
      !args.dryRun &&
      args.confirmationToken !== PROCESSED_PACKAGE_STAT_EVENT_PRUNE_CONFIRMATION_TOKEN
    ) {
      throw new Error(
        `Apply requires confirmationToken=${PROCESSED_PACKAGE_STAT_EVENT_PRUNE_CONFIRMATION_TOKEN}`,
      );
    }

    const batchSize = normalizeProcessedPackageStatEventPruneBatchSize(args.batchSize);
    const events = await ctx.db
      .query("packageStatEvents")
      .withIndex("by_unprocessed", (q) =>
        q.gt("processedAt", 0).lt("processedAt", args.cutoffProcessedAt),
      )
      .take(batchSize);

    if (!args.dryRun) {
      for (const event of events) {
        await ctx.db.delete(event._id);
      }
    }

    return {
      cutoffProcessedAt: args.cutoffProcessedAt,
      dryRun: args.dryRun,
      matched: events.length,
      deleted: args.dryRun ? 0 : events.length,
      hasMore: events.length === batchSize,
    };
  },
});

export const pruneProcessedPackageStatEventsInternal: ReturnType<typeof internalAction> =
  internalAction({
    args: {
      dryRun: v.optional(v.boolean()),
      retentionDays: v.optional(v.number()),
      batchSize: v.optional(v.number()),
      maxBatches: v.optional(v.number()),
      confirmationToken: v.optional(v.string()),
    },
    handler: async (ctx, args): Promise<ProcessedPackageStatEventPruneResult> => {
      const dryRun = args.dryRun ?? false;
      const retentionDays = normalizeProcessedPackageStatEventRetentionDays(args.retentionDays);
      const batchSize = normalizeProcessedPackageStatEventPruneBatchSize(args.batchSize);
      const maxBatches = normalizeProcessedPackageStatEventPruneMaxBatches(args.maxBatches);
      const cutoffProcessedAt = Date.now() - retentionDays * 24 * 60 * 60 * 1_000;

      let batches = 0;
      let matched = 0;
      let deleted = 0;
      let hasMore = false;
      let stoppedReason: "empty" | "max_batches" = "empty";
      const batchLimit = dryRun ? 1 : maxBatches;

      for (let index = 0; index < batchLimit; index += 1) {
        const batch = (await ctx.runMutation(
          internal.packages.pruneProcessedPackageStatEventBatchInternal,
          {
            cutoffProcessedAt,
            dryRun,
            batchSize,
            confirmationToken: args.confirmationToken,
          },
        )) as ProcessedPackageStatEventPruneBatchResult;

        batches += 1;
        matched += batch.matched;
        deleted += batch.deleted;
        hasMore = batch.hasMore;

        if (!batch.hasMore) {
          stoppedReason = "empty";
          break;
        }

        stoppedReason = "max_batches";
      }

      if (!dryRun && hasMore && stoppedReason === "max_batches") {
        await ctx.scheduler.runAfter(0, internal.packages.pruneProcessedPackageStatEventsInternal, {
          dryRun,
          retentionDays,
          batchSize,
          maxBatches,
          confirmationToken: args.confirmationToken,
        });
      }

      return {
        cutoffProcessedAt,
        retentionDays,
        dryRun,
        batches,
        matched,
        deleted,
        stoppedReason,
        scheduledContinuation: !dryRun && hasMore && stoppedReason === "max_batches",
      };
    },
  });

export const getTrustedPublisherByPackageIdInternal = internalQuery({
  args: { packageId: v.id("packages") },
  handler: async (ctx, args) => {
    return await getPackageTrustedPublisherByPackageId(ctx, args.packageId);
  },
});

export const setTrustedPublisherForUserInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    packageName: v.string(),
    repository: v.string(),
    repositoryId: v.string(),
    repositoryOwner: v.string(),
    repositoryOwnerId: v.string(),
    workflowFilename: v.string(),
    environment: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const pkg = await getPackageByNormalizedName(ctx, normalizePackageName(args.packageName));
    if (!pkg) throw new ConvexError("Package not found");
    if (pkg.family === "skill") {
      throw new ConvexError(
        "Trusted publishers are only supported for code-plugin and bundle-plugin packages",
      );
    }
    await requireTrustedPublisherEditor(ctx, pkg, args.actorUserId);

    const workflowFilename = normalizeWorkflowFilenameOrThrow(args.workflowFilename);
    const environment = args.environment?.trim() || undefined;

    const existing = await getPackageTrustedPublisherByPackageId(ctx, pkg._id);
    const now = Date.now();
    const patch = {
      provider: "github-actions" as const,
      repository: args.repository,
      repositoryId: args.repositoryId,
      repositoryOwner: args.repositoryOwner,
      repositoryOwnerId: args.repositoryOwnerId,
      workflowFilename,
      environment,
      updatedByUserId: args.actorUserId,
      updatedAt: now,
    };
    if (existing) {
      await ctx.db.patch(existing._id, patch);
    } else {
      await ctx.db.insert("packageTrustedPublishers", {
        packageId: pkg._id,
        createdByUserId: args.actorUserId,
        createdAt: now,
        ...patch,
      });
    }

    await ctx.db.insert("auditLogs", {
      actorUserId: args.actorUserId,
      action: "package.trusted_publisher.set",
      targetType: "package",
      targetId: pkg._id,
      metadata: {
        provider: "github-actions",
        repository: args.repository,
        repositoryId: args.repositoryId,
        repositoryOwner: args.repositoryOwner,
        repositoryOwnerId: args.repositoryOwnerId,
        workflowFilename,
        ...(environment ? { environment } : {}),
      },
      createdAt: now,
    });

    return await getPackageTrustedPublisherByPackageId(ctx, pkg._id);
  },
});

export const deleteTrustedPublisherForUserInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    packageName: v.string(),
  },
  handler: async (ctx, args) => {
    const pkg = await getPackageByNormalizedName(ctx, normalizePackageName(args.packageName));
    if (!pkg) throw new ConvexError("Package not found");
    await requireTrustedPublisherEditor(ctx, pkg, args.actorUserId);

    const existing = await getPackageTrustedPublisherByPackageId(ctx, pkg._id);
    if (!existing) return { deleted: false as const };
    await ctx.db.delete(existing._id);

    await ctx.db.insert("auditLogs", {
      actorUserId: args.actorUserId,
      action: "package.trusted_publisher.delete",
      targetType: "package",
      targetId: pkg._id,
      metadata: {
        provider: existing.provider,
        repository: existing.repository,
        repositoryId: existing.repositoryId,
        repositoryOwner: existing.repositoryOwner,
        repositoryOwnerId: existing.repositoryOwnerId,
        workflowFilename: existing.workflowFilename,
        environment: existing.environment,
      },
      createdAt: Date.now(),
    });
    return { deleted: true as const };
  },
});

export const insertAuditLogInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    action: v.string(),
    targetType: v.string(),
    targetId: v.string(),
    metadata: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert("auditLogs", {
      actorUserId: args.actorUserId,
      action: args.action,
      targetType: args.targetType,
      targetId: args.targetId,
      metadata: args.metadata,
      createdAt: Date.now(),
    });
  },
});

async function softDeletePackageDoc(
  ctx: Pick<MutationCtx, "db">,
  pkg: Doc<"packages">,
  params: {
    actorUserId: Id<"users">;
    actorRole?: Doc<"users">["role"];
    deletedAt?: number;
    reason?: PackageSoftDeletedReason;
    source: "cli" | "dashboard";
  },
) {
  const now = params.deletedAt ?? Date.now();
  if (pkg.softDeletedAt) {
    if (params.actorRole === "admin" || params.actorRole === "moderator") {
      const packagePatch: Partial<Doc<"packages">> = {
        softDeletedBy: params.actorUserId,
        softDeletedByRole: params.actorRole,
        updatedAt: now,
      };
      if (pkg.softDeletedReason === "user.banned" && params.reason !== "user.banned") {
        packagePatch.softDeletedAt = now;
        packagePatch.softDeletedReason = params.reason;
      }

      await ctx.db.patch(pkg._id, packagePatch);
    }
    return {
      ok: true as const,
      packageId: pkg._id,
      releaseCount: 0,
      alreadyDeleted: true as const,
    };
  }

  const releases = await ctx.db
    .query("packageReleases")
    .withIndex("by_package", (q) => q.eq("packageId", pkg._id))
    .collect();
  const deletedReleaseIds = releases
    .filter((release) => !release.softDeletedAt)
    .map((release) => release._id);
  const packagePatch: Partial<Doc<"packages">> = {
    softDeletedAt: now,
    softDeletedReason: params.reason,
    softDeletedBy: params.actorUserId,
    softDeletedByRole: params.actorRole ?? "user",
    updatedAt: now,
  };

  await ctx.db.patch(pkg._id, packagePatch);

  for (const releaseId of deletedReleaseIds) {
    await ctx.db.patch(releaseId, { softDeletedAt: now });
  }
  await ctx.db.insert("auditLogs", {
    actorUserId: params.actorUserId,
    action: "package.delete",
    targetType: "package",
    targetId: pkg._id,
    metadata: {
      name: pkg.name,
      normalizedName: pkg.normalizedName,
      ownerUserId: pkg.ownerUserId,
      ownerPublisherId: pkg.ownerPublisherId,
      actorRole: params.actorRole ?? "user",
      softDeletedReason: params.reason ?? null,
      releaseCount: deletedReleaseIds.length,
      releaseIds: deletedReleaseIds,
      source: params.source,
    },
    createdAt: now,
  });

  return {
    ok: true as const,
    packageId: pkg._id,
    releaseCount: deletedReleaseIds.length,
    alreadyDeleted: false as const,
  };
}

async function deletePackageModerationEventsForReport(
  ctx: Pick<MutationCtx, "db">,
  reportId: Id<"packageReports">,
) {
  const logs = await ctx.db
    .query("packageModerationEventLogs")
    .withIndex("by_report_createdAt", (q) => q.eq("reportId", reportId))
    .collect();
  for (const log of logs) await ctx.db.delete(log._id);
}

async function deletePackageModerationEventsForAppeal(
  ctx: Pick<MutationCtx, "db">,
  appealId: Id<"packageAppeals">,
) {
  const logs = await ctx.db
    .query("packageModerationEventLogs")
    .withIndex("by_appeal_createdAt", (q) => q.eq("appealId", appealId))
    .collect();
  for (const log of logs) await ctx.db.delete(log._id);
}

async function hardDeletePackageDoc(
  ctx: Pick<MutationCtx, "db">,
  pkg: Doc<"packages">,
  params: {
    actorUserId: Id<"users">;
    deletedAt: number;
    source: "admin" | "account.delete" | "publisher.delete";
    reason?: string;
  },
) {
  if (params.source === "admin" && (pkg.consolidatedInto || pkg.pluginConsolidation))
    throw new ConvexError("Review the plugin consolidation before purging this listing");
  const releases = await ctx.db
    .query("packageReleases")
    .withIndex("by_package", (q) => q.eq("packageId", pkg._id))
    .collect();
  for (const release of releases) {
    const jobs = await ctx.db
      .query("securityScanJobs")
      .withIndex("by_package_release", (q) => q.eq("packageReleaseId", release._id))
      .collect();
    for (const job of jobs) await ctx.db.delete(job._id);
  }

  const reports = await ctx.db
    .query("packageReports")
    .withIndex("by_package", (q) => q.eq("packageId", pkg._id))
    .collect();
  for (const report of reports) {
    await deletePackageModerationEventsForReport(ctx, report._id);
    await ctx.db.delete(report._id);
  }

  const appeals = await ctx.db
    .query("packageAppeals")
    .withIndex("by_package", (q) => q.eq("packageId", pkg._id))
    .collect();
  for (const appeal of appeals) {
    await deletePackageModerationEventsForAppeal(ctx, appeal._id);
    await ctx.db.delete(appeal._id);
  }

  const badges = await ctx.db
    .query("packageBadges")
    .withIndex("by_package", (q) => q.eq("packageId", pkg._id))
    .collect();
  for (const badge of badges) await ctx.db.delete(badge._id);

  const trustedPublishers = await ctx.db
    .query("packageTrustedPublishers")
    .withIndex("by_package", (q) => q.eq("packageId", pkg._id))
    .collect();
  for (const trustedPublisher of trustedPublishers) await ctx.db.delete(trustedPublisher._id);

  const tokens = await ctx.db
    .query("packagePublishTokens")
    .withIndex("by_package", (q) => q.eq("packageId", pkg._id))
    .collect();
  for (const token of tokens) {
    const tickets = await ctx.db
      .query("packagePublishUploadTickets")
      .withIndex("by_publish_token", (q) => q.eq("publishTokenId", token._id))
      .collect();
    for (const ticket of tickets) await ctx.db.delete(ticket._id);
    await ctx.db.delete(token._id);
  }

  const statEvents = await ctx.db
    .query("packageStatEvents")
    .withIndex("by_package", (q) => q.eq("packageId", pkg._id))
    .collect();
  for (const statEvent of statEvents) await ctx.db.delete(statEvent._id);

  const dailyStats = await ctx.db
    .query("packageDailyStats")
    .withIndex("by_package_day", (q) => q.eq("packageId", pkg._id))
    .collect();
  for (const dailyStat of dailyStats) await ctx.db.delete(dailyStat._id);

  const sdkUsageRows = await ctx.db
    .query("packageSdkUsage")
    .withIndex("by_packageId_and_key", (q) => q.eq("packageId", pkg._id))
    .take(MAX_SDK_USAGE_ENTRIES);
  for (const row of sdkUsageRows) await ctx.db.delete(row._id);
  for (const release of releases) await ctx.db.delete(release._id);
  await ctx.db.delete(pkg._id);
  await ctx.db.insert("auditLogs", {
    actorUserId: params.actorUserId,
    action: "package.hard_delete",
    targetType: "package",
    targetId: pkg._id,
    metadata: {
      name: pkg.name,
      normalizedName: pkg.normalizedName,
      ownerUserId: pkg.ownerUserId,
      ownerPublisherId: pkg.ownerPublisherId,
      source: params.source,
      reason: params.reason,
      releases: releases.length,
      reports: reports.length,
      appeals: appeals.length,
      publishTokens: tokens.length,
    },
    createdAt: params.deletedAt,
  });

  return {
    ok: true as const,
    packageId: pkg._id,
    releaseCount: releases.length,
    revokedTokenCount: tokens.length,
  };
}

export const hardDeletePackageInternal = internalMutation({
  args: {
    packageId: v.id("packages"),
    actorUserId: v.id("users"),
    deletedAt: v.number(),
    source: hardDeletePackageSourceValidator,
  },
  handler: async (ctx, args) => {
    const pkg = await ctx.db.get(args.packageId);
    if (!pkg) return { ok: true as const, deleted: false as const };
    const result = await hardDeletePackageDoc(ctx, pkg, {
      actorUserId: args.actorUserId,
      deletedAt: args.deletedAt,
      source: args.source,
    });
    return { ...result, deleted: true as const };
  },
});

export const hardDeleteForAdminInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    name: v.string(),
    ownerHandle: v.string(),
    reason: v.string(),
    dryRun: v.optional(v.boolean()),
    confirmationToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertAdmin(actor);

    const name = normalizePackageName(args.name);
    const ownerHandle = normalizePublisherHandle(args.ownerHandle);
    const reason = args.reason.trim();
    if (!name) throw new ConvexError("Package name required");
    if (!ownerHandle) throw new ConvexError("Owner handle required");
    if (!reason) throw new ConvexError("Reason is required");
    if (reason.length > 500) throw new ConvexError("Reason too long (max 500 chars)");

    const pkg = await getPackageByNormalizedName(ctx, name);
    if (!pkg) throw new ConvexError("Package not found");
    if (!pkg.softDeletedAt) throw new ConvexError("Package must be soft-deleted first");
    const owner = await getOwnerPublisher(ctx, {
      ownerPublisherId: pkg.ownerPublisherId,
      ownerUserId: pkg.ownerUserId,
    });
    if (normalizePublisherHandle(owner?.handle) !== ownerHandle) {
      throw new ConvexError("Package owner does not match --owner");
    }

    const confirmationToken = `hard-delete-package:@${ownerHandle}/${pkg.normalizedName}:${pkg._id}`;
    const baseResult = {
      ok: true as const,
      packageId: pkg._id,
      name: pkg.normalizedName,
      ownerHandle,
      displayName: pkg.displayName,
      runtimeId: pkg.runtimeId ?? null,
      confirmationToken,
    };
    if (args.dryRun !== false) return { ...baseResult, dryRun: true, deleted: false };
    if (args.confirmationToken !== confirmationToken) {
      throw new ConvexError(`Confirmation token must be "${confirmationToken}"`);
    }

    const now = Date.now();
    await ctx.db.insert("auditLogs", {
      actorUserId: args.actorUserId,
      action: "package.hard_delete.requested",
      targetType: "package",
      targetId: pkg._id,
      metadata: {
        name: pkg.normalizedName,
        ownerHandle,
        reason,
        source: "clawhub-admin",
      },
      createdAt: now,
    });
    await hardDeletePackageDoc(ctx, pkg, {
      actorUserId: args.actorUserId,
      deletedAt: now,
      source: "admin",
      reason,
    });
    return { ...baseResult, dryRun: false, deleted: true };
  },
});

export function getPreferredRestoredPackageRelease(
  family: Doc<"packages">["family"],
  releases: Doc<"packageReleases">[],
) {
  return releases.reduce<Doc<"packageReleases"> | null>((best, release) => {
    if (!isPublishedPackageRelease(release)) return best;
    if (!best || comparePackageReleaseOrder(family, best, release) < 0) return release;
    return best;
  }, null);
}

function getPreservedRestoredPackageRelease(
  pkg: Doc<"packages">,
  releases: Doc<"packageReleases">[],
) {
  const byId = new Map(
    releases
      .filter((release) => isPublishedPackageRelease(release))
      .map((release) => [release._id, release]),
  );
  return (
    byId.get(pkg.tags.latest) ??
    (pkg.latestReleaseId ? byId.get(pkg.latestReleaseId) : null) ??
    null
  );
}

export function rebuildPackageTagsFromActiveReleases(releases: Doc<"packageReleases">[]) {
  const tags: Doc<"packages">["tags"] = {};
  for (const release of releases) {
    if (release.softDeletedAt) continue;
    if (!isPublishedPackageRelease(release)) continue;
    for (const tag of release.distTags ?? []) {
      tags[tag] = release._id;
    }
  }
  return tags;
}

function packageLatestSummaryFromRelease(release: Doc<"packageReleases"> | null) {
  return release
    ? {
        version: release.version,
        createdAt: release.createdAt,
        changelog: release.changelog,
        icon: release.icon,
        ...packageThemePreviewFields(release.pluginManifestSummary),
        compatibility: release.compatibility,
        verification: release.verification,
        artifact: packageArtifactSummary(release),
      }
    : undefined;
}

function packageRuntimeIdFromRelease(release: Doc<"packageReleases"> | null) {
  return release?.runtimeId;
}

function packageSourceRepoFromRelease(release: Doc<"packageReleases"> | null) {
  return release?.sourceRepo ?? release?.verification?.sourceRepo;
}

async function restorePackageDoc(
  ctx: Pick<MutationCtx, "db">,
  pkg: Doc<"packages">,
  params: {
    actorUserId?: Id<"users">;
    actorRole?: Doc<"users">["role"];
    allowBanRestore?: boolean;
    releaseSoftDeletedAt?: number;
    source: "cli" | "dashboard" | "service";
  },
) {
  if (!pkg.softDeletedAt) {
    return {
      ok: true as const,
      packageId: pkg._id,
      releaseCount: 0,
      alreadyRestored: true as const,
    };
  }

  const now = Date.now();
  const actorRole = params.actorRole ?? "user";
  const isPrivilegedActor = actorRole === "admin" || actorRole === "moderator";
  const isDirectlyRestorableDelete = pkg.softDeletedReason === undefined;
  const isPrivilegedRestorableDelete = isPrivilegedActor && isDirectlyRestorableDelete;
  const isUserRestorableDelete = pkg.softDeletedByRole === "user" && isDirectlyRestorableDelete;
  const isUnbanBatchRestore =
    params.allowBanRestore === true && pkg.softDeletedReason === "user.banned";
  if (!isPrivilegedRestorableDelete && !isUserRestorableDelete && !isUnbanBatchRestore) {
    throw new ConvexError(
      "Forbidden: This package was hidden by moderation and cannot be restored by the owner. Please contact a moderator.",
    );
  }

  await assertOfficialPluginIdAvailable(ctx, pkg);
  if (pkg.family === "code-plugin") await assertPackageRuntimeIdAvailable(ctx, pkg);

  const releases = await ctx.db
    .query("packageReleases")
    .withIndex("by_package", (q) => q.eq("packageId", pkg._id))
    .collect();
  let releaseCount = 0;
  const restoredReleaseIds: Array<Id<"packageReleases">> = [];
  const activeReleases: Doc<"packageReleases">[] = [];
  for (const release of releases) {
    if (release.ownerDeletedAt !== undefined) continue;
    if (release.softDeletedAt) {
      if (
        params.releaseSoftDeletedAt !== undefined &&
        release.softDeletedAt !== params.releaseSoftDeletedAt
      ) {
        continue;
      }
      const restoredRelease = { ...release, softDeletedAt: undefined };
      await ctx.db.patch(release._id, { softDeletedAt: undefined });
      releaseCount += 1;
      restoredReleaseIds.push(release._id);
      activeReleases.push(restoredRelease);
    } else {
      activeReleases.push(release);
    }
  }

  const nextLatest =
    getPreservedRestoredPackageRelease(pkg, activeReleases) ??
    getPreferredRestoredPackageRelease(pkg.family, activeReleases);
  const nextTags = rebuildPackageTagsFromActiveReleases(activeReleases);
  if (nextLatest) {
    nextTags.latest = nextLatest._id;
    if (!(nextLatest.distTags ?? []).includes("latest")) {
      await ctx.db.patch(nextLatest._id, {
        distTags: [...(nextLatest.distTags ?? []), "latest"],
      });
    }
  } else {
    delete nextTags.latest;
  }

  const packagePatch: Partial<Doc<"packages">> = {
    softDeletedAt: undefined,
    softDeletedReason: undefined,
    softDeletedBy: undefined,
    softDeletedByRole: undefined,
    tags: nextTags,
    latestReleaseId: nextLatest?._id,
    ...(pkg.family === "code-plugin" || pkg.family === "bundle-plugin"
      ? { categories: nextLatest?.pluginManifestSummary?.categories }
      : {}),
    latestVersionSummary: nextLatest
      ? {
          version: nextLatest.version,
          createdAt: nextLatest.createdAt,
          changelog: nextLatest.changelog,
          icon: nextLatest.icon,
          ...packageThemePreviewFields(nextLatest.pluginManifestSummary),
          compatibility: nextLatest.compatibility,
          verification: nextLatest.verification,
          artifact: packageArtifactSummary(nextLatest),
        }
      : undefined,
    summary: nextLatest?.summary,
    icon: nextLatest?.icon,
    compatibility: nextLatest?.compatibility,
    verification: nextLatest?.verification,
    scanStatus: nextLatest ? resolvePackageReleaseScanStatus(nextLatest) : pkg.scanStatus,
    updatedAt: now,
  };
  // The package trigger projects this exact survivor into both category/search indexes.
  await ctx.db.patch(pkg._id, packagePatch);
  await ctx.db.insert("auditLogs", {
    ...(params.actorUserId ? { actorUserId: params.actorUserId } : {}),
    action: "package.undelete",
    targetType: "package",
    targetId: pkg._id,
    metadata: {
      name: pkg.name,
      normalizedName: pkg.normalizedName,
      ownerUserId: pkg.ownerUserId,
      ownerPublisherId: pkg.ownerPublisherId,
      deletedBy: pkg.softDeletedBy,
      deletedByRole: pkg.softDeletedByRole,
      releaseCount,
      releaseIds: restoredReleaseIds,
      source: params.source,
    },
    createdAt: now,
  });

  return {
    ok: true as const,
    packageId: pkg._id,
    releaseCount,
    alreadyRestored: false as const,
  };
}

async function revokePackagePublishTokensForPackage(
  ctx: Pick<MutationCtx, "db" | "scheduler">,
  packageId: Id<"packages">,
  revokedAt: number,
) {
  const tokens = await ctx.db
    .query("packagePublishTokens")
    .withIndex("by_package_revoked_created", (q) =>
      q.eq("packageId", packageId).eq("revokedAt", undefined).lte("createdAt", revokedAt),
    )
    .order("desc")
    .take(PACKAGE_PUBLISH_TOKEN_REVOKE_BATCH_SIZE + 1);
  let revokedCount = 0;
  for (const token of tokens.slice(0, PACKAGE_PUBLISH_TOKEN_REVOKE_BATCH_SIZE)) {
    await ctx.db.patch(token._id, { revokedAt });
    revokedCount += 1;
  }
  const scheduled = tokens.length > PACKAGE_PUBLISH_TOKEN_REVOKE_BATCH_SIZE;
  if (scheduled) {
    void ctx.scheduler.runAfter(
      0,
      internal.packages.revokePackagePublishTokensForPackageBatchInternal,
      { packageId, revokedAt },
    );
  }
  return { revokedCount, scheduled };
}

async function isPackageOwnedByPersonalUser(
  ctx: Pick<MutationCtx, "db">,
  pkg: Pick<Doc<"packages">, "ownerPublisherId">,
  owner: Doc<"users">,
) {
  if (!pkg.ownerPublisherId) return true;
  if (owner.personalPublisherId && pkg.ownerPublisherId === owner.personalPublisherId) {
    return true;
  }
  const ownerPublisher = await ctx.db.get(pkg.ownerPublisherId);
  return ownerPublisher?.kind === "user" && ownerPublisher.linkedUserId === owner._id;
}

async function getOwnedPackagePersonalPublisherId(
  ctx: Pick<MutationCtx, "db">,
  owner: Pick<Doc<"users">, "_id" | "personalPublisherId">,
) {
  if (owner.personalPublisherId) return owner.personalPublisherId;
  const linkedPublisher = await getPersonalPublisherForUser(ctx, owner._id);
  if (
    linkedPublisher?.kind === "user" &&
    !linkedPublisher.deletedAt &&
    !linkedPublisher.deactivatedAt
  ) {
    return linkedPublisher._id;
  }
  return undefined;
}

function getOwnedPackageScanScope(args: { scope?: OwnedPackageScanScope }) {
  return args.scope ?? "ownerUserId";
}

function shouldSkipOwnedPackageScanRow(
  pkg: Pick<Doc<"packages">, "ownerUserId">,
  args: { ownerUserId: Id<"users">; scope?: OwnedPackageScanScope },
) {
  return (
    getOwnedPackageScanScope(args) === "personalPublisher" && pkg.ownerUserId === args.ownerUserId
  );
}

function scheduleNextOwnedPackageScanBatch(
  ctx: Pick<MutationCtx, "scheduler">,
  fn: unknown,
  args: { ownerUserId: Id<"users">; cursor?: string; scope?: OwnedPackageScanScope } & Record<
    string,
    unknown
  >,
  personalPublisherId: Id<"publishers"> | undefined,
  isDone: boolean,
  continueCursor: string | null,
) {
  if (!isDone) {
    void ctx.scheduler.runAfter(
      0,
      fn as never,
      {
        ...args,
        cursor: continueCursor ?? undefined,
      } as never,
    );
    return true;
  }
  if (getOwnedPackageScanScope(args) === "ownerUserId" && personalPublisherId) {
    void ctx.scheduler.runAfter(
      0,
      fn as never,
      {
        ...args,
        scope: "personalPublisher",
        cursor: undefined,
      } as never,
    );
    return true;
  }
  return false;
}

export const revokePackagePublishTokensForPackageBatchInternal = internalMutation({
  args: {
    packageId: v.id("packages"),
    revokedAt: v.number(),
  },
  handler: async (ctx, args) => {
    const result = await revokePackagePublishTokensForPackage(ctx, args.packageId, args.revokedAt);
    return { ok: true as const, ...result };
  },
});

export const applyBanToOwnedPackagesBatchInternal = internalMutation({
  args: {
    ownerUserId: v.id("users"),
    bannedAt: v.number(),
    deletedBy: v.id("users"),
    deletedByRole: v.union(v.literal("admin"), v.literal("moderator"), v.literal("user")),
    cursor: v.optional(v.string()),
    scope: ownedPackageScanScopeValidator,
  },
  handler: async (ctx, args) => {
    const owner = await ctx.db.get(args.ownerUserId);
    const scope = getOwnedPackageScanScope(args);
    const isInitialOwnerUserIdBatch = !args.cursor && scope === "ownerUserId";
    const ownerMatchesCurrentBan = owner?.deletedAt === args.bannedAt;
    if (!owner || owner.deactivatedAt || (!isInitialOwnerUserIdBatch && !ownerMatchesCurrentBan)) {
      return {
        ok: true as const,
        deletedCount: 0,
        revokedTokenCount: 0,
        scheduled: false,
        stale: true as const,
      };
    }

    const personalPublisherId = await getOwnedPackagePersonalPublisherId(ctx, owner);
    const packageQuery =
      scope === "personalPublisher" && personalPublisherId
        ? ctx.db
            .query("packages")
            .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", personalPublisherId))
        : ctx.db
            .query("packages")
            .withIndex("by_owner", (q) => q.eq("ownerUserId", args.ownerUserId));
    const { page, isDone, continueCursor } = await packageQuery.order("desc").paginate({
      cursor: args.cursor ?? null,
      numItems: BAN_USER_PACKAGES_BATCH_SIZE,
    });

    let deletedCount = 0;
    let revokedTokenCount = 0;
    for (const pkg of page) {
      if (shouldSkipOwnedPackageScanRow(pkg, args)) continue;
      if (!(await isPackageOwnedByPersonalUser(ctx, pkg, owner))) continue;
      const revokeResult = await revokePackagePublishTokensForPackage(ctx, pkg._id, args.bannedAt);
      revokedTokenCount += revokeResult.revokedCount;
      if (pkg.softDeletedAt) {
        if (pkg.softDeletedReason === "user.banned" && pkg.softDeletedAt !== args.bannedAt) {
          const previousBanHiddenAt = pkg.softDeletedAt;
          const releases = await ctx.db
            .query("packageReleases")
            .withIndex("by_package", (q) => q.eq("packageId", pkg._id))
            .collect();
          for (const release of releases) {
            if (release.softDeletedAt === previousBanHiddenAt) {
              await ctx.db.patch(release._id, { softDeletedAt: args.bannedAt });
            }
          }
          const packagePatch: Partial<Doc<"packages">> = {
            softDeletedAt: args.bannedAt,
            softDeletedBy: args.deletedBy,
            softDeletedByRole: args.deletedByRole,
            updatedAt: args.bannedAt,
          };

          await ctx.db.patch(pkg._id, packagePatch);
        }
        continue;
      }

      await softDeletePackageDoc(ctx, pkg, {
        actorUserId: args.deletedBy,
        actorRole: args.deletedByRole,
        deletedAt: args.bannedAt,
        reason: "user.banned",
        source: "dashboard",
      });
      deletedCount += 1;
    }

    const scheduled = scheduleNextOwnedPackageScanBatch(
      ctx,
      internal.packages.applyBanToOwnedPackagesBatchInternal,
      args,
      personalPublisherId,
      isDone,
      continueCursor,
    );

    return { ok: true as const, deletedCount, revokedTokenCount, scheduled };
  },
});

export const restoreOwnedPackagesForUnbanBatchInternal = internalMutation({
  args: {
    actorUserId: v.optional(v.id("users")),
    ownerUserId: v.id("users"),
    bannedAt: v.number(),
    cursor: v.optional(v.string()),
    scope: ownedPackageScanScopeValidator,
  },
  handler: async (ctx, args) => {
    const actor = args.actorUserId ? await ctx.db.get(args.actorUserId) : null;
    if (args.actorUserId && (!actor || actor.deletedAt || actor.deactivatedAt)) {
      throw new ConvexError("Unauthorized");
    }
    const owner = await ctx.db.get(args.ownerUserId);
    if (!owner || owner.deletedAt || owner.deactivatedAt) {
      return { ok: true as const, restoredCount: 0, scheduled: false, stale: true as const };
    }

    const scope = getOwnedPackageScanScope(args);
    const personalPublisherId = await getOwnedPackagePersonalPublisherId(ctx, owner);
    const packageQuery =
      scope === "personalPublisher" && personalPublisherId
        ? ctx.db
            .query("packages")
            .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", personalPublisherId))
        : ctx.db
            .query("packages")
            .withIndex("by_owner", (q) => q.eq("ownerUserId", args.ownerUserId));
    const { page, isDone, continueCursor } = await packageQuery.order("desc").paginate({
      cursor: args.cursor ?? null,
      numItems: BAN_USER_PACKAGES_BATCH_SIZE,
    });

    let restoredCount = 0;
    for (const pkg of page) {
      if (shouldSkipOwnedPackageScanRow(pkg, args)) continue;
      if (!(await isPackageOwnedByPersonalUser(ctx, pkg, owner))) continue;
      if (
        !pkg.softDeletedAt ||
        pkg.softDeletedAt !== args.bannedAt ||
        pkg.softDeletedReason !== "user.banned"
      ) {
        continue;
      }

      await restorePackageDoc(ctx, pkg, {
        actorUserId: actor?._id,
        actorRole: actor?.role,
        allowBanRestore: true,
        releaseSoftDeletedAt: args.bannedAt,
        source: actor ? "dashboard" : "service",
      });
      restoredCount += 1;
    }

    const scheduled = scheduleNextOwnedPackageScanBatch(
      ctx,
      internal.packages.restoreOwnedPackagesForUnbanBatchInternal,
      args,
      personalPublisherId,
      isDone,
      continueCursor,
    );

    return { ok: true as const, restoredCount, scheduled };
  },
});

export const applyAccountDeletionToOwnedPackagesBatchInternal = internalMutation({
  args: {
    ownerUserId: v.id("users"),
    deletedAt: v.number(),
    cursor: v.optional(v.string()),
    scope: ownedPackageScanScopeValidator,
  },
  handler: async (ctx, args) => {
    const owner = await ctx.db.get(args.ownerUserId);
    if (!owner) {
      return {
        ok: true as const,
        deletedCount: 0,
        revokedTokenCount: 0,
        scheduled: false,
        stale: true as const,
      };
    }

    const scope = getOwnedPackageScanScope(args);
    const personalPublisherId = await getOwnedPackagePersonalPublisherId(ctx, owner);
    const packageQuery =
      scope === "personalPublisher" && personalPublisherId
        ? ctx.db
            .query("packages")
            .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", personalPublisherId))
        : ctx.db
            .query("packages")
            .withIndex("by_owner", (q) => q.eq("ownerUserId", args.ownerUserId));
    const { page, isDone, continueCursor } = await packageQuery.order("desc").paginate({
      cursor: args.cursor ?? null,
      numItems: BAN_USER_PACKAGES_BATCH_SIZE,
    });

    let deletedCount = 0;
    let revokedTokenCount = 0;
    for (const pkg of page) {
      if (shouldSkipOwnedPackageScanRow(pkg, args)) continue;
      if (!(await isPackageOwnedByPersonalUser(ctx, pkg, owner))) continue;
      await softDeletePackageDoc(ctx, pkg, {
        actorUserId: args.ownerUserId,
        deletedAt: args.deletedAt,
        reason: "user.deactivated",
        source: "dashboard",
      });
      void ctx.scheduler.runAfter(0, internal.packages.hardDeletePackageInternal, {
        packageId: pkg._id,
        actorUserId: args.ownerUserId,
        deletedAt: args.deletedAt,
        source: "account.delete",
      });
      deletedCount += 1;
    }

    const scheduled = scheduleNextOwnedPackageScanBatch(
      ctx,
      internal.packages.applyAccountDeletionToOwnedPackagesBatchInternal,
      args,
      personalPublisherId,
      isDone,
      continueCursor,
    );

    return { ok: true as const, deletedCount, revokedTokenCount, scheduled };
  },
});

export const applyPublisherDeletionToOwnedPackagesBatchInternal = internalMutation({
  args: {
    ownerPublisherId: v.id("publishers"),
    actorUserId: v.id("users"),
    deletedAt: v.number(),
    cursor: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const publisher = await ctx.db.get(args.ownerPublisherId);
    if (publisher && publisher.deletedAt !== args.deletedAt) {
      return {
        ok: true as const,
        deletedCount: 0,
        revokedTokenCount: 0,
        scheduled: false,
        stale: true as const,
      };
    }

    const { page, isDone, continueCursor } = await ctx.db
      .query("packages")
      .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", args.ownerPublisherId))
      .order("desc")
      .paginate({
        cursor: args.cursor ?? null,
        numItems: BAN_USER_PACKAGES_BATCH_SIZE,
      });

    let deletedCount = 0;
    let revokedTokenCount = 0;
    for (const pkg of page) {
      await softDeletePackageDoc(ctx, pkg, {
        actorUserId: args.actorUserId,
        deletedAt: args.deletedAt,
        reason: "publisher.deleted",
        source: "dashboard",
      });
      void ctx.scheduler.runAfter(0, internal.packages.hardDeletePackageInternal, {
        packageId: pkg._id,
        actorUserId: args.actorUserId,
        deletedAt: args.deletedAt,
        source: "publisher.delete",
      });
      deletedCount += 1;
    }

    if (!isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.packages.applyPublisherDeletionToOwnedPackagesBatchInternal,
        {
          ...args,
          cursor: continueCursor,
        },
      );
    }

    return { ok: true as const, deletedCount, revokedTokenCount, scheduled: !isDone };
  },
});

async function requirePackageManagementByName(
  ctx: MutationCtx,
  args: { userId: Id<"users">; name: string },
) {
  const user = await ctx.db.get(args.userId);
  if (!user || user.deletedAt || user.deactivatedAt) throw new Error("User not found");

  const normalizedName = normalizePackageName(args.name);
  if (!normalizedName) throw new Error("Package name required");

  const pkg = await getPackageByNormalizedName(ctx, normalizedName);
  if (!pkg) throw new Error("Package not found");

  if (user.role === "moderator" || user.role === "admin") {
    // Moderators can manage packages outside their own publisher memberships.
  } else {
    await assertCanManageOwnedResource(ctx, {
      actor: user,
      ownerUserId: pkg.ownerUserId,
      ownerPublisherId: pkg.ownerPublisherId,
      allowedPublisherRoles: ["admin"],
    });
  }

  return { user, pkg };
}

export const softDeletePackageInternal = internalMutation({
  args: {
    userId: v.id("users"),
    name: v.string(),
  },
  handler: async (ctx, args) => {
    const { user, pkg } = await requirePackageManagementByName(ctx, args);

    return await softDeletePackageDoc(ctx, pkg, {
      actorUserId: user._id,
      actorRole: user.role,
      source: "cli",
    });
  },
});

export const restorePackageInternal = internalMutation({
  args: {
    userId: v.id("users"),
    name: v.string(),
  },
  handler: async (ctx, args) => {
    const { user, pkg } = await requirePackageManagementByName(ctx, args);

    return await restorePackageDoc(ctx, pkg, {
      actorUserId: user._id,
      actorRole: user.role,
      source: "cli",
    });
  },
});

export const softDeletePackage = mutation({
  args: {
    packageId: v.id("packages"),
  },
  handler: async (ctx, args) => {
    const { user } = await requireUser(ctx);
    const pkg = await ctx.db.get(args.packageId);
    if (!pkg) throw new ConvexError("Package not found");

    if (user.role === "moderator" || user.role === "admin") {
      // Moderators can manage packages outside their own publisher memberships.
    } else {
      await assertCanManageOwnedResource(ctx, {
        actor: user,
        ownerUserId: pkg.ownerUserId,
        ownerPublisherId: pkg.ownerPublisherId,
        allowedPublisherRoles: ["admin"],
      });
    }

    return await softDeletePackageDoc(ctx, pkg, {
      actorUserId: user._id,
      actorRole: user.role,
      source: "dashboard",
    });
  },
});

async function hasBoundedAvailablePackageReleaseSurvivor(
  ctx: MutationCtx,
  packageId: Id<"packages">,
  targetReleaseId: Id<"packageReleases">,
) {
  const candidates = await ctx.db
    .query("packageReleases")
    .withIndex("by_package_active_created", (q) =>
      q.eq("packageId", packageId).eq("softDeletedAt", undefined),
    )
    .take(MAX_POINTERLESS_RELEASE_SURVIVOR_SCAN + 1);
  const hasSurvivor = candidates.some(
    (candidate) =>
      candidate._id !== targetReleaseId &&
      isPackageReleaseAvailableForOwnerDeleteSafety(candidate, packageId),
  );
  if (hasSurvivor) return true;
  if (candidates.length > MAX_POINTERLESS_RELEASE_SURVIVOR_SCAN) {
    throw new ConvexError(
      "This package has too many active releases to safely delete an individual release.",
    );
  }
  return false;
}

function isPackageReleaseAvailableForOwnerDeleteSafety(
  release: Doc<"packageReleases"> | null | undefined,
  packageId: Id<"packages">,
): release is Doc<"packageReleases"> {
  return Boolean(
    release &&
    release.packageId === packageId &&
    !release.softDeletedAt &&
    release.ownerDeletedAt === undefined &&
    resolvePackageReleaseScanStatus(release) !== "malicious",
  );
}

async function hasAvailableLatestPackageReleasePointer(
  ctx: MutationCtx,
  pkg: Pick<Doc<"packages">, "_id" | "latestReleaseId" | "tags">,
) {
  const pointerIds = new Set<Id<"packageReleases">>();
  if (pkg.latestReleaseId) pointerIds.add(pkg.latestReleaseId);
  if (pkg.tags.latest) pointerIds.add(pkg.tags.latest);

  for (const pointerId of pointerIds) {
    const pointer = await ctx.db.get(pointerId);
    if (isPackageReleaseAvailableForOwnerDeleteSafety(pointer, pkg._id)) return true;
  }
  return false;
}

export async function deleteOwnedPackageReleaseForActor(
  ctx: MutationCtx,
  actor: Doc<"users">,
  args: { name: string; version: string },
) {
  const normalizedName = normalizePackageName(args.name);
  const pkg = await getPackageByNormalizedName(ctx, normalizedName);
  if (!pkg || pkg.softDeletedAt || isPackageBlockedFromPublic(pkg.scanStatus)) {
    throw new ConvexError("This package is unavailable and its releases cannot be deleted.");
  }
  if (pkg.family === "skill") {
    throw new ConvexError("Skill packages must use the skills deletion flow.");
  }

  await assertCanManageOwnedResource(ctx, {
    actor,
    ownerUserId: pkg.ownerUserId,
    ownerPublisherId: pkg.ownerPublisherId,
    allowedPublisherRoles: ["admin"],
  });

  const release = await ctx.db
    .query("packageReleases")
    .withIndex("by_package_version", (q) => q.eq("packageId", pkg._id).eq("version", args.version))
    .unique();
  if (!isPackageReleaseAvailableForOwnerDeleteSafety(release, pkg._id)) {
    throw new ConvexError("This package release is already unavailable and cannot be deleted.");
  }

  // Unpublished dist-tags record publication intent, not current public tag ownership.
  let mustPublishReplacement =
    pkg.latestReleaseId === release._id ||
    pkg.tags.latest === release._id ||
    pkg.latestVersionSummary?.version === release.version ||
    (isPublishedPackageRelease(release) && release.distTags?.includes("latest") === true);
  if (!mustPublishReplacement && !(await hasAvailableLatestPackageReleasePointer(ctx, pkg))) {
    // Admin cleanup can clear latest pointers, so prove a survivor with a bounded indexed read.
    mustPublishReplacement = !(await hasBoundedAvailablePackageReleaseSurvivor(
      ctx,
      pkg._id,
      release._id,
    ));
  }
  if (mustPublishReplacement) {
    throw new ConvexError(
      "Publish a replacement release before deleting the current latest release.",
    );
  }

  const now = Date.now();
  await ctx.db.patch(release._id, {
    softDeletedAt: now,
    ownerDeletedAt: now,
    ownerDeletedBy: actor._id,
  });

  const nextTags = Object.fromEntries(
    Object.entries(pkg.tags ?? {}).filter(([, releaseId]) => releaseId !== release._id),
  ) as Doc<"packages">["tags"];
  if (Object.keys(nextTags).length !== Object.keys(pkg.tags ?? {}).length) {
    const packagePatch: Partial<Doc<"packages">> = {
      tags: nextTags,
      updatedAt: now,
    };

    await ctx.db.patch(pkg._id, packagePatch);
  }

  await ctx.db.insert("auditLogs", {
    actorUserId: actor._id,
    action: "package.release.delete",
    targetType: "packageRelease",
    targetId: release._id,
    metadata: {
      packageId: pkg._id,
      name: pkg.name,
      version: release.version,
    },
    createdAt: now,
  });

  return { ok: true as const, packageId: pkg._id, releaseId: release._id };
}

export const deleteOwnedReleaseForUserInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    name: v.string(),
    version: v.string(),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);

    const version = args.version.trim();
    if (!version) throw new ConvexError("Version required");

    return await deleteOwnedPackageReleaseForActor(ctx, actor, {
      name: args.name,
      version,
    });
  },
});

export const deleteOwnedRelease = mutation({
  args: { name: v.string(), version: v.string() },
  handler: async (ctx, args) => {
    const { user } = await requireUser(ctx);
    return await deleteOwnedPackageReleaseForActor(ctx, user, args);
  },
});

function isPackageReleaseRestorableByOwner(
  release: Doc<"packageReleases"> | null | undefined,
  packageId: Id<"packages">,
  actorUserId: Id<"users">,
): release is Doc<"packageReleases"> {
  return Boolean(
    release &&
    release.packageId === packageId &&
    release.softDeletedAt !== undefined &&
    release.ownerDeletedAt !== undefined &&
    release.softDeletedAt === release.ownerDeletedAt &&
    release.ownerDeletedBy === actorUserId &&
    resolvePackageReleaseScanStatus(release) !== "malicious" &&
    release.manualModeration?.state !== "quarantined" &&
    release.manualModeration?.state !== "revoked",
  );
}

export async function restoreOwnedPackageReleaseForActor(
  ctx: MutationCtx,
  actor: Doc<"users">,
  args: { name: string; version: string },
) {
  const normalizedName = normalizePackageName(args.name);
  const pkg = await getPackageByNormalizedName(ctx, normalizedName);
  if (!pkg || pkg.softDeletedAt || isPackageBlockedFromPublic(pkg.scanStatus)) {
    throw new ConvexError("This package is unavailable and its releases cannot be restored.");
  }
  if (pkg.family === "skill") {
    throw new ConvexError("Skill packages must use the skills restore flow.");
  }

  await assertCanManageOwnedResource(ctx, {
    actor,
    ownerUserId: pkg.ownerUserId,
    ownerPublisherId: pkg.ownerPublisherId,
    allowedPublisherRoles: ["admin"],
  });

  const release = await ctx.db
    .query("packageReleases")
    .withIndex("by_package_version", (q) => q.eq("packageId", pkg._id).eq("version", args.version))
    .unique();
  if (!isPackageReleaseRestorableByOwner(release, pkg._id, actor._id)) {
    throw new ConvexError(
      "This package release was not withdrawn by this owner and cannot be restored.",
    );
  }

  await assertOfficialPluginIdAvailable(ctx, {
    ...pkg,
    runtimeId: release.runtimeId ?? pkg.runtimeId,
  });
  const now = Date.now();
  await ctx.db.patch(release._id, {
    softDeletedAt: undefined,
    ownerDeletedAt: undefined,
    ownerDeletedBy: undefined,
    distTags: [],
  });
  await ctx.db.insert("auditLogs", {
    actorUserId: actor._id,
    action: "package.release.restore",
    targetType: "packageRelease",
    targetId: release._id,
    metadata: {
      packageId: pkg._id,
      name: pkg.name,
      version: release.version,
    },
    createdAt: now,
  });

  return { ok: true as const, packageId: pkg._id, releaseId: release._id };
}

export const restoreOwnedReleaseForUserInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    name: v.string(),
    version: v.string(),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);

    const version = args.version.trim();
    if (!version) throw new ConvexError("Version required");

    return await restoreOwnedPackageReleaseForActor(ctx, actor, {
      name: args.name,
      version,
    });
  },
});

export const restoreOwnedRelease = mutation({
  args: { name: v.string(), version: v.string() },
  handler: async (ctx, args) => {
    const { user } = await requireUser(ctx);
    return await restoreOwnedPackageReleaseForActor(ctx, user, args);
  },
});

export const moderatePackageReleaseForUserInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    name: v.string(),
    version: v.string(),
    state: v.union(v.literal("approved"), v.literal("quarantined"), v.literal("revoked")),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertModerator(actor);

    const normalizedName = normalizePackageName(args.name);
    const pkg = await getPackageByNormalizedName(ctx, normalizedName);
    if (!pkg || pkg.softDeletedAt || pkg.family === "skill") {
      throw new ConvexError("Package not found");
    }

    const release = await ctx.db
      .query("packageReleases")
      .withIndex("by_package_version", (q) =>
        q.eq("packageId", pkg._id).eq("version", args.version),
      )
      .unique();
    if (!release || release.softDeletedAt) throw new ConvexError("Version not found");

    const now = Date.now();
    const reason = args.reason.trim();
    if (!reason) throw new ConvexError("Moderation reason required");

    const scanStatus = args.state === "approved" ? ("clean" as const) : ("malicious" as const);
    const verification = release.verification
      ? {
          ...release.verification,
          scanStatus,
        }
      : release.verification;
    const patch: Partial<Doc<"packageReleases">> = {
      manualModeration: {
        state: args.state,
        reason,
        reviewerUserId: actor._id,
        updatedAt: now,
      },
      verification,
    };

    await ctx.db.patch(release._id, patch);
    const updatedRelease = { ...release, ...patch } as Doc<"packageReleases">;
    await syncLatestPackageVerification(ctx, updatedRelease);
    await ctx.db.insert("auditLogs", {
      actorUserId: actor._id,
      action: "package.release.moderation",
      targetType: "packageRelease",
      targetId: release._id,
      metadata: {
        packageId: pkg._id,
        packageName: pkg.name,
        version: release.version,
        state: args.state,
        reason,
      },
      createdAt: now,
    });

    return {
      ok: true as const,
      packageId: pkg._id,
      releaseId: release._id,
      state: args.state,
      scanStatus,
    };
  },
});

async function applyPackageReleaseModerationFinalAction(
  ctx: MutationCtx,
  params: {
    actorUserId: Id<"users">;
    pkg: Doc<"packages">;
    release: Doc<"packageReleases">;
    state: "approved" | "quarantined" | "revoked";
    reason: string;
    sourceKind: "report" | "appeal";
    sourceId: Id<"packageReports"> | Id<"packageAppeals">;
    now: number;
  },
) {
  const reason = params.reason.trim();
  if (!reason) throw new ConvexError("Moderation reason required");

  const scanStatus = params.state === "approved" ? ("clean" as const) : ("malicious" as const);
  const verification = params.release.verification
    ? {
        ...params.release.verification,
        scanStatus,
      }
    : params.release.verification;
  const patch: Partial<Doc<"packageReleases">> = {
    manualModeration: {
      state: params.state,
      reason,
      reviewerUserId: params.actorUserId,
      updatedAt: params.now,
    },
    verification,
  };

  await ctx.db.patch(params.release._id, patch);
  const updatedRelease = { ...params.release, ...patch } as Doc<"packageReleases">;
  await syncLatestPackageVerification(ctx, updatedRelease);
  await ctx.db.insert("auditLogs", {
    actorUserId: params.actorUserId,
    action: "package.release.moderation",
    targetType: "packageRelease",
    targetId: params.release._id,
    metadata: {
      packageId: params.pkg._id,
      packageName: params.pkg.name,
      version: params.release.version,
      state: params.state,
      reason,
      sourceKind: params.sourceKind,
      sourceId: params.sourceId,
    },
    createdAt: params.now,
  });

  return { state: params.state, scanStatus };
}

async function countActivePackageReportsForUser(ctx: MutationCtx, userId: Id<"users">) {
  const reports = await ctx.db
    .query("packageReports")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();

  let count = 0;
  for (const report of reports) {
    if (report.status !== "open") continue;
    const pkg = await ctx.db.get(report.packageId);
    if (!pkg || pkg.softDeletedAt) continue;
    const owner = await ctx.db.get(pkg.ownerUserId);
    if (!owner || owner.deletedAt || owner.deactivatedAt) continue;
    count += 1;
    if (count >= MAX_ACTIVE_REPORTS_PER_USER) break;
  }

  return count;
}

export const reportPackageForUserInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    name: v.string(),
    version: v.optional(v.string()),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const actor = await ctx.db.get(args.actorUserId);
    if (!actor || actor.deletedAt || actor.deactivatedAt) {
      throw new ConvexError("Unauthorized");
    }

    const pkg = await getPackageByNormalizedName(ctx, normalizePackageName(args.name));
    if (!pkg || pkg.softDeletedAt) throw new ConvexError("Package not found");
    if (!(await canViewerReadPackage(ctx, pkg, actor._id))) {
      throw new ConvexError("Package not found");
    }

    const reason = args.reason.trim();
    if (!reason) throw new ConvexError("Report reason required.");

    const version = args.version?.trim();
    let release: Doc<"packageReleases"> | null = null;
    if (version) {
      release = await ctx.db
        .query("packageReleases")
        .withIndex("by_package_version", (q) => q.eq("packageId", pkg._id).eq("version", version))
        .unique();
      if (!release || release.softDeletedAt) throw new ConvexError("Package version not found");
    } else if (pkg.latestReleaseId) {
      const latest = await ctx.db.get(pkg.latestReleaseId);
      release = latest && !latest.softDeletedAt ? latest : null;
    }

    const existing = await ctx.db
      .query("packageReports")
      .withIndex("by_package_user", (q) => q.eq("packageId", pkg._id).eq("userId", actor._id))
      .unique();
    if (existing) {
      if (existing.status !== "open") {
        const activeReports = await countActivePackageReportsForUser(ctx, actor._id);
        if (activeReports >= MAX_ACTIVE_REPORTS_PER_USER) {
          throw new ConvexError(
            "Report limit reached. Please wait for moderation before reporting more.",
          );
        }
        const now = Date.now();
        await ctx.db.patch(existing._id, {
          ...(release ? { releaseId: release._id, version: release.version } : {}),
          reason: reason.slice(0, MAX_REPORT_REASON_LENGTH),
          status: "open",
          triagedAt: undefined,
          triagedBy: undefined,
          triageNote: undefined,
          createdAt: now,
        });
        const nextReportCount = (pkg.reportCount ?? 0) + 1;
        await ctx.db.patch(pkg._id, {
          reportCount: nextReportCount,
          lastReportedAt: now,
        });
        const eventMetadata = {
          packageId: pkg._id,
          packageName: pkg.name,
          releaseId: release?._id ?? existing.releaseId ?? null,
          version: release?.version ?? version ?? null,
          reportCount: nextReportCount,
        };
        await appendPackageModerationEventLog(ctx, {
          kind: "report",
          reportId: existing._id,
          actorUserId: actor._id,
          action: "package.report.reopen",
          timelineMetadata: eventMetadata,
          auditAction: "package.report.reopen",
          auditTargetType: "package",
          auditTargetId: pkg._id,
          auditMetadata: {
            reportId: existing._id,
            ...eventMetadata,
          },
          createdAt: now,
        });
        return {
          ok: true as const,
          reported: true,
          alreadyReported: false,
          packageId: pkg._id,
          releaseId: release?._id ?? existing.releaseId ?? null,
          reportCount: nextReportCount,
        };
      }
      return {
        ok: true as const,
        reported: false,
        alreadyReported: true,
        packageId: pkg._id,
        releaseId: existing.releaseId ?? null,
        reportCount: pkg.reportCount ?? 0,
      };
    }

    const activeReports = await countActivePackageReportsForUser(ctx, actor._id);
    if (activeReports >= MAX_ACTIVE_REPORTS_PER_USER) {
      throw new ConvexError(
        "Report limit reached. Please wait for moderation before reporting more.",
      );
    }

    const now = Date.now();
    const reportId = await ctx.db.insert("packageReports", {
      packageId: pkg._id,
      ...(release ? { releaseId: release._id, version: release.version } : {}),
      userId: actor._id,
      reason: reason.slice(0, MAX_REPORT_REASON_LENGTH),
      status: "open",
      createdAt: now,
    });

    const nextReportCount = (pkg.reportCount ?? 0) + 1;
    await ctx.db.patch(pkg._id, {
      reportCount: nextReportCount,
      lastReportedAt: now,
    });

    const eventMetadata = {
      packageId: pkg._id,
      packageName: pkg.name,
      releaseId: release?._id ?? null,
      version: release?.version ?? version ?? null,
      reportCount: nextReportCount,
    };
    await appendPackageModerationEventLog(ctx, {
      kind: "report",
      reportId,
      actorUserId: actor._id,
      action: "package.report.submit",
      timelineMetadata: eventMetadata,
      auditAction: "package.report",
      auditTargetType: "package",
      auditTargetId: pkg._id,
      auditMetadata: {
        reportId,
        ...eventMetadata,
      },
      createdAt: now,
    });

    return {
      ok: true as const,
      reported: true,
      alreadyReported: false,
      packageId: pkg._id,
      releaseId: release?._id ?? null,
      reportCount: nextReportCount,
    };
  },
});

function toPackageReportListItem(
  report: Doc<"packageReports">,
  pkg: Doc<"packages">,
  reporter: Doc<"users"> | null,
): PackageReportListItem {
  return {
    reportId: report._id,
    packageId: pkg._id,
    releaseId: report.releaseId ?? null,
    name: pkg.name,
    displayName: pkg.displayName,
    family: toPublicPackageFamily(pkg.family),
    version: report.version ?? null,
    reason: report.reason ?? null,
    status: readArtifactReportStatus(report.status),
    createdAt: report.createdAt,
    reporter: {
      userId: report.userId,
      handle: reporter?.handle ?? null,
      displayName: reporter?.displayName ?? reporter?.name ?? null,
    },
    triagedAt: report.triagedAt ?? null,
    triagedBy: report.triagedBy ?? null,
    triageNote: report.triageNote ?? null,
    actionTaken: report.actionTaken ?? null,
  };
}

export const listPackageReportsInternal = internalQuery({
  args: {
    actorUserId: v.id("users"),
    cursor: v.optional(v.union(v.string(), v.null())),
    limit: v.optional(v.number()),
    status: v.optional(
      v.union(v.literal("open"), v.literal("confirmed"), v.literal("dismissed"), v.literal("all")),
    ),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertModerator(actor);

    const limit = Math.max(1, Math.min(Math.round(args.limit ?? 25), 100));
    const status = args.status ?? "open";
    const reportQuery =
      status === "all"
        ? ctx.db.query("packageReports").withIndex("by_createdAt", (q) => q)
        : ctx.db
            .query("packageReports")
            .withIndex("by_status_createdAt", (q) => q.eq("status", status));
    const page = await reportQuery.order("desc").paginate({
      cursor: args.cursor ?? null,
      numItems: limit,
    });

    const items: PackageReportListItem[] = [];
    for (const report of page.page) {
      const pkg = await ctx.db.get(report.packageId);
      if (!pkg || pkg.softDeletedAt || pkg.family === "skill") continue;
      const reporter = await ctx.db.get(report.userId);
      items.push(toPackageReportListItem(report, pkg, reporter));
    }

    return {
      items,
      nextCursor: page.isDone ? null : page.continueCursor,
      done: page.isDone,
    };
  },
});

export const triagePackageReportForUserInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    reportId: v.id("packageReports"),
    status: v.union(v.literal("open"), v.literal("confirmed"), v.literal("dismissed")),
    note: v.optional(v.string()),
    finalAction: v.optional(
      v.union(v.literal("none"), v.literal("quarantine"), v.literal("revoke")),
    ),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertModerator(actor);

    const report = await ctx.db.get(args.reportId);
    if (!report) throw new ConvexError("Package report not found");
    const pkg = await ctx.db.get(report.packageId);
    if (!pkg || pkg.softDeletedAt) throw new ConvexError("Package report not found");

    const now = Date.now();
    const previousStatus = readArtifactReportStatus(report.status);
    const nextStatus = args.status;
    assertArtifactReportTransition(previousStatus, nextStatus);
    const wasOpen = previousStatus === "open";
    const willBeOpen = nextStatus === "open";
    const note = args.note?.trim();
    if (!willBeOpen && !note) throw new ConvexError("Review note required.");
    const finalAction = args.finalAction ?? "none";
    assertArtifactReportFinalAction(nextStatus, finalAction, ["quarantine", "revoke"]);

    await ctx.db.patch(report._id, {
      status: nextStatus,
      triagedAt: willBeOpen ? undefined : now,
      triagedBy: willBeOpen ? undefined : actor._id,
      triageNote: willBeOpen ? undefined : note?.slice(0, MAX_REPORT_REASON_LENGTH),
      actionTaken: willBeOpen ? undefined : finalAction,
    });

    let reportCount = pkg.reportCount ?? 0;
    if (wasOpen && !willBeOpen) reportCount = Math.max(0, reportCount - 1);
    if (!wasOpen && willBeOpen) reportCount += 1;
    if (reportCount !== (pkg.reportCount ?? 0)) {
      await ctx.db.patch(pkg._id, {
        reportCount,
        ...(willBeOpen ? { lastReportedAt: now } : {}),
      });
    }

    let moderatedRelease: Doc<"packageReleases"> | null = null;
    if (finalAction !== "none") {
      const releaseId = report.releaseId ?? pkg.latestReleaseId;
      if (!releaseId) throw new ConvexError("Package report has no release to moderate");
      const release = await ctx.db.get(releaseId);
      if (!release || release.softDeletedAt) {
        throw new ConvexError("Package report release not found");
      }
      moderatedRelease = release;
      await applyPackageReleaseModerationFinalAction(ctx, {
        actorUserId: actor._id,
        pkg,
        release,
        state: finalAction === "quarantine" ? "quarantined" : "revoked",
        reason: note ?? "",
        sourceKind: "report",
        sourceId: report._id,
        now,
      });
    }

    const eventMetadata = {
      packageId: pkg._id,
      packageName: pkg.name,
      status: args.status,
      finalAction,
      releaseId: moderatedRelease?._id ?? report.releaseId ?? null,
      version: moderatedRelease?.version ?? report.version ?? null,
      reportCount,
    };
    await appendPackageModerationEventLog(ctx, {
      kind: "report",
      reportId: report._id,
      actorUserId: actor._id,
      action: "package.report.triage",
      timelineMetadata: eventMetadata,
      auditAction: "package.report.triage",
      auditTargetType: "packageReport",
      auditTargetId: report._id,
      auditMetadata: eventMetadata,
      createdAt: now,
    });

    return {
      ok: true as const,
      reportId: report._id,
      packageId: pkg._id,
      status: args.status,
      reportCount,
      actionTaken: finalAction,
    };
  },
});

export const getPackageModerationStatusForUserInternal = internalQuery({
  args: {
    actorUserId: v.id("users"),
    name: v.string(),
  },
  handler: async (ctx, args): Promise<PackageModerationStatus> => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);

    const pkg = await getPackageByNormalizedName(ctx, normalizePackageName(args.name));
    if (!pkg || pkg.softDeletedAt) throw new ConvexError("Package not found");

    const canSeeOwnerStatus = await viewerCanAccessPackageOwner(ctx, pkg, actor._id);
    const canSeeStaffStatus = actor.role === "admin" || actor.role === "moderator";
    if (!canSeeOwnerStatus && !canSeeStaffStatus) throw new ConvexError("Unauthorized");

    const latestRelease = pkg.latestReleaseId ? await ctx.db.get(pkg.latestReleaseId) : null;
    const activeLatestRelease =
      latestRelease && !latestRelease.softDeletedAt ? latestRelease : null;
    const latestReleaseStatus = activeLatestRelease
      ? (() => {
          const releaseScanStatus = resolvePackageReleaseScanStatus(activeLatestRelease);
          return {
            releaseId: activeLatestRelease._id,
            version: activeLatestRelease.version,
            artifactKind: activeLatestRelease.artifactKind ?? null,
            scanStatus: releaseScanStatus,
            moderationState: activeLatestRelease.manualModeration?.state ?? null,
            moderationReason: activeLatestRelease.manualModeration?.reason ?? null,
            blockedFromDownload: releaseScanStatus === "malicious",
            reasons: getPackageTrustReasons(
              activeLatestRelease,
              releaseScanStatus,
              pkg.reportCount ?? 0,
            ),
            createdAt: activeLatestRelease.createdAt,
          };
        })()
      : null;

    return {
      package: {
        packageId: pkg._id,
        name: pkg.name,
        displayName: pkg.displayName,
        family: toPublicPackageFamily(pkg.family),
        channel: pkg.channel,
        isOfficial: pkg.isOfficial,
        reportCount: pkg.reportCount ?? 0,
        lastReportedAt: pkg.lastReportedAt ?? null,
        scanStatus: latestReleaseStatus?.scanStatus ?? pkg.scanStatus,
      },
      latestRelease: latestReleaseStatus,
    };
  },
});

// Deprecated compatibility path. First-class appeal intake is no longer exposed
// in the CLI/docs; keep this route backed until legacy clients age out.
export const submitPackageAppealForUserInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    name: v.string(),
    version: v.string(),
    message: v.string(),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);

    const pkg = await getPackageByNormalizedName(ctx, normalizePackageName(args.name));
    if (!pkg || pkg.softDeletedAt) throw new ConvexError("Package not found");
    if (!(await viewerCanAccessPackageOwner(ctx, pkg, actor._id))) {
      throw new ConvexError("Unauthorized");
    }

    const version = args.version.trim();
    if (!version) throw new ConvexError("Package version required");
    const release = await ctx.db
      .query("packageReleases")
      .withIndex("by_package_version", (q) => q.eq("packageId", pkg._id).eq("version", version))
      .unique();
    if (!release || release.softDeletedAt) throw new ConvexError("Package version not found");

    const scanStatus = resolvePackageReleaseScanStatus(release);
    const moderationState = release.manualModeration?.state ?? null;
    const isAppealable =
      moderationState === "quarantined" ||
      moderationState === "revoked" ||
      scanStatus === "suspicious" ||
      scanStatus === "malicious";
    if (!isAppealable) throw new ConvexError("Package release is not in an appealable state");

    const message = args.message.trim();
    if (!message) throw new ConvexError("Appeal message required.");

    const existingOpenAppeal = await ctx.db
      .query("packageAppeals")
      .withIndex("by_release_status_createdAt", (q) =>
        q.eq("releaseId", release._id).eq("status", "open"),
      )
      .order("desc")
      .first();
    if (existingOpenAppeal) {
      return {
        ok: true as const,
        submitted: false,
        alreadyOpen: true,
        appealId: existingOpenAppeal._id,
        packageId: pkg._id,
        releaseId: release._id,
        status: existingOpenAppeal.status,
      };
    }

    const now = Date.now();
    const appealId = await ctx.db.insert("packageAppeals", {
      packageId: pkg._id,
      releaseId: release._id,
      version: release.version,
      userId: actor._id,
      message: message.slice(0, MAX_APPEAL_MESSAGE_LENGTH),
      status: "open",
      createdAt: now,
    });

    const eventMetadata = {
      packageId: pkg._id,
      releaseId: release._id,
      packageName: pkg.name,
      version: release.version,
      moderationState,
      scanStatus,
    };
    await appendPackageModerationEventLog(ctx, {
      kind: "appeal",
      appealId,
      actorUserId: actor._id,
      action: "package.appeal.submit",
      timelineMetadata: eventMetadata,
      auditAction: "package.appeal.submit",
      auditTargetType: "packageAppeal",
      auditTargetId: appealId,
      auditMetadata: eventMetadata,
      createdAt: now,
    });

    return {
      ok: true as const,
      submitted: true,
      alreadyOpen: false,
      appealId,
      packageId: pkg._id,
      releaseId: release._id,
      status: "open" as const,
    };
  },
});

function toPackageAppealListItem(
  appeal: Doc<"packageAppeals">,
  pkg: Doc<"packages">,
  submitter: Doc<"users"> | null,
): PackageAppealListItem {
  return {
    appealId: appeal._id,
    packageId: pkg._id,
    releaseId: appeal.releaseId,
    name: pkg.name,
    displayName: pkg.displayName,
    family: toPublicPackageFamily(pkg.family),
    version: appeal.version,
    message: appeal.message,
    status: appeal.status,
    createdAt: appeal.createdAt,
    submitter: {
      userId: appeal.userId,
      handle: submitter?.handle ?? null,
      displayName: submitter?.displayName ?? submitter?.name ?? null,
    },
    resolvedAt: appeal.resolvedAt ?? null,
    resolvedBy: appeal.resolvedBy ?? null,
    resolutionNote: appeal.resolutionNote ?? null,
    actionTaken: appeal.actionTaken ?? null,
  };
}

export const listPackageAppealsInternal = internalQuery({
  args: {
    actorUserId: v.id("users"),
    cursor: v.optional(v.union(v.string(), v.null())),
    limit: v.optional(v.number()),
    status: v.optional(
      v.union(v.literal("open"), v.literal("accepted"), v.literal("rejected"), v.literal("all")),
    ),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertModerator(actor);

    const limit = Math.max(1, Math.min(Math.round(args.limit ?? 25), 100));
    const status = args.status ?? "open";
    const appealQuery =
      status === "all"
        ? ctx.db.query("packageAppeals").withIndex("by_createdAt", (q) => q)
        : ctx.db
            .query("packageAppeals")
            .withIndex("by_status_createdAt", (q) => q.eq("status", status));
    const page = await appealQuery.order("desc").paginate({
      cursor: args.cursor ?? null,
      numItems: limit,
    });

    const items: PackageAppealListItem[] = [];
    for (const appeal of page.page) {
      const pkg = await ctx.db.get(appeal.packageId);
      if (!pkg || pkg.softDeletedAt || pkg.family === "skill") continue;
      const submitter = await ctx.db.get(appeal.userId);
      items.push(toPackageAppealListItem(appeal, pkg, submitter));
    }

    return {
      items,
      nextCursor: page.isDone ? null : page.continueCursor,
      done: page.isDone,
    };
  },
});

export const resolvePackageAppealForUserInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    appealId: v.id("packageAppeals"),
    status: v.union(v.literal("open"), v.literal("accepted"), v.literal("rejected")),
    note: v.optional(v.string()),
    finalAction: v.optional(v.union(v.literal("none"), v.literal("approve"))),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertModerator(actor);

    const appeal = await ctx.db.get(args.appealId);
    if (!appeal) throw new ConvexError("Package appeal not found");
    const pkg = await ctx.db.get(appeal.packageId);
    if (!pkg || pkg.softDeletedAt) throw new ConvexError("Package appeal not found");

    const note = args.note?.trim();
    const isOpen = args.status === "open";
    assertArtifactAppealTransition(appeal.status, args.status);
    if (!isOpen && !note) throw new ConvexError("Resolution note required.");
    const finalAction = args.finalAction ?? "none";
    assertArtifactAppealFinalAction(args.status, finalAction, ["approve"]);
    const now = Date.now();

    await ctx.db.patch(appeal._id, {
      status: args.status,
      resolvedAt: isOpen ? undefined : now,
      resolvedBy: isOpen ? undefined : actor._id,
      resolutionNote: isOpen ? undefined : note?.slice(0, MAX_APPEAL_MESSAGE_LENGTH),
      actionTaken: isOpen ? undefined : finalAction,
    });

    if (finalAction === "approve") {
      const release = await ctx.db.get(appeal.releaseId);
      if (!release || release.softDeletedAt)
        throw new ConvexError("Package appeal release not found");
      await applyPackageReleaseModerationFinalAction(ctx, {
        actorUserId: actor._id,
        pkg,
        release,
        state: "approved",
        reason: note ?? "",
        sourceKind: "appeal",
        sourceId: appeal._id,
        now,
      });
    }

    const eventMetadata = {
      packageId: pkg._id,
      releaseId: appeal.releaseId,
      packageName: pkg.name,
      version: appeal.version,
      status: args.status,
      finalAction,
    };
    await appendPackageModerationEventLog(ctx, {
      kind: "appeal",
      appealId: appeal._id,
      actorUserId: actor._id,
      action: "package.appeal.resolve",
      timelineMetadata: eventMetadata,
      auditAction: "package.appeal.resolve",
      auditTargetType: "packageAppeal",
      auditTargetId: appeal._id,
      auditMetadata: eventMetadata,
      createdAt: now,
    });

    return {
      ok: true as const,
      appealId: appeal._id,
      packageId: pkg._id,
      releaseId: appeal.releaseId,
      status: args.status,
      actionTaken: finalAction,
    };
  },
});

export const listPackageModerationEventLogsInternal = internalQuery({
  args: {
    actorUserId: v.id("users"),
    kind: v.union(v.literal("report"), v.literal("appeal")),
    reportId: v.optional(v.id("packageReports")),
    appealId: v.optional(v.id("packageAppeals")),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertModerator(actor);

    const limit = Math.max(1, Math.min(Math.round(args.limit ?? 50), 100));
    if (args.kind === "report") {
      if (!args.reportId) throw new ConvexError("reportId required");
      return await ctx.db
        .query("packageModerationEventLogs")
        .withIndex("by_report_createdAt", (q) => q.eq("reportId", args.reportId))
        .order("asc")
        .take(limit);
    }
    if (!args.appealId) throw new ConvexError("appealId required");
    return await ctx.db
      .query("packageModerationEventLogs")
      .withIndex("by_appeal_createdAt", (q) => q.eq("appealId", args.appealId))
      .order("asc")
      .take(limit);
  },
});

function normalizeOfficialMigrationId(raw: string) {
  const value = raw.trim().toLowerCase();
  if (!value) throw new ConvexError("Bundled plugin id required");
  if (value.length > MAX_OFFICIAL_MIGRATION_FIELD_LENGTH) {
    throw new ConvexError("Bundled plugin id too long");
  }
  if (!/^[a-z0-9][a-z0-9._:-]*$/.test(value)) {
    throw new ConvexError(
      "Bundled plugin id must use letters, numbers, dot, dash, underscore, or colon.",
    );
  }
  return value;
}

function normalizeOptionalMigrationText(raw: string | undefined) {
  const value = raw?.trim();
  if (!value) return undefined;
  return value.slice(0, MAX_OFFICIAL_MIGRATION_FIELD_LENGTH);
}

function normalizeMigrationBlockers(raw: string[] | undefined) {
  if (!raw) return undefined;
  const blockers: string[] = [];
  const seen = new Set<string>();
  for (const blocker of raw) {
    const value = blocker.trim().slice(0, MAX_OFFICIAL_MIGRATION_FIELD_LENGTH);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    blockers.push(value);
    if (blockers.length >= MAX_OFFICIAL_MIGRATION_BLOCKERS) break;
  }
  return blockers;
}

function toPackageOfficialMigrationItem(
  migration: Doc<"officialPluginMigrations">,
): PackageOfficialMigrationListItem {
  return {
    migrationId: migration._id,
    bundledPluginId: migration.bundledPluginId,
    packageName: migration.packageName,
    packageId: migration.packageId ?? null,
    owner: migration.owner ?? null,
    sourceRepo: migration.sourceRepo ?? null,
    sourcePath: migration.sourcePath ?? null,
    sourceCommit: migration.sourceCommit ?? null,
    phase: migration.phase,
    blockers: migration.blockers,
    hostTargetsComplete: migration.hostTargetsComplete,
    scanClean: migration.scanClean,
    moderationApproved: migration.moderationApproved,
    runtimeBundlesReady: migration.runtimeBundlesReady,
    notes: migration.notes ?? null,
    createdAt: migration.createdAt,
    updatedAt: migration.updatedAt,
  };
}

export const listOfficialPluginMigrationsInternal = internalQuery({
  args: {
    actorUserId: v.id("users"),
    cursor: v.optional(v.union(v.string(), v.null())),
    limit: v.optional(v.number()),
    phase: v.optional(v.union(packageOfficialMigrationPhaseValidator, v.literal("all"))),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertModerator(actor);

    const limit = Math.max(1, Math.min(Math.round(args.limit ?? 25), 100));
    const phase: PackageOfficialMigrationListPhase = args.phase ?? "all";
    const migrationQuery =
      phase === "all"
        ? ctx.db.query("officialPluginMigrations").withIndex("by_updatedAt", (q) => q)
        : ctx.db
            .query("officialPluginMigrations")
            .withIndex("by_phase_updatedAt", (q) => q.eq("phase", phase));
    const page = await migrationQuery.order("desc").paginate({
      cursor: args.cursor ?? null,
      numItems: limit,
    });

    return {
      items: page.page.map(toPackageOfficialMigrationItem),
      nextCursor: page.isDone ? null : page.continueCursor,
      done: page.isDone,
    };
  },
});

export const upsertOfficialPluginMigrationForUserInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    bundledPluginId: v.string(),
    packageName: v.string(),
    owner: v.optional(v.string()),
    sourceRepo: v.optional(v.string()),
    sourcePath: v.optional(v.string()),
    sourceCommit: v.optional(v.string()),
    phase: v.optional(packageOfficialMigrationPhaseValidator),
    blockers: v.optional(v.array(v.string())),
    hostTargetsComplete: v.optional(v.boolean()),
    scanClean: v.optional(v.boolean()),
    moderationApproved: v.optional(v.boolean()),
    runtimeBundlesReady: v.optional(v.boolean()),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertAdmin(actor);

    const bundledPluginId = normalizeOfficialMigrationId(args.bundledPluginId);
    const packageName = normalizePackageName(args.packageName);
    const packageDoc = await ctx.db
      .query("packages")
      .withIndex("by_name", (q) => q.eq("normalizedName", packageName))
      .unique();
    const existing = await ctx.db
      .query("officialPluginMigrations")
      .withIndex("by_bundled_plugin", (q) => q.eq("bundledPluginId", bundledPluginId))
      .unique();
    const blockers = normalizeMigrationBlockers(args.blockers);
    const now = Date.now();

    if (existing) {
      const patch: Partial<Doc<"officialPluginMigrations">> = {
        packageName,
        packageId: packageDoc && !packageDoc.softDeletedAt ? packageDoc._id : undefined,
        owner: normalizeOptionalMigrationText(args.owner),
        sourceRepo: normalizeOptionalMigrationText(args.sourceRepo),
        sourcePath: normalizeOptionalMigrationText(args.sourcePath),
        sourceCommit: normalizeOptionalMigrationText(args.sourceCommit),
        phase: args.phase ?? existing.phase,
        blockers: blockers ?? existing.blockers,
        hostTargetsComplete: args.hostTargetsComplete ?? existing.hostTargetsComplete,
        scanClean: args.scanClean ?? existing.scanClean,
        moderationApproved: args.moderationApproved ?? existing.moderationApproved,
        runtimeBundlesReady: args.runtimeBundlesReady ?? existing.runtimeBundlesReady,
        notes: args.notes?.trim().slice(0, MAX_OFFICIAL_MIGRATION_NOTES_LENGTH),
        updatedAt: now,
      };
      await ctx.db.patch(existing._id, patch);
      const migration = { ...existing, ...patch } as Doc<"officialPluginMigrations">;
      await ctx.db.insert("auditLogs", {
        actorUserId: actor._id,
        action: "package.official_migration.upsert",
        targetType: "officialPluginMigration",
        targetId: existing._id,
        metadata: {
          bundledPluginId,
          packageName,
          phase: migration.phase,
          packageId: migration.packageId,
        },
        createdAt: now,
      });
      return { ok: true as const, migration: toPackageOfficialMigrationItem(migration) };
    }

    const phase: PackageOfficialMigrationPhase =
      args.phase ?? (blockers && blockers.length > 0 ? "blocked" : "planned");
    const migrationId = await ctx.db.insert("officialPluginMigrations", {
      bundledPluginId,
      packageName,
      packageId: packageDoc && !packageDoc.softDeletedAt ? packageDoc._id : undefined,
      owner: normalizeOptionalMigrationText(args.owner),
      sourceRepo: normalizeOptionalMigrationText(args.sourceRepo),
      sourcePath: normalizeOptionalMigrationText(args.sourcePath),
      sourceCommit: normalizeOptionalMigrationText(args.sourceCommit),
      phase,
      blockers: blockers ?? [],
      hostTargetsComplete: args.hostTargetsComplete ?? false,
      scanClean: args.scanClean ?? false,
      moderationApproved: args.moderationApproved ?? false,
      runtimeBundlesReady: args.runtimeBundlesReady ?? false,
      notes: args.notes?.trim().slice(0, MAX_OFFICIAL_MIGRATION_NOTES_LENGTH),
      createdAt: now,
      updatedAt: now,
    });
    const migration = (await ctx.db.get(migrationId))!;
    await ctx.db.insert("auditLogs", {
      actorUserId: actor._id,
      action: "package.official_migration.upsert",
      targetType: "officialPluginMigration",
      targetId: migrationId,
      metadata: {
        bundledPluginId,
        packageName,
        phase,
        packageId: migration.packageId,
      },
      createdAt: now,
    });

    return { ok: true as const, migration: toPackageOfficialMigrationItem(migration) };
  },
});

export const listPackageModerationQueueInternal = internalQuery({
  args: {
    actorUserId: v.id("users"),
    cursor: v.optional(v.union(v.string(), v.null())),
    limit: v.optional(v.number()),
    status: v.optional(
      v.union(v.literal("open"), v.literal("blocked"), v.literal("manual"), v.literal("all")),
    ),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertModerator(actor);

    const limit = Math.max(1, Math.min(Math.round(args.limit ?? 25), 100));
    const status = args.status ?? "open";
    let cursor = args.cursor ?? null;
    let done = false;
    let scannedPages = 0;
    const items: PackageModerationQueueItem[] = [];
    const seenReleaseIds = new Set<string>();

    if (status === "open" || status === "all") {
      const reports = await ctx.db
        .query("packageReports")
        .withIndex("by_status_createdAt", (q) => q.eq("status", "open"))
        .order("desc")
        .take(limit * 3);

      for (const report of reports) {
        if (items.length >= limit) break;
        const pkg = await ctx.db.get(report.packageId);
        if (!pkg || pkg.softDeletedAt || pkg.family === "skill" || !pkg.latestReleaseId) continue;
        const release = await ctx.db.get(pkg.latestReleaseId);
        if (!release || release.softDeletedAt || seenReleaseIds.has(release._id)) continue;
        const item = toPackageModerationQueueItem(pkg, release);
        if (!shouldIncludePackageReportsInModerationQueue(item.reportCount, status)) continue;
        seenReleaseIds.add(release._id);
        items.push(item);
      }
    }

    while (items.length < limit && !done && scannedPages < 5) {
      const page = await ctx.db
        .query("packageReleases")
        .withIndex("by_active_created", (q) => q.eq("softDeletedAt", undefined))
        .order("desc")
        .paginate({
          cursor,
          numItems: limit,
        });

      scannedPages += 1;
      cursor = page.continueCursor;
      done = page.isDone;

      for (const release of page.page) {
        if (items.length >= limit) break;
        const scanStatus = resolvePackageReleaseScanStatus(release);
        const pkg = await ctx.db.get(release.packageId);
        if (!pkg || pkg.softDeletedAt || pkg.family === "skill") continue;
        const reportCount = pkg.reportCount ?? 0;
        const releaseNeedsReview = shouldIncludeReleaseInModerationQueue(
          release,
          scanStatus,
          status,
        );
        const packageReportsNeedReview = shouldIncludePackageReportsInModerationQueue(
          reportCount,
          status,
        );
        if (
          !releaseNeedsReview &&
          (!packageReportsNeedReview || pkg.latestReleaseId !== release._id)
        )
          continue;
        if (seenReleaseIds.has(release._id)) continue;
        seenReleaseIds.add(release._id);
        items.push(toPackageModerationQueueItem(pkg, release));
      }
    }

    return {
      items,
      nextCursor: done ? null : cursor,
      done,
    };
  },
});

export const getReleaseByIdInternal = internalQuery({
  args: { releaseId: v.id("packageReleases") },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.releaseId);
  },
});

export const getPackageByIdInternal = internalQuery({
  args: { packageId: v.id("packages") },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.packageId);
  },
});

export const getReleaseByPackageAndVersionInternal = internalQuery({
  args: {
    packageId: v.id("packages"),
    version: v.string(),
  },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("packageReleases")
      .withIndex("by_package_version", (q) =>
        q.eq("packageId", args.packageId).eq("version", args.version),
      )
      .unique();
  },
});

export const getReleasesByIdsInternal = internalQuery({
  args: { releaseIds: v.array(v.id("packageReleases")) },
  handler: async (ctx, args) => {
    return (
      await Promise.all(
        args.releaseIds.map(async (releaseId) => {
          const release = await ctx.db.get(releaseId);
          return release && !release.softDeletedAt ? release : null;
        }),
      )
    ).filter(Boolean);
  },
});

export const getPackageReleaseScanBackfillBatchInternal = internalQuery({
  args: {
    cursor: v.optional(v.number()),
    batchSize: v.optional(v.number()),
    prioritizeRecent: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const batchSize = Math.max(1, Math.min(args.batchSize ?? 50, 200));
    const cursor = args.cursor ?? 0;
    const prioritizeRecent = args.prioritizeRecent ?? true;

    // Each candidate can read a near-1 MiB release and parent package.
    const backlogCandidateLimit = Math.min(
      batchSize * 3,
      MAX_PACKAGE_RELEASE_SCAN_BACKLOG_CANDIDATES,
    );
    const releases = prioritizeRecent
      ? await ctx.db
          .query("packageReleases")
          .order("desc")
          .take(Math.min(batchSize * 2, MAX_PACKAGE_RELEASE_SCAN_RECENT_CANDIDATES))
      : await ctx.db
          .query("packageReleases")
          .withIndex("by_creation_time", (q) => q.gt("_creationTime", cursor))
          .order("asc")
          .take(backlogCandidateLimit);

    const results: Array<{
      releaseId: Id<"packageReleases">;
      packageId: Id<"packages">;
    }> = [];
    let nextCursor = cursor;

    for (const release of releases) {
      if (!prioritizeRecent) nextCursor = release._creationTime;
      if (results.length >= batchSize) break;
      // Prepublication owns retained releases, including exhausted failed attempts.
      if (!isPublishedPackageRelease(release)) continue;

      const pkg = await ctx.db.get(release.packageId);
      if (!pkg || pkg.softDeletedAt || pkg.family === "skill") continue;

      // Automatic plugin backfill supplements reports, never replaces a historical
      // ClawScan verdict (including a missing/error verdict).
      const needsReport = isSingleScanPlugin(pkg.family)
        ? !release.endorAnalysis || release.endorAnalysis.status === "failed"
        : !release.llmAnalysis || release.llmAnalysis.status === "error";
      if (!needsReport) continue;

      results.push({
        releaseId: release._id,
        packageId: release.packageId,
      });
    }

    return {
      releases: results,
      nextCursor,
      done: prioritizeRecent ? false : releases.length < backlogCandidateLimit,
    };
  },
});

function buildGitHubActionsPublishActor(
  publishToken: Doc<"packagePublishTokens">,
): Extract<PackagePublishActor, { kind: "github-actions" }> {
  return {
    kind: "github-actions",
    repository: publishToken.repository,
    workflow: publishToken.workflowFilename,
    runId: publishToken.runId,
    runAttempt: publishToken.runAttempt,
    sha: publishToken.sha,
  };
}

function resolveTrustedPublishSource(
  payload: ServerPackagePublishRequest,
  publishToken: Doc<"packagePublishTokens">,
): ServerPackagePublishRequest["source"] {
  const source = payload.source;
  const sourceRepository = publishToken.candidateRepository ?? publishToken.repository;
  const sourceSha = publishToken.candidateSha ?? publishToken.sha;
  // Split-candidate credentials pin both fields to the candidate SHA; ordinary credentials
  // preserve the verified workflow ref while still binding the commit to its authorized SHA.
  const sourceRef = publishToken.candidateSha ?? publishToken.ref;
  if (source && source.kind !== "github") {
    throw new ConvexError("Trusted publishes only support GitHub source metadata");
  }
  const requestedRepo =
    typeof source?.repo === "string" && source.repo.trim()
      ? (normalizeGitHubRepository(source.repo) ?? source.repo.trim())
      : undefined;
  if (requestedRepo && requestedRepo !== sourceRepository) {
    throw new ConvexError("Trusted publish source repo must match the verified GitHub repository");
  }
  if (source?.commit && source.commit !== sourceSha) {
    throw new ConvexError("Trusted publish source commit must match the authorized source commit");
  }
  if (source?.ref && source.ref !== sourceRef) {
    throw new ConvexError("Trusted publish source ref must match the authorized source ref");
  }
  const path = source?.path?.trim() || ".";
  return {
    kind: "github",
    url: `https://github.com/${sourceRepository}`,
    repo: sourceRepository,
    ref: sourceRef,
    commit: sourceSha,
    path,
    importedAt: source?.importedAt ?? Date.now(),
  };
}

function doesTrustedPublisherMatchPublishToken(
  trustedPublisher: PackageTrustedPublisherDoc | null,
  publishToken: Doc<"packagePublishTokens">,
) {
  return Boolean(
    trustedPublisher &&
    trustedPublisher.packageId === publishToken.packageId &&
    trustedPublisher.provider === publishToken.provider &&
    trustedPublisher.repository === publishToken.repository &&
    trustedPublisher.repositoryId === publishToken.repositoryId &&
    trustedPublisher.repositoryOwner === publishToken.repositoryOwner &&
    trustedPublisher.repositoryOwnerId === publishToken.repositoryOwnerId &&
    trustedPublisher.workflowFilename === publishToken.workflowFilename &&
    trustedPublisher.environment === publishToken.environment,
  );
}

function assertOpenClawPublishAuthorizationVersion(token: {
  repository?: string;
  authorizationVersion?: number;
}) {
  if (token.repository === "openclaw/openclaw" && token.authorizationVersion !== 2) {
    throw new ConvexError("OpenClaw trusted publishes require authorization version 2");
  }
}

async function reverifyOpenClawAuthorizationBeforePublish(
  auth: PackagePublishAuthContext,
  transaction: {
    name: string;
    version: string;
    inventoryDigest: string;
  },
) {
  if (auth.kind !== "github-actions" || auth.publishToken.repository !== "openclaw/openclaw")
    return;
  assertOpenClawPublishAuthorizationVersion(auth.publishToken);
  await reverifyOpenClawAuthorizationEvidence(auth.publishToken, transaction, "submission");
}

async function reverifyOpenClawAuthorizationEvidence(
  token: Doc<"packagePublishTokens">,
  transaction: {
    name: string;
    version: string;
    inventoryDigest: string;
  },
  requiredParentState: "submission" | "terminal",
) {
  if (
    !token.trustedToolingIdentityJson ||
    !token.authorizationTransactionKey ||
    !token.authorizationKey ||
    !token.authorizationArtifactId ||
    !token.authorizationArtifactDigest
  ) {
    throw new ConvexError("OpenClaw trusted publish authorization evidence is incomplete");
  }
  const authorization = await verifyOpenClawPublishAuthorization({
    rawIdentity: token.trustedToolingIdentityJson,
    packageName: transaction.name,
    version: transaction.version,
    inventoryDigest: transaction.inventoryDigest,
    requiredParentState,
    oidc: {
      repository: token.repository,
      repositoryId: token.repositoryId,
      repositoryOwner: token.repositoryOwner,
      repositoryOwnerId: token.repositoryOwnerId,
      workflowFilename: token.workflowFilename,
      workflowName: token.workflowFilename,
      workflowRef: `${token.repository}/.github/workflows/${token.workflowFilename}@${token.ref}`,
      environment: token.environment,
      runnerEnvironment: "github-hosted",
      eventName: "workflow_dispatch",
      sha: token.sha,
      ref: token.ref,
      refType: token.refType,
      actor: token.actor,
      actorId: token.actorId,
      runId: token.runId,
      runAttempt: token.runAttempt,
    },
  });
  if (
    token.authorizationTransactionKey !== authorization.transactionKey ||
    token.authorizationKey !== `${token.authorizationTransactionKey}:publish` ||
    token.authorizationArtifactId !== authorization.artifactId ||
    token.authorizationArtifactDigest !== authorization.artifactDigest ||
    token.authorizationRoute !== authorization.authorizationRoute ||
    token.candidateRepository !== authorization.identity.candidateRepository ||
    token.candidateSha !== authorization.identity.candidateSha ||
    token.parentRepository !== authorization.identity.parentRepository ||
    token.parentWorkflow !== authorization.identity.parentWorkflow ||
    token.parentRunId !== authorization.identity.parentRunId ||
    token.parentRunAttempt !== authorization.identity.parentRunAttempt
  ) {
    throw new ConvexError("OpenClaw trusted publish authorization evidence changed after mint");
  }
}

async function reverifyStagedOpenClawAuthorizationBeforeFinalize(
  ctx: ActionCtx,
  claim: {
    attemptId: Id<"publishAttempts">;
    packageId?: Id<"packages">;
    packageFollowup: unknown;
  },
  claimId: string,
) {
  if (manualPackageRecovery(claim.packageFollowup)) {
    return { manualRecoveryAttemptId: claim.attemptId, manualRecoveryClaimId: claimId };
  }
  const followup = claim.packageFollowup as {
    packageName?: string;
    version?: string;
    trustedPublishTokenId?: Id<"packagePublishTokens">;
    trustedPublishInventoryDigest?: string;
    trustedPublishAuthorizationVersion?: number;
    githubActionsAudit?: { repository?: string };
  };
  const token = followup.trustedPublishTokenId
    ? await runQueryRef<Doc<"packagePublishTokens"> | null>(
        ctx,
        internalRefs.packagePublishTokens.getByIdInternal,
        { tokenId: followup.trustedPublishTokenId },
      )
    : null;
  assertOpenClawPublishAuthorizationVersion({
    repository: followup.githubActionsAudit?.repository ?? token?.repository,
    authorizationVersion: followup.trustedPublishAuthorizationVersion,
  });
  if (followup.trustedPublishAuthorizationVersion !== 2) return undefined;
  if (!followup.trustedPublishTokenId) {
    throw new ConvexError("Staged OpenClaw publish authorization token is missing");
  }
  // Staging already consumed this exact transaction. Finalization may outlive
  // the short token TTL, so durable consumed evidence replaces expiry here.
  if (
    !token ||
    token.repository !== "openclaw/openclaw" ||
    token.authorizationVersion !== 2 ||
    !token.consumedAt ||
    token.revokedAt ||
    token.packageId !== claim.packageId ||
    token.version !== followup.version ||
    !token.inventoryDigest ||
    token.inventoryDigest !== followup.trustedPublishInventoryDigest ||
    !followup.packageName
  ) {
    throw new ConvexError("Staged OpenClaw publish authorization no longer matches the release");
  }
  await reverifyOpenClawAuthorizationEvidence(
    token,
    {
      name: followup.packageName,
      version: followup.version,
      inventoryDigest: token.inventoryDigest,
    },
    "terminal",
  );
  return {
    trustedPublishTokenId: token._id,
    trustedPublishInventoryDigest: token.inventoryDigest,
    trustedPublishAuthorizationVersion: 2 as const,
  };
}

function packageInspectorWarningDedupeKey(
  warning: Pick<PackageInspectorFinding, "id" | "code" | "message" | "evidence" | "fixture"> & {
    inspectorVersion?: string;
    targetOpenClawVersion?: string;
  },
) {
  return JSON.stringify([
    warning.id ?? "",
    warning.code,
    warning.message,
    warning.fixture ?? "",
    warning.evidence ?? [],
    warning.inspectorVersion ?? "",
    warning.targetOpenClawVersion ?? "",
  ]);
}

function normalizeStoredPluginCategoryOverride(categories: readonly string[] | undefined) {
  if (categories === undefined) return undefined;
  try {
    return normalizePluginCategories(categories);
  } catch {
    return undefined;
  }
}

function readCompanionManifest(entries: { path: string; bytes: Uint8Array }[], path: string) {
  const matches = entries.filter((entry) => entry.path === path);
  if (matches.length !== 1 || matches[0].bytes.byteLength > 256 * 1024) return undefined;
  try {
    return maybeParseJson(new TextDecoder("utf-8", { fatal: true }).decode(matches[0].bytes));
  } catch {
    // These files supply optional listing links; they aren't the manifest selected for publication.
    return undefined;
  }
}

async function withSkillMarkdownTextsForManifestSummary(
  ctx: Pick<ActionCtx, "storage">,
  files: ReturnType<typeof normalizePublishFiles>,
  pluginManifest: unknown,
  mcpInventoryPath?: string,
) {
  const themeSources = new Set(declaredThemeSourcePaths(pluginManifest));
  const summaryFiles: Array<
    (typeof files)[number] & {
      text?: string;
    }
  > = [];
  for (const file of files) {
    const lower = file.path.toLowerCase();
    if (file.path === mcpInventoryPath && file.size <= MAX_BUNDLE_MCP_INVENTORY_BYTES) {
      // A referenced MCP config is optional inventory, not validation or runtime configuration.
      const text = await readStorageText(ctx, file.storageId, {
        maxBytes: MAX_BUNDLE_MCP_INVENTORY_BYTES,
        strictUtf8: true,
      }).catch(() => undefined);
      summaryFiles.push(text ? { ...file, text } : file);
    } else if (
      lower === "skill.md" ||
      lower.endsWith("/skill.md") ||
      (themeSources.has(file.path) && file.size <= MAX_THEME_SOURCE_BYTES)
    ) {
      summaryFiles.push({
        ...file,
        text: await readStorageText(ctx, file.storageId),
      });
    } else {
      summaryFiles.push(file);
    }
  }
  return summaryFiles;
}

async function publishPackageImpl(
  ctx: Parameters<typeof requireGitHubAccountAge>[0] &
    Pick<ActionCtx, "storage" | "scheduler" | "runAction">,
  auth: PackagePublishAuthContext,
  rawPayload: unknown,
  options: PackagePublishOptions = {},
) {
  // Only publication validates with the schema library. Loading it here keeps every other
  // function in this module, including public package reads, from evaluating it.
  const {
    ServerPackagePublishRequestSchema,
    parseAgentPluginManifest,
    parseArk,
    resolvePluginLinks,
    templateBundledMetadataPaths,
    validateTemplatePackageContents,
  } = await import("clawhub-schema");
  const payload = parseArk<ServerPackagePublishRequest>(
    ServerPackagePublishRequestSchema,
    rawPayload,
    "Package publish payload",
  );
  if (payload.family === "skill") {
    throw new ConvexError("Skill packages must use the skills publish flow");
  }
  const family = toStoredPackageFamily(payload.family);
  const name = normalizePackageName(payload.name);
  if (payload.family === "template" && payload.name !== name) {
    throw new ConvexError(`Template package name must use canonical form ${name}`);
  }
  const version = assertPackageVersion(family, payload.version);
  if (family === "claw") {
    if (payload.artifact?.kind !== "npm-pack") {
      throw new ConvexError(
        "Template publication requires an already-built package tarball (.tgz)",
      );
    }
    const expectedArtifactSha256 = payload.expectedArtifactSha256?.trim().toLowerCase();
    if (!expectedArtifactSha256) {
      throw new ConvexError("Template publication requires expectedArtifactSha256");
    }
    if (!/^[a-f0-9]{64}$/.test(expectedArtifactSha256)) {
      throw new ConvexError(
        "Template expectedArtifactSha256 must be a 64-character SHA-256 hex digest",
      );
    }
    if (!/^[a-f0-9]{64}$/.test(payload.artifact.sha256)) {
      throw new ConvexError(
        "Template artifact SHA-256 must be a 64-character lowercase hex digest",
      );
    }
    if (expectedArtifactSha256 !== payload.artifact.sha256) {
      throw new ConvexError(
        `Template artifact SHA-256 mismatch: expected ${expectedArtifactSha256}, got ${payload.artifact.sha256}`,
      );
    }
  }
  const existingPackage = await runQueryRef<Doc<"packages"> | null>(
    ctx,
    internalRefs.packages.getPackageByNameInternal,
    { name },
  );
  const existingTrustedPublisher = existingPackage
    ? await runQueryRef<PackageTrustedPublisherDoc | null>(
        ctx,
        internalRefs.packages.getTrustedPublisherByPackageIdInternal,
        { packageId: existingPackage._id },
      )
    : null;

  let actorUserId: Id<"users">;
  let ownerUserId: Id<"users">;
  let ownerPublisherId: Id<"publishers"> | undefined;
  let publishActor: PackagePublishActor;
  let effectiveSource = payload.source;
  const manualOverrideReason = normalizeManualOverrideReason(payload.manualOverrideReason);

  if (auth.kind === "github-actions") {
    if (!existingPackage) {
      throw new ConvexError("First publish must be manual by a logged-in package owner");
    }
    if (auth.publishToken.packageId !== existingPackage._id) {
      throw new ConvexError("Trusted publish token does not match the target package");
    }
    if (auth.publishToken.version !== version) {
      throw new ConvexError("Trusted publish token does not match the target version");
    }
    if (payload.ownerHandle?.trim()) {
      throw new ConvexError("Trusted publishes must not override the package owner");
    }
    if (payload.channel && payload.channel !== existingPackage.channel) {
      throw new ConvexError("Trusted publishes must not change the package channel");
    }
    actorUserId = existingPackage.ownerUserId;
    ownerUserId = existingPackage.ownerUserId;
    ownerPublisherId = existingPackage.ownerPublisherId;
    publishActor = buildGitHubActionsPublishActor(auth.publishToken);
    effectiveSource = resolveTrustedPublishSource(payload, auth.publishToken);
  } else {
    actorUserId = auth.actorUserId;
    await requireGitHubAccountAge(ctx, actorUserId);
    const actor = await runQueryRef<Doc<"users"> | null>(ctx, internalRefs.users.getByIdInternal, {
      userId: actorUserId,
    });
    const ownerMismatch = getPackageScopeOwnerMismatch(name, payload.ownerHandle);
    if (ownerMismatch) throw new ConvexError(ownerMismatch.message);
    const scopedOwnerHandle = inferOwnerHandleFromScopedPackageName(name);
    const ownerHandle = normalizePublisherHandle(payload.ownerHandle) ?? scopedOwnerHandle;
    let ownerTarget: {
      publisherId: Id<"publishers">;
      linkedUserId?: Id<"users">;
    } | null;
    try {
      ownerTarget = await runMutationRef<{
        publisherId: Id<"publishers">;
        linkedUserId?: Id<"users">;
      } | null>(ctx, internalRefs.publishers.resolvePublishTargetForUserInternal, {
        actorUserId,
        ownerHandle,
        minimumRole: "publisher",
      });
    } catch (error) {
      if (scopedOwnerHandle && error instanceof Error) {
        if (/not found/i.test(error.message)) {
          let legacyPersonalOwnerHandle: string | undefined;
          if (existingPackage && actor && existingPackage.ownerUserId === actor._id) {
            if (existingPackage.ownerPublisherId) {
              const existingOwnerPublisher = await runQueryRef<Doc<"publishers"> | null>(
                ctx,
                internalRefs.publishers.getByIdInternal,
                { publisherId: existingPackage.ownerPublisherId },
              );
              if (
                existingOwnerPublisher?.kind === "user" &&
                existingOwnerPublisher.linkedUserId === actor._id
              ) {
                legacyPersonalOwnerHandle = normalizePublisherHandle(existingOwnerPublisher.handle);
              }
            } else {
              legacyPersonalOwnerHandle = normalizePublisherHandle(actor.handle);
            }
          }
          throw new ConvexError(
            getScopedPackageMissingPublisherMessage({
              scopedOwnerHandle,
              packageName: name,
              legacyPersonalOwnerHandle,
            }),
          );
        }
        if (/forbidden|publish access/i.test(error.message)) {
          throw new ConvexError(
            getScopedPackagePublishAccessMessage({ scopedOwnerHandle, packageName: name }),
          );
        }
      }
      throw error;
    }
    ownerUserId = ownerTarget?.linkedUserId ?? actorUserId;
    ownerPublisherId = ownerTarget?.publisherId;
    if (existingTrustedPublisher && !manualOverrideReason && actor?.role !== "admin") {
      throw new ConvexError(
        "Manual publishes for packages with trusted publisher config require manualOverrideReason",
      );
    }
    publishActor = { kind: "user", userId: actorUserId };
  }

  if (family === "claw" && ownerPublisherId) {
    const ownerPublisher = await runQueryRef<Doc<"publishers"> | null>(
      ctx,
      internalRefs.publishers.getByIdInternal,
      { publisherId: ownerPublisherId },
    );
    if (!ownerPublisher || ownerPublisher.deletedAt || ownerPublisher.deactivatedAt) {
      throw new ConvexError("Template package owner publisher is unavailable");
    }
    const ownerMismatch = getPackageScopeOwnerMismatch(name, ownerPublisher.handle);
    if (ownerMismatch) throw new ConvexError(ownerMismatch.message);
  }

  const { files, legacyZipEntries } = await verifyPublishFileStorageMetadata(
    ctx,
    normalizePublishFiles(payload.files),
  );
  const inventoryDigest = await buildPackageInventoryDigest(files);
  if (
    auth.kind === "github-actions" &&
    auth.publishToken.inventoryDigest !== undefined &&
    auth.publishToken.inventoryDigest !== inventoryDigest
  ) {
    throw new ConvexError("Published package inventory does not match the minted authorization");
  }
  if (payload.artifact?.kind !== "npm-pack") {
    const oversizedFile = findOversizedPublishFile(files);
    if (oversizedFile) {
      throw new ConvexError(getPublishFileSizeError(oversizedFile.path));
    }
  }
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes > MAX_PUBLISH_TOTAL_BYTES) {
    throw new ConvexError(getPublishTotalSizeError("package"));
  }
  const integritySha256 = await hashSkillFiles(
    files.map((file) => ({ path: file.path, sha256: file.sha256 })),
  );
  const publishedArtifactSha256 = family === "claw" ? payload.artifact?.sha256 : undefined;
  const attemptArtifactFingerprint = publishedArtifactSha256 ?? integritySha256;
  // Settle retries before the scans, Plugin Inspector, and classification run again.
  const settled = await settleExistingStagedPackagePublication(ctx, {
    auth,
    existingPackage,
    family,
    name,
    version,
    actorUserId,
    ownerUserId,
    ownerPublisherId,
    artifactFingerprint: attemptArtifactFingerprint,
    publishedArtifactSha256,
    // Plugin scan attempts are keyed by file inventory, but an exact-byte
    // portal retry must not receive a receipt for different modes/signatures.
    expectedReleaseArchiveSha256: options.portalArchiveSha256,
  });
  if (settled) return settled;
  // A validated root ZIP already is the download artifact. Don't re-pack it:
  // signatures over the container and executable permission bits would change.
  const sourceZip = options.verifiedPortalZip;
  const legacyZipBytes = sourceZip ? null : buildDeterministicPackageZip(legacyZipEntries);
  const legacyZipSha256 = sourceZip?.sha256 ?? (await sha256Hex(legacyZipBytes!));

  if (family === "code-plugin" && (!effectiveSource?.repo || !effectiveSource?.commit)) {
    throw new ConvexError("Code plugins require source repo and commit metadata");
  }

  const packageJsonEntry = await readOptionalTextFile(
    ctx,
    files,
    (path) => path === "package.json",
    family === "claw"
      ? {
          exactPath: true,
          maxBytes: 256 * 1024,
          label: "Template package.json",
          strictUtf8: true,
        }
      : { exactPath: true, maxBytes: 256 * 1024, label: "Plugin package.json", strictUtf8: true },
  );
  const pluginManifestEntry = await readOptionalTextFile(
    ctx,
    files,
    (path) => path === "openclaw.plugin.json",
    { exactPath: true, maxBytes: 256 * 1024, label: "Native plugin manifest", strictUtf8: true },
  );
  const manifestPaths = files.map((file) => file.path);
  const manifestReadOptions = {
    exactPath: true,
    maxBytes: 256 * 1024,
    label: "Bundle plugin manifest",
    strictUtf8: true,
  };
  // A bare plugin.json is an Agent marker only after inspecting the document. Don't parse an
  // unrelated root companion in native or higher-precedence bundles.
  const agentManifestEntry =
    family === "bundle-plugin" && !pluginManifestEntry && !findPluginBundleManifest(manifestPaths)
      ? await readOptionalTextFile(
          ctx,
          files,
          (path) => path === "plugin.json",
          manifestReadOptions,
        )
      : undefined;
  const rootPluginJson = maybeParseJson(agentManifestEntry?.text);
  const selectedManifest = (() => {
    if (family === "claw") return undefined;
    try {
      return selectPluginManifest({
        family,
        paths: manifestPaths,
        rootPluginJson,
        bundleFormat: payload.bundle?.format,
      });
    } catch (error) {
      throw new ConvexError(error instanceof Error ? error.message : "Invalid plugin family");
    }
  })();
  const detectedBundleFormat = selectedManifest?.format;
  // Compatibility comes only from the verified inventory, never metadata claims.
  // An unrelated or invalid companion must not block existing plugin formats.
  const agentRoots =
    family === "claw" ? [] : legacyZipEntries.filter(({ path }) => path === "plugin.json");
  const agentPlugin =
    agentRoots.length === 1 ? parseAgentPluginManifest(agentRoots[0].bytes) : undefined;
  // Legacy 1.0 bundles retain their existing publication path; only fully validated
  // releases receive the separate AI Catalog compatibility marker.
  if (
    detectedBundleFormat === "agent" &&
    isAgentPluginV11(rootPluginJson) &&
    !agentPlugin &&
    !parseAgentPluginManifest(agentRoots.length === 1 ? agentRoots[0].bytes : undefined, "publish")
  ) {
    throw new ConvexError("plugin.json must match a supported Agent Plugins schema");
  }
  const bundleManifestEntry =
    family === "bundle-plugin" && selectedManifest && detectedBundleFormat !== "agent"
      ? await readOptionalTextFile(
          ctx,
          files,
          (path) => path === selectedManifest.path,
          manifestReadOptions,
        )
      : undefined;
  const readmeEntry = await readOptionalTextFile(
    ctx,
    files,
    (path) => path === "readme.md" || path === "readme.mdx",
  );

  const packageJson = maybeParseJson(packageJsonEntry?.text);
  const declaredTemplateManifestPath =
    family === "claw" &&
    packageJson &&
    typeof packageJson.openclaw === "object" &&
    packageJson.openclaw !== null &&
    !Array.isArray(packageJson.openclaw) &&
    typeof (packageJson.openclaw as Record<string, unknown>).template === "string"
      ? ((packageJson.openclaw as Record<string, unknown>).template as string)
      : undefined;
  const templateManifestEntry = declaredTemplateManifestPath
    ? await readOptionalTextFile(ctx, files, (path) => path === declaredTemplateManifestPath, {
        exactPath: true,
        maxBytes: 1024 * 1024,
        label: "Template manifest",
        strictUtf8: true,
      })
    : null;
  const pluginManifest = maybeParseJson(pluginManifestEntry?.text);
  const bundleManifest =
    detectedBundleFormat === "agent" ? rootPluginJson : maybeParseJson(bundleManifestEntry?.text);
  const bundlePresentation = resolveBundleReleasePresentation(
    detectedBundleFormat,
    bundleManifest,
    pluginManifest,
    payload.displayName,
  );
  const displayName = payload.displayName?.trim() || bundlePresentation?.displayName || name;
  const storedPackageJson = toConvexSafeJsonValue(packageJson, {
    maxDepth: MAX_STORED_PACKAGE_METADATA_DEPTH,
  });
  const storedPluginManifest = toConvexSafeJsonValue(pluginManifest, {
    maxDepth: MAX_STORED_PACKAGE_METADATA_DEPTH,
  });
  const storedBundleManifest = toConvexSafeJsonValue(bundleManifest, {
    maxDepth: MAX_STORED_PACKAGE_METADATA_DEPTH,
  });
  if (family !== "claw" && packageJson) ensurePluginNameMatchesPackage(name, packageJson);
  if (family === "code-plugin" && !pluginManifest) {
    throw new ConvexError("openclaw.plugin.json is required for plugin packages");
  }
  const templateTextByPath = new Map<string, string>();
  if (templateManifestEntry) {
    templateTextByPath.set(templateManifestEntry.file.path, templateManifestEntry.text);
    for (const path of templateBundledMetadataPaths(
      templateManifestEntry.text,
      templateManifestEntry.file.path,
      files.map((file) => file.path),
    )) {
      const entry = await readOptionalTextFile(ctx, files, (candidate) => candidate === path, {
        exactPath: true,
        maxBytes: 1024 * 1024,
        label: "Bundled Template metadata",
        strictUtf8: true,
      });
      if (entry) templateTextByPath.set(path, entry.text);
    }
  }
  if (family === "claw") {
    const bootstrapEntry = await readOptionalTextFile(
      ctx,
      files,
      (path) => path === "BOOTSTRAP.md",
      {
        exactPath: true,
        maxBytes: 2 * 1024 * 1024,
        label: "Template BOOTSTRAP.md",
        strictUtf8: true,
      },
    );
    if (bootstrapEntry) {
      templateTextByPath.set(bootstrapEntry.file.path, bootstrapEntry.text);
    }
  }
  const templateValidationFiles = files.map((file) => ({
    path: file.path,
    size: file.size,
    ...(templateTextByPath.has(file.path) ? { text: templateTextByPath.get(file.path) } : {}),
  }));
  const templatePackage =
    family === "claw"
      ? validateTemplatePackageContents({
          packageName: name,
          version,
          packageJson,
          files: templateValidationFiles,
        })
      : null;
  if (templatePackage && !templatePackage.ok) {
    throw new ConvexError(
      `Invalid Template package: ${templatePackage.issues
        .map((entry) => `${entry.path}: ${entry.message}`)
        .join(" ")}`,
    );
  }
  const validatedTemplate = templatePackage?.ok ? templatePackage.value : undefined;
  if (family === "code-plugin") {
    const validation = validateOpenClawExternalCodePluginPackageContents(
      packageJson,
      files.map((file) => file.path),
    );
    if (validation.issues.length > 0) {
      throw new ConvexError(validation.issues.map((issue) => issue.message).join(" "));
    }
  }
  if (payload.artifact?.kind === "npm-pack") {
    if (!packageJson) throw new ConvexError("ClawPack must contain package.json");
    const declaredVersion =
      typeof packageJson.version === "string" ? packageJson.version.trim() : "";
    if (declaredVersion !== version) {
      throw new ConvexError(`ClawPack package.json version must match ${version}`);
    }
  }

  const bundleArtifacts =
    family === "bundle-plugin"
      ? extractBundlePluginArtifacts({
          packageName: name,
          packageJson,
          pluginManifest,
          bundleManifest,
          bundleMetadata:
            payload.bundle || detectedBundleFormat
              ? {
                  ...payload.bundle,
                  format: payload.bundle?.format ?? detectedBundleFormat,
                }
              : undefined,
          source: effectiveSource,
        })
      : null;

  const codeArtifacts =
    family === "code-plugin"
      ? extractCodePluginArtifacts({
          packageName: name,
          packageJson:
            packageJson ??
            (() => {
              throw new ConvexError("package.json is required for code plugins");
            })(),
          pluginManifest:
            pluginManifest ??
            (() => {
              throw new ConvexError("openclaw.plugin.json is required for plugin packages");
            })(),
          source: effectiveSource,
        })
      : null;

  const summary =
    validatedTemplate?.summary.agent.description ||
    validatedTemplate?.summary.agent.name ||
    bundlePresentation?.shortDescription ||
    summarizePackageForSearch({
      packageName: name,
      packageJson,
      readmeText: readmeEntry?.text ?? null,
    });
  let categories: string[];
  let categoryClassification: PluginCategoryClassification | undefined;
  let normalizedTopics: string[];
  try {
    if (family === "code-plugin" || family === "bundle-plugin") {
      const evidence = {
        name,
        pluginManifest: storedPluginManifest,
        packageJson: storedPackageJson,
        bundleManifest: family === "bundle-plugin" ? storedBundleManifest : undefined,
      };
      const assignment = await classifyPluginCategories({
        ...evidence,
        documentation: await readPluginCategoryDocumentation(ctx, { ...evidence, files }),
      });
      categories = assignment.categories;
      categoryClassification = assignment.classification;
    } else if (family === "claw") {
      if (!validatedTemplate)
        throw new Error("Template package must be validated before classification");
      categories = await classifyTemplateCategories({
        name,
        manifest: validatedTemplate.manifest,
        documentation: templateManifestEntry?.text,
      });
    } else {
      const declaredCategories =
        payload.categories ?? normalizeStoredPluginCategoryOverride(existingPackage?.categories);
      categories = declaredCategories ?? [];
    }
    normalizedTopics = normalizeCatalogTopics(
      payload.topics ?? existingPackage?.topics ?? bundlePresentation?.topics,
    );
  } catch (error) {
    throw new ConvexError(error instanceof Error ? error.message : "Invalid catalog metadata");
  }
  const topics = normalizedTopics.length ? normalizedTopics : undefined;
  const ownerPublisher = ownerPublisherId
    ? await runQueryRef<Doc<"publishers"> | null>(ctx, internalRefs.publishers.getByIdInternal, {
        publisherId: ownerPublisherId,
      })
    : null;
  const trustedOpenClawPlugin =
    !options.requireSecurityChecks &&
    !files.some((file) => file.path === "clawhub-mcp.json") &&
    isTrustedOpenClawPluginPackage({
      family,
      normalizedName: name,
      ownerPublisher,
    });
  const verificationSource = codeArtifacts?.verification ?? bundleArtifacts?.verification;
  const initialScanStatus = trustedOpenClawPlugin ? "clean" : "pending";
  const verification = verificationSource
    ? {
        ...verificationSource,
        trustedOpenClawPlugin: trustedOpenClawPlugin || undefined,
        scanStatus: initialScanStatus,
      }
    : undefined;
  const icon = validatedTemplate
    ? await resolveTemplatePackageIcon(ctx, { files, manifest: validatedTemplate.manifest })
    : await resolvePackageIcon(ctx, {
        files,
        bundleIconPaths: bundlePresentation?.iconPaths,
        ...(trustedOpenClawPlugin ? { trustedSource: verification } : {}),
      });
  const derivedManifestSummary =
    family === "claw"
      ? undefined
      : derivePluginManifestSummary({
          pluginManifest: pluginManifest ?? bundleManifest ?? {},
          ...(bundleManifest
            ? {
                skillManifest: bundleManifest,
                bundleFormat: detectedBundleFormat,
                bundlePresentation,
              }
            : {}),
          compatibility: codeArtifacts?.compatibility ?? bundleArtifacts?.compatibility,
          ...(family === "code-plugin" || family === "bundle-plugin" ? { categories } : {}),
          files: await withSkillMarkdownTextsForManifestSummary(
            ctx,
            files,
            pluginManifest ?? bundleManifest,
            bundleMcpInventoryPath(detectedBundleFormat, bundleManifest),
          ),
        });
  const themes = await withThemeBackgrounds(ctx, {
    pluginManifest: pluginManifest ?? bundleManifest,
    files,
    themes: derivedManifestSummary?.themes,
  });
  const linkManifest = (format: "codex" | "claude" | "agent", path: string) =>
    detectedBundleFormat === format
      ? bundleManifest
      : readCompanionManifest(legacyZipEntries, path);
  const agentLinkManifest =
    derivedManifestSummary && (agentPlugin ?? linkManifest("agent", "plugin.json"));
  const pluginManifestSummary = derivedManifestSummary && {
    ...derivedManifestSummary,
    ...resolvePluginLinks({
      openclaw: pluginManifest,
      codex: linkManifest("codex", ".codex-plugin/plugin.json"),
      claude: linkManifest("claude", ".claude-plugin/plugin.json"),
      // An unrelated root plugin.json is not an Agent Plugins manifest.
      agentPlugins: isAgentPluginManifest(agentLinkManifest) ? agentLinkManifest : undefined,
    }),
    ...(themes ? { themes } : {}),
    ...(icon ? { icon } : {}),
  };

  const packageInsertArgs = {
    actorUserId,
    ownerUserId,
    ownerPublisherId,
    publishActor,
    name,
    displayName,
    family,
    version,
    changelog: payload.changelog.trim(),
    tags: payload.tags?.map((tag: string) => tag.trim()).filter(Boolean) ?? ["latest"],
    summary,
    ...(icon ? { icon } : {}),
    categories,
    topics,
    sourceRepo: effectiveSource?.repo || effectiveSource?.url,
    runtimeId: codeArtifacts?.runtimeId ?? bundleArtifacts?.runtimeId,
    channel: payload.channel,
    compatibility: codeArtifacts?.compatibility ?? bundleArtifacts?.compatibility,
    verification,
    files,
    integritySha256,
    sha256hash: legacyZipSha256,
    artifactKind: payload.artifact?.kind ?? ("legacy-zip" as const),
    clawpackStorageId:
      (payload.artifact?.storageId as Id<"_storage"> | undefined) ?? sourceZip?.storageId,
    clawpackSha256: payload.artifact?.sha256 ?? legacyZipSha256,
    clawpackSize: payload.artifact?.size ?? sourceZip?.size ?? legacyZipBytes!.byteLength,
    clawpackFormat: payload.artifact?.format,
    npmIntegrity: payload.artifact?.npmIntegrity,
    npmShasum: payload.artifact?.npmShasum,
    npmTarballName: payload.artifact?.npmTarballName,
    npmUnpackedSize: payload.artifact?.npmUnpackedSize,
    npmFileCount: payload.artifact?.npmFileCount,
    allowExistingRelease:
      auth.kind === "github-actions" ||
      (auth.kind === "user" && manualOverrideReason?.startsWith("GitHub Actions ")),
    extractedPackageJson: storedPackageJson,
    extractedPluginManifest: storedPluginManifest,
    normalizedBundleManifest: family === "bundle-plugin" ? storedBundleManifest : undefined,
    bundleManifestFormat: detectedBundleFormat,
    agentPluginSchema: agentPlugin?.$schema,
    pluginManifestSummary,
    categoryClassification,
    clawManifestSummary: validatedTemplate?.summary,
    templateInventory: validatedTemplate?.inventory,
    source: effectiveSource,
    trustedPublishTokenId: auth.kind === "github-actions" ? auth.publishToken._id : undefined,
    trustedPublishInventoryDigest: auth.kind === "github-actions" ? inventoryDigest : undefined,
  };
  // Staged marker files support the publish pipeline, but the display view must describe
  // the exact stored tarball. Unsupported archives retain the existing read-time behavior.
  const displayBinding = family === "claw" ? templateDisplayBinding(name, packageInsertArgs) : null;
  const verifiedDisplay = displayBinding
    ? await (
        await import("./lib/templateDisplayArchive")
      ).readVerifiedTemplateDisplayArchive(ctx.storage, displayBinding)
    : null;
  // This action owns only ZIPs it generates; caller uploads and adopted release archives survive.
  const storeLegacyZipIfNeeded = async () => {
    if (
      !legacyZipBytes ||
      payload.artifact?.kind === "npm-pack" ||
      packageInsertArgs.clawpackStorageId
    ) {
      return undefined;
    }
    const legacyZipStorageId = await ctx.storage.store(
      new Blob(
        [
          legacyZipBytes.buffer.slice(
            legacyZipBytes.byteOffset,
            legacyZipBytes.byteOffset + legacyZipBytes.byteLength,
          ) as ArrayBuffer,
        ],
        { type: "application/zip" },
      ),
    );
    packageInsertArgs.clawpackStorageId = legacyZipStorageId;
    return legacyZipStorageId;
  };
  const insertReleaseOwningLegacyZip = async <
    TResult extends { ok: true; reusedExistingRelease?: boolean },
  >(
    insert: () => Promise<TResult>,
  ) => {
    const legacyZipStorageId = await storeLegacyZipIfNeeded();
    try {
      const { reusedExistingRelease, ...result } = await insert();
      if (!reusedExistingRelease) options.onFilesAdopted?.();
      if (reusedExistingRelease && legacyZipStorageId) {
        // An idempotent retry keeps the old archive instead of adopting this ZIP.
        await ctx.storage.delete(legacyZipStorageId).catch(() => undefined);
      }
      return result;
    } catch (error) {
      if (legacyZipStorageId) {
        await ctx.storage.delete(legacyZipStorageId).catch(() => undefined);
      }
      throw error;
    }
  };

  await reverifyOpenClawAuthorizationBeforePublish(auth, {
    name,
    version,
    inventoryDigest,
  });
  const pendingResult = await insertReleaseOwningLegacyZip(() =>
    runMutationRef<{
      ok: true;
      packageId: Id<"packages">;
      releaseId: Id<"packageReleases">;
      publicationStatus?: "pending" | "published";
      createdNewParent?: boolean;
    }>(ctx, internalRefs.packages.insertReleaseInternal, {
      ...packageInsertArgs,
      ...(displayBinding && verifiedDisplay?.ok
        ? { verifiedTemplateDisplay: { binding: displayBinding, data: verifiedDisplay.data } }
        : {}),
      publicationStatus: "pending",
    }),
  );

  const staged = await runMutationRef<{
    attemptId: Id<"publishAttempts">;
    status: string;
    result?: { ok: true; packageId: Id<"packages">; releaseId: Id<"packageReleases"> };
  }>(ctx, internalRefs.publishAttempts.createPackagePublishAttemptInternal, {
    userId: actorUserId,
    ownerUserId,
    ownerPublisherId,
    packageId: pendingResult.packageId,
    packageReleaseId: pendingResult.releaseId,
    createdNewParent: pendingResult.createdNewParent,
    name,
    displayName,
    version,
    idempotencyKey: buildPackagePublishAttemptIdempotencyKey({
      actorUserId,
      ownerPublisherId,
      ownerUserId,
      name,
      version,
      artifactFingerprint: attemptArtifactFingerprint,
    }),
    artifactFingerprint: attemptArtifactFingerprint,
    files,
    clawpackStorageId: packageInsertArgs.clawpackStorageId,
    scanContext: buildPackagePublishAttemptScanContext(packageInsertArgs),
    packageFollowup: stripUndefinedForStoredPublish({
      ownerUserId,
      ownerPublisherId,
      packageName: name,
      version,
      trustedPublishTokenId: auth.kind === "github-actions" ? auth.publishToken._id : undefined,
      trustedPublishInventoryDigest: auth.kind === "github-actions" ? inventoryDigest : undefined,
      trustedPublishAuthorizationVersion:
        auth.kind === "github-actions" ? auth.publishToken.authorizationVersion : undefined,
      manualOverrideAudit:
        auth.kind === "user" && existingTrustedPublisher && manualOverrideReason
          ? {
              actorUserId,
              version,
              reason: manualOverrideReason,
              trustedPublisher: {
                provider: existingTrustedPublisher.provider,
                repository: existingTrustedPublisher.repository,
                workflowFilename: existingTrustedPublisher.workflowFilename,
                environment: existingTrustedPublisher.environment,
              },
            }
          : undefined,
      githubActionsAudit:
        auth.kind === "github-actions"
          ? {
              actorUserId,
              version,
              repository: auth.publishToken.repository,
              workflowFilename: auth.publishToken.workflowFilename,
              environment: auth.publishToken.environment,
              runId: auth.publishToken.runId,
              runAttempt: auth.publishToken.runAttempt,
              sha: auth.publishToken.sha,
            }
          : undefined,
    }),
  }).catch(async (error) => {
    await runMutationRef(ctx, internalRefs.packages.discardPendingPackagePublicationInternal, {
      packageId: pendingResult.packageId,
      releaseId: pendingResult.releaseId,
      createdNewParent: pendingResult.createdNewParent,
    });
    throw error;
  });
  if (auth.kind === "github-actions" && auth.publishToken.authorizationVersion !== 2) {
    await runMutationRef(ctx, internalRefs.packagePublishTokens.revokeInternal, {
      tokenId: auth.publishToken._id,
    });
  }
  if (staged.status === "finalized" && staged.result) {
    const finalizedResult = {
      ...staged.result,
      publicationStatus: "published" as const,
      ...(publishedArtifactSha256 ? { artifactSha256: publishedArtifactSha256 } : {}),
    };
    return finalizedResult;
  }

  return {
    ok: true as const,
    status: "pending" as const,
    packageId: pendingResult.packageId,
    releaseId: pendingResult.releaseId,
    ...(publishedArtifactSha256 ? { artifactSha256: publishedArtifactSha256 } : {}),
    publicationStatus: "pending" as const,
    attemptId: staged.attemptId,
    packageName: name,
    version,
  };
}

type ExistingPackagePublishAttempt = {
  attemptId: Id<"publishAttempts">;
  status: string;
  reusable: boolean;
  packageId?: Id<"packages">;
  releaseId?: Id<"packageReleases">;
  result?: { ok: true; packageId: Id<"packages">; releaseId: Id<"packageReleases"> };
  error?: string;
  githubActionsRun?: { repository?: string; runId: string; runAttempt: string };
};

// A retry of the exact artifact settles here, before storage scans and the Node
// inspector run again: finalized returns published, a live attempt from the same
// actor (and workflow run) returns pending, and a terminal one says how to recover.
async function settleExistingStagedPackagePublication(
  ctx: Pick<ActionCtx, "runQuery" | "runMutation">,
  args: {
    auth: PackagePublishAuthContext;
    existingPackage: Doc<"packages"> | null;
    family: string;
    name: string;
    version: string;
    actorUserId: Id<"users">;
    ownerUserId: Id<"users">;
    ownerPublisherId?: Id<"publishers">;
    artifactFingerprint: string;
    publishedArtifactSha256?: string;
    expectedReleaseArchiveSha256?: string;
  },
) {
  const { auth, existingPackage, name, version } = args;
  const versionExists = () =>
    new ConvexError(
      `Version ${version} already exists. Increment the version number and try again.`,
    );
  const existingRelease = existingPackage
    ? await runQueryRef<Doc<"packageReleases"> | null>(
        ctx,
        internalRefs.packages.getReleaseByPackageAndVersionInternal,
        { packageId: existingPackage._id, version },
      )
    : null;
  const existingAttempt = await runQueryRef<ExistingPackagePublishAttempt | null>(
    ctx,
    internalRefs.publishAttempts.findExistingPublishAttemptForArtifactInternal,
    {
      kind: "package",
      slug: name,
      version,
      userId: args.actorUserId,
      ownerUserId: args.ownerUserId,
      ownerPublisherId: args.ownerPublisherId,
      artifactFingerprint: args.artifactFingerprint,
    },
  );
  if (existingAttempt) {
    const sameRelease =
      existingPackage !== null &&
      !existingPackage.softDeletedAt &&
      existingAttempt.packageId === existingPackage._id &&
      existingRelease !== null &&
      existingAttempt.releaseId === existingRelease._id &&
      (!args.expectedReleaseArchiveSha256 ||
        existingRelease.clawpackSha256 === args.expectedReleaseArchiveSha256) &&
      !existingRelease.softDeletedAt &&
      existingRelease.ownerDeletedAt === undefined &&
      existingRelease.manualModeration?.state !== "quarantined" &&
      existingRelease.manualModeration?.state !== "revoked" &&
      resolvePackageReleaseScanStatus(existingRelease) !== "malicious";
    const revokeLegacyTrustedToken = async () => {
      if (auth.kind === "github-actions" && auth.publishToken.authorizationVersion !== 2) {
        await runMutationRef(ctx, internalRefs.packagePublishTokens.revokeInternal, {
          tokenId: auth.publishToken._id,
        });
      }
    };
    if (
      sameRelease &&
      existingAttempt.status === "finalized" &&
      isPublishedPackageRelease(existingRelease)
    ) {
      if (!existingAttempt.result) {
        throw new ConvexError("Finalized publish attempt is missing its package result.");
      }
      await revokeLegacyTrustedToken();
      return {
        ...existingAttempt.result,
        publicationStatus: "published" as const,
        ...(args.publishedArtifactSha256 ? { artifactSha256: args.publishedArtifactSha256 } : {}),
      };
    }
    if (
      sameRelease &&
      existingAttempt.reusable &&
      existingAttempt.status !== "finalized" &&
      existingRelease.publicationStatus === "pending"
    ) {
      // Finalization is authorized by the attempt's own workflow run, so another run
      // must not report this pending release as its own publication.
      if (
        auth.kind === "github-actions" &&
        (existingAttempt.githubActionsRun?.runId !== auth.publishToken.runId ||
          existingAttempt.githubActionsRun?.runAttempt !== auth.publishToken.runAttempt)
      ) {
        throw new ConvexError(
          `Version ${version} is already staged by publish attempt ${existingAttempt.attemptId} from another workflow run; that run decides its publication.`,
        );
      }
      await revokeLegacyTrustedToken();
      return {
        ok: true as const,
        status: "pending" as const,
        packageId: existingAttempt.packageId as Id<"packages">,
        releaseId: existingAttempt.releaseId as Id<"packageReleases">,
        ...(args.publishedArtifactSha256 ? { artifactSha256: args.publishedArtifactSha256 } : {}),
        publicationStatus: "pending" as const,
        attemptId: existingAttempt.attemptId,
        packageName: name,
        version,
      };
    }
    if (sameRelease && existingAttempt.status === "failed") {
      const reason = existingAttempt.error ? ` (${existingAttempt.error})` : "";
      // Only failed OpenClaw release attempts qualify for publisher recovery.
      const recovery =
        existingAttempt.githubActionsRun?.repository === "openclaw/openclaw"
          ? ` Recover it with: clawhub package recover ${existingAttempt.attemptId} --manual-override-reason "<reason>"`
          : "";
      throw new ConvexError(
        `Version ${version} is staged by failed publish attempt ${existingAttempt.attemptId}${reason}.${recovery}`,
      );
    }
    throw versionExists();
  }
  const conflictingAttempt = await runQueryRef<{ attemptId: Id<"publishAttempts"> } | null>(
    ctx,
    internalRefs.publishAttempts.findExistingPublishAttemptForArtifactInternal,
    { kind: "package", slug: name, version },
  );
  if (conflictingAttempt) throw versionExists();
  if (existingPackage && existingRelease) {
    if (!existingRelease.softDeletedAt && existingRelease.publicationStatus === "pending") {
      await runMutationRef(ctx, internalRefs.packages.discardPendingPackagePublicationInternal, {
        packageId: existingPackage._id,
        releaseId: existingRelease._id,
        createdNewParent: hasNoPublishedPackageVersions(existingPackage),
      });
      throw new ConvexError(
        `Previous pending publish for ${version} did not finish creating security checks. It was cleaned up; retry the publish.`,
      );
    }
    throw versionExists();
  }
  return null;
}

async function withRequestPackageStorage<TResult>(
  ctx: Pick<ActionCtx, "storage">,
  requestStorageIds: Id<"_storage">[] | undefined,
  publish: (onFilesAdopted: () => void) => Promise<TResult>,
) {
  let adopted = false;
  try {
    return await publish(() => {
      adopted = true;
    });
  } finally {
    // These IDs come only from the HTTP request's stores, never from reused tickets.
    // Successful retries may reuse old rows without adopting any of these new files.
    if (!adopted && requestStorageIds?.length) {
      await Promise.allSettled(requestStorageIds.map((id) => ctx.storage.delete(id)));
    }
  }
}

export const publishPackageForUserInternal = internalAction({
  args: {
    actorUserId: v.id("users"),
    payload: v.any(),
    requestStorageIds: v.optional(v.array(v.id("_storage"))),
    requireSecurityChecks: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    return await withRequestPackageStorage(ctx, args.requestStorageIds, (onFilesAdopted) =>
      publishPackageImpl(ctx, { kind: "user", actorUserId: args.actorUserId }, args.payload, {
        requireSecurityChecks: args.requireSecurityChecks,
        onFilesAdopted,
      }),
    );
  },
});

// Only a server-derived inventory from a claimed portal archive enters this seam.
export function publishPortalPackage(
  ctx: ActionCtx,
  actorUserId: Id<"users">,
  prepared: {
    payloadJson: string;
    requestStorageIds: Id<"_storage">[];
    verifiedPortalZip?: VerifiedPortalZip;
  },
) {
  const payload = JSON.parse(prepared.payloadJson) as ServerPackagePublishRequest;
  return withRequestPackageStorage(ctx, prepared.requestStorageIds, (onFilesAdopted) =>
    publishPackageImpl(ctx, { kind: "user", actorUserId }, payload, {
      verifiedPortalZip: prepared.verifiedPortalZip,
      portalArchiveSha256: prepared.verifiedPortalZip?.sha256 ?? payload.artifact?.sha256,
      requireSecurityChecks: true,
      onFilesAdopted,
    }),
  );
}

// Old browser tabs must refresh rather than sending unbound storage IDs.
export const publishRelease: ReturnType<typeof action> = action({
  args: {
    payload: v.any(),
  },
  handler: async (_ctx, args) => {
    if (
      args.payload &&
      typeof args.payload === "object" &&
      !Array.isArray(args.payload) &&
      (args.payload as Record<string, unknown>).family === "template"
    ) {
      throw new ConvexError("Template packages must use the exact-artifact HTTP publish flow");
    }
    throw new ConvexError(
      "Refresh the publish page and upload a plugin archive to publish a release.",
    );
  },
});

export const finalizePackagePublishAttemptInternal = internalAction({
  args: {
    attemptId: v.id("publishAttempts"),
  },
  handler: async (ctx, args) => {
    const claimId = buildPackageFinalizationClaimId();
    const claim = await runMutationRef<
      | {
          status: "claimed";
          attemptId: Id<"publishAttempts">;
          packageId?: Id<"packages">;
          releaseId?: Id<"packageReleases">;
          packageInsertArgs?: unknown;
          packageFollowup: unknown;
        }
      | {
          status: "finalized";
          attemptId: Id<"publishAttempts">;
          result: { ok: true; packageId: Id<"packages">; releaseId: Id<"packageReleases"> };
          packageFollowup: unknown;
        }
    >(ctx, internalRefs.publishAttempts.claimPackagePublishAttemptForFinalizationInternal, {
      attemptId: args.attemptId,
      claimId,
    });
    if (claim.status === "finalized") return claim.result;

    let publishResult: { ok: true; packageId: Id<"packages">; releaseId: Id<"packageReleases"> };
    try {
      const trustedPublishAuthorization =
        claim.releaseId !== undefined
          ? await reverifyStagedOpenClawAuthorizationBeforeFinalize(ctx, claim, claimId)
          : undefined;
      publishResult =
        claim.releaseId !== undefined
          ? await runMutationRef(ctx, internalRefs.packages.publishPendingReleaseInternal, {
              releaseId: claim.releaseId,
              publishAttemptId: claim.attemptId,
              finalizationClaimId: claimId,
              ...trustedPublishAuthorization,
            })
          : await runMutationRef(ctx, internalRefs.packages.insertReleaseInternal, {
              ...(claim.packageInsertArgs as Record<string, unknown>),
              publishAttemptId: claim.attemptId,
            });
    } catch (error) {
      if (claim.releaseId !== undefined) {
        await releasePackagePublishAttemptFinalizationClaim(ctx, claim.attemptId, claimId, error);
        throw error;
      }
      const insertArgs = claim.packageInsertArgs as {
        name?: string;
        version?: string;
        integritySha256?: string;
        clawpackSha256?: string;
        ownerUserId?: Id<"users">;
        ownerPublisherId?: Id<"publishers">;
      };
      const existingResult =
        insertArgs.name &&
        insertArgs.version &&
        insertArgs.integritySha256 &&
        insertArgs.ownerUserId
          ? await runQueryRef<{
              ok: true;
              packageId: Id<"packages">;
              releaseId: Id<"packageReleases">;
            } | null>(ctx, internalRefs.packages.findPackagePublishResultInternal, {
              name: insertArgs.name,
              version: insertArgs.version,
              integritySha256: insertArgs.integritySha256,
              clawpackSha256: insertArgs.clawpackSha256,
              ownerUserId: insertArgs.ownerUserId,
              ownerPublisherId: insertArgs.ownerPublisherId,
            })
          : null;
      if (!existingResult) {
        await releasePackagePublishAttemptFinalizationClaim(ctx, claim.attemptId, claimId, error);
        throw error;
      }
      publishResult = existingResult;
    }

    // The finalization mutation accepts only the public three-field result.
    publishResult = {
      ok: true,
      packageId: publishResult.packageId,
      releaseId: publishResult.releaseId,
    };
    try {
      await runPackagePublishPostFinalizeFollowups(ctx, publishResult, claim.packageFollowup);
      await runMutationRef(
        ctx,
        internalRefs.publishAttempts.recordPackagePublishAttemptFinalizedInternal,
        {
          attemptId: claim.attemptId,
          claimId,
          result: publishResult,
        },
      );
    } catch (error) {
      await releasePackagePublishAttemptFinalizationClaim(ctx, claim.attemptId, claimId, error);
      throw error;
    }

    // Plugin Inspector is monitoring of accepted releases; it can never affect this publish.
    await requestPluginInspectorReleaseScan(ctx, publishResult);
    return publishResult;
  },
});

export const generateChangelogPreview: ReturnType<typeof action> = action({
  args: {
    name: v.string(),
    family: v.union(v.literal("code-plugin"), v.literal("bundle-plugin")),
    version: v.string(),
    readmeText: v.string(),
    filePaths: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const { userId } = await requireUserFromAction(ctx);
    const name = normalizePackageName(args.name);
    const version = assertPackageVersion(args.family, args.version);
    const authorizedPreview = await runQueryRef<{
      ok: true;
      latestReleaseId?: Id<"packageReleases"> | null;
    }>(ctx, internalRefs.packages.assertCanGenerateChangelogPreviewInternal, {
      actorUserId: userId,
      name,
    });
    const changelog = await generatePackageChangelogPreview(ctx, {
      name,
      version,
      readmeText: args.readmeText,
      filePaths: args.filePaths,
      latestReleaseId: authorizedPreview.latestReleaseId ?? null,
    });
    return { changelog };
  },
});

export const publishPackageForTrustedPublisherInternal = internalAction({
  args: {
    publishTokenId: v.id("packagePublishTokens"),
    payload: v.any(),
    requestStorageIds: v.optional(v.array(v.id("_storage"))),
  },
  handler: async (ctx, args) => {
    return await withRequestPackageStorage(ctx, args.requestStorageIds, async (onFilesAdopted) => {
      const publishToken = await runQueryRef<Doc<"packagePublishTokens"> | null>(
        ctx,
        internalRefs.packagePublishTokens.getByIdInternal,
        { tokenId: args.publishTokenId },
      );
      if (
        !publishToken ||
        publishToken.revokedAt ||
        publishToken.consumedAt ||
        publishToken.expiresAt <= Date.now()
      ) {
        throw new ConvexError("Trusted publish token is missing or expired");
      }
      if ((publishToken.scope ?? "publish") !== "publish") {
        throw new ConvexError("Trusted upload token cannot authorize package publication");
      }
      assertOpenClawPublishAuthorizationVersion(publishToken);
      const trustedPublisher = await runQueryRef<PackageTrustedPublisherDoc | null>(
        ctx,
        internalRefs.packages.getTrustedPublisherByPackageIdInternal,
        { packageId: publishToken.packageId },
      );
      if (!doesTrustedPublisherMatchPublishToken(trustedPublisher, publishToken)) {
        throw new ConvexError(
          "Trusted publish token no longer matches the current package trusted publisher",
        );
      }
      return await publishPackageImpl(ctx, { kind: "github-actions", publishToken }, args.payload, {
        onFilesAdopted,
      });
    });
  },
});

function buildPackagePublishAttemptIdempotencyKey(args: {
  actorUserId: Id<"users">;
  ownerUserId: Id<"users">;
  ownerPublisherId?: Id<"publishers">;
  name: string;
  version: string;
  artifactFingerprint: string;
}) {
  return [
    "package",
    args.actorUserId,
    args.ownerPublisherId ?? args.ownerUserId,
    args.name,
    args.version,
    args.artifactFingerprint,
  ].join(":");
}

function buildPackagePublishAttemptScanContext(insertArgs: Record<string, unknown>) {
  const verification =
    insertArgs.verification &&
    typeof insertArgs.verification === "object" &&
    !Array.isArray(insertArgs.verification)
      ? (insertArgs.verification as Record<string, unknown>)
      : {};
  return stripUndefinedForStoredPublish({
    trustedOpenClawPlugin: verification.trustedOpenClawPlugin === true ? true : undefined,
    package: { family: insertArgs.family },
    release: {
      pluginManifestSummary: insertArgs.pluginManifestSummary,
      bundleManifestFormat: insertArgs.bundleManifestFormat,
      verification: insertArgs.verification,
      artifactKind: insertArgs.artifactKind,
      npmIntegrity: insertArgs.npmIntegrity,
      npmShasum: insertArgs.npmShasum,
      npmTarballName: insertArgs.npmTarballName,
      source: insertArgs.source,
    },
  });
}

function buildPackageFinalizationClaimId() {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}:${Math.random().toString(36).slice(2)}`;
}

async function releasePackagePublishAttemptFinalizationClaim(
  ctx: ActionCtx,
  attemptId: Id<"publishAttempts">,
  claimId: string,
  error: unknown,
) {
  await runMutationRef(
    ctx,
    internalRefs.publishAttempts.releasePackagePublishAttemptFinalizationClaimInternal,
    {
      attemptId,
      claimId,
      error: error instanceof Error ? error.message : String(error),
    },
  );
}

async function requestPluginInspectorReleaseScan(
  ctx: Pick<ActionCtx, "scheduler">,
  publishResult: { packageId: Id<"packages">; releaseId: Id<"packageReleases"> },
) {
  if (!isPluginInspectorReleaseScanDispatchEnabled()) return;
  try {
    await ctx.scheduler.runAfter(
      0,
      internalRefs.pluginInspectorDispatch.dispatchPluginInspectorReleaseScanInternal as never,
      { releaseId: publishResult.releaseId, retryCount: 0 } as never,
    );
  } catch (error) {
    // The nightly sweep covers any release whose scan was never dispatched.
    console.warn("Plugin Inspector release scan was not scheduled", {
      releaseId: publishResult.releaseId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function runPackagePublishPostFinalizeFollowups(
  ctx: ActionCtx,
  publishResult: { packageId: Id<"packages">; releaseId: Id<"packageReleases"> },
  rawFollowup: unknown,
) {
  const followup = rawFollowup as {
    ownerUserId?: Id<"users">;
    ownerPublisherId?: Id<"publishers">;
    packageName?: string;
    version?: string;
    inspectorWarnings?: PackageInspectorFinding[];
    inspectorMetadata?: PackageInspectorMetadata;
    inspectorOutcome?: {
      outcome: PackageInspectorOutcome;
      failure?: PackageInspectorFailure;
    };
    inspectorSdkUsage?: SdkUsageReport;
    inspectorSdkUsageStorageId?: Id<"_storage">;
    trustedPublishTokenId?: Id<"packagePublishTokens">;
    trustedPublishInventoryDigest?: string;
    trustedPublishAuthorizationVersion?: number;
    manualOverrideAudit?: {
      actorUserId: Id<"users">;
      version: string;
      reason: string;
      trustedPublisher: {
        provider: string;
        repository: string;
        workflowFilename: string;
        environment?: string;
      };
    };
    githubActionsAudit?: {
      actorUserId: Id<"users">;
      version: string;
      repository: string;
      workflowFilename: string;
      environment?: string;
      runId?: string;
      runAttempt?: string;
      sha?: string;
    };
  };

  // Publishes no longer stage inventories or Inspector results; Inspector runs as
  // post-acceptance monitoring. This applies reports and findings staged by
  // attempts created before those cutovers until their 30-day attempt TTL.
  const inspectorSdkUsage = await readStagedSdkUsageReport(ctx, followup);
  if (
    followup.ownerUserId &&
    followup.packageName &&
    followup.version &&
    (followup.inspectorWarnings?.length || inspectorSdkUsage || followup.inspectorOutcome)
  ) {
    const insertFindingsResult = await runMutationRef<{
      ok: true;
      inserted: number;
      shouldEmailOwner: boolean;
    }>(ctx, internalRefs.packages.insertPackageInspectorWarningsInternal, {
      packageId: publishResult.packageId,
      releaseId: publishResult.releaseId,
      ownerUserId: followup.ownerUserId,
      ownerPublisherId: followup.ownerPublisherId,
      packageName: followup.packageName,
      version: followup.version,
      scanSource: "publish",
      inspectorVersion: followup.inspectorMetadata?.inspectorVersion,
      targetOpenClawVersion: followup.inspectorMetadata?.targetOpenClawVersion,
      findings: followup.inspectorWarnings,
      // Publish-time findings are advisory; owner email belongs to reviewed scans.
      notifyOwners: false,
      ...(followup.inspectorOutcome
        ? {
            outcome: followup.inspectorOutcome.outcome,
            ...(followup.inspectorOutcome.failure
              ? { failure: followup.inspectorOutcome.failure }
              : {}),
          }
        : {}),
      ...(inspectorSdkUsage ? { sdkUsage: inspectorSdkUsage } : {}),
    });
    if (insertFindingsResult.shouldEmailOwner) {
      try {
        await runActionRef(ctx, internalRefs.packages.sendPackageInspectorFindingsEmailInternal, {
          packageId: publishResult.packageId,
          releaseId: publishResult.releaseId,
        });
      } catch (error) {
        console.error("Package Inspector findings email failed", error);
      }
    }
  }

  if (followup.trustedPublishTokenId) {
    await runMutationRef(ctx, internalRefs.packagePublishTokens.revokeInternal, {
      tokenId: followup.trustedPublishTokenId,
    });
  }

  if (followup.manualOverrideAudit) {
    await runMutationRef(ctx, internalRefs.packages.insertAuditLogInternal, {
      actorUserId: followup.manualOverrideAudit.actorUserId,
      action: "package.publish.manual_override",
      targetType: "package",
      targetId: String(publishResult.packageId),
      metadata: {
        version: followup.manualOverrideAudit.version,
        reason: followup.manualOverrideAudit.reason,
        trustedPublisher: followup.manualOverrideAudit.trustedPublisher,
      },
    });
  }

  if (followup.githubActionsAudit) {
    await runMutationRef(ctx, internalRefs.packages.insertAuditLogInternal, {
      actorUserId: followup.githubActionsAudit.actorUserId,
      action: "package.publish.github_actions",
      targetType: "package",
      targetId: String(publishResult.packageId),
      metadata: {
        version: followup.githubActionsAudit.version,
        repository: followup.githubActionsAudit.repository,
        workflowFilename: followup.githubActionsAudit.workflowFilename,
        environment: followup.githubActionsAudit.environment,
        runId: followup.githubActionsAudit.runId,
        runAttempt: followup.githubActionsAudit.runAttempt,
        sha: followup.githubActionsAudit.sha,
      },
    });
  }
}

export const reservePackageNameInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    ownerUserId: v.id("users"),
    ownerPublisherId: v.optional(v.id("publishers")),
    name: v.string(),
    displayName: v.optional(v.string()),
    summary: v.optional(v.string()),
    family: v.optional(
      v.union(v.literal("skill"), v.literal("code-plugin"), v.literal("bundle-plugin")),
    ),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertAdmin(actor);

    const owner = await ctx.db.get(args.ownerUserId);
    if (!owner || owner.deletedAt || owner.deactivatedAt) {
      throw new ConvexError("Owner user not found");
    }

    const ownerPublisher = args.ownerPublisherId ? await ctx.db.get(args.ownerPublisherId) : null;
    if (args.ownerPublisherId && (!ownerPublisher || ownerPublisher.deletedAt)) {
      throw new ConvexError("Owner publisher not found");
    }

    const normalizedName = normalizePackageName(args.name);
    const family = args.family ?? "code-plugin";
    const existing = await getPackageByNormalizedName(ctx, normalizedName);
    if (existing) {
      const existingOwnerKey = getPackageOwnerKey(existing, {
        nextOwnerPublisherId: args.ownerPublisherId,
        ownerPublisher,
      });
      const nextOwnerKey = getRequestedPackageOwnerKey({
        ownerUserId: args.ownerUserId,
        ownerPublisherId: args.ownerPublisherId,
      });
      if (existingOwnerKey !== nextOwnerKey) {
        throw new ConvexError("Package already exists and belongs to another publisher");
      }

      await ctx.db.insert("auditLogs", {
        actorUserId: args.actorUserId,
        action: "package.reserve",
        targetType: "package",
        targetId: existing._id,
        metadata: {
          name: normalizedName,
          ownerUserId: args.ownerUserId,
          ownerPublisherId: args.ownerPublisherId,
          action: "already_owned",
          reason: args.reason || undefined,
        },
        createdAt: now,
      });

      return {
        ok: true as const,
        action: "already_owned" as const,
        packageId: existing._id,
        name: normalizedName,
      };
    }

    const packageId = await ctx.db.insert("packages", {
      name: normalizedName,
      normalizedName,
      displayName: args.displayName?.trim() || normalizedName,
      summary: args.summary?.trim() || "Reserved for an official OpenClaw plugin.",
      ownerUserId: args.ownerUserId,
      ownerPublisherId: args.ownerPublisherId,
      family,
      channel: "private",
      isOfficial: false,
      tags: {},
      stats: { downloads: 0, installs: 0, stars: 0, versions: 0 },
      ...computePackageRecommendationPatch(
        {
          downloads: 0,
          installs: 0,
          stars: 0,
          versions: 0,
        },
        {
          createdAt: now,
          updatedAt: now,
          now,
        },
      ),
      createdAt: now,
      updatedAt: now,
    });

    await ctx.db.insert("auditLogs", {
      actorUserId: args.actorUserId,
      action: "package.reserve",
      targetType: "package",
      targetId: packageId,
      metadata: {
        name: normalizedName,
        ownerUserId: args.ownerUserId,
        ownerPublisherId: args.ownerPublisherId,
        family,
        reason: args.reason || undefined,
      },
      createdAt: now,
    });

    return {
      ok: true as const,
      action: "reserved" as const,
      packageId,
      name: normalizedName,
    };
  },
});

async function patchPackageOwnerWithAudit(
  ctx: Pick<MutationCtx, "db">,
  args: {
    actorUserId: Id<"users">;
    pkg: Doc<"packages">;
    owner: Doc<"users">;
    ownerPublisher?: Doc<"publishers"> | null;
    publisherOfficial?: boolean;
    channel?: "official" | "community" | "private";
    reason?: string;
  },
) {
  if (args.pkg.consolidatedInto || args.pkg.pluginConsolidation)
    throw new ConvexError("Review the plugin consolidation before transferring this listing");
  const now = Date.now();
  const publisherOfficial =
    args.publisherOfficial ?? (await isOfficialPublisher(ctx, args.ownerPublisher));
  const nextChannel = derivePackagePublisherChannel({
    requestedChannel: args.channel,
    currentChannel: args.pkg.channel,
    publisherOfficial,
  });
  if (nextChannel === "official" && !publisherOfficial) {
    throw new ConvexError("Only official publishers may own official packages");
  }
  const nextPackageFields = {
    ownerUserId: args.owner._id,
    ownerPublisherId: args.ownerPublisher?._id,
    channel: nextChannel,
    isOfficial: nextChannel === "official",
    updatedAt: now,
  };

  await assertOfficialPluginIdAvailable(ctx, { ...args.pkg, ...nextPackageFields });
  if (args.pkg.family === "code-plugin") {
    await assertPackageRuntimeIdAvailable(ctx, { ...args.pkg, ...nextPackageFields });
  }

  await ctx.db.patch(args.pkg._id, nextPackageFields);

  await ctx.db.insert("auditLogs", {
    actorUserId: args.actorUserId,
    action: "package.owner.transfer",
    targetType: "package",
    targetId: args.pkg._id,
    metadata: {
      name: args.pkg.normalizedName,
      previousOwnerUserId: args.pkg.ownerUserId,
      previousOwnerPublisherId: args.pkg.ownerPublisherId,
      nextOwnerUserId: args.owner._id,
      nextOwnerPublisherId: args.ownerPublisher?._id,
      previousChannel: args.pkg.channel,
      nextChannel,
      reason: args.reason || undefined,
    },
    createdAt: now,
  });

  return {
    ok: true as const,
    packageId: args.pkg._id,
    name: args.pkg.normalizedName,
    ownerUserId: args.owner._id,
    ownerPublisherId: args.ownerPublisher?._id,
    channel: nextChannel,
    isOfficial: nextChannel === "official",
  };
}

async function transferPackageOwnerForUser(
  ctx: MutationCtx,
  args: {
    actorUserId: Id<"users">;
    name: string;
    toOwner: string;
    reason?: string;
  },
) {
  const actor = await requireActiveUserById(ctx, args.actorUserId);

  const normalizedName = normalizePackageName(args.name);
  const pkg = await getPackageByNormalizedName(ctx, normalizedName);
  if (!pkg || pkg.softDeletedAt) throw new ConvexError("Package not found");
  if (pkg.family === "skill") {
    throw new ConvexError("Skill packages must use the skills transfer flow");
  }

  const scopedOwner = inferOwnerHandleFromScopedPackageName(normalizedName);
  const destinationHandle = normalizePublisherHandle(args.toOwner);
  if (!destinationHandle) throw new ConvexError("Destination owner is required");
  if (scopedOwner && scopedOwner !== destinationHandle) {
    throw new ConvexError(
      `Package scope "@${scopedOwner}" can only be transferred to publisher "@${scopedOwner}".`,
    );
  }

  if (pkg.ownerPublisherId) {
    const sourcePublisher = await ctx.db.get(pkg.ownerPublisherId);
    const sourceMembership = await getPublisherMembership(ctx, pkg.ownerPublisherId, actor._id);
    const canManagePersonalSource =
      sourcePublisher?.kind === "user" &&
      (sourcePublisher.linkedUserId
        ? sourcePublisher.linkedUserId === actor._id
        : pkg.ownerUserId === actor._id);
    const canManageSource =
      actor.role === "admin" ||
      (sourcePublisher?.kind === "user"
        ? canManagePersonalSource
        : Boolean(sourceMembership && isPublisherRoleAllowed(sourceMembership.role, ["admin"])));
    if (!canManageSource) {
      throw new ConvexError("Forbidden");
    }
  } else {
    await assertCanManageOwnedResource(ctx, {
      actor,
      ownerUserId: pkg.ownerUserId,
      ownerPublisherId: pkg.ownerPublisherId,
      allowedPublisherRoles: ["admin"],
      allowPlatformAdmin: true,
    });
  }

  const destinationPublisher = await getPublisherByHandle(ctx, destinationHandle);
  if (
    !destinationPublisher ||
    destinationPublisher.deletedAt ||
    destinationPublisher.deactivatedAt
  ) {
    throw new ConvexError(
      `Publisher "@${destinationHandle}" not found. Create the "@${destinationHandle}" organization on ClawHub before transferring this package.`,
    );
  }

  const destinationMembership = await getPublisherMembership(
    ctx,
    destinationPublisher._id,
    actor._id,
  );
  const canManagePersonalDestination =
    destinationPublisher.kind === "user" &&
    (destinationPublisher.linkedUserId
      ? destinationPublisher.linkedUserId === actor._id
      : actor.personalPublisherId === destinationPublisher._id);
  const canManageDestination =
    actor.role === "admin" ||
    (destinationPublisher.kind === "user"
      ? canManagePersonalDestination
      : Boolean(
          destinationMembership && isPublisherRoleAllowed(destinationMembership.role, ["admin"]),
        ));
  if (!canManageDestination) {
    throw new ConvexError(
      `You do not have admin access for "@${destinationHandle}". Ask an owner or admin to add you before transferring this package.`,
    );
  }

  return await patchPackageOwnerWithAudit(ctx, {
    actorUserId: actor._id,
    pkg,
    owner: actor,
    ownerPublisher: destinationPublisher,
    publisherOfficial: await isOfficialPublisher(ctx, destinationPublisher),
    reason: args.reason,
  });
}

export const transferPackageOwnerForUserInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    name: v.string(),
    toOwner: v.string(),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => await transferPackageOwnerForUser(ctx, args),
});

export const transferPackageOwner = mutation({
  args: {
    name: v.string(),
    toOwner: v.string(),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { user } = await requireUser(ctx);
    return await transferPackageOwnerForUser(ctx, {
      actorUserId: user._id,
      ...args,
    });
  },
});

export const transferPackageOwnerInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    name: v.string(),
    ownerUserId: v.id("users"),
    ownerPublisherId: v.optional(v.id("publishers")),
    channel: v.optional(
      v.union(v.literal("official"), v.literal("community"), v.literal("private")),
    ),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertAdmin(actor);

    const owner = await ctx.db.get(args.ownerUserId);
    if (!owner || owner.deletedAt || owner.deactivatedAt) {
      throw new ConvexError("Owner user not found");
    }

    const ownerPublisher = args.ownerPublisherId ? await ctx.db.get(args.ownerPublisherId) : null;
    if (args.ownerPublisherId && (!ownerPublisher || ownerPublisher.deletedAt)) {
      throw new ConvexError("Owner publisher not found");
    }
    const officialPublisher = await getOwnerPublisher(ctx, {
      ownerPublisherId: args.ownerPublisherId,
      ownerUserId: args.ownerUserId,
    });

    const normalizedName = normalizePackageName(args.name);
    const pkg = await getPackageByNormalizedName(ctx, normalizedName);
    if (!pkg || pkg.softDeletedAt) throw new ConvexError("Package not found");

    return await patchPackageOwnerWithAudit(ctx, {
      actorUserId: args.actorUserId,
      pkg,
      owner,
      ownerPublisher,
      publisherOfficial: await isOfficialPublisher(ctx, officialPublisher),
      channel: args.channel,
      reason: args.reason,
    });
  },
});

export const repairPackageIdentityInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    name: v.string(),
    nextName: v.optional(v.string()),
    nextRuntimeId: v.optional(v.string()),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertAdmin(actor);

    const normalizedName = normalizePackageName(args.name);
    const pkg = await getPackageByNormalizedName(ctx, normalizedName);
    if (!pkg || pkg.softDeletedAt) throw new ConvexError("Package not found");

    if (pkg.consolidatedInto || pkg.pluginConsolidation)
      throw new ConvexError("Review the plugin consolidation before changing its identity");
    const patch: Partial<Doc<"packages">> = { updatedAt: now };
    const metadata: Record<string, unknown> = {
      name: normalizedName,
      reason: args.reason,
    };

    if (typeof args.nextName === "string") {
      const nextName = normalizePackageName(args.nextName);
      if (!nextName) throw new ConvexError("Package name required");
      const existingByName = await getPackageByNormalizedName(ctx, nextName);
      if (existingByName && existingByName._id !== pkg._id && !existingByName.softDeletedAt) {
        throw new ConvexError(`Package "${nextName}" already exists`);
      }
      patch.name = nextName;
      patch.normalizedName = nextName;
      metadata.previousName = pkg.normalizedName;
      metadata.nextName = nextName;
    }

    if (typeof args.nextRuntimeId === "string") {
      const nextRuntimeId = args.nextRuntimeId.trim();
      if (!nextRuntimeId) throw new ConvexError("Runtime id required");
      await assertOfficialPluginIdAvailable(ctx, { ...pkg, runtimeId: nextRuntimeId });
      await assertPackageRuntimeIdAvailable(ctx, { ...pkg, runtimeId: nextRuntimeId });
      patch.runtimeId = nextRuntimeId;
      metadata.previousRuntimeId = pkg.runtimeId;
      metadata.nextRuntimeId = nextRuntimeId;
    }

    await ctx.db.patch(pkg._id, patch);

    await ctx.db.insert("auditLogs", {
      actorUserId: args.actorUserId,
      action: "package.identity.repair",
      targetType: "package",
      targetId: pkg._id,
      metadata,
      createdAt: now,
    });

    return {
      ok: true as const,
      packageId: pkg._id,
      name: patch.normalizedName ?? pkg.normalizedName,
      runtimeId: patch.runtimeId ?? pkg.runtimeId,
    };
  },
});

export const setPackageCatalogMetadata = mutation({
  args: {
    packageId: v.id("packages"),
    categories: v.optional(v.array(v.string())),
    topics: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const { user } = await requireUser(ctx);

    const pkg = await ctx.db.get(args.packageId);
    if (!pkg || pkg.softDeletedAt) throw new ConvexError("Package not found");
    await assertCanManageOwnedResource(ctx, {
      actor: user,
      ownerUserId: pkg.ownerUserId,
      ownerPublisherId: pkg.ownerPublisherId,
      allowedPublisherRoles: ["publisher"],
      allowPlatformModerator: true,
    });

    let normalizedTopics: string[];
    try {
      if (args.categories !== undefined) {
        const echoedCategories = resolvePluginCategories({ declared: args.categories });
        const currentCategories = resolvePluginCategories({ declared: pkg.categories });
        if (
          echoedCategories.length !== currentCategories.length ||
          echoedCategories.some((category, index) => category !== currentCategories[index])
        ) {
          throw new Error(
            "Plugin categories come from openclaw.plugin.json; publish a new version to change them",
          );
        }
      }
      normalizedTopics = normalizeCatalogTopics(args.topics);
    } catch (error) {
      throw new ConvexError(error instanceof Error ? error.message : "Invalid catalog metadata");
    }

    const now = Date.now();
    const nextPackage = {
      ...pkg,
      topics: normalizedTopics.length ? normalizedTopics : undefined,
      inferredTopics: undefined,
      inferredTopicConfidence: undefined,
      inferredTopicClassifierVersion: undefined,
      inferredTopicInputHash: undefined,
      updatedAt: now,
    };
    await ctx.db.patch(pkg._id, {
      topics: nextPackage.topics,
      inferredTopics: nextPackage.inferredTopics,
      inferredTopicConfidence: nextPackage.inferredTopicConfidence,
      inferredTopicClassifierVersion: nextPackage.inferredTopicClassifierVersion,
      inferredTopicInputHash: nextPackage.inferredTopicInputHash,
      updatedAt: now,
    });

    await ctx.db.insert("auditLogs", {
      actorUserId: user._id,
      action: "package.catalog_metadata.set",
      targetType: "package",
      targetId: pkg._id,
      metadata: {
        previous: { categories: pkg.categories, topics: pkg.topics },
        next: { categories: nextPackage.categories, topics: nextPackage.topics },
      },
      createdAt: now,
    });
  },
});

export const insertPackageInspectorWarningsInternal = internalMutation({
  args: {
    packageId: v.id("packages"),
    releaseId: v.id("packageReleases"),
    ownerUserId: v.id("users"),
    ownerPublisherId: v.optional(v.id("publishers")),
    packageName: v.string(),
    version: v.string(),
    scanSource: v.optional(v.union(v.literal("publish"), v.literal("nightly"))),
    inspectorVersion: v.optional(v.string()),
    targetOpenClawVersion: v.optional(v.string()),
    findings: v.optional(v.array(packageInspectorIssueInputValidator)),
    warnings: v.optional(v.array(packageInspectorIssueInputValidator)),
    notifyOwners: v.optional(v.boolean()),
    sdkUsage: v.optional(sdkUsageReport),
    outcome: v.optional(packageInspectorOutcomeValidator),
    failure: v.optional(packageInspectorFailureValidator),
  },
  handler: async (ctx, args) => {
    const { outcome, failure, ...findingArgs } = args;
    // A tool failure carries no plugin findings, whatever the caller staged.
    const result = isPackageInspectorFailureOutcome(outcome)
      ? { ok: true as const, inserted: 0, shouldEmailOwner: false }
      : await insertPackageInspectorFindings(ctx, findingArgs);
    if (args.sdkUsage) {
      const [pkg, release] = await Promise.all([
        ctx.db.get(args.packageId),
        ctx.db.get(args.releaseId),
      ]);
      if (
        !pkg ||
        !release ||
        release.packageId !== pkg._id ||
        !args.inspectorVersion ||
        !args.targetOpenClawVersion
      ) {
        throw new ConvexError("SDK inventory requires a matching release and scan identity");
      }
      await recordPackageInspectorScan(ctx, {
        pkg,
        release,
        inspectorVersion: args.inspectorVersion,
        targetOpenClawVersion: args.targetOpenClawVersion,
        artifactSha256: sdkUsageArtifactSha256(release),
        report: args.sdkUsage,
        outcome,
        failure,
        scanSource: args.scanSource,
      });
    } else if (outcome && args.inspectorVersion) {
      const [pkg, release] = await Promise.all([
        ctx.db.get(args.packageId),
        ctx.db.get(args.releaseId),
      ]);
      if (pkg && release && release.packageId === pkg._id) {
        await recordPackageInspectorScan(ctx, {
          pkg,
          release,
          inspectorVersion: args.inspectorVersion,
          // A crash or timeout can precede target resolution; keep the outcome anyway.
          targetOpenClawVersion: args.targetOpenClawVersion ?? UNRESOLVED_OPENCLAW_TARGET_VERSION,
          outcome,
          failure,
          scanSource: args.scanSource,
        });
      }
    }
    return result;
  },
});

async function hasCompletedPackageInspectorNotification(
  ctx: DbReaderCtx,
  args: {
    releaseId: Id<"packageReleases">;
    inspectorVersion?: string;
    targetOpenClawVersion?: string;
    exactScanIdentity: boolean;
  },
) {
  if (args.exactScanIdentity && args.inspectorVersion && args.targetOpenClawVersion) {
    const scanState = await ctx.db
      .query("packageInspectorScanStates")
      .withIndex("by_release_and_inspector_version_and_target_openclaw_version", (q) =>
        q
          .eq("releaseId", args.releaseId)
          .eq("inspectorVersion", args.inspectorVersion as string)
          .eq("targetOpenClawVersion", args.targetOpenClawVersion as string),
      )
      .unique();
    return Boolean(scanState?.notificationCompletedAt);
  }
  const notification = await ctx.db
    .query("packageInspectorFindingNotifications")
    .withIndex("by_release", (q) => q.eq("releaseId", args.releaseId))
    .unique();
  return Boolean(notification);
}

async function insertPackageInspectorFindings(
  ctx: Pick<MutationCtx, "db">,
  args: {
    packageId: Id<"packages">;
    releaseId: Id<"packageReleases">;
    ownerUserId: Id<"users">;
    ownerPublisherId?: Id<"publishers">;
    packageName: string;
    version: string;
    scanSource?: "publish" | "nightly";
    inspectorVersion?: string;
    targetOpenClawVersion?: string;
    notifyOwners?: boolean;
    findings?: PackageInspectorFinding[];
    warnings?: PackageInspectorFinding[];
  },
) {
  const findings = (args.findings ?? args.warnings ?? []).filter(hasAuthorRemediation);
  const existingWarnings = await ctx.db
    .query("packageInspectorWarnings")
    .withIndex("by_release", (q) => q.eq("releaseId", args.releaseId))
    .collect();
  const replaceNightlyFindings = args.scanSource === "nightly";
  if (replaceNightlyFindings) {
    for (const warning of existingWarnings) {
      if (warning.scanSource === "nightly") await ctx.db.delete(warning._id);
    }
  }
  const existingAuthorWarnings = existingWarnings.filter(
    (warning) =>
      hasStoredAuthorRemediation(warning) &&
      !(replaceNightlyFindings && warning.scanSource === "nightly"),
  );
  if (findings.length === 0 && existingAuthorWarnings.length === 0) {
    return { ok: true as const, inserted: 0, shouldEmailOwner: false };
  }
  const existingWarningKeys = new Set(
    replaceNightlyFindings
      ? []
      : existingAuthorWarnings.map((warning) =>
          packageInspectorWarningDedupeKey({
            id: warning.inspectorFindingId,
            code: warning.code,
            message: warning.message,
            evidence: warning.evidence,
            fixture: warning.fixture,
            inspectorVersion: warning.inspectorVersion,
            targetOpenClawVersion: warning.targetOpenClawVersion,
          }),
        ),
  );
  const shouldNotifyOwner = args.notifyOwners ?? args.scanSource !== "nightly";
  const notificationCompleted = shouldNotifyOwner
    ? await hasCompletedPackageInspectorNotification(ctx, {
        releaseId: args.releaseId,
        inspectorVersion: args.inspectorVersion,
        targetOpenClawVersion: args.targetOpenClawVersion,
        exactScanIdentity: args.scanSource === "nightly",
      })
    : false;
  const now = Date.now();
  let inserted = 0;
  let hasStoredHardError =
    args.scanSource !== "nightly" &&
    existingAuthorWarnings.some((warning) => warning.findingKind === "error");
  for (const warning of findings.slice(0, 100)) {
    const warningKey = packageInspectorWarningDedupeKey({
      ...warning,
      inspectorVersion: args.inspectorVersion,
      targetOpenClawVersion: args.targetOpenClawVersion,
    });
    if (existingWarningKeys.has(warningKey)) continue;
    const findingKind =
      warning.level === "breakage" || warning.level === "error" || warning.severity === "P0"
        ? "error"
        : "warning";
    if (findingKind === "error") hasStoredHardError = true;
    await ctx.db.insert("packageInspectorWarnings", {
      packageId: args.packageId,
      releaseId: args.releaseId,
      ownerUserId: args.ownerUserId,
      ownerPublisherId: args.ownerPublisherId,
      packageName: args.packageName,
      version: args.version,
      findingKind,
      scanSource: args.scanSource ?? "publish",
      inspectorVersion: args.inspectorVersion,
      targetOpenClawVersion: args.targetOpenClawVersion,
      code: warning.code,
      severity: warning.severity,
      level: warning.level,
      issueClass: warning.issueClass,
      compatStatus: warning.compatStatus,
      deprecated: warning.deprecated,
      deprecatedApi: warning.deprecatedApi,
      replacement: warning.replacement,
      removeAfter: warning.removeAfter,
      message: warning.message,
      evidence: warning.evidence,
      authorRemediation: warning.authorRemediation,
      fixture: warning.fixture,
      decision: warning.decision,
      inspectorFindingId: warning.id,
      createdAt: now,
    });
    existingWarningKeys.add(warningKey);
    inserted += 1;
  }
  return {
    ok: true as const,
    inserted,
    shouldEmailOwner:
      shouldNotifyOwner &&
      !notificationCompleted &&
      hasStoredHardError &&
      (args.scanSource === "nightly"
        ? findings.length > 0
        : inserted > 0 || existingAuthorWarnings.length > 0),
  };
}

export const markPackageInspectorFindingsEmailedInternal = internalMutation({
  args: {
    packageId: v.id("packages"),
    releaseId: v.id("packageReleases"),
    ownerUserId: v.id("users"),
    ownerPublisherId: v.optional(v.id("publishers")),
    packageName: v.string(),
    version: v.string(),
    findingCount: v.number(),
    email: v.string(),
    inspectorVersion: v.optional(v.string()),
    targetOpenClawVersion: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("packageInspectorFindingNotifications")
      .withIndex("by_release", (q) => q.eq("releaseId", args.releaseId))
      .unique();
    const now = Date.now();
    if (!existing) {
      await ctx.db.insert("packageInspectorFindingNotifications", {
        packageId: args.packageId,
        releaseId: args.releaseId,
        ownerUserId: args.ownerUserId,
        ownerPublisherId: args.ownerPublisherId,
        packageName: args.packageName,
        version: args.version,
        email: args.email,
        findingCount: Math.max(0, Math.round(args.findingCount)),
        sentAt: now,
      });
    }
    const { inspectorVersion, targetOpenClawVersion } = args;
    if (inspectorVersion && targetOpenClawVersion) {
      const scanState = await ctx.db
        .query("packageInspectorScanStates")
        .withIndex("by_release_and_inspector_version_and_target_openclaw_version", (q) =>
          q
            .eq("releaseId", args.releaseId)
            .eq("inspectorVersion", inspectorVersion)
            .eq("targetOpenClawVersion", targetOpenClawVersion),
        )
        .unique();
      if (scanState) await ctx.db.patch(scanState._id, { notificationCompletedAt: now });
    }
    return { ok: true as const, created: !existing };
  },
});

export const markPackageInspectorNotificationCompletedInternal = internalMutation({
  args: {
    packageId: v.id("packages"),
    releaseId: v.id("packageReleases"),
    inspectorVersion: v.string(),
    targetOpenClawVersion: v.string(),
  },
  handler: async (ctx, args) => {
    const scanState = await ctx.db
      .query("packageInspectorScanStates")
      .withIndex("by_release_and_inspector_version_and_target_openclaw_version", (q) =>
        q
          .eq("releaseId", args.releaseId)
          .eq("inspectorVersion", args.inspectorVersion)
          .eq("targetOpenClawVersion", args.targetOpenClawVersion),
      )
      .unique();
    if (!scanState || scanState.packageId !== args.packageId) {
      return { ok: true as const, marked: false };
    }
    if (!scanState.notificationCompletedAt) {
      await ctx.db.patch(scanState._id, { notificationCompletedAt: Date.now() });
    }
    return { ok: true as const, marked: true };
  },
});

export const getPackageInspectorEmailContextInternal = internalQuery({
  args: {
    packageId: v.id("packages"),
    releaseId: v.id("packageReleases"),
    inspectorVersion: v.optional(v.string()),
    targetOpenClawVersion: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const [pkg, release] = await Promise.all([
      ctx.db.get(args.packageId),
      ctx.db.get(args.releaseId),
    ]);
    if (
      !pkg ||
      pkg.softDeletedAt ||
      !release ||
      release.softDeletedAt ||
      release.packageId !== pkg._id
    ) {
      return null;
    }
    const owner = await ctx.db.get(pkg.ownerUserId);
    if (!owner || owner.deletedAt || owner.deactivatedAt || !owner.email) return null;
    const exactScanIdentity = Boolean(args.inspectorVersion && args.targetOpenClawVersion);
    const findings =
      args.inspectorVersion && args.targetOpenClawVersion
        ? await takeExactNightlyAuthorRemediationWarningsByRelease(
            ctx,
            pkg.family,
            release._id,
            args.inspectorVersion,
            args.targetOpenClawVersion,
            100,
          )
        : await takeAuthorRemediationWarningsByRelease(ctx, pkg.family, release._id, 100);
    const hardErrors = findings.filter((finding) => finding.findingKind === "error");
    if (hardErrors.length === 0) return null;
    const notificationCompleted = await hasCompletedPackageInspectorNotification(ctx, {
      releaseId: release._id,
      inspectorVersion: args.inspectorVersion,
      targetOpenClawVersion: args.targetOpenClawVersion,
      exactScanIdentity,
    });
    if (notificationCompleted) return null;
    return {
      packageId: pkg._id,
      releaseId: release._id,
      ownerUserId: pkg.ownerUserId,
      ownerPublisherId: pkg.ownerPublisherId,
      ownerEmail: owner.email,
      ownerHandle: owner.handle,
      validationUrl: buildPackageInspectorValidationUrl(
        pkg.name,
        await getUnscopedPackageLinkOwnerHandle(ctx, pkg),
      ),
      packageName: pkg.name,
      version: release.version,
      findings: hardErrors.map(toPublicPackageInspectorFinding),
    };
  },
});

export const sendPackageInspectorFindingsEmailInternal = internalAction({
  args: {
    packageId: v.id("packages"),
    releaseId: v.id("packageReleases"),
    inspectorVersion: v.optional(v.string()),
    targetOpenClawVersion: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const context = await runQueryRef<{
      packageId: Id<"packages">;
      releaseId: Id<"packageReleases">;
      ownerUserId: Id<"users">;
      ownerPublisherId?: Id<"publishers">;
      ownerEmail: string;
      ownerHandle?: string;
      validationUrl: string;
      packageName: string;
      version: string;
      findings: Array<{
        findingKind: "warning" | "error";
        code: string;
        issueClass?: string;
        level?: string;
        severity?: string;
        message: string;
        authorRemediation?: PackageInspectorAuthorRemediation;
        inspectorVersion?: string;
        targetOpenClawVersion?: string;
        scanSource?: "publish" | "nightly";
      }>;
    } | null>(ctx, internalRefs.packages.getPackageInspectorEmailContextInternal, args);
    if (!context) return { ok: true as const, sent: false, reason: "no-context" as const };

    const email = await buildPackageInspectorFindingsEmail({
      handle: context.ownerHandle,
      packageName: context.packageName,
      version: context.version,
      validationUrl: context.validationUrl,
    });
    const sent = await sendResendEmail({
      to: context.ownerEmail,
      subject: email.subject,
      text: email.text,
      html: email.html,
    });
    if (sent) {
      await runMutationRef(ctx, internalRefs.packages.markPackageInspectorFindingsEmailedInternal, {
        packageId: context.packageId,
        releaseId: context.releaseId,
        ownerUserId: context.ownerUserId,
        ownerPublisherId: context.ownerPublisherId,
        packageName: context.packageName,
        version: context.version,
        findingCount: context.findings.length,
        email: context.ownerEmail,
        inspectorVersion: args.inspectorVersion,
        targetOpenClawVersion: args.targetOpenClawVersion,
      });
    }
    return { ok: true as const, sent };
  },
});

type PackageInspectorScanBatchItem = {
  packageId: Id<"packages">;
  releaseId: Id<"packageReleases">;
  ownerUserId: Id<"users">;
  ownerPublisherId?: Id<"publishers">;
  packageName: string;
  version: string;
  artifactKind: "legacy-zip" | "npm-pack";
  artifactSha256: string;
};

async function listPackageInspectorScanBatch(
  ctx: Pick<QueryCtx | MutationCtx, "db">,
  args: {
    cursor?: string | null;
    batchSize?: number;
    inspectorVersion?: string;
    targetOpenClawVersion?: string;
    notifyOwners?: boolean;
    inventorySchemaVersion?: number;
    inventoryAnalysisVersion?: string;
  },
) {
  const batchSize = Math.max(1, Math.min(Math.round(args.batchSize ?? 25), 50));
  const items: PackageInspectorScanBatchItem[] = [];
  const skipped: Array<{
    packageName: string;
    releaseId: Id<"packageReleases">;
    version: string;
    reason: string;
  }> = [];
  let skippedUnchanged = 0;
  const sourceCursor = args.cursor ?? null;
  // Convex permits only one native paginated query per function. The workflow
  // acknowledges this source-page cursor and requests the next page separately.
  const page = await ctx.db
    .query("packageReleases")
    .withIndex("by_active_created", (q) => q.eq("softDeletedAt", undefined))
    .order("asc")
    .paginate({
      cursor: sourceCursor,
      numItems: batchSize,
    });
  if (!page.isDone && page.continueCursor === sourceCursor) {
    throw new Error("Package Inspector scan pagination cursor did not advance");
  }
  for (const release of page.page) {
    if (!isPublishedPackageRelease(release)) continue;
    const pkg = await ctx.db.get(release.packageId);
    if (!pkg || !isPublicSdkUsageRelease(pkg, release)) continue;
    const { inspectorVersion, targetOpenClawVersion } = args;
    if (inspectorVersion && targetOpenClawVersion) {
      const scanState = await ctx.db
        .query("packageInspectorScanStates")
        .withIndex("by_release_and_inspector_version_and_target_openclaw_version", (q) =>
          q
            .eq("releaseId", release._id)
            .eq("inspectorVersion", inspectorVersion)
            .eq("targetOpenClawVersion", targetOpenClawVersion),
        )
        .unique();
      const inventoryRequired =
        args.inventorySchemaVersion !== undefined || args.inventoryAnalysisVersion !== undefined;
      const inventoryCurrent =
        scanState?.sdkUsage?.status === "complete" &&
        scanState.sdkUsage.inputKind === "artifact" &&
        scanState.sdkUsage.applied &&
        pkg.sdkUsageScanId === scanState._id &&
        scanState.sdkUsage.artifactSha256 === sdkUsageArtifactSha256(release) &&
        scanState.sdkUsage.schemaVersion === args.inventorySchemaVersion &&
        scanState.sdkUsage.analysisVersion === args.inventoryAnalysisVersion;
      if (
        scanState &&
        scanState.inspectionFailed !== true &&
        scanState.failure === undefined &&
        !isPackageInspectorFailureOutcome(scanState.outcome) &&
        (scanState.findingsCompletedAt !== undefined ||
          scanState.outcome === "clean" ||
          scanState.outcome === "findings") &&
        (!inventoryRequired || inventoryCurrent) &&
        (!args.notifyOwners || scanState.notificationCompletedAt)
      ) {
        skippedUnchanged += 1;
        skipped.push({
          packageName: pkg.name,
          releaseId: release._id,
          version: release.version,
          reason: inventoryRequired ? "compatible-complete-inventory" : "unchanged-findings-scan",
        });
        continue;
      }
    }
    items.push({
      packageId: pkg._id,
      releaseId: release._id,
      ownerUserId: pkg.ownerUserId,
      ownerPublisherId: pkg.ownerPublisherId,
      packageName: pkg.name,
      version: release.version,
      artifactKind: release.artifactKind ?? "legacy-zip",
      artifactSha256: sdkUsageArtifactSha256(release),
    });
  }
  const nextCursor = page.isDone ? null : page.continueCursor;
  return {
    items,
    nextCursor,
    skippedUnchanged,
    skipped,
  };
}

export const previewPackageInspectorScanBatchInternal = internalQuery({
  args: {
    batchSize: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
    inspectorVersion: v.optional(v.string()),
    targetOpenClawVersion: v.optional(v.string()),
    notifyOwners: v.optional(v.boolean()),
    inventorySchemaVersion: v.optional(v.number()),
    inventoryAnalysisVersion: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const result = await listPackageInspectorScanBatch(ctx, args);
    return { ok: true as const, leased: false as const, ...result };
  },
});

export const claimPackageInspectorScanBatchInternal = internalMutation({
  args: {
    batchSize: v.optional(v.number()),
    leaseMs: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
    runId: v.string(),
    inspectorVersion: v.optional(v.string()),
    targetOpenClawVersion: v.optional(v.string()),
    notifyOwners: v.optional(v.boolean()),
    inventorySchemaVersion: v.optional(v.number()),
    inventoryAnalysisVersion: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const runId = args.runId.trim();
    if (!runId) throw new Error("Package Inspector scan runId is required");
    const leaseMs = Math.max(
      60_000,
      Math.min(Math.round(args.leaseMs ?? 30 * 60_000), 2 * 60 * 60_000),
    );
    const cursorName = "nightly";
    const cursorDoc = await ctx.db
      .query("packageInspectorScanCursors")
      .withIndex("by_name", (q) => q.eq("name", cursorName))
      .unique();
    const expectedCursor = cursorDoc?.cursor ?? null;
    const hasPendingBatch = Boolean(cursorDoc && Object.hasOwn(cursorDoc, "pendingCursor"));
    // A GitHub workflow rerun keeps its run id. Let it reclaim an unacknowledged
    // page immediately so a failed attempt does not strand the cursor until expiry.
    const continuingSameRun = cursorDoc?.runId === runId;
    if (cursorDoc?.leaseExpiresAt && cursorDoc.leaseExpiresAt > now && !continuingSameRun) {
      return {
        ok: true as const,
        leased: true as const,
        items: [],
        nextCursor: hasPendingBatch ? (cursorDoc.pendingCursor ?? null) : expectedCursor,
      };
    }

    const { items, nextCursor, skippedUnchanged, skipped } = await listPackageInspectorScanBatch(
      ctx,
      {
        cursor: expectedCursor,
        batchSize: args.batchSize,
        inspectorVersion: args.inspectorVersion,
        targetOpenClawVersion: args.targetOpenClawVersion,
        notifyOwners: args.notifyOwners,
        inventorySchemaVersion: args.inventorySchemaVersion,
        inventoryAnalysisVersion: args.inventoryAnalysisVersion,
      },
    );
    if (cursorDoc) {
      await ctx.db.patch(cursorDoc._id, {
        cursor: expectedCursor,
        pendingCursor: nextCursor,
        runId,
        leaseExpiresAt: now + leaseMs,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("packageInspectorScanCursors", {
        name: cursorName,
        cursor: expectedCursor,
        pendingCursor: nextCursor,
        runId,
        leaseExpiresAt: now + leaseMs,
        updatedAt: now,
      });
    }
    return {
      ok: true as const,
      leased: false as const,
      items,
      nextCursor,
      skippedUnchanged,
      skipped,
    };
  },
});

export const acknowledgePackageInspectorScanBatchInternal = internalMutation({
  args: {
    runId: v.string(),
    cursor: v.union(v.string(), v.null()),
    leaseMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const runId = args.runId.trim();
    if (!runId) throw new Error("Package Inspector scan runId is required");
    const leaseMs = Math.max(
      60_000,
      Math.min(Math.round(args.leaseMs ?? 30 * 60_000), 2 * 60 * 60_000),
    );
    const cursorDoc = await ctx.db
      .query("packageInspectorScanCursors")
      .withIndex("by_name", (q) => q.eq("name", "nightly"))
      .unique();
    if (!cursorDoc || cursorDoc.runId !== runId) {
      throw new Error("Package Inspector scan run does not own the active lease");
    }
    if (!Object.hasOwn(cursorDoc, "pendingCursor") || cursorDoc.pendingCursor !== args.cursor) {
      throw new Error("Package Inspector scan acknowledgement cursor does not match the lease");
    }

    const completed = args.cursor === null;
    await ctx.db.patch(cursorDoc._id, {
      cursor: args.cursor,
      pendingCursor: undefined,
      runId: completed ? undefined : runId,
      leaseExpiresAt: completed ? now : now + leaseMs,
      updatedAt: now,
    });
    return { ok: true as const, cursor: args.cursor, completed };
  },
});

// Accepted releases dispatch a targeted bulk scan, which inspects the package's
// latest public release; anything else waits for the nightly sweep.
export const getPluginInspectorReleaseScanTargetInternal = internalQuery({
  args: {
    releaseId: v.id("packageReleases"),
  },
  handler: async (ctx, args) => {
    const release = await ctx.db.get(args.releaseId);
    const pkg = release ? await ctx.db.get(release.packageId) : null;
    if (!pkg || !isPublicSdkUsageRelease(pkg, release)) return null;
    return { packageName: pkg.name, version: release.version, releaseId: release._id };
  },
});

export const getPackageInspectorArtifactInternal = internalQuery({
  args: {
    releaseId: v.id("packageReleases"),
  },
  handler: async (ctx, args) => {
    const release = await ctx.db.get(args.releaseId);
    if (!isPublishedPackageRelease(release)) return null;
    const pkg = await ctx.db.get(release.packageId);
    if (
      !pkg ||
      pkg.softDeletedAt ||
      (pkg.family !== "code-plugin" && pkg.family !== "bundle-plugin") ||
      pkg.channel === "private" ||
      isPackageBlockedFromPublic(resolvePublicPackageScanStatus(pkg, release))
    ) {
      return null;
    }
    return {
      packageName: pkg.name,
      version: release.version,
      artifactKind: release.artifactKind ?? ("legacy-zip" as const),
      clawpackStorageId: release.clawpackStorageId,
      clawpackSha256: release.clawpackSha256,
      artifactSha256: sdkUsageArtifactSha256(release),
      npmIntegrity: release.npmIntegrity,
      npmShasum: release.npmShasum,
      npmTarballName: release.npmTarballName,
      files: release.files.map((file) => ({
        path: file.path,
        storageId: file.storageId,
      })),
    };
  },
});

export const ingestPackageInspectorScanResultsInternal = internalMutation({
  args: {
    packageId: v.id("packages"),
    releaseId: v.id("packageReleases"),
    inspectorVersion: v.optional(v.string()),
    targetOpenClawVersion: v.optional(v.string()),
    notifyOwners: v.optional(v.boolean()),
    findings: v.array(packageInspectorIssueInputValidator),
    sdkUsage: v.optional(sdkUsageReport),
    artifactSha256: v.optional(v.string()),
    inspectionFailed: v.optional(v.boolean()),
    // Distinguishes a scan that ran out of time from other tool failures.
    failure: v.optional(packageInspectorFailureValidator),
  },
  handler: async (ctx, args) => {
    if (
      args.sdkUsage &&
      (!args.inspectorVersion || !args.targetOpenClawVersion || !args.artifactSha256)
    ) {
      throw new ConvexError("SDK inventory requires inspector, target and artifact identities");
    }
    const [pkg, release] = await Promise.all([
      ctx.db.get(args.packageId),
      ctx.db.get(args.releaseId),
    ]);
    if (
      !pkg ||
      pkg.softDeletedAt ||
      !release ||
      release.softDeletedAt ||
      release.packageId !== pkg._id
    ) {
      throw new ConvexError("Package release not found");
    }
    // Inspector runs native-plugin package checks on every upload. Bundle
    // plugins have no package.json by design, so drop those findings here,
    // before they are stored or decide the scan outcome.
    const findings = filterPackageInspectorFindingsForFamily(pkg.family, args.findings);
    const result = args.inspectionFailed
      ? { ok: true as const, inserted: 0, shouldEmailOwner: false }
      : await insertPackageInspectorFindings(ctx, {
          packageId: pkg._id,
          releaseId: release._id,
          ownerUserId: pkg.ownerUserId,
          ownerPublisherId: pkg.ownerPublisherId,
          packageName: pkg.name,
          version: release.version,
          scanSource: "nightly",
          inspectorVersion: args.inspectorVersion,
          targetOpenClawVersion: args.targetOpenClawVersion,
          notifyOwners: args.notifyOwners,
          findings,
        });
    const { inspectorVersion, targetOpenClawVersion } = args;
    if (inspectorVersion && targetOpenClawVersion) {
      const outcome: PackageInspectorOutcome = args.inspectionFailed
        ? args.failure?.reason === "timeout"
          ? "timeout"
          : "tool_failure"
        : findings.length > 0
          ? "findings"
          : "clean";
      const sdkUsage = await recordPackageInspectorScan(ctx, {
        pkg,
        release,
        inspectorVersion,
        targetOpenClawVersion,
        notificationComplete:
          args.inspectionFailed !== true && args.notifyOwners === true && !result.shouldEmailOwner,
        inspectionFailed: args.inspectionFailed === true,
        report: args.sdkUsage,
        artifactSha256: args.artifactSha256,
        outcome,
        failure: args.inspectionFailed ? args.failure : undefined,
        scanSource: "nightly",
      });
      if (sdkUsage) return { ...result, sdkUsage };
    }
    return result;
  },
});

async function sendResendEmail(args: { to: string; subject: string; text: string; html: string }) {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM_EMAIL?.trim() || process.env.CLAWHUB_EMAIL_FROM?.trim();
  if (!apiKey || !from) return false;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: args.to,
        subject: args.subject,
        text: args.text,
        html: args.html,
      }),
    });
    if (!response.ok) {
      console.error(`Resend email failed: ${response.status} ${await response.text()}`);
      return false;
    }
    return true;
  } catch (error) {
    console.error("Resend email failed", error);
    return false;
  }
}

function pendingPackagePublicationMetadata(release: Doc<"packageReleases">) {
  return release.pendingPublication &&
    typeof release.pendingPublication === "object" &&
    !Array.isArray(release.pendingPublication)
    ? (release.pendingPublication as Record<string, unknown>)
    : {};
}

function stringPendingField(metadata: Record<string, unknown>, field: string, fallback?: string) {
  const value = metadata[field];
  return typeof value === "string" ? value : fallback;
}

function booleanPendingField(metadata: Record<string, unknown>, field: string, fallback: boolean) {
  const value = metadata[field];
  return typeof value === "boolean" ? value : fallback;
}

function stringArrayPendingField(metadata: Record<string, unknown>, field: string) {
  const value = metadata[field];
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : undefined;
}

// Staged Template categories were computed when the release was staged, possibly under an
// earlier taxonomy. Promotion applies the part of the current rule a mutation can: keep only
// the first category when it is current. Otherwise the staged list is left as it is, because
// a mutation cannot classify, and an untouched list still matches what a category backfill
// expects where a substituted "other" would not.
function promotedTemplateCategories(staged: string[] | undefined) {
  const first = resolveDeclaredTemplateCategory(staged);
  return first ? [first] : staged;
}

type PackageReleaseTagCleanupAssignment = {
  releaseId: Id<"packageReleases">;
  tags: string[];
};

function resolvePackageReleaseTagsForPublish(params: {
  family: Doc<"packages">["family"];
  currentLatestExists: boolean;
  currentLatestVersion?: string;
  candidateVersion: string;
  requestedTags: string[];
}) {
  const requestedLatest = params.requestedTags.some((tag) => tag.toLowerCase() === "latest");
  const currentLatestSemver = params.currentLatestVersion
    ? semver.valid(params.currentLatestVersion)
    : null;
  const candidateSemver = semver.valid(params.candidateVersion);
  const latestUsesSemver = params.family === "code-plugin" || params.family === "claw";
  // `latest` is reserved for the highest semver on versioned package families.
  // Callers default to this tag, so accepting it blindly would let backports roll the catalog back.
  const shouldPromoteLatest =
    requestedLatest &&
    (!latestUsesSemver ||
      !params.currentLatestExists ||
      (currentLatestSemver !== null &&
        candidateSemver !== null &&
        semver.gt(candidateSemver, currentLatestSemver)));
  const effectiveTags = [
    ...new Set(params.requestedTags.filter((tag) => tag.toLowerCase() !== "latest")),
  ];
  if (shouldPromoteLatest) effectiveTags.push("latest");
  return { effectiveTags, shouldPromoteLatest };
}

function getPackageTagReleaseId(
  pkg: Pick<Doc<"packages">, "_id" | "latestReleaseId" | "tags">,
  tag: string,
) {
  return tag === "latest" ? (pkg.tags.latest ?? pkg.latestReleaseId) : pkg.tags[tag];
}

async function resolvePackageCurrentLatestForPublish(
  ctx: Pick<MutationCtx, "db">,
  pkg: Pick<
    Doc<"packages">,
    "_id" | "family" | "latestReleaseId" | "latestVersionSummary" | "tags"
  >,
) {
  const latestReleaseId = getPackageTagReleaseId(pkg, "latest");
  if (!latestReleaseId) return { exists: false, version: undefined };
  if (pkg.family !== "code-plugin" && pkg.family !== "claw") {
    return { exists: true, version: pkg.latestVersionSummary?.version };
  }

  const latestRelease = await ctx.db.get(latestReleaseId);
  if (
    latestRelease &&
    latestRelease.packageId === pkg._id &&
    isPublishedPackageRelease(latestRelease)
  ) {
    return { exists: true, version: latestRelease.version };
  }
  // Keep the current pointer when its release row is missing or unusable.
  // Promotion without a comparable version could roll installs back to a backport.
  return { exists: true, version: pkg.latestVersionSummary?.version };
}

function planPackageReleaseTagReassignment(
  pkg: Pick<Doc<"packages">, "_id" | "latestReleaseId" | "tags">,
  releaseId: Id<"packageReleases">,
  effectiveTags: string[],
) {
  const cleanupTagsByRelease = new Map<Id<"packageReleases">, string[]>();
  const nextTags = { ...pkg.tags };

  for (const tag of new Set(effectiveTags)) {
    const priorReleaseId = getPackageTagReleaseId(pkg, tag);
    nextTags[tag] = releaseId;
    if (priorReleaseId && priorReleaseId !== releaseId) {
      cleanupTagsByRelease.set(priorReleaseId, [
        ...(cleanupTagsByRelease.get(priorReleaseId) ?? []),
        tag,
      ]);
    }
  }

  return {
    nextTags,
    cleanupAssignments: [...cleanupTagsByRelease].map(([priorReleaseId, tags]) => ({
      releaseId: priorReleaseId,
      tags,
    })),
  };
}

export const discardPendingPackagePublicationInternal = internalMutation({
  args: {
    packageId: v.id("packages"),
    releaseId: v.id("packageReleases"),
    createdNewParent: v.optional(v.boolean()),
    reason: v.optional(v.string()),
    attemptId: v.optional(v.id("publishAttempts")),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{
    deleted: boolean;
    parentDeleted?: boolean;
    retiredAttemptIds: Id<"publishAttempts">[];
  }> => {
    const release = await ctx.db.get(args.releaseId);
    if (
      release &&
      (release.packageId !== args.packageId || release.publicationStatus !== "pending")
    ) {
      return { deleted: false, retiredAttemptIds: [] };
    }

    const pkg = await ctx.db.get(args.packageId);
    const attempts: Doc<"publishAttempts">[] = [];
    if (args.attemptId) {
      const attempt = await ctx.db.get(args.attemptId);
      if (
        !attempt ||
        attempt.kind !== "package" ||
        attempt.packageId !== args.packageId ||
        attempt.packageReleaseId !== args.releaseId
      ) {
        throw new ConvexError("Publish attempt does not own the pending package release");
      }
      if (!ACTIVE_PUBLISH_ATTEMPT_STATUSES.some((status) => status === attempt.status)) {
        return { deleted: false, retiredAttemptIds: [] };
      }
      attempts.push(attempt);
    } else if (pkg) {
      for (const status of ACTIVE_PUBLISH_ATTEMPT_STATUSES) {
        // Bound large attempt reads; operators can call this mutation with attemptId for more.
        const matches = await ctx.db
          .query("publishAttempts")
          .withIndex("by_kind_status_slug_version_created", (q) => {
            const byName = q.eq("kind", "package").eq("status", status).eq("slug", pkg.name);
            return release ? byName.eq("version", release.version) : byName;
          })
          .take(200);
        attempts.push(...matches.filter((attempt) => attempt.packageReleaseId === args.releaseId));
      }
    }

    const storageIds = new Set<Id<"_storage">>();
    for (const file of release?.files ?? []) {
      if (typeof file.storageId === "string") {
        storageIds.add(file.storageId as Id<"_storage">);
      }
    }
    if (typeof release?.clawpackStorageId === "string") {
      storageIds.add(release.clawpackStorageId as Id<"_storage">);
    }
    if (release) await ctx.db.delete(release._id);
    await Promise.allSettled([...storageIds].map((storageId) => ctx.storage.delete(storageId)));

    // This reason is publisher-visible as `error` in the publish attempt status API.
    const error = args.reason ?? "Pending package release discarded";
    const now = Date.now();
    for (const attempt of attempts) {
      await ctx.db.patch(attempt._id, failedPublishAttemptPatch(attempt.status, error, now));
    }

    let parentDeleted = false;
    if (args.createdNewParent) {
      if (pkg && !pkg.latestReleaseId) {
        const remainingReleases = await ctx.db
          .query("packageReleases")
          .withIndex("by_package", (q) => q.eq("packageId", args.packageId))
          .take(1);
        if (remainingReleases.length === 0) {
          await ctx.db.delete(args.packageId);
          parentDeleted = true;
        }
      }
    }

    return {
      deleted: Boolean(release),
      parentDeleted,
      retiredAttemptIds: attempts.map((attempt) => attempt._id),
    };
  },
});

export const cleanupReassignedPackageReleaseTagsInternal = internalMutation({
  args: {
    packageId: v.id("packages"),
    assignments: v.array(
      v.object({
        releaseId: v.id("packageReleases"),
        tags: v.array(v.string()),
      }),
    ),
    offset: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const offset = Math.max(0, Math.floor(args.offset ?? 0));
    const pkg = await ctx.db.get(args.packageId);
    if (!pkg) return { cleaned: 0, scheduled: false };

    const batch = args.assignments.slice(offset, offset + PACKAGE_RELEASE_TAG_CLEANUP_BATCH_SIZE);
    let cleaned = 0;
    for (const assignment of batch) {
      const tagsToRemove = assignment.tags.filter(
        (tag) => getPackageTagReleaseId(pkg, tag) !== assignment.releaseId,
      );
      if (tagsToRemove.length === 0) continue;

      const priorRelease = await ctx.db.get(assignment.releaseId);
      if (
        !priorRelease ||
        priorRelease.packageId !== pkg._id ||
        !isPublishedPackageRelease(priorRelease)
      ) {
        continue;
      }
      const tagsToRemoveSet = new Set(tagsToRemove);
      const nextDistTags = (priorRelease.distTags ?? []).filter((tag) => !tagsToRemoveSet.has(tag));
      if (nextDistTags.length === (priorRelease.distTags ?? []).length) continue;
      await ctx.db.patch(priorRelease._id, { distTags: nextDistTags });
      cleaned += 1;
    }

    const nextOffset = offset + batch.length;
    const scheduled = nextOffset < args.assignments.length;
    if (scheduled) {
      await runAfterRef(ctx, 0, internalRefs.packages.cleanupReassignedPackageReleaseTagsInternal, {
        packageId: args.packageId,
        assignments: args.assignments,
        offset: nextOffset,
      });
    }
    return { cleaned, scheduled };
  },
});

async function schedulePackageReleaseTagCleanup(
  ctx: Pick<MutationCtx, "scheduler">,
  packageId: Id<"packages">,
  assignments: PackageReleaseTagCleanupAssignment[],
) {
  if (assignments.length === 0) return;
  await runAfterRef(ctx, 0, internalRefs.packages.cleanupReassignedPackageReleaseTagsInternal, {
    packageId,
    assignments,
  });
}

// Only called by a real attempt's new release insert or pending→published mutation.
// Scheduling here commits with visibility, even if later finalization followups retry.
async function scheduleTemplatePublishedEmail(
  ctx: MutationCtx,
  attemptId: Id<"publishAttempts">,
  release: Doc<"packageReleases">,
  publishedAt: number,
) {
  if (
    !isPublishedPackageRelease(release) ||
    isPackageBlockedFromPublic(resolvePackageReleaseScanStatus(release))
  )
    return;
  const attempt = await ctx.db.get(attemptId);
  if (
    !attempt ||
    attempt.kind !== "package" ||
    attempt.status !== "finalizing" ||
    attempt.userId !== release.createdBy ||
    attempt.version !== release.version ||
    (attempt.packageReleaseId && attempt.packageReleaseId !== release._id) ||
    (release.publishAttemptId && release.publishAttemptId !== attemptId) ||
    attempt.artifactFingerprint !==
      (release.clawManifestSummary ? release.clawpackSha256 : release.integritySha256)
  )
    return;
  const pkg = await getReadablePackageByName(ctx, attempt.slug);
  if (!pkg || pkg.family !== "claw" || pkg._id !== release.packageId) return;
  const user = await ctx.db.get(attempt.userId);
  const to = user?.email?.trim();
  if (!to || user?.deletedAt || user?.deactivatedAt) return;
  const owner = await getOwnerPublisher(ctx, pkg);
  const handle = normalizePublisherHandle(owner?.handle);
  if (
    !handle ||
    !PUBLISHER_HANDLE_PATTERN.test(handle) ||
    getPackageScopeOwnerMismatch(pkg.name, handle)
  )
    return;
  const path = buildTemplateDetailHref(pkg.name, handle);
  if (!path) return;
  if (!pkg.name.startsWith("@")) {
    // An exact scoped package takes precedence over an unscoped Template alias.
    // Don't email a working link that actually opens a different publisher artifact.
    const canonical = await getReadablePackageByName(ctx, `@${handle}/${pkg.name}`);
    if (canonical && canonical._id !== pkg._id && !hasNoPublishedPackageVersions(canonical)) return;
  }
  // A permitted suspicious verdict, a manual approval or an absent report isn't a clean audit.
  const auditPassed =
    attempt.checks.trufflehog.status === "clean" &&
    attempt.checks.clawscan.status === "clean" &&
    normalizePackageScanStatus(release.llmAnalysis?.verdict ?? release.llmAnalysis?.status) ===
      "clean";
  await ctx.scheduler.runAfter(0, internal.emailsNode.sendTemplatePublicationOutcomeInternal, {
    to,
    attemptId,
    outcome: "published",
    releaseId: release._id,
    publishedAt,
    auditPassed,
    // Transactional mail must not use a request, archive or publisher-supplied origin.
    templateUrl: "https://clawhub.ai" + path,
    packageName: pkg.name,
    displayName: release.clawManifestSummary?.agent.name || attempt.displayName,
    version: release.version,
  });
}

export const publishPendingReleaseInternal = internalMutation({
  args: {
    releaseId: v.id("packageReleases"),
    trustedPublishTokenId: v.optional(v.id("packagePublishTokens")),
    trustedPublishInventoryDigest: v.optional(v.string()),
    trustedPublishAuthorizationVersion: v.optional(v.literal(2)),
    manualRecoveryAttemptId: v.optional(v.id("publishAttempts")),
    manualRecoveryClaimId: v.optional(v.string()),
    publishAttemptId: v.optional(v.id("publishAttempts")),
    finalizationClaimId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const release = await ctx.db.get(args.releaseId);
    if (!release || release.softDeletedAt) {
      throw new ConvexError("Pending package release not found");
    }
    if (release.publicationStatus === undefined || release.publicationStatus === "published") {
      return {
        ok: true as const,
        packageId: release.packageId,
        releaseId: release._id,
      };
    }
    if (release.publicationStatus !== "pending") {
      throw new ConvexError(`Package release is ${release.publicationStatus}, not pending.`);
    }

    const pkg = await ctx.db.get(release.packageId);
    if (!pkg || pkg.softDeletedAt || pkg.family === "skill") {
      throw new ConvexError("Package not found");
    }

    await assertOperationalPackageRetryFinalization(ctx, pkg, release, args);

    const metadata = pendingPackagePublicationMetadata(release);
    const manualRecovery =
      manualPackageRecovery(metadata) || args.manualRecoveryAttemptId
        ? await assertManualRecoveryFinalization(
            ctx,
            pkg,
            release,
            args.manualRecoveryAttemptId,
            args.manualRecoveryClaimId,
          )
        : undefined;
    // Queueing does not preserve managed-publisher authority: membership, admin
    // status, and publisher availability can change while security checks run.
    if (release.files.some((file) => file.path === MANAGED_MCP_DEFINITION_PATH)) {
      const actorUserId =
        release.publishActor?.kind === "user" ? release.publishActor.userId : release.createdBy;
      const actor = await ctx.db.get(actorUserId);
      if (!actor || actor.deletedAt || actor.deactivatedAt) throw new ConvexError("Unauthorized");
      assertAdmin(actor);
      const publisher = pkg.ownerPublisherId ? await ctx.db.get(pkg.ownerPublisherId) : null;
      if (
        !publisher ||
        publisher.kind !== "org" ||
        publisher.handle !== "openclaw" ||
        publisher.deletedAt ||
        publisher.deactivatedAt ||
        pkg.family !== "bundle-plugin"
      ) {
        throw new ConvexError("Managed MCP publisher is unavailable");
      }
      const membership = await getPublisherMembership(ctx, publisher._id, actorUserId);
      if (!membership || !isPublisherRoleAllowed(membership.role, ["publisher"])) {
        throw new ConvexError("Managed MCP publishing access has been revoked");
      }
    }
    // The pending row and finalizer must present the same v2 binding. Recheck
    // mutable revocation and publisher state in the transaction that goes public.
    if (
      metadata.trustedPublishAuthorizationVersion !== undefined ||
      args.trustedPublishAuthorizationVersion !== undefined
    ) {
      if (
        metadata.trustedPublishAuthorizationVersion !== 2 ||
        typeof metadata.trustedPublishTokenId !== "string" ||
        typeof metadata.trustedPublishInventoryDigest !== "string" ||
        args.trustedPublishAuthorizationVersion !== 2 ||
        args.trustedPublishTokenId !== metadata.trustedPublishTokenId ||
        args.trustedPublishInventoryDigest !== metadata.trustedPublishInventoryDigest
      ) {
        throw new ConvexError(
          "Staged OpenClaw publish authorization no longer matches the release",
        );
      }
      const token = await ctx.db.get(args.trustedPublishTokenId);
      if (
        !token ||
        token.repository !== "openclaw/openclaw" ||
        token.authorizationVersion !== 2 ||
        (token.scope ?? "publish") !== "publish" ||
        !token.consumedAt ||
        token.revokedAt ||
        token.packageId !== release.packageId ||
        token.version !== release.version ||
        !token.inventoryDigest ||
        token.inventoryDigest !== metadata.trustedPublishInventoryDigest
      ) {
        throw new ConvexError(
          "Staged OpenClaw publish authorization no longer matches the release",
        );
      }
      const trustedPublisher = await ctx.db
        .query("packageTrustedPublishers")
        .withIndex("by_package", (q) => q.eq("packageId", token.packageId))
        .unique();
      if (!doesTrustedPublisherMatchPublishToken(trustedPublisher, token)) {
        throw new ConvexError(
          "Trusted publish authorization no longer matches the current trusted publisher",
        );
      }
    }

    const now = Date.now();
    const firstPublishedRelease = hasNoPublishedPackageVersions(pkg);
    const pendingFamily = stringPendingField(metadata, "family", pkg.family) as PackageFamily;
    await assertConsolidatedRelease(ctx, pkg, pendingFamily, release.runtimeId);
    const packageFamily = firstPublishedRelease ? pendingFamily : pkg.family;
    // Legacy user-owned Templates may not have a publisher row; keep their existing path.
    if (packageFamily === "claw" && pkg.ownerPublisherId) {
      const ownerPublisher = await ctx.db.get(pkg.ownerPublisherId);
      if (!ownerPublisher || ownerPublisher.deletedAt || ownerPublisher.deactivatedAt) {
        throw new ConvexError("Template package owner publisher is unavailable");
      }
      const ownerMismatch = getPackageScopeOwnerMismatch(pkg.normalizedName, ownerPublisher.handle);
      if (ownerMismatch) throw new ConvexError(ownerMismatch.message);
    }
    const currentLatest = await resolvePackageCurrentLatestForPublish(ctx, pkg);
    const { effectiveTags, shouldPromoteLatest } = resolvePackageReleaseTagsForPublish({
      family: packageFamily,
      currentLatestExists: currentLatest.exists,
      currentLatestVersion: currentLatest.version,
      candidateVersion: release.version,
      requestedTags: stringArrayPendingField(metadata, "tags") ?? release.distTags ?? [],
    });
    // Privacy is the parent channel. Publishing this release without
    // promoting it would leave a private artifact on a public package.
    if (
      privateReleaseWouldPublishUnderPublicPackage({
        shouldPromoteLatest,
        packageChannel: pkg.channel,
        releaseChannel: stringPendingField(metadata, "channel", pkg.channel),
      })
    ) {
      throw new ConvexError(PRIVATE_NON_LATEST_PUBLISH_ERROR);
    }
    // Staging does not freeze ownership or administrative identity repairs.
    // Recheck the effective claim in the transaction that makes it public.
    const publishedChannel = (
      shouldPromoteLatest ? stringPendingField(metadata, "channel", pkg.channel) : pkg.channel
    ) as Doc<"packages">["channel"];
    const publishedOfficial = shouldPromoteLatest
      ? booleanPendingField(metadata, "isOfficial", pkg.isOfficial)
      : pkg.isOfficial;
    await assertOfficialPluginIdAvailable(ctx, {
      ...pkg,
      family: packageFamily,
      runtimeId: release.runtimeId,
      channel: publishedChannel,
      isOfficial: publishedOfficial,
    });
    if (packageFamily === "code-plugin") {
      await assertPackageRuntimeIdAvailable(ctx, {
        ...pkg,
        runtimeId: release.runtimeId,
      });
    }
    const scanStatus = resolvePackageReleaseScanStatus(release);
    const releaseVerification = release.verification
      ? { ...release.verification, scanStatus }
      : release.verification;
    const publishedRelease = {
      ...release,
      publicationStatus: "published" as const,
      pendingPublication: undefined,
      distTags: effectiveTags,
      verification: releaseVerification,
    } as Doc<"packageReleases">;

    const { nextTags, cleanupAssignments } = planPackageReleaseTagReassignment(
      pkg,
      release._id,
      effectiveTags,
    );

    await ctx.db.patch(release._id, {
      publicationStatus: "published",
      pendingPublication: undefined,
      distTags: effectiveTags,
      verification: releaseVerification,
      ...(manualRecovery
        ? { publishActor: { kind: "user" as const, userId: manualRecovery.actorUserId } }
        : {}),
    });

    await ctx.db.patch(pkg._id, {
      // Late scan completion must not roll back the latest catalog metadata.
      displayName: shouldPromoteLatest
        ? stringPendingField(metadata, "displayName", pkg.displayName)
        : pkg.displayName,
      ownerUserId: pkg.ownerUserId,
      ownerPublisherId: pkg.ownerPublisherId,
      family: packageFamily,
      clawProfilePolicyVersion:
        firstPublishedRelease && packageFamily === "claw"
          ? CURRENT_TEMPLATE_PROFILE_POLICY_VERSION
          : pkg.clawProfilePolicyVersion,
      summary: shouldPromoteLatest ? release.summary : pkg.summary,
      icon: shouldPromoteLatest ? release.icon : pkg.icon,
      categories: shouldPromoteLatest
        ? packageFamily === "claw"
          ? promotedTemplateCategories(stringArrayPendingField(metadata, "categories"))
          : stringArrayPendingField(metadata, "categories")
        : pkg.categories,
      topics: shouldPromoteLatest ? stringArrayPendingField(metadata, "topics") : pkg.topics,
      ...(shouldPromoteLatest
        ? {
            inferredCategories: undefined,
            inferredTopics: undefined,
            inferredFromReleaseId: undefined,
            inferredCategoryConfidence: undefined,
            inferredTopicConfidence: undefined,
            inferredClassifierVersion: undefined,
            inferredTopicClassifierVersion: undefined,
            inferredInputHash: undefined,
            inferredTopicInputHash: undefined,
            inferredAt: undefined,
          }
        : {}),
      sourceRepo: shouldPromoteLatest
        ? stringPendingField(metadata, "sourceRepo", release.sourceRepo)
        : pkg.sourceRepo,
      runtimeId: shouldPromoteLatest ? release.runtimeId : pkg.runtimeId,
      channel: publishedChannel,
      isOfficial: publishedOfficial,
      latestReleaseId: shouldPromoteLatest ? release._id : pkg.latestReleaseId,
      latestVersionSummary: shouldPromoteLatest
        ? packageLatestSummaryFromRelease(publishedRelease)
        : pkg.latestVersionSummary,
      tags: nextTags,
      compatibility: shouldPromoteLatest ? release.compatibility : pkg.compatibility,
      verification: shouldPromoteLatest ? releaseVerification : pkg.verification,
      scanStatus: shouldPromoteLatest ? scanStatus : pkg.scanStatus,
      stats: { ...pkg.stats, versions: (pkg.stats?.versions ?? 0) + 1 },
      updatedAt: now,
    });
    await schedulePackageReleaseTagCleanup(ctx, pkg._id, cleanupAssignments);
    if (packageFamily === "claw" && args.publishAttemptId) {
      await scheduleTemplatePublishedEmail(ctx, args.publishAttemptId, publishedRelease, now);
    }

    return {
      ok: true as const,
      packageId: pkg._id,
      releaseId: release._id,
    };
  },
});

export const insertReleaseInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    ownerUserId: v.id("users"),
    ownerPublisherId: v.optional(v.id("publishers")),
    publishActor: packagePublishActorValidator,
    name: v.string(),
    displayName: v.string(),
    family: v.union(
      v.literal("skill"),
      v.literal("code-plugin"),
      v.literal("bundle-plugin"),
      v.literal("claw"),
    ),
    version: v.string(),
    publicationStatus: v.optional(v.union(v.literal("pending"), v.literal("published"))),
    // Only legacy attempts insert directly at finalization; seeds and repairs do not notify.
    publishAttemptId: v.optional(v.id("publishAttempts")),
    changelog: v.string(),
    icon: v.optional(v.string()),
    tags: v.array(v.string()),
    summary: v.string(),
    categories: v.optional(v.array(v.string())),
    topics: v.optional(v.array(v.string())),
    sourceRepo: v.optional(v.string()),
    runtimeId: v.optional(v.string()),
    channel: v.optional(
      v.union(v.literal("official"), v.literal("community"), v.literal("private")),
    ),
    compatibility: v.optional(v.any()),
    verification: v.optional(v.any()),
    // Retired static publish scan. Still accepted so stored insert args from
    // publish attempts staged before its removal can finalize; never persisted.
    staticScan: v.optional(v.any()),
    llmAnalysis: v.optional(llmAnalysisValidator),
    aigAnalysis: v.optional(aigAnalysisValidator),
    skillSpectorAnalysis: v.optional(skillSpectorAnalysisValidator),
    allowExistingRelease: v.optional(v.boolean()),
    files: storedFilesValidator,
    integritySha256: v.string(),
    sha256hash: v.string(),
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
    pluginManifestSummary: v.optional(v.any()),
    categoryClassification: v.optional(pluginCategoryClassificationValidator),
    clawManifestSummary: v.optional(v.any()),
    templateInventory: packageTemplateInventoryValidator,
    verifiedTemplateDisplay: v.optional(
      v.object({ binding: templateDisplayBindingValidator, data: templateDisplayDataValidator }),
    ),
    source: v.optional(v.any()),
    trustedPublishTokenId: v.optional(v.id("packagePublishTokens")),
    trustedPublishInventoryDigest: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const publicationStatus = args.publicationStatus ?? "published";
    const pendingPublication = publicationStatus === "pending";
    const prePublicationScanStatus = args.llmAnalysis
      ? normalizePackageScanStatus(args.llmAnalysis.verdict ?? args.llmAnalysis.status)
      : undefined;
    const releaseVerification =
      args.verification && prePublicationScanStatus
        ? { ...args.verification, scanStatus: prePublicationScanStatus }
        : args.verification;
    const normalizedName = normalizePackageName(args.name);
    let trustedPublishAuthorizationVersion: 2 | undefined;
    if (args.trustedPublishTokenId) {
      const token = await ctx.db.get(args.trustedPublishTokenId);
      if (
        !token ||
        token.revokedAt ||
        token.consumedAt ||
        token.expiresAt <= now ||
        (token.scope ?? "publish") !== "publish"
      ) {
        throw new ConvexError("Trusted publish authorization is missing, expired, or consumed");
      }
      if (
        token.version !== args.version ||
        (token.inventoryDigest !== undefined &&
          (!args.trustedPublishInventoryDigest ||
            token.inventoryDigest !== args.trustedPublishInventoryDigest))
      ) {
        throw new ConvexError(
          "Trusted publish authorization does not match this package transaction",
        );
      }
      assertOpenClawPublishAuthorizationVersion(token);
      const tokenPackage = await ctx.db.get(token.packageId);
      if (
        !tokenPackage ||
        tokenPackage.normalizedName !== normalizedName ||
        tokenPackage.softDeletedAt
      ) {
        throw new ConvexError("Trusted publish authorization package no longer matches");
      }
      const trustedPublisher = await ctx.db
        .query("packageTrustedPublishers")
        .withIndex("by_package", (q) => q.eq("packageId", token.packageId))
        .unique();
      if (!doesTrustedPublisherMatchPublishToken(trustedPublisher, token)) {
        throw new ConvexError(
          "Trusted publish authorization no longer matches the current trusted publisher",
        );
      }
      // Consuming inside this mutation makes replay impossible: any later failure
      // rolls this patch back with the release insert.
      await ctx.db.patch(token._id, { consumedAt: now });
      trustedPublishAuthorizationVersion = token.authorizationVersion;
    } else if (args.trustedPublishInventoryDigest) {
      throw new ConvexError("Trusted publish inventory requires a publish token");
    }
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    const owner = await ctx.db.get(args.ownerUserId);
    if (!owner || owner.deletedAt || owner.deactivatedAt) {
      throw new ConvexError("Package owner is unavailable");
    }
    const ownerPublisher = args.ownerPublisherId ? await ctx.db.get(args.ownerPublisherId) : null;
    if (
      args.ownerPublisherId &&
      (!ownerPublisher || ownerPublisher.deletedAt || ownerPublisher.deactivatedAt)
    ) {
      throw new ConvexError("Package owner publisher is unavailable");
    }
    if (args.family === "claw" && ownerPublisher) {
      const ownerMismatch = getPackageScopeOwnerMismatch(normalizedName, ownerPublisher.handle);
      if (ownerMismatch) throw new ConvexError(ownerMismatch.message);
    }
    if (ownerPublisher?.kind === "user" && ownerPublisher.linkedUserId) {
      const linkedPublisherUser = await ctx.db.get(ownerPublisher.linkedUserId);
      if (
        !linkedPublisherUser ||
        linkedPublisherUser.deletedAt ||
        linkedPublisherUser.deactivatedAt
      ) {
        throw new ConvexError("Package owner publisher is unavailable");
      }
    }
    if (args.publishActor?.kind === "user" && args.publishActor.userId !== args.actorUserId) {
      throw new ConvexError("Publish actor must match the authenticated actor");
    }
    if (args.publishActor?.kind === "user" && ownerPublisher?.kind === "org") {
      const membership = await getPublisherMembership(
        ctx,
        ownerPublisher._id,
        args.publishActor.userId,
      );
      if (!membership || !isPublisherRoleAllowed(membership.role, ["publisher"])) {
        throw new ConvexError(
          `You do not have publish access for "@${ownerPublisher.handle}". Ask an owner or admin to add you before publishing this package.`,
        );
      }
    }
    if (args.ownerUserId !== args.actorUserId) {
      assertAdmin(actor);
    }
    const officialPublisher = await getOwnerPublisher(ctx, {
      ownerPublisherId: args.ownerPublisherId,
      ownerUserId: args.ownerUserId,
    });
    const publisherOfficial = await isOfficialPublisher(ctx, officialPublisher);
    if (args.channel === "official" && !publisherOfficial) {
      throw new ConvexError("Only official publishers may publish to the official channel");
    }
    const existing = await getPackageByNormalizedName(ctx, normalizedName);
    const existingIsReservation = isReservedPackagePlaceholder(existing);
    const nextNameLabel = typeof args.name === "string" ? args.name : "<unknown>";
    if (existing?.softDeletedAt) {
      throw new ConvexError(
        `Package "${nextNameLabel}" was deleted. Restore it before publishing another release or choose a new package name.`,
      );
    }
    const nextChannel = derivePackagePublisherChannel({
      requestedChannel: args.channel,
      currentChannel: existing?.channel,
      currentIsReservation: existingIsReservation,
      publisherOfficial,
    });
    const nextIsOfficial = nextChannel === "official";
    const nextVersionLabel = typeof args.version === "string" ? args.version : "<unknown>";
    if (existing) {
      const existingOwnerKey = getPackageOwnerKey(existing, {
        nextOwnerPublisherId: args.ownerPublisherId,
        ownerPublisher,
      });
      const nextOwnerKey = getRequestedPackageOwnerKey({
        ownerUserId: args.ownerUserId,
        ownerPublisherId: args.ownerPublisherId,
      });
      if (existingOwnerKey !== nextOwnerKey) {
        throw new ConvexError("Package already exists and belongs to another publisher");
      }
    }
    if (existing) await assertConsolidatedRelease(ctx, existing, args.family, args.runtimeId);
    if (existing && existing.family !== args.family && !existingIsReservation) {
      throw new ConvexError(
        `Package "${nextNameLabel}" already exists as a ${toPublicPackageFamily(existing.family)}; family changes are not allowed`,
      );
    }
    if (
      existing &&
      existing.family === "code-plugin" &&
      existing.runtimeId &&
      args.runtimeId &&
      existing.runtimeId !== args.runtimeId
    ) {
      throw new ConvexError(
        `Package "${nextNameLabel}" already exists with plugin id "${existing.runtimeId}"; runtime id changes are not allowed`,
      );
    }
    const currentLatest = existing
      ? await resolvePackageCurrentLatestForPublish(ctx, existing)
      : { exists: false, version: undefined };
    const { effectiveTags, shouldPromoteLatest } = resolvePackageReleaseTagsForPublish({
      family: args.family,
      currentLatestExists: currentLatest.exists,
      currentLatestVersion: currentLatest.version,
      candidateVersion: args.version,
      requestedTags: args.tags,
    });
    const publishedChannel = existing && !shouldPromoteLatest ? existing.channel : nextChannel;
    const publishedOfficial =
      existing && !shouldPromoteLatest ? existing.isOfficial : nextIsOfficial;
    await assertOfficialPluginIdAvailable(ctx, {
      _id: existing?._id,
      family: args.family,
      channel: publishedChannel,
      isOfficial: publishedOfficial,
      ownerPublisherId: args.ownerPublisherId ?? existing?.ownerPublisherId,
      runtimeId: args.runtimeId,
    });
    if (args.family === "code-plugin" && args.runtimeId) {
      await assertPackageRuntimeIdAvailable(ctx, {
        _id: existing?._id,
        ownerUserId: args.ownerUserId,
        ownerPublisherId: args.ownerPublisherId ?? existing?.ownerPublisherId,
        runtimeId: args.runtimeId,
      });
    }

    const createdNewParent = !existing;
    const pkgId =
      existing?._id ??
      (await ctx.db.insert("packages", {
        name: args.name,
        normalizedName,
        displayName: args.displayName,
        summary: args.summary,
        icon: args.icon,
        ownerUserId: args.ownerUserId,
        ownerPublisherId: args.ownerPublisherId,
        family: args.family,
        clawProfilePolicyVersion:
          args.family === "claw" ? CURRENT_TEMPLATE_PROFILE_POLICY_VERSION : undefined,
        channel: nextChannel,
        isOfficial: nextIsOfficial,
        runtimeId: args.runtimeId,
        sourceRepo: args.sourceRepo,
        categories: args.categories,
        topics: args.topics,
        tags: {},
        compatibility: args.compatibility,
        verification: releaseVerification,
        scanStatus: releaseVerification?.scanStatus,
        stats: { downloads: 0, installs: 0, stars: 0, versions: 0 },
        ...computePackageRecommendationPatch(
          {
            downloads: 0,
            installs: 0,
            stars: 0,
            versions: 0,
          },
          {
            createdAt: now,
            updatedAt: now,
            now,
          },
        ),
        createdAt: now,
        updatedAt: now,
      }));

    if (existing) {
      const releaseExists = await ctx.db
        .query("packageReleases")
        .withIndex("by_package_version", (q) =>
          q.eq("packageId", existing._id).eq("version", args.version),
        )
        .unique();
      if (releaseExists) {
        const matchesExactTemplateArtifact =
          args.family !== "claw" ||
          (typeof args.clawpackSha256 === "string" &&
            releaseExists.clawpackSha256 === args.clawpackSha256);
        const matchesExistingOwner =
          args.ownerPublisherId !== undefined
            ? existing.ownerPublisherId === args.ownerPublisherId
            : existing.ownerPublisherId === undefined && existing.ownerUserId === args.ownerUserId;
        const allowExactTemplateRetry =
          args.family === "claw" && matchesExistingOwner && matchesExactTemplateArtifact;
        // Staged retries are resolved before insertion. A concurrent insert must
        // reject here so a new attempt never references an unadopted candidate ZIP.
        const canReuseExistingRelease =
          !pendingPublication &&
          (args.allowExistingRelease ||
            (allowExactTemplateRetry &&
              isPublishedPackageRelease(releaseExists) &&
              releaseExists.manualModeration?.state !== "quarantined" &&
              releaseExists.manualModeration?.state !== "revoked" &&
              resolvePackageReleaseScanStatus(releaseExists) !== "malicious"));
        if (
          canReuseExistingRelease &&
          !releaseExists.softDeletedAt &&
          releaseExists.integritySha256 === args.integritySha256 &&
          matchesExactTemplateArtifact
        ) {
          return {
            ok: true as const,
            packageId: existing._id,
            releaseId: releaseExists._id,
            reusedExistingRelease: true,
          };
        }
        throw new ConvexError(
          `Version ${nextVersionLabel} already exists. Increment the version number and try again.`,
        );
      }
    }
    if (
      !pendingPublication &&
      privateReleaseWouldPublishUnderPublicPackage({
        shouldPromoteLatest,
        packageChannel: existing?.channel,
        releaseChannel: nextChannel,
      })
    ) {
      throw new ConvexError(PRIVATE_NON_LATEST_PUBLISH_ERROR);
    }

    const releaseId = await ctx.db.insert("packageReleases", {
      packageId: pkgId,
      version: args.version,
      ...(args.family === "code-plugin" || args.family === "bundle-plugin"
        ? { pluginFamily: args.family }
        : {}),
      publicationStatus,
      pendingPublication: pendingPublication
        ? {
            displayName: args.displayName,
            ownerUserId: args.ownerUserId,
            ownerPublisherId: args.ownerPublisherId,
            family: args.family,
            summary: args.summary,
            icon: args.icon,
            categories: args.categories,
            topics: args.topics,
            sourceRepo: args.sourceRepo,
            runtimeId: args.runtimeId,
            channel: nextChannel,
            isOfficial: nextIsOfficial,
            tags: effectiveTags,
            trustedPublishTokenId:
              trustedPublishAuthorizationVersion === 2 ? args.trustedPublishTokenId : undefined,
            trustedPublishInventoryDigest:
              trustedPublishAuthorizationVersion === 2
                ? args.trustedPublishInventoryDigest
                : undefined,
            trustedPublishAuthorizationVersion,
          }
        : undefined,
      changelog: args.changelog,
      summary: args.summary,
      icon: args.icon,
      distTags: effectiveTags,
      files: args.files,
      integritySha256: args.integritySha256,
      sha256hash: args.sha256hash,
      artifactKind: args.artifactKind,
      clawpackStorageId: args.clawpackStorageId,
      clawpackSha256: args.clawpackSha256,
      clawpackSize: args.clawpackSize,
      clawpackFormat: args.clawpackFormat,
      npmIntegrity: args.npmIntegrity,
      npmShasum: args.npmShasum,
      npmTarballName: args.npmTarballName,
      npmUnpackedSize: args.npmUnpackedSize,
      npmFileCount: args.npmFileCount,
      extractedPackageJson: args.extractedPackageJson,
      extractedPluginManifest: args.extractedPluginManifest,
      normalizedBundleManifest: args.normalizedBundleManifest,
      bundleManifestFormat: args.bundleManifestFormat,
      agentPluginSchema: args.agentPluginSchema,
      pluginManifestSummary: args.pluginManifestSummary,
      categoryClassification: args.categoryClassification,
      clawManifestSummary: args.clawManifestSummary,
      templateInventory: args.templateInventory,
      compatibility: args.compatibility,
      runtimeId: args.runtimeId,
      sourceRepo: args.sourceRepo,
      verification: releaseVerification,
      llmAnalysis: args.llmAnalysis,
      aigAnalysis: args.aigAnalysis,
      skillSpectorAnalysis: args.skillSpectorAnalysis,
      source: args.source,
      createdBy: args.actorUserId,
      publishActor: args.publishActor,
      createdAt: now,
    });

    // Write once when adopting the release, not on retries or when its visibility changes.
    if (args.family === "claw" && args.verifiedTemplateDisplay) {
      const { binding, data } = args.verifiedTemplateDisplay;
      await writeTemplateDisplaySnapshot(ctx, releaseId, binding, data);
    }
    const pkg = existing ?? (await ctx.db.get(pkgId));
    if (!pkg) throw new ConvexError("Package insert failed");
    if (pendingPublication) {
      return {
        ok: true as const,
        packageId: pkgId,
        releaseId,
        publicationStatus,
        createdNewParent,
      };
    }

    const { nextTags, cleanupAssignments } = planPackageReleaseTagReassignment(
      pkg,
      releaseId,
      effectiveTags,
    );

    await ctx.db.patch(pkgId, {
      displayName:
        args.family === "bundle-plugin" && !shouldPromoteLatest
          ? pkg.displayName
          : args.displayName,
      ownerUserId: args.ownerUserId,
      ownerPublisherId: args.ownerPublisherId ?? pkg.ownerPublisherId,
      family: existingIsReservation ? args.family : pkg.family,
      clawProfilePolicyVersion:
        existingIsReservation && args.family === "claw"
          ? CURRENT_TEMPLATE_PROFILE_POLICY_VERSION
          : pkg.clawProfilePolicyVersion,
      summary: shouldPromoteLatest ? args.summary : pkg.summary,
      icon: shouldPromoteLatest ? args.icon : pkg.icon,
      categories: shouldPromoteLatest ? args.categories : pkg.categories,
      topics: shouldPromoteLatest ? args.topics : pkg.topics,
      ...(shouldPromoteLatest
        ? {
            inferredCategories: undefined,
            inferredTopics: undefined,
            inferredFromReleaseId: undefined,
            inferredCategoryConfidence: undefined,
            inferredTopicConfidence: undefined,
            inferredClassifierVersion: undefined,
            inferredTopicClassifierVersion: undefined,
            inferredInputHash: undefined,
            inferredTopicInputHash: undefined,
            inferredAt: undefined,
          }
        : {}),
      sourceRepo: args.sourceRepo,
      runtimeId: shouldPromoteLatest ? args.runtimeId : pkg.runtimeId,
      channel: publishedChannel,
      isOfficial: publishedOfficial,
      latestReleaseId: shouldPromoteLatest ? releaseId : pkg.latestReleaseId,
      latestVersionSummary: shouldPromoteLatest
        ? {
            version: args.version,
            createdAt: now,
            changelog: args.changelog,
            icon: args.icon,
            ...packageThemePreviewFields(args.pluginManifestSummary),
            compatibility: args.compatibility,
            verification: releaseVerification,
            artifact: packageArtifactSummary(args),
          }
        : pkg.latestVersionSummary,
      tags: nextTags,
      compatibility: shouldPromoteLatest ? args.compatibility : pkg.compatibility,
      verification: shouldPromoteLatest ? releaseVerification : pkg.verification,
      scanStatus: shouldPromoteLatest ? releaseVerification?.scanStatus : pkg.scanStatus,
      stats: { ...pkg.stats, versions: (pkg.stats?.versions ?? 0) + 1 },
      updatedAt: now,
    });
    await schedulePackageReleaseTagCleanup(ctx, pkgId, cleanupAssignments);
    if (args.family === "claw" && args.publishAttemptId) {
      const release = await ctx.db.get(releaseId);
      if (release) await scheduleTemplatePublishedEmail(ctx, args.publishAttemptId, release, now);
    }

    return {
      ok: true as const,
      packageId: pkgId,
      releaseId,
    };
  },
});
function isReleaseActive(
  release: Doc<"packageReleases"> | null | undefined,
): release is Doc<"packageReleases"> {
  return Boolean(release && !release.softDeletedAt);
}

async function recordMaliciousPluginReleaseFinding(
  ctx: Pick<MutationCtx, "scheduler">,
  pkg: Doc<"packages">,
  release: Doc<"packageReleases">,
  trigger: string,
) {
  const artifactSha256 = getPackageReleaseArtifactSha256(release);
  await ctx.scheduler.runAfter(0, internal.users.recordMaliciousArtifactFindingInternal, {
    ownerUserId: release.createdBy,
    artifactKind: "plugin",
    artifactName: pkg.normalizedName,
    version: release.version,
    trigger,
    ...(release.llmAnalysis?.summary ? { findingSummary: release.llmAnalysis.summary } : {}),
    ...(artifactSha256 ? { sha256hash: artifactSha256 } : {}),
  });
}

async function quarantineMaliciousNonLatestPackageRelease(
  ctx: Pick<MutationCtx, "db"> & Partial<Pick<MutationCtx, "scheduler">>,
  pkg: Doc<"packages">,
  release: Doc<"packageReleases">,
  trigger: string,
) {
  const now = Date.now();
  const maliciousVerification = release.verification
    ? { ...release.verification, scanStatus: "malicious" as const }
    : release.verification;
  await ctx.db.patch(release._id, {
    verification: maliciousVerification,
    softDeletedAt: now,
  });

  const nextTags = Object.fromEntries(
    Object.entries(pkg.tags ?? {}).filter(([, releaseId]) => releaseId !== release._id),
  ) as Doc<"packages">["tags"];
  if (Object.keys(nextTags).length !== Object.keys(pkg.tags ?? {}).length) {
    const packagePatch: Partial<Doc<"packages">> = {
      tags: nextTags,
      updatedAt: now,
    };

    await ctx.db.patch(pkg._id, packagePatch);
  }

  if (ctx.scheduler) {
    await recordMaliciousPluginReleaseFinding(
      ctx as Pick<MutationCtx, "scheduler">,
      pkg,
      release,
      trigger,
    );
  }
}

async function quarantineMaliciousLatestPackageRelease(
  ctx: Pick<MutationCtx, "db"> & Partial<Pick<MutationCtx, "scheduler">>,
  pkg: Doc<"packages">,
  release: Doc<"packageReleases">,
  trigger: string,
) {
  const now = Date.now();
  const maliciousVerification = release.verification
    ? { ...release.verification, scanStatus: "malicious" as const }
    : release.verification;
  const quarantinedRelease = {
    ...release,
    verification: maliciousVerification,
    softDeletedAt: now,
  } as Doc<"packageReleases">;

  await ctx.db.patch(release._id, {
    verification: maliciousVerification,
    softDeletedAt: now,
  });

  const releases = await ctx.db
    .query("packageReleases")
    .withIndex("by_package", (q) => q.eq("packageId", pkg._id))
    .collect();
  const activeNonMaliciousReleases = releases
    .map((candidate) => (candidate._id === release._id ? quarantinedRelease : candidate))
    .filter(
      (candidate) =>
        !candidate.softDeletedAt &&
        resolvePackageReleaseScanStatus(candidate) !== "malicious" &&
        // Administrative identity repairs do not rewrite historical artifacts. Never promote an
        // incompatible historical id, but always commit quarantine of the malicious release.
        (pkg.family !== "code-plugin" || !pkg.runtimeId || candidate.runtimeId === pkg.runtimeId),
    );
  // Historical bundle releases can have a different ID. Quarantine must still complete if
  // another official package claimed that ID after this release stopped being latest.
  const conflictingIds = new Set<string>();
  for (const runtimeId of new Set(
    activeNonMaliciousReleases.map((candidate) => candidate.runtimeId),
  )) {
    if (
      runtimeId &&
      runtimeId !== pkg.runtimeId &&
      (await findConflictingOfficialPlugin(ctx, { ...pkg, runtimeId }))
    ) {
      conflictingIds.add(runtimeId);
    }
  }
  const eligible = activeNonMaliciousReleases.filter(
    (candidate) => !candidate.runtimeId || !conflictingIds.has(candidate.runtimeId),
  );
  const nextLatest = getPreferredRestoredPackageRelease(pkg.family, eligible);
  const nextTags = rebuildPackageTagsFromActiveReleases(eligible);
  if (nextLatest) {
    nextTags.latest = nextLatest._id;
    if (!(nextLatest.distTags ?? []).includes("latest")) {
      await ctx.db.patch(nextLatest._id, {
        distTags: [...(nextLatest.distTags ?? []), "latest"],
      });
    }
  } else {
    delete nextTags.latest;
  }

  const restoredRuntimeId = packageRuntimeIdFromRelease(nextLatest);
  const restoredSourceRepo = packageSourceRepoFromRelease(nextLatest);
  const packagePatch: Partial<Doc<"packages">> = {
    tags: nextTags,
    latestReleaseId: nextLatest?._id,
    ...(pkg.family === "code-plugin" || pkg.family === "bundle-plugin"
      ? { categories: nextLatest?.pluginManifestSummary?.categories }
      : {}),
    latestVersionSummary: packageLatestSummaryFromRelease(nextLatest),
    summary: nextLatest?.summary,
    icon: nextLatest?.icon,
    sourceRepo: restoredSourceRepo,
    runtimeId:
      pkg.family === "code-plugin" ? (pkg.runtimeId ?? restoredRuntimeId) : restoredRuntimeId,
    compatibility: nextLatest?.compatibility,
    verification: nextLatest?.verification,
    scanStatus: nextLatest ? resolvePackageReleaseScanStatus(nextLatest) : "malicious",
    updatedAt: now,
  };
  // The package trigger projects this exact survivor into both category/search indexes.
  await ctx.db.patch(pkg._id, packagePatch);

  if (ctx.scheduler) {
    await recordMaliciousPluginReleaseFinding(
      ctx as Pick<MutationCtx, "scheduler">,
      pkg,
      release,
      trigger,
    );
  }
}

type SyncLatestPackageVerificationOptions = {
  quarantineMaliciousLatest?: boolean;
  maliciousTrigger?: string;
};

async function syncLatestPackageVerification(
  ctx: Pick<MutationCtx, "db"> & Partial<Pick<MutationCtx, "scheduler">>,
  release: Doc<"packageReleases">,
  options: SyncLatestPackageVerificationOptions = {},
) {
  const pkg = await ctx.db.get(release.packageId);
  const scanStatus = resolvePackageReleaseScanStatus(release);
  if (!pkg) return;

  if (scanStatus === "malicious" && options.quarantineMaliciousLatest) {
    if (pkg.latestReleaseId !== release._id) {
      await quarantineMaliciousNonLatestPackageRelease(
        ctx,
        pkg,
        release,
        options.maliciousTrigger ?? "malicious.llm_malicious",
      );
      return;
    }
    await quarantineMaliciousLatestPackageRelease(
      ctx,
      pkg,
      release,
      options.maliciousTrigger ?? "malicious.llm_malicious",
    );
    return;
  }

  if (pkg.latestReleaseId !== release._id) return;

  const nextVerification = pkg.verification
    ? {
        ...pkg.verification,
        scanStatus,
      }
    : pkg.latestVersionSummary?.verification
      ? {
          ...pkg.latestVersionSummary.verification,
          scanStatus,
        }
      : undefined;
  const nextLatestVersionSummary = pkg.latestVersionSummary
    ? {
        ...pkg.latestVersionSummary,
        verification: nextVerification,
      }
    : pkg.latestVersionSummary;

  await ctx.db.patch(pkg._id, {
    verification: nextVerification,
    scanStatus,
    latestVersionSummary: nextLatestVersionSummary,
  });
}

export const updateReleaseSkillSpectorAnalysisInternal = internalMutation({
  args: {
    releaseId: v.id("packageReleases"),
    skillSpectorAnalysis: v.optional(skillSpectorAnalysisValidator),
  },
  handler: async (ctx, args) => {
    const release = await ctx.db.get(args.releaseId);
    if (!isReleaseActive(release)) return;
    await ctx.db.patch(args.releaseId, {
      skillSpectorAnalysis: args.skillSpectorAnalysis,
    });
  },
});

export const updateReleaseAigAnalysisInternal = internalMutation({
  args: {
    releaseId: v.id("packageReleases"),
    aigAnalysis: v.optional(aigAnalysisValidator),
  },
  handler: async (ctx, args) => {
    const release = await ctx.db.get(args.releaseId);
    if (!isReleaseActive(release)) return;
    await ctx.db.patch(args.releaseId, {
      aigAnalysis: args.aigAnalysis,
    });
  },
});

type ReleaseLlmAnalysis = NonNullable<Doc<"packageReleases">["llmAnalysis"]>;

async function applyReleaseSecurityAnalysis(
  ctx: Pick<MutationCtx, "db"> & Partial<Pick<MutationCtx, "scheduler">>,
  release: Doc<"packageReleases">,
  results: Pick<
    Doc<"packageReleases">,
    "endorAnalysis" | "skillSpectorAnalysis" | "aigAnalysis"
  > & {
    llmAnalysis: ReleaseLlmAnalysis;
  },
) {
  await ctx.db.patch(release._id, results);
  const updatedRelease = { ...release, ...results };
  const { llmAnalysis } = results;
  const llmVerdict = (llmAnalysis.verdict ?? llmAnalysis.status).trim().toLowerCase();
  await syncLatestPackageVerification(ctx, updatedRelease, {
    quarantineMaliciousLatest: llmVerdict === "malicious",
    maliciousTrigger: "malicious.llm_malicious",
  });
}

export const completeReleaseSecurityScanInternal = internalMutation({
  args: {
    releaseId: v.id("packageReleases"),
    jobId: v.id("securityScanJobs"),
    leaseToken: v.string(),
    runId: v.optional(v.string()),
    llmAnalysis: v.optional(llmAnalysisValidator),
    aigAnalysis: v.optional(aigAnalysisValidator),
    skillSpectorAnalysis: v.optional(skillSpectorAnalysisValidator),
    endorAnalysis: v.optional(endorAnalysisValidator),
  },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    if (
      !job ||
      job.status !== "running" ||
      job.targetKind !== "packageRelease" ||
      job.packageReleaseId !== args.releaseId ||
      job.leaseToken !== args.leaseToken
    ) {
      throw new ConvexError("Lease mismatch");
    }
    const release = await ctx.db.get(args.releaseId);
    if (!isReleaseActive(release)) throw new ConvexError("Package release not found");
    const endorAnalysis = args.endorAnalysis
      ? endorAnalysisSchema.parse(args.endorAnalysis)
      : undefined;

    const pkg = await ctx.db.get(release.packageId);
    if (job.scanMode === "endor-report-only") {
      if (!isSingleScanPlugin(pkg?.family) || !endorAnalysis) {
        throw new ConvexError("Endor report-only completion requires a plugin report");
      }
      if (args.llmAnalysis || args.aigAnalysis || args.skillSpectorAnalysis) {
        throw new ConvexError("Endor report-only jobs cannot replace ClawScan evidence");
      }
      // No verification, moderation, tags, files or admitted scanner evidence changes.
      await ctx.db.patch(release._id, { endorAnalysis });
    } else {
      if (!args.llmAnalysis) throw new ConvexError("ClawScan analysis is required");
      if (isSingleScanPlugin(pkg?.family)) {
        if (!isExplicitPluginScanSource(job.source)) {
          throw new ConvexError("Automatic plugin ClawScan jobs are retired");
        }
        assertPluginScanEvidence(args.llmAnalysis, args.aigAnalysis);
      }
      await applyReleaseSecurityAnalysis(ctx, release, {
        llmAnalysis: args.llmAnalysis,
        ...(args.aigAnalysis ? { aigAnalysis: args.aigAnalysis } : {}),
        ...(args.skillSpectorAnalysis !== undefined
          ? { skillSpectorAnalysis: args.skillSpectorAnalysis }
          : {}),
        ...(endorAnalysis ? { endorAnalysis } : {}),
      });
    }

    const now = Date.now();
    await ctx.db.patch(args.jobId, {
      status: "succeeded",
      runId: args.runId,
      completedAt: now,
      leaseToken: undefined,
      leaseExpiresAt: undefined,
      updatedAt: now,
    });
    return { ok: true as const };
  },
});

export const updateReleaseLlmAnalysisInternal = internalMutation({
  args: {
    releaseId: v.id("packageReleases"),
    llmAnalysis: llmAnalysisValidator,
  },
  handler: async (ctx, args) => {
    const release = await ctx.db.get(args.releaseId);
    if (!isReleaseActive(release)) return;
    await applyReleaseSecurityAnalysis(ctx, release, { llmAnalysis: args.llmAnalysis });
  },
});

export const backfillLatestPackageScanStatusInternal = internalMutation({
  args: {
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const batchSize = Math.max(10, Math.min(args.batchSize ?? 100, 200));
    const { page, continueCursor, isDone } = await ctx.db
      .query("packages")
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });

    let patched = 0;
    for (const pkg of page) {
      if (!pkg.latestReleaseId) continue;
      const release = await ctx.db.get(pkg.latestReleaseId);
      if (!isReleaseActive(release)) continue;

      const scanStatus = resolvePackageReleaseScanStatus(release);
      const releaseVerification = release.verification
        ? { ...release.verification, scanStatus }
        : release.verification;
      if (release.verification?.scanStatus !== releaseVerification?.scanStatus) {
        await ctx.db.patch(release._id, { verification: releaseVerification });
      }

      const nextVerification = pkg.verification
        ? { ...pkg.verification, scanStatus }
        : pkg.latestVersionSummary?.verification
          ? { ...pkg.latestVersionSummary.verification, scanStatus }
          : undefined;
      const nextLatestVersionSummary = pkg.latestVersionSummary
        ? {
            ...pkg.latestVersionSummary,
            verification: nextVerification,
          }
        : pkg.latestVersionSummary;

      if (
        pkg.scanStatus !== scanStatus ||
        pkg.verification?.scanStatus !== nextVerification?.scanStatus ||
        pkg.latestVersionSummary?.verification?.scanStatus !==
          nextLatestVersionSummary?.verification?.scanStatus
      ) {
        await ctx.db.patch(pkg._id, {
          verification: nextVerification,
          scanStatus,
          latestVersionSummary: nextLatestVersionSummary,
        });
        patched++;
      } else {
        await syncPackageSearchDigestForPackageId(ctx, pkg._id);
      }
    }

    if (!isDone) {
      await ctx.scheduler.runAfter(0, internal.packages.backfillLatestPackageScanStatusInternal, {
        cursor: continueCursor,
        batchSize: args.batchSize,
      });
    }

    return { patched, isDone, scanned: page.length };
  },
});

export const backfillLatestPackageScanStatus = action({
  args: {
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const { user } = await requireUserFromAction(ctx);
    assertAdmin(user);
    return await runMutationRef(
      ctx,
      internalRefs.packages.backfillLatestPackageScanStatusInternal,
      {
        batchSize: args.batchSize,
      },
    );
  },
});

export const normalizeOfficialPublisherPackagesInternal = internalMutation({
  args: {
    family: v.optional(v.union(v.literal("code-plugin"), v.literal("bundle-plugin"))),
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const batchSize = Math.max(10, Math.min(args.batchSize ?? 100, 200));
    const dryRun = args.dryRun !== false;
    const family = args.family ?? "code-plugin";
    const { page, continueCursor, isDone } = await ctx.db
      .query("packages")
      .withIndex("by_family_updated", (q) => q.eq("family", family))
      .paginate({ cursor: args.cursor ?? null, numItems: batchSize });

    let matched = 0;
    let patched = 0;
    let skippedPrivate = 0;
    for (const pkg of page) {
      if (!pkg.ownerPublisherId || pkg.softDeletedAt) continue;
      const ownerPublisher = await ctx.db.get(pkg.ownerPublisherId);
      if (!(await isOfficialPublisher(ctx, ownerPublisher))) continue;
      if (pkg.channel === "private") {
        skippedPrivate++;
        continue;
      }
      if (pkg.channel === "official" && pkg.isOfficial === true) continue;

      matched++;
      if (dryRun) continue;

      const nextPackage = {
        ...pkg,
        channel: "official" as const,
        isOfficial: true,
      };
      await assertOfficialPluginIdAvailable(ctx, nextPackage);
      await ctx.db.patch(pkg._id, {
        channel: nextPackage.channel,
        isOfficial: nextPackage.isOfficial,
      });

      patched++;
    }

    return {
      family,
      cursor: continueCursor,
      isDone,
      scanned: page.length,
      matched,
      patched,
      skippedPrivate,
      dryRun,
    };
  },
});

export const normalizeOfficialPublisherPackages = action({
  args: {
    family: v.optional(v.union(v.literal("code-plugin"), v.literal("bundle-plugin"))),
    cursor: v.optional(v.string()),
    batchSize: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const { user } = await requireUserFromAction(ctx);
    assertRole(user, ["admin"]);
    return await runMutationRef(
      ctx,
      internalRefs.packages.normalizeOfficialPublisherPackagesInternal,
      {
        family: args.family,
        cursor: args.cursor,
        batchSize: args.batchSize,
        dryRun: args.dryRun,
      },
    );
  },
});

export const backfillPackageReleaseScansInternal = internalAction({
  args: {
    cursor: v.optional(v.number()),
    batchSize: v.optional(v.number()),
    scheduled: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const batchSize = Math.max(1, Math.min(args.batchSize ?? 50, 200));
    const batch = (await runQueryRef(
      ctx,
      internalRefs.packages.getPackageReleaseScanBackfillBatchInternal,
      {
        cursor: args.cursor,
        batchSize,
        prioritizeRecent: args.cursor === undefined,
      },
    )) as {
      releases: Array<{
        releaseId: Id<"packageReleases">;
      }>;
      nextCursor: number;
      done: boolean;
    };

    let scheduled = args.scheduled ?? 0;
    for (const release of batch.releases) {
      await runMutationRef(ctx, internalRefs.securityScan.enqueuePackageReleaseScanInternal, {
        releaseId: release.releaseId,
        source: "backfill",
      });
      scheduled += 1;
    }

    if (!batch.done) {
      await runAfterRef(ctx, 0, internalRefs.packages.backfillPackageReleaseScansInternal, {
        cursor: batch.nextCursor,
        batchSize,
        scheduled,
      });
    }

    return {
      scheduled,
      nextCursor: batch.nextCursor,
      done: batch.done,
    };
  },
});

export const backfillPackageReleaseScans = action({
  args: {
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const { user } = await requireUserFromAction(ctx);
    assertAdmin(user);
    return await runActionRef(ctx, internalRefs.packages.backfillPackageReleaseScansInternal, {
      batchSize: args.batchSize,
    });
  },
});

export const setBatch = mutation({
  args: { packageId: v.id("packages"), batch: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { user } = await requireUser(ctx);
    assertModerator(user);
    const pkg = await ctx.db.get(args.packageId);
    if (!pkg || pkg.softDeletedAt || pkg.family === "skill") {
      throw new ConvexError("Plugin not found");
    }
    const nextBatch = args.batch?.trim() || undefined;
    await setPackageFeaturedForActor(ctx, user, pkg, nextBatch === "highlighted");
  },
});

export const setPackageFeaturedForUserInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    name: v.string(),
    featured: v.boolean(),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertModerator(actor);

    const pkg = await getPackageByNormalizedName(ctx, normalizePackageName(args.name));
    if (!pkg || pkg.softDeletedAt || pkg.family === "skill") {
      throw new ConvexError("Plugin not found");
    }

    return await setPackageFeaturedForActor(ctx, actor, pkg, args.featured);
  },
});

export const removeBetaLatestPackageTagsInternal = internalMutation({
  args: {
    actorUserId: v.id("users"),
    names: v.array(v.string()),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const actor = await requireActiveUserById(ctx, args.actorUserId);
    assertAdmin(actor);

    const results = [];
    const now = Date.now();
    for (const name of args.names) {
      const normalizedName = normalizePackageName(name);
      const pkg = await getPackageByNormalizedName(ctx, normalizedName);
      if (!pkg || pkg.softDeletedAt || pkg.family === "skill") {
        results.push({
          name: normalizedName,
          ok: false as const,
          error: "Package not found",
        });
        continue;
      }
      const latestReleaseId = pkg.latestReleaseId ?? pkg.tags.latest;
      if (!latestReleaseId) {
        results.push({
          name: normalizedName,
          ok: true as const,
          changed: false,
        });
        continue;
      }
      const latestRelease = await ctx.db.get(latestReleaseId);
      if (!latestRelease || latestRelease.softDeletedAt) {
        results.push({
          name: normalizedName,
          ok: false as const,
          error: "Latest release not found",
        });
        continue;
      }
      if (!latestRelease.version.includes("-")) {
        results.push({
          name: normalizedName,
          ok: false as const,
          error: `Latest release ${latestRelease.version} is not a prerelease`,
        });
        continue;
      }

      const nextTags = { ...pkg.tags };
      delete nextTags.latest;
      await ctx.db.patch(pkg._id, {
        latestReleaseId: undefined,
        latestVersionSummary: undefined,
        tags: nextTags,
        updatedAt: now,
      });
      await ctx.db.patch(latestRelease._id, {
        distTags: (latestRelease.distTags ?? []).filter((tag) => tag !== "latest"),
      });
      await ctx.db.insert("auditLogs", {
        actorUserId: args.actorUserId,
        action: "package.tags.remove_beta_latest",
        targetType: "package",
        targetId: pkg._id,
        metadata: {
          name: normalizedName,
          version: latestRelease.version,
          reason: args.reason || undefined,
        },
        createdAt: now,
      });
      results.push({ name: normalizedName, ok: true as const, changed: true });
    }
    return { ok: true as const, results };
  },
});
