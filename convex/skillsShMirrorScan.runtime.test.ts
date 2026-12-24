/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { convexTest } from "convex-test";
import { zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makePublicSkillsShDigest } from "../src/__tests__/helpers/skillsShDigest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { sha256Hex } from "./lib/hash";
import { getCompletedRolling24HourWindow } from "./lib/skillHourlyStats";
import { getSkillsShMirrorGithubVersion } from "./lib/skillsShMirrorCooldown";
import { buildUnclaimedSkillsShInstallResolution } from "./lib/skillsShMirrorPublic";
import schema from "./schema";
import { beginSkillsShClaimHandler } from "./skillsShClaims";

const modules = import.meta.glob("./**/*.ts");
const token = "mirror-test-worker";
const commit = "a".repeat(40);
const externalId = "patrick-erichsen/skills/html";
const markdown =
  "---\nname: Trusted title\ndescription: Trusted summary.\n---\n# Trusted content\n";
const encode = (text: string) => new TextEncoder().encode(text);

beforeEach(() => {
  vi.stubEnv("CLAWHUB_ENV", "local");
  vi.stubEnv("CLAWHUB_SKILLS_SH_ROLLOUT_MODE", "test");
  vi.stubEnv("SECURITY_SCAN_WORKER_TOKEN", token);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const admin = await ctx.db.insert("users", { role: "admin", handle: "operator" });
    const reader = await ctx.db.insert("users", { role: "user", handle: "reader" });
    const runId = await ctx.db.insert("skillsShMirrorRuns", {
      snapshotId: "mirror-scan-fixture",
      status: "completed",
      sourceTotal: 1,
      sourcePageSize: 1,
      sourceMeasuredAt: "2026-12-22T00:00:00Z",
      page: 1,
      offset: 0,
      counts: {
        observed: 1,
        inserted: 1,
        updated: 0,
        unchanged: 0,
        rejected: 0,
        conflicts: 0,
        detailsInserted: 1,
        detailsUpdated: 0,
        detailsUnchanged: 0,
        detailsMissing: 0,
        detailsTruncated: 0,
        tombstoned: 0,
        reactivated: 0,
        scansPlanned: 0,
        scansAdmitted: 0,
      },
      operations: { functionCalls: 1, dbReads: 0, dbWrites: 1, sourceRequests: 1, sourceBytes: 1 },
      actor: "fixture",
      reason: "mirror scan regression",
      startedAt: 1,
      completedAt: 2,
      updatedAt: 2,
    });
    const digest = await ctx.db.insert("skillsShMirrorDigests", {
      ...makePublicSkillsShDigest(),
      scan: undefined,
      githubCommit: commit,
      versionFirstObservedAt: 1,
      versionCooldownSatisfiedAt: 1,
      versionGithubIdentity: getSkillsShMirrorGithubVersion({
        ...makePublicSkillsShDigest(),
        githubCommit: commit,
      }),
      displayName: "Untrusted upstream title",
      searchSummary: "Untrusted upstream summary.",
      normalizedSlug: "html",
      normalizedSlugFirstToken: "html",
      normalizedDisplayName: "untrusted",
      normalizedDisplayNameFirstToken: "untrusted",
      searchText: "untrusted",
      observationFingerprint: "fixture",
      sourceSnapshotId: "mirror-scan-fixture",
      lastObservedRunId: runId,
      firstObservedAt: 1,
      createdAt: 1,
      updatedAt: 2,
    });
    await ctx.db.insert("skillsShMirrorDetails", {
      externalId,
      digestId: digest,
      contentKind: "skill-md",
      path: "SKILL.md",
      content: "Untrusted upstream Markdown",
      contentBytes: 27,
      sourceBytes: 27,
      sourceFileCount: 1,
      truncated: false,
      sourceSnapshotId: "mirror-scan-fixture",
      lastObservedRunId: runId,
      createdAt: 1,
      updatedAt: 2,
    });
    await ctx.db.insert("skillsShCatalogControls", {
      key: "global",
      mode: "fixture",
      discoveryEnabled: false,
      writesEnabled: false,
      scanPlanningEnabled: false,
      scanAdmissionEnabled: false,
      publicVisibilityEnabled: false,
      mirrorPublicVisibilityEnabled: true,
      paused: false,
      maxEntriesPerRun: 1,
      maxEntriesPerBatch: 1,
      maxWritesPerBatch: 1,
      maxPlannedScans: 0,
      maxScanAdmissionsPerBatch: 0,
      maxScanAdmissionsPerRun: 0,
      maxScanAdmissionsPerDay: 0,
      maxCatalogQueued: 0,
      maxCatalogInFlight: 0,
      maxNativeQueued: 0,
      maxNativeInFlight: 0,
      realScanAllowlist: [],
      updatedBy: "fixture",
      reason: "mirror scan regression",
      updatedAt: 1,
    });
    return { admin, reader, digest };
  });
  const fetchArchive = (extra: Record<string, Uint8Array> = {}, sourceCommit = commit) => {
    const prefix = `skills-${sourceCommit}/`;
    const archive = zipSync({
      [`${prefix}skills/html/SKILL.md`]: encode(markdown),
      [`${prefix}skills/html/scripts/nested/asset.bin`]: Uint8Array.of(0, 255, 12),
      [`${prefix}skills/html/.config`]: encode("hidden payload"),
      [`${prefix}skills/other/SKILL.md`]: encode("# Other"),
      ...Object.fromEntries(
        Object.entries(extra).map(([path, bytes]) => [`${prefix}${path}`, bytes]),
      ),
    });
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.github.com/repos/patrick-erichsen/skills")
        return Response.json({
          id: 123,
          full_name: "patrick-erichsen/skills",
          owner: { id: 456 },
          private: false,
          visibility: "public",
          default_branch: "main",
          disabled: false,
        });
      if (url.endsWith(`/commits/${sourceCommit}`)) return Response.json({ sha: sourceCommit });
      if (url === `https://codeload.github.com/patrick-erichsen/skills/zip/${sourceCommit}`)
        return new Response(archive);
      throw new Error(`Unexpected GitHub request ${url}`);
    });
    vi.stubGlobal("fetch", fetcher);
    return fetcher;
  };
  const admit = (force = false, actorUserId = ids.admin, background = false) =>
    t.action(internal.githubSkillSyncNode.admitSkillsShMirrorScanInternal, {
      externalId,
      actorUserId,
      force,
      background,
    }) as Promise<{
      requestId: Id<"skillScanRequests">;
      jobId: Id<"securityScanJobs">;
      reused: boolean;
    }>;
  const getDigest = () => t.run((ctx) => ctx.db.get(ids.digest));
  const getDetail = () =>
    t.query(api.skillsShMirrorPublic.getByRoute, {
      owner: "patrick-erichsen",
      repo: "skills",
      slug: "html",
    });
  const claim = async () => {
    const [lease] = await t.action(api.securityScan.claimCodexScanJobLeases, {
      token,
      workerId: "fixture",
      limit: 1,
    });
    if (!lease) throw new Error("Expected a queued mirror scan");
    return lease;
  };
  const finish = (
    lease: { _id: Id<"securityScanJobs">; leaseToken: string },
    status = "clean",
    inspectionStatus: "completed" | "partial" | null = "completed",
    components: { aig?: string; skillSpector?: string; verdict?: string } = {},
  ) =>
    t.action(api.securityScan.completeCodexScanJob, {
      token,
      jobId: lease._id,
      leaseToken: lease.leaseToken,
      llmAnalysis: {
        status,
        verdict: components.verdict ?? (status === "clean" ? "benign" : status),
        checkedAt: 3,
      },
      aigAnalysis: {
        status: components.aig ?? "clean",
        issueCount: components.aig && components.aig !== "clean" ? 1 : 0,
        findings:
          components.aig && components.aig !== "clean"
            ? [{ ruleId: "fixture", level: "warning", message: "Review fixture" }]
            : [],
        checkedAt: 3,
      },
      skillSpectorAnalysis: {
        status: components.skillSpector ?? "clean",
        ...(inspectionStatus ? { inspectionStatus } : {}),
        issueCount: 0,
        issues: [],
        checkedAt: 3,
      },
    });
  return { t, ...ids, fetchArchive, admit, getDigest, getDetail, claim, finish };
}

