import type { Doc, Id } from "../../../convex/_generated/dataModel";
import {
  buildSkillsShCanonicalGitHubRepo,
  type SkillsShMirrorDigest,
} from "../../../convex/lib/skillsShMirrorPublic";

export function makeSkillsShMirrorScan(
  digest: Pick<
    SkillsShMirrorDigest,
    | "owner"
    | "repo"
    | "canonicalRepoUrl"
    | "githubPath"
    | "githubCommit"
    | "sourceContentHash"
    | "displayName"
    | "searchSummary"
  >,
  githubContentHash = digest.sourceContentHash,
): Doc<"skillsShMirrorDigests">["scan"] {
  const repo = buildSkillsShCanonicalGitHubRepo(digest);
  if (
    !repo ||
    !digest.githubPath ||
    !digest.githubCommit ||
    !digest.sourceContentHash ||
    !githubContentHash
  )
    return undefined;
  return {
    kind: "clawscan",
    requestId: "900000skillScanRequests" as Id<"skillScanRequests">,
    jobId: "900001securityScanJobs" as Id<"securityScanJobs">,
    repo,
    path: digest.githubPath,
    commit: digest.githubCommit,
    sourceContentHash: digest.sourceContentHash,
    githubContentHash,
    markdownPath: `${digest.githubPath}/SKILL.md`,
    markdownSha256: "d".repeat(64),
    displayName: digest.displayName,
    summary: digest.searchSummary,
    status: "clean",
    checks: {
      clawscan: "clean",
      aig: "clean",
      skillSpector: "clean",
      skillSpectorInspection: "completed",
    },
    completedAt: 123,
  };
}

export function makePublicSkillsShDigest() {
  const digest = {
    externalId: "patrick-erichsen/skills/html",
    sourceType: "github" as const,
    owner: "patrick-erichsen",
    repo: "skills",
    slug: "html",
    displayName: "HTML Artifact Chooser",
    sourceUrl: "https://skills.sh/patrick-erichsen/skills/html",
    githubPath: "skills/html",
    githubCommit: "050daba89f6b6636470add5cb300aac46a412cf8",
    sourceContentHash: "a47adb2c1ac33c088f664b5187971b63d2b958a7b9f01516d26005ca941a108f",
    upstreamInstalls: 100,
    upstreamScanners: {
      genAgentTrustHub: { status: "unavailable" },
      socket: { status: "pass" },
      snyk: { status: "warning" },
    },
    sourceFreshnessStatus: "observed-only" as const,
    detailStatus: "available" as const,
    active: true,
    publicVisible: true,
    installable: true,
    lastObservedAt: 123,
  };
  return { ...digest, scan: makeSkillsShMirrorScan(digest) };
}
