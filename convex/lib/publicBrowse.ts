import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  isPendingSkillModerationReason,
  isSecurityScanStatusBlockedFromPublic,
  normalizeSecurityScanStatus,
} from "./securityScanPolicy";
import { isPublicSkillVersionAvailableForSkill } from "./skillFileAccess";
import { isSkillSuspicious, isPublicSkillDoc, isPublicSkillWithSource } from "./skillSafety";

type SkillPublicBrowseFields = Pick<
  Doc<"skills">,
  | "softDeletedAt"
  | "moderationStatus"
  | "moderationReason"
  | "moderationFlags"
  | "moderationVerdict"
  | "moderationSourceVersionId"
  | "latestVersionId"
  | "installKind"
  | "githubCurrentRepo"
  | "githubScanStatus"
  | "stats"
>;

type SkillVersionPublicBrowseFields = Pick<
  Doc<"skillVersions">,
  | "_id"
  | "skillId"
  | "softDeletedAt"
  | "ownerDeletedAt"
  | "publicationStatus"
  | "version"
  | "createdAt"
  | "changelog"
  | "changelogSource"
  | "parsed"
  | "llmAnalysis"
>;

export type PublicBrowseVersionState =
  | { status: "available"; versionId: Id<"skillVersions"> }
  | { status: "unavailable" };

export function isSkillPendingPublicReview(
  skill: Pick<Doc<"skills">, "moderationStatus" | "moderationReason" | "moderationFlags">,
) {
  return isPendingSkillModerationReason(skill.moderationReason);
}

export function isHostedSkillPendingPublicReview(
  skill: Pick<
    Doc<"skills">,
    "installKind" | "moderationStatus" | "moderationReason" | "moderationFlags"
  >,
) {
  return skill.installKind !== "github" && isSkillPendingPublicReview(skill);
}

export function isHostedSkillPendingFirstPublicRelease(
  skill: Pick<
    Doc<"skills">,
    "installKind" | "stats" | "moderationStatus" | "moderationReason" | "moderationFlags"
  >,
) {
  return isHostedSkillPendingPublicReview(skill) && (skill.stats?.versions ?? 0) <= 1;
}

/** Cheap hint that a hosted skill may have an older public version to resolve. */
export function hostedSkillMayHavePriorApprovedVersion(
  skill: Pick<Doc<"skills">, "installKind" | "stats">,
) {
  return skill.installKind !== "github" && (skill.stats?.versions ?? 0) > 1;
}

export function shouldExcludeSkillFromPublicBrowse(skill: SkillPublicBrowseFields) {
  if (!isPublicSkillDoc(skill)) return true;
  if (isSkillSuspicious(skill)) return true;
  return isHostedSkillPendingFirstPublicRelease(skill);
}

export function isPubliclyListableSkillVersion(
  version: SkillVersionPublicBrowseFields | null | undefined,
) {
  if (!version || !isPublicSkillVersionAvailableForSkill(version, version.skillId)) return false;
  // ClawScan is the only listing gate. Retired VirusTotal and static publish-scan
  // results stored on older versions no longer hold or block public listing.
  const status = normalizeSecurityScanStatus(
    version.llmAnalysis?.verdict ?? version.llmAnalysis?.status,
  );
  if (status === "pending" || status === "not-run") return false;
  return !isSecurityScanStatusBlockedFromPublic(status);
}

export async function hasResolvablePublicBrowseVersion(
  ctx: Pick<QueryCtx | MutationCtx, "db">,
  skill: SkillPublicBrowseFields & { _id: Id<"skills"> },
) {
  if (shouldExcludeSkillFromPublicBrowse(skill) || !(await isPublicSkillWithSource(ctx, skill))) {
    return false;
  }
  if (!isHostedSkillPendingPublicReview(skill)) return true;
  return (await resolvePublicBrowseVersionForSkill(ctx, skill)) !== null;
}

export async function hasResolvablePublicBrowseVersionFromState(
  ctx: Pick<QueryCtx | MutationCtx, "db">,
  skill: SkillPublicBrowseFields & { _id: Id<"skills"> },
  state: PublicBrowseVersionState | undefined,
) {
  if (state?.status === "unavailable") return false;
  if (state?.status === "available") {
    return (
      !shouldExcludeSkillFromPublicBrowse(skill) && (await isPublicSkillWithSource(ctx, skill))
    );
  }
  return hasResolvablePublicBrowseVersion(ctx, skill);
}

export async function resolvePublicBrowseVersionState(
  ctx: Pick<QueryCtx | MutationCtx, "db">,
  skill: SkillPublicBrowseFields & { _id: Id<"skills"> },
  options?: { latestVersion: Doc<"skillVersions"> | null },
): Promise<PublicBrowseVersionState> {
  if (shouldExcludeSkillFromPublicBrowse(skill)) return { status: "unavailable" };
  const version = await resolvePublicBrowseVersionForSkill(ctx, skill, options);
  return version ? { status: "available", versionId: version._id } : { status: "unavailable" };
}

export async function resolvePublicBrowseVersionForSkill(
  ctx: Pick<QueryCtx | MutationCtx, "db">,
  skill: SkillPublicBrowseFields & { _id: Id<"skills"> },
  options?: { latestVersion: Doc<"skillVersions"> | null },
): Promise<Doc<"skillVersions"> | null> {
  const latestVersionId = skill.latestVersionId;
  if (!latestVersionId) return null;

  if (!isSkillPendingPublicReview(skill)) {
    const latestVersion = options ? options.latestVersion : await ctx.db.get(latestVersionId);
    return latestVersion &&
      latestVersion.skillId === skill._id &&
      isPubliclyListableSkillVersion(latestVersion)
      ? latestVersion
      : null;
  }

  if (!hostedSkillMayHavePriorApprovedVersion(skill)) return null;

  const versions = await ctx.db
    .query("skillVersions")
    .withIndex("by_skill_active_created", (q) =>
      q.eq("skillId", skill._id).eq("softDeletedAt", undefined),
    )
    .order("desc")
    // A hosted skill can only have its latest version pending review. Read that
    // version plus the immediately preceding public fallback, then fail closed.
    .take(2);

  for (const version of versions) {
    if (version._id === skill.moderationSourceVersionId) continue;
    if (isPubliclyListableSkillVersion(version)) return version;
  }
  return null;
}
