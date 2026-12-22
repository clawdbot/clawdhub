/* @vitest-environment node */

import { describe, expect, it } from "vitest";
import {
  getSkillsShMirrorCooldownDays,
  getSkillsShMirrorGithubVersion,
  hasSkillsShMirrorVersionAged,
  isSkillsShMirrorVersionCooldownSatisfied,
  planSkillsShMirrorVersionObservation,
  type SkillsShMirrorCooldownDigest,
} from "./skillsShMirrorCooldown";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);
const SUNDAY = Date.parse("2026-12-20T11:27:00.000Z");
const NEXT_SUNDAY_EARLIER_IN_DAY = Date.parse("2026-12-27T11:06:00.000Z");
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

  it("counts whole UTC days so a weekly sync qualifies on its second sighting", () => {
    expect(
      hasSkillsShMirrorVersionAged({ firstObservedAt: SUNDAY, now: SATURDAY, cooldownDays: 7 }),
    ).toBe(false);
    expect(
      hasSkillsShMirrorVersionAged({
        firstObservedAt: SUNDAY,
        now: NEXT_SUNDAY_EARLIER_IN_DAY,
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
      now: NEXT_SUNDAY_EARLIER_IN_DAY,
      cooldownDays: 7,
    });
    expect(aged).toEqual({
      mode: "apply",
      state: {
        versionFirstObservedAt: SUNDAY,
        versionCooldownSatisfiedAt: NEXT_SUNDAY_EARLIER_IN_DAY,
        pendingContentHash: undefined,
        pendingFirstObservedAt: undefined,
      },
    });
  });

  it("restarts the wait when unpublished content changes", () => {
    const plan = planSkillsShMirrorVersionObservation({
      existing: digest(),
      observation: { sourceContentHash: HASH_B },
      now: NEXT_SUNDAY_EARLIER_IN_DAY,
      cooldownDays: 7,
    });
    expect(plan).toEqual({
      mode: "apply",
      state: {
        versionFirstObservedAt: NEXT_SUNDAY_EARLIER_IN_DAY,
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
      now: NEXT_SUNDAY_EARLIER_IN_DAY,
      cooldownDays: 7,
    });
    expect(first).toEqual({
      mode: "hold",
      state: {
        versionFirstObservedAt: SUNDAY,
        versionCooldownSatisfiedAt: SUNDAY,
        pendingContentHash: HASH_B,
        pendingFirstObservedAt: NEXT_SUNDAY_EARLIER_IN_DAY,
      },
    });

    const week = 7 * 24 * 60 * 60_000;
    const promoted = planSkillsShMirrorVersionObservation({
      existing: { ...published, ...first.state },
      observation: { sourceContentHash: HASH_B },
      now: NEXT_SUNDAY_EARLIER_IN_DAY + week,
      cooldownDays: 7,
    });
    expect(promoted).toEqual({
      mode: "apply",
      state: {
        versionFirstObservedAt: NEXT_SUNDAY_EARLIER_IN_DAY,
        versionCooldownSatisfiedAt: NEXT_SUNDAY_EARLIER_IN_DAY + week,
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
        pendingFirstObservedAt: NEXT_SUNDAY_EARLIER_IN_DAY,
      }),
      observation: { sourceContentHash: HASH_C },
      now: NEXT_SUNDAY_EARLIER_IN_DAY + week,
      cooldownDays: 7,
    });
    expect(plan.mode).toBe("hold");
    expect(plan.state.pendingContentHash).toBe(HASH_C);
    expect(plan.state.pendingFirstObservedAt).toBe(NEXT_SUNDAY_EARLIER_IN_DAY + week);
  });

  it("drops the pending version when upstream returns to the published content", () => {
    const plan = planSkillsShMirrorVersionObservation({
      existing: digest({
        publicVisible: true,
        installable: true,
        versionCooldownSatisfiedAt: SUNDAY,
        pendingContentHash: HASH_B,
        pendingFirstObservedAt: NEXT_SUNDAY_EARLIER_IN_DAY,
      }),
      observation: { sourceContentHash: HASH_A },
      now: NEXT_SUNDAY_EARLIER_IN_DAY,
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
      now: NEXT_SUNDAY_EARLIER_IN_DAY,
      cooldownDays: 7,
    });
    expect(unchanged.mode).toBe("apply");
    expect(unchanged.state.versionFirstObservedAt).toBe(SUNDAY);
    expect(unchanged.state.versionCooldownSatisfiedAt).toBe(NEXT_SUNDAY_EARLIER_IN_DAY);

    const changed = planSkillsShMirrorVersionObservation({
      existing: legacy,
      observation: { sourceContentHash: HASH_B },
      now: NEXT_SUNDAY_EARLIER_IN_DAY,
      cooldownDays: 7,
    });
    expect(changed).toEqual({
      mode: "hold",
      state: {
        versionFirstObservedAt: SUNDAY,
        versionCooldownSatisfiedAt: NEXT_SUNDAY_EARLIER_IN_DAY,
        pendingContentHash: HASH_B,
        pendingFirstObservedAt: NEXT_SUNDAY_EARLIER_IN_DAY,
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
      now: NEXT_SUNDAY_EARLIER_IN_DAY,
      cooldownDays: 7,
    });
    expect(nextWeek.state.versionCooldownSatisfiedAt).toBe(NEXT_SUNDAY_EARLIER_IN_DAY);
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
      now: NEXT_SUNDAY_EARLIER_IN_DAY,
      cooldownDays: 7,
    });
    expect(unchanged.mode).toBe("apply");
    expect(unchanged.state.versionCooldownSatisfiedAt).toBe(SUNDAY);
    const newTree = { ...otherCommit, githubTreeSha: "d".repeat(40) };
    const first = planSkillsShMirrorVersionObservation({
      existing: stored,
      observation: newTree,
      now: NEXT_SUNDAY_EARLIER_IN_DAY,
      cooldownDays: 7,
    });
    expect(first.mode).toBe("hold");
    expect(first.state.pendingGithubIdentity).toBe(getSkillsShMirrorGithubVersion(newTree));
    const next = planSkillsShMirrorVersionObservation({
      existing: { ...stored, ...first.state },
      observation: { ...newTree, githubTreeSha: "e".repeat(40) },
      now: NEXT_SUNDAY_EARLIER_IN_DAY + 7 * 24 * 60 * 60_000,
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
      now: NEXT_SUNDAY_EARLIER_IN_DAY,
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
      now: NEXT_SUNDAY_EARLIER_IN_DAY,
      cooldownDays: 7,
    });
    expect(plan).toEqual({
      mode: "apply",
      state: {
        versionFirstObservedAt: NEXT_SUNDAY_EARLIER_IN_DAY,
        versionCooldownSatisfiedAt: undefined,
        pendingContentHash: undefined,
        pendingFirstObservedAt: undefined,
      },
    });
  });
});
