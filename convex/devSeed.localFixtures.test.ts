import { afterEach, describe, expect, it, vi } from "vitest";
import { getTestHandler } from "../src/__tests__/helpers/convexHandler";
import { chainEq } from "../src/__tests__/helpers/convexQuery";
import { createPackageSeedDefaults } from "../src/__tests__/helpers/packageSeed";
import type { Id } from "./_generated/dataModel";
import {
  backfillExistingPublicCorpusBatchRows,
  seedCatalogPresentationFixtures,
  seedCanonicalSearchFixture,
  seedGitHubBackedSkillSourceMutation,
  seedLocalFixtures,
  seedLocalModerationFixturesHandler,
  seedPublicCorpusBatch,
  seedPublicCorpusBatchMutation,
  seedSkillMutation,
} from "./devSeed";

const seedSkillMutationHandler = getTestHandler<Record<string, unknown>>(seedSkillMutation);
const seedCatalogPresentationFixturesHandler = getTestHandler<Record<string, unknown>>(
  seedCatalogPresentationFixtures,
);
const seedCanonicalSearchFixtureHandler = getTestHandler<Record<string, never>>(
  seedCanonicalSearchFixture,
);
const seedGitHubBackedSkillSourceHandler = getTestHandler<Record<string, unknown>>(
  seedGitHubBackedSkillSourceMutation,
);
const seedLocalFixturesHandler = getTestHandler<{ reset?: boolean }>(seedLocalFixtures);
const seedPublicCorpusBatchActionHandler =
  getTestHandler<Record<string, unknown>>(seedPublicCorpusBatch);
const seedPublicCorpusBatchHandler = getTestHandler<Record<string, unknown>>(
  seedPublicCorpusBatchMutation,
);
const backfillExistingPublicCorpusBatchRowsHandler = getTestHandler<Record<string, unknown>>(
  backfillExistingPublicCorpusBatchRows,
);

function matches(doc: Record<string, unknown>, constraints: Record<string, unknown>) {
  return Object.entries(constraints).every(([key, value]) => doc[key] === value);
}

function createDb() {
  const tables: Record<string, Array<Record<string, unknown> & { _id: string }>> = {};
  const counters: Record<string, number> = {};
  const operations: Array<{ type: "delete"; table: string; id: string }> = [];
  const queries: Array<{ table: string; constraints: Record<string, unknown> }> = [];

  const list = (table: string) => {
    tables[table] ??= [];
    return tables[table];
  };

  const db = {
    get: async (arg0: string, arg1?: string) => {
      const id = arg1 ?? arg0;
      const table = id.split(":")[0] ?? "";
      return list(table).find((doc) => doc._id === id) ?? null;
    },
    insert: async (table: string, doc: Record<string, unknown>) => {
      counters[table] = (counters[table] ?? 0) + 1;
      const inserted = {
        _id: `${table}:${counters[table]}`,
        _creationTime: counters[table],
        ...doc,
      };
      list(table).push(inserted);
      return inserted._id;
    },
    patch: async (
      arg0: string,
      arg1: string | Record<string, unknown>,
      arg2?: Record<string, unknown>,
    ) => {
      const id = arg2 ? (arg1 as string) : arg0;
      const patch = arg2 ?? (arg1 as Record<string, unknown>);
      const table = id.split(":")[0] ?? "";
      const doc = list(table).find((candidate) => candidate._id === id);
      if (doc) Object.assign(doc, patch);
    },
    replace: async (
      arg0: string,
      arg1: string | Record<string, unknown>,
      arg2?: Record<string, unknown>,
    ) => {
      const id = arg2 ? (arg1 as string) : arg0;
      const replacement = arg2 ?? (arg1 as Record<string, unknown>);
      const table = id.split(":")[0] ?? "";
      const rows = list(table);
      const index = rows.findIndex((doc) => doc._id === id);
      if (index !== -1) rows[index] = { ...rows[index], ...replacement, _id: id };
    },
    delete: async (arg0: string, arg1?: string) => {
      const id = arg1 ?? arg0;
      const table = id.split(":")[0] ?? "";
      operations.push({ type: "delete", table, id });
      const rows = list(table);
      const index = rows.findIndex((doc) => doc._id === id);
      if (index !== -1) rows.splice(index, 1);
    },
    normalizeId: (tableName: string, id: string) => (id.startsWith(`${tableName}:`) ? id : null),
    query: (table: string) => ({
      withIndex: (_name: string, build: (q: ReturnType<typeof chainEq>) => unknown) => {
        const constraints: Record<string, unknown> = {};
        build(chainEq(constraints));
        queries.push({ table, constraints });
        const matched = () =>
          list(table).filter((doc) => matches(doc as Record<string, unknown>, constraints));
        return {
          collect: async () => matched(),
          unique: async () => matched()[0] ?? null,
          paginate: async () => ({
            page: matched(),
            isDone: true,
            continueCursor: null,
          }),
          order: () => ({
            collect: async () => matched(),
            paginate: async () => ({
              page: matched(),
              isDone: true,
              continueCursor: null,
            }),
          }),
        };
      },
    }),
  };

  return { db, tables, operations, queries };
}

function createMutationCtx(db: ReturnType<typeof createDb>["db"]) {
  return { db, scheduler: { runAfter: async () => null } };
}

function seedSkillArgs(storageId: string) {
  const clawdis = {
    os: ["linux"],
    nix: {
      plugin: "github:example/catalog-demo",
      systems: ["x86_64-linux"],
    },
  };
  return {
    storageId,
    metadata: { clawdbot: { nix: clawdis.nix } },
    frontmatter: { name: "catalog-demo", description: "Catalog demo" },
    clawdis,
    skillMd: "# Catalog demo",
    slug: "catalog-demo",
    displayName: "Catalog Demo",
    summary: "Seeded catalog demo.",
    version: "0.1.0",
  };
}

function makePublicCorpusSkillBatch() {
  return {
    rows: [
      {
        kind: "skill",
        slug: "corpus-demo",
        displayName: "Corpus Demo",
        version: "0.1.0",
        skillMd: "---\ndescription: Corpus demo\n---\n# Corpus demo",
        storageId: "storage:corpus-demo",
        embedding: [0, 1, 2],
        dummyOwner: {
          handle: "corpus-owner",
          displayName: "Corpus Owner",
          image: "https://example.invalid/avatar.png",
        },
      },
    ],
  };
}

function makeExistingCorpusSkill(userId: Id<"users">, publisherId: Id<"publishers">) {
  return {
    slug: "corpus-demo",
    displayName: "Corpus Demo",
    ownerUserId: userId,
    ownerPublisherId: publisherId,
    batch: "public-corpus-v1",
    tags: {},
    badges: {},
    statsDownloads: 143,
    statsStars: 7,
    statsInstallsCurrent: 18,
    statsInstallsAllTime: 23,
    stats: {
      downloads: 143,
      stars: 7,
      installsCurrent: 18,
      installsAllTime: 23,
      versions: 1,
      comments: 0,
    },
    createdAt: 1,
    updatedAt: 1,
  };
}

