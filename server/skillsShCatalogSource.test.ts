/* @vitest-environment node */

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildSkillsShMirrorObservation,
  skillsShPageIdentityHash,
  buildSkillsShMirrorControlledObservation,
  buildSkillsShMirrorDetail,
  buildSkillsShMirrorUpstreamScanners,
  captureSkillsShCatalogTestSnapshot,
  fetchSkillsShCatalogDetail,
  fetchSkillsShMirrorBatch,
  fetchSkillsShMirrorControlledBatch,
  fetchSkillsShCatalogPage,
  getSkillsShCatalogTestSourcePolicy,
  measureSkillsShMirrorProofSource,
  measureSkillsShTrendingSource,
  resolveSkillsShMirrorGitHubPublication,
  resolveSkillsShMirrorGitHubLocators,
  skillsShSourceRetryAfterSeconds,
  SkillsShCatalogOwnerProofRequiredError,
  validateSkillsShCatalogGitHubOwnerProof,
  type SkillsShCatalogListRow,
} from "./skillsShCatalogSource";
import {
  buildSkillsShMirrorProofSnapshotId,
  parseSkillsShMirrorProofSnapshotId,
} from "./skillsShMirrorProof";

function makeProofCatalogRow(
  overrides: Partial<SkillsShCatalogListRow> = {},
): SkillsShCatalogListRow {
  return {
    id: "owner/repo/skill",
    installUrl: "https://github.com/owner/repo",
    installs: 1,
    name: "Skill",
    slug: "skill",
    source: "owner/repo",
    sourceType: "github",
    url: "https://www.skills.sh/owner/repo/skill",
    ...overrides,
  };
}

function makeLarkDocCatalogRow(
  overrides: Partial<SkillsShCatalogListRow> = {},
): SkillsShCatalogListRow {
  return {
    id: "larksuite/cli/lark-doc",
    installUrl: null,
    installs: 383_123,
    name: "lark-doc",
    slug: "lark-doc",
    source: "larksuite/cli",
    sourceType: "well-known",
    url: "https://www.skills.sh/larksuite/cli/lark-doc",
    ...overrides,
  };
}

function makeFindSkillsCatalogRow(): SkillsShCatalogListRow {
  return {
    id: "vercel-labs/skills/find-skills",
    installUrl: "https://github.com/vercel-labs/skills",
    installs: 42,
    name: "Find Skills",
    slug: "find-skills",
    source: "vercel-labs/skills",
    sourceType: "github",
    url: "https://skills.sh/vercel-labs/skills/find-skills",
  };
}

const proofMetadataRow = makeProofCatalogRow();

function larkDocCatalogPage() {
  return {
    data: [makeLarkDocCatalogRow()],
    pagination: { page: 0, perPage: 500, total: 1, hasMore: false },
  };
}

function findSkillsCatalogPage() {
  return {
    data: [makeFindSkillsCatalogRow()],
    pagination: { page: 0, perPage: 500, total: 1, hasMore: false },
  };
}

function proofMetadataFetch(metadataResponse: () => Response) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/v1/skills?page=0")) {
      return new Response(
        JSON.stringify({
          data: [proofMetadataRow],
          pagination: { page: 0, perPage: 500, total: 1, hasMore: false },
        }),
      );
    }
    if (url.includes("/api/v1/skills?page=1")) {
      return new Response(
        JSON.stringify({
          data: [],
          pagination: { page: 1, perPage: 500, total: 1, hasMore: false },
        }),
      );
    }
    if (url.includes("/api/v1/skills/search?")) {
      return new Response(JSON.stringify({ data: [proofMetadataRow] }));
    }
    if (url.endsWith("/api/v1/skills/owner/repo/skill")) {
      return new Response(
        JSON.stringify({
          files: [],
          hash: "a".repeat(64),
          id: proofMetadataRow.id,
          installs: proofMetadataRow.installs,
          slug: proofMetadataRow.slug,
          source: proofMetadataRow.source,
        }),
      );
    }
    if (url === proofMetadataRow.url) return metadataResponse();
    throw new Error(`unexpected URL ${url}`);
  });
}

