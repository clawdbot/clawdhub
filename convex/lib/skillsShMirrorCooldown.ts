import type { Infer } from "convex/values";
import type { skillsShMirrorGithubPublicationValidator } from "./skillsShMirrorContract";

// Production measures elapsed time from verifiable publication of the pinned folder.
export const SKILLS_SH_MIRROR_PRODUCTION_COOLDOWN_DAYS = 7;

const DAY_MS = 24 * 60 * 60_000;

export type SkillsShMirrorGithubPublication = Infer<
  typeof skillsShMirrorGithubPublicationValidator
>;

type SkillsShMirrorVersion = {
  sourceContentHash?: string;
  owner?: string;
  repo?: string;
  canonicalRepoUrl?: string;
  githubPath?: string;
  githubCommit?: string;
  githubTreeSha?: string;
  githubPublication?: SkillsShMirrorGithubPublication;
};

export type SkillsShMirrorCooldownDigest = SkillsShMirrorVersion & {
  publicVisible: boolean;
  installable: boolean;
  lastObservedAt: number;
  versionFirstObservedAt?: number;
  versionCooldownSatisfiedAt?: number;
  versionCooldownDueAt?: number;
  versionGithubIdentity?: string;
  pendingContentHash?: string;
  pendingGithubIdentity?: string;
  pendingFirstObservedAt?: number;
  pendingGithubPublication?: SkillsShMirrorGithubPublication;
};

export type SkillsShMirrorCooldownState = {
  versionFirstObservedAt: number;
  versionCooldownSatisfiedAt: number | undefined;
  versionGithubIdentity: string | undefined;
  githubPublication: SkillsShMirrorGithubPublication | undefined;
  pendingContentHash: string | undefined;
  pendingGithubIdentity: string | undefined;
  pendingFirstObservedAt: number | undefined;
  pendingGithubPublication: SkillsShMirrorGithubPublication | undefined;
};

export type SkillsShMirrorCooldownPlan =
  // Store the observed row as the digest's version.
  | { mode: "apply"; state: SkillsShMirrorCooldownState }
  // Keep the stored, already published version and only track the newer one.
  | { mode: "hold"; state: SkillsShMirrorCooldownState };

// Only production delays publication. Test and local keep publishing on first
// observation so their fixture and proof flows stay single-run.
export function getSkillsShMirrorCooldownDays(environment: string) {
  return environment === "production" ? SKILLS_SH_MIRROR_PRODUCTION_COOLDOWN_DAYS : 0;
}

export function hasSkillsShMirrorVersionAged(args: {
  firstObservedAt: number;
  now: number;
  cooldownDays: number;
}) {
  if (args.cooldownDays <= 0) return true;
  return (
    Number.isFinite(args.firstObservedAt) &&
    args.firstObservedAt >= 0 &&
    args.now - args.firstObservedAt >= args.cooldownDays * DAY_MS
  );
}

// Rows written before the cooldown existed carry no version state. Listings
// that were already public stay public; they were published under the old rule
// and withdrawing them would not undo that exposure.
function isLegacyDigest(digest: SkillsShMirrorCooldownDigest) {
  return digest.versionFirstObservedAt === undefined;
}

function githubRepository(version: SkillsShMirrorVersion) {
  return (
    version.canonicalRepoUrl ??
    (version.owner && version.repo ? `https://github.com/${version.owner}/${version.repo}` : "")
  )
    .toLowerCase()
    .replace(/\/$/, "")
    .replace(/\.git$/, "");
}

// A Git tree covers nested and hidden files even when the upstream hash only
// covers SKILL.md. A pinned commit is a conservative fallback for older rows
// and controlled observations where the tree object ID is unavailable.
export function getSkillsShMirrorGithubVersion(version: SkillsShMirrorVersion) {
  const repository = githubRepository(version);
  if (!repository || !version.githubPath || !version.githubCommit) return undefined;
  return JSON.stringify([
    repository,
    version.githubPath,
    version.githubTreeSha ? `tree:${version.githubTreeSha}` : `commit:${version.githubCommit}`,
  ]);
}

export function isSkillsShMirrorGithubPublicationValid(
  version: SkillsShMirrorVersion,
  evidence: SkillsShMirrorGithubPublication,
  now: number,
) {
  return (
    /^[a-f0-9]{40}$/.test(version.githubTreeSha ?? "") &&
    evidence.identity === getSkillsShMirrorGithubVersion(version) &&
    Number.isSafeInteger(evidence.repositoryId) &&
    evidence.repositoryId > 0 &&
    /^[a-f0-9]{40}$/.test(evidence.commit) &&
    /^refs\/heads\/.{1,255}$/.test(evidence.ref) &&
    /^\d{1,32}$/.test(evidence.eventId) &&
    Number.isSafeInteger(evidence.knownPublicAt) &&
    evidence.knownPublicAt > 0 &&
    evidence.knownPublicAt <= now
  );
}

