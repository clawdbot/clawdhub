import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createActiveSkillSeedDefaults } from "../src/__tests__/helpers/activeSkillSeed";
import { createTableStore, type TestDbRow as Row } from "../src/__tests__/helpers/convexDb";
import { getTestHandler } from "../src/__tests__/helpers/convexHandler";
import { chainEq } from "../src/__tests__/helpers/convexQuery";

vi.mock("./lib/access", () => ({
  requireUser: vi.fn(),
}));

vi.mock("./lib/publishers", async () => {
  const actual = await vi.importActual<typeof import("./lib/publishers")>("./lib/publishers");
  return {
    ...actual,
    requirePublisherRole: vi.fn(),
  };
});

const { requireUser } = await import("./lib/access");
const { requirePublisherRole } = await import("./lib/publishers");
const {
  cleanupDeletedSourceScansHandler,
  deleteForPublisherHandler,
  getSkillsShAliasTargetInternal,
  listForManageableOfficialPublishers,
} = await import("./githubSkillSources");
const { buildSkillInstallResolution } = await import("./lib/installResolver");

beforeEach(() => {
  vi.stubEnv("CONVEX_DEPLOYMENT", "local:clawhub");
  vi.stubEnv("CLAWHUB_GITHUB_SKILL_SYNC_ROLLOUT_MODE", "test");
});

afterEach(() => {
  vi.unstubAllEnvs();
});
const listForManageableOfficialPublishersHandler = getTestHandler<
  Record<string, never>,
  Array<{
    _id: string;
    repo: string;
    ownerPublisher: { handle: string } | null;
  }>
>(listForManageableOfficialPublishers);

const getSkillsShAliasTargetHandler = getTestHandler<
  { repo: string; path: string },
  { canonicalRef: string; canonicalRoute: string } | null
>(getSkillsShAliasTargetInternal);

function matches(doc: Row, constraints: Record<string, unknown>) {
  return Object.entries(constraints).every(([key, value]) => doc[key] === value);
}

function createDb(initial: Record<string, Row[]> = {}) {
  const { tables, list, get, patch, delete: deleteRow } = createTableStore(initial);

  const db = {
    get,
    patch,
    insert: async (table: string, doc: Record<string, unknown>) => {
      const id = `${table}:${list(table).length + 1}`;
      list(table).push({ _id: id, ...doc });
      return id;
    },
    delete: deleteRow,
    query: (table: string) => ({
      withIndex: (_indexName: string, build: (q: ReturnType<typeof chainEq>) => unknown) => {
        const constraints: Record<string, unknown> = {};
        build(chainEq(constraints));
        const matched = () => list(table).filter((row) => matches(row, constraints));
        return {
          collect: async () => matched(),
          take: async (limit: number) => matched().slice(0, limit),
          unique: async () => matched()[0] ?? null,
        };
      },
    }),
  };

  return { db, tables };
}

