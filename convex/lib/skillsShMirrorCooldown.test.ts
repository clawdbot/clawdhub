/* @vitest-environment node */

import { describe, expect, it } from "vitest";
import {
  getSkillsShMirrorCooldownDays,
  getSkillsShMirrorGithubVersion,
  hasSkillsShMirrorVersionAged,
  isSkillsShMirrorVersionCooldownSatisfied,
  maturedSkillsShMirrorCooldown,
  planSkillsShMirrorVersionObservation,
  type SkillsShMirrorCooldownDigest,
} from "./skillsShMirrorCooldown";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);
const SUNDAY = Date.parse("2026-12-20T11:27:00.000Z");
const NEXT_SUNDAY = Date.parse("2026-12-27T11:27:00.000Z");
const SATURDAY = Date.parse("2026-12-26T23:59:59.000Z");

function digest(overrides: Partial<SkillsShMirrorCooldownDigest> = {}) {
  return {
    sourceContentHash: HASH_A,
    publicVisible: false,
    installable: false,
    lastObservedAt: SUNDAY,
    versionFirstObservedAt: SUNDAY,
    ...overrides,
  } satisfies SkillsShMirrorCooldownDigest;
}

describe("skills.sh mirror version cooldown", () => {
  it("delays publication only in production", () => {
    expect(getSkillsShMirrorCooldownDays("production")).toBe(7);
    expect(getSkillsShMirrorCooldownDays("test")).toBe(0);
    expect(getSkillsShMirrorCooldownDays("local")).toBe(0);
  });

  it("requires seven elapsed days from publication", () => {
    expect(
      hasSkillsShMirrorVersionAged({ firstObservedAt: SUNDAY, now: SATURDAY, cooldownDays: 7 }),
    ).toBe(false);
    expect(
      hasSkillsShMirrorVersionAged({
        firstObservedAt: SUNDAY,
        now: NEXT_SUNDAY - 1,
        cooldownDays: 7,
      }),
    ).toBe(false);
    expect(
      hasSkillsShMirrorVersionAged({
        firstObservedAt: SUNDAY,
        now: NEXT_SUNDAY,
        cooldownDays: 7,
      }),
    ).toBe(true);
    expect(
      hasSkillsShMirrorVersionAged({ firstObservedAt: SUNDAY, now: SUNDAY, cooldownDays: 0 }),
    ).toBe(true);
  });

  it("keeps a first sighting unpublished", () => {
    const plan = planSkillsShMirrorVersionObservation({
      existing: null,
      observation: { sourceContentHash: HASH_A },
      now: SUNDAY,
      cooldownDays: 7,
    });
    expect(plan).toEqual({
      mode: "apply",
      state: {
        versionFirstObservedAt: SUNDAY,
        versionCooldownSatisfiedAt: undefined,
        pendingContentHash: undefined,
        pendingFirstObservedAt: undefined,
      },
    });
    expect(
      isSkillsShMirrorVersionCooldownSatisfied(digest({ ...plan.state, lastObservedAt: SUNDAY })),
    ).toBe(false);
  });

  it("credits public evidence only for the exact folder and retains it across observations", () => {
    const version = {
      sourceContentHash: HASH_A,
      owner: "owner",
      repo: "repo",
      githubPath: "skills/demo",
      githubCommit: "a".repeat(40),
      githubTreeSha: "b".repeat(40),
    };
    const publication = {
      identity: getSkillsShMirrorGithubVersion(version)!,
      repositoryId: 123,
      commit: "c".repeat(40),
      ref: "refs/heads/main",
      eventId: "12345",
      knownPublicAt: SUNDAY,
      source: "public-event" as const,
    };
    const aged = planSkillsShMirrorVersionObservation({
      existing: null,
      observation: { ...version, githubPublication: publication },
      now: NEXT_SUNDAY,
      cooldownDays: 7,
    });
    expect(aged.state).toMatchObject({
      versionFirstObservedAt: NEXT_SUNDAY,
      versionCooldownSatisfiedAt: NEXT_SUNDAY,
      githubPublication: publication,
    });
    const existing = digest({ ...version, ...aged.state });
    expect(maturedSkillsShMirrorCooldown(existing, NEXT_SUNDAY, 7)).toEqual({});
    const changed = { ...version, githubTreeSha: "d".repeat(40), githubPublication: publication };
    const pending = planSkillsShMirrorVersionObservation({
      existing,
      observation: changed,
      now: NEXT_SUNDAY,
      cooldownDays: 7,
    });
    expect(pending.mode).toBe("hold");
    expect(pending.state.githubPublication).toEqual(publication);
    expect(pending.state.pendingGithubPublication).toBeUndefined();
    const newer = { ...publication, identity: getSkillsShMirrorGithubVersion(changed)! };
    const qualified = planSkillsShMirrorVersionObservation({
      existing: { ...existing, ...pending.state },
      observation: { ...changed, githubPublication: newer },
      now: NEXT_SUNDAY,
      cooldownDays: 7,
    });
    expect(qualified.mode).toBe("apply");
    expect(qualified.state.githubPublication).toEqual(newer);
    expect(qualified.state.versionCooldownSatisfiedAt).toBe(NEXT_SUNDAY);
  });

  it("matures a verified stored pin without another observation and preserves pending state", () => {
    const version = {
      owner: "owner",
      repo: "repo",
      githubPath: "skills/demo",
      githubCommit: "a".repeat(40),
      githubTreeSha: "b".repeat(40),
    };
    const current = digest({
      ...version,
      versionGithubIdentity: getSkillsShMirrorGithubVersion(version),
      githubPublication: {
        identity: getSkillsShMirrorGithubVersion(version)!,
        repositoryId: 123,
        commit: version.githubCommit,
        ref: "refs/heads/main",
        eventId: "12345",
        knownPublicAt: SUNDAY,
        source: "public-push",
      },
      pendingContentHash: HASH_B,
      pendingGithubIdentity: "other",
      pendingFirstObservedAt: SATURDAY,
    });
    expect(maturedSkillsShMirrorCooldown(current, NEXT_SUNDAY - 1, 7)).toEqual({
      versionCooldownDueAt: NEXT_SUNDAY,
    });
    expect(maturedSkillsShMirrorCooldown(current, NEXT_SUNDAY, 7)).toEqual({
      versionFirstObservedAt: SUNDAY,
      versionGithubIdentity: getSkillsShMirrorGithubVersion(version),
      versionCooldownSatisfiedAt: NEXT_SUNDAY,
    });
    expect(
      maturedSkillsShMirrorCooldown(
        {
          ...current,
          versionGithubIdentity: "old",
          githubPublication: undefined,
          lastObservedAt: SATURDAY,
        },
        NEXT_SUNDAY,
        7,
      ),
    ).toEqual({});
  });

  it("requires a qualifying repeat before crediting the first observation", () => {
    const version = {
      owner: "owner",
      repo: "repo",
      githubPath: "skills/demo",
      githubCommit: "a".repeat(40),
      githubTreeSha: "b".repeat(40),
    };
    const current = digest({
      ...version,
      versionGithubIdentity: getSkillsShMirrorGithubVersion(version),
    });
    expect(maturedSkillsShMirrorCooldown(current, NEXT_SUNDAY + 1, 7)).toEqual({});
    expect(
      maturedSkillsShMirrorCooldown({ ...current, lastObservedAt: SATURDAY }, NEXT_SUNDAY, 7),
    ).toEqual({});
    const repeated = { ...current, lastObservedAt: NEXT_SUNDAY - 21 * 60_000 };
    expect(maturedSkillsShMirrorCooldown(repeated, NEXT_SUNDAY - 1, 7)).toEqual({
      versionCooldownDueAt: NEXT_SUNDAY,
    });
    expect(maturedSkillsShMirrorCooldown(repeated, NEXT_SUNDAY, 7).versionCooldownSatisfiedAt).toBe(
      NEXT_SUNDAY,
    );
    expect(
      maturedSkillsShMirrorCooldown({ ...repeated, pendingContentHash: HASH_B }, NEXT_SUNDAY, 7),
    ).toEqual({});
    const laterPublication = {
      identity: getSkillsShMirrorGithubVersion(version)!,
      repositoryId: 123,
      commit: version.githubCommit,
      ref: "refs/heads/main",
      eventId: "12345",
      knownPublicAt: SUNDAY + 86_400_000,
      source: "public-push" as const,
    };
    expect(
      maturedSkillsShMirrorCooldown(
        { ...current, githubPublication: laterPublication },
        NEXT_SUNDAY,
        7,
      ),
    ).toEqual({ versionCooldownDueAt: NEXT_SUNDAY + 86_400_000 });
    expect(
      maturedSkillsShMirrorCooldown(
        { ...repeated, githubPublication: laterPublication },
        NEXT_SUNDAY,
        7,
      ).versionCooldownSatisfiedAt,
    ).toBe(NEXT_SUNDAY);
  });

  it("promotes an existing pending version for scanning when the weekly run starts early", () => {
    const published = digest({
      publicVisible: true,
      installable: true,
      versionCooldownSatisfiedAt: SUNDAY - 7 * 86_400_000,
      pendingContentHash: HASH_B,
      pendingFirstObservedAt: SUNDAY,
    });
    const early = NEXT_SUNDAY - 21 * 60_000;
    const plan = planSkillsShMirrorVersionObservation({
      existing: published,
      observation: { sourceContentHash: HASH_B },
      now: early,
      cooldownDays: 7,
    });
    expect(plan.mode).toBe("apply");
    expect(plan.state.versionFirstObservedAt).toBe(SUNDAY);
    expect(plan.state.versionCooldownSatisfiedAt).toBeUndefined();
    expect(plan.state.pendingContentHash).toBeUndefined();
    expect(
      hasSkillsShMirrorVersionAged({ firstObservedAt: SUNDAY, now: early, cooldownDays: 7 }),
    ).toBe(false);
  });

  it("publishes a first sighting immediately when the cooldown is off", () => {
    const plan = planSkillsShMirrorVersionObservation({
      existing: null,
      observation: { sourceContentHash: HASH_A },
      now: SUNDAY,
      cooldownDays: 0,
    });
    expect(plan.state.versionCooldownSatisfiedAt).toBe(SUNDAY);
  });

  it("publishes the same content once it is seen again after the cooldown", () => {
    const early = planSkillsShMirrorVersionObservation({
      existing: digest(),
      observation: { sourceContentHash: HASH_A },
      now: SATURDAY,
      cooldownDays: 7,
    });
    expect(early.state.versionCooldownSatisfiedAt).toBeUndefined();

    const aged = planSkillsShMirrorVersionObservation({
      existing: digest(),
      observation: { sourceContentHash: HASH_A },
      now: NEXT_SUNDAY,
      cooldownDays: 7,
    });
    expect(aged).toEqual({
      mode: "apply",
      state: {
        versionFirstObservedAt: SUNDAY,
        versionCooldownSatisfiedAt: NEXT_SUNDAY,
        pendingContentHash: undefined,
        pendingFirstObservedAt: undefined,
      },
    });
  });

  it("restarts the wait when unpublished content changes", () => {
    const plan = planSkillsShMirrorVersionObservation({
      existing: digest(),
      observation: { sourceContentHash: HASH_B },
      now: NEXT_SUNDAY,
      cooldownDays: 7,
    });
    expect(plan).toEqual({
      mode: "apply",
      state: {
        versionFirstObservedAt: NEXT_SUNDAY,
        versionCooldownSatisfiedAt: undefined,
        pendingContentHash: undefined,
        pendingFirstObservedAt: undefined,
      },
    });
  });

  it("holds the published version while newer content waits", () => {
    const published = digest({
      publicVisible: true,
      installable: true,
      versionCooldownSatisfiedAt: SUNDAY,
    });
    const first = planSkillsShMirrorVersionObservation({
      existing: published,
      observation: { sourceContentHash: HASH_B },
      now: NEXT_SUNDAY,
      cooldownDays: 7,
    });
    expect(first).toEqual({
      mode: "hold",
      state: {
        versionFirstObservedAt: SUNDAY,
        versionCooldownSatisfiedAt: SUNDAY,
        pendingContentHash: HASH_B,
        pendingFirstObservedAt: NEXT_SUNDAY,
      },
    });

    const week = 7 * 24 * 60 * 60_000;
    const promoted = planSkillsShMirrorVersionObservation({
      existing: { ...published, ...first.state },
      observation: { sourceContentHash: HASH_B },
      now: NEXT_SUNDAY + week,
      cooldownDays: 7,
    });
    expect(promoted).toEqual({
      mode: "apply",
      state: {
        versionFirstObservedAt: NEXT_SUNDAY,
        versionCooldownSatisfiedAt: NEXT_SUNDAY + week,
        pendingContentHash: undefined,
        pendingFirstObservedAt: undefined,
      },
    });
  });

  it("restarts the pending wait when the newer content changes again", () => {
    const week = 7 * 24 * 60 * 60_000;
    const plan = planSkillsShMirrorVersionObservation({
      existing: digest({
        publicVisible: true,
        installable: true,
        versionCooldownSatisfiedAt: SUNDAY,
        pendingContentHash: HASH_B,
        pendingFirstObservedAt: NEXT_SUNDAY,
      }),
      observation: { sourceContentHash: HASH_C },
      now: NEXT_SUNDAY + week,
      cooldownDays: 7,
    });
    expect(plan.mode).toBe("hold");
    expect(plan.state.pendingContentHash).toBe(HASH_C);
    expect(plan.state.pendingFirstObservedAt).toBe(NEXT_SUNDAY + week);
  });

  it("drops the pending version when upstream returns to the published content", () => {
    const plan = planSkillsShMirrorVersionObservation({
      existing: digest({
        publicVisible: true,
        installable: true,
        versionCooldownSatisfiedAt: SUNDAY,
        pendingContentHash: HASH_B,
        pendingFirstObservedAt: NEXT_SUNDAY,
      }),
      observation: { sourceContentHash: HASH_A },
      now: NEXT_SUNDAY,
      cooldownDays: 7,
    });
    expect(plan).toEqual({
      mode: "apply",
      state: {
        versionFirstObservedAt: SUNDAY,
        versionCooldownSatisfiedAt: SUNDAY,
        pendingContentHash: undefined,
        pendingFirstObservedAt: undefined,
      },
    });
  });

  it("keeps listings published before the cooldown and holds their next version", () => {
    const legacy = digest({
      publicVisible: true,
      installable: true,
      versionFirstObservedAt: undefined,
    });
    expect(isSkillsShMirrorVersionCooldownSatisfied(legacy)).toBe(true);

    const unchanged = planSkillsShMirrorVersionObservation({
      existing: legacy,
      observation: { sourceContentHash: HASH_A },
      now: NEXT_SUNDAY,
      cooldownDays: 7,
    });
    expect(unchanged.mode).toBe("apply");
    expect(unchanged.state.versionFirstObservedAt).toBe(SUNDAY);
    expect(unchanged.state.versionCooldownSatisfiedAt).toBe(NEXT_SUNDAY);

    const changed = planSkillsShMirrorVersionObservation({
      existing: legacy,
      observation: { sourceContentHash: HASH_B },
      now: NEXT_SUNDAY,
      cooldownDays: 7,
    });
    expect(changed).toEqual({
      mode: "hold",
      state: {
        versionFirstObservedAt: SUNDAY,
        versionCooldownSatisfiedAt: NEXT_SUNDAY,
        pendingContentHash: HASH_B,
        pendingFirstObservedAt: NEXT_SUNDAY,
      },
    });
  });

  it("does not grandfather a legacy row that was never public", () => {
    const legacy = digest({ versionFirstObservedAt: undefined });
    expect(isSkillsShMirrorVersionCooldownSatisfied(legacy)).toBe(false);
    const sameWeek = planSkillsShMirrorVersionObservation({
      existing: legacy,
      observation: { sourceContentHash: HASH_A },
      now: SATURDAY,
      cooldownDays: 7,
    });
    expect(sameWeek.state.versionCooldownSatisfiedAt).toBeUndefined();
    const nextWeek = planSkillsShMirrorVersionObservation({
      existing: legacy,
      observation: { sourceContentHash: HASH_A },
      now: NEXT_SUNDAY,
      cooldownDays: 7,
    });
    expect(nextWeek.state.versionCooldownSatisfiedAt).toBe(NEXT_SUNDAY);
  });

  it("retains the cooldown across unrelated commits and restarts it for a changed folder", () => {
    const original = {
      sourceContentHash: HASH_A,
      canonicalRepoUrl: "https://github.com/example/skills",
      githubPath: "skills/demo",
      githubCommit: "a".repeat(40),
      githubTreeSha: "b".repeat(40),
    };
    const stored = digest({
      ...original,
      versionCooldownSatisfiedAt: SUNDAY,
      versionGithubIdentity: getSkillsShMirrorGithubVersion(original),
    });
    const otherCommit = { ...original, githubCommit: "c".repeat(40) };
    const unchanged = planSkillsShMirrorVersionObservation({
      existing: stored,
      observation: otherCommit,
      now: NEXT_SUNDAY,
      cooldownDays: 7,
    });
    expect(unchanged.mode).toBe("apply");
    expect(unchanged.state.versionCooldownSatisfiedAt).toBe(SUNDAY);
    const newTree = { ...otherCommit, githubTreeSha: "d".repeat(40) };
    const first = planSkillsShMirrorVersionObservation({
      existing: stored,
      observation: newTree,
      now: NEXT_SUNDAY,
      cooldownDays: 7,
    });
    expect(first.mode).toBe("hold");
    expect(first.state.pendingGithubIdentity).toBe(getSkillsShMirrorGithubVersion(newTree));
    const next = planSkillsShMirrorVersionObservation({
      existing: { ...stored, ...first.state },
      observation: { ...newTree, githubTreeSha: "e".repeat(40) },
      now: NEXT_SUNDAY + 7 * 24 * 60 * 60_000,
      cooldownDays: 7,
    });
    expect(next.mode).toBe("hold");
    expect(next.state.pendingFirstObservedAt).toBeGreaterThan(first.state.pendingFirstObservedAt!);
  });

  it("uses only the latest pinned observation from older upstream-only cooldowns", () => {
    const observation = {
      sourceContentHash: HASH_A,
      owner: "example",
      repo: "skills",
      githubPath: "skills/demo",
      githubCommit: "a".repeat(40),
    };
    const prior = digest({
      ...observation,
      versionCooldownSatisfiedAt: SUNDAY,
      lastObservedAt: SATURDAY,
      publicVisible: true,
      installable: true,
    });
    expect(isSkillsShMirrorVersionCooldownSatisfied(prior)).toBe(false);
    const plan = planSkillsShMirrorVersionObservation({
      existing: prior,
      observation: { ...observation, githubTreeSha: "b".repeat(40) },
      now: NEXT_SUNDAY,
      cooldownDays: 7,
    });
    expect(plan.state.versionFirstObservedAt).toBe(SATURDAY);
    expect(plan.state.versionCooldownSatisfiedAt).toBeUndefined();
  });

  it("never treats a row without a content hash as an aged version", () => {
    const plan = planSkillsShMirrorVersionObservation({
      existing: digest({
        publicVisible: true,
        installable: true,
        versionCooldownSatisfiedAt: SUNDAY,
      }),
      observation: { sourceContentHash: undefined },
      now: NEXT_SUNDAY,
      cooldownDays: 7,
    });
    expect(plan).toEqual({
      mode: "apply",
      state: {
        versionFirstObservedAt: NEXT_SUNDAY,
        versionCooldownSatisfiedAt: undefined,
        pendingContentHash: undefined,
        pendingFirstObservedAt: undefined,
      },
    });
  });
});
