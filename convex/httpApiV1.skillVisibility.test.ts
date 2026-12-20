/* @vitest-environment node */
import { getFunctionName } from "convex/server";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import type { ApplyRateLimitResult } from "./lib/httpRateLimit";
import { buildBundleFingerprint } from "./lib/skillCards";

const applyRateLimit = vi.hoisted(() =>
  vi.fn(async (): Promise<ApplyRateLimitResult> => ({ ok: true, headers: {} })),
);
vi.mock("./lib/httpRateLimit", () => ({
  applyRateLimit,
}));
vi.mock("./lib/apiTokenAuth", () => ({
  requireApiTokenUser: async () => ({ userId: "users:reader", user: { role: "user" } }),
  getOptionalApiTokenUserId: async () => null,
}));
vi.mock("./skills", () => ({ publishVersionForUser: vi.fn() }));

const { resolvePublicSkillVersions } = await import("./httpApiV1/shared");
const { exportSkillsV1Handler, skillsGetRouterV1Handler } = await import("./httpApiV1/skillsV1");
const { listSkillsV1Handler } = await import("./httpApiV1/skillDiscoveryV1");

const skillId = "skills:catalog" as Id<"skills">;
const ids = {
  published: "skillVersions:published",
  legacy: "skillVersions:legacy",
  pending: "skillVersions:pending",
  blocked: "skillVersions:blocked",
  deleted: "skillVersions:deleted",
  foreign: "skillVersions:foreign",
  ownerDeleted: "skillVersions:ownerDeleted",
} as const;

function fixture(selected: keyof typeof ids = "published") {
  const fingerprints: Record<string, { kind: string; fingerprint: string }[]> = {};
  const versions = Object.fromEntries(
    Object.entries(ids).map(([kind, id], index) => [
      id,
      {
        _id: id,
        _creationTime: 1,
        createdBy: "users:owner" as Id<"users">,
        skillId: kind === "foreign" ? "skills:other" : skillId,
        version: `1.0.${index}`,
        createdAt: 1,
        changelog: `${kind} change`,
        ...(kind === "legacy"
          ? {}
          : { publicationStatus: kind === "pending" || kind === "blocked" ? kind : "published" }),
        ...(kind === "deleted" ? { softDeletedAt: 2 } : {}),
        ...(kind === "ownerDeleted" ? { ownerDeletedAt: 2 } : {}),
        llmAnalysis: { status: "completed", verdict: "benign" },
        files: [
          { path: "SKILL.md", size: 12, storageId: `_storage:${kind}`, sha256: "a".repeat(64) },
        ],
        parsed: { description: `${kind} description` },
      },
    ]),
  ) as unknown as Record<string, Doc<"skillVersions">>;
  const skill = {
    _id: skillId,
    slug: "catalog",
    displayName: "Catalog",
    ownerUserId: "users:owner",
    latestVersionId: ids[selected],
    tags: { latest: ids[selected], stable: ids.legacy },
    stats: { downloads: 0, stars: 0, versions: 2, comments: 0 },
    createdAt: 1,
    updatedAt: 2,
  } as unknown as Doc<"skills">;
  // Model the checked-query contract independently of the HTTP adapter:
  // only these two fixture IDs are eligible; raw queries return every row.
  function selection(args: Record<string, unknown>) {
    const id = (args.versionId ??
      (args.version
        ? Object.values(versions).find((v) => v.version === args.version)?._id
        : args.tag
          ? skill.tags[args.tag as string]
          : skill.latestVersionId)) as string | undefined;
    if (id === ids.deleted || id === ids.ownerDeleted) return { status: "deleted" };
    if (args.skillId !== skillId || (id !== ids.published && id !== ids.legacy))
      return { status: "not_found" };
    return { status: "available", skill, version: versions[id] };
  }
  const runQuery = vi.fn(async (ref: unknown, args: Record<string, unknown>) => {
    const name = getFunctionName(ref as never);
    if (name === "skills:getPublicVersionSelectionInternal") return selection(args);
    if (name === "skills:getPublicVersionSelectionsInternal")
      return (args.selections as Record<string, unknown>[]).map(selection);
    if (name === "skills:getBySlug" || name === "skills:getVerifyTargetBySlugInternal") {
      return {
        skill,
        latestVersion:
          selected === "published" || selected === "legacy" ? versions[ids[selected]] : null,
        owner: { handle: "owner" },
        moderationInfo: null,
      };
    }
    if (name === "skills:listPublicApiPageV1") {
      const current = versions[ids[selected]];
      return {
        items: [
          {
            skill,
            ownerHandle: "owner",
            latestVersion: {
              _id: current._id,
              skillId,
              version: current.version,
              createdAt: current.createdAt,
              changelog: current.changelog,
              parsed: current.parsed,
            },
          },
        ],
        nextCursor: null,
      };
    }
    if (name === "skills:listByDateRange")
      return { page: [{ ...skill, skillId }], nextCursor: null, hasMore: false };
    if (name === "skills:getVersionsByIdsInternal")
      return (args.versionIds as string[]).map((id) => versions[id] ?? null);
    if (name === "skills:getVersionByIdInternal" || name === "skills:getVersionById")
      return versions[args.versionId as string] ?? null;
    if (
      name === "skills:getVersionBySkillAndVersionInternal" ||
      name === "skills:getVersionBySkillAndVersion"
    )
      return Object.values(versions).find((v) => v.version === args.version) ?? null;
    if (name === "skills:listVersionFingerprintsInternal")
      return fingerprints[args.skillVersionId as string] ?? [];
    return null;
  });
  const storage = {
    get: vi.fn(
      async (_storageId: Id<"_storage">): Promise<Blob | null> => new Blob(["private body"]),
    ),
    getUrl: vi.fn(async () => "https://example.invalid/artifact"),
  };
  const ctx = { runQuery, storage } as unknown as ActionCtx;
  return { ctx, runQuery, storage, skill, versions, fingerprints };
}

