// Both the upstream observation and the pinned GitHub folder must survive
// this many UTC calendar days before production can publish the version.
export const SKILLS_SH_MIRROR_PRODUCTION_COOLDOWN_DAYS = 7;

const DAY_MS = 24 * 60 * 60_000;

type SkillsShMirrorVersion = {
  sourceContentHash?: string;
  owner?: string;
  repo?: string;
  canonicalRepoUrl?: string;
  githubPath?: string;
  githubCommit?: string;
  githubTreeSha?: string;
};

export type SkillsShMirrorCooldownDigest = SkillsShMirrorVersion & {
  publicVisible: boolean;
  installable: boolean;
  lastObservedAt: number;
  versionFirstObservedAt?: number;
  versionCooldownSatisfiedAt?: number;
  versionGithubIdentity?: string;
  pendingContentHash?: string;
  pendingGithubIdentity?: string;
  pendingFirstObservedAt?: number;
};

export type SkillsShMirrorCooldownState = {
  versionFirstObservedAt: number;
  versionCooldownSatisfiedAt: number | undefined;
  versionGithubIdentity: string | undefined;
  pendingContentHash: string | undefined;
  pendingGithubIdentity: string | undefined;
  pendingFirstObservedAt: number | undefined;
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

// Whole UTC days, not elapsed milliseconds: the production sync is weekly, and
// scheduler jitter of a few minutes must not turn a 7-day wait into 14.
export function hasSkillsShMirrorVersionAged(args: {
  firstObservedAt: number;
  now: number;
  cooldownDays: number;
}) {
  if (args.cooldownDays <= 0) return true;
  return (
    Math.floor(args.now / DAY_MS) - Math.floor(args.firstObservedAt / DAY_MS) >= args.cooldownDays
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

export function isSkillsShMirrorVersionCooldownSatisfied(digest: SkillsShMirrorCooldownDigest) {
  if (digest.versionCooldownSatisfiedAt !== undefined) {
    return digest.versionGithubIdentity === getSkillsShMirrorGithubVersion(digest);
  }
  return isLegacyDigest(digest) && digest.publicVisible && digest.installable;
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
  const satisfiedIfAged = (firstObservedAt: number) =>
    hasSkillsShMirrorVersionAged({ firstObservedAt, now, cooldownDays }) ? now : undefined;
  const fresh = (): SkillsShMirrorCooldownPlan => ({
    mode: "apply",
    state: {
      versionFirstObservedAt: now,
      versionCooldownSatisfiedAt: satisfiedIfAged(now),
      versionGithubIdentity: githubVersion,
      pendingContentHash: undefined,
      pendingGithubIdentity: undefined,
      pendingFirstObservedAt: undefined,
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
    return {
      mode: "apply",
      state: {
        versionFirstObservedAt: storedFirstObservedAt,
        versionCooldownSatisfiedAt: cooled
          ? (existing.versionCooldownSatisfiedAt ?? now)
          : satisfiedIfAged(storedFirstObservedAt),
        versionGithubIdentity: githubVersion,
        pendingContentHash: undefined,
        pendingGithubIdentity: undefined,
        pendingFirstObservedAt: undefined,
      },
    };
  }

  // Nothing published yet, so there is no older version worth keeping.
  if (!cooled) return fresh();

  const pendingFirstObservedAt =
    existing.pendingContentHash === contentHash &&
    existing.pendingGithubIdentity === githubVersion &&
    existing.pendingFirstObservedAt !== undefined
      ? existing.pendingFirstObservedAt
      : now;
  if (
    hasSkillsShMirrorVersionAged({ firstObservedAt: pendingFirstObservedAt, now, cooldownDays })
  ) {
    return {
      mode: "apply",
      state: {
        versionFirstObservedAt: pendingFirstObservedAt,
        versionCooldownSatisfiedAt: now,
        versionGithubIdentity: githubVersion,
        pendingContentHash: undefined,
        pendingGithubIdentity: undefined,
        pendingFirstObservedAt: undefined,
      },
    };
  }
  return {
    mode: "hold",
    state: {
      versionFirstObservedAt: storedFirstObservedAt,
      versionCooldownSatisfiedAt: existing.versionCooldownSatisfiedAt ?? now,
      versionGithubIdentity: storedGithubVersion,
      pendingContentHash: contentHash,
      pendingGithubIdentity: githubVersion,
      pendingFirstObservedAt,
    },
  };
}