function earlierPublication(
  version: SkillsShMirrorVersion,
  now: number,
  ...publications: Array<SkillsShMirrorGithubPublication | undefined>
) {
  let earliest: SkillsShMirrorGithubPublication | undefined;
  for (const publication of publications) {
    if (
      publication &&
      isSkillsShMirrorGithubPublicationValid(version, publication, now) &&
      (!earliest || publication.knownPublicAt < earliest.knownPublicAt)
    ) {
      earliest = publication;
    }
  }
  return earliest;
}

function hasWeeklyObservation(
  firstObservedAt: number,
  lastObservedAt: number,
  cooldownDays: number,
) {
  return (
    Number.isFinite(firstObservedAt) &&
    Number.isFinite(lastObservedAt) &&
    firstObservedAt >= 0 &&
    lastObservedAt >= firstObservedAt &&
    Math.floor(lastObservedAt / DAY_MS) - Math.floor(firstObservedAt / DAY_MS) >= cooldownDays
  );
}

function ageStart(
  firstObservedAt: number,
  lastObservedAt: number,
  cooldownDays: number,
  publication?: SkillsShMirrorGithubPublication,
) {
  // One observation alone cannot confirm that the upstream listing survived
  // the week. Verified GitHub publication supplies an independent age.
  if (cooldownDays > 0 && !hasWeeklyObservation(firstObservedAt, lastObservedAt, cooldownDays)) {
    return publication?.knownPublicAt;
  }
  return Math.min(firstObservedAt, publication?.knownPublicAt ?? firstObservedAt);
}

export function isSkillsShMirrorVersionCooldownSatisfied(digest: SkillsShMirrorCooldownDigest) {
  if (digest.versionCooldownSatisfiedAt !== undefined) {
    return digest.versionGithubIdentity === getSkillsShMirrorGithubVersion(digest);
  }
  return isLegacyDigest(digest) && digest.publicVisible && digest.installable;
}

// A clean scan or reconciliation can mature a verified or re-observed
// version. Preserve any separately pending update.
export function maturedSkillsShMirrorCooldown(
  digest: SkillsShMirrorCooldownDigest,
  now: number,
  cooldownDays: number,
): Partial<
  Pick<
    SkillsShMirrorCooldownDigest,
    | "versionFirstObservedAt"
    | "versionGithubIdentity"
    | "versionCooldownSatisfiedAt"
    | "versionCooldownDueAt"
  >
> {
  if (isSkillsShMirrorVersionCooldownSatisfied(digest)) return {};
  const versionGithubIdentity = getSkillsShMirrorGithubVersion(digest);
  if (!versionGithubIdentity || !digest.sourceContentHash) return {};
  const versionFirstObservedAt =
    digest.versionGithubIdentity === versionGithubIdentity
      ? (digest.versionFirstObservedAt ?? digest.lastObservedAt)
      : digest.lastObservedAt;
  const publication = earlierPublication(digest, now, digest.githubPublication);
  // A pending update means the latest observation may belong to another pin.
  const lastMatchingObservedAt =
    digest.pendingContentHash === undefined && digest.lastObservedAt <= now
      ? digest.lastObservedAt
      : versionFirstObservedAt;
  const firstKnownAt = ageStart(
    versionFirstObservedAt,
    lastMatchingObservedAt,
    cooldownDays,
    publication,
  );
  if (firstKnownAt === undefined) return {};
  if (
    !hasSkillsShMirrorVersionAged({
      firstObservedAt: firstKnownAt,
      now,
      cooldownDays,
    })
  ) {
    const dueAt = Math.ceil(firstKnownAt + cooldownDays * DAY_MS);
    return Number.isSafeInteger(dueAt) && firstKnownAt >= 0 && firstKnownAt <= now
      ? { versionCooldownDueAt: dueAt }
      : {};
  }
  return { versionFirstObservedAt, versionGithubIdentity, versionCooldownSatisfiedAt: now };
}

