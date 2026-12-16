/* @vitest-environment node */

import { describe, expect, it, vi } from "vitest";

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
});
