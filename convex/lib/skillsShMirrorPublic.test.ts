/* @vitest-environment node */

import { afterEach, describe, expect, it, vi } from "vitest";
import { makeSkillsShMirrorScan } from "../../src/__tests__/helpers/skillsShDigest";
import {
  buildSkillsShMirrorCatalogDetail,
  buildSkillsShCanonicalGitHubRepo,
  buildSkillsShMirrorIdentity,
  buildUnclaimedSkillsShInstallResolution,
  buildUnclaimedSkillsShVerifyResponse,
  getMirrorBrowseCategories,
  SKILLS_SH_SCANNED_LABEL,
  type SkillsShMirrorDetail,
  type SkillsShMirrorDigest,
} from "./skillsShMirrorPublic";

const digest: SkillsShMirrorDigest = {
  externalId: "patrick-erichsen/skills/html",
  sourceType: "github",
  owner: "patrick-erichsen",
  repo: "skills",
  slug: "html",
  displayName: "HTML Artifact Chooser",
  searchSummary: "Choose and build HTML artifacts.",
  sourceUrl: "https://skills.sh/patrick-erichsen/skills/html",
  canonicalRepoUrl: "https://github.com/patrick-erichsen/skills",
  githubPath: "skills/html",
  githubCommit: "050daba89f6b6636470add5cb300aac46a412cf8",
  sourceContentHash: "a47adb2c1ac33c088f664b5187971b63d2b958a7b9f01516d26005ca941a108f",
  upstreamInstalls: 100,
  upstreamScanners: {
    genAgentTrustHub: { status: "unavailable" },
    socket: { status: "pass", sourceCheckedAt: "2026-07-22T20:00:00.000Z" },
    snyk: { status: "warning" },
  },
  inferredCategories: ["development"],
  inferredTopics: ["html"],
  sourceFreshnessStatus: "observed-only",
  detailStatus: "available",
  active: true,
  publicVisible: true,
  installable: true,
  lastObservedAt: 123,
};

digest.scan = makeSkillsShMirrorScan(digest, "b".repeat(64));

const detail: SkillsShMirrorDetail = {
  externalId: digest.externalId,
  contentKind: "skill-md",
  path: "skills/html/SKILL.md",
  content: "# HTML",
  contentBytes: 6,
  sourceBytes: 6,
  sourceFileCount: 1,
  truncated: false,
  sourceContentHash: digest.sourceContentHash,
  verifiedContent: {
    requestId: digest.scan!.requestId,
    path: digest.scan!.markdownPath,
    sha256: digest.scan!.markdownSha256,
    markdown: "# HTML",
    bytes: 6,
    truncated: false,
  },
  updatedAt: 123,
};

afterEach(() => vi.unstubAllEnvs());

