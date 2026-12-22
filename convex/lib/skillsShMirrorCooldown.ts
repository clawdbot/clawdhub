// A skills.sh version is published only after ClawHub has seen the same folder
// content hash on skills.sh at least this many UTC calendar days apart. New
// content from a compromised source therefore cannot reach ClawHub installs
// until it has survived that long upstream.
export const SKILLS_SH_MIRROR_PRODUCTION_COOLDOWN_DAYS = 7;

const DAY_MS = 24 * 60 * 60_000;

export type SkillsShMirrorCooldownDigest = {
  sourceContentHash?: string;
  publicVisible: boolean;
  installable: boolean;
  lastObservedAt: number;
  versionFirstObservedAt?: number;
  versionCooldownSatisfiedAt?: number;
  pendingContentHash?: string;
  pendingFirstObservedAt?: number;
};

export type SkillsShMirrorCooldownState = {
  versionFirstObservedAt: number;
  versionCooldownSatisfiedAt: number | undefined;
  pendingContentHash: string | undefined;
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

export function isSkillsShMirrorVersionCooldownSatisfied(digest: SkillsShMirrorCooldownDigest) {
  if (digest.versionCooldownSatisfiedAt !== undefined) return true;
  return isLegacyDigest(digest) && digest.publicVisible && digest.installable;
}

export function planSkillsShMirrorVersionObservation(args: {
  existing: SkillsShMirrorCooldownDigest | null;
  contentHash: string | undefined;
  now: number;
  cooldownDays: number;
}): SkillsShMirrorCooldownPlan {
  const { existing, contentHash, now, cooldownDays } = args;
  const satisfiedIfAged = (firstObservedAt: number) =>
    hasSkillsShMirrorVersionAged({ firstObservedAt, now, cooldownDays }) ? now : undefined;
  const fresh = (): SkillsShMirrorCooldownPlan => ({
    mode: "apply",
    state: {
      versionFirstObservedAt: now,
      versionCooldownSatisfiedAt: satisfiedIfAged(now),
      pendingContentHash: undefined,
      pendingFirstObservedAt: undefined,
    },
  });

  // A row without a content hash can never be installed, so there is no
  // version to protect or to age.
  if (!existing || contentHash === undefined) return fresh();

  const cooled = isSkillsShMirrorVersionCooldownSatisfied(existing);
  // For a legacy row the stored version is only known to have been upstream at
  // its last observation.
  const storedFirstObservedAt = existing.versionFirstObservedAt ?? existing.lastObservedAt;

  if (existing.sourceContentHash === contentHash) {
    return {
      mode: "apply",
      state: {
        versionFirstObservedAt: storedFirstObservedAt,
        versionCooldownSatisfiedAt: cooled
          ? (existing.versionCooldownSatisfiedAt ?? now)
          : satisfiedIfAged(storedFirstObservedAt),
        pendingContentHash: undefined,
        pendingFirstObservedAt: undefined,
      },
    };
  }

  // Nothing published yet, so there is no older version worth keeping.
  if (!cooled) return fresh();

  const pendingFirstObservedAt =
    existing.pendingContentHash === contentHash && existing.pendingFirstObservedAt !== undefined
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
        pendingContentHash: undefined,
        pendingFirstObservedAt: undefined,
      },
    };
  }
  return {
    mode: "hold",
    state: {
      versionFirstObservedAt: storedFirstObservedAt,
      versionCooldownSatisfiedAt: existing.versionCooldownSatisfiedAt ?? now,
      pendingContentHash: contentHash,
      pendingFirstObservedAt,
    },
  };
}
