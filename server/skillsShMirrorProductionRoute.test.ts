/* @vitest-environment node */

import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getHeaderMock = vi.fn();
const getVercelOidcTokenMock = vi.fn();
const readBodyMock = vi.fn();
const buildProofSnapshotIdMock = vi.fn();
const measureProofSourceMock = vi.fn();
const parseProofSnapshotIdMock = vi.fn();
const productionPolicyMock = vi.fn();
const resolveConvexProxyEnvMock = vi.fn();

vi.mock("h3", () => ({
  defineEventHandler: (handler: unknown) => handler,
  getHeader: (...args: unknown[]) => getHeaderMock(...args),
  readBody: (...args: unknown[]) => readBodyMock(...args),
}));

vi.mock("@vercel/oidc", () => ({
  getVercelOidcToken: (...args: unknown[]) => getVercelOidcTokenMock(...args),
}));

vi.mock("./convexProxy", () => ({
  resolveConvexProxyEnv: (...args: unknown[]) => resolveConvexProxyEnvMock(...args),
}));

vi.mock("./skillsShMirrorProof", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./skillsShMirrorProof")>()),
  buildSkillsShMirrorProofSnapshotId: (...args: unknown[]) => buildProofSnapshotIdMock(...args),
  parseSkillsShMirrorProofSnapshotId: (...args: unknown[]) => parseProofSnapshotIdMock(...args),
}));

vi.mock("./skillsShCatalogSource", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./skillsShCatalogSource")>()),
  fetchSkillsShMirrorControlledBatch: vi.fn(),
  getSkillsShCatalogProductionSourcePolicy: (...args: unknown[]) => productionPolicyMock(...args),
  getSkillsShCatalogTestSourcePolicy: vi.fn(),
  measureSkillsShMirrorProofSource: (...args: unknown[]) => measureProofSourceMock(...args),
  measureSkillsShTrendingSource: vi.fn(),
  skillsShSourceRetryAfterSeconds: vi.fn(() => null),
}));

vi.mock("./skillsShMirrorClassification", () => ({
  buildSkillsShMirrorReplayRows: vi.fn(),
  enrichSkillsShMirrorClassifications: (rows: unknown) => rows,
}));

