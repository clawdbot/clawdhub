import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { verdictFromCodes } from "./moderationReasonCodes";
import { getGitHubRepositorySecurityHold } from "./skillsShSecurityHold";

type SkillVisibilityFields = Pick<
  Doc<"skills">,
  "softDeletedAt" | "moderationStatus" | "moderationFlags"
> &
  Partial<Pick<Doc<"skills">, "moderationVerdict" | "installKind" | "githubCurrentRepo">>;

export function isPublicSkillDoc<T extends SkillVisibilityFields>(
  skill: T | null | undefined,
): skill is T {
  if (!skill || skill.softDeletedAt) return false;
  if (skill.installKind === "github" && getGitHubRepositorySecurityHold(skill.githubCurrentRepo)) {
    return false;
  }
  if (skill.moderationStatus && skill.moderationStatus !== "active") return false;
  if (skill.moderationVerdict === "malicious") return false;
  if (skill.moderationFlags?.includes("blocked.malware")) return false;
  return true;
}

// Legacy native rows can share one large source manifest. Reuse its repository
// within a read snapshot, while mutations always observe their latest writes.
const sourceRepositories = new WeakMap<
  Pick<QueryCtx, "db">,
  Map<Id<"githubSkillSources">, Promise<string | undefined>>
>();

export async function resolveSkillGitHubRepository(
  ctx: Pick<QueryCtx, "db">,
  skill: Pick<Doc<"skills">, "githubCurrentRepo" | "githubSourceId">,
  onRead?: () => void,
) {
  if (skill.githubCurrentRepo || !skill.githubSourceId) return skill.githubCurrentRepo;
  const sourceId = skill.githubSourceId;
  const read = () => {
    onRead?.();
    return ctx.db.get(sourceId).then((source) => source?.repo);
  };
  if ("insert" in ctx.db) return read();
  let repositories = sourceRepositories.get(ctx);
  if (!repositories) sourceRepositories.set(ctx, (repositories = new Map()));
  let repo = repositories.get(sourceId);
  if (!repo) repositories.set(sourceId, (repo = read()));
  return repo;
}

type SkillVisibilityReference = SkillVisibilityFields &
  ({ skillId: Id<"skills"> } | Pick<Doc<"skills">, "_id" | "githubSourceId">);

export async function isPublicSkillWithSource(
  ctx: Pick<QueryCtx, "db">,
  skill: SkillVisibilityReference,
  onRead?: () => void,
) {
  if (!isPublicSkillDoc(skill)) return false;
  if (skill.installKind !== "github" || skill.githubCurrentRepo) return true;

  // Older digests lack the repository, and legacy native skills inherit it from their source.
  let live: SkillVisibilityFields & Pick<Doc<"skills">, "githubSourceId">;
  if ("skillId" in skill || !skill.githubSourceId) {
    onRead?.();
    const stored = await ctx.db.get("skillId" in skill ? skill.skillId : skill._id);
    if (!stored || stored.installKind !== "github" || !isPublicSkillDoc(stored)) return false;
    live = stored;
  } else {
    live = skill;
  }
  const repo = await resolveSkillGitHubRepository(ctx, live, onRead);
  return Boolean(repo) && !getGitHubRepositorySecurityHold(repo);
}

export async function filterPublicSkillsWithSource<T extends SkillVisibilityReference>(
  ctx: Pick<QueryCtx, "db">,
  skills: T[],
) {
  const visible = await Promise.all(skills.map((skill) => isPublicSkillWithSource(ctx, skill)));
  return skills.filter((_skill, index) => visible[index]);
}

export function getPublicSkillVisibilityDelta(
  before: SkillVisibilityFields | null | undefined,
  after: SkillVisibilityFields | null | undefined,
) {
  const beforePublic = isPublicSkillDoc(before);
  const afterPublic = isPublicSkillDoc(after);
  if (beforePublic === afterPublic) return 0;
  return afterPublic ? 1 : -1;
}

type SkillTransferSafetyFields = Pick<
  Doc<"skills">,
  | "moderationStatus"
  | "moderationVerdict"
  | "isSuspicious"
  | "moderationFlags"
  | "moderationReason"
  | "moderationReasonCodes"
  | "softDeletedAt"
  | "forkOf"
>;

const ADMIN_TRANSFER_DENIED_REASONS = new Set([
  "owner.merged",
  "user.banned",
  "security.redaction",
]);

function isScannerSuspiciousReason(reason: string | undefined) {
  if (!reason) return false;
  return reason.startsWith("scanner.") && reason.endsWith(".suspicious");
}

function isScannerMaliciousReason(reason: string | undefined) {
  if (!reason) return false;
  return reason.startsWith("scanner.") && reason.endsWith(".malicious");
}

export function isSkillSuspicious(
  skill: Pick<Doc<"skills">, "moderationFlags" | "moderationReason">,
) {
  if (skill.moderationFlags?.includes("flagged.suspicious")) return true;
  return isScannerSuspiciousReason(skill.moderationReason);
}

export function isSkillBlockedByMalware(skill: Pick<Doc<"skills">, "moderationFlags">) {
  return skill.moderationFlags?.includes("blocked.malware") ?? false;
}

function hasUnsafeSkillTransferModeration(skill: SkillTransferSafetyFields) {
  const moderationVerdict =
    skill.moderationVerdict ?? verdictFromCodes(skill.moderationReasonCodes ?? []);
  return (
    moderationVerdict === "suspicious" ||
    moderationVerdict === "malicious" ||
    skill.isSuspicious ||
    skill.moderationFlags?.includes("flagged.suspicious") ||
    isSkillBlockedByMalware(skill) ||
    isSkillSuspicious(skill) ||
    isScannerMaliciousReason(skill.moderationReason)
  );
}

export function isSoftDeletedSkillEligibleForAdminTransfer(skill: SkillTransferSafetyFields) {
  // Hide actor provenance requires DB-backed publisher authorization and is checked transactionally.
  return (
    skill.softDeletedAt !== undefined &&
    (skill.moderationStatus === undefined || skill.moderationStatus === "hidden") &&
    !ADMIN_TRANSFER_DENIED_REASONS.has(skill.moderationReason ?? "") &&
    !hasUnsafeSkillTransferModeration(skill)
  );
}

export function isSkillTransferBlockedByModeration(skill: SkillTransferSafetyFields) {
  const moderationStatus = skill.moderationStatus ?? "active";
  return (
    skill.softDeletedAt !== undefined ||
    moderationStatus !== "active" ||
    hasUnsafeSkillTransferModeration(skill)
  );
}

export function isSkillReviewFlagged(skill: Pick<Doc<"skills">, "moderationFlags">) {
  return skill.moderationFlags?.includes("flagged.review") ?? false;
}

/**
 * Compute the denormalized `isSuspicious` boolean for a skill.
 * Use at every mutation site that writes `moderationFlags` or `moderationReason`.
 */
export function computeIsSuspicious(
  skill: Pick<Doc<"skills">, "moderationFlags" | "moderationReason">,
): boolean {
  return isSkillSuspicious(skill);
}