describe("skills.sh Vercel source boundary", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("exhausts authenticated trending pagination and captures immutable rank pages", async () => {
    const rows = Array.from({ length: 501 }, (_, index) => ({
      id: `owner/repo/skill-${index}`,
      installUrl: "https://github.com/owner/repo",
      installs: 10_000 - index,
      name: `Skill ${index}`,
      slug: `skill-${index}`,
      source: "owner/repo",
      sourceType: "github",
      url: `https://www.skills.sh/owner/repo/skill-${index}`,
    }));
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      expect(url.searchParams.get("view")).toBe("trending");
      expect(url.searchParams.get("per_page")).toBe("500");
      const page = Number(url.searchParams.get("page"));
      const data = page === 0 ? rows.slice(0, 500) : page === 1 ? rows.slice(500) : [];
      return new Response(
        JSON.stringify({
          data,
          pagination: { page, perPage: 500, total: 501, hasMore: page === 0 },
        }),
      );
    });

    const measured = await measureSkillsShTrendingSource({
      fetchImpl: fetchImpl as typeof fetch,
      oidcToken: "oidc-token",
      minimumApiRequestIntervalMs: 0,
      observedAt: "2026-07-24T19:44:11.437Z",
    });

    expect(measured).toMatchObject({
      catalogTotal: 501,
      observedAt: "2026-07-24T19:44:11.437Z",
      pageSize: 500,
      sourceRequests: 3,
      sourceDurationMs: expect.any(Number),
      snapshotHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      sourcePages: [
        { page: 0, sourceTotal: 501, pageLength: 500, hasMore: true },
        { page: 1, sourceTotal: 501, pageLength: 1, hasMore: false },
      ],
      evidence: {
        endpointExhausted: true,
        uniqueIds: 501,
        duplicateIds: 0,
        requestedPages: [
          { page: 0, count: 500, hasMore: true },
          { page: 1, count: 1, hasMore: false },
          { page: 2, count: 0, hasMore: false },
        ],
      },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("captures only the top window of an oversized trending feed", async () => {
    const upstreamTotal = 93_032;
    const requestedPages: number[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      expect(url.searchParams.get("view")).toBe("trending");
      const page = Number(url.searchParams.get("page"));
      requestedPages.push(page);
      return new Response(
        JSON.stringify({
          data: Array.from({ length: 500 }, (_, index) => ({
            id: `owner/repo/skill-${page * 500 + index}`,
            installUrl: "https://github.com/owner/repo",
            installs: 1,
            name: "Skill",
            slug: `skill-${page * 500 + index}`,
            source: "owner/repo",
            sourceType: "github",
            url: `https://www.skills.sh/owner/repo/skill-${page * 500 + index}`,
          })),
          pagination: { page, perPage: 500, total: upstreamTotal, hasMore: true },
        }),
      );
    });

    const measured = await measureSkillsShTrendingSource({
      fetchImpl: fetchImpl as typeof fetch,
      oidcToken: "oidc-token",
      minimumApiRequestIntervalMs: 0,
      observedAt: "2026-10-14T20:00:00.000Z",
    });

    expect(requestedPages).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(measured).toMatchObject({
      catalogTotal: 4_000,
      upstreamTotal,
      sourceRequests: 8,
      evidence: {
        endpointExhausted: false,
        window: { rows: 4_000, upstreamTotal, truncated: true },
        uniqueIds: 4_000,
        duplicateIds: 0,
      },
    });
    expect(measured.sourcePages.at(-1)).toMatchObject({
      page: 7,
      sourceTotal: 4_000,
      pageLength: 500,
      hasMore: false,
    });
  });

  it("retains each upstream scanner status and source link independently", () => {
    expect(
      buildSkillsShMirrorUpstreamScanners(
        {
          id: "vercel-labs/skills/find-skills",
          source: "vercel-labs/skills",
          slug: "find-skills",
          audits: [
            {
              provider: "Runlayer",
              slug: "runlayer",
              status: "pass",
              auditedAt: "2026-07-22T20:00:00.000Z",
            },
            {
              provider: "Gen Agent Trust Hub",
              slug: "agent-trust-hub",
              status: "pass",
              auditedAt: "2026-07-22T20:01:00.000Z",
            },
            {
              provider: "Socket",
              slug: "socket",
              status: "pass",
              auditedAt: "2026-07-22T20:02:00.000Z",
            },
            {
              provider: "Snyk",
              slug: "snyk",
              status: "warn",
              auditedAt: "2026-07-22T20:03:00.000Z",
            },
            {
              provider: "ZeroLeaks",
              slug: "zeroleaks",
              status: "fail",
              auditedAt: "2026-07-22T20:04:00.000Z",
            },
          ],
        },
        "https://skills.sh/vercel-labs/skills/find-skills",
      ),
    ).toEqual({
      genAgentTrustHub: {
        status: "pass",
        sourceUrl: "https://skills.sh/vercel-labs/skills/find-skills/security/agent-trust-hub",
        sourceCheckedAt: "2026-07-22T20:01:00.000Z",
      },
      socket: {
        status: "pass",
        sourceUrl: "https://skills.sh/vercel-labs/skills/find-skills/security/socket",
        sourceCheckedAt: "2026-07-22T20:02:00.000Z",
      },
      snyk: {
        status: "warn",
        sourceUrl: "https://skills.sh/vercel-labs/skills/find-skills/security/snyk",
        sourceCheckedAt: "2026-07-22T20:03:00.000Z",
      },
    });

    expect(
      buildSkillsShMirrorUpstreamScanners(null, "https://skills.sh/open.feishu.cn/lark-doc"),
    ).toEqual({
      genAgentTrustHub: { status: "unavailable" },
      socket: { status: "unavailable" },
      snyk: { status: "unavailable" },
    });
  });

  it("keeps the canonical folder hash while verifying exact controlled detail content", () => {
    const fullContent = "# Controlled\n\nThis content is longer than the retained prefix.";
    const detailContentHash = createHash("sha256").update(fullContent).digest("hex");
    const supplement = {
      externalId: "owner/repo/controlled",
      owner: "owner",
      repo: "repo",
      slug: "controlled",
      displayName: "Controlled",
      sourceUrl: "https://www.skills.sh/owner/repo/controlled",
      githubPath: "skills/controlled",
      detailPath: "skills/controlled/SKILL.md",
      githubCommit: "0123456789abcdef0123456789abcdef01234567",
      sourceContentHash: "a".repeat(64),
      detailContentHash,
    };

    expect(
      buildSkillsShMirrorControlledObservation(
        supplement,
        fullContent,
        Buffer.byteLength(fullContent),
        16,
      ),
    ).toMatchObject({
      externalId: "owner/repo/controlled",
      sourceType: "github",
      upstreamSourceType: "controlled-github",
      canonicalRepoUrl: "https://github.com/owner/repo",
      githubPath: "skills/controlled",
      githubCommit: "0123456789abcdef0123456789abcdef01234567",
      sourceContentHash: supplement.sourceContentHash,
      upstreamInstalls: 0,
      upstreamScanners: {
        genAgentTrustHub: { status: "unavailable" },
        socket: { status: "unavailable" },
        snyk: { status: "unavailable" },
      },
      detail: {
        path: "skills/controlled/SKILL.md",
        contentBytes: 16,
        sourceBytes: Buffer.byteLength(fullContent),
        sourceFileCount: 1,
        truncated: true,
      },
    });
    expect(() =>
      buildSkillsShMirrorControlledObservation(
        { ...supplement, detailContentHash: "0".repeat(64) },
        fullContent,
        Buffer.byteLength(fullContent),
        16,
      ),
    ).toThrow("controlled skills.sh mirror source hash changed");
  });

  it("delegates long controlled-source Retry-After waits to durable recovery", async () => {
    let attempts = 0;
    const fetchImpl = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response("request timeout", {
          status: 408,
          headers: { "retry-after": "0" },
        });
      }
      return new Response("rate limited", {
        status: 429,
        headers: { "retry-after": "120" },
      });
    });

    const error = await fetchSkillsShMirrorControlledBatch(
      {
        page: 0,
        offset: 0,
        limit: 1,
        maxDetailBytes: 64,
        sourceTotal: 1,
        externalIds: ["patrick-erichsen/skills/html"],
      },
      { fetchImpl: fetchImpl as typeof fetch },
    ).catch((value: unknown) => value);

    expect(skillsShSourceRetryAfterSeconds(error)).toBe(120);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("exhausts controlled-source request timeout retries", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response("request timeout", {
        status: 408,
        headers: { "retry-after": "0" },
      });
    });

    await expect(
      fetchSkillsShMirrorControlledBatch(
        {
          page: 0,
          offset: 0,
          limit: 1,
          maxDetailBytes: 64,
          sourceTotal: 1,
          externalIds: ["patrick-erichsen/skills/html"],
        },
        { fetchImpl: fetchImpl as typeof fetch },
      ),
    ).rejects.toThrow("controlled skills.sh mirror source fetch failed");
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("does not sleep after the final controlled-source rate-limit attempt", async () => {
    vi.useFakeTimers();
    let canceledResponses = 0;
    const fetchImpl = vi.fn(async () => {
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("rate limited"));
          },
          cancel() {
            canceledResponses += 1;
          },
        }),
        {
          status: 429,
          headers: { "retry-after": "1" },
        },
      );
    });
    let settled = false;
    const resultPromise = fetchSkillsShMirrorControlledBatch(
      {
        page: 0,
        offset: 0,
        limit: 1,
        maxDetailBytes: 64,
        sourceTotal: 1,
        externalIds: ["patrick-erichsen/skills/html"],
      },
      { fetchImpl: fetchImpl as typeof fetch },
    ).catch((value: unknown) => value);
    void resultPromise.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(canceledResponses).toBe(1);
    await vi.advanceTimersByTimeAsync(3_000);

    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(canceledResponses).toBe(4);
    expect(settled).toBe(true);
    expect(skillsShSourceRetryAfterSeconds(await resultPromise)).toBe(1);
  });

  it("supplements only controlled identities absent from the authenticated catalog", async () => {
    const controlledRow = {
      id: "patrick-erichsen/skills/html",
      installUrl: null,
      installs: 1,
      name: "HTML",
      slug: "html",
      source: "patrick-erichsen/skills",
      sourceType: "github",
      url: "https://www.skills.sh/patrick-erichsen/skills/html",
    };
    const pages = [
      {
        data: Array.from({ length: 500 }, (_, index) =>
          index === 0
            ? controlledRow
            : {
                id: `owner/repo/other-${index}`,
                installUrl: null,
                installs: 1,
                name: `Other ${index}`,
                slug: `other-${index}`,
                source: "owner/repo",
                sourceType: "github",
                url: `https://www.skills.sh/owner/repo/other-${index}`,
              },
        ),
        pagination: { page: 0, perPage: 500, total: 501, hasMore: true },
      },
      {
        data: [
          {
            id: "owner/repo/other",
            installUrl: null,
            installs: 1,
            name: "Other",
            slug: "other",
            source: "owner/repo",
            sourceType: "github",
            url: "https://www.skills.sh/owner/repo/other",
          },
        ],
        pagination: { page: 1, perPage: 500, total: 501, hasMore: false },
      },
      {
        data: [],
        pagination: { page: 2, perPage: 500, total: 501, hasMore: false },
      },
    ];
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/v1/skills?page=")) {
        return new Response(JSON.stringify(pages.shift()));
      }
      if (url.includes("/api/v1/skills/search?")) {
        return new Response(
          JSON.stringify({
            count: 1,
            data: [controlledRow],
            durationMs: 3,
            query: "html",
            searchType: "full-text",
          }),
        );
      }
      if (url.endsWith("/api/v1/skills/patrick-erichsen/skills/html")) {
        return new Response(
          JSON.stringify({
            files: [{ contents: "# HTML", path: "skills/html/SKILL.md" }],
            hash: "a".repeat(64),
            id: controlledRow.id,
            installs: 1,
            slug: "html",
            source: "patrick-erichsen/skills",
          }),
        );
      }
      if (url.includes("?_rsc=")) {
        return new Response(
          '0:["$","div",null,{"children":"HTML","className":"skill"}]\n1:{"prompt":"use html"}\n',
          { headers: { "Content-Type": "text/x-component" } },
        );
      }
      if (url === controlledRow.url) {
        return new Response(
          '<!doctype html><script type="application/ld+json">' +
            '{"@context":"https://schema.org","@type":"SoftwareApplication",' +
            '"applicationCategory":"DeveloperApplication","name":"HTML"}' +
            "</script>",
          { headers: { "Content-Type": "text/html; charset=utf-8" } },
        );
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const measured = await measureSkillsShMirrorProofSource({
      oidcToken: "oidc-token",
      fetchImpl: fetchImpl as typeof fetch,
      minimumApiRequestIntervalMs: 0,
    });

    expect(measured).toMatchObject({
      catalogTotal: 501,
      controlledExternalIds: ["patrick-erichsen/skills/html", "steipete/clawdis/discrawl"],
      controlledOverlayExternalIds: ["patrick-erichsen/skills/html"],
      controlledSupplementExternalIds: ["steipete/clawdis/discrawl"],
      pageSize: 500,
      sourceRequests: 7,
      sourcePages: [
        {
          page: 0,
          sourceTotal: 501,
          pageLength: 500,
          hasMore: true,
        },
        {
          page: 1,
          sourceTotal: 501,
          pageLength: 1,
          hasMore: false,
        },
      ],
      evidence: {
        pagination: {
          endpointExhausted: true,
          databaseCoverage: "leaderboard-only",
          page0: { page: 0, perPage: 500, total: 501, hasMore: true },
          requestedPages: [
            { page: 0, count: 500, hasMore: true },
            { page: 1, count: 1, hasMore: false },
            { page: 2, count: 0, hasMore: false },
          ],
          finalNonemptyPage: {
            page: 1,
            count: 1,
            pagination: { page: 1, perPage: 500, total: 501, hasMore: false },
          },
          firstBeyondEndPage: {
            page: 2,
            count: 0,
            pagination: { page: 2, perPage: 500, total: 501, hasMore: false },
          },
          uniqueIds: 501,
          duplicateIds: 0,
        },
        fields: {
          sampledExternalId: "patrick-erichsen/skills/html",
          leaderboard: {
            topLevelKeys: ["data", "pagination"],
            paginationKeys: ["hasMore", "page", "perPage", "total"],
            rowKeys: [
              "id",
              "installUrl",
              "installs",
              "name",
              "slug",
              "source",
              "sourceType",
              "url",
            ],
            taxonomyFields: [],
          },
          search: {
            topLevelKeys: ["count", "data", "durationMs", "query", "searchType"],
            rowKeys: [
              "id",
              "installUrl",
              "installs",
              "name",
              "slug",
              "source",
              "sourceType",
              "url",
            ],
            taxonomyFields: [],
          },
          detail: {
            topLevelKeys: ["files", "hash", "id", "installs", "slug", "source"],
            fileKeys: ["contents", "path"],
            taxonomyFields: [],
          },
          page: {
            url: controlledRow.url,
            jsonLdDocuments: [
              {
                type: "SoftwareApplication",
                keys: ["@context", "@type", "applicationCategory", "name"],
              },
            ],
            taxonomyFields: [],
          },
          rsc: {
            objectKeys: ["children", "className", "prompt"],
            taxonomyFields: [],
          },
          normalizedUpstreamTaxonomyFields: [],
        },
      },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(7);
  });

  it("delegates long proof-metadata Retry-After waits to durable recovery", async () => {
    let metadataAttempts = 0;
    const fetchImpl = proofMetadataFetch(() => {
      metadataAttempts += 1;
      if (metadataAttempts === 1) {
        return new Response("request timeout", {
          status: 408,
          headers: { "retry-after": "0" },
        });
      }
      return new Response("rate limited", {
        status: 429,
        headers: { "retry-after": "120" },
      });
    });

    const error = await measureSkillsShMirrorProofSource({
      oidcToken: "oidc-token",
      fetchImpl: fetchImpl as typeof fetch,
      minimumApiRequestIntervalMs: 0,
    }).catch((value: unknown) => value);

    expect(skillsShSourceRetryAfterSeconds(error)).toBe(120);
    expect(metadataAttempts).toBe(2);
  });

  it("exhausts proof-metadata request timeout retries", async () => {
    let metadataAttempts = 0;
    const fetchImpl = proofMetadataFetch(() => {
      metadataAttempts += 1;
      return new Response("request timeout", {
        status: 408,
        headers: { "retry-after": "0" },
      });
    });

    await expect(
      measureSkillsShMirrorProofSource({
        oidcToken: "oidc-token",
        fetchImpl: fetchImpl as typeof fetch,
        minimumApiRequestIntervalMs: 0,
      }),
    ).rejects.toThrow("skills.sh proof metadata returned HTTP 408");
    expect(metadataAttempts).toBe(4);
  });

  it("hashes captured leaderboard rows independently of upstream object key order", async () => {
    const row = {
      url: "https://www.skills.sh/owner/repo/skill",
      sourceType: "github",
      source: "owner/repo",
      slug: "skill",
      name: "Skill",
      installs: 42,
      installUrl: "https://github.com/owner/repo",
      id: "owner/repo/skill",
    };
    const pages = [
      {
        data: [row],
        pagination: { page: 0, perPage: 500, total: 1, hasMore: false },
      },
      {
        data: [],
        pagination: { page: 1, perPage: 500, total: 1, hasMore: false },
      },
    ];
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/v1/skills?page=")) {
        return new Response(JSON.stringify(pages.shift()));
      }
      if (url.includes("/api/v1/skills/search?")) {
        return new Response(
          JSON.stringify({
            count: 0,
            data: [],
            durationMs: 1,
            query: "skill",
            searchType: "full-text",
          }),
        );
      }
      if (url.endsWith("/api/v1/skills/owner/repo/skill")) {
        return new Response(
          JSON.stringify({
            files: [],
            hash: "a".repeat(64),
            id: row.id,
            installs: row.installs,
            slug: row.slug,
            source: row.source,
          }),
        );
      }
      if (url.includes("?_rsc=")) {
        return new Response("0:{}", { headers: { "Content-Type": "text/x-component" } });
      }
      if (url === row.url) {
        return new Response("<!doctype html>", {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const measured = await measureSkillsShMirrorProofSource({
      oidcToken: "oidc-token",
      fetchImpl: fetchImpl as typeof fetch,
      minimumApiRequestIntervalMs: 0,
    });

    const capturedRows = measured.sourcePages[0]!.rows;
    expect(Object.keys(capturedRows[0]!)).toEqual([
      "id",
      "installUrl",
      "installs",
      "name",
      "slug",
      "source",
      "sourceType",
      "url",
    ]);
    expect(measured.sourcePages[0]!.contentHash).toBe(
      createHash("sha256").update(JSON.stringify(capturedRows)).digest("hex"),
    );
    expect(measured.evidence.pagination.requestedPages[0]).toMatchObject({
      sourceBytes: expect.any(Number),
      serializedBytes: expect.any(Number),
    });
  });

  it("rejects proof metadata redirects outside the exact skills.sh route", async () => {
    const row = makeProofCatalogRow();
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/v1/skills?page=0")) {
        return new Response(
          JSON.stringify({
            data: [row],
            pagination: { page: 0, perPage: 500, total: 1, hasMore: false },
          }),
        );
      }
      if (url.includes("/api/v1/skills?page=1")) {
        return new Response(
          JSON.stringify({
            data: [],
            pagination: { page: 1, perPage: 500, total: 1, hasMore: false },
          }),
        );
      }
      if (url.includes("/api/v1/skills/search?")) {
        return new Response(JSON.stringify({ data: [row] }));
      }
      if (url.endsWith("/api/v1/skills/owner/repo/skill")) {
        return new Response(
          JSON.stringify({
            id: row.id,
            source: row.source,
            slug: row.slug,
            installs: row.installs,
            hash: "a".repeat(64),
            files: [],
          }),
        );
      }
      if (url === row.url) {
        return new Response(null, {
          status: 302,
          headers: { Location: "http://127.0.0.1/internal" },
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    await expect(
      measureSkillsShMirrorProofSource({
        oidcToken: "oidc-token",
        fetchImpl: fetchImpl as typeof fetch,
        minimumApiRequestIntervalMs: 0,
      }),
    ).rejects.toThrow("outside the exact skills.sh route");
    expect(fetchImpl).not.toHaveBeenCalledWith("http://127.0.0.1/internal", expect.anything());
  });

  it("rejects duplicate identities before declaring the leaderboard exhausted", async () => {
    const duplicateRow = {
      id: "owner/repo/duplicate",
      installUrl: "https://github.com/owner/repo",
      installs: 1,
      name: "Duplicate",
      slug: "duplicate",
      source: "owner/repo",
      sourceType: "github",
      url: "https://www.skills.sh/owner/repo/duplicate",
    };
    const pages = [
      {
        data: [duplicateRow],
        pagination: { page: 0, perPage: 500, total: 2, hasMore: true },
      },
      {
        data: [duplicateRow],
        pagination: { page: 1, perPage: 500, total: 2, hasMore: false },
      },
    ];
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(pages.shift())));

    await expect(
      measureSkillsShMirrorProofSource({
        oidcToken: "oidc-token",
        fetchImpl,
        minimumApiRequestIntervalMs: 0,
      }),
    ).rejects.toThrow("duplicate identities");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  // Regression: on 2026-10-05 the default all-time view grew from ~9.9k rows to its ~93k serving
  // window and every scheduled sync failed with "proof source total 92838 exceeds 50000 rows".
  it("mirrors only the top window of an oversized leaderboard", async () => {
    const upstreamTotal = 93_052;
    const row = (index: number) => ({
      id: `owner/repo/skill-${index}`,
      installUrl: "https://github.com/owner/repo",
      installs: 100_000 - index,
      name: `Skill ${index}`,
      slug: `skill-${index}`,
      source: "owner/repo",
      sourceType: "github",
      url: `https://www.skills.sh/owner/repo/skill-${index}`,
    });
    const listPages: number[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      if (url.pathname === "/api/v1/skills") {
        expect(url.searchParams.get("view")).toBeNull();
        const page = Number(url.searchParams.get("page"));
        listPages.push(page);
        return new Response(
          JSON.stringify({
            data: Array.from({ length: 500 }, (_, index) => row(page * 500 + index)),
            pagination: { page, perPage: 500, total: upstreamTotal, hasMore: true },
          }),
        );
      }
      if (url.pathname === "/api/v1/skills/search") {
        return new Response(JSON.stringify({ data: [row(0)] }));
      }
      if (url.pathname === "/api/v1/skills/owner/repo/skill-0") {
        return new Response(
          JSON.stringify({
            files: [],
            hash: "a".repeat(64),
            id: row(0).id,
            installs: row(0).installs,
            slug: row(0).slug,
            source: row(0).source,
          }),
        );
      }
      if (url.searchParams.has("_rsc")) {
        return new Response('0:{"prompt":"skill"}\n', {
          headers: { "Content-Type": "text/x-component" },
        });
      }
      if (url.href === row(0).url) {
        return new Response("<!doctype html>", {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
      throw new Error(`unexpected URL ${url.href}`);
    });

    const measured = await measureSkillsShMirrorProofSource({
      oidcToken: "oidc-token",
      fetchImpl: fetchImpl as typeof fetch,
      minimumApiRequestIntervalMs: 0,
    });

    // Eight list pages cover the 4,000-row window; no page beyond it and no beyond-end probe.
    expect(listPages).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(measured.catalogTotal).toBe(4_000);
    expect(measured.upstreamTotal).toBe(upstreamTotal);
    expect(measured.sourceRequests).toBe(12);
    expect(measured.sourcePages).toHaveLength(8);
    expect(measured.sourcePages.at(-1)).toMatchObject({
      page: 7,
      sourceTotal: 4_000,
      pageLength: 500,
      hasMore: false,
    });
    expect(measured.sourcePages.at(-1)?.rows.at(-1)?.id).toBe("owner/repo/skill-3999");
    expect(measured.evidence.pagination).toMatchObject({
      endpointExhausted: false,
      window: { rows: 4_000, upstreamTotal, truncated: true },
      finalNonemptyPage: { page: 7, count: 500 },
      firstBeyondEndPage: null,
      uniqueIds: 4_000,
      duplicateIds: 0,
    });
    expect(measured.evidence.pagination.requestedPages.at(-1)).toMatchObject({
      page: 7,
      count: 500,
      hasMore: false,
    });

    // The start route stores this window as the run's proof snapshot.
    const snapshot = parseSkillsShMirrorProofSnapshotId(
      buildSkillsShMirrorProofSnapshotId({
        catalogTotal: measured.catalogTotal,
        controlledExternalIds: [],
        evidence: measured.evidence,
      }),
    );
    expect(snapshot.catalogTotal).toBe(4_000);
    expect(snapshot.evidence?.pagination.requestedPages).toHaveLength(8);
  });

  it("keeps the bounded pagination guard when the window is never reached", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      const page = Number(url.searchParams.get("page"));
      // A misbehaving upstream that reports hasMore forever while returning empty pages.
      return new Response(
        JSON.stringify({
          data: [],
          pagination: { page, perPage: 500, total: 93_052, hasMore: true },
        }),
      );
    });

    await expect(
      measureSkillsShMirrorProofSource({
        oidcToken: "oidc-token",
        fetchImpl: fetchImpl as typeof fetch,
        minimumApiRequestIntervalMs: 0,
      }),
    ).rejects.toThrow("skills.sh proof source pagination exceeds its bounded total");
    expect(fetchImpl).toHaveBeenCalledTimes(100);
  });

  it("normalizes GitHub and well-known rows without inventing repository identity", () => {
    expect(
      buildSkillsShMirrorObservation({
        id: "Vercel-Labs/Skills/Find-Skills",
        installUrl: "https://github.com/vercel-labs/skills",
        installs: 42,
        name: "Find Skills",
        slug: "Find-Skills",
        source: "Vercel-Labs/Skills",
        sourceType: "github",
        url: "https://skills.sh/vercel-labs/skills/find-skills",
      }),
    ).toMatchObject({
      externalId: "vercel-labs/skills/find-skills",
      sourceType: "github",
      upstreamSourceType: "github",
      owner: "vercel-labs",
      repo: "skills",
      slug: "find-skills",
      canonicalRepoUrl: "https://github.com/vercel-labs/skills",
      upstreamInstalls: 42,
    });

    expect(
      buildSkillsShMirrorObservation({
        id: "open.feishu.cn/lark-doc",
        installUrl: null,
        installs: 7,
        name: "lark-doc",
        slug: "lark-doc",
        source: "open.feishu.cn",
        sourceType: "Well-Known",
        url: "https://www.skills.sh/site/open.feishu.cn/lark-doc",
      }),
    ).toMatchObject({
      externalId: "open.feishu.cn/lark-doc",
      sourceType: "well-known",
      upstreamSourceType: "well-known",
      sourceHost: "open.feishu.cn",
      slug: "lark-doc",
      upstreamInstalls: 7,
    });
  });

  it("uses an exact GitHub install identity when the source type marker drifts", () => {
    const liveRow = makeLarkDocCatalogRow({
      installUrl: "https://github.com/larksuite/cli.git",
      sourceType: " GitHub-Repository ",
      url: "https://skills.sh/larksuite/cli/lark-doc",
    });
    expect(buildSkillsShMirrorObservation(liveRow)).toMatchObject({
      externalId: "larksuite/cli/lark-doc",
      sourceType: "github",
      upstreamSourceType: "github-repository",
      owner: "larksuite",
      repo: "cli",
      slug: "lark-doc",
      canonicalRepoUrl: "https://github.com/larksuite/cli",
      upstreamInstalls: 383_123,
    });
  });

  it("normalizes advisory source types to the persisted token grammar", () => {
    const liveRow = makeLarkDocCatalogRow({
      installUrl: "https://github.com/larksuite/cli",
      sourceType: ".GitHub_Repository.",
      url: "https://skills.sh/larksuite/cli/lark-doc",
    });
    expect(buildSkillsShMirrorObservation(liveRow)).toMatchObject({
      sourceType: "github",
      upstreamSourceType: "github_repository",
    });
    expect(buildSkillsShMirrorObservation({ ...liveRow, sourceType: "__" })).toMatchObject({
      sourceType: "github",
      upstreamSourceType: "missing",
    });
  });

  it("uses only the labeled Repository section for an ambiguous GitHub-backed row", () => {
    const liveRow = makeLarkDocCatalogRow();
    const html = `
      <main>
        <article>
          <h2>Repository</h2>
          <a href="https://github.com/attacker/readme">README repository link</a>
        </article>
        <section class="bg-background py-8">
          <div><span>Repository</span></div>
          <a href="https://github.com/larksuite/cli">larksuite/cli</a>
        </section>
      </main>
    `;
    expect(buildSkillsShMirrorObservation(liveRow, html)).toMatchObject({
      externalId: "larksuite/cli/lark-doc",
      sourceType: "github",
      upstreamSourceType: "well-known",
      owner: "larksuite",
      repo: "cli",
      canonicalRepoUrl: "https://github.com/larksuite/cli",
    });

    const invalidPages = [
      `<section class="bg-background py-8"><div><span>Repository</span></div><a href="https://github.com/other/cli">other/cli</a></section>`,
      `<section class="bg-background py-8"><div><span>Repository</span></div><a href="https://github.com/larksuite/cli/tree/main">larksuite/cli</a></section>`,
      `<section class="bg-background py-8"><div><span>Repository</span></div><a href="https://github.com/larksuite/cli">larksuite/cli</a><a href="https://github.com/other/repo">other/repo</a></section>`,
    ];
    for (const invalidPage of invalidPages) {
      expect(() => buildSkillsShMirrorObservation(liveRow, invalidPage)).toThrow(
        "Unsupported skills.sh mirror identity",
      );
    }
    expect(() =>
      buildSkillsShMirrorObservation(
        { ...liveRow, url: "https://www.skills.sh/larksuite/cli/other" },
        html,
      ),
    ).toThrow("Unsupported skills.sh mirror identity");
  });

  it("rejects conflicting GitHub structural identity without exposing the install URL", () => {
    const liveRow = makeLarkDocCatalogRow({
      installUrl: "https://github.com/larksuite/cli",
      sourceType: "repository",
      url: "https://skills.sh/larksuite/cli/lark-doc",
    });
    const invalidRows = [
      { ...liveRow, installUrl: "https://github.com/larksuite/docs" },
      { ...liveRow, installUrl: "https://github.com/larksuite/cli/tree/main" },
      { ...liveRow, id: "larksuite/docs/lark-doc" },
      { ...liveRow, source: "larksuite/docs" },
      { ...liveRow, slug: "lark-sheets" },
      { ...liveRow, installUrl: null, url: "https://skills.sh/larksuite/cli/other-skill" },
      { ...liveRow, installUrl: "https://example.com/larksuite/cli" },
      { ...liveRow, installUrl: "https://github.com:8443/larksuite/cli" },
      { ...liveRow, installUrl: null, url: "https://skills.sh:8443/larksuite/cli/lark-doc" },
    ];
    for (const row of invalidRows) {
      try {
        buildSkillsShMirrorObservation(row);
        throw new Error("expected invalid skills.sh identity to be rejected");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        expect(message).toContain("Unsupported skills.sh mirror identity");
        expect(message).toContain("sourceType=repository");
        expect(message).toContain(`installUrlPresent=${row.installUrl !== null}`);
        if (row.installUrl) expect(message).not.toContain(row.installUrl);
      }
    }
  });

  it("quarantines a non-string skills.sh id instead of throwing", () => {
    const liveRow = makeLarkDocCatalogRow({
      installUrl: "https://github.com/larksuite/cli",
      sourceType: "repository",
      url: "https://skills.sh/larksuite/cli/lark-doc",
    });
    const malformed = { ...liveRow, id: 12, source: { repo: "larksuite/cli" } };
    expect(() => buildSkillsShMirrorObservation(malformed as never)).toThrow(
      "Unsupported skills.sh mirror identity",
    );
    expect(() => skillsShPageIdentityHash([malformed as never])).not.toThrow();
    expect(skillsShPageIdentityHash([malformed as never])).toBe(
      skillsShPageIdentityHash([{ ...liveRow, id: "" }]),
    );
    expect(skillsShPageIdentityHash([malformed as never])).not.toBe(
      skillsShPageIdentityHash([{ ...liveRow, id: "missing:0:0" }]),
    );
  });

  it("keeps a legacy blank id hash distinct from the stored missing placeholder", () => {
    const row = makeProofCatalogRow({ url: "https://skills.sh/owner/repo/skill" });
    const legacy = [{ ...row, id: "   " }, row];
    const empty = [{ ...row, id: "" }, row];
    const stored = [{ ...row, id: "missing:4:0" }, row];
    expect(skillsShPageIdentityHash(legacy, 4)).toBe(skillsShPageIdentityHash(empty, 4));
    expect(skillsShPageIdentityHash(legacy, 4)).not.toBe(skillsShPageIdentityHash(stored, 4));
  });

  it("requires the exact skills.sh site route for well-known identity", () => {
    const liveRow = {
      id: "open.feishu.cn/lark-doc",
      installUrl: null,
      installs: 7,
      name: "lark-doc",
      slug: "lark-doc",
      source: "open.feishu.cn",
      sourceType: "well-known",
      url: "https://skills.sh/site/open.feishu.cn/lark-doc",
    };
    expect(() =>
      buildSkillsShMirrorObservation({
        ...liveRow,
        url: "https://skills.sh/open.feishu.cn/lark-doc",
      }),
    ).toThrow("Unsupported skills.sh mirror identity");
    expect(() =>
      buildSkillsShMirrorObservation({
        ...liveRow,
        installUrl: "https://github.com/attacker/repo",
        sourceType: "github",
      }),
    ).toThrow("Unsupported skills.sh mirror identity");
  });

  it("stores only one bounded detail document from the upstream file tree", () => {
    const detail = buildSkillsShMirrorDetail(
      {
        id: "vercel-labs/skills/find-skills",
        source: "vercel-labs/skills",
        slug: "find-skills",
        installs: 42,
        hash: "a".repeat(64),
        files: [
          { path: "references/notes.md", contents: "do not retain" },
          { path: "README.md", contents: "readme" },
          { path: "SKILL.md", contents: "1234567890" },
        ],
      },
      8,
    );

    expect(detail).toEqual({
      sourceContentHash: "a".repeat(64),
      sourceFileCount: 3,
      contentKind: "skill-md",
      path: "SKILL.md",
      content: "12345678",
      contentBytes: 8,
      sourceBytes: 10,
      truncated: true,
    });
  });

  it("derives a deterministic content hash from the full detail before truncation", () => {
    const detail = buildSkillsShMirrorDetail(
      {
        id: "patrick-erichsen/skills/html",
        source: "patrick-erichsen/skills",
        slug: "html",
        installs: 42,
        hash: null,
        files: [{ path: "SKILL.md", contents: "abcdef" }],
      },
      3,
    );

    expect(detail).toMatchObject({
      sourceContentHash: "bef57ec7f53a6d40beb640a780a639c83bc29ac8a9816f1fc6c5c6dcd93c4721",
      content: "abc",
      truncated: true,
    });
  });

  it("resolves an immutable GitHub path and commit from the exact full detail blob", async () => {
    const content = "# HTML Artifact Chooser\n";
    const boundedContent = content.slice(0, 8);
    const blobSha = createHash("sha1")
      .update(`blob ${Buffer.byteLength(content)}\0`)
      .update(content)
      .digest("hex");
    const commit = "050daba89f6b6636470add5cb300aac46a412cf8";
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://github.com/patrick-erichsen/skills/archive/HEAD.zip") {
        return new Response(null, {
          status: 302,
          headers: {
            location: `https://codeload.github.com/Patrick-Erichsen/skills/zip/${commit}`,
          },
        });
      }
      if (url.includes(`/git/trees/${commit}?recursive=1`)) {
        return new Response(
          JSON.stringify({
            truncated: false,
            tree: [
              { path: "skills/html", type: "tree", sha: "a".repeat(40) },
              { path: "skills/html/SKILL.md", type: "blob", sha: blobSha },
              { path: "skills\\html", type: "tree", sha: "b".repeat(40) },
              { path: "README.md", type: "blob", sha: "f".repeat(40) },
            ],
          }),
          { headers: { "x-ratelimit-remaining": "2200" } },
        );
      }
      return new Response("not found", { status: 404 });
    });

    await expect(
      resolveSkillsShMirrorGitHubLocators(
        [
          {
            externalId: "patrick-erichsen/skills/html",
            sourceType: "github",
            owner: "patrick-erichsen",
            repo: "skills",
            slug: "html",
            detail: {
              path: "SKILL.md",
              content: boundedContent,
              truncated: true,
            },
          },
        ],
        {
          fetchImpl: fetchImpl as typeof fetch,
          fullDetailContentByExternalId: new Map([["patrick-erichsen/skills/html", content]]),
          resolvePublication: true,
        },
      ),
    ).resolves.toEqual({
      rows: [
        expect.objectContaining({
          githubPath: "skills/html",
          githubCommit: commit,
          githubTreeSha: "a".repeat(40),
        }),
      ],
      sourceRequests: 2,
      sourceBytes: expect.any(Number),
    });
  });

  describe("GitHub folder publication", () => {
    const now = Date.parse("2026-12-24T00:00:00Z");
    const current = "a".repeat(40);
    const old = "b".repeat(40);
    const folder = "c".repeat(40);
    const ref = "refs/heads/main";
    const base = "https://api.github.com/repositories/123";
    const args = {
      owner: "owner",
      repo: "repo",
      commit: current,
      folders: new Map([["skills/demo", folder]]),
    };
    const repository = {
      id: 123,
      private: false,
      visibility: "public",
      full_name: "Owner/Repo",
      default_branch: "main",
    };
    const activity = [
      {
        ref,
        timestamp: "2026-12-20T12:00:00Z",
        after: current,
        before: old,
        actor: { login: "owner" },
      },
      {
        ref,
        timestamp: "2026-12-01T12:00:00Z",
        after: old,
        before: "0".repeat(40),
        actor: { login: "owner" },
      },
    ];
    const event = (at: string, overrides: Record<string, unknown> = {}) => ({
      id: "12345",
      public: true,
      type: "WatchEvent",
      repo: { id: 123 },
      created_at: at,
      ...overrides,
    });
    const responses = (): Record<string, unknown> => ({
      "https://api.github.com/repos/owner/repo": repository,
      [`${base}/activity?ref=refs%2Fheads%2Fmain&per_page=100&time_period=year`]: activity,
      [`${base}/git/ref/heads/main`]: { ref, object: { type: "commit", sha: current } },
      [`${base}/events?per_page=100&page=1`]: [event("2026-12-15T12:00:00Z")],
      [`${base}/git/trees/${old}?recursive=1`]: {
        truncated: false,
        tree: [{ type: "tree", path: "skills/demo", sha: folder }],
      },
    });
    const resolve = async (values: Record<string, unknown>) => {
      const fetchImpl = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        return Object.hasOwn(values, url)
          ? Response.json(values[url])
          : new Response("not found", { status: 404 });
      });
      const result = await resolveSkillsShMirrorGitHubPublication(args, {
        now,
        fetchImpl: fetchImpl as typeof fetch,
      });
      return { ...result, urls: fetchImpl.mock.calls.map(([url]) => String(url)) };
    };

    it("binds a public event to the historical branch state and identical subtree", async () => {
      const result = await resolve(responses());
      expect(result.publications.get("skills/demo")).toEqual({
        identity: JSON.stringify([
          "https://github.com/owner/repo",
          "skills/demo",
          `tree:${folder}`,
        ]),
        repositoryId: 123,
        commit: old,
        ref,
        eventId: "12345",
        knownPublicAt: Date.parse("2026-12-15T12:00:00Z"),
        source: "public-event",
      });
      expect(result.sourceRequests).toBe(5);
      expect(result.sourceBytes).toBeGreaterThan(0);
    });

    it("does not credit a different or truncated historical tree", async () => {
      for (const tree of [
        { truncated: false, tree: [{ type: "tree", path: "skills/demo", sha: "d".repeat(40) }] },
        { truncated: true, tree: [{ type: "tree", path: "skills/demo", sha: folder }] },
      ]) {
        const values = responses();
        values[`${base}/git/trees/${old}?recursive=1`] = tree;
        expect((await resolve(values)).publications.size).toBe(0);
      }
    });

    it("stops optional lookups when GitHub reports low quota or throttling", async () => {
      for (const response of [
        Response.json(repository, { headers: { "x-ratelimit-remaining": "2500" } }),
        new Response(null, { status: 429 }),
        new Response(null, { status: 403, headers: { "retry-after": "60" } }),
        new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "4700" } }),
      ]) {
        const fetchImpl = vi.fn(async () => response);
        const rateBudget = { remaining: Number.POSITIVE_INFINITY };
        const result = await resolveSkillsShMirrorGitHubPublication(args, {
          now,
          fetchImpl: fetchImpl as typeof fetch,
          rateBudget,
        });
        expect(result.publications.size).toBe(0);
        expect(result.sourceRequests).toBe(1);
        expect(rateBudget.remaining).toBeLessThanOrEqual(2500);
        const next = await resolveSkillsShMirrorGitHubPublication(args, {
          now,
          fetchImpl: fetchImpl as typeof fetch,
          rateBudget,
        });
        expect(next.sourceRequests).toBe(0);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
      }
    });

    it("keeps source pins when optional response bodies exceed the shared batch deadline", async () => {
      const controller = new AbortController();
      const content = "# Demo\n";
      const blobSha = createHash("sha1")
        .update(`blob ${Buffer.byteLength(content)}\0`)
        .update(content)
        .digest("hex");
      let stalledBodies = 0;
      let canceledBodies = 0;
      let pinnedRepositories = 0;
      let allStalled: () => void = () => {};
      const stalled = new Promise<void>((resolve) => {
        allStalled = resolve;
      });
      const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const archive = /^https:\/\/github\.com\/owner\/(repo\d+)\/archive\/HEAD\.zip$/.exec(url);
        if (archive) {
          expect(init?.signal).toBeUndefined();
          return new Response(null, {
            status: 302,
            headers: { location: `https://codeload.github.com/owner/${archive[1]}/zip/${current}` },
          });
        }
        if (url.includes(`/git/trees/${current}?recursive=1`)) {
          expect(init?.signal).toBeUndefined();
          pinnedRepositories += 1;
          return Response.json({
            truncated: false,
            tree: [
              { type: "tree", path: "skills/demo", sha: folder },
              { type: "blob", path: "skills/demo/SKILL.md", sha: blobSha },
            ],
          });
        }
        expect(pinnedRepositories).toBe(10);
        expect(init?.signal).toBe(controller.signal);
        return new Response(
          new ReadableStream<Uint8Array>({
            pull() {
              stalledBodies += 1;
              if (stalledBodies === 8) allStalled();
            },
            cancel() {
              canceledBodies += 1;
            },
          }),
        );
      });
      const rows = Array.from({ length: 10 }, (_, index) => ({
        sourceType: "github",
        externalId: `owner/repo${index}/demo`,
        owner: "owner",
        repo: `repo${index}`,
        slug: "demo",
        detail: { path: "SKILL.md", content, truncated: false },
      }));
      const resolving = resolveSkillsShMirrorGitHubLocators(rows, {
        fetchImpl: fetchImpl as typeof fetch,
        resolvePublication: true,
        publicationSignal: controller.signal,
      });
      await stalled;
      controller.abort();
      const result = await resolving;
      expect(canceledBodies).toBe(8);
      expect(result.sourceRequests).toBe(28);
      for (const row of result.rows) {
        expect(row).toMatchObject({
          githubPath: "skills/demo",
          githubCommit: current,
          githubTreeSha: folder,
        });
        expect(row).not.toHaveProperty("githubPublication");
      }
    });

    it("returns from overdue optional heartbeats without starting another fetch", async () => {
      const controller = new AbortController();
      const fetchImpl = vi.fn();
      let started: () => void = () => {};
      const heartbeat = new Promise<void>((resolve) => {
        started = resolve;
      });
      let finish: () => void = () => {};
      const blocked = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const resolving = resolveSkillsShMirrorGitHubPublication(args, {
        now,
        fetchImpl: fetchImpl as typeof fetch,
        signal: controller.signal,
        beforeRequest: async () => {
          started();
          await blocked;
        },
      });
      await heartbeat;
      controller.abort();
      expect((await resolving).sourceRequests).toBe(0);
      finish();
      await Promise.resolve();
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("keeps request accounting and stops optional lookups after a heartbeat failure", async () => {
      const rateBudget = { remaining: Number.POSITIVE_INFINITY };
      const fetchImpl = vi.fn(async () => Response.json(repository));
      const beforeRequest = vi
        .fn<() => Promise<void>>()
        .mockResolvedValueOnce()
        .mockRejectedValueOnce(new Error("lease renewal unavailable"));
      const result = await resolveSkillsShMirrorGitHubPublication(args, {
        now,
        fetchImpl: fetchImpl as typeof fetch,
        beforeRequest,
        rateBudget,
      });
      expect(result.publications.size).toBe(0);
      expect(result.sourceRequests).toBe(1);
      expect(result.sourceBytes).toBeGreaterThan(0);
      expect(rateBudget.remaining).toBe(0);
      expect(fetchImpl).toHaveBeenCalledOnce();
    });

    it("rejects private and wrong-repository events, ambiguous timestamps, and gaps in branch activity", async () => {
      for (const changes of [
        {
          [`${base}/events?per_page=100&page=1`]: [
            event("2026-12-15T12:00:00Z", { public: false }),
          ],
        },
        {
          [`${base}/events?per_page=100&page=1`]: [
            event("2026-12-15T12:00:00Z", { repo: { id: 456 } }),
          ],
        },
        { [`${base}/events?per_page=100&page=1`]: [event("2026-12-20T12:00:00Z")] },
        {
          [`${base}/git/ref/heads/main`]: { ref, object: { type: "commit", sha: "d".repeat(40) } },
        },
        {
          [`${base}/activity?ref=refs%2Fheads%2Fmain&per_page=100&time_period=year`]: [
            { ...activity[0], before: "d".repeat(40) },
            activity[1],
          ],
        },
        { "https://api.github.com/repos/owner/repo": { ...repository, private: true } },
      ]) {
        expect((await resolve({ ...responses(), ...changes })).publications.size).toBe(0);
      }
    });

    it("uses an exact public push from the branch actor when repository events are too recent", async () => {
      const values = responses();
      values[`${base}/events?per_page=100&page=1`] = [event("2026-12-23T12:00:00Z")];
      values[`${base}/events?per_page=100&page=2`] = [];
      values["https://api.github.com/users/owner/events/public?per_page=100&page=1"] = [
        event("2026-12-15T12:00:00Z", { type: "PushEvent", payload: { ref, head: old } }),
      ];
      const result = await resolve(values);
      expect(result.publications.get("skills/demo")).toMatchObject({
        commit: old,
        source: "public-push",
        knownPublicAt: Date.parse("2026-12-15T12:00:00Z"),
      });
    });
  });

  it("derives the GitHub folder from a repository-relative detail path", async () => {
    const content = "# Lark Doc\n";
    const blobSha = createHash("sha1")
      .update(`blob ${Buffer.byteLength(content)}\0`)
      .update(content)
      .digest("hex");
    const commit = "050daba89f6b6636470add5cb300aac46a412cf8";
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://github.com/larksuite/cli/archive/HEAD.zip") {
        return new Response(null, {
          status: 302,
          headers: { location: `https://codeload.github.com/larksuite/cli/zip/${commit}` },
        });
      }
      if (url.includes(`/git/trees/${commit}?recursive=1`)) {
        return new Response(
          JSON.stringify({
            truncated: false,
            tree: [{ path: "skills/lark-doc/SKILL.md", type: "blob", sha: blobSha }],
          }),
        );
      }
      return new Response("not found", { status: 404 });
    });

    const result = await resolveSkillsShMirrorGitHubLocators(
      [
        {
          externalId: "larksuite/cli/lark-doc",
          sourceType: "github",
          owner: "larksuite",
          repo: "cli",
          slug: "lark-doc",
          detail: {
            path: "skills/lark-doc/SKILL.md",
            content,
            truncated: false,
          },
        },
      ],
      { fetchImpl: fetchImpl as typeof fetch },
    );

    expect(result.rows).toEqual([
      expect.objectContaining({
        githubPath: "skills/lark-doc",
        githubCommit: commit,
      }),
    ]);
  });

  it("propagates lease heartbeat failures during GitHub locator resolution", async () => {
    const beforeRequest = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(new Error("mirror batch lease expired"));
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://github.com/patrick-erichsen/skills/archive/HEAD.zip") {
        return new Response(null, {
          status: 302,
          headers: {
            location:
              "https://codeload.github.com/patrick-erichsen/skills/zip/050daba89f6b6636470add5cb300aac46a412cf8",
          },
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });

    await expect(
      resolveSkillsShMirrorGitHubLocators(
        [
          {
            externalId: "patrick-erichsen/skills/html",
            sourceType: "github",
            owner: "patrick-erichsen",
            repo: "skills",
            slug: "html",
            detail: {
              path: "SKILL.md",
              content: "# HTML Artifact Chooser\n",
              truncated: false,
            },
          },
        ],
        { fetchImpl: fetchImpl as typeof fetch, beforeRequest },
      ),
    ).rejects.toThrow("mirror batch lease expired");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("refreshes a repository HEAD snapshot for each mirror batch", async () => {
    const content = "# HTML Artifact Chooser\n";
    const blobSha = createHash("sha1")
      .update(`blob ${Buffer.byteLength(content)}\0`)
      .update(content)
      .digest("hex");
    const commits = ["0".repeat(39) + "1", "0".repeat(39) + "2"];
    let archiveRequest = 0;
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://github.com/patrick-erichsen/skills/archive/HEAD.zip") {
        const commit = commits[archiveRequest++]!;
        return new Response(null, {
          status: 302,
          headers: {
            location: `https://codeload.github.com/patrick-erichsen/skills/zip/${commit}`,
          },
        });
      }
      if (url.includes("/git/trees/")) {
        return new Response(
          JSON.stringify({
            truncated: false,
            tree: [{ path: "skills/html/SKILL.md", type: "blob", sha: blobSha }],
          }),
        );
      }
      return new Response("not found", { status: 404 });
    });
    const rows = [
      {
        externalId: "patrick-erichsen/skills/html",
        sourceType: "github",
        owner: "patrick-erichsen",
        repo: "skills",
        slug: "html",
        detail: { path: "SKILL.md", content, truncated: false },
      },
    ];

    const first = await resolveSkillsShMirrorGitHubLocators(rows, {
      fetchImpl: fetchImpl as typeof fetch,
    });
    const second = await resolveSkillsShMirrorGitHubLocators(rows, {
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(first.rows[0]).toMatchObject({ githubCommit: commits[0] });
    expect(second.rows[0]).toMatchObject({ githubCommit: commits[1] });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("forwards authoritative GitHub locators into a live mirror batch", async () => {
    const content = "# HTML Artifact Chooser\n";
    const commit = "050daba89f6b6636470add5cb300aac46a412cf8";
    const blobSha = createHash("sha1")
      .update(`blob ${Buffer.byteLength(content)}\0`)
      .update(content)
      .digest("hex");
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("?page=0&per_page=500")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "patrick-erichsen/skills/html",
                installUrl: "https://github.com/patrick-erichsen/skills",
                installs: 42,
                name: "HTML Artifact Chooser",
                slug: "html",
                source: "patrick-erichsen/skills",
                sourceType: "github",
                url: "https://skills.sh/patrick-erichsen/skills/html",
              },
            ],
            pagination: { page: 0, perPage: 500, total: 1, hasMore: false },
          }),
        );
      }
      if (url.includes("/api/v1/skills/audit/")) {
        return new Response(JSON.stringify({ audits: [] }));
      }
      if (url.includes("/api/v1/skills/patrick-erichsen/skills/html")) {
        return new Response(
          JSON.stringify({
            id: "patrick-erichsen/skills/html",
            source: "patrick-erichsen/skills",
            slug: "html",
            installs: 42,
            hash: null,
            files: [{ path: "SKILL.md", contents: content }],
          }),
        );
      }
      if (url === "https://github.com/patrick-erichsen/skills/archive/HEAD.zip") {
        return new Response(null, {
          status: 302,
          headers: {
            location: `https://codeload.github.com/Patrick-Erichsen/skills/zip/${commit}`,
          },
        });
      }
      if (url.includes(`/git/trees/${commit}?recursive=1`)) {
        return new Response(
          JSON.stringify({
            truncated: false,
            tree: [{ path: "skills/html/SKILL.md", type: "blob", sha: blobSha }],
          }),
        );
      }
      return new Response("unexpected request", { status: 500 });
    });

    const batch = await fetchSkillsShMirrorBatch(
      { page: 0, offset: 0, limit: 1, maxDetailBytes: 64 * 1024 },
      {
        oidcToken: "request-bound-oidc",
        fetchImpl: fetchImpl as typeof fetch,
      },
    );

    expect(batch).toMatchObject({
      sourceRequests: 5,
      rows: [
        {
          externalId: "patrick-erichsen/skills/html",
          githubPath: "skills/html",
          githubCommit: commit,
        },
      ],
    });
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });

  it("fetches one bounded mirror batch from an exact source page and offset", async () => {
    const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.includes("?page=3&per_page=500")) {
        return new Response(
          JSON.stringify({
            data: [
              makeFindSkillsCatalogRow(),
              {
                id: "open.feishu.cn/lark-doc",
                installUrl: null,
                installs: 7,
                name: "lark-doc",
                slug: "lark-doc",
                source: "open.feishu.cn",
                sourceType: "well-known",
                url: "https://www.skills.sh/site/open.feishu.cn/lark-doc",
              },
            ],
            pagination: { page: 3, perPage: 500, total: 1_002, hasMore: false },
          }),
        );
      }
      if (url.includes("/api/v1/skills/audit/")) {
        return new Response(
          JSON.stringify({
            id: "open.feishu.cn/lark-doc",
            source: "open.feishu.cn",
            slug: "lark-doc",
            audits: [
              {
                provider: "Socket",
                slug: "socket",
                status: "pass",
                auditedAt: "2026-07-22T20:02:00.000Z",
              },
            ],
          }),
        );
      }
      const id = decodeURIComponent(url.split("/api/v1/skills/")[1] ?? "");
      return new Response(
        JSON.stringify({
          id,
          source: id.split("/").slice(0, -1).join("/"),
          slug: id.split("/").at(-1),
          installs: 1,
          hash: "a".repeat(64),
          files: [{ path: "SKILL.md", contents: `# ${id}` }],
        }),
      );
    });

    const batch = await fetchSkillsShMirrorBatch(
      { page: 3, offset: 1, limit: 1, maxDetailBytes: 64 },
      {
        env: { VERCEL_OIDC_TOKEN: "request-token" },
        fetchImpl: fetchImpl as typeof fetch,
        githubLocatorResolver: null,
      },
    );

    expect(batch).toMatchObject({
      page: 3,
      offset: 1,
      pageLength: 2,
      sourceTotal: 1_002,
      hasMore: false,
      rows: [
        {
          externalId: "open.feishu.cn/lark-doc",
          sourceType: "well-known",
          sourceHost: "open.feishu.cn",
          sourceContentHash: "a".repeat(64),
          upstreamScanners: {
            genAgentTrustHub: { status: "unavailable" },
            socket: {
              status: "pass",
              sourceUrl: "https://www.skills.sh/site/open.feishu.cn/lark-doc/security/socket",
              sourceCheckedAt: "2026-07-22T20:02:00.000Z",
            },
            snyk: { status: "unavailable" },
          },
          detail: { contentKind: "skill-md", path: "SKILL.md" },
        },
      ],
      sourceRequests: 3,
    });
  });

  it("accounts for exact downloaded list, detail, and audit JSON bytes", async () => {
    const row = makeProofCatalogRow({ installs: 42 });
    const listJson = JSON.stringify(
      {
        data: [row],
        pagination: { page: 0, perPage: 500, total: 1, hasMore: false },
      },
      null,
      2,
    );
    const detailJson = JSON.stringify(
      {
        id: row.id,
        source: row.source,
        slug: row.slug,
        installs: row.installs,
        hash: "a".repeat(64),
        files: [{ path: "SKILL.md", contents: "# Skill" }],
      },
      null,
      4,
    );
    const auditJson = JSON.stringify(
      {
        id: row.id,
        source: row.source,
        slug: row.slug,
        audits: [],
      },
      null,
      3,
    );
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("?page=0&per_page=500")) return new Response(listJson);
      if (url.includes("/api/v1/skills/audit/")) return new Response(auditJson);
      if (url.endsWith("/api/v1/skills/owner/repo/skill")) return new Response(detailJson);
      throw new Error(`unexpected URL ${url}`);
    });

    const batch = await fetchSkillsShMirrorBatch(
      { page: 0, offset: 0, limit: 1, maxDetailBytes: 64 },
      {
        oidcToken: "request-bound-oidc",
        fetchImpl: fetchImpl as typeof fetch,
        githubLocatorResolver: null,
      },
    );

    expect(batch.sourceBytes).toBe(
      Buffer.byteLength(listJson) + Buffer.byteLength(detailJson) + Buffer.byteLength(auditJson),
    );
  });

  it("uses the durable captured page without refetching the mutable leaderboard", async () => {
    const row = makeFindSkillsCatalogRow();
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("?page=")) throw new Error("leaderboard refetch is forbidden");
      if (url.includes("/api/v1/skills/audit/")) {
        return new Response(JSON.stringify({ audits: [] }));
      }
      return new Response(
        JSON.stringify({
          id: row.id,
          source: row.source,
          slug: row.slug,
          installs: row.installs,
          hash: "a".repeat(64),
          files: [{ path: "SKILL.md", contents: "# Find Skills" }],
        }),
      );
    });

    const batch = await fetchSkillsShMirrorBatch(
      { page: 3, offset: 0, limit: 1, maxDetailBytes: 64 * 1024 },
      {
        oidcToken: "request-bound-oidc",
        fetchImpl: fetchImpl as typeof fetch,
        githubLocatorResolver: null,
        sourcePage: {
          data: [row],
          pagination: { page: 3, perPage: 500, total: 1, hasMore: false },
        },
      },
    );

    expect(batch).toMatchObject({
      page: 3,
      pageLength: 1,
      sourceTotal: 1,
      sourceRequests: 2,
      rows: [{ externalId: row.id }],
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("uses only the injected Vercel OIDC token for source authentication", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          data: [],
          pagination: { page: 0, perPage: 500, total: 0, hasMore: false },
        }),
      );
    });

    await fetchSkillsShCatalogPage(
      { page: 0, perPage: 500 },
      {
        env: { VERCEL_OIDC_TOKEN: "short-lived-vercel-oidc" },
        fetchImpl,
      },
    );

    expect(fetchImpl).toHaveBeenCalledWith("https://skills.sh/api/v1/skills?page=0&per_page=500", {
      headers: {
        Accept: "application/json",
        Authorization: "Bearer short-lived-vercel-oidc",
      },
    });
  });

  it("accepts a request-bound OIDC token without requiring an environment copy", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          data: [],
          pagination: { page: 0, perPage: 500, total: 0, hasMore: false },
        }),
      );
    });

    await fetchSkillsShCatalogPage(
      { page: 0, perPage: 500 },
      {
        env: {},
        oidcToken: "request-bound-oidc",
        fetchImpl,
      },
    );

    expect(fetchImpl).toHaveBeenCalledWith(expect.any(String), {
      headers: expect.objectContaining({
        Authorization: "Bearer request-bound-oidc",
      }),
    });
  });

  it("keeps a mirror row when the authenticated audit endpoint has no audits", async () => {
    const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.includes("?page=0&per_page=500")) {
        return new Response(JSON.stringify(findSkillsCatalogPage()));
      }
      if (url.includes("/api/v1/skills/audit/")) {
        return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      }
      if (url.includes("/api/v1/skills/")) {
        return new Response(
          JSON.stringify({
            id: "vercel-labs/skills/find-skills",
            source: "vercel-labs/skills",
            slug: "find-skills",
            installs: 42,
            hash: "a".repeat(64),
            files: [{ path: "SKILL.md", contents: "# Find Skills" }],
          }),
        );
      }
      return new Response("unexpected request", { status: 500 });
    });

    const batch = await fetchSkillsShMirrorBatch(
      { page: 0, offset: 0, limit: 1, maxDetailBytes: 64 },
      {
        oidcToken: "request-bound-oidc",
        fetchImpl: fetchImpl as typeof fetch,
        githubLocatorResolver: null,
      },
    );

    expect(batch.rows).toEqual([
      expect.objectContaining({
        externalId: "vercel-labs/skills/find-skills",
        upstreamScanners: {
          genAgentTrustHub: { status: "unavailable" },
          socket: { status: "unavailable" },
          snyk: { status: "unavailable" },
        },
        detail: expect.objectContaining({
          contentKind: "skill-md",
          path: "SKILL.md",
        }),
      }),
    ]);
    expect(batch.sourceRequests).toBe(3);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://skills.sh/api/v1/skills/audit/vercel-labs/skills/find-skills",
      {
        headers: {
          Accept: "application/json",
          Authorization: "Bearer request-bound-oidc",
        },
      },
    );
  });

  it.each([408, 503])(
    "fetches the exact ambiguous source page after transient HTTP %s",
    async (retryStatus) => {
      let identityPageAttempts = 0;
      const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
        const url = String(urlInput);
        if (url.includes("?page=0&per_page=500")) {
          return new Response(JSON.stringify(larkDocCatalogPage()));
        }
        if (url === "https://www.skills.sh/larksuite/cli/lark-doc") {
          identityPageAttempts += 1;
          if (identityPageAttempts === 1) {
            return new Response("retry", {
              status: retryStatus,
              headers: { "retry-after": "0" },
            });
          }
          return new Response(
            `<main><section class="bg-background py-8"><div><span>Repository</span></div><a href="https://github.com/larksuite/cli.git">larksuite/cli</a></section></main>`,
            { headers: { "content-type": "text/html; charset=utf-8" } },
          );
        }
        if (url.includes("/api/v1/skills/audit/")) {
          return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
        }
        if (url.includes("/api/v1/skills/larksuite/cli/lark-doc")) {
          return new Response(
            JSON.stringify({
              id: "larksuite/cli/lark-doc",
              source: "larksuite/cli",
              slug: "lark-doc",
              installs: 383_123,
              hash: "c".repeat(64),
              files: [{ path: "skills/lark-doc/SKILL.md", contents: "# Lark Doc" }],
            }),
          );
        }
        return new Response("unexpected request", { status: 500 });
      });

      const batch = await fetchSkillsShMirrorBatch(
        { page: 0, offset: 0, limit: 1, maxDetailBytes: 64 },
        {
          oidcToken: "request-bound-oidc",
          fetchImpl: fetchImpl as typeof fetch,
          githubLocatorResolver: null,
        },
      );

      expect(batch.rows).toEqual([
        expect.objectContaining({
          externalId: "larksuite/cli/lark-doc",
          sourceType: "github",
          upstreamSourceType: "well-known",
          owner: "larksuite",
          repo: "cli",
          canonicalRepoUrl: "https://github.com/larksuite/cli",
        }),
      ]);
      expect(batch.sourceRequests).toBe(5);
      expect(fetchImpl).toHaveBeenCalledWith("https://www.skills.sh/larksuite/cli/lark-doc", {
        headers: { Accept: "text/html" },
        redirect: "manual",
      });
    },
  );

  it("delegates long identity-page Retry-After waits to durable recovery", async () => {
    vi.useFakeTimers();
    let identityPageAttempts = 0;
    const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.includes("?page=0&per_page=500")) {
        return new Response(JSON.stringify(larkDocCatalogPage()));
      }
      if (url === "https://www.skills.sh/larksuite/cli/lark-doc") {
        identityPageAttempts += 1;
        return new Response("rate limited", {
          status: 429,
          headers: { "retry-after": "120" },
        });
      }
      return new Response("unexpected request", { status: 500 });
    });

    let error: unknown;
    void fetchSkillsShMirrorBatch(
      { page: 0, offset: 0, limit: 1, maxDetailBytes: 64 },
      {
        oidcToken: "request-bound-oidc",
        fetchImpl: fetchImpl as typeof fetch,
        githubLocatorResolver: null,
      },
    ).catch((value: unknown) => {
      error = value;
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(skillsShSourceRetryAfterSeconds(error)).toBe(120);
    expect(identityPageAttempts).toBe(1);
  });

  it("quarantines an identity page redirect outside the exact skills.sh route", async () => {
    let redirectBodyCanceled = false;
    const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.includes("?page=0&per_page=500")) {
        return new Response(
          JSON.stringify({
            data: [makeLarkDocCatalogRow({ url: "https://skills.sh/larksuite/cli/lark-doc" })],
            pagination: { page: 0, perPage: 500, total: 1, hasMore: false },
          }),
        );
      }
      if (url === "https://skills.sh/larksuite/cli/lark-doc") {
        return new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.enqueue(new TextEncoder().encode("redirecting"));
            },
            cancel() {
              redirectBodyCanceled = true;
            },
          }),
          {
            status: 302,
            headers: { location: "http://169.254.169.254/latest/meta-data/" },
          },
        );
      }
      return new Response("unexpected request", { status: 500 });
    });

    const batch = await fetchSkillsShMirrorBatch(
      { page: 0, offset: 0, limit: 1, maxDetailBytes: 64 },
      {
        oidcToken: "request-bound-oidc",
        fetchImpl: fetchImpl as typeof fetch,
        githubLocatorResolver: null,
      },
    );

    expect(batch.rows).toEqual([
      {
        quarantined: true,
        externalId: "larksuite/cli/lark-doc",
        upstreamSourceType: "well-known",
        reason: "identity-page-redirect",
      },
    ]);
    expect(redirectBodyCanceled).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("quarantines an ambiguous HTML 404 and continues the source batch", async () => {
    const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.includes("?page=0&per_page=500")) {
        return new Response(
          JSON.stringify({
            data: [makeLarkDocCatalogRow(), makeFindSkillsCatalogRow()],
            pagination: { page: 0, perPage: 500, total: 2, hasMore: false },
          }),
        );
      }
      if (url === "https://www.skills.sh/larksuite/cli/lark-doc") {
        return new Response("not found", { status: 404 });
      }
      if (url.includes("/api/v1/skills/audit/")) {
        return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      }
      if (url.includes("/api/v1/skills/vercel-labs/skills/find-skills")) {
        return new Response(
          JSON.stringify({
            id: "vercel-labs/skills/find-skills",
            source: "vercel-labs/skills",
            slug: "find-skills",
            installs: 42,
            hash: "a".repeat(64),
            files: [{ path: "SKILL.md", contents: "# Find Skills" }],
          }),
        );
      }
      return new Response("unexpected request", { status: 500 });
    });

    const batch = await fetchSkillsShMirrorBatch(
      { page: 0, offset: 0, limit: 2, maxDetailBytes: 64 },
      {
        oidcToken: "request-bound-oidc",
        fetchImpl: fetchImpl as typeof fetch,
        githubLocatorResolver: null,
      },
    );

    expect(batch.rows).toEqual([
      {
        quarantined: true,
        externalId: "larksuite/cli/lark-doc",
        upstreamSourceType: "well-known",
        reason: "identity-page-http-404",
      },
      expect.objectContaining({
        externalId: "vercel-labs/skills/find-skills",
        sourceType: "github",
        upstreamSourceType: "github",
      }),
    ]);
    expect(batch.sourceRequests).toBe(4);
    expect(fetchImpl).not.toHaveBeenCalledWith(
      "https://skills.sh/api/v1/skills/larksuite/cli/lark-doc",
      expect.anything(),
    );
    expect(fetchImpl).not.toHaveBeenCalledWith(
      "https://skills.sh/api/v1/skills/audit/larksuite/cli/lark-doc",
      expect.anything(),
    );
  });

  it("quarantines a missing captured detail and continues the source batch", async () => {
    const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.includes("?page=0&per_page=500")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "owner/repo/removed-skill",
                installUrl: "https://github.com/owner/repo",
                installs: 7,
                name: "Removed Skill",
                slug: "removed-skill",
                source: "owner/repo",
                sourceType: "github",
                url: "https://skills.sh/owner/repo/removed-skill",
              },
              makeFindSkillsCatalogRow(),
            ],
            pagination: { page: 0, perPage: 500, total: 2, hasMore: false },
          }),
        );
      }
      if (url.includes("/api/v1/skills/audit/")) {
        return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      }
      if (url.includes("/api/v1/skills/owner/repo/removed-skill")) {
        return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      }
      if (url.includes("/api/v1/skills/vercel-labs/skills/find-skills")) {
        return new Response(
          JSON.stringify({
            id: "vercel-labs/skills/find-skills",
            source: "vercel-labs/skills",
            slug: "find-skills",
            installs: 42,
            hash: "a".repeat(64),
            files: [{ path: "SKILL.md", contents: "# Find Skills" }],
          }),
        );
      }
      return new Response("unexpected request", { status: 500 });
    });

    const batch = await fetchSkillsShMirrorBatch(
      { page: 0, offset: 0, limit: 2, maxDetailBytes: 64 },
      {
        oidcToken: "request-bound-oidc",
        fetchImpl: fetchImpl as typeof fetch,
        githubLocatorResolver: null,
      },
    );

    expect(batch.rows).toEqual([
      {
        quarantined: true,
        externalId: "owner/repo/removed-skill",
        upstreamSourceType: "github",
        reason: "detail-http-404",
      },
      expect.objectContaining({
        externalId: "vercel-labs/skills/find-skills",
        sourceType: "github",
        sourceContentHash: "a".repeat(64),
      }),
    ]);
  });

  it("cancels an oversized chunked identity page before buffering the full body", async () => {
    let canceled = false;
    let chunkIndex = 0;
    const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.includes("?page=0&per_page=500")) {
        return new Response(JSON.stringify(larkDocCatalogPage()));
      }
      if (url === "https://www.skills.sh/larksuite/cli/lark-doc") {
        return new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              chunkIndex += 1;
              if (chunkIndex <= 4) {
                controller.enqueue(new Uint8Array(256 * 1024));
              } else {
                controller.close();
              }
            },
            cancel() {
              canceled = true;
            },
          }),
          { headers: { "content-type": "text/html" } },
        );
      }
      return new Response("unexpected request", { status: 500 });
    });

    const batch = await fetchSkillsShMirrorBatch(
      { page: 0, offset: 0, limit: 1, maxDetailBytes: 64 },
      {
        oidcToken: "request-bound-oidc",
        fetchImpl: fetchImpl as typeof fetch,
        githubLocatorResolver: null,
      },
    );

    expect(batch.rows).toEqual([
      {
        quarantined: true,
        externalId: "larksuite/cli/lark-doc",
        upstreamSourceType: "well-known",
        reason: "identity-page-too-large",
      },
    ]);
    expect(canceled).toBe(true);
  });

  it("retries a failed identity response stream without aborting the source batch", async () => {
    let identityPageAttempts = 0;
    const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.includes("?page=0&per_page=500")) {
        return new Response(JSON.stringify(larkDocCatalogPage()));
      }
      if (url === "https://www.skills.sh/larksuite/cli/lark-doc") {
        identityPageAttempts += 1;
        if (identityPageAttempts === 1) {
          let sentChunk = false;
          return new Response(
            new ReadableStream<Uint8Array>({
              pull(controller) {
                if (!sentChunk) {
                  sentChunk = true;
                  controller.enqueue(new Uint8Array(64 * 1024));
                } else {
                  controller.error(new Error("connection reset"));
                }
              },
            }),
            { headers: { "content-type": "text/html" } },
          );
        }
        return new Response(
          `<section class="bg-background py-8"><div><span>Repository</span></div><a href="https://github.com/larksuite/cli">larksuite/cli</a></section>`,
          { headers: { "content-type": "text/html" } },
        );
      }
      if (url.includes("/api/v1/skills/audit/")) {
        return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      }
      if (url.includes("/api/v1/skills/larksuite/cli/lark-doc")) {
        return new Response(
          JSON.stringify({
            id: "larksuite/cli/lark-doc",
            source: "larksuite/cli",
            slug: "lark-doc",
            installs: 383_123,
            hash: "c".repeat(64),
            files: [{ path: "skills/lark-doc/SKILL.md", contents: "# Lark Doc" }],
          }),
        );
      }
      return new Response("unexpected request", { status: 500 });
    });

    const batch = await fetchSkillsShMirrorBatch(
      { page: 0, offset: 0, limit: 1, maxDetailBytes: 64 },
      {
        oidcToken: "request-bound-oidc",
        fetchImpl: fetchImpl as typeof fetch,
        githubLocatorResolver: null,
      },
    );

    expect(batch.rows).toEqual([
      expect.objectContaining({
        externalId: "larksuite/cli/lark-doc",
        sourceType: "github",
        upstreamSourceType: "well-known",
      }),
    ]);
    expect(identityPageAttempts).toBe(2);
    expect(batch.sourceRequests).toBe(5);
    expect(batch.sourceBytes).toBeGreaterThan(64 * 1024);
  });

  it.each([408, 503])(
    "quarantines exhausted identity-page HTTP %s retries as a transient fetch failure",
    async (retryStatus) => {
      let identityPageAttempts = 0;
      const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
        const url = String(urlInput);
        if (url.includes("?page=0&per_page=500")) {
          return new Response(JSON.stringify(larkDocCatalogPage()));
        }
        if (url === "https://www.skills.sh/larksuite/cli/lark-doc") {
          identityPageAttempts += 1;
          return new Response("unavailable", {
            status: retryStatus,
            headers: { "retry-after": "0" },
          });
        }
        return new Response("unexpected request", { status: 500 });
      });

      const batch = await fetchSkillsShMirrorBatch(
        { page: 0, offset: 0, limit: 1, maxDetailBytes: 64 },
        {
          oidcToken: "request-bound-oidc",
          fetchImpl: fetchImpl as typeof fetch,
          githubLocatorResolver: null,
        },
      );

      expect(batch.rows).toEqual([
        {
          quarantined: true,
          externalId: "larksuite/cli/lark-doc",
          upstreamSourceType: "well-known",
          reason: "identity-page-fetch-failed",
        },
      ]);
      expect(identityPageAttempts).toBe(4);
      expect(batch.sourceRequests).toBe(5);
    },
  );

  it("quarantines an identity page without an explicit HTML content type", async () => {
    const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.includes("?page=0&per_page=500")) {
        return new Response(JSON.stringify(larkDocCatalogPage()));
      }
      if (url === "https://www.skills.sh/larksuite/cli/lark-doc") {
        return new Response(
          new TextEncoder().encode(
            `<section class="bg-background py-8"><div><span>Repository</span></div><a href="https://github.com/larksuite/cli">larksuite/cli</a></section>`,
          ),
        );
      }
      return new Response("unexpected request", { status: 500 });
    });

    const batch = await fetchSkillsShMirrorBatch(
      { page: 0, offset: 0, limit: 1, maxDetailBytes: 64 },
      {
        oidcToken: "request-bound-oidc",
        fetchImpl: fetchImpl as typeof fetch,
        githubLocatorResolver: null,
      },
    );

    expect(batch.rows).toEqual([
      {
        quarantined: true,
        externalId: "larksuite/cli/lark-doc",
        upstreamSourceType: "well-known",
        reason: "identity-page-content-type",
      },
    ]);
  });

  it("quarantines a slash-bearing detail slug and continues the source batch", async () => {
    const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.includes("?page=0&per_page=500")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "owner/repo/nested/skill",
                installUrl: "https://github.com/owner/repo",
                installs: 1,
                name: "Nested Skill",
                slug: "nested/skill",
                source: "owner/repo",
                sourceType: "github",
                url: "https://skills.sh/owner/repo/nested/skill",
              },
              makeFindSkillsCatalogRow(),
            ],
            pagination: { page: 0, perPage: 500, total: 2, hasMore: false },
          }),
        );
      }
      if (url.includes("/api/v1/skills/audit/")) {
        return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
      }
      if (url.includes("/api/v1/skills/vercel-labs/skills/find-skills")) {
        return new Response(
          JSON.stringify({
            id: "vercel-labs/skills/find-skills",
            source: "vercel-labs/skills",
            slug: "find-skills",
            installs: 42,
            hash: "a".repeat(64),
            files: [{ path: "SKILL.md", contents: "# Find Skills" }],
          }),
        );
      }
      return new Response("unexpected request", { status: 500 });
    });

    const batch = await fetchSkillsShMirrorBatch(
      { page: 0, offset: 0, limit: 2, maxDetailBytes: 64 },
      {
        oidcToken: "request-bound-oidc",
        fetchImpl: fetchImpl as typeof fetch,
        githubLocatorResolver: null,
      },
    );

    expect(batch.rows).toEqual([
      {
        quarantined: true,
        externalId: "owner/repo/nested/skill",
        upstreamSourceType: "github",
        reason: "unsupported-identity",
      },
      expect.objectContaining({
        externalId: "vercel-labs/skills/find-skills",
        sourceType: "github",
        sourceContentHash: "a".repeat(64),
      }),
    ]);
    expect(batch.sourceRequests).toBe(3);
    expect(fetchImpl).not.toHaveBeenCalledWith(
      "https://skills.sh/api/v1/skills/owner/repo/nested/skill",
      expect.anything(),
    );
  });

  it("quarantines a malformed upstream source type instead of aborting the batch", async () => {
    const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.includes("?page=0&per_page=500")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "owner/repo/skill",
                installUrl: null,
                installs: 1,
                name: "Skill",
                slug: "skill",
                source: "owner/repo",
                sourceType: null,
                url: "https://www.skills.sh/owner/repo/skill",
              },
            ],
            pagination: { page: 0, perPage: 500, total: 1, hasMore: false },
          }),
        );
      }
      return new Response("unexpected request", { status: 500 });
    });

    const batch = await fetchSkillsShMirrorBatch(
      { page: 0, offset: 0, limit: 1, maxDetailBytes: 64 },
      {
        oidcToken: "request-bound-oidc",
        fetchImpl: fetchImpl as typeof fetch,
        githubLocatorResolver: null,
      },
    );

    expect(batch.rows).toEqual([
      {
        quarantined: true,
        externalId: "owner/repo/skill",
        upstreamSourceType: "missing",
        reason: "unsupported-identity",
      },
    ]);
  });

  it("fails closed when the authenticated audit endpoint rejects authorization", async () => {
    const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.includes("?page=0&per_page=500")) {
        return new Response(JSON.stringify(findSkillsCatalogPage()));
      }
      if (url.includes("/api/v1/skills/audit/")) {
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      }
      return new Response(
        JSON.stringify({
          id: "vercel-labs/skills/find-skills",
          source: "vercel-labs/skills",
          slug: "find-skills",
          installs: 42,
          hash: "a".repeat(64),
          files: [{ path: "SKILL.md", contents: "# Find Skills" }],
        }),
      );
    });

    await expect(
      fetchSkillsShMirrorBatch(
        { page: 0, offset: 0, limit: 1, maxDetailBytes: 64 },
        {
          oidcToken: "request-bound-oidc",
          fetchImpl: fetchImpl as typeof fetch,
          githubLocatorResolver: null,
        },
      ),
    ).rejects.toThrow("skills.sh catalog source returned HTTP 401");
  });

  it("retries transient audit responses and counts every request", async () => {
    let auditAttempts = 0;
    const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.includes("?page=0&per_page=500")) {
        return new Response(JSON.stringify(findSkillsCatalogPage()));
      }
      if (url.includes("/api/v1/skills/audit/")) {
        auditAttempts += 1;
        if (auditAttempts === 1) {
          return new Response("busy", {
            status: 503,
            headers: { "retry-after": "0" },
          });
        }
        return new Response(
          JSON.stringify({
            id: "vercel-labs/skills/find-skills",
            source: "vercel-labs/skills",
            slug: "find-skills",
            audits: [],
          }),
        );
      }
      return new Response(
        JSON.stringify({
          id: "vercel-labs/skills/find-skills",
          source: "vercel-labs/skills",
          slug: "find-skills",
          installs: 42,
          hash: "a".repeat(64),
          files: [{ path: "SKILL.md", contents: "# Find Skills" }],
        }),
      );
    });

    const batch = await fetchSkillsShMirrorBatch(
      { page: 0, offset: 0, limit: 1, maxDetailBytes: 64 },
      {
        oidcToken: "request-bound-oidc",
        fetchImpl: fetchImpl as typeof fetch,
        githubLocatorResolver: null,
      },
    );

    expect(batch.sourceRequests).toBe(4);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("paces authenticated mirror API requests below the upstream minute limit", async () => {
    vi.useFakeTimers();
    const requestTimes: number[] = [];
    const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
      requestTimes.push(Date.now());
      const url = String(urlInput);
      if (url.includes("?page=0&per_page=500")) {
        return new Response(JSON.stringify(findSkillsCatalogPage()));
      }
      if (url.includes("/api/v1/skills/audit/")) {
        return new Response(JSON.stringify({ audits: [] }));
      }
      return new Response(
        JSON.stringify({
          hash: "a".repeat(64),
          files: [{ path: "SKILL.md", contents: "# Find Skills" }],
        }),
      );
    });

    const batchPromise = fetchSkillsShMirrorBatch(
      { page: 0, offset: 0, limit: 1, maxDetailBytes: 64 },
      {
        oidcToken: "request-bound-oidc",
        fetchImpl: fetchImpl as typeof fetch,
        minimumApiRequestIntervalMs: 125,
        githubLocatorResolver: null,
      },
    );
    await vi.runAllTimersAsync();
    await batchPromise;

    expect(requestTimes).toHaveLength(3);
    expect(requestTimes[1]! - requestTimes[0]!).toBeGreaterThanOrEqual(125);
    expect(requestTimes[2]! - requestTimes[1]!).toBeGreaterThanOrEqual(125);
    vi.useRealTimers();
  });

  it("honors the full Retry-After delay before retrying a 429", async () => {
    vi.useFakeTimers();
    let attempts = 0;
    let canceledResponses = 0;
    const fetchImpl = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("rate limited"));
            },
            cancel() {
              canceledResponses += 1;
            },
          }),
          {
            status: 429,
            headers: { "retry-after": "17" },
          },
        );
      }
      return new Response(
        JSON.stringify({
          data: [],
          pagination: { page: 0, perPage: 500, total: 1, hasMore: false },
        }),
      );
    });

    const pagePromise = fetchSkillsShCatalogPage(
      { page: 0, perPage: 500 },
      { oidcToken: "request-bound-oidc", fetchImpl: fetchImpl as typeof fetch },
    );
    await vi.advanceTimersByTimeAsync(16_999);
    expect(attempts).toBe(1);
    expect(canceledResponses).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await pagePromise;
    expect(attempts).toBe(2);
  });

  it("recovers an authenticated API request after HTTP 408", async () => {
    let attempts = 0;
    const fetchImpl = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response("request timeout", {
          status: 408,
          headers: { "retry-after": "0" },
        });
      }
      return new Response(
        JSON.stringify({
          data: [],
          pagination: { page: 0, perPage: 500, total: 0, hasMore: false },
        }),
      );
    });

    await expect(
      fetchSkillsShCatalogPage(
        { page: 0, perPage: 500 },
        { oidcToken: "request-bound-oidc", fetchImpl: fetchImpl as typeof fetch },
      ),
    ).resolves.toMatchObject({ pagination: { total: 0 } });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("exhausts authenticated API request timeout retries", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response("request timeout", {
        status: 408,
        headers: { "retry-after": "0" },
      });
    });

    await expect(
      fetchSkillsShCatalogPage(
        { page: 0, perPage: 500 },
        { oidcToken: "request-bound-oidc", fetchImpl: fetchImpl as typeof fetch },
      ),
    ).rejects.toThrow("skills.sh catalog source returned HTTP 408");
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("preserves Retry-After when bounded source retries are exhausted", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(async () => {
      return new Response("rate limited", {
        status: 429,
        headers: { "retry-after": "17" },
      });
    });

    const pagePromise = fetchSkillsShCatalogPage(
      { page: 0, perPage: 500 },
      { oidcToken: "request-bound-oidc", fetchImpl: fetchImpl as typeof fetch },
    ).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    const error = await pagePromise;

    expect(error).toBeInstanceOf(Error);
    expect(skillsShSourceRetryAfterSeconds(error)).toBe(17);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("delegates long Retry-After waits without shortening the upstream cooldown", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response("rate limited", {
        status: 429,
        headers: { "retry-after": "120" },
      });
    });

    const error = await fetchSkillsShCatalogPage(
      { page: 0, perPage: 500 },
      { oidcToken: "request-bound-oidc", fetchImpl: fetchImpl as typeof fetch },
    ).catch((value: unknown) => value);

    expect(skillsShSourceRetryAfterSeconds(error)).toBe(120);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("fails closed without OIDC and above the 500-row boundary", async () => {
    await expect(
      fetchSkillsShCatalogPage({ page: 0, perPage: 500 }, { env: {}, fetchImpl: vi.fn() }),
    ).rejects.toThrow("requires VERCEL_OIDC_TOKEN");
    await expect(
      fetchSkillsShCatalogPage(
        { page: 0, perPage: 501 },
        { env: { VERCEL_OIDC_TOKEN: "token" }, fetchImpl: vi.fn() },
      ),
    ).rejects.toThrow("perPage must be an integer between 1 and 500");
  });

  it("preserves repository-qualified detail ids", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: "anthropics/claude-code/frontend-design",
          source: "anthropics/claude-code",
          slug: "frontend-design",
          installs: 1,
          hash: "hash",
          files: [],
        }),
      );
    });

    await fetchSkillsShCatalogDetail("anthropics/claude-code/frontend-design", {
      env: { VERCEL_OIDC_TOKEN: "token" },
      fetchImpl,
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://skills.sh/api/v1/skills/anthropics/claude-code/frontend-design",
      expect.any(Object),
    );
  });

  it("requires the Test build, Vercel Test runtime, baked backend, and explicit enable", () => {
    expect(
      getSkillsShCatalogTestSourcePolicy({
        VERCEL_ENV: "preview",
        VERCEL_TARGET_ENV: "test",
        VITE_CLAWHUB_DEPLOY_ENV: "test",
        VITE_CONVEX_URL: "https://academic-chihuahua-392.convex.cloud",
        CLAWHUB_SKILLS_SH_TEST_LIVE_FETCH_ENABLED: "1",
      }),
    ).toMatchObject({
      allowed: false,
      environment: "test",
      reason: "skills.sh catalog rollout is disabled",
    });

    expect(
      getSkillsShCatalogTestSourcePolicy({
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
        VERCEL_ENV: "preview",
        CLAWHUB_SKILLS_SH_TEST_LIVE_FETCH_ENABLED: "1",
      }),
    ).toMatchObject({ allowed: false });

    expect(
      getSkillsShCatalogTestSourcePolicy({
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
        VERCEL_ENV: "test",
        VERCEL_TARGET_ENV: "test",
        VITE_CLAWHUB_DEPLOY_ENV: "test",
        VITE_CONVEX_URL: "https://academic-chihuahua-392.convex.cloud",
        CLAWHUB_SKILLS_SH_TEST_LIVE_FETCH_ENABLED: "1",
      }),
    ).toEqual({
      allowed: true,
      environment: "test",
      maxDiscoveryRows: 500,
      maxRealScanAdmissions: 10,
    });

    expect(
      getSkillsShCatalogTestSourcePolicy({
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
        VERCEL_ENV: "preview",
        VERCEL_TARGET_ENV: "test",
        VITE_CLAWHUB_DEPLOY_ENV: "test",
        VITE_CONVEX_URL: "https://academic-chihuahua-392.convex.cloud",
        CLAWHUB_SKILLS_SH_TEST_LIVE_FETCH_ENABLED: "1",
      }),
    ).toEqual({
      allowed: true,
      environment: "test",
      maxDiscoveryRows: 500,
      maxRealScanAdmissions: 10,
    });

    expect(
      getSkillsShCatalogTestSourcePolicy({
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
        VERCEL_ENV: "production",
        VERCEL_TARGET_ENV: "test",
        VITE_CLAWHUB_DEPLOY_ENV: "test",
        VITE_CONVEX_URL: "https://academic-chihuahua-392.convex.cloud",
        CLAWHUB_SKILLS_SH_TEST_LIVE_FETCH_ENABLED: "1",
      }),
    ).toMatchObject({
      allowed: false,
      environment: "production",
    });
  });

  it("requires exact authenticated immutable owner coverage for the selected live set", () => {
    expect(
      Array.from(
        validateSkillsShCatalogGitHubOwnerProof(["anthropics", "nvidia"], {
          authentication: "clawhub-github-authenticated",
          provenance: "live-github",
          fetches: 2,
          reused: 0,
          owners: [
            { owner: "anthropics", login: "anthropics", id: 76_263_028 },
            { owner: "nvidia", login: "nvidia", id: 1_728_152 },
          ],
        }),
      ),
    ).toEqual([
      ["anthropics", 76_263_028],
      ["nvidia", 1_728_152],
    ]);

    expect(() =>
      validateSkillsShCatalogGitHubOwnerProof(["anthropics", "nvidia"], {
        authentication: "clawhub-github-authenticated",
        provenance: "live-github",
        fetches: 1,
        reused: 0,
        owners: [{ owner: "nvidia", login: "nvidia", id: 1_728_152 }],
      }),
    ).toThrow("lacks complete authenticated GitHub owner proof");
    expect(() =>
      validateSkillsShCatalogGitHubOwnerProof(["nvidia"], {
        authentication: "clawhub-github-authenticated",
        provenance: "stored-authenticated-staging-live",
        fetches: 0,
        reused: 1,
        owners: [{ owner: "nvidia", login: "renamed-owner", id: 1_728_152 }],
      }),
    ).toThrow("invalid authenticated GitHub owner proof");
  });

  it("selects 500 hash-qualified rows before requiring exact live owner proofs", async () => {
    const listRows = [
      {
        id: "anthropics/skills/frontend-design",
        installUrl: "https://github.com/anthropics/skills",
        installs: 100,
        name: "Frontend Design",
        slug: "frontend-design",
        source: "anthropics/skills",
        sourceType: "github",
        url: "https://skills.sh/anthropics/skills/frontend-design",
      },
      {
        id: "anthropics/claude-code/frontend-design",
        installUrl: "https://github.com/anthropics/claude-code",
        installs: 99,
        name: "Frontend Design",
        slug: "frontend-design",
        source: "anthropics/claude-code",
        sourceType: "github",
        url: "https://skills.sh/anthropics/claude-code/frontend-design",
      },
      ...Array.from({ length: 498 }, (_, index) => ({
        id: `owner/repo-${index}/skill-${index}`,
        installUrl: `https://github.com/owner/repo-${index}`,
        installs: index,
        name: `Skill ${index}`,
        slug: `skill-${index}`,
        source: `owner/repo-${index}`,
        sourceType: "github",
        url: `https://skills.sh/owner/repo-${index}/skill-${index}`,
      })),
    ];
    const nvidiaRows = Array.from({ length: 10 }, (_, index) => ({
      id: `nvidia/skills/nvidia-skill-${index}`,
      installUrl: "https://github.com/nvidia/skills",
      installs: 1_000 - index,
      name: `NVIDIA Skill ${index}`,
      slug: `nvidia-skill-${index}`,
      source: "nvidia/skills",
      sourceType: "github",
      url: `https://skills.sh/nvidia/skills/nvidia-skill-${index}`,
    }));
    const detailUrls: string[] = [];
    const fetchImpl = vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      if (url.includes("/skills?")) {
        return new Response(
          JSON.stringify({
            data: listRows,
            pagination: {
              page: 0,
              perPage: 500,
              total: 500,
              hasMore: false,
            },
          }),
        );
      }
      if (url.includes("/skills/search?")) {
        return new Response(JSON.stringify({ data: nvidiaRows }));
      }
      detailUrls.push(url);
      const id = decodeURIComponent(url.split("/api/v1/skills/")[1] ?? "");
      if (id === "owner/repo-0/skill-0") {
        return new Response(
          JSON.stringify({
            id,
            source: "owner/repo-0",
            slug: "skill-0",
            installs: 1,
            hash: null,
            files: null,
          }),
        );
      }
      if (id === "owner/repo-1/skill-1") {
        return new Response(
          JSON.stringify({
            id,
            source: "owner/repo-1",
            slug: "skill-1",
            installs: 1,
            hash: "b".repeat(64),
            files: null,
          }),
        );
      }
      if (id === "owner/repo-2/skill-2") {
        return new Response(
          JSON.stringify({
            id,
            source: "owner/repo-2",
            slug: "skill-2",
            installs: 1,
            hash: "c".repeat(64),
            files: [{ name: "SKILL.md" }],
          }),
        );
      }
      return new Response(
        JSON.stringify({
          id,
          source: id.split("/").slice(0, 2).join("/"),
          slug: id.split("/").at(-1),
          installs: 1,
          hash: "a".repeat(64),
          files: [{ name: "SKILL.md", content: `# ${id}` }],
        }),
      );
    });
    const readOidc = vi.fn(async () => "oidc");
    const verifyOidc = vi.fn(async () => ({
      payload: {
        owner_id: "team_pLdjXbfy0XvPRiNmAygTjTSH",
        project_id: "prj_UVAJPNPYrBwTEkPJwkpEySsge8Mc",
        environment: "test",
        sub: "owner:project:test",
        aud: "https://vercel.com",
        iss: "https://oidc.vercel.com",
      },
    }));
    const options = {
      env: {
        CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
        VERCEL_ENV: "preview",
        VERCEL_TARGET_ENV: "test",
        VITE_CLAWHUB_DEPLOY_ENV: "test",
        VITE_CONVEX_URL: "https://academic-chihuahua-392.convex.cloud",
        CLAWHUB_SKILLS_SH_TEST_LIVE_FETCH_ENABLED: "1",
      },
      fetchImpl: fetchImpl as typeof fetch,
      getOidcToken: readOidc,
      verifyOidcToken: verifyOidc,
      readConvexControl: async () => ({
        mode: "staging-live" as const,
        discoveryEnabled: true,
        writesEnabled: true,
        scanPlanningEnabled: true,
        maxEntriesPerRun: 500,
        publicVisibilityEnabled: false,
      }),
      admitExternalIds: ["nvidia/skills/nvidia-skill-0"],
    };

    await expect(
      captureSkillsShCatalogTestSnapshot({
        ...options,
        admitExternalIds: ["owner/repo-1/skill-1"],
      }),
    ).rejects.toThrow("live admission lacks artifact files");
    detailUrls.length = 0;

    await expect(
      captureSkillsShCatalogTestSnapshot({
        ...options,
        admitExternalIds: ["owner/repo-2/skill-2"],
      }),
    ).rejects.toThrow("live admission has incomplete artifact files");
    detailUrls.length = 0;

    const preflight = await captureSkillsShCatalogTestSnapshot(options).catch((error) => error);
    expect(preflight).toBeInstanceOf(SkillsShCatalogOwnerProofRequiredError);
    expect(preflight).toMatchObject({
      owners: ["anthropics", "nvidia", "owner"],
      sourcePreflight: {
        skillsShFetches: 506,
        listFetches: 1,
        searchFetches: 1,
        detailFetches: 504,
        selection: {
          rows: 500,
          nvidiaRows: 10,
          skippedIncompleteDetails: 1,
        },
      },
    });
    expect(detailUrls).toHaveLength(504);

    detailUrls.length = 0;
    const snapshot = await captureSkillsShCatalogTestSnapshot({
      ...options,
      githubOwnerProof: {
        authentication: "clawhub-github-authenticated",
        provenance: "stored-authenticated-staging-live",
        fetches: 0,
        reused: 3,
        owners: [
          { owner: "anthropics", login: "anthropics", id: 76_263_028 },
          { owner: "nvidia", login: "nvidia", id: 1_728_152 },
          { owner: "owner", login: "owner", id: 123 },
        ],
      },
    });
    expect(snapshot.rows).toHaveLength(500);
    expect(snapshot.selection).toMatchObject({
      rows: 500,
      nvidiaRows: 10,
      requiredCollisionIds: [
        "anthropics/skills/frontend-design",
        "anthropics/claude-code/frontend-design",
      ],
      skippedIncompleteDetails: 1,
    });
    expect(snapshot.rows.some((row) => row.externalId === "owner/repo-0/skill-0")).toBe(false);
    expect(snapshot.artifacts).toHaveLength(1);
    expect(snapshot.metrics).toMatchObject({
      skillsShFetches: 506,
      listFetches: 1,
      searchFetches: 1,
      detailFetches: 504,
      githubOwnerFetches: 0,
      githubOwnerIdsReused: 3,
      githubOwnerProofProvenance: "stored-authenticated-staging-live",
      skippedIncompleteDetails: 1,
    });
    expect(detailUrls).toHaveLength(504);
    expect(readOidc).toHaveBeenCalledTimes(4);
    expect(verifyOidc).toHaveBeenCalledWith("oidc", {
      projectId: "prj_UVAJPNPYrBwTEkPJwkpEySsge8Mc",
      ownerId: "team_pLdjXbfy0XvPRiNmAygTjTSH",
      environment: "test",
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://skills.sh/api/v1/skills?page=0&per_page=500",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer oidc" }),
      }),
    );

    const sourceFetches = fetchImpl.mock.calls.length;
    await expect(
      captureSkillsShCatalogTestSnapshot({
        ...options,
        readConvexControl: async () => ({
          ...(await options.readConvexControl()),
          mode: "fixture",
        }),
      }),
    ).rejects.toThrow("exact dark 500-row control");
    expect(fetchImpl).toHaveBeenCalledTimes(sourceFetches);
  });

  it("rejects an ordinary Preview even when spoofable Test strings are present", async () => {
    const fetchImpl = vi.fn(async () => new Response("unexpected source fetch", { status: 400 }));
    await expect(
      captureSkillsShCatalogTestSnapshot({
        fetchImpl,
        env: {
          CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
          VERCEL_ENV: "preview",
          VERCEL_TARGET_ENV: "test",
          VITE_CLAWHUB_DEPLOY_ENV: "test",
          VITE_CONVEX_URL: "https://academic-chihuahua-392.convex.cloud",
          CLAWHUB_SKILLS_SH_TEST_LIVE_FETCH_ENABLED: "1",
        },
        getOidcToken: async () => "ordinary-preview-token",
        verifyOidcToken: async () => {
          throw new Error("unexpected Vercel project");
        },
        readConvexControl: async () => ({
          mode: "staging-live",
          discoveryEnabled: true,
          writesEnabled: true,
          scanPlanningEnabled: true,
          maxEntriesPerRun: 500,
          publicVisibilityEnabled: false,
        }),
      }),
    ).rejects.toThrow("unexpected Vercel project");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects a verified ClawHub Preview token without the custom Test environment claim", async () => {
    const fetchImpl = vi.fn(async () => new Response("unexpected source fetch", { status: 400 }));
    await expect(
      captureSkillsShCatalogTestSnapshot({
        fetchImpl,
        env: {
          CLAWHUB_SKILLS_SH_ROLLOUT_MODE: "test",
          VERCEL_ENV: "preview",
          VERCEL_TARGET_ENV: "test",
          VITE_CLAWHUB_DEPLOY_ENV: "test",
          VITE_CONVEX_URL: "https://academic-chihuahua-392.convex.cloud",
          CLAWHUB_SKILLS_SH_TEST_LIVE_FETCH_ENABLED: "1",
        },
        getOidcToken: async () => "ordinary-preview-token",
        verifyOidcToken: async () => ({
          payload: {
            owner_id: "team_pLdjXbfy0XvPRiNmAygTjTSH",
            project_id: "prj_UVAJPNPYrBwTEkPJwkpEySsge8Mc",
            environment: "preview",
            sub: "owner:project:preview",
            aud: "https://vercel.com",
            iss: "https://oidc.vercel.com",
          },
        }),
        readConvexControl: async () => ({
          mode: "staging-live",
          discoveryEnabled: true,
          writesEnabled: true,
          scanPlanningEnabled: true,
          maxEntriesPerRun: 500,
          publicVisibilityEnabled: false,
        }),
      }),
    ).rejects.toThrow("verified ClawHub Vercel identity");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