describe("githubSkillSources.getSkillsShAliasTargetInternal", () => {
  it("returns one public scan-complete GitHub skill at the exact repository path", async () => {
    const { db } = createDb(makeSkillsShAliasRows([makeAliasSkill("skills:html")]));

    await expect(
      getSkillsShAliasTargetHandler(
        { db },
        { repo: " Patrick-Erichsen/Skills ", path: "/skills/html/" },
      ),
    ).resolves.toMatchObject({
      canonicalRef: "@openclaw/html",
      canonicalRoute: "/openclaw/skills/html",
      source: { repo: "patrick-erichsen/skills" },
      skill: { slug: "html", installKind: "github", githubPath: "skills/html" },
      publisher: { handle: "openclaw", displayName: "OpenClaw" },
    });
  });

  it("fails closed for ambiguous path matches or an oversized repository", async () => {
    const ambiguous = createDb(
      makeSkillsShAliasRows([makeAliasSkill("skills:html-1"), makeAliasSkill("skills:html-2")]),
    );
    await expect(
      getSkillsShAliasTargetHandler(ambiguous, {
        repo: "patrick-erichsen/skills",
        path: "skills/html",
      }),
    ).resolves.toBeNull();

    const oversized = createDb(
      makeSkillsShAliasRows(
        Array.from({ length: 501 }, (_, index) =>
          makeAliasSkill(`skills:row-${index}`, `skills/row-${index}`),
        ),
      ),
    );
    await expect(
      getSkillsShAliasTargetHandler(oversized, {
        repo: "patrick-erichsen/skills",
        path: "skills/row-0",
      }),
    ).resolves.toBeNull();
  });

  it("requires one durable clean scan for the current source, folder and tree", async () => {
    const args = { repo: "patrick-erichsen/skills", path: "skills/html" };
    for (const patch of [
      { githubSourceId: "githubSkillSources:other" },
      { path: "skills/other" },
      { contentHash: "d".repeat(64) },
      { status: "suspicious" },
      { completedAt: undefined },
      { skillScanRequestId: undefined },
    ]) {
      const rows = makeSkillsShAliasRows([makeAliasSkill("skills:html")]);
      Object.assign(rows.githubSkillScans[0]!, patch);
      await expect(getSkillsShAliasTargetHandler(createDb(rows), args)).resolves.toBeNull();
    }
    const rows = makeSkillsShAliasRows([makeAliasSkill("skills:html")]);
    const scan = rows.githubSkillScans[0]!;
    rows.githubSkillScans = [];
    await expect(getSkillsShAliasTargetHandler(createDb(rows), args)).resolves.toBeNull();
    rows.githubSkillScans = [scan, { ...scan, _id: "githubSkillScans:duplicate" }];
    await expect(getSkillsShAliasTargetHandler(createDb(rows), args)).resolves.toBeNull();
  });

  it("preserves a clean alias across a commit-only refresh and a promoted pointer move", async () => {
    const args = { repo: "patrick-erichsen/skills", path: "skills/html" };
    const skill = makeAliasSkill("skills:html");
    const rows = makeSkillsShAliasRows([skill]);
    const scan = rows.githubSkillScans[0]!;
    scan.commit = "2".repeat(40);
    await expect(getSkillsShAliasTargetHandler(createDb(rows), args)).resolves.toMatchObject({
      canonicalRef: "@openclaw/html",
    });

    const candidateId = "githubSkillCandidates:current";
    skill.githubCurrentCandidateId = candidateId;
    scan.path = "skills/old-html";
    const candidate = {
      _id: candidateId,
      skillId: skill._id,
      githubSourceId: skill.githubSourceId,
      githubRepo: args.repo,
      githubPath: args.path,
      githubCommit: skill.githubCurrentCommit,
      githubContentHash: skill.githubCurrentContentHash,
      lifecycleStatus: "promoted",
      scanStatus: "clean",
      verdictSourceScanId: scan._id,
    };
    const moved = { ...rows, githubSkillCandidates: [candidate] };
    await expect(getSkillsShAliasTargetHandler(createDb(moved), args)).resolves.toMatchObject({
      canonicalRef: "@openclaw/html",
    });
    for (const patch of [
      { githubPath: "wrong" },
      { githubCommit: "3".repeat(40) },
      { githubContentHash: "0".repeat(64) },
      { lifecycleStatus: "pending" },
      { verdictSourceScanId: "githubSkillScans:other" },
    ]) {
      await expect(
        getSkillsShAliasTargetHandler(
          createDb({ ...rows, githubSkillCandidates: [{ ...candidate, ...patch }] }),
          args,
        ),
      ).resolves.toBeNull();
    }
  });

  it("marks deterministic Test claim evidence and rejects it outside the fixture policy", async () => {
    const rows = makeSkillsShAliasRows([makeAliasSkill("skills:html")]);
    Object.assign(rows.githubSkillScans[0]!, {
      runId: "skills-sh-test-claim:patrick-erichsen/skills/html:1",
      skillScanRequestId: undefined,
    });
    const args = { repo: "patrick-erichsen/skills", path: "skills/html" };
    vi.stubEnv("CLAWHUB_ENV", "local");
    vi.stubEnv("CLAWHUB_SKILLS_SH_ROLLOUT_MODE", "test");
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
    await expect(getSkillsShAliasTargetHandler(createDb(rows), args)).resolves.toMatchObject({
      clawhubScan: { checkedAt: 1, simulated: true },
    });
    vi.stubEnv("CONVEX_DEPLOYMENT", "prod:wry-manatee-359");
    vi.stubEnv("CLAWHUB_ENV", "production");
    await expect(getSkillsShAliasTargetHandler(createDb(rows), args)).resolves.toBeNull();
  });
});