describe("skills.sh production mirror route", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.resetModules();
    getHeaderMock.mockReset();
    getVercelOidcTokenMock.mockReset();
    readBodyMock.mockReset();
    buildProofSnapshotIdMock.mockReset();
    measureProofSourceMock.mockReset();
    parseProofSnapshotIdMock.mockReset();
    productionPolicyMock.mockReset();
    resolveConvexProxyEnvMock.mockReset();
    resolveConvexProxyEnvMock.mockImplementation((env) => env);
    productionPolicyMock.mockReturnValue({ allowed: true, environment: "production" });
    getHeaderMock.mockReturnValue("Bearer github-actions-oidc");
    getVercelOidcTokenMock.mockResolvedValue("vercel-production-oidc");
    buildProofSnapshotIdMock.mockReturnValue("skills-sh:proof:production");
    parseProofSnapshotIdMock.mockReturnValue({
      catalogTotal: 9_575,
      controlledExternalIds: [],
      controlledOverlayExternalIds: [],
      controlledSupplementExternalIds: [],
      sourceSnapshotHash: "a".repeat(64),
    });
  });

  it("forwards the GitHub Actions OIDC token only to the exact production operator", async () => {
    readBodyMock.mockResolvedValue({ operation: "status" });
    const convexFetch = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://wry-manatee-359.convex.site/api/v1/operator/skills-sh/mirror");
      expect(init.headers).toMatchObject({
        Authorization: "Bearer github-actions-oidc",
      });
      expect(JSON.parse(String(init.body))).toEqual({ operation: "mirror-status" });
      return new Response(JSON.stringify({ control: null, runs: [] }));
    });
    vi.stubGlobal("fetch", convexFetch);

    const handler = (await import("./routes/ops/skills-sh/mirror.post")).default;
    const response = (await handler({} as never)) as Response;

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ control: null, runs: [] });
    expect(productionPolicyMock).toHaveBeenCalledOnce();
    expect(convexFetch).toHaveBeenCalledOnce();
  });

  it("validates production source policy against bundled frontend identity", async () => {
    const resolvedEnv = {
      VERCEL_ENV: "production",
      VITE_CLAWHUB_DEPLOY_ENV: "production",
      VITE_CONVEX_URL: "https://wry-manatee-359.convex.cloud",
    };
    resolveConvexProxyEnvMock.mockReturnValue(resolvedEnv);
    readBodyMock.mockResolvedValue({ operation: "status" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ control: null, runs: [] }))),
    );

    const handler = (await import("./routes/ops/skills-sh/mirror.post")).default;
    const response = (await handler({} as never)) as Response;

    expect(response.status).toBe(200);
    expect(resolveConvexProxyEnvMock).toHaveBeenCalledWith(process.env);
    expect(productionPolicyMock).toHaveBeenCalledWith(resolvedEnv);
  });

  it("fails closed before the operator call when the production source policy is not exact", async () => {
    productionPolicyMock.mockReturnValue({
      allowed: false,
      environment: "production",
      reason: "wrong production backend",
    });
    readBodyMock.mockResolvedValue({ operation: "status" });
    const convexFetch = vi.fn();
    vi.stubGlobal("fetch", convexFetch);

    const handler = (await import("./routes/ops/skills-sh/mirror.post")).default;
    const response = (await handler({} as never)) as Response;

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
    expect(convexFetch).not.toHaveBeenCalled();
  });

  it("configures production with the production-only confirmation", async () => {
    readBodyMock.mockResolvedValue({
      operation: "configure",
      enabled: true,
      reason: "hourly production sync",
    });
    const convexFetch = vi.fn(async (_url: string, init: RequestInit) => {
      expect(JSON.parse(String(init.body))).toMatchObject({
        operation: "mirror-configure",
        confirm: "enable-skills-sh-mirror-production",
        enabled: true,
        reason: "hourly production sync",
      });
      return new Response(JSON.stringify({ enabled: true }));
    });
    vi.stubGlobal("fetch", convexFetch);

    const handler = (await import("./routes/ops/skills-sh/mirror.post")).default;
    const response = (await handler({} as never)) as Response;

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: true });
  });

  it("measures the raw production corpus without controlled Test supplements", async () => {
    readBodyMock.mockResolvedValue({ operation: "start", reason: "initial hidden import" });
    measureProofSourceMock.mockResolvedValue({
      catalogTotal: 9_575,
      controlledExternalIds: ["patrick-erichsen/skills/html"],
      controlledOverlayExternalIds: [],
      controlledSupplementExternalIds: ["patrick-erichsen/skills/html"],
      sourceRequests: 21,
      sourcePages: [
        {
          page: 0,
          sourceTotal: 9_575,
          pageLength: 500,
          hasMore: true,
          identityHash: "identity",
          contentHash: "content",
          sourceBytes: 100,
          serializedBytes: 120,
          rows: [],
        },
      ],
      evidence: { pagination: { requestedPages: [] } },
    });
    const convexFetch = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (body.operation === "mirror-status") {
        return new Response(JSON.stringify({ runs: [] }));
      }
      if (body.operation === "mirror-source-page-store") {
        return new Response(JSON.stringify({ stored: true }));
      }
      if (body.operation === "mirror-source-summary") {
        return new Response(JSON.stringify({ rows: 500 }));
      }
      expect(body).toMatchObject({
        operation: "mirror-start",
        sourceView: "leaderboard",
        sourceTotal: 9_575,
        snapshotId: "skills-sh:proof:production",
      });
      return new Response(
        JSON.stringify({ runId: "skillsShMirrorRuns:production", status: "running" }),
      );
    });
    vi.stubGlobal("fetch", convexFetch);

    const handler = (await import("./routes/ops/skills-sh/mirror.post")).default;
    const response = (await handler({} as never)) as Response;

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      sourceTotal: 9_575,
      sourceCatalogTotal: 9_575,
      controlledOverlayTotal: 0,
      controlledSupplementTotal: 0,
    });
    expect(buildProofSnapshotIdMock).toHaveBeenCalledWith({
      catalogTotal: 9_575,
      controlledExternalIds: [],
      controlledOverlayExternalIds: [],
      controlledSupplementExternalIds: [],
      evidence: { pagination: { requestedPages: [] } },
    });
  });

  it.each([
    { validLease: true, repositories: 1, stall: false },
    { validLease: false, repositories: 1, stall: false },
    { validLease: true, repositories: 10, stall: true },
  ])(
    "submits $repositories pins after optional lease renewal fails with final lease valid $validLease",
    async ({ validLease, repositories, stall }) => {
      const startedAt = Date.parse("2026-12-24T00:00:00Z");
      vi.useFakeTimers({ toFake: ["Date"], now: startedAt });
      vi.stubEnv("CONVEX_DEPLOYMENT", "prod:wry-manatee-359");
      vi.stubEnv("GITHUB_APP_ID", "");
      vi.stubEnv("GITHUB_TOKEN", "");
      const content = "# Demo\n";
      const commit = "a".repeat(40);
      const tree = "b".repeat(40);
      const rows = Array.from({ length: repositories }, (_, index) => ({
        id: `owner/repo${index}/demo`,
        installUrl: `https://github.com/owner/repo${index}`,
        installs: 1,
        name: "Demo",
        slug: "demo",
        source: `owner/repo${index}`,
        sourceType: "github",
        url: `https://skills.sh/owner/repo${index}/demo`,
      }));
      const { skillsShPageIdentityHash } = await import("./skillsShCatalogSource");
      const page = {
        page: 0,
        sourceTotal: rows.length,
        pageLength: rows.length,
        hasMore: false,
        identityHash: skillsShPageIdentityHash(rows),
        contentHash: "c".repeat(64),
        rows,
      };
      parseProofSnapshotIdMock.mockReturnValue({
        catalogTotal: rows.length,
        controlledOverlayExternalIds: [],
        controlledSupplementExternalIds: [],
        evidence: { pagination: { requestedPages: [{ ...page, count: rows.length }] } },
      });
      readBodyMock.mockResolvedValue({
        operation: "step",
        runId: "skillsShMirrorRuns:production",
        page: 0,
        offset: 0,
      });
      const operations: Array<Record<string, unknown>> = [];
      let pinnedRepositories = 0;
      let pinnedAtDeadlineStart = 0;
      let optionalRequests = 0;
      let renewalStarted: () => void = () => {};
      const renewing = new Promise<void>((resolve) => {
        renewalStarted = resolve;
      });
      let finishRenewal: (response: Response) => void = () => {};
      const stalledRenewal = new Promise<Response>((resolve) => {
        finishRenewal = resolve;
      });
      const publicationDeadline = new AbortController();
      if (stall) {
        const timeout = AbortSignal.timeout.bind(AbortSignal);
        vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
          if (milliseconds !== 15_000) return timeout(milliseconds);
          pinnedAtDeadlineStart = pinnedRepositories;
          return publicationDeadline.signal;
        });
      }
      const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url === "https://wry-manatee-359.convex.site/api/v1/operator/skills-sh/mirror") {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          operations.push(body);
          if (body.operation === "mirror-batch-claim") {
            if (operations.length > 1) {
              renewalStarted();
              return stall
                ? await stalledRenewal
                : new Response("renewal unavailable", { status: 503 });
            }
            return Response.json({
              snapshotId: "snapshot",
              sourceTotal: rows.length,
              sourcePage: page,
            });
          }
          if (body.operation === "mirror-classification-states")
            return Response.json({ states: [] });
          if (body.operation === "mirror-batch")
            return validLease
              ? Response.json({ status: "reconciling" })
              : new Response("lease expired", { status: 409 });
          if (body.operation === "mirror-batch-release") return Response.json({ released: true });
        }
        const row = rows.find((item) => url === `https://skills.sh/api/v1/skills/${item.id}`);
        if (row)
          return Response.json({
            ...row,
            hash: null,
            files: [{ path: "SKILL.md", contents: content }],
          });
        if (rows.some((item) => url === `https://skills.sh/api/v1/skills/audit/${item.id}`))
          return Response.json({ audits: [] });
        const archive = rows.find((item) => url === `${item.installUrl}/archive/HEAD.zip`);
        if (archive)
          return new Response(null, {
            status: 302,
            headers: { location: `https://codeload.github.com/${archive.source}/zip/${commit}` },
          });
        if (
          rows.some(
            (item) =>
              url === `https://api.github.com/repos/${item.source}/git/trees/${commit}?recursive=1`,
          )
        ) {
          pinnedRepositories += 1;
          if (!stall) vi.setSystemTime(startedAt + 61_000);
          const blob = createHash("sha1")
            .update(`blob ${Buffer.byteLength(content)}\0`)
            .update(content)
            .digest("hex");
          return Response.json({
            tree: [
              { path: "skills/demo", type: "tree", sha: tree },
              { path: "skills/demo/SKILL.md", type: "blob", sha: blob },
            ],
          });
        }
        const repository = rows.find(
          (item) => url === `https://api.github.com/repos/${item.source}`,
        );
        if (stall && repository) {
          optionalRequests += 1;
          vi.setSystemTime(startedAt + 61_000);
          return Response.json({
            id: rows.indexOf(repository) + 1,
            private: false,
            visibility: "public",
            full_name: repository.source,
            default_branch: "main",
          });
        }
        throw new Error(`Unexpected request ${url}`);
      });
      vi.stubGlobal("fetch", fetchImpl);

      const handler = (await import("./routes/ops/skills-sh/mirror.post")).default;
      const handling = handler({} as never);
      if (stall) {
        await renewing;
        const pinnedWhenRenewing = pinnedRepositories;
        publicationDeadline.abort();
        await new Promise<void>((resolve) => setImmediate(resolve));
        finishRenewal(new Response("renewal unavailable", { status: 503 }));
        expect(pinnedAtDeadlineStart).toBeGreaterThan(0);
        expect(pinnedAtDeadlineStart).toBeLessThan(repositories);
        expect(pinnedWhenRenewing).toBe(repositories);
        expect(optionalRequests).toBeGreaterThan(0);
      }
      const response = (await handling) as Response;
      const result = await response.json();
      expect(response.status, JSON.stringify(result)).toBe(validLease ? 200 : 502);
      expect(operations.map((operation) => operation.operation)).toEqual([
        "mirror-batch-claim",
        "mirror-batch-claim",
        "mirror-classification-states",
        "mirror-batch",
        ...(validLease ? [] : ["mirror-batch-release"]),
      ]);
      const submitted = operations[3]!;
      expect(submitted).toMatchObject({
        leaseToken: operations[0]!.leaseToken,
        sourceRequests: 4 * repositories + optionalRequests,
        rows: rows.map((row) => ({
          externalId: row.id,
          githubPath: "skills/demo",
          githubCommit: commit,
          githubTreeSha: tree,
        })),
      });
      for (const item of submitted.rows as Array<Record<string, unknown>>)
        expect(item).not.toHaveProperty("githubPublication");
    },
  );

  it("uses distinct production confirmations for activation and rollback", async () => {
    const forwarded: Array<Record<string, unknown>> = [];
    const convexFetch = vi.fn(async (_url: string, init: RequestInit) => {
      forwarded.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ ok: true }));
    });
    vi.stubGlobal("fetch", convexFetch);
    const handler = (await import("./routes/ops/skills-sh/mirror.post")).default;

    readBodyMock.mockResolvedValueOnce({
      operation: "prepare-native-trending",
      reason: "native-only production preflight",
    });
    expect(((await handler({} as never)) as Response).status).toBe(200);

    readBodyMock.mockResolvedValueOnce({
      operation: "verify-activate",
      reason: "verified initial production import",
    });
    expect(((await handler({} as never)) as Response).status).toBe(200);

    readBodyMock.mockResolvedValueOnce({
      operation: "deactivate",
      reason: "systemic production rollback",
    });
    expect(((await handler({} as never)) as Response).status).toBe(200);

    expect(forwarded).toEqual([
      {
        operation: "mirror-prepare-native-trending",
        reason: "native-only production preflight",
        confirm: "deactivate-skills-sh-public-production",
      },
      {
        operation: "mirror-verify-activate",
        reason: "verified initial production import",
        confirm: "activate-skills-sh-public-production",
      },
      {
        operation: "mirror-deactivate-native-trending",
        reason: "systemic production rollback",
        confirm: "deactivate-skills-sh-public-production",
      },
    ]);
  });
});
