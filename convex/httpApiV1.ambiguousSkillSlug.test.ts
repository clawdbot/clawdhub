/* @vitest-environment node */

import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Route behavior assumes verified ingress; trust validation is covered by httpRateLimit.edge.test.ts.
vi.mock("./lib/verifiedClientIp", () => ({
  getVerifiedClientIp: async () => "203.0.113.1",
}));

vi.mock("@convex-dev/auth/server", () => ({
  getAuthUserId: vi.fn(),
  authTables: {},
}));

vi.mock("./lib/apiTokenAuth", () => ({
  requireApiTokenUser: vi.fn(),
  getOptionalApiTokenUser: vi.fn(),
  getOptionalApiTokenUserId: vi.fn(),
  requirePackagePublishAuth: vi.fn(),
}));

vi.mock("./lib/githubActionsOidc", () => ({
  fetchGitHubRepositoryIdentity: vi.fn(),
  verifyGitHubActionsTrustedPublishJwt: vi.fn(),
}));

vi.mock("./skills", () => ({
  publishVersionForUser: vi.fn(),
}));

const { skillsGetRouterV1Handler } = await import("./httpApiV1/skillsV1");
const { packagesGetRouterV1Handler } = await import("./httpApiV1/packagesV1");

type ActionCtx = import("./_generated/server").ActionCtx;

const okRate = () => ({
  ok: true,
});

function makeCtx(partial: {
  runQuery?: (query: unknown, args: Record<string, unknown>) => unknown;
}) {
  const runQuery = vi.fn(async (query: unknown, args: Record<string, unknown>) => {
    return partial.runQuery ? await partial.runQuery(query, args) : null;
  });
  return { runQuery, runMutation: vi.fn().mockResolvedValue(okRate()) } as unknown as ActionCtx;
}