function request(path: string) {
  return new Request(`https://example.com/api/v1/skills/${path}`);
}

async function withGeneratedCard(f: ReturnType<typeof fixture>, kind: keyof typeof ids, size = 9) {
  const storageId = "_storage:card" as Id<"_storage">;
  const version = f.versions[ids[kind]];
  version.files.push({ path: "skill-card.md", size, storageId, sha256: "c".repeat(64) });
  f.fingerprints[version._id] = [
    { kind: "generated-bundle", fingerprint: await buildBundleFingerprint(version.files) },
  ];
  f.storage.get.mockImplementation(
    async (id) => new Blob([id === storageId ? "card text" : "private body"]),
  );
  return storageId;
}

describe("opt-in skill inspection", () => {
  it("enforces the existing read limiter before any skill lookup", async () => {
    const f = fixture();
    const denied = new Response("Rate limit exceeded", { status: 429 });
    applyRateLimit.mockResolvedValueOnce({ ok: false, response: denied });
    const req = request("catalog?include=inspection&version=1.0.0");
    expect(await skillsGetRouterV1Handler(f.ctx, req)).toBe(denied);
    expect(applyRateLimit).toHaveBeenLastCalledWith(f.ctx, req, "read");
    expect(f.runQuery).not.toHaveBeenCalled();
  });

  it("does not change cache semantics for requests carrying credentials", async () => {
    const f = fixture();
    for (const search of ["", "?include=inspection"]) {
      const req = new Request(request(`catalog${search}`), {
        headers: { Cookie: "viewer=present" },
      });
      const response = await skillsGetRouterV1Handler(f.ctx, req);
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    }
  });

  it.each([undefined, "1.0.1"])("inspects exactly the selected release (%s)", async (exact) => {
    const f = fixture();
    const selectedVersion = exact ?? "1.0.0";
    await withGeneratedCard(f, exact ? "legacy" : "published");
    const legacy = await skillsGetRouterV1Handler(
      f.ctx,
      request(`catalog?ownerHandle=owner&version=${selectedVersion}`),
    );
    const plain = await legacy.json();
    expect(plain).not.toHaveProperty("inspection");
    expect(plain.latestVersion.version).toBe("1.0.0");
    expect(legacy.headers.get("Cache-Control")).toContain("s-maxage=60");
    f.runQuery.mockClear();

    const response = await skillsGetRouterV1Handler(
      f.ctx,
      request(`catalog?include=inspection&ownerHandle=owner${exact ? `&version=${exact}` : ""}`),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const { inspection, ...metadata } = await response.json();
    expect(metadata).toEqual(plain);
    expect(inspection).toEqual({
      release: {
        ok: true,
        version: {
          version: selectedVersion,
          createdAt: 1,
          changelog: exact ? "legacy change" : "published change",
          security: expect.objectContaining({ status: "clean" }),
        },
      },
      card: { ok: true, content: "card text" },
    });
    const calls = (fn: string) =>
      f.runQuery.mock.calls
        .filter(([ref]) => getFunctionName(ref as never) === fn)
        .map(([, args]) => args);
    expect(calls("skills:getBySlug")).toEqual([{ slug: "catalog", ownerHandle: "owner" }]);
    expect(calls("skills:getPublicVersionSelectionInternal")).toEqual(
      expect.arrayContaining([{ skillId, version: selectedVersion }]),
    );
    expect(calls("skills:getPublicVersionSelectionInternal")).toHaveLength(exact ? 2 : 1);
  });

  it("has no inspection selection when latest is unavailable, but can inspect an older published release", async () => {
    const f = fixture("pending");
    const response = await skillsGetRouterV1Handler(f.ctx, request("catalog?include=inspection"));
    expect((await response.json()).inspection).toEqual({ release: null, card: null });
    const historical = await skillsGetRouterV1Handler(
      f.ctx,
      request("catalog?include=inspection&version=1.0.1"),
    );
    expect((await historical.json()).inspection.release).toMatchObject({
      ok: true,
      version: { version: "1.0.1" },
    });
  });

  it.each(["pending", "blocked", "foreign", "deleted", "ownerDeleted"] as const)(
    "retains distinct metadata and card errors for %s releases",
    async (kind) => {
      const f = fixture(kind);
      const version = f.versions[ids[kind]].version;
      const response = await skillsGetRouterV1Handler(
        f.ctx,
        request(`catalog?include=inspection&version=${version}`),
      );
      const deleted = kind === "deleted" || kind === "ownerDeleted";
      expect(response.status).toBe(200);
      expect((await response.json()).inspection).toEqual({
        release: { ok: false, status: 404, message: "Version not found" },
        card: deleted
          ? { ok: false, status: 410, message: "Version not available" }
          : { ok: false, status: 404, message: "Version not found" },
      });
      expect(f.storage.get).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["oversized", 413, "File exceeds 200KB limit"],
    ["missing", 410, "File missing in storage"],
    ["error", 503, "ClawHub backend is temporarily unavailable."],
    [
      "malicious",
      403,
      "Blocked: this skill version has been flagged as malicious by ClawScan and cannot be downloaded.",
    ],
  ] as const)("keeps release metadata when the card is %s", async (problem, status, message) => {
    const f = fixture();
    const cardId = await withGeneratedCard(
      f,
      "published",
      problem === "oversized" ? 200 * 1024 + 1 : 9,
    );
    if (problem === "malicious") {
      f.versions[ids.published].llmAnalysis = {
        status: "completed",
        verdict: "malicious",
      } as never;
    }
    if (problem === "missing" || problem === "error") {
      f.storage.get.mockImplementation(async (id) => {
        if (id !== cardId) return new Blob(["private body"]);
        if (problem === "error") throw new Error("internal storage details");
        return null;
      });
    }
    const response = await skillsGetRouterV1Handler(f.ctx, request("catalog?include=inspection"));
    expect(response.status).toBe(200);
    expect((await response.json()).inspection).toMatchObject({
      release: { ok: true, version: { version: "1.0.0" } },
      card: { ok: false, status, message },
    });
    if (problem === "oversized" || problem === "malicious") {
      expect(f.storage.get).not.toHaveBeenCalledWith(cardId);
    }
  });
});

describe("skill HTTP publication boundaries", () => {
  it.each(["pending", "blocked"] as const)(
    "omits %s latest and non-latest tags",
    async (status) => {
      const f = fixture(status);
      const hiddenId = ids[status] as Id<"skillVersions">;
      const result = await resolvePublicSkillVersions(f.ctx, [
        {
          skillId,
          tags: {
            latest: hiddenId,
            candidate: hiddenId,
            stable: ids.legacy as Id<"skillVersions">,
          },
        },
      ]);
      expect(result).toEqual([{ tags: { stable: "1.0.1" }, latestVersion: null }]);
    },
  );

  it.each(["pending", "blocked", "foreign", "deleted"] as const)(
    "does not fall back to raw %s README content",
    async (status) => {
      const f = fixture(status);
      const response = await skillsGetRouterV1Handler(f.ctx, request("catalog"));
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.skill.description).toBeNull();
      expect(body.latestVersion).toBeNull();
      expect(body.skill.tags).toEqual({ stable: "1.0.1" });
      expect(JSON.stringify(body)).not.toContain(ids[status]);
      expect(f.storage.get).not.toHaveBeenCalled();
    },
  );

  it.each(["pending", "blocked", "foreign", "deleted"] as const)(
    "excludes %s export artifacts before storage or signing",
    async (status) => {
      const f = fixture(status);
      const response = await exportSkillsV1Handler(f.ctx, request("export?startDate=1&endDate=2"));
      expect(response.status).toBe(200);
      const zip = unzipSync(new Uint8Array(await response.arrayBuffer()));
      expect(Object.keys(zip).some((path) => path.endsWith("SKILL.md"))).toBe(false);
      expect(
        Object.values(zip)
          .map((bytes) => strFromU8(bytes))
          .join("\n"),
      ).not.toContain("private body");
      expect(f.storage.get).not.toHaveBeenCalled();
      expect(f.storage.getUrl).not.toHaveBeenCalled();
      expect(
        Object.values(zip)
          .map((bytes) => strFromU8(bytes))
          .join("\n"),
      ).not.toContain(ids[status]);
    },
  );

  it("does not serve latest file bytes for an unknown tag", async () => {
    const f = fixture();
    const response = await skillsGetRouterV1Handler(
      f.ctx,
      request("catalog/file?path=SKILL.md&tag=missing"),
    );
    expect(response.status).toBe(404);
    expect(f.storage.get).not.toHaveBeenCalled();
  });

  it.each(["published", "legacy"] as const)("retains %s file and export bytes", async (status) => {
    const f = fixture(status);
    const response = await skillsGetRouterV1Handler(f.ctx, request("catalog/file?path=SKILL.md"));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("private body");
    const exported = await exportSkillsV1Handler(f.ctx, request("export?startDate=1&endDate=2"));
    expect(exported.status).toBe(200);
    const zip = unzipSync(new Uint8Array(await exported.arrayBuffer()));
    expect(
      Object.entries(zip).some(
        ([path, bytes]) => path.endsWith("SKILL.md") && strFromU8(bytes) === "private body",
      ),
    ).toBe(true);
  });

  it.each(["pending", "blocked", "foreign", "deleted", "ownerDeleted"] as const)(
    "keeps %s selections out of file, card, version, scan and verification responses",
    async (status) => {
      const f = fixture(status);
      const version = f.versions[ids[status]].version;
      for (const route of [
        `file?path=SKILL.md&version=${version}`,
        `card?version=${version}`,
        `versions/${version}`,
        `scan?version=${version}`,
        `verify?version=${version}`,
      ]) {
        const response = await skillsGetRouterV1Handler(f.ctx, request(`catalog/${route}`));
        const deleted = status === "deleted" || status === "ownerDeleted";
        const metadata = route.startsWith("versions/") || route.startsWith("scan?");
        expect(response.status, route).toBe(deleted && !metadata ? 410 : 404);
      }
      expect(f.storage.get).not.toHaveBeenCalled();
    },
  );

  it("keeps published scan metadata inspectable while denying malicious file bytes", async () => {
    const f = fixture();
    f.versions[ids.published].llmAnalysis = { status: "completed", verdict: "malicious" } as never;
    const verified = await skillsGetRouterV1Handler(f.ctx, request("catalog/verify"));
    expect(verified.status).toBe(200);
    expect((await verified.json()).artifact.files).toHaveLength(1);
    const download = await skillsGetRouterV1Handler(f.ctx, request("catalog/file?path=SKILL.md"));
    expect(download.status).toBe(403);
    expect(f.storage.get).not.toHaveBeenCalled();
  });

  it("retains an older published file when a newer version is blocked", async () => {
    const f = fixture("blocked");
    Object.assign(f.skill, {
      moderationVerdict: "malicious",
      moderationSourceVersionId: ids.blocked,
    });
    const response = await skillsGetRouterV1Handler(
      f.ctx,
      request("catalog/file?path=SKILL.md&tag=stable"),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("private body");
  });

  it("bounds full-document tag batches and preserves parent association", async () => {
    const selections = Array.from({ length: 12 }, (_, index) => ({
      skillId: `skills:${index}` as Id<"skills">,
      versionId: `skillVersions:${index === 1 ? 0 : index}` as Id<"skillVersions">,
    }));
    const runQuery = vi.fn(async (_ref: unknown, args: { selections: typeof selections }) =>
      args.selections.map(({ skillId: parentId, versionId }) =>
        parentId === "skills:1"
          ? { status: "not_found" }
          : {
              status: "available",
              skill: { _id: parentId, tags: { latest: versionId } },
              version: { _id: versionId, skillId: parentId, version: "1.0.0" },
            },
      ),
    );
    const result = await resolvePublicSkillVersions(
      { runQuery } as unknown as ActionCtx,
      selections.map(({ skillId: parentId, versionId }) => ({
        skillId: parentId,
        tags: { latest: versionId },
      })),
    );
    expect(result).toEqual(
      selections.map((_, index) => ({
        tags: index === 1 ? {} : { latest: "1.0.0" },
        latestVersion: null,
      })),
    );
    expect(runQuery).toHaveBeenCalledTimes(3);
    expect(runQuery.mock.calls.map(([, args]) => args.selections.length)).toEqual([5, 5, 2]);
  });

  it("does not trust a cached latest tag projection without publication state", async () => {
    const f = fixture("pending");
    const pendingId = ids.pending as Id<"skillVersions">;
    const tags = await resolvePublicSkillVersions(f.ctx, [
      { skillId, tags: { latest: pendingId } },
    ]);
    expect(tags).toEqual([{ tags: {}, latestVersion: null }]);
  });

  it.each(["pending", "blocked", "deleted", "foreign"] as const)(
    "does not serialize a stale %s list summary",
    async (status) => {
      const f = fixture(status);
      const response = await listSkillsV1Handler(f.ctx, request("?limit=1"));
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.items[0].latestVersion).toBeNull();
      expect(body.items[0].description).toBeNull();
      expect(body.items[0].tags).toEqual({ stable: "1.0.1" });
      expect(JSON.stringify(body)).not.toContain(f.versions[ids[status]].version);
    },
  );
});