export function planSkillsShMirrorVersionObservation(args: {
  existing: SkillsShMirrorCooldownDigest | null;
  observation: SkillsShMirrorVersion;
  now: number;
  cooldownDays: number;
}): SkillsShMirrorCooldownPlan {
  const { existing, observation, now, cooldownDays } = args;
  const contentHash = observation.sourceContentHash;
  const githubVersion = getSkillsShMirrorGithubVersion(observation);
  const publication = contentHash
    ? earlierPublication(observation, now, observation.githubPublication)
    : undefined;
  const satisfiedIfAged = (firstObservedAt: number, evidence?: SkillsShMirrorGithubPublication) => {
    const firstKnownAt = ageStart(firstObservedAt, now, cooldownDays, evidence);
    return firstKnownAt !== undefined &&
      hasSkillsShMirrorVersionAged({
        firstObservedAt: firstKnownAt,
        now,
        cooldownDays,
      })
      ? now
      : undefined;
  };
  const fresh = (): SkillsShMirrorCooldownPlan => ({
    mode: "apply",
    state: {
      versionFirstObservedAt: now,
      versionCooldownSatisfiedAt: satisfiedIfAged(now, publication),
      versionGithubIdentity: githubVersion,
      githubPublication: publication,
      pendingContentHash: undefined,
      pendingGithubIdentity: undefined,
      pendingFirstObservedAt: undefined,
      pendingGithubPublication: undefined,
    },
  });

  // A row without a content hash can never be installed, so there is no
  // version to protect or to age.
  if (!existing || contentHash === undefined) return fresh();

  const cooled = isSkillsShMirrorVersionCooldownSatisfied(existing);
  const storedGithubVersion = getSkillsShMirrorGithubVersion(existing);
  // Upstream-only cooldowns and legacy rows prove at most the last observation
  // of this GitHub pin. A matching stored proof can carry the whole interval.
  const storedFirstObservedAt =
    existing.versionGithubIdentity === storedGithubVersion
      ? (existing.versionFirstObservedAt ?? existing.lastObservedAt)
      : existing.lastObservedAt;
  const samePinnedCommit =
    existing.githubCommit === observation.githubCommit &&
    existing.githubPath === observation.githubPath &&
    githubRepository(existing) === githubRepository(observation) &&
    (!existing.githubTreeSha || !observation.githubTreeSha);

  if (
    existing.sourceContentHash === contentHash &&
    (storedGithubVersion === githubVersion || samePinnedCommit)
  ) {
    const matchingPublication = earlierPublication(
      observation,
      now,
      existing.githubPublication,
      publication,
    );
    return {
      mode: "apply",
      state: {
        versionFirstObservedAt: storedFirstObservedAt,
        versionCooldownSatisfiedAt: cooled
          ? (existing.versionCooldownSatisfiedAt ?? now)
          : satisfiedIfAged(storedFirstObservedAt, matchingPublication),
        versionGithubIdentity: githubVersion,
        githubPublication: matchingPublication,
        pendingContentHash: undefined,
        pendingGithubIdentity: undefined,
        pendingFirstObservedAt: undefined,
        pendingGithubPublication: undefined,
      },
    };
  }

  // Nothing published yet, so there is no older version worth keeping.
  if (!cooled) return fresh();

  const samePending =
    existing.pendingContentHash === contentHash && existing.pendingGithubIdentity === githubVersion;
  const pendingFirstObservedAt = samePending ? (existing.pendingFirstObservedAt ?? now) : now;
  const pendingPublication = earlierPublication(
    observation,
    now,
    samePending ? existing.pendingGithubPublication : undefined,
    publication,
  );
  const satisfiedAt = satisfiedIfAged(pendingFirstObservedAt, pendingPublication);
  // Keep the weekly observation cadence for promoting a previously seen pin
  // into scanning. Public access still waits for the full elapsed interval.
  const weeklyObservation =
    samePending && hasWeeklyObservation(pendingFirstObservedAt, now, cooldownDays);
  if (satisfiedAt !== undefined || weeklyObservation) {
    return {
      mode: "apply",
      state: {
        versionFirstObservedAt: pendingFirstObservedAt,
        versionCooldownSatisfiedAt: satisfiedAt,
        versionGithubIdentity: githubVersion,
        githubPublication: pendingPublication,
        pendingContentHash: undefined,
        pendingGithubIdentity: undefined,
        pendingFirstObservedAt: undefined,
        pendingGithubPublication: undefined,
      },
    };
  }
  return {
    mode: "hold",
    state: {
      versionFirstObservedAt: storedFirstObservedAt,
      versionCooldownSatisfiedAt: existing.versionCooldownSatisfiedAt ?? now,
      versionGithubIdentity: storedGithubVersion,
      githubPublication: earlierPublication(existing, now, existing.githubPublication),
      pendingContentHash: contentHash,
      pendingGithubIdentity: githubVersion,
      pendingFirstObservedAt,
      pendingGithubPublication: pendingPublication,
    },
  };
}