describe("ambiguous skill slug responses", () => {
  beforeEach(() => {
    vi.stubEnv("SITE_URL", "");
    vi.stubEnv("VITE_SITE_URL", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    [
      "returns structured owner choices for slug-only skill detail requests",
      skillsGetRouterV1Handler,
      "skills",
    ],
    [
      "returns structured owner choices for package skill fallback requests",
      packagesGetRouterV1Handler,
      "packages",
    ],
  ] as const)("%s", async (_name, handler, resource) => {
    const ambiguous = {
      skill: null,
      ambiguous: true,
      ambiguousMatches: [
        { slug: "demo", ownerHandle: "openclaw" },
        { slug: "demo", ownerHandle: "patrick" },
      ],
    };
    const runQuery =
      resource === "packages"
        ? vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(ambiguous)
        : vi.fn().mockResolvedValue(ambiguous);
    const response = await handler(
      makeCtx({ runQuery }),
      new Request(`https://example.com/api/v1/${resource}/demo`),
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      code: "AMBIGUOUS_SKILL_SLUG",
      message: 'Found multiple skills with the slug "demo"; specify which one you want to install:',
      slug: "demo",
      matches: [
        {
          ownerHandle: "openclaw",
          slug: "demo",
          ref: "@openclaw/demo",
          url: "https://example.com/openclaw/skills/demo",
        },
        {
          ownerHandle: "patrick",
          slug: "demo",
          ref: "@patrick/demo",
          url: "https://example.com/patrick/skills/demo",
        },
      ],
    });
  });

  it.each([
    ["skill detail", "skills/demo", ["skills:getBySlug", "skills:getSkillBySlugInternal"]],
    ["skill versions", "skills/demo/versions", ["skills:getBySlug"]],
    [
      "skill version",
      "skills/demo/versions/1.0.0",
      ["skills:getBySlug", "skills:getSkillBySlugInternal"],
    ],
    [
      "skill scan",
      "skills/demo/scan",
      ["skills:getBySlug", "skills:getSkillBySlugInternal", "skills:getSkillBySlugInternal"],
    ],
    [
      "skill verify",
      "skills/demo/verify",
      ["skills:getVerifyTargetBySlugInternal", "skills:getSkillBySlugInternal"],
    ],
    ["skill card", "skills/demo/card", ["skills:getBySlug", "skills:getSkillBySlugInternal"]],
    ["skill file", "skills/demo/file?path=SKILL.md", ["skills:getBySlug"]],
    [
      "package fallback",
      "packages/demo",
      ["packages:getByNameForViewerInternal", "skills:getBySlug"],
    ],
  ] as const)(
    "preserves normalized choices and query order for %s",
    async (_name, path, queries) => {
      vi.stubEnv("SITE_URL", "https://public.example.test/site");
      const matches = [
        { slug: "  DeMo  ", ownerHandle: "  @@MiXeD  " },
        { slug: "ignored" },
        { slug: "ignored", ownerHandle: null },
        { slug: "ignored", ownerHandle: " @@@ " },
        { slug: " \t ", ownerHandle: "valid" },
        { slug: "  Foo/BAR ?  ", ownerHandle: " team/a b " },
        { slug: "DEMO", ownerHandle: "MiXeD" },
      ];
      const originalMatches = structuredClone(matches);
      const transcript: Array<{ query: string; args: Record<string, unknown> }> = [];
      const ctx = makeCtx({
        runQuery: (query, args) => {
          const name = getFunctionName(query as FunctionReference<"query">);
          transcript.push({ query: name, args });
          return name === "skills:getBySlug" || name === "skills:getVerifyTargetBySlugInternal"
            ? { skill: null, ambiguous: true, ambiguousMatches: matches }
            : null;
        },
      });
      const isPackage = path.startsWith("packages/");
      const handler = isPackage ? packagesGetRouterV1Handler : skillsGetRouterV1Handler;
      const response = await handler(
        ctx,
        new Request(`https://request.example.test/api/v1/${path}`),
      );
      const origin = isPackage ? "https://request.example.test" : "https://public.example.test";

      expect(response.status).toBe(409);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(await response.json()).toEqual({
        code: "AMBIGUOUS_SKILL_SLUG",
        message:
          'Found multiple skills with the slug "demo"; specify which one you want to install:',
        slug: "demo",
        matches: [
          {
            ownerHandle: "MiXeD",
            slug: "demo",
            ref: "@MiXeD/demo",
            url: `${origin}/MiXeD/skills/demo`,
          },
          {
            ownerHandle: "team/a b",
            slug: "foo/bar ?",
            ref: "@team/a b/foo/bar ?",
            url: `${origin}/team%2Fa%20b/skills/foo%2Fbar%20%3F`,
          },
          {
            ownerHandle: "MiXeD",
            slug: "demo",
            ref: "@MiXeD/demo",
            url: `${origin}/MiXeD/skills/demo`,
          },
        ],
      });
      expect(transcript).toEqual(
        queries.map((query) => ({
          query,
          args:
            query === "packages:getByNameForViewerInternal"
              ? { resolvePluginRef: true, name: "demo", viewerUserId: undefined }
              : { slug: "demo" },
        })),
      );
      expect(matches).toEqual(originalMatches);
    },
  );

  describe.each([
    ["skills", skillsGetRouterV1Handler],
    ["packages", packagesGetRouterV1Handler],
  ] as const)("%s fallback", (resource, handler) => {
    it.each([
      ["absent", undefined],
      ["empty", []],
      ["unusable", [{ slug: "demo" }, { slug: " ", ownerHandle: "owner" }]],
    ] as const)("keeps the text response when choices are %s", async (_name, matches) => {
      const response = await handler(
        makeCtx({
          runQuery: (query) =>
            getFunctionName(query as FunctionReference<"query">) === "skills:getBySlug"
              ? { skill: null, ambiguous: true, ambiguousMatches: matches }
              : null,
        }),
        new Request(`https://example.com/api/v1/${resource}/demo`),
      );

      expect(response.status).toBe(409);
      expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(await response.text()).toBe(
        'Ambiguous skill slug "demo". Multiple publishers use this slug. ' +
          `Retry with ownerHandle, for example: /api/v1/${resource}/demo?ownerHandle=<owner>.`,
      );
    });
  });
});