describe("skills.sh mirror public contract", () => {
  it("only groups mirrors with stored canonical taxonomy", () => {
    expect(getMirrorBrowseCategories({})).toBeUndefined();
    expect(
      getMirrorBrowseCategories({ inferredCategories: ["uncategorized-by-upstream"] }),
    ).toBeUndefined();
    expect(
      getMirrorBrowseCategories({ inferredCategories: ["other", "source-only", "research"] }),
    ).toEqual(["research"]);
    expect(
      getMirrorBrowseCategories({
        inferredCategories: ["research", "creative", "finance", "automation"],
      }),
    ).toBeUndefined();
  });

  it("normalizes the exact colon reference", () => {
    expect(buildSkillsShMirrorIdentity(digest)?.reference).toBe(
      "skills-sh:patrick-erichsen/skills/html",
    );
  });

  it("builds an immutable scanned GitHub install resolution", () => {
    expect(buildUnclaimedSkillsShInstallResolution(digest)).toEqual({
      ok: true,
      slug: "skills-sh:patrick-erichsen/skills/html",
      installKind: "github",
      github: {
        repo: "patrick-erichsen/skills",
        path: "skills/html",
        commit: digest.githubCommit,
        contentHash: digest.scan!.githubContentHash,
        sourceUrl:
          "https://github.com/patrick-erichsen/skills/tree/050daba89f6b6636470add5cb300aac46a412cf8/skills/html",
      },
      provenance: {
        source: "skills.sh",
        reference: "skills-sh:patrick-erichsen/skills/html",
      },
      trust: {
        clawhubScan: "scanned",
        label: SKILLS_SH_SCANNED_LABEL,
      },
      canonicalRef: null,
    });
  });

  it("labels local simulation and rejects it on permanent deployments even with conflicting preview markers", () => {
    const simulated = { ...digest, scan: { ...digest.scan!, kind: "local-fixture" as const } };
    vi.stubEnv("CLAWHUB_ENV", "local");
    expect(buildUnclaimedSkillsShInstallResolution(simulated)?.trust).toMatchObject({
      simulated: true,
    });
    expect(
      buildSkillsShMirrorCatalogDetail({ digest: simulated, detail })?.clawhubScan,
    ).toMatchObject({ simulated: true });
    const older = { ...simulated, scan: { ...simulated.scan, checks: undefined } };
    expect(buildUnclaimedSkillsShInstallResolution(older)?.trust).toMatchObject({
      simulated: true,
    });
    vi.stubEnv("CLAWHUB_PREVIEW", "1");
    vi.stubEnv("CLAWHUB_DEPLOYMENT_NAME", "wry-manatee-359");
    expect(buildUnclaimedSkillsShInstallResolution(simulated)).toBeNull();
    expect(buildUnclaimedSkillsShInstallResolution(older)).toBeNull();
    expect(buildSkillsShMirrorCatalogDetail({ digest: simulated, detail })).toBeNull();
  });

  it("uses the canonical GitHub repository after an upstream redirect", () => {
    const redirected = {
      ...digest,
      canonicalRepoUrl: "https://github.com/openclaw/openclaw",
    };

    expect(buildSkillsShCanonicalGitHubRepo(redirected)).toBe("openclaw/openclaw");
    expect(buildUnclaimedSkillsShInstallResolution(redirected)).toBeNull();
    redirected.scan = makeSkillsShMirrorScan(redirected, "b".repeat(64));
    expect(buildUnclaimedSkillsShInstallResolution(redirected)).toMatchObject({
      github: { repo: "openclaw/openclaw" },
    });
    expect(buildSkillsShMirrorCatalogDetail({ digest: redirected, detail })).toMatchObject({
      canonicalGitHubRepo: "openclaw/openclaw",
      githubContentHash: digest.scan!.githubContentHash,
    });
  });

  it("rejects non-GitHub canonical repository URLs", () => {
    expect(
      buildSkillsShCanonicalGitHubRepo({
        ...digest,
        canonicalRepoUrl: "https://example.com/openclaw/openclaw",
      }),
    ).toBeNull();
  });

  it("renders only verified GitHub content bound to the exact scan", () => {
    expect(buildSkillsShMirrorCatalogDetail({ digest, detail })).toMatchObject({
      summary: "Choose and build HTML artifacts.",
      content: { path: "skills/html/SKILL.md", markdown: "# HTML" },
    });
    expect(
      buildSkillsShMirrorCatalogDetail({
        digest,
        detail: {
          ...detail,
          verifiedContent: { ...detail.verifiedContent!, sha256: "0".repeat(64) },
        },
      }),
    ).toMatchObject({ content: null });
  });

  it("passes verification for a clean exact source", () => {
    expect(
      buildUnclaimedSkillsShVerifyResponse({ digest, origin: "https://clawhub.ai/" }),
    ).toMatchObject({
      ok: true,
      decision: "pass",
      reasons: [],
      provenance: {
        source: "skills.sh",
        reference: "skills-sh:patrick-erichsen/skills/html",
      },
      security: {
        passed: true,
        clawhubScan: "scanned",
        label: SKILLS_SH_SCANNED_LABEL,
      },
    });
  });

  it("denies legacy flags and stale, unfinished, or adverse scan receipts", () => {
    for (const candidate of [
      { ...digest, scan: undefined },
      { ...digest, scan: { ...digest.scan!, checks: undefined } },
      {
        ...digest,
        scan: { ...digest.scan!, checks: { ...digest.scan!.checks!, aig: "suspicious" as const } },
      },
      {
        ...digest,
        scan: {
          ...digest.scan!,
          checks: { ...digest.scan!.checks!, skillSpectorInspection: "partial" as const },
        },
      },
      { ...digest, githubCommit: "a".repeat(40) },
      { ...digest, githubPath: "skills/other" },
      { ...digest, sourceContentHash: "e".repeat(64) },
      { ...digest, displayName: "Unscanned replacement" },
      { ...digest, searchSummary: "Unscanned replacement" },
      ...(["pending", "suspicious", "malicious", "failed"] as const).map((status) => ({
        ...digest,
        scan: { ...digest.scan!, status },
      })),
    ]) {
      expect(buildUnclaimedSkillsShInstallResolution(candidate)).toBeNull();
      expect(
        buildUnclaimedSkillsShVerifyResponse({ digest: candidate, origin: "https://clawhub.ai" }),
      ).toBeNull();
      expect(buildSkillsShMirrorCatalogDetail({ digest: candidate, detail })).toBeNull();
    }
    expect(
      buildSkillsShMirrorCatalogDetail({
        digest,
        detail: { ...detail, content: "Untrusted upstream body", verifiedContent: undefined },
      })?.content,
    ).toBeNull();
  });

  it("refuses rows that are not activated, fresh, or complete", () => {
    expect(buildUnclaimedSkillsShInstallResolution({ ...digest, publicVisible: false })).toBeNull();
    expect(buildUnclaimedSkillsShInstallResolution({ ...digest, installable: false })).toBeNull();
    expect(
      buildUnclaimedSkillsShInstallResolution({ ...digest, sourceFreshnessStatus: "stale" }),
    ).toBeNull();
    expect(buildUnclaimedSkillsShInstallResolution({ ...digest, tombstonedAt: 1 })).toBeNull();
    expect(
      buildUnclaimedSkillsShInstallResolution({ ...digest, sourceContentHash: undefined }),
    ).toBeNull();
  });
});