async function pausePublication(f: Awaited<ReturnType<typeof setup>>) {
  vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
  vi.stubEnv("CONVEX_SITE_URL", "http://127.0.0.1:3211");
  await f.t.mutation(internal.skillsShMirror.configureInternal, {
    actor: "test",
    reason: "review",
    confirm: "enable-skills-sh-mirror-test",
    enabled: false,
    maxRowsPerRun: 100,
    maxRowsPerBatch: 10,
    maxDetailBytes: 64 * 1024,
  });
  await f.t.mutation(internal.skillsShMirrorVisibility.setPublicGateInternal, {
    enabled: false,
    actor: "test",
    reason: "review",
    confirm: "deactivate-skills-sh-public-test",
  });
}

describe("skills.sh mirror scan admission", () => {
  it("applies native repository holds to pre-upgrade discovery digests", async () => {
    const t = convexTest(schema, modules);
    const heldRepo = "adrian8697/ollama-local-llm-kit";
    const allowedRepo = "example/native-skills";
    const rows = await t.run(async (ctx) => {
      const ownerUserId = await ctx.db.insert("users", { handle: "native-owner" });
      const ownerPublisherId = await ctx.db.insert("publishers", {
        kind: "org",
        handle: "native-owner",
        displayName: "Native Owner",
        createdAt: 1,
        updatedAt: 1,
      });
      const seed = async (slug: string, repo: string, inheritRepo: boolean) => {
        const githubSourceId = await ctx.db.insert("githubSkillSources", {
          repo,
          ownerPublisherId,
          authorizationStatus: "active",
          createdAt: 1,
          updatedAt: 1,
        });
        const shared = {
          slug,
          displayName: slug,
          summary: "Native discovery fixture",
          ownerUserId,
          ownerPublisherId,
          installKind: "github" as const,
          githubCurrentStatus: "present" as const,
          githubScanStatus: "clean" as const,
          moderationStatus: "active" as const,
          tags: {},
          stats: { downloads: 10, stars: 1, versions: 0, comments: 0 },
          createdAt: 1,
          updatedAt: 1,
        };
        const skillId = await ctx.db.insert("skills", {
          ...shared,
          githubSourceId,
          githubCurrentRepo: inheritRepo ? undefined : repo,
          githubPath: `skills/${slug}`,
          githubCurrentCommit: commit,
          githubCurrentContentHash: "c".repeat(64),
        });
        await ctx.db.insert("githubSkillContents", {
          skillId,
          githubSourceId,
          githubPath: `skills/${slug}`,
          skillMarkdownPath: "SKILL.md",
          skillMarkdown: `# ${slug}`,
          githubCommit: commit,
          githubContentHash: "c".repeat(64),
          fetchedAt: 1,
          createdAt: 1,
          updatedAt: 1,
        });
        const digestId = await ctx.db.insert("skillSearchDigest", {
          ...shared,
          skillId,
          ownerHandle: "native-owner",
          ownerKind: "org",
          ownerDisplayName: "Native Owner",
          normalizedSlug: slug,
          normalizedSlugFirstToken: "native",
          normalizedDisplayName: slug,
          normalizedDisplayNameFirstToken: "native",
        });
        return { skillId, digestId, repo };
      };
      return {
        held: await seed("native-held", heldRepo, false),
        inherited: await seed("native-inherited", heldRepo, true),
        allowed: await seed("native-allowed", allowedRepo, true),
      };
    });

    const expectDiscovery = async () => {
      const prefix = await t.query(internal.search.directPrefixSkillMatches, { query: "native" });
      expect(prefix.map((entry) => entry.skill.slug)).toEqual(["native-allowed"]);
      for (const slug of ["native-held", "native-inherited", "native-allowed"]) {
        const search = await t.action(api.search.searchSkills, { query: slug, mode: "exact" });
        expect(search.map((row: { slug: string }) => row.slug)).toEqual(
          slug === "native-allowed" ? [slug] : [],
        );
      }
      const browse = await t.query(api.skills.listPublicPageV3, {
        paginationOpts: { cursor: null, numItems: 50 },
      });
      expect(browse.page.map((entry) => entry.skill.slug)).toEqual(["native-allowed"]);
      const catalog = await t.query(api.skills.listPublicPageV4, { sort: "newest", numItems: 50 });
      expect(catalog.page.map((entry) => entry.skill.slug)).toEqual(["native-allowed"]);
      const direct = await t.query(api.skills.list, { limit: 50 });
      expect(direct.map((entry) => entry.slug)).toEqual(["native-allowed"]);
      const publisher = await t.query(api.publishers.listPublishedPage, {
        handle: "native-owner",
        kind: "skill",
        paginationOpts: { numItems: 24, cursor: null },
      });
      expect(publisher.page.map((entry) => entry.displayName)).toEqual(["native-allowed"]);
      for (const [kind, row] of Object.entries(rows)) {
        const detail = await t.query(api.skills.getBySlug, {
          slug: `native-${kind}`,
          ownerHandle: "native-owner",
        });
        const content = await t.query(api.skills.getGitHubSkillContent, {
          skillId: row.skillId,
          kind: "readme",
        });
        if (kind === "allowed") {
          expect(detail?.skill?.slug).toBe("native-allowed");
          expect(content?.text).toBe("# native-allowed");
        } else {
          expect(detail).toBeNull();
          expect(content).toBeNull();
        }
      }
      const count = await t.query(internal.statsMaintenance.countPublicDigestPageInternal, {});
      expect(count).toMatchObject({ count: 1, nativeSkillIds: [rows.allowed.skillId] });
      const exported = await t.query(internal.skills.listByDateRange, {
        startDate: 0,
        endDate: 10,
      });
      expect(exported.page.map((row) => row.slug)).toEqual(["native-allowed"]);
    };
    await expectDiscovery();

    await t.run(async (ctx) => {
      for (const row of Object.values(rows)) {
        const versionId = await ctx.db.insert("skillVersions", {
          skillId: row.skillId,
          version: "1.0.0",
          changelog: "Retained version",
          files: [],
          parsed: { frontmatter: {} },
          createdBy: (await ctx.db.get(row.skillId))!.ownerUserId,
          createdAt: 1,
        });
        await ctx.db.patch(row.digestId, { publicVersion: { status: "available", versionId } });
      }
    });
    const trending = () =>
      t.query(internal.canonicalTrending.getNativeSourceBatchInternal, {
        skillIds: Object.values(rows).map((row) => row.skillId),
      });
    expect((await trending()).page.map((row) => row.slug)).toEqual(["native-allowed"]);
    await expectDiscovery();

    await t.run(async (ctx) => {
      for (const row of Object.values(rows)) {
        await ctx.db.patch(row.digestId, { githubCurrentRepo: row.repo });
      }
    });
    expect((await trending()).page.map((row) => row.slug)).toEqual(["native-allowed"]);
    await expectDiscovery();
  });

  it("adds an exact scanned tree to mixed public search and Trending only after worker completion", async () => {
    const f = await setup();
    f.fetchArchive();
    const now = Date.now();
    const window = getCompletedRolling24HourWindow(now);
    await f.t.run(async (ctx) => {
      const digest = (await ctx.db.get(f.digest))!;
      await ctx.db.patch(digest.lastObservedRunId, {
        sourceView: "trending",
        sourceSnapshotHash: "b".repeat(64),
        completedAt: now,
        updatedAt: now,
      });
      await ctx.db.patch(f.digest, {
        trendingRank: 1,
        trendingLifetimeInstalls: 100,
        trendingObservedAt: now,
        trendingSnapshotId: "mirror-scan-fixture",
        trendingObservedRunId: digest.lastObservedRunId,
      });
      const stats = { downloads: 250, stars: 4, versions: 1, comments: 0 };
      const skillId = await ctx.db.insert("skills", {
        slug: "html",
        displayName: "Native HTML",
        summary: "Native HTML templates for GitHub documentation.",
        ownerUserId: f.reader,
        moderationStatus: "active",
        tags: {},
        stats,
        createdAt: now,
        updatedAt: now,
      });
      const versionId = await ctx.db.insert("skillVersions", {
        skillId,
        version: "1.0.0",
        changelog: "Initial",
        files: [],
        parsed: { frontmatter: {} },
        createdBy: f.reader,
        createdAt: now,
      });
      await ctx.db.patch(skillId, { latestVersionId: versionId, tags: { latest: versionId } });
      await ctx.db.insert("skillSearchDigest", {
        skillId,
        slug: "html",
        displayName: "Native HTML",
        summary: "Native HTML templates for GitHub documentation.",
        ownerUserId: f.reader,
        ownerHandle: "reader",
        ownerKind: "user",
        ownerName: "reader",
        ownerDisplayName: "Reader",
        latestVersionId: versionId,
        latestVersionSkillId: skillId,
        publicVersion: { status: "available", versionId },
        tags: { latest: versionId },
        stats,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("skillHourlyStatStates", {
        key: "canonical_trending",
        liveStartedAt: now - 3_600_000,
        eventBackfillThroughCreationTime: 100,
        activeGeneration: 1,
        backfillCompletedAt: now - 1_000,
        lastAggregationCompletedAt: window.endAt + 1,
        lastProcessedEventCreationTime: 100,
        updatedAt: now,
      });
      await ctx.db.insert("skillHourlyStats", {
        skillId,
        hour: window.endHour,
        generation: 0,
        downloads: 18,
        installs: 12,
        bookmarks: 4,
        updatedAt: now,
        expiresAt: now + 72 * 3_600_000,
      });
    });
    const search = () => f.t.action(api.search.searchSkills, { query: "html", mode: "exact" });
    await f.admit();
    expect(await search()).toMatchObject([{ source: "clawhub" }]);
    await f.finish(await f.claim());
    const results = await search();
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "clawhub" }),
        expect.objectContaining({
          source: "skills-sh",
          displayName: "Trusted title",
          trust: expect.objectContaining({ clawHubVerdict: "clean" }),
        }),
      ]),
    );
    const trending = await f.t.action(internal.canonicalTrending.materializeInternal, {});
    expect(trending).toMatchObject({
      status: "ready",
      totalItems: 2,
      sourceCounts: { clawhubTrending: 1, clawhubRising: 1, skillsShTrending: 1 },
      sample: [
        expect.objectContaining({ lane: "clawhub-trending" }),
        expect.objectContaining({ id: `skills-sh:${externalId}`, lane: "skills-sh-trending" }),
      ],
    });
  });

  it("publishes only an exact complete clean scan and retains its verified Git presentation", async () => {
    const f = await setup();
    const fetcher = f.fetchArchive();
    expect(await f.getDetail()).toBeNull();
    await expect(f.admit(false, f.reader)).rejects.toThrow("Forbidden");
    expect(fetcher).not.toHaveBeenCalled();
    const admitted = await f.admit();
    expect(admitted.reused).toBe(false);
    expect(await f.t.run((ctx) => ctx.db.get(admitted.jobId))).toMatchObject({
      source: "manual",
      priority: 100,
    });
    expect(await f.getDetail()).toBeNull();
    const request = await f.t.query(internal.securityScan.getJobTargetInternal, {
      jobId: admitted.jobId,
    });
    const files = (request?.scanRequestFiles ?? []) as Doc<"skillScanRequests">["files"];
    expect(files.map((file) => file.path)).toEqual(
      [".config", "scripts/nested/asset.bin", "SKILL.md"].sort((a, b) => a.localeCompare(b)),
    );
    const manifest = files.map((file) => `${file.path}\0${file.size}\0${file.sha256}`).join("\n");
    const treeHash = await sha256Hex(encode(manifest));
    expect((await f.getDigest())?.scan).toMatchObject({
      status: "pending",
      githubContentHash: treeHash,
      markdownSha256: await sha256Hex(encode(markdown)),
    });
    expect(await f.admit()).toEqual({ ...admitted, reused: true });
    const lease = await f.claim();
    await expect(f.finish({ ...lease, leaseToken: "wrong" })).rejects.toThrow("Lease mismatch");
    await f.finish(lease);
    const digest = await f.getDigest();
    expect(buildUnclaimedSkillsShInstallResolution(digest!)).toMatchObject({
      github: { commit, contentHash: treeHash },
      trust: { clawhubScan: "scanned" },
    });
    expect(digest?.sourceContentHash).not.toBe(treeHash);
    expect(await f.getDetail()).toMatchObject({
      kind: "external",
      entry: {
        displayName: "Trusted title",
        summary: "Trusted summary.",
        githubContentHash: treeHash,
        content: { markdown, path: "skills/html/SKILL.md" },
      },
    });
    await f.t.run(async (ctx) => {
      const detail = await ctx.db
        .query("skillsShMirrorDetails")
        .withIndex("by_external_id", (q) => q.eq("externalId", externalId))
        .unique();
      await ctx.db.patch(detail!._id, {
        content: "Updated untrusted content",
        verifiedContent: undefined,
      });
    });
    expect(await f.getDetail()).toMatchObject({ kind: "external", entry: { content: null } });
    expect(await f.admit()).toEqual({ ...admitted, reused: true });
  });

  it.each([
    { ageDays: 8, publicVisible: true, holdBeforeDue: false },
    { ageDays: 6, publicVisible: false, holdBeforeDue: false },
    { ageDays: 6, publicVisible: false, holdBeforeDue: true },
  ])(
    "applies production publication age at scan completion and maturity ($ageDays days, hold $holdBeforeDue)",
    async ({ ageDays, publicVisible, holdBeforeDue }) => {
      vi.useFakeTimers();
      vi.stubEnv("CLAWHUB_ENV", "production");
      vi.stubEnv("CLAWHUB_SKILLS_SH_ROLLOUT_MODE", "production");
      const f = await setup();
      f.fetchArchive();
      const now = Date.now();
      await f.t.run(async (ctx) => {
        const digest = (await ctx.db.get(f.digest))!;
        const version = { ...digest, githubTreeSha: "e".repeat(40) };
        const identity = getSkillsShMirrorGithubVersion(version)!;
        await ctx.db.patch(f.digest, {
          githubTreeSha: version.githubTreeSha,
          githubPublication: {
            identity,
            repositoryId: 123,
            commit,
            ref: "refs/heads/main",
            eventId: "12345",
            knownPublicAt: now - ageDays * 86_400_000,
            source: "public-push",
          },
          versionFirstObservedAt: now,
          versionGithubIdentity: identity,
          versionCooldownSatisfiedAt: undefined,
          publicVisible: false,
          installable: false,
        });
      });
      await f.admit();
      await f.finish(await f.claim());
      const stored = await f.getDigest();
      expect(stored).toMatchObject({
        publicVisible,
        installable: publicVisible,
        scan: { status: "clean" },
      });
      expect(stored?.versionCooldownSatisfiedAt !== undefined).toBe(publicVisible);
      if (publicVisible) {
        expect(stored?.versionCooldownDueAt).toBeUndefined();
        return;
      }
      const dueAt = now + (7 - ageDays) * 86_400_000;
      expect(stored?.versionCooldownDueAt).toBe(dueAt);
      const reconcile = () =>
        f.t.mutation(internal.skillsShMirrorVisibility.reconcileEligibilityBatchInternal, {
          confirm: "activate-skills-sh-public-production",
          paginationOpts: { cursor: null, numItems: 10 },
        });
      expect(await reconcile()).toMatchObject({ changed: 0 });
      const scheduled = await f.t.run((ctx) =>
        ctx.db.system.query("_scheduled_functions").collect(),
      );
      expect(scheduled.filter((job) => job.name.endsWith(":matureDigestInternal"))).toHaveLength(1);
      if (holdBeforeDue) {
        await f.t.run((ctx) => ctx.db.patch(f.digest, { securityHold: "leaderboardcoup" }));
      }
      vi.advanceTimersByTime(dueAt - Date.now() + 1_000);
      await f.t.finishInProgressScheduledFunctions();
      const mature = await f.getDigest();
      expect(mature).toMatchObject({
        publicVisible: !holdBeforeDue,
        installable: !holdBeforeDue,
        scan: stored!.scan,
      });
      expect(mature?.versionCooldownDueAt).toBeUndefined();
      expect(mature?.versionCooldownSatisfiedAt !== undefined).toBe(!holdBeforeDue);
    },
  );

  it("keeps a clean result hidden when a once-observed listing lacks verified GitHub age", async () => {
    vi.useFakeTimers();
    vi.stubEnv("CLAWHUB_ENV", "production");
    vi.stubEnv("CLAWHUB_SKILLS_SH_ROLLOUT_MODE", "production");
    const f = await setup();
    f.fetchArchive();
    const first = Date.now() - 8 * 86_400_000;
    await f.t.run((ctx) =>
      ctx.db.patch(f.digest, {
        versionFirstObservedAt: first,
        lastObservedAt: first,
        versionCooldownSatisfiedAt: undefined,
        publicVisible: false,
        installable: false,
      }),
    );
    await f.admit();
    await f.finish(await f.claim());
    const stored = await f.getDigest();
    expect(stored).toMatchObject({
      publicVisible: false,
      installable: false,
      scan: { status: "clean" },
    });
    expect(stored?.versionCooldownDueAt).toBeUndefined();
    expect(stored?.versionCooldownSatisfiedAt).toBeUndefined();
    const scheduled = await f.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled.filter((job) => job.name.endsWith(":matureDigestInternal"))).toHaveLength(0);
  });

  it("routes background mirror scans behind native publishes and retains adverse results", async () => {
    const f = await setup();
    f.fetchArchive();
    const admitted = await f.admit(false, f.admin, true);
    expect(await f.t.run((ctx) => ctx.db.get(admitted.requestId))).toMatchObject({
      requestedJobSource: "backfill",
      requestedJobPriority: 0,
    });
    expect(await f.t.run((ctx) => ctx.db.get(admitted.jobId))).toMatchObject({
      targetKind: "skillScanRequest",
      source: "backfill",
      priority: 0,
    });
    expect(await f.admit(false, f.admin, true)).toEqual({ ...admitted, reused: true });
    const publishId = await f.t.run((ctx) =>
      ctx.db.insert("securityScanJobs", {
        targetKind: "skillVersion",
        status: "queued",
        source: "publish",
        priority: 0,
        hasMaliciousSignal: false,
        nextRunAt: Date.now(),
        attempts: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    const priority = await f.t.action(api.securityScan.claimCodexScanJobLeases, {
      token,
      workerId: "priority-worker",
      lane: "priority",
      limit: 2,
    });
    expect(priority.map((job) => job._id)).toEqual([publishId]);
    const lease = await f.claim();
    expect(lease._id).toBe(admitted.jobId);
    await f.finish(lease, "suspicious");
    expect(await f.admit(false, f.admin, true)).toEqual({ ...admitted, reused: true });
    expect((await f.getDigest())?.scan?.status).toBe("suspicious");
    expect(await f.getDetail()).toBeNull();

    const forced = await f.admit(true, f.admin, true);
    const failedLease = await f.claim();
    expect(failedLease._id).toBe(forced.jobId);
    await f.t.run((ctx) => ctx.db.patch(failedLease._id, { attempts: 3 }));
    expect(
      await f.t.action(api.securityScan.failCodexScanJob, {
        token,
        jobId: failedLease._id,
        leaseToken: failedLease.leaseToken,
        error: "fixture worker failure",
      }),
    ).toMatchObject({ retry: false });
    expect((await f.getDigest())?.scan?.status).toBe("failed");
    expect(await f.admit(false, f.admin, true)).toEqual({ ...forced, reused: true });
    await f.t.run((ctx) => ctx.db.patch(forced.requestId, { expiresAt: 0 }));
    await f.t.mutation(internal.securityScan.pruneExpiredSkillScanRequestsInternal, {
      batchSize: 10,
    });
    expect(await f.t.run((ctx) => ctx.db.get(forced.jobId))).toBeNull();
    expect(await f.t.run((ctx) => ctx.db.get(forced.requestId))).toBeNull();
    expect(await f.admit(false, f.admin, true)).toEqual({ ...forced, reused: true });
    expect((await f.getDigest())?.scan?.status).toBe("failed");
    expect(await f.getDetail()).toBeNull();
  });

  it("promotes queued background scans on manual admission and preserves running leases", async () => {
    const f = await setup();
    f.fetchArchive();
    const admitted = await f.admit(false, f.admin, true);
    await f.t.run((ctx) => ctx.db.patch(admitted.jobId, { nextRunAt: Date.now() + 60_000 }));
    expect(await f.admit()).toEqual({ ...admitted, reused: true });
    const job = await f.t.run((ctx) => ctx.db.get(admitted.jobId));
    expect(job).toMatchObject({ source: "manual", priority: 100, status: "queued" });
    expect(job!.nextRunAt).toBeLessThanOrEqual(Date.now());
    expect(await f.t.run((ctx) => ctx.db.get(admitted.requestId))).toMatchObject({
      requestedJobSource: "manual",
      requestedJobPriority: 100,
    });
    expect(await f.admit(false, f.admin, true)).toEqual({ ...admitted, reused: true });
    const [lease] = await f.t.action(api.securityScan.claimCodexScanJobLeases, {
      token,
      workerId: "priority-worker",
      lane: "priority",
      limit: 1,
    });
    expect(lease?._id).toBe(admitted.jobId);
    await f.finish(lease!, "suspicious");

    const running = await f.admit(true, f.admin, true);
    const sharedLease = await f.claim();
    expect(sharedLease._id).toBe(running.jobId);
    const before = await f.t.run((ctx) => ctx.db.get(running.jobId));
    expect(await f.admit()).toEqual({ ...running, reused: true });
    expect(await f.t.run((ctx) => ctx.db.get(running.jobId))).toEqual(before);
    await f.finish(sharedLease);
    expect((await f.getDigest())?.scan?.status).toBe("clean");
  });

  it("loads pre-upgrade requests and preserves their terminal or missing job outcomes", async () => {
    const f = await setup();
    f.fetchArchive();
    const original = await f.admit();
    await f.t.run(async (ctx) => {
      const digest = await ctx.db.get(f.digest);
      await ctx.db.delete(original.jobId);
      await ctx.db.patch(original.requestId, {
        securityScanJobId: undefined,
        requestedJobSource: undefined,
        requestedJobPriority: undefined,
      });
      await ctx.db.patch(f.digest, { scan: { ...digest!.scan!, jobId: undefined } });
    });
    const legacy = await f.t.mutation(internal.securityScan.finalizeSkillsShMirrorScanInternal, {
      requestId: original.requestId,
    });
    expect(await f.t.run((ctx) => ctx.db.get(legacy.jobId))).toMatchObject({
      source: "manual",
      priority: 100,
    });
    await f.t.run(async (ctx) => {
      await ctx.db.patch(legacy.jobId, { status: "failed", updatedAt: 5 });
      await ctx.db.patch(legacy.requestId, { status: "failed", expiresAt: 0 });
    });
    expect((await f.getDigest())?.scan?.status).toBe("pending");
    await f.t.mutation(internal.securityScan.pruneExpiredSkillScanRequestsInternal, {
      batchSize: 10,
    });
    expect((await f.getDigest())?.scan).toMatchObject({
      status: "failed",
      jobId: legacy.jobId,
      completedAt: 5,
    });
    expect(await f.admit(false, f.admin, true)).toEqual({ ...legacy, reused: true });

    const orphan = await f.admit();
    await f.t.run(async (ctx) => {
      await ctx.db.delete(orphan.jobId);
      await ctx.db.patch(orphan.requestId, { expiresAt: 0 });
    });
    await f.t.mutation(internal.securityScan.pruneExpiredSkillScanRequestsInternal, {
      batchSize: 10,
    });
    expect((await f.getDigest())?.scan).toMatchObject({ status: "failed", jobId: orphan.jobId });

    await f.t.run(async (ctx) => {
      const digest = await ctx.db.get(f.digest);
      await ctx.db.patch(f.digest, {
        scan: { ...digest!.scan!, status: "pending", completedAt: undefined },
      });
    });
    expect(await f.admit(false, f.admin, true)).toEqual({ ...orphan, reused: true });
    expect((await f.getDigest())?.scan?.status).toBe("failed");
    expect(await f.getDetail()).toBeNull();
    const retry = await f.admit();
    expect(retry.jobId).not.toBe(orphan.jobId);
  });

  it("uses the priority stored on a prepared mirror request", async () => {
    const f = await setup();
    f.fetchArchive();
    const admitted = await f.admit(false, f.admin, true);
    await f.t.run(async (ctx) => {
      const digest = await ctx.db.get(f.digest);
      await ctx.db.delete(admitted.jobId);
      await ctx.db.patch(admitted.requestId, {
        securityScanJobId: undefined,
        requestedJobPriority: 17,
      });
      await ctx.db.patch(f.digest, { scan: { ...digest!.scan!, jobId: undefined } });
    });
    const finalized = await f.t.mutation(internal.securityScan.finalizeSkillsShMirrorScanInternal, {
      requestId: admitted.requestId,
    });
    expect(await f.t.run((ctx) => ctx.db.get(finalized.jobId))).toMatchObject({
      source: "backfill",
      priority: 17,
    });
  });

  it("restores the current receipt when an operator recovers a failed mirror worker job", async () => {
    const f = await setup();
    f.fetchArchive();
    const admitted = await f.admit(false, f.admin, true);
    const lease = await f.claim();
    await f.t.run((ctx) => ctx.db.patch(lease._id, { attempts: 3 }));
    await f.t.action(api.securityScan.failCodexScanJob, {
      token,
      jobId: lease._id,
      leaseToken: lease.leaseToken,
      error: "fixture worker failure",
    });
    expect((await f.getDigest())?.scan?.status).toBe("failed");
    const recovery = await f.t.mutation(
      internal.securityScan.requeueFailedSecurityScanJobsInternal,
      {
        failedAfter: 0,
        failedBefore: Date.now() + 60_000,
        dryRun: false,
      },
    );
    expect(recovery).toMatchObject({ matched: 1, requeued: 1 });
    expect((await f.getDigest())?.scan).toMatchObject({ status: "pending", jobId: admitted.jobId });
    expect(await f.getDetail()).toBeNull();
    await f.finish(await f.claim());
    expect((await f.getDigest())?.scan?.status).toBe("clean");
  });

  it("keeps active mirror scan files through expiry and prunes the completed request", async () => {
    const f = await setup();
    f.fetchArchive();
    const admitted = await f.admit(false, f.admin, true);
    const expire = () => f.t.run((ctx) => ctx.db.patch(admitted.requestId, { expiresAt: 0 }));
    const prune = () =>
      f.t.mutation(internal.securityScan.pruneExpiredSkillScanRequestsInternal, { batchSize: 10 });
    await expire();
    expect(await prune()).toMatchObject({ deletedRequests: 0, deferredRequests: 1 });
    const retained = await f.t.run((ctx) => ctx.db.get(admitted.requestId));
    expect(retained?.expiresAt).toBeGreaterThan(Date.now());
    expect(await prune()).toMatchObject({ done: true, deferredRequests: 0 });
    const lease = await f.claim();
    await expire();
    expect(await prune()).toMatchObject({ deletedRequests: 0, deferredRequests: 1 });
    await f.finish(lease);
    await expire();
    expect(await prune()).toMatchObject({ deletedRequests: 1, deletedJobs: 1, deletedFiles: 3 });
    expect(await f.t.run((ctx) => ctx.db.get(admitted.requestId))).toBeNull();
    expect(await f.t.run((ctx) => ctx.db.get(admitted.jobId))).toBeNull();
    expect((await f.getDigest())?.scan?.status).toBe("clean");
  });

  it("prunes superseded queued requests and retains superseded running requests through completion", async () => {
    const f = await setup();
    f.fetchArchive();
    const queued = await f.admit(false, f.admin, true);
    const expire = (requestId: Id<"skillScanRequests">) =>
      f.t.run((ctx) => ctx.db.patch(requestId, { expiresAt: 0 }));
    const prune = () =>
      f.t.mutation(internal.securityScan.pruneExpiredSkillScanRequestsInternal, { batchSize: 10 });
    const supersede = () =>
      f.t.run((ctx) => ctx.db.patch(f.digest, { githubCommit: "b".repeat(40), scan: undefined }));
    await supersede();
    await f.t.run((ctx) => ctx.db.patch(f.digest, { githubCommit: commit }));
    const current = await f.admit(false, f.admin, true);
    await expire(queued.requestId);
    expect(await prune()).toMatchObject({ deletedRequests: 1, deletedJobs: 1, deletedFiles: 3 });
    expect(await f.t.run((ctx) => ctx.db.get(queued.jobId))).toBeNull();
    expect((await f.getDigest())?.scan).toMatchObject({
      status: "pending",
      requestId: current.requestId,
      jobId: current.jobId,
    });

    const lease = await f.claim();
    expect(lease._id).toBe(current.jobId);
    await supersede();
    await expire(current.requestId);
    expect(await prune()).toMatchObject({ deletedRequests: 0, deferredRequests: 1 });
    expect(await f.t.run((ctx) => ctx.db.get(current.jobId))).toMatchObject({
      status: "running",
      leaseToken: lease.leaseToken,
    });
    await f.finish(lease);
    expect(await f.t.run((ctx) => ctx.db.get(current.requestId))).toMatchObject({
      status: "succeeded",
      writtenBack: false,
    });
    await expire(current.requestId);
    expect(await prune()).toMatchObject({ deletedRequests: 1, deletedJobs: 1, deletedFiles: 3 });
    expect((await f.getDigest())?.scan).toBeUndefined();
  });

  it("does not publish incomplete, adverse, or superseded results", async () => {
    const f = await setup();
    f.fetchArchive();
    await f.admit();
    await f.finish(await f.claim(), "clean", "partial");
    expect((await f.getDigest())?.scan?.status).toBe("failed");
    expect(await f.getDetail()).toBeNull();
    await f.admit();
    await f.finish(await f.claim(), "clean", null);
    expect((await f.getDigest())?.scan?.status).toBe("failed");
    expect(await f.getDetail()).toBeNull();
    await f.admit();
    await f.finish(await f.claim(), "suspicious");
    expect((await f.getDigest())?.scan?.status).toBe("suspicious");
    expect(await f.getDetail()).toBeNull();
    await f.admit();
    const lease = await f.claim();
    await f.t.run((ctx) =>
      ctx.db.patch(f.digest, {
        githubCommit: "b".repeat(40),
        publicVisible: true,
        installable: true,
      }),
    );
    await f.finish(lease);
    expect(await f.getDetail()).toBeNull();
    expect((await f.getDigest())?.scan?.status).toBe("pending");
  });

  it.each([
    { components: { skillSpector: "suspicious" }, expected: "suspicious" },
    { components: { skillSpector: "malicious" }, expected: "malicious" },
    { components: { aig: "suspicious" }, expected: "suspicious" },
    { components: { aig: "malicious" }, expected: "malicious" },
    { components: { verdict: "suspicious" }, expected: "suspicious" },
    { components: { verdict: "unknown" }, expected: "failed" },
  ])(
    "withholds a clean judge status when component results disagree ($components)",
    async ({ components, expected }) => {
      const f = await setup();
      f.fetchArchive();
      await f.admit();
      await f.finish(await f.claim(), "clean", "completed", components);
      const digest = await f.getDigest();
      expect(digest).toMatchObject({
        scan: { status: expected, checks: { skillSpectorInspection: "completed" } },
        publicVisible: false,
        installable: false,
      });
      expect(await f.getDetail()).toBeNull();
      expect(buildUnclaimedSkillsShInstallResolution(digest!)).toBeNull();
    },
  );

  it("upgrades exact legacy reports and keeps component disagreements hidden", async () => {
    const f = await setup();
    f.fetchArchive();
    const admitted = await f.admit();
    await f.finish(await f.claim(), "clean", "completed", { skillSpector: "suspicious" });
    const saved = (await f.getDigest())!;
    await f.t.run((ctx) =>
      ctx.db.patch(f.digest, {
        scan: { ...saved.scan!, status: "clean", checks: undefined },
        publicVisible: true,
        installable: true,
      }),
    );
    expect(await f.getDetail()).toBeNull();
    const legacy = (await f.getDigest())!;
    expect(buildUnclaimedSkillsShInstallResolution(legacy)).toBeNull();
    const entry = {
      digestId: f.digest,
      externalId,
      commit,
      sourceContentHash: legacy.sourceContentHash!,
      githubContentHash: legacy.scan!.githubContentHash,
      requestId: admitted.requestId,
      jobId: admitted.jobId,
    };
    const args = {
      actorUserId: f.admin,
      confirm: "refresh-skills-sh-github-publication-local",
      entries: [entry],
    };
    const refresh = internal.maintenance.refreshSkillsShMirrorGithubPublicationInternal;
    await pausePublication(f);
    expect(await f.t.mutation(refresh, args)).toMatchObject({
      dryRun: true,
      changed: [{ digestId: f.digest, status: "suspicious", eligible: false }],
    });
    expect((await f.getDigest())?.scan?.checks).toBeUndefined();
    await f.t.run((ctx) => ctx.db.patch(admitted.requestId, { writtenBack: false }));
    expect(await f.t.mutation(refresh, args)).toMatchObject({
      changed: [],
      rejected: [{ digestId: f.digest, reason: "scan-report-unavailable" }],
    });
    expect(
      await f.t.mutation(refresh, {
        ...args,
        dryRun: false,
        entries: [{ ...entry, review: { state: "hold", reason: "source review" } }],
      }),
    ).toMatchObject({ changed: [{ digestId: f.digest, eligible: false }], rejected: [] });
    expect(await f.getDigest()).toMatchObject({
      securityHold: "manual-review",
      publicVisible: false,
    });
    await f.t.run((ctx) => ctx.db.patch(admitted.requestId, { writtenBack: true }));
    expect(await f.t.mutation(refresh, { ...args, dryRun: false })).toMatchObject({
      dryRun: false,
      changed: [{ digestId: f.digest, status: "suspicious", eligible: false }],
    });
    expect(await f.getDigest()).toMatchObject({
      scan: {
        status: "suspicious",
        checks: {
          clawscan: "clean",
          aig: "clean",
          skillSpector: "suspicious",
          skillSpectorInspection: "completed",
        },
      },
      publicVisible: false,
      installable: false,
    });
    expect(await f.t.mutation(refresh, { ...args, dryRun: false })).toMatchObject({
      changed: [],
      unchanged: [f.digest],
    });
    expect(await f.admit(false, f.admin, true)).toEqual({ ...admitted, reused: true });
  });

  it("reuses a legacy clean receipt only with its written-back reports", async () => {
    const f = await setup();
    f.fetchArchive();
    const admitted = await f.admit();
    await f.finish(await f.claim());
    const saved = (await f.getDigest())!;
    const legacyScan = { ...saved.scan!, checks: undefined };
    await f.t.run((ctx) => ctx.db.patch(f.digest, { scan: legacyScan }));
    expect(await f.getDetail()).toBeNull();
    expect(await f.admit()).toEqual({ ...admitted, reused: true });
    expect(await f.getDetail()).toMatchObject({ kind: "external" });
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.digest, { scan: legacyScan });
      await ctx.db.patch(admitted.requestId, { writtenBack: false });
    });
    const replacement = await f.admit(false, f.admin, true);
    expect(replacement.reused).toBe(false);
    expect(replacement.requestId).not.toBe(admitted.requestId);
    expect(await f.getDetail()).toBeNull();
  });

  it("holds review sources across rescans and limits approvals to the exact clean receipt", async () => {
    const f = await setup();
    f.fetchArchive();
    const admitted = await f.admit();
    await f.finish(await f.claim());
    const saved = (await f.getDigest())!;
    const entry = {
      digestId: f.digest,
      externalId,
      commit,
      sourceContentHash: saved.sourceContentHash!,
      githubContentHash: saved.scan!.githubContentHash,
      requestId: admitted.requestId,
      jobId: admitted.jobId,
    };
    const refresh = internal.maintenance.refreshSkillsShMirrorGithubPublicationInternal;
    const args = { actorUserId: f.admin, confirm: "refresh-skills-sh-github-publication-local" };
    const review = (state: "hold" | "approve", reason = "reviewed source", dryRun = false) =>
      f.t.mutation(refresh, {
        ...args,
        dryRun,
        entries: [{ ...entry, review: { state, reason } }],
      });
    await pausePublication(f);
    expect(await review("approve")).toMatchObject({
      rejected: [{ digestId: f.digest, reason: "review-requires-held-clean-scan" }],
    });
    expect(await review("hold", " ")).toMatchObject({
      rejected: [{ digestId: f.digest, reason: "review-reason-required" }],
    });
    expect(await review("hold", "mutable secondary tool", true)).toMatchObject({
      changed: [{ digestId: f.digest, eligible: false }],
    });
    expect((await f.getDigest())?.securityHold).toBeUndefined();
    await review("hold", "mutable secondary tool");
    expect(await f.getDigest()).toMatchObject({
      securityHold: "manual-review",
      publicVisible: false,
      installable: false,
    });
    expect(await review("approve")).toMatchObject({
      changed: [{ digestId: f.digest, eligible: true }],
    });
    expect(await f.getDigest()).toMatchObject({
      securityHold: "manual-review",
      reviewedScan: { requestId: admitted.requestId },
      publicVisible: true,
      installable: true,
    });
    const replacement = await f.admit(true);
    await f.finish(await f.claim(), "clean", "completed", { skillSpector: "suspicious" });
    expect(await f.getDigest()).toMatchObject({
      securityHold: "manual-review",
      scan: { requestId: replacement.requestId, status: "suspicious" },
      publicVisible: false,
      installable: false,
    });
    expect(await review("approve")).toMatchObject({
      rejected: [{ digestId: f.digest, reason: "pin-or-receipt-changed" }],
    });
    const replacementEntry = {
      ...entry,
      requestId: replacement.requestId,
      jobId: replacement.jobId,
    };
    expect(
      await f.t.mutation(refresh, {
        ...args,
        entries: [{ ...replacementEntry, review: { state: "approve", reason: "reviewed" } }],
      }),
    ).toMatchObject({
      rejected: [{ digestId: f.digest, reason: "review-requires-held-clean-scan" }],
    });
    const clean = await f.admit(true);
    await f.finish(await f.claim());
    expect(await f.getDigest()).toMatchObject({
      scan: { requestId: clean.requestId, status: "clean" },
      publicVisible: false,
      installable: false,
    });
    await f.t.run((ctx) => ctx.db.patch(f.digest, { securityHold: "leaderboardcoup" }));
    expect(
      await f.t.mutation(refresh, {
        ...args,
        entries: [
          {
            ...entry,
            requestId: clean.requestId,
            jobId: clean.jobId,
            review: { state: "approve", reason: "reviewed" },
          },
        ],
      }),
    ).toMatchObject({ rejected: [{ digestId: f.digest, reason: "pin-or-receipt-changed" }] });
  });

  it("can hold an exact source before the mirror has a pin or a scan", async () => {
    const f = await setup();
    await pausePublication(f);
    await f.t.run((ctx) =>
      ctx.db.patch(f.digest, {
        githubCommit: undefined,
        sourceContentHash: undefined,
      }),
    );
    const entry = {
      digestId: f.digest,
      externalId,
      repo: "patrick-erichsen/skills",
      path: "skills/html",
      commit: null,
      sourceContentHash: null,
      review: { state: "hold" as const, reason: "source review" },
    };
    const args = { actorUserId: f.admin, confirm: "refresh-skills-sh-github-publication-local" };
    const refresh = internal.maintenance.refreshSkillsShMirrorGithubPublicationInternal;
    for (const changed of [{ repo: "other/repo" }, { path: "skills/other" }, { commit }]) {
      expect(
        await f.t.mutation(refresh, { ...args, entries: [{ ...entry, ...changed }] }),
      ).toMatchObject({
        rejected: [{ digestId: f.digest, reason: "pin-or-receipt-changed" }],
      });
    }
    const preview = await f.t.mutation(refresh, { ...args, entries: [entry] });
    expect(preview).toMatchObject({
      changed: [{ digestId: f.digest, status: "unscanned", eligible: false }],
    });
    expect((await f.getDigest())?.securityHold).toBeUndefined();
    expect(await f.t.mutation(refresh, { ...args, entries: [entry], dryRun: false })).toMatchObject(
      { changed: preview.changed },
    );
    expect(await f.getDigest()).toMatchObject({
      securityHold: "manual-review",
      publicVisible: false,
      installable: false,
    });
    expect(await f.t.mutation(refresh, { ...args, entries: [entry] })).toMatchObject({
      unchanged: [f.digest],
    });
    await f.t.run((ctx) => ctx.db.patch(f.digest, { securityHold: "leaderboardcoup" }));
    expect(await f.t.mutation(refresh, { ...args, entries: [entry], dryRun: false })).toMatchObject(
      {
        rejected: [{ digestId: f.digest, reason: "pin-or-receipt-changed" }],
      },
    );
  });

  it("holds a pending alias and renews review after promotion and a new observed pin", async () => {
    const f = await setup();
    f.fetchArchive();
    const first = await f.admit();
    const digest = (await f.getDigest())!;
    const hash = digest.scan!.githubContentHash;
    const source = await f.t.mutation(internal.devSeed.seedGitHubBackedSkillSourceMutation, {
      repo: "patrick-erichsen/skills",
      defaultBranch: "main",
      ownerUserId: f.admin,
      skills: [
        {
          slug: "reviewed-native",
          displayName: "Reviewed native",
          githubPath: "skills/html",
          githubCurrentCommit: commit,
          githubCurrentContentHash: hash,
          githubScanStatus: "clean",
        },
      ],
    });
    const skillId = await f.t.run(async (ctx) => {
      const skill = await ctx.db
        .query("skills")
        .withIndex("by_slug", (q) => q.eq("slug", "reviewed-native"))
        .unique();
      if (!skill) throw new Error("Missing native skill");
      const requestId = await ctx.db.insert("skillScanRequests", {
        actorUserId: f.admin,
        sourceKind: "upload",
        status: "succeeded",
        update: false,
        writtenBack: true,
        sha256hash: hash,
        files: [],
        expiresAt: 100000,
        createdAt: 1,
        updatedAt: 1,
      });
      await ctx.db.insert("githubSkillScans", {
        skillId: skill._id,
        githubSourceId: source.sourceId,
        contentHash: hash,
        commit,
        path: "skills/html",
        status: "clean",
        skillScanRequestId: requestId,
        completedAt: 1,
        createdAt: 1,
        updatedAt: 1,
      });
      return skill._id;
    });
    await pausePublication(f);
    const refresh = internal.maintenance.refreshSkillsShMirrorGithubPublicationInternal;
    const args = {
      actorUserId: f.admin,
      confirm: "refresh-skills-sh-github-publication-local",
      dryRun: false,
    };
    const entry = {
      digestId: f.digest,
      externalId,
      commit,
      sourceContentHash: digest.sourceContentHash!,
      githubContentHash: hash,
      requestId: first.requestId,
      jobId: first.jobId,
    };
    const approve = { state: "approve" as const, reason: "reviewed exact source" };
    await expect(f.getDetail()).resolves.toMatchObject({ kind: "redirect" });
    expect(
      await f.t.mutation(refresh, {
        ...args,
        entries: [{ ...entry, review: { state: "hold", reason: "source review" } }],
      }),
    ).toMatchObject({
      changed: [{ digestId: f.digest, status: "pending", eligible: false }],
    });
    await expect(f.getDetail()).resolves.toBeNull();
    await f.finish(await f.claim());
    expect(
      await f.t.mutation(refresh, { ...args, entries: [{ ...entry, review: approve }] }),
    ).toMatchObject({
      changed: [{ digestId: f.digest, eligible: true }],
    });
    await expect(f.getDetail()).resolves.toMatchObject({ kind: "redirect" });
    const nextCommit = "b".repeat(40);
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.digest, {
        claimStatus: "promoted",
        active: false,
        publicVisible: false,
        installable: false,
      });
      await ctx.db.patch(skillId, { githubCurrentCommit: nextCommit });
    });
    await expect(f.getDetail()).resolves.toBeNull();
    await f.t.run((ctx) =>
      ctx.db.patch(f.digest, {
        githubCommit: nextCommit,
        scan: undefined,
        versionGithubIdentity: getSkillsShMirrorGithubVersion({
          ...digest,
          githubCommit: nextCommit,
        }),
      }),
    );
    f.fetchArchive({}, nextCommit);
    const next = await f.admit();
    await f.finish(await f.claim());
    await expect(f.getDetail()).resolves.toBeNull();
    expect(
      await f.t.mutation(refresh, {
        ...args,
        entries: [
          {
            ...entry,
            commit: nextCommit,
            requestId: next.requestId,
            jobId: next.jobId,
            review: approve,
          },
        ],
      }),
    ).toMatchObject({
      changed: [{ digestId: f.digest, status: "clean", eligible: false }],
    });
    expect(await f.getDigest()).toMatchObject({
      claimStatus: "promoted",
      active: false,
      publicVisible: false,
      installable: false,
      reviewedScan: { requestId: next.requestId },
    });
    await expect(f.getDetail()).resolves.toMatchObject({ kind: "redirect" });
  });

  it("approves a corrected scan for a failed claim and a rescan during its hidden retry", async () => {
    const f = await setup();
    f.fetchArchive();
    await f.admit();
    await f.finish(await f.claim());
    const initial = (await f.getDigest())!;
    const source = await f.t.mutation(internal.devSeed.seedGitHubBackedSkillSourceMutation, {
      repo: "patrick-erichsen/skills",
      ownerUserId: f.admin,
      skills: [
        {
          slug: "retry-native",
          displayName: "Retry native",
          githubPath: "skills/html",
          githubCurrentCommit: commit,
          githubCurrentContentHash: initial.scan!.githubContentHash,
          githubScanStatus: "pending",
        },
      ],
    });
    const begin = (githubCommit: string, githubContentHash: string) =>
      f.t.run((ctx) =>
        beginSkillsShClaimHandler(ctx as never, {
          externalId,
          ownerPublisherId: source.ownerPublisherId,
          githubSourceId: source.sourceId,
          githubPath: "skills/html",
          githubCommit,
          githubContentHash,
        }),
      );
    const first = await begin(commit, initial.scan!.githubContentHash);
    await pausePublication(f);
    await f.t.mutation(internal.skillsShClaims.applyTestVerdictInternal, {
      externalId,
      phase: "first-claim",
      verdict: "fail",
      confirm: "fail-skills-sh-test-claim",
    });
    const nextCommit = "b".repeat(40);
    const sourceContentHash = "b".repeat(64);
    await f.t.run((ctx) =>
      ctx.db.patch(f.digest, {
        githubCommit: nextCommit,
        sourceContentHash,
        scan: undefined,
      }),
    );
    const refresh = internal.maintenance.refreshSkillsShMirrorGithubPublicationInternal;
    const args = {
      actorUserId: f.admin,
      confirm: "refresh-skills-sh-github-publication-local",
      dryRun: false,
    };
    const pin = { digestId: f.digest, externalId, commit: nextCommit, sourceContentHash };
    const hold = { state: "hold" as const, reason: "review corrected claim" };
    const approve = { state: "approve" as const, reason: "reviewed exact scan" };
    expect(
      await f.t.mutation(refresh, {
        ...args,
        entries: [{ ...pin, repo: "patrick-erichsen/skills", path: "skills/html", review: hold }],
      }),
    ).toMatchObject({ changed: [{ status: "unscanned", eligible: false }] });
    f.fetchArchive({ "skills/html/correction.txt": encode("corrected") }, nextCommit);
    const corrected = await f.admit();
    await f.finish(await f.claim());
    const githubContentHash = (await f.getDigest())!.scan!.githubContentHash;
    await f.t.run((ctx) =>
      ctx.db.patch(first.skillId, {
        githubCurrentCommit: nextCommit,
        githubCurrentContentHash: githubContentHash,
        githubScanStatus: "pending",
        moderationStatus: "active",
        moderationReason: "pending.scan",
      }),
    );
    const retry = () => begin(nextCommit, githubContentHash);
    await expect(retry()).rejects.toThrow("Exact skills.sh claim source no longer matches");
    const entry = {
      ...pin,
      githubContentHash,
      requestId: corrected.requestId,
      jobId: corrected.jobId,
    };
    expect(
      await f.t.mutation(refresh, { ...args, entries: [{ ...entry, review: approve }] }),
    ).toMatchObject({ changed: [{ status: "clean", eligible: false }] });
    expect(await f.getDigest()).toMatchObject({
      claimStatus: "failed",
      active: false,
      publicVisible: false,
      installable: false,
    });
    await expect(retry()).resolves.toMatchObject({ attempt: 2, phase: "first-claim" });
    expect(
      await f.t.mutation(refresh, { ...args, entries: [{ ...entry, review: hold }] }),
    ).toMatchObject({ changed: [{ eligible: false }] });
    const rescan = await f.admit(true);
    await f.finish(await f.claim());
    await expect(retry()).rejects.toThrow("Exact skills.sh claim source no longer matches");
    expect(
      await f.t.mutation(refresh, {
        ...args,
        entries: [{ ...entry, requestId: rescan.requestId, jobId: rescan.jobId, review: approve }],
      }),
    ).toMatchObject({ changed: [{ status: "clean", eligible: false }] });
    await expect(retry()).resolves.toMatchObject({ attempt: 2, phase: "first-claim" });
    expect(await f.getDigest()).toMatchObject({
      claimStatus: "pending",
      claimAttempt: 2,
      active: false,
      publicVisible: false,
      installable: false,
    });
  });

  it("rejects archive members that collide on a portable filesystem", async () => {
    const f = await setup();
    f.fetchArchive({ "skills/html/Scripts/another": encode("case alias") });
    await expect(f.admit()).rejects.toThrow("conflicting install paths");
    expect(await f.t.run((ctx) => ctx.db.query("securityScanJobs").collect())).toEqual([]);
  });

  it("rejects portable device names and metadata that exceeds worker hydration limits before preparing any request", async () => {
    const f = await setup();
    for (const name of ["CONIN$", "CONOUT$.log", "aux/COM²", "x/LPT³.txt"]) {
      f.fetchArchive({ [`skills/html/${name}`]: encode("device") });
      await expect(f.admit()).rejects.toThrow("unsafe install path");
    }
    f.fetchArchive(
      Object.fromEntries(
        Array.from({ length: 8_192 }, (_, index) => [
          `skills/html/assets/${index}`,
          Uint8Array.of(1),
        ]),
      ),
    );
    await expect(f.admit()).rejects.toThrow("hydration limit");
    expect(await f.t.run((ctx) => ctx.db.query("skillScanRequests").collect())).toEqual([]);
  }, 30_000);

  it("links uploads to a durable request in worker-sized chunks and rejects incomplete or superseded preparation", async () => {
    const f = await setup();
    f.fetchArchive(
      Object.fromEntries(
        Array.from({ length: 110 }, (_, index) => [
          `skills/html/assets/${index}`,
          Uint8Array.of(index),
        ]),
      ),
    );
    const admitted = await f.admit();
    const chunks = await f.t.run((ctx) =>
      ctx.db
        .query("skillScanRequestFileChunks")
        .withIndex("by_skill_scan_request_id_and_chunk_index", (q) =>
          q.eq("skillScanRequestId", admitted.requestId),
        )
        .collect(),
    );
    expect(chunks.map((chunk) => chunk.files.length)).toEqual([100, 13]);
    await f.finish(await f.claim());
    const previous = (await f.getDigest())!.scan!;
    const args = {
      actorUserId: f.admin,
      digestId: f.digest,
      repo: previous.repo,
      path: previous.path,
      commit,
      sourceContentHash: previous.sourceContentHash,
      githubContentHash: previous.githubContentHash,
      markdownPath: previous.markdownPath,
      markdownSha256: previous.markdownSha256,
      markdown,
      markdownBytes: encode(markdown).byteLength,
      truncated: false,
      displayName: previous.displayName,
      summary: previous.summary,
      fileCount: 113,
      force: true,
    };
    const staged = await f.t.mutation(
      internal.securityScan.prepareSkillsShMirrorScanInternal,
      args,
    );
    expect((await f.getDigest())?.scan).toMatchObject({
      requestId: staged.requestId,
      status: "pending",
    });
    expect((await f.getDigest())?.scan?.jobId).toBeUndefined();
    expect(await f.getDetail()).toBeNull();
    await expect(
      f.t.mutation(internal.securityScan.finalizeSkillsShMirrorScanInternal, {
        requestId: staged.requestId,
      }),
    ).rejects.toThrow("manifest is incomplete");
    const next = await f.t.mutation(internal.securityScan.prepareSkillsShMirrorScanInternal, args);
    await expect(
      f.t.mutation(internal.securityScan.appendGitHubSkillScanRequestFilesInternal, {
        requestId: staged.requestId,
        chunkIndex: 0,
        files: chunks[0]!.files,
      }),
    ).rejects.toThrow("no longer current");
    await f.t.mutation(internal.securityScan.appendGitHubSkillScanRequestFilesInternal, {
      requestId: next.requestId,
      chunkIndex: 0,
      files: chunks[0]!.files,
    });
    await expect(
      f.t.mutation(internal.securityScan.finalizeSkillsShMirrorScanInternal, {
        requestId: next.requestId,
      }),
    ).rejects.toThrow("does not match the pinned Git tree");
    await f.t.mutation(internal.securityScan.abortSkillsShMirrorScanPreparationInternal, {
      requestId: next.requestId,
    });
    expect((await f.getDigest())?.scan?.status).toBe("failed");
    expect(await f.getDetail()).toBeNull();
  });
});