function makeSkillsShAliasRows(skills: Row[]) {
  return {
    githubSkillSources: [
      {
        _id: "githubSkillSources:patrick",
        repo: "patrick-erichsen/skills",
        defaultBranch: "main",
      },
    ],
    skills,
    githubSkillScans: skills.map((skill, index) => ({
      _id: `githubSkillScans:alias-${index}`,
      skillId: skill._id,
      githubSourceId: skill.githubSourceId,
      contentHash: skill.githubCurrentContentHash,
      commit: skill.githubCurrentCommit,
      path: skill.githubPath,
      status: "clean",
      skillScanRequestId: `skillScanRequests:alias-${index}`,
      completedAt: 1,
    })),
    publishers: [
      {
        _id: "publishers:openclaw",
        _creationTime: 1,
        kind: "org",
        handle: "openclaw",
        displayName: "OpenClaw",
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
}

function makeAliasSkill(id: string, githubPath = "skills/html"): Row {
  return {
    ...createActiveSkillSeedDefaults(),
    _id: id,
    _creationTime: 1,
    slug: "html",
    displayName: "HTML Artifact Chooser",
    ownerUserId: "users:owner",
    ownerPublisherId: "publishers:openclaw",
    githubSourceId: "githubSkillSources:patrick",
    installKind: "github",
    githubPath,
    githubCurrentCommit: "1".repeat(40),
    githubCurrentContentHash: "c".repeat(64),
    githubCurrentStatus: "present",
    githubScanStatus: "clean",
    stats: {},
  };
}

describe("githubSkillSources.deleteForPublisherHandler", () => {
  beforeEach(() => {
    vi.mocked(requireUser).mockResolvedValue({
      userId: "users:owner",
    } as never);
    vi.mocked(requirePublisherRole).mockResolvedValue(undefined as never);
  });

  it("rejects generic source removal without writes when rollout is off", async () => {
    vi.stubEnv("CLAWHUB_GITHUB_SKILL_SYNC_ROLLOUT_MODE", "off");
    const { db, tables } = createDb({
      githubSkillSources: [
        {
          _id: "githubSkillSources:generic",
          repo: "openclaw/agent-skills",
          ownerPublisherId: "publishers:openclaw",
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    });
    const scheduler = { runAfter: vi.fn(async () => undefined) };

    await expect(
      deleteForPublisherHandler({ db, scheduler } as never, {
        ownerPublisherId: "publishers:openclaw" as never,
        sourceId: "githubSkillSources:generic" as never,
      }),
    ).rejects.toThrow(/rollout is disabled/i);

    expect(tables.githubSkillSources).toHaveLength(1);
    expect(scheduler.runAfter).not.toHaveBeenCalled();
  });

  it("disconnects a source and removes only GitHub-backed skills from that source", async () => {
    const { db, tables } = createDb({
      githubSkillSources: [
        {
          _id: "githubSkillSources:matt",
          repo: "mattpocock/skills",
          ownerPublisherId: "publishers:openclaw",
          createdAt: 1,
          updatedAt: 123,
        },
      ],
      githubSkillContents: [
        {
          _id: "githubSkillContents:one",
          skillId: "skills:github",
          githubSourceId: "githubSkillSources:matt",
        },
      ],
      githubSkillScans: [
        {
          _id: "githubSkillScans:matt",
          skillId: "skills:github",
          githubSourceId: "githubSkillSources:matt",
          contentHash: "hash-source-backed",
        },
        {
          _id: "githubSkillScans:other",
          skillId: "skills:other-source",
          githubSourceId: "githubSkillSources:other",
          contentHash: "hash-other-source",
        },
      ],
      githubSkillCandidates: [
        {
          _id: "githubSkillCandidates:hosted",
          skillId: "skills:hosted-candidate",
          githubSourceId: "githubSkillSources:matt",
          githubPath: "skills/hosted-candidate",
          githubCommit: "c".repeat(40),
          githubContentHash: "hash-hosted-candidate",
          scanStatus: "failed",
          lifecycleStatus: "failed",
          failedAt: 100,
        },
      ],
      skills: [
        {
          ...createActiveSkillSeedDefaults(),
          _id: "skills:github",
          slug: "source-backed",
          displayName: "Source Backed",
          installKind: "github",
          githubSourceId: "githubSkillSources:matt",
          githubPath: "skills/source-backed",
          githubCurrentCommit: "a".repeat(40),
          githubCurrentContentHash: "hash-source-backed",
          githubCurrentStatus: "present",
          githubScanStatus: "clean",
          ownerUserId: "users:owner",
          ownerPublisherId: "publishers:openclaw",
          forkOf: undefined,
          capabilityTags: undefined,
          stats: {
            comments: 0,
            downloads: 0,
            installsAllTime: 0,
            installsCurrent: 0,
            stars: 0,
            versions: 0,
          },
          moderationFlags: [],
          isSuspicious: false,
          updatedAt: 2,
          softDeletedAt: undefined,
        },
        {
          _id: "skills:direct",
          slug: "direct-upload",
          displayName: "Direct Upload",
          ownerPublisherId: "publishers:openclaw",
          softDeletedAt: undefined,
        },
        {
          _id: "skills:hosted-candidate",
          slug: "hosted-candidate",
          displayName: "Hosted Candidate",
          ownerPublisherId: "publishers:openclaw",
          latestVersionId: "skillVersions:hosted",
          githubPendingCandidateId: "githubSkillCandidates:hosted",
          softDeletedAt: undefined,
          updatedAt: 2,
        },
        {
          _id: "skills:other-source",
          slug: "other-source",
          displayName: "Other Source",
          installKind: "github",
          githubSourceId: "githubSkillSources:other",
          githubPath: "skills/other-source",
          githubCurrentCommit: "b".repeat(40),
          githubCurrentContentHash: "hash-other-source",
          githubCurrentStatus: "present",
          githubScanStatus: "clean",
          ownerPublisherId: "publishers:openclaw",
          softDeletedAt: undefined,
        },
      ],
    });
    const scheduler = { runAfter: vi.fn(async () => undefined) };

    await expect(
      deleteForPublisherHandler({ db, scheduler } as never, {
        ownerPublisherId: "publishers:openclaw" as never,
        sourceId: "githubSkillSources:matt" as never,
        now: 123,
      }),
    ).resolves.toEqual({ ok: true, deletedSkills: 1 });

    expect(requirePublisherRole).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        publisherId: "publishers:openclaw",
        userId: "users:owner",
        allowed: ["admin"],
      }),
    );
    expect(tables.githubSkillSources).toEqual([
      expect.objectContaining({
        _id: "githubSkillSources:matt",
        disconnectedOwnerPublisherId: "publishers:openclaw",
        authorizationStatus: "revoked",
        authorizationCheckedAt: 123,
        updatedAt: 124,
      }),
    ]);
    expect(tables.githubSkillSources[0]).not.toHaveProperty("ownerPublisherId");
    expect(tables.githubSkillContents).toHaveLength(0);
    expect(tables.githubSkillCandidates).toEqual([
      expect.objectContaining({
        _id: "githubSkillCandidates:hosted",
        lifecycleStatus: "canceled",
        canceledAt: 123,
        cancellationReason: "github.source.disconnected",
      }),
    ]);
    expect(tables.githubSkillScans).toHaveLength(2);
    expect(scheduler.runAfter).not.toHaveBeenCalled();
    const deletedSkill = tables.skills.find((skill) => skill._id === "skills:github");
    expect(deletedSkill).toMatchObject({
      softDeletedAt: 123,
      githubRemovedAt: 123,
      githubCurrentStatus: "missing",
      updatedAt: 123,
    });
    expect(tables.skillSearchDigest).toEqual([
      expect.objectContaining({
        skillId: "skills:github",
        githubCurrentStatus: "missing",
        githubScanStatus: "clean",
        softDeletedAt: 123,
      }),
    ]);
    expect(
      buildSkillInstallResolution({
        origin: "https://clawhub.ai",
        skill: deletedSkill as never,
        source: null,
      }),
    ).toMatchObject({
      ok: false,
      reason: "github_upstream_removed",
      status: 410,
    });
    expect(tables.skills.find((skill) => skill._id === "skills:direct")).toMatchObject({
      softDeletedAt: undefined,
    });
    expect(tables.skills.find((skill) => skill._id === "skills:hosted-candidate")).toMatchObject({
      latestVersionId: "skillVersions:hosted",
      softDeletedAt: undefined,
      updatedAt: 123,
    });
    expect(
      tables.skills.find((skill) => skill._id === "skills:hosted-candidate"),
    ).not.toHaveProperty("githubPendingCandidateId");
    expect(tables.skills.find((skill) => skill._id === "skills:other-source")).toMatchObject({
      githubCurrentStatus: "present",
      softDeletedAt: undefined,
    });
  });

  it("cleans deleted-source scan history in bounded batches", async () => {
    const { db, tables } = createDb({
      githubSkillScans: [
        {
          _id: "githubSkillScans:matt",
          githubSourceId: "githubSkillSources:matt",
          skillScanRequestId: "skillScanRequests:matt",
        },
        {
          _id: "githubSkillScans:other",
          githubSourceId: "githubSkillSources:other",
        },
      ],
      securityScanJobs: [
        {
          _id: "securityScanJobs:matt",
          targetKind: "skillScanRequest",
          status: "queued",
        },
      ],
      skillScanRequests: [
        {
          _id: "skillScanRequests:matt",
          sourceKind: "github",
          status: "queued",
          securityScanJobId: "securityScanJobs:matt",
          githubSkillScanId: "githubSkillScans:matt",
          expiresAt: Number.MAX_SAFE_INTEGER,
        },
      ],
    });
    const scheduler = { runAfter: vi.fn(async () => undefined) };

    await expect(
      cleanupDeletedSourceScansHandler({ db, scheduler } as never, {
        sourceId: "githubSkillSources:matt" as never,
      }),
    ).resolves.toEqual({ ok: true, deleted: 1, done: true });

    expect(tables.githubSkillScans).toEqual([
      expect.objectContaining({ _id: "githubSkillScans:other" }),
    ]);
    expect(tables.securityScanJobs).toEqual([]);
    expect(tables.skillScanRequests).toEqual([
      expect.objectContaining({
        _id: "skillScanRequests:matt",
        status: "failed",
      }),
    ]);
    expect(tables.skillScanRequests?.[0]).not.toHaveProperty("githubSkillScanId");
    expect(tables.skillScanRequests?.[0]).not.toHaveProperty("securityScanJobId");
    expect(tables.skillScanRequests?.[0]?.expiresAt).toBeLessThan(Number.MAX_SAFE_INTEGER);
    expect(scheduler.runAfter).toHaveBeenCalledWith(0, expect.anything(), {
      batchSize: 10,
    });
  });

  it("rejects deleting a source from another publisher", async () => {
    const { db } = createDb({
      githubSkillSources: [
        {
          _id: "githubSkillSources:matt",
          repo: "mattpocock/skills",
          ownerPublisherId: "publishers:other",
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    });

    await expect(
      deleteForPublisherHandler({ db } as never, {
        ownerPublisherId: "publishers:openclaw" as never,
        sourceId: "githubSkillSources:matt" as never,
        now: 123,
      }),
    ).rejects.toBeInstanceOf(ConvexError);
  });
});

describe("githubSkillSources.listForManageableOfficialPublishers", () => {
  beforeEach(() => {
    vi.mocked(requireUser).mockResolvedValue({
      userId: "users:steipete",
      user: {
        _id: "users:steipete",
        handle: "steipete",
        displayName: "Peter Steinberger",
        personalPublisherId: "publishers:steipete",
        createdAt: 1,
        updatedAt: 2,
      },
    } as never);
  });

  it("includes official personal publishers the user can administer", async () => {
    const { db } = createDb({
      publisherMembers: [
        {
          _id: "publisherMembers:steipete-owner",
          publisherId: "publishers:steipete",
          userId: "users:steipete",
          role: "owner",
        },
      ],
      publishers: [
        {
          _id: "publishers:steipete",
          kind: "user",
          handle: "steipete",
          displayName: "Peter Steinberger",
          linkedUserId: "users:steipete",
          createdAt: 1,
          updatedAt: 2,
        },
      ],
      officialPublishers: [
        {
          _id: "officialPublishers:steipete",
          publisherId: "publishers:steipete",
          reason: "Verified individual publisher",
          createdAt: 3,
          updatedAt: 3,
        },
      ],
      githubSkillSources: [
        {
          _id: "githubSkillSources:steipete",
          ownerPublisherId: "publishers:steipete",
          repo: "steipete/agent-rules",
          defaultBranch: "main",
          lastSyncStatus: "ok",
          createdAt: 4,
          updatedAt: 5,
        },
      ],
      skills: [],
    });

    await expect(
      listForManageableOfficialPublishersHandler({ db } as never, {}),
    ).resolves.toMatchObject([
      {
        _id: "githubSkillSources:steipete",
        repo: "steipete/agent-rules",
        ownerPublisher: {
          handle: "steipete",
        },
      },
    ]);
  });

  it("includes linked official personal publishers without a membership row", async () => {
    const { db } = createDb({
      publisherMembers: [],
      publishers: [
        {
          _id: "publishers:steipete",
          kind: "user",
          handle: "steipete",
          displayName: "Peter Steinberger",
          linkedUserId: "users:steipete",
          createdAt: 1,
          updatedAt: 2,
        },
      ],
      officialPublishers: [
        {
          _id: "officialPublishers:steipete",
          publisherId: "publishers:steipete",
          reason: "Verified individual publisher",
          createdAt: 3,
          updatedAt: 3,
        },
      ],
      githubSkillSources: [
        {
          _id: "githubSkillSources:steipete",
          ownerPublisherId: "publishers:steipete",
          repo: "steipete/agent-rules",
          defaultBranch: "main",
          lastSyncStatus: "ok",
          createdAt: 4,
          updatedAt: 5,
        },
      ],
      skills: [],
    });

    await expect(
      listForManageableOfficialPublishersHandler({ db } as never, {}),
    ).resolves.toMatchObject([
      {
        _id: "githubSkillSources:steipete",
        repo: "steipete/agent-rules",
        ownerPublisher: {
          handle: "steipete",
        },
      },
    ]);
  });
});