function makePublicCorpusPluginBatch() {
  return {
    rows: [
      {
        kind: "plugin",
        name: "gmail-agent-plugin",
        displayName: "Gmail Agent Plugin",
        version: "0.1.0",
        readme: "# Gmail Agent Plugin\n\nWatches Gmail and notifies an OpenClaw channel.",
        storageId: "storage:gmail-agent-plugin",
        categories: ["channels", "tools"],
        topics: ["Gmail", "Notifications"],
        dummyOwner: {
          handle: "corpus-owner",
          displayName: "Corpus Owner",
          image: "https://example.invalid/avatar.png",
        },
      },
    ],
  };
}

describe("devSeed local fixtures", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("idempotently seeds an installable skills.sh route for local browser proof", async () => {
    vi.stubEnv("CLAWHUB_ENV", "local");
    const { db, tables } = createDb();

    await seedCanonicalSearchFixtureHandler(createMutationCtx(db) as never, {});
    await db.patch(tables.skillsShMirrorDigests![0]!._id, {
      active: false,
      tombstonedAt: 123,
      claimStatus: "failed",
      claimAttempt: 2,
      staleQuarantineReason: "fixture-test",
      publicVisible: false,
      installable: false,
    });
    await seedCanonicalSearchFixtureHandler(createMutationCtx(db) as never, {});
    expect(tables.skillsShMirrorDigests![0]!.tombstonedAt).toBeUndefined();
    expect(tables.skillsShMirrorDigests![0]!.claimStatus).toBeUndefined();
    expect(tables.skillsShMirrorDigests![0]!.staleQuarantineReason).toBeUndefined();

    expect(tables.skillsShMirrorRuns).toHaveLength(1);
    expect(tables.skillsShMirrorDigests).toHaveLength(1);
    expect(tables.skillsShMirrorDetails).toHaveLength(1);
    expect(tables.skillsShCatalogControls).toHaveLength(1);
    expect(tables.skillsShCatalogControls?.[0]).toEqual(
      expect.objectContaining({
        key: "global",
        mode: "fixture",
        mirrorPublicVisibilityEnabled: true,
        writesEnabled: false,
        scanPlanningEnabled: false,
        scanAdmissionEnabled: false,
      }),
    );
    expect(tables.skillsShMirrorDigests?.[0]).toEqual(
      expect.objectContaining({
        externalId: "doany-skills/skills/reddit-automation",
        owner: "doany-skills",
        repo: "skills",
        slug: "reddit-automation",
        displayName: "Reddit Automation",
        upstreamInstalls: 202_996,
        active: true,
        publicVisible: true,
        installable: true,
        sourceFreshnessStatus: "observed-only",
        detailStatus: "available",
        githubPath: "reddit-automation",
        githubCommit: "6875ced8582825395c976099fcc6a00734bb09b1",
        sourceContentHash: "278abced163b5721c6fec6996f73d521c8901b905b4b2fca45757d1ff0ebbfc6",
      }),
    );
    expect(tables.skillsShMirrorDetails?.[0]).toEqual(
      expect.objectContaining({
        externalId: "doany-skills/skills/reddit-automation",
        contentKind: "skill-md",
        path: "SKILL.md",
        truncated: false,
        sourceContentHash: "278abced163b5721c6fec6996f73d521c8901b905b4b2fca45757d1ff0ebbfc6",
      }),
    );
    expect(tables.skillsShMirrorDetails?.[0]?.content).toContain("# Reddit Automation");
    expect(tables.skillsShMirrorRuns?.[0]).toEqual(
      expect.objectContaining({
        status: "completed",
        counts: expect.objectContaining({ scansPlanned: 0, scansAdmitted: 0 }),
      }),
    );
  });

  it("does not preconfigure GitHub-backed source fixtures in the local seed action", async () => {
    const mutationCalls: Array<{ args: Record<string, unknown> }> = [];
    const deletedStorageIds: string[] = [];
    let storageCounter = 0;
    const ctx = {
      storage: {
        store: async () => `storage:${++storageCounter}`,
        delete: async (storageId: string) => {
          deletedStorageIds.push(storageId);
        },
      },
      runMutation: async (_ref: unknown, args: Record<string, unknown>) => {
        mutationCalls.push({ args });
        return {
          ok: true,
          seeded: ["local-moderation-fixtures"],
          skipped: [],
          storageIdsToDelete: ["storage:old"],
        };
      },
    };

    const result = await seedLocalFixturesHandler(ctx as never, { reset: true });

    expect(mutationCalls).toHaveLength(1);
    expect(mutationCalls[0]?.args).toMatchObject({
      reset: true,
    });
    expect(result).toEqual(
      expect.objectContaining({
        ok: true,
        results: [expect.objectContaining({ slug: "local-moderation-fixtures" })],
      }),
    );
    expect((result as { results: unknown[] }).results[0]).not.toHaveProperty("storageIdsToDelete");
    expect(deletedStorageIds).toEqual(["storage:old"]);
  });

  it("seeds core skill fixtures for an explicit local user without creating @local", async () => {
    const { db, tables } = createDb();
    const userId = (await db.insert("users", {
      handle: "fuller-stack-dev",
      displayName: "Fuller Stack Dev",
      role: "user",
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"users">;
    const scopedSlug = "dev-owner-catalog-demo";

    await seedSkillMutationHandler(
      createMutationCtx(db) as never,
      {
        ...seedSkillArgs("storage:first"),
        ownerUserId: userId,
        slug: scopedSlug,
      } as never,
    );
    await seedSkillMutationHandler(
      createMutationCtx(db) as never,
      {
        ...seedSkillArgs("storage:second"),
        ownerUserId: userId,
        slug: scopedSlug,
      } as never,
    );

    expect(tables.users).toHaveLength(1);
    expect(tables.users?.[0]).toEqual(expect.objectContaining({ handle: "fuller-stack-dev" }));
    expect(tables.publishers).toHaveLength(1);
    expect(tables.publishers?.[0]).toEqual(
      expect.objectContaining({ handle: "fuller-stack-dev", linkedUserId: userId }),
    );
    expect(tables.skills).toHaveLength(1);
    expect(tables.skills?.[0]).toEqual(
      expect.objectContaining({
        slug: scopedSlug,
        ownerUserId: userId,
        ownerPublisherId: tables.publishers?.[0]?._id,
      }),
    );
  });

  it("does not copy publisher ownership onto public corpus skill embeddings", async () => {
    const { db, tables } = createDb();

    await seedPublicCorpusBatchHandler(
      createMutationCtx(db) as never,
      makePublicCorpusSkillBatch() as never,
    );

    expect(tables.skills?.[0]).toEqual(
      expect.objectContaining({
        slug: "corpus-demo",
        ownerPublisherId: tables.publishers?.[0]?._id,
      }),
    );
    expect(tables.skillEmbeddings?.[0]).not.toHaveProperty("ownerPublisherId");
    expect(
      (tables.skillDailyStats ?? []).reduce((sum, row) => sum + Number(row.downloads), 0),
    ).toBe(tables.skills?.[0]?.statsDownloads);
    expect((tables.skillDailyStats ?? []).reduce((sum, row) => sum + Number(row.installs), 0)).toBe(
      tables.skills?.[0]?.statsInstallsAllTime,
    );
  });

  it("resolves a shared public corpus owner once per mutation batch", async () => {
    const { db, queries } = createDb();
    const dummyOwner = {
      handle: "corpus-owner",
      displayName: "Corpus Owner",
      image: "https://example.invalid/avatar.png",
    };

    await seedPublicCorpusBatchHandler(
      createMutationCtx(db) as never,
      {
        rows: [
          {
            kind: "skill",
            slug: "corpus-one",
            displayName: "Corpus One",
            version: "0.1.0",
            skillMd: "# Corpus one",
            storageId: "storage:corpus-one",
            embedding: [0, 1, 2],
            dummyOwner,
          },
          {
            kind: "skill",
            slug: "corpus-two",
            displayName: "Corpus Two",
            version: "0.1.0",
            skillMd: "# Corpus two",
            storageId: "storage:corpus-two",
            embedding: [0, 1, 2],
            dummyOwner,
          },
        ],
      } as never,
    );

    expect(
      queries.filter(
        (query) => query.table === "users" && query.constraints.handle === dummyOwner.handle,
      ),
    ).toHaveLength(1);
  });

  it("backfills daily activity for existing public corpus skills", async () => {
    const { db, tables } = createDb();
    const userId = (await db.insert("users", {
      handle: "corpus-owner",
      displayName: "Corpus Owner",
      role: "user",
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"users">;
    const publisherId = (await db.insert("publishers", {
      kind: "user",
      handle: "corpus-owner",
      displayName: "Corpus Owner",
      linkedUserId: userId,
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"publishers">;

    await db.insert("skills", makeExistingCorpusSkill(userId, publisherId));

    const result = await seedPublicCorpusBatchHandler(
      createMutationCtx(db) as never,
      makePublicCorpusSkillBatch() as never,
    );

    const rows = tables.skillDailyStats ?? [];
    expect(result).toEqual({ ok: true, seeded: [], skipped: ["skill:corpus-demo"] });
    expect(rows).toHaveLength(30);
    expect(rows.reduce((sum, row) => sum + Number(row.downloads), 0)).toBe(143);
    expect(rows.reduce((sum, row) => sum + Number(row.installs), 0)).toBe(23);
  });

  it("pre-skips existing public corpus rows before storage and embedding prep", async () => {
    const { db, tables } = createDb();
    const userId = (await db.insert("users", {
      handle: "corpus-owner",
      displayName: "Corpus Owner",
      role: "user",
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"users">;
    const publisherId = (await db.insert("publishers", {
      kind: "user",
      handle: "corpus-owner",
      displayName: "Corpus Owner",
      linkedUserId: userId,
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"publishers">;

    await db.insert("skills", makeExistingCorpusSkill(userId, publisherId));
    await db.insert("packages", {
      name: "demo-plugin",
      normalizedName: "demo-plugin",
      displayName: "Demo Plugin",
      ownerUserId: userId,
      ownerPublisherId: publisherId,
      stats: { downloads: 57, installs: 13, stars: 2, versions: 1 },
      createdAt: 1,
      updatedAt: 1,
    });

    const mutationCtx = createMutationCtx(db);
    const storageStore = async () => {
      throw new Error("existing public corpus rows should not store files");
    };
    const result = await seedPublicCorpusBatchActionHandler(
      {
        storage: { store: storageStore },
        runMutation: async (_ref: unknown, args: Record<string, unknown>) =>
          backfillExistingPublicCorpusBatchRowsHandler(mutationCtx as never, args),
      } as never,
      {
        rows: [
          {
            kind: "skill",
            slug: "corpus-demo",
            displayName: "Corpus Demo",
            version: "0.1.0",
            skillMd: "---\ndescription: Corpus demo\n---\n# Corpus demo",
            dummyOwner: {
              handle: "corpus-owner",
              displayName: "Corpus Owner",
              image: "https://example.invalid/avatar.png",
            },
          },
          {
            kind: "plugin",
            name: "demo-plugin",
            displayName: "Demo Plugin",
            version: "0.1.0",
            readme: "# Demo plugin",
            dummyOwner: {
              handle: "corpus-owner",
              displayName: "Corpus Owner",
              image: "https://example.invalid/avatar.png",
            },
          },
        ],
      } as never,
    );

    expect(result).toEqual({
      ok: true,
      seeded: [],
      skipped: ["skill:corpus-demo", "plugin:demo-plugin"],
    });
    expect(tables.skillDailyStats).toHaveLength(30);
    expect((tables.packageDailyStats ?? []).length).toBeGreaterThan(0);
    expect(
      (tables.packageDailyStats ?? []).reduce((sum, row) => sum + Number(row.downloads), 0),
    ).toBe(57);
    expect(
      (tables.packageDailyStats ?? []).reduce((sum, row) => sum + Number(row.installs), 0),
    ).toBe(13);
  });

  it("seeds daily activity for new public corpus packages", async () => {
    const { db, tables } = createDb();

    await seedPublicCorpusBatchHandler(
      createMutationCtx(db) as never,
      {
        rows: [
          {
            kind: "plugin",
            name: "demo-plugin",
            displayName: "Demo Plugin",
            version: "0.1.0",
            readme: "# Demo plugin",
            storageId: "storage:demo-plugin",
            dummyOwner: {
              handle: "corpus-owner",
              displayName: "Corpus Owner",
              image: "https://example.invalid/avatar.png",
            },
          },
        ],
      } as never,
    );

    const pkg = tables.packages?.find((candidate) => candidate.name === "demo-plugin");
    const stats = pkg?.stats;
    const downloads =
      stats &&
      typeof stats === "object" &&
      "downloads" in stats &&
      typeof stats.downloads === "number"
        ? stats.downloads
        : null;
    const installs =
      stats &&
      typeof stats === "object" &&
      "installs" in stats &&
      typeof stats.installs === "number"
        ? stats.installs
        : null;
    expect(pkg).toBeTruthy();
    expect(downloads).not.toBeNull();
    expect(installs).not.toBeNull();
    expect((tables.packageDailyStats ?? []).length).toBeGreaterThan(0);
    expect(
      (tables.packageDailyStats ?? []).reduce((sum, row) => sum + Number(row.downloads), 0),
    ).toBe(downloads);
    expect(
      (tables.packageDailyStats ?? []).reduce((sum, row) => sum + Number(row.installs), 0),
    ).toBe(installs);
  });

  it("populates public corpus plugin catalog metadata, digests, and validation findings", async () => {
    const { db, tables } = createDb();

    await seedPublicCorpusBatchHandler(
      createMutationCtx(db) as never,
      makePublicCorpusPluginBatch() as never,
    );

    const pkg = tables.packages?.find((candidate) => candidate.name === "gmail-agent-plugin");
    const release = tables.packageReleases?.find((candidate) => candidate.packageId === pkg?._id);

    expect(pkg).toEqual(
      expect.objectContaining({
        categories: ["channels", "tools"],
        topics: ["Gmail", "Notifications"],
      }),
    );
    expect(tables.packageSearchDigest?.[0]).toEqual(
      expect.objectContaining({
        packageId: pkg?._id,
        categories: ["channels", "tools"],
        topics: ["Gmail", "Notifications"],
        pluginCategoryTags: ["channels", "tools"],
      }),
    );
    expect(
      tables.packagePluginCategorySearchDigest
        ?.map((row) => String(row.pluginCategory))
        .sort((left, right) => left.localeCompare(right)),
    ).toEqual(["channels", "tools"]);
    expect(
      tables.packageTopicSearchDigest
        ?.map((row) => String(row.topic))
        .sort((left, right) => left.localeCompare(right)),
    ).toEqual(["gmail", "notifications"]);
    expect(tables.packageInspectorWarnings).toEqual([
      expect.objectContaining({
        packageId: pkg?._id,
        releaseId: release?._id,
        packageName: "gmail-agent-plugin",
        version: "0.1.0",
        findingKind: "warning",
        code: "package-min-host-version-drift",
        authorRemediation: expect.objectContaining({
          docsUrl:
            "https://docs.openclaw.ai/clawhub/plugin-validation-fixes#package-min-host-version-drift",
        }),
      }),
    ]);
  });

  it("backfills catalog metadata and validation findings for existing public corpus packages", async () => {
    const { db, tables } = createDb();
    const userId = (await db.insert("users", {
      handle: "corpus-owner",
      displayName: "Corpus Owner",
      role: "user",
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"users">;
    const publisherId = (await db.insert("publishers", {
      kind: "user",
      handle: "corpus-owner",
      displayName: "Corpus Owner",
      linkedUserId: userId,
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"publishers">;
    const packageId = (await db.insert("packages", {
      ...createPackageSeedDefaults(),
      name: "gmail-agent-plugin",
      normalizedName: "gmail-agent-plugin",
      displayName: "Gmail Agent Plugin",
      summary: "Existing public corpus plugin fixture.",
      ownerUserId: userId,
      ownerPublisherId: publisherId,
      runtimeId: "gmail-agent-plugin",
      latestReleaseId: undefined,
      latestVersionSummary: undefined,
      compatibility: { pluginApiRange: ">=0.1.0" },
      verification: {
        tier: "structural",
        scope: "artifact-only",
        summary: "Seeded from the public corpus fixture.",
        scanStatus: "clean",
      },
      scanStatus: "clean",
      stats: { downloads: 57, installs: 13, stars: 2, versions: 1 },
    })) as Id<"packages">;
    const releaseId = (await db.insert("packageReleases", {
      packageId,
      version: "0.1.0",
      changelog: "Existing public corpus fixture.",
      distTags: ["latest"],
      files: [],
      integritySha256: "existing-integrity",
      compatibility: { pluginApiRange: ">=0.1.0" },
      verification: {
        tier: "structural",
        scope: "artifact-only",
        summary: "Seeded from the public corpus fixture.",
        scanStatus: "clean",
      },
      createdBy: userId,
      publishActor: { kind: "user", userId },
      createdAt: 1,
    })) as Id<"packageReleases">;
    await db.patch(packageId, {
      latestReleaseId: releaseId,
      latestVersionSummary: {
        version: "0.1.0",
        createdAt: 1,
        changelog: "Existing public corpus fixture.",
        compatibility: { pluginApiRange: ">=0.1.0" },
        verification: {
          tier: "structural",
          scope: "artifact-only",
          summary: "Seeded from the public corpus fixture.",
          scanStatus: "clean",
        },
      },
    });

    await seedPublicCorpusBatchHandler(
      createMutationCtx(db) as never,
      makePublicCorpusPluginBatch() as never,
    );

    expect(tables.packages?.[0]).toEqual(
      expect.objectContaining({
        categories: ["channels", "tools"],
        topics: ["Gmail", "Notifications"],
      }),
    );
    expect(tables.packageSearchDigest?.[0]).toEqual(
      expect.objectContaining({
        packageId,
        pluginCategoryTags: ["channels", "tools"],
      }),
    );
    expect(tables.packageInspectorWarnings).toHaveLength(1);
  });

  it("does not backfill catalog metadata onto non-corpus package name collisions", async () => {
    const { db, tables } = createDb();
    const userId = (await db.insert("users", {
      handle: "real-owner",
      displayName: "Real Owner",
      role: "user",
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"users">;
    const publisherId = (await db.insert("publishers", {
      kind: "user",
      handle: "real-owner",
      displayName: "Real Owner",
      linkedUserId: userId,
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"publishers">;
    const packageId = (await db.insert("packages", {
      ...createPackageSeedDefaults(),
      name: "gmail-agent-plugin",
      normalizedName: "gmail-agent-plugin",
      displayName: "Gmail Agent Plugin",
      summary: "A real package that happens to collide with the corpus fixture.",
      ownerUserId: userId,
      ownerPublisherId: publisherId,
      runtimeId: "gmail-agent-plugin",
      latestReleaseId: undefined,
      latestVersionSummary: undefined,
      categories: ["models"],
      topics: ["Original Topic"],
      compatibility: { pluginApiRange: ">=0.1.0" },
      verification: {
        tier: "structural",
        scope: "artifact-only",
        summary: "Real package verification.",
        scanStatus: "clean",
      },
      scanStatus: "clean",
      stats: { downloads: 57, installs: 13, stars: 2, versions: 1 },
    })) as Id<"packages">;
    const releaseId = (await db.insert("packageReleases", {
      packageId,
      version: "0.1.0",
      changelog: "Real package release.",
      distTags: ["latest"],
      files: [],
      integritySha256: "existing-integrity",
      compatibility: { pluginApiRange: ">=0.1.0" },
      verification: {
        tier: "structural",
        scope: "artifact-only",
        summary: "Real package verification.",
        scanStatus: "clean",
      },
      createdBy: userId,
      publishActor: { kind: "user", userId },
      createdAt: 1,
    })) as Id<"packageReleases">;
    await db.patch(packageId, {
      latestReleaseId: releaseId,
      latestVersionSummary: {
        version: "0.1.0",
        createdAt: 1,
        changelog: "Real package release.",
        compatibility: { pluginApiRange: ">=0.1.0" },
        verification: {
          tier: "structural",
          scope: "artifact-only",
          summary: "Real package verification.",
          scanStatus: "clean",
        },
      },
    });

    await backfillExistingPublicCorpusBatchRowsHandler(
      createMutationCtx(db) as never,
      makePublicCorpusPluginBatch() as never,
    );

    expect(tables.packages?.[0]).toEqual(
      expect.objectContaining({
        categories: ["models"],
        topics: ["Original Topic"],
      }),
    );
    expect(tables.packageSearchDigest).toBeUndefined();
    expect(tables.packageDailyStats).toBeUndefined();
    expect(tables.packageInspectorWarnings).toBeUndefined();
  });

  it("caps inferred public corpus plugin categories at the catalog limit", async () => {
    const { db, tables } = createDb();

    await seedPublicCorpusBatchHandler(
      createMutationCtx(db) as never,
      {
        rows: [
          {
            kind: "plugin",
            name: "context-security-openclaw-email-guard-plugin",
            displayName: "Context Security Email Guard Plugin",
            version: "0.1.0",
            readme:
              "# Context Security Email Guard Plugin\n\nA runtime plugin for Gmail, model providers, memory, context, web search, GitHub tools, gateway operations, and OAuth policy checks.",
            storageId: "storage:context-security-openclaw-email-guard-plugin",
            dummyOwner: {
              handle: "corpus-owner",
              displayName: "Corpus Owner",
              image: "https://example.invalid/avatar.png",
            },
          },
        ],
      } as never,
    );

    const pkg = tables.packages?.find(
      (candidate) => candidate.name === "context-security-openclaw-email-guard-plugin",
    );
    const categories = Array.isArray(pkg?.categories) ? pkg.categories : [];

    expect(categories.length).toBeLessThanOrEqual(3);
    expect(categories.length).toBeGreaterThan(0);
  });

  it("removes public corpus daily activity rows during reset", async () => {
    const { db, tables } = createDb();
    await db.insert("globalStats", {
      key: "default",
      activeSkillsCount: 0,
      activePluginsCount: 0,
      updatedAt: 1,
    });
    const rows = [
      {
        kind: "skill",
        slug: "corpus-demo",
        displayName: "Corpus Demo",
        version: "0.1.0",
        skillMd: "---\ndescription: Corpus demo\n---\n# Corpus demo",
        storageId: "storage:corpus-demo",
        embedding: [0, 1, 2],
        dummyOwner: {
          handle: "corpus-owner",
          displayName: "Corpus Owner",
          image: "https://example.invalid/avatar.png",
        },
      },
      {
        kind: "plugin",
        name: "demo-plugin",
        displayName: "Demo Plugin",
        version: "0.1.0",
        readme: "# Demo plugin",
        storageId: "storage:demo-plugin",
        dummyOwner: {
          handle: "corpus-owner",
          displayName: "Corpus Owner",
          image: "https://example.invalid/avatar.png",
        },
      },
    ];

    await seedPublicCorpusBatchHandler(createMutationCtx(db) as never, { rows } as never);
    const firstSkillId = tables.skills?.[0]?._id;
    const firstPackageId = tables.packages?.[0]?._id;
    const firstSkillDailyRows = tables.skillDailyStats?.length ?? 0;
    const firstPackageDailyRows = tables.packageDailyStats?.length ?? 0;
    const firstPackageDigestRows = tables.packageSearchDigest?.length ?? 0;
    const firstPackageCategoryDigestRows = tables.packagePluginCategorySearchDigest?.length ?? 0;
    const firstPackageTopicDigestRows = tables.packageTopicSearchDigest?.length ?? 0;
    const firstPackageInspectorWarningRows = tables.packageInspectorWarnings?.length ?? 0;
    const firstActivePluginsCount = tables.globalStats?.[0]?.activePluginsCount;

    await seedPublicCorpusBatchHandler(
      createMutationCtx(db) as never,
      { reset: true, resetOwnerHandles: ["corpus-owner"], rows } as never,
    );

    expect(firstSkillDailyRows).toBeGreaterThan(0);
    expect(firstPackageDailyRows).toBeGreaterThan(0);
    expect(tables.skillDailyStats).toHaveLength(firstSkillDailyRows);
    expect(tables.packageDailyStats).toHaveLength(firstPackageDailyRows);
    expect(tables.skillDailyStats?.some((row) => row.skillId === firstSkillId)).toBe(false);
    expect(tables.packageDailyStats?.some((row) => row.packageId === firstPackageId)).toBe(false);
    expect(firstPackageDigestRows).toBeGreaterThan(0);
    expect(firstPackageCategoryDigestRows).toBeGreaterThan(0);
    expect(firstPackageTopicDigestRows).toBeGreaterThan(0);
    expect(firstPackageInspectorWarningRows).toBeGreaterThan(0);
    expect(tables.packageSearchDigest?.some((row) => row.packageId === firstPackageId)).toBe(false);
    expect(
      tables.packagePluginCategorySearchDigest?.some((row) => row.packageId === firstPackageId),
    ).toBe(false);
    expect(tables.packageTopicSearchDigest?.some((row) => row.packageId === firstPackageId)).toBe(
      false,
    );
    expect(tables.packageInspectorWarnings?.some((row) => row.packageId === firstPackageId)).toBe(
      false,
    );
    expect(firstActivePluginsCount).toBe(1);
    expect(tables.globalStats?.[0]?.activePluginsCount).toBe(1);
  });

  it("seeds a GitHub-backed source and skills without creating mirrored versions", async () => {
    const { db, tables } = createDb();
    const userId = (await db.insert("users", {
      handle: "nvidia-dev",
      displayName: "NVIDIA Dev",
      role: "user",
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"users">;

    const result = await seedGitHubBackedSkillSourceHandler(
      createMutationCtx(db) as never,
      {
        ownerUserId: userId,
        repo: "NVIDIA/skills",
        defaultBranch: "main",
        displayManifestKind: "skills.sh",
        displayManifestHash: "manifest-sha256",
        displayManifestCommit: "0".repeat(40),
        displayManifestFetchedAt: 123,
        displayManifestStatus: "ok",
        displayManifest: {
          notGrouped: "bottom",
          groupings: [
            {
              title: "Agentic AI",
              description: "Agentic AI skills.",
              skills: ["aiq-deploy", "nemoclaw-user-configure-security"],
            },
          ],
        },
        skills: [
          {
            slug: "aiq-deploy",
            displayName: "AIQ Deploy",
            summary: "Deploy AgentIQ workflows.",
            githubPath: "skills/aiq-deploy",
            githubCurrentCommit: "1".repeat(40),
            githubCurrentContentHash: "hash-aiq-deploy",
            githubScanStatus: "clean",
            githubCurrentCheckedAt: 456,
          },
          {
            slug: "nemoclaw-user-configure-security",
            displayName: "NeMoClaw User Configure Security",
            summary: "Configure NeMoClaw user security.",
            githubPath: "skills/nemoclaw-user-configure-security",
            githubCurrentCommit: "2".repeat(40),
            githubCurrentContentHash: "hash-nemoclaw",
            githubScanStatus: "clean",
            githubCurrentCheckedAt: 789,
            githubRemovedAt: 900,
          },
        ],
      } as never,
    );

    expect(result).toMatchObject({
      ok: true,
      seeded: ["aiq-deploy", "nemoclaw-user-configure-security"],
      skipped: [],
    });
    expect(tables.githubSkillSources).toHaveLength(1);
    expect(tables.githubSkillSources?.[0]).toEqual(
      expect.objectContaining({
        repo: "NVIDIA/skills",
        ownerPublisherId: tables.publishers?.[0]?._id,
        defaultBranch: "main",
        displayManifestKind: "skills.sh",
        displayManifestHash: "manifest-sha256",
        displayManifestCommit: "0".repeat(40),
        displayManifestFetchedAt: 123,
        displayManifestStatus: "ok",
        displayManifest: {
          notGrouped: "bottom",
          groupings: [
            {
              title: "Agentic AI",
              description: "Agentic AI skills.",
              skills: ["aiq-deploy", "nemoclaw-user-configure-security"],
            },
          ],
        },
      }),
    );
    expect(tables.skills).toHaveLength(2);
    expect(tables.skills).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          slug: "aiq-deploy",
          installKind: "github",
          githubSourceId: tables.githubSkillSources?.[0]?._id,
          githubPath: "skills/aiq-deploy",
          githubCurrentCommit: "1".repeat(40),
          githubCurrentContentHash: "hash-aiq-deploy",
          githubScanStatus: "clean",
          githubCurrentCheckedAt: 456,
          latestVersionId: undefined,
          latestVersionSummary: undefined,
          tags: {},
          stats: expect.objectContaining({ versions: 0 }),
        }),
        expect.objectContaining({
          slug: "nemoclaw-user-configure-security",
          installKind: "github",
          githubSourceId: tables.githubSkillSources?.[0]?._id,
          githubCurrentRepo: "NVIDIA/skills",
          githubPath: "skills/nemoclaw-user-configure-security",
          githubCurrentContentHash: "hash-nemoclaw",
          githubRemovedAt: 900,
          moderationStatus: "hidden",
          moderationReason: "github.upstream.removed",
          moderationVerdict: undefined,
          isSuspicious: false,
          latestVersionId: undefined,
          tags: {},
        }),
      ]),
    );
    expect(tables.skillVersions ?? []).toHaveLength(0);
  });

  it("keeps unscanned GitHub-backed skills hidden from public listings", async () => {
    const { db, tables } = createDb();

    await seedGitHubBackedSkillSourceHandler(
      createMutationCtx(db) as never,
      {
        repo: "NVIDIA/skills",
        displayManifestStatus: "ok",
        skills: [
          {
            slug: "pending-github-skill",
            displayName: "Pending GitHub Skill",
            githubPath: "skills/pending-github-skill",
            githubCurrentCommit: "1".repeat(40),
            githubCurrentContentHash: "hash-pending",
            githubScanStatus: "pending",
          },
          {
            slug: "failed-scan-github-skill",
            displayName: "Failed Scan GitHub Skill",
            githubPath: "skills/failed-scan-github-skill",
            githubCurrentCommit: "2".repeat(40),
            githubCurrentContentHash: "hash-failed-scan",
            githubScanStatus: "failed",
          },
        ],
      } as never,
    );

    expect(tables.skills).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          slug: "pending-github-skill",
          moderationStatus: "hidden",
          moderationReason: "pending.scan",
          moderationVerdict: undefined,
          isSuspicious: false,
        }),
        expect.objectContaining({
          slug: "failed-scan-github-skill",
          moderationStatus: "hidden",
          moderationReason: "scanner.failed",
          moderationVerdict: undefined,
          isSuspicious: false,
        }),
      ]),
    );
  });

  it("seeds moderation and plugin fixtures for an explicit local user with scoped identifiers", async () => {
    const { db, tables } = createDb();
    const staleProofPublisherId = (await db.insert("publishers", {
      handle: "patrick-erichsen",
      kind: "user",
      displayName: "Patrick Erichsen",
    })) as Id<"publishers">;
    const staleProofSkillId = (await db.insert("skills", {
      ownerPublisherId: staleProofPublisherId,
      slug: "test",
      summary:
        "CLAW-526 Clean Preview Skill validates staged publishing through the hosted ClawHub Test UI.",
      moderationStatus: "active",
    })) as Id<"skills">;
    await db.insert("skillSearchDigest", {
      skillId: staleProofSkillId,
      moderationStatus: "active",
    });
    const userId = (await db.insert("users", {
      handle: "fuller-stack-dev",
      displayName: "Fuller Stack Dev",
      role: "user",
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"users">;
    const flaggedSkillSlug = "dev-owner-local-flagged-wallet-sync";
    const scannedSkillSlug = "dev-owner-local-agentic-risk-demo";
    const flaggedPluginName = "dev-owner-local-flagged-runtime-plugin";
    const scannedPluginName = "dev-owner-local-scanned-runtime-plugin";

    await seedLocalModerationFixturesHandler(
      createMutationCtx(db) as never,
      {
        ownerUserId: userId,
        flaggedSkillSlug,
        scannedSkillSlug,
        flaggedPluginName,
        scannedPluginName,
        flaggedSkillStorageId: "storage:skill",
        flaggedSkillMd: `---\nname: ${flaggedSkillSlug}\n---\n# Flagged skill`,
        scannedSkillStorageId: "storage:scanned-skill",
        scannedSkillMd: `---\nname: ${scannedSkillSlug}\n---\n# Scanned skill`,
        flaggedPluginStorageId: "storage:plugin",
        flaggedPluginReadme: "# Flagged plugin",
        scannedPluginStorageId: "storage:scanned-plugin",
        scannedPluginReadme: "# Scanned plugin",
        excludeFromPublicCatalog: true,
        staleProofSkill: {
          ownerHandle: "patrick-erichsen",
          slug: "test",
          summary:
            "CLAW-526 Clean Preview Skill validates staged publishing through the hosted ClawHub Test UI.",
        },
      } as never,
    );
    const reseedResult = (await seedLocalModerationFixturesHandler(
      createMutationCtx(db) as never,
      {
        ownerUserId: userId,
        flaggedSkillSlug,
        scannedSkillSlug,
        flaggedPluginName,
        scannedPluginName,
        flaggedSkillStorageId: "storage:skill-next",
        flaggedSkillMd: `---\nname: ${flaggedSkillSlug}\n---\n# Flagged skill`,
        scannedSkillStorageId: "storage:scanned-skill-next",
        scannedSkillMd: `---\nname: ${scannedSkillSlug}\n---\n# Scanned skill`,
        flaggedPluginStorageId: "storage:plugin-unused",
        flaggedPluginReadme: "# Flagged plugin",
        scannedPluginStorageId: "storage:scanned-plugin-unused",
        scannedPluginReadme: "# Scanned plugin",
      } as never,
    )) as { storageIdsToDelete?: string[] };
    expect(reseedResult.storageIdsToDelete).toEqual(
      expect.arrayContaining([
        "storage:skill",
        "storage:scanned-skill",
        "storage:plugin-unused",
        "storage:scanned-plugin-unused",
      ]),
    );
    const fixtureStorageId = (slug: string) => {
      const skill = tables.skills?.find((row) => row.slug === slug);
      const version = tables.skillVersions?.find((row) => row._id === skill?.latestVersionId);
      return (version?.files as Array<{ storageId: string }> | undefined)?.[0]?.storageId;
    };
    expect(fixtureStorageId(flaggedSkillSlug)).toBe("storage:skill-next");
    expect(fixtureStorageId(scannedSkillSlug)).toBe("storage:scanned-skill-next");
    const sharedId = fixtureStorageId("local-truncation-plugin-runtime-integration-skill");
    expect(sharedId).toBe("storage:scanned-skill-next");
    expect(reseedResult.storageIdsToDelete).not.toContain(sharedId);
    const scannedSkill = tables.skills?.find((skill) => skill.slug === scannedSkillSlug);
    const scannedSkillVersion = tables.skillVersions?.find(
      (version) => version._id === scannedSkill?.latestVersionId,
    );
    const aigAnalysis = scannedSkillVersion?.aigAnalysis as
      | {
          issueCount: number;
          findings: Array<{ ruleId: string; level: string }>;
          summary: string;
        }
      | undefined;
    expect(aigAnalysis?.issueCount).toBe(5);
    expect(aigAnalysis?.findings.map(({ ruleId, level }) => ({ ruleId, level }))).toEqual([
      { ruleId: "T04", level: "error" },
      { ruleId: "T01", level: "error" },
      { ruleId: "T05", level: "warning" },
      { ruleId: "T08", level: "warning" },
      { ruleId: "T09", level: "note" },
    ]);
    expect(aigAnalysis?.summary).toBe(
      "A.I.G reported 5 findings across SkillTrustBench rules T01, T04, T05, T08, and T09.",
    );
    expect(
      tables.skills
        ?.filter((skill) =>
          [scannedSkillSlug, "local-truncation-plugin-runtime-integration-skill"].includes(
            String(skill.slug),
          ),
        )
        .every((skill) => skill.moderationStatus === "hidden"),
    ).toBe(true);
    expect(tables.skills?.find((skill) => skill._id === staleProofSkillId)).toMatchObject({
      moderationStatus: "hidden",
      moderationReason: "test.fixture",
    });
    expect(
      tables.skillSearchDigest?.find((digest) => digest.skillId === staleProofSkillId),
    ).toMatchObject({ moderationStatus: "hidden", moderationReason: "test.fixture" });
    const deduplicatedReseedResult = (await seedLocalModerationFixturesHandler(
      createMutationCtx(db) as never,
      {
        ownerUserId: userId,
        flaggedSkillSlug,
        scannedSkillSlug,
        flaggedPluginName,
        scannedPluginName,
        flaggedSkillStorageId: "storage:skill-next",
        flaggedSkillMd: `---\nname: ${flaggedSkillSlug}\n---\n# Flagged skill`,
        scannedSkillStorageId: "storage:scanned-skill-next",
        scannedSkillMd: `---\nname: ${scannedSkillSlug}\n---\n# Scanned skill`,
        flaggedPluginStorageId: "storage:plugin",
        flaggedPluginReadme: "# Flagged plugin",
        scannedPluginStorageId: "storage:scanned-plugin",
        scannedPluginReadme: "# Scanned plugin",
      } as never,
    )) as { storageIdsToDelete?: string[] };
    expect(deduplicatedReseedResult.storageIdsToDelete).toEqual([]);
    expect(fixtureStorageId(flaggedSkillSlug)).toBe("storage:skill-next");
    expect(fixtureStorageId(scannedSkillSlug)).toBe("storage:scanned-skill-next");
    expect(tables.users).toHaveLength(1);
    expect(tables.users?.[0]).toEqual(expect.objectContaining({ handle: "fuller-stack-dev" }));
    const seededSkills = tables.skills?.filter((skill) => skill._id !== staleProofSkillId);
    expect(
      seededSkills?.map((skill) => String(skill.slug)).sort((a, b) => a.localeCompare(b)),
    ).toEqual([
      scannedSkillSlug,
      flaggedSkillSlug,
      "local-truncation-plugin-runtime-integration-skill",
    ]);
    expect(seededSkills?.every((skill) => skill.ownerUserId === userId)).toBe(true);
    expect(
      tables.packages?.map((pkg) => String(pkg.name)).sort((a, b) => a.localeCompare(b)),
    ).toEqual([flaggedPluginName, scannedPluginName, "local-truncation-runtime-plugin"]);
    expect(tables.packages?.every((pkg) => pkg.ownerUserId === userId)).toBe(true);
    expect(tables.packages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: scannedPluginName,
          icon: "https://cdn.simpleicons.org/github/111111",
          latestVersionSummary: expect.objectContaining({
            icon: "https://cdn.simpleicons.org/github/111111",
          }),
        }),
      ]),
    );
    expect(tables.packageReleases).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          packageId: expect.stringMatching(/^packages:/),
          icon: "https://cdn.simpleicons.org/github/111111",
        }),
      ]),
    );
    const scannedPackageId = tables.packages?.find((pkg) => pkg.name === scannedPluginName)?._id;
    const scannedPackageDailyStats = (tables.packageDailyStats ?? []).filter(
      (row) => row.packageId === scannedPackageId,
    );
    expect(tables.packageDailyStats).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          packageId: scannedPackageId,
        }),
      ]),
    );
    expect(scannedPackageDailyStats.reduce((sum, row) => sum + Number(row.downloads), 0)).toBe(7);
    expect(tables.packageInspectorWarnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          packageName: scannedPluginName,
          findingKind: "warning",
          code: "legacy-before-agent-start",
          targetOpenClawVersion: "2026.3.24-beta.2",
          authorRemediation: {
            summary: "Replace the legacy before_agent_start hook with the current lifecycle API.",
          },
        }),
        expect.objectContaining({
          packageName: scannedPluginName,
          findingKind: "error",
          code: "missing-expected-seam",
          scanSource: "nightly",
          targetOpenClawVersion: "2026.4.0",
          authorRemediation: {
            summary: "Replace registerTool with an API available in the selected OpenClaw version.",
          },
        }),
      ]),
    );
  });

  it("retires legacy @local-owner seed publishers so dev-auth users can claim the handle", async () => {
    const { db, tables } = createDb();
    const legacyUserId = (await db.insert("users", {
      handle: "Local Owner",
      displayName: "Local Owner",
      role: "user",
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"users">;
    const legacyPublisherId = (await db.insert("publishers", {
      kind: "user",
      handle: "local-owner",
      displayName: "Local Owner",
      linkedUserId: legacyUserId,
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"publishers">;
    await db.patch(legacyUserId, { personalPublisherId: legacyPublisherId });
    await db.insert("publisherMembers", {
      publisherId: legacyPublisherId,
      userId: legacyUserId,
      role: "owner",
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert("packages", {
      name: "local-scanned-runtime-plugin",
      normalizedName: "local-scanned-runtime-plugin",
      ownerUserId: legacyUserId,
      ownerPublisherId: legacyPublisherId,
      softDeletedAt: undefined,
      createdAt: 1,
      updatedAt: 1,
    });

    await seedLocalModerationFixturesHandler(
      createMutationCtx(db) as never,
      {
        flaggedSkillStorageId: "storage:skill",
        flaggedSkillMd: "# Flagged skill",
        scannedSkillStorageId: "storage:scanned-skill",
        scannedSkillMd: "# Scanned skill",
        flaggedPluginStorageId: "storage:plugin",
        flaggedPluginReadme: "# Flagged plugin",
        scannedPluginStorageId: "storage:scanned-plugin",
        scannedPluginReadme: "# Scanned plugin",
      } as never,
    );

    expect(tables.publishers?.some((publisher) => publisher.handle === "local-owner")).toBe(false);
    expect(tables.publishers).toContainEqual(
      expect.objectContaining({
        _id: legacyPublisherId,
        handle: expect.stringMatching(/^legacy-local-owner-/),
        deactivatedAt: expect.any(Number),
        deletedAt: expect.any(Number),
      }),
    );
    expect(
      tables.packages?.find((pkg) => pkg.name === "local-scanned-runtime-plugin")?.ownerPublisherId,
    ).not.toBe(legacyPublisherId);
  });

  it("adopts a legacy @local publisher instead of creating a conflicting seed user", async () => {
    const { db, tables } = createDb();
    const legacyUserId = (await db.insert("users", {
      handle: "Local Owner",
      displayName: "Local Owner",
      name: "Local Owner",
      role: "user",
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"users">;
    const legacyPublisherId = (await db.insert("publishers", {
      kind: "user",
      handle: "local",
      displayName: "Local Owner",
      linkedUserId: legacyUserId,
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"publishers">;
    await db.patch(legacyUserId, { personalPublisherId: legacyPublisherId });
    await db.insert("publisherMembers", {
      publisherId: legacyPublisherId,
      userId: legacyUserId,
      role: "owner",
      createdAt: 1,
      updatedAt: 1,
    });

    await seedLocalModerationFixturesHandler(
      createMutationCtx(db) as never,
      {
        flaggedSkillStorageId: "storage:skill",
        flaggedSkillMd: "# Flagged skill",
        scannedSkillStorageId: "storage:scanned-skill",
        scannedSkillMd: "# Scanned skill",
        flaggedPluginStorageId: "storage:plugin",
        flaggedPluginReadme: "# Flagged plugin",
        scannedPluginStorageId: "storage:scanned-plugin",
        scannedPluginReadme: "# Scanned plugin",
      } as never,
    );

    expect(tables.users).toHaveLength(1);
    expect(tables.users?.[0]).toEqual(
      expect.objectContaining({
        _id: legacyUserId,
        handle: "local",
        role: "admin",
        personalPublisherId: legacyPublisherId,
      }),
    );
    expect(tables.publishers?.filter((publisher) => publisher.handle === "local")).toHaveLength(1);
  });

  it("resets core skill fixtures without stale badges or embedding maps", async () => {
    const { db, tables } = createDb();

    await seedSkillMutationHandler(
      createMutationCtx(db) as never,
      seedSkillArgs("storage:first") as never,
    );
    await seedSkillMutationHandler(
      createMutationCtx(db) as never,
      { ...seedSkillArgs("storage:second"), reset: true } as never,
    );

    expect(tables.skills).toHaveLength(1);
    expect(tables.skillVersions).toHaveLength(1);
    expect(tables.skillEmbeddings).toHaveLength(1);
    expect(tables.embeddingSkillMap).toHaveLength(1);
    expect(tables.skillBadges).toHaveLength(1);
    expect(tables.skills?.[0]?.latestVersionSummary).toBeUndefined();
    expect(tables.skillVersions?.[0]).toEqual(
      expect.objectContaining({
        parsed: expect.objectContaining({
          clawdis: expect.objectContaining({
            os: ["linux"],
            nix: expect.objectContaining({ systems: ["x86_64-linux"] }),
          }),
        }),
      }),
    );
  });

  it("resets moderation plugin fixtures without stale package badges", async () => {
    const { db, tables, operations } = createDb();
    const args = {
      flaggedSkillStorageId: "storage:flagged-skill",
      flaggedSkillMd: "# Flagged skill",
      scannedSkillStorageId: "storage:scanned-skill",
      scannedSkillMd: "# Scanned skill",
      flaggedPluginStorageId: "storage:flagged-plugin",
      flaggedPluginReadme: "# Flagged plugin",
      scannedPluginStorageId: "storage:scanned-plugin",
      scannedPluginReadme: "# Scanned plugin",
    };

    await seedLocalModerationFixturesHandler(createMutationCtx(db) as never, args as never);
    const oldPackage = tables.packages?.find((pkg) => pkg.name === "local-scanned-runtime-plugin");
    const oldPackageId = oldPackage?._id;
    const oldReleaseId = oldPackage?.latestReleaseId;
    expect(oldPackageId).toBeDefined();
    expect(oldReleaseId).toBeDefined();
    await db.insert("packageBadges", {
      packageId: oldPackageId,
      kind: "highlighted",
      byUserId: oldPackage?.ownerUserId,
      at: 1,
    });

    await seedLocalModerationFixturesHandler(
      createMutationCtx(db) as never,
      { ...args, reset: true } as never,
    );

    expect(tables.packages).toHaveLength(3);
    expect(tables.packageReleases).toHaveLength(3);
    expect(tables.packageBadges).toHaveLength(0);
    const oldPackageDeleteIndex = operations.findIndex(
      (op) => op.table === "packages" && op.id === oldPackageId,
    );
    const oldReleaseDeleteIndex = operations.findIndex(
      (op) => op.table === "packageReleases" && op.id === oldReleaseId,
    );
    expect(oldPackageDeleteIndex).toBeGreaterThanOrEqual(0);
    expect(oldReleaseDeleteIndex).toBeGreaterThan(oldPackageDeleteIndex);
  });

  it("seeds repeatable official creator fixtures with featured skills and plugins", async () => {
    const { db, tables } = createDb();
    const userId = (await db.insert("users", {
      handle: "local-corpus-owner",
      displayName: "Corpus Owner",
      role: "user",
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"users">;
    const sourcePublisherId = (await db.insert("publishers", {
      kind: "user",
      handle: "local-corpus-owner",
      displayName: "Corpus Owner",
      linkedUserId: userId,
      publishedSkills: 1,
      publishedPackages: 1,
      totalInstalls: 12,
      totalDownloads: 24,
      totalStars: 6,
      skillTotalInstalls: 5,
      skillTotalDownloads: 10,
      skillTotalStars: 2,
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"publishers">;
    const skillId = (await db.insert("skills", {
      slug: "presentation-skill",
      displayName: "Presentation Skill",
      ownerUserId: userId,
      ownerPublisherId: sourcePublisherId,
      latestVersionId: undefined,
      tags: {},
      badges: { highlighted: undefined, redactionApproved: undefined },
      softDeletedAt: undefined,
      statsDownloads: 10,
      statsStars: 2,
      statsInstallsCurrent: 3,
      statsInstallsAllTime: 5,
      stats: {
        downloads: 10,
        installsCurrent: 3,
        installsAllTime: 5,
        stars: 2,
        versions: 0,
        comments: 0,
      },
      createdAt: 1,
      updatedAt: 1,
    })) as Id<"skills">;
    const skillVersionId = (await db.insert("skillVersions", {
      skillId,
      version: "1.0.0",
      changelog: "Presentation fixture.",
      files: [],
      parsed: { frontmatter: {}, metadata: {} },
      createdBy: userId,
      createdAt: 1,
      softDeletedAt: undefined,
    })) as Id<"skillVersions">;
    await db.patch(skillId, {
      latestVersionId: skillVersionId,
      tags: { latest: skillVersionId },
      stats: {
        downloads: 10,
        installsCurrent: 3,
        installsAllTime: 5,
        stars: 2,
        versions: 1,
        comments: 0,
      },
    });
    const packageId = (await db.insert("packages", {
      ...createPackageSeedDefaults(),
      name: "presentation-plugin",
      normalizedName: "presentation-plugin",
      displayName: "Presentation Plugin",
      ownerUserId: userId,
      ownerPublisherId: sourcePublisherId,
      runtimeId: "presentation-plugin",
      stats: { downloads: 14, installs: 7, stars: 4, versions: 1 },
      softDeletedAt: undefined,
    })) as Id<"packages">;
    const args = {
      orgs: [
        {
          sourceOwnerHandle: "local-corpus-owner",
          handle: "catalog-atlas",
          displayName: "Atlas Automation",
          bio: "Synthetic official creator.",
          image: "https://example.invalid/atlas.svg",
          skillSlug: "presentation-skill",
          packageName: "presentation-plugin",
          featured: true,
        },
      ],
    };

    await seedCatalogPresentationFixturesHandler(createMutationCtx(db) as never, args as never);
    await seedCatalogPresentationFixturesHandler(createMutationCtx(db) as never, args as never);

    const org = tables.publishers?.find((publisher) => publisher.handle === "catalog-atlas");
    expect(org).toEqual(
      expect.objectContaining({
        kind: "org",
        displayName: "Atlas Automation",
        publishedSkills: 1,
        publishedPackages: 1,
        totalInstalls: 12,
      }),
    );
    expect(tables.officialPublishers).toHaveLength(1);
    expect(tables.publisherMembers).toHaveLength(1);
    expect(tables.skills?.find((skill) => skill._id === skillId)?.ownerPublisherId).toBe(org?._id);
    expect(tables.packages?.find((pkg) => pkg._id === packageId)?.ownerPublisherId).toBe(org?._id);
    expect(tables.skillBadges).toEqual([expect.objectContaining({ skillId, kind: "highlighted" })]);
    expect(tables.packageBadges).toEqual([
      expect.objectContaining({ packageId, kind: "highlighted" }),
    ]);
  });
});
