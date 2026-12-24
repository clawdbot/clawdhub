import {
  CATALOG_CATEGORY_LIMIT,
  isSkillCategorySlug,
  normalizeSkillCategories,
} from "clawhub-schema/catalogMetadata";
import type { Doc } from "../_generated/dataModel";
import { canUseSkillsShLocalScanFixture } from "./skillsShCatalogEnvironment";
import { isSkillsShMirrorVersionCooldownSatisfied } from "./skillsShMirrorCooldown";
import { skillsShMirrorScanStatus } from "./skillsShMirrorScan";
import { getSkillsShSecurityHold } from "./skillsShSecurityHold";

// Mirror inferences can use non-ClawHub labels. Only advertise an actual canonical match.
export function getMirrorBrowseCategories(digest: { inferredCategories?: string[] }) {
  const recognized = digest.inferredCategories?.filter(isSkillCategorySlug);
  // Old/malformed mirror metadata must not make an otherwise public page unreadable.
  if (!recognized?.length || recognized.length > CATALOG_CATEGORY_LIMIT) return undefined;
  const categories = normalizeSkillCategories(recognized);
  return categories.length ? categories : undefined;
}

export const SKILLS_SH_SCANNED_LABEL = "Scanned by ClawHub";

const GITHUB_COMMIT_PATTERN = /^[a-f0-9]{40}$/;
const CONTENT_HASH_PATTERN = /^[a-f0-9]{64}$/;

type UpstreamScanner = {
  status: string;
  sourceCheckedAt?: string;
  sourceUrl?: string;
};

export type SkillsShMirrorDigest = {
  externalId: string;
  sourceType: "github" | "well-known";
  owner?: string;
  repo?: string;
  sourceHost?: string;
  slug: string;
  displayName: string;
  searchSummary?: string;
  sourceUrl: string;
  canonicalRepoUrl?: string;
  githubPath?: string;
  githubCommit?: string;
  githubTreeSha?: string;
  githubPublication?: Doc<"skillsShMirrorDigests">["githubPublication"];
  sourceContentHash?: string;
  scan?: Doc<"skillsShMirrorDigests">["scan"];
  securityHold?: Doc<"skillsShMirrorDigests">["securityHold"];
  reviewedScan?: Doc<"skillsShMirrorDigests">["reviewedScan"];
  upstreamInstalls: number;
  upstreamScanners: {
    genAgentTrustHub: UpstreamScanner;
    socket: UpstreamScanner;
    snyk: UpstreamScanner;
  };
  inferredCategories?: string[];
  inferredTopics?: string[];
  sourceFreshnessStatus: "observed-only" | "stale";
  detailStatus: "available" | "missing";
  active: boolean;
  publicVisible: boolean;
  installable: boolean;
  versionFirstObservedAt?: number;
  versionCooldownSatisfiedAt?: number;
  versionCooldownDueAt?: number;
  versionGithubIdentity?: string;
  pendingContentHash?: string;
  pendingGithubIdentity?: string;
  pendingFirstObservedAt?: number;
  pendingGithubPublication?: Doc<"skillsShMirrorDigests">["pendingGithubPublication"];
  claimStatus?: "pending" | "failed" | "promoted";
  claimAttempt?: number;
  tombstonedAt?: number;
  lastObservedAt: number;
};

export type SkillsShMirrorDetail = {
  externalId: string;
  contentKind: "skill-md" | "readme";
  path: string;
  content: string;
  contentBytes: number;
  sourceBytes: number;
  sourceFileCount: number;
  truncated: boolean;
  sourceContentHash?: string;
  verifiedContent?: Doc<"skillsShMirrorDetails">["verifiedContent"];
  updatedAt: number;
};

const UPSTREAM_SCANNERS = ["Gen Agent Trust Hub", "Socket", "Snyk"] as const;

function normalizeSegment(value: string | undefined) {
  const normalized = value?.trim().toLowerCase();
  if (
    !normalized ||
    normalized.includes("/") ||
    normalized.includes("\\") ||
    normalized.includes(":") ||
    normalized.includes("..")
  ) {
    return null;
  }
  return normalized;
}

export function buildSkillsShMirrorIdentity(
  digest: Pick<SkillsShMirrorDigest, "externalId" | "owner" | "repo" | "slug" | "sourceType">,
) {
  if (digest.sourceType !== "github") return null;
  const owner = normalizeSegment(digest.owner);
  const repo = normalizeSegment(digest.repo);
  const slug = normalizeSegment(digest.slug);
  if (!owner || !repo || !slug) return null;
  const externalId = `${owner}/${repo}/${slug}`;
  if (digest.externalId.trim().toLowerCase() !== externalId) return null;
  return {
    owner,
    repo,
    slug,
    externalId,
    route: `/skills-sh/${owner}/${repo}/${slug}`,
    reference: `skills-sh:${externalId}`,
  };
}

export function buildSkillsShCanonicalGitHubRepo(
  digest: Pick<SkillsShMirrorDigest, "canonicalRepoUrl" | "owner" | "repo">,
) {
  if (!digest.canonicalRepoUrl) {
    const owner = normalizeSegment(digest.owner);
    const repo = normalizeSegment(digest.repo);
    return owner && repo ? `${owner}/${repo}` : null;
  }
  try {
    const url = new URL(digest.canonicalRepoUrl);
    if (url.protocol !== "https:" || !["github.com", "www.github.com"].includes(url.hostname)) {
      return null;
    }
    const segments = url.pathname
      .replace(/\.git$/i, "")
      .split("/")
      .filter(Boolean);
    if (segments.length !== 2) return null;
    const owner = normalizeSegment(segments[0]);
    const repo = normalizeSegment(segments[1]);
    return owner && repo ? `${owner}/${repo}` : null;
  } catch {
    return null;
  }
}

export type SkillsShNativeAliasIdentity = {
  clawhubScan: { checkedAt: number; simulated?: true };
  source: { repo: string; authorizationStatus?: string };
  skill: {
    githubPath?: string;
    githubCurrentRepo?: string;
    githubCurrentCommit?: string;
    githubCurrentContentHash?: string;
    githubCurrentStatus?: string;
    githubScanStatus?: string;
  };
};

export function isCurrentSkillsShNativeAlias(
  digest: SkillsShMirrorDigest,
  alias: SkillsShNativeAliasIdentity,
) {
  const repo = buildSkillsShCanonicalGitHubRepo(digest);
  return Boolean(
    repo &&
    !hasSkillsShMirrorSecurityHold(digest) &&
    alias.source.repo.toLowerCase() === repo &&
    alias.source.authorizationStatus !== "revoked" &&
    (alias.skill.githubCurrentRepo ?? alias.source.repo).toLowerCase() === repo &&
    alias.skill.githubPath === normalizeGitHubPath(digest.githubPath) &&
    (digest.securityHold !== "manual-review" ||
      (alias.skill.githubCurrentCommit === digest.scan?.commit &&
        alias.skill.githubCurrentContentHash === digest.scan?.githubContentHash)) &&
    alias.skill.githubCurrentStatus === "present" &&
    alias.skill.githubScanStatus === "clean" &&
    Number.isFinite(alias.clawhubScan?.checkedAt) &&
    GITHUB_COMMIT_PATTERN.test(alias.skill.githubCurrentCommit ?? "") &&
    CONTENT_HASH_PATTERN.test(alias.skill.githubCurrentContentHash ?? ""),
  );
}

function getSkillsShMirrorPinnedSource(digest: SkillsShMirrorDigest) {
  const repo = buildSkillsShCanonicalGitHubRepo(digest);
  const path = normalizeGitHubPath(digest.githubPath);
  const commit = digest.githubCommit?.trim().toLowerCase();
  const sourceContentHash = digest.sourceContentHash?.trim().toLowerCase();
  if (
    !buildSkillsShMirrorIdentity(digest) ||
    !repo ||
    !path ||
    path !== digest.githubPath ||
    !commit ||
    !GITHUB_COMMIT_PATTERN.test(commit) ||
    !sourceContentHash ||
    !CONTENT_HASH_PATTERN.test(sourceContentHash)
  ) {
    return null;
  }
  return { repo, path, commit, sourceContentHash };
}

export function getSkillsShMirrorScanTarget(digest: SkillsShMirrorDigest) {
  if (
    digest.securityHold === "leaderboardcoup" ||
    getSkillsShSecurityHold(digest) ||
    digest.sourceFreshnessStatus !== "observed-only" ||
    digest.tombstonedAt !== undefined ||
    (!digest.active &&
      digest.claimStatus !== "pending" &&
      digest.claimStatus !== "failed" &&
      !(digest.claimStatus === "promoted" && digest.securityHold === "manual-review"))
  ) {
    return null;
  }
  return getSkillsShMirrorPinnedSource(digest);
}

export function isCurrentSkillsShMirrorScan(digest: SkillsShMirrorDigest) {
  const scan = digest.scan;
  const target = getSkillsShMirrorPinnedSource(digest);
  return Boolean(
    scan &&
    target &&
    scan.repo === target.repo &&
    scan.path === target.path &&
    scan.commit === target.commit &&
    scan.sourceContentHash === target.sourceContentHash &&
    CONTENT_HASH_PATTERN.test(scan.githubContentHash) &&
    CONTENT_HASH_PATTERN.test(scan.markdownSha256) &&
    scan.markdownPath.startsWith(`${scan.path}/`),
  );
}

export function hasCleanSkillsShMirrorScan(digest: SkillsShMirrorDigest) {
  const scan = digest.scan;
  const localFixture = scan?.kind === "local-fixture" && canUseSkillsShLocalScanFixture();
  return Boolean(
    !hasSkillsShMirrorSecurityHold(digest) &&
    isCurrentSkillsShMirrorScan(digest) &&
    scan?.status === "clean" &&
    (scan.checks ? skillsShMirrorScanStatus(scan.checks) === "clean" : localFixture) &&
    scan.jobId &&
    (scan.kind === "clawscan" || localFixture) &&
    Number.isFinite(scan.completedAt) &&
    digest.displayName === scan.displayName &&
    digest.searchSummary === scan.summary,
  );
}

export function hasSkillsShMirrorSecurityHold(digest: SkillsShMirrorDigest) {
  const hold = getSkillsShSecurityHold(digest) ?? digest.securityHold;
  if (hold !== "manual-review") return Boolean(hold);
  const scan = digest.scan;
  const reviewed = digest.reviewedScan;
  return !(
    reviewed &&
    scan?.kind === "clawscan" &&
    scan.status === "clean" &&
    scan.checks &&
    skillsShMirrorScanStatus(scan.checks) === "clean" &&
    isCurrentSkillsShMirrorScan(digest) &&
    scan.requestId === reviewed.requestId &&
    scan.jobId === reviewed.jobId &&
    scan.githubContentHash === reviewed.githubContentHash
  );
}

export function isSkillsShMirrorDigestEligible(digest: SkillsShMirrorDigest) {
  return (
    hasCleanSkillsShMirrorScan(digest) &&
    (digest.claimStatus === undefined ||
      (digest.claimStatus === "pending" && digest.claimAttempt === 1)) &&
    digest.active &&
    digest.sourceFreshnessStatus === "observed-only" &&
    digest.tombstonedAt === undefined
  );
}

export function isPublicSkillsShMirrorDigest(digest: SkillsShMirrorDigest) {
  return (
    isSkillsShMirrorDigestEligible(digest) &&
    isSkillsShMirrorVersionCooldownSatisfied(digest) &&
    digest.publicVisible &&
    digest.installable
  );
}

function upstreamCheckStatus(status: string) {
  switch (status.trim().toLowerCase()) {
    case "pass":
    case "passed":
    case "clean":
      return "passed" as const;
    case "warn":
    case "warning":
      return "warning" as const;
    case "fail":
    case "failed":
    case "unsafe":
      return "failed" as const;
    default:
      return "unavailable" as const;
  }
}

function buildUpstreamCheck(scanner: string, result: UpstreamScanner) {
  const checkedAt = result.sourceCheckedAt ? Date.parse(result.sourceCheckedAt) : Number.NaN;
  return {
    scanner,
    status: upstreamCheckStatus(result.status),
    sourceStatus: result.status,
    ...(Number.isNaN(checkedAt) ? {} : { checkedAt }),
    ...(result.sourceUrl ? { url: result.sourceUrl } : {}),
  };
}

export function buildSkillsShMirrorCatalogDetail(args: {
  digest: SkillsShMirrorDigest;
  detail: SkillsShMirrorDetail | null;
}) {
  const identity = buildSkillsShMirrorIdentity(args.digest);
  const canonicalGitHubRepo = buildSkillsShCanonicalGitHubRepo(args.digest);
  if (!identity || !canonicalGitHubRepo || !isPublicSkillsShMirrorDigest(args.digest)) return null;
  const scan = args.digest.scan!;
  const verified = args.detail?.verifiedContent;
  const content =
    args.detail?.externalId.trim().toLowerCase() === identity.externalId &&
    verified?.requestId === scan.requestId &&
    verified.path === scan.markdownPath &&
    verified.sha256 === scan.markdownSha256
      ? {
          kind: "skill-md" as const,
          path: verified.path,
          markdown: verified.markdown,
          bytes: verified.bytes,
          truncated: verified.truncated,
        }
      : null;
  return {
    source: "skills.sh" as const,
    ...identity,
    displayName: args.digest.displayName,
    summary: args.digest.searchSummary,
    categories: args.digest.inferredCategories?.length ? args.digest.inferredCategories : ["other"],
    topics: args.digest.inferredTopics ?? [],
    upstreamInstalls: args.digest.upstreamInstalls,
    lastObservedAt: args.digest.lastObservedAt,
    sourceUrl: args.digest.sourceUrl,
    canonicalRepoUrl: args.digest.canonicalRepoUrl,
    canonicalGitHubRepo,
    githubPath: args.digest.githubPath,
    githubCommit: args.digest.githubCommit,
    githubContentHash: scan.githubContentHash,
    clawhubScan: {
      status: "clean" as const,
      checkedAt: scan.completedAt!,
      ...(scan.kind === "local-fixture" ? { simulated: true as const } : {}),
    },
    sourceContentHash: args.digest.sourceContentHash,
    upstreamChecks: [
      buildUpstreamCheck(UPSTREAM_SCANNERS[0], args.digest.upstreamScanners.genAgentTrustHub),
      buildUpstreamCheck(UPSTREAM_SCANNERS[1], args.digest.upstreamScanners.socket),
      buildUpstreamCheck(UPSTREAM_SCANNERS[2], args.digest.upstreamScanners.snyk),
    ],
    content,
  };
}

function normalizeGitHubPath(value: string | undefined) {
  const path = value?.trim().replace(/^\/+|\/+$/g, "");
  if (!path) return null;
  if (
    Array.from(path).some((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint <= 0x1f || codePoint === 0x7f || "\\?#".includes(character);
    })
  ) {
    return null;
  }
  const segments = path.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return null;
  return path;
}

export function buildGitHubTreeUrl(repo: string, commit: string, path: string) {
  const encodedRepo = repo.split("/").map(encodeURIComponent).join("/");
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  return `https://github.com/${encodedRepo}/tree/${commit}/${encodedPath}`;
}

export function buildUnclaimedSkillsShInstallResolution(digest: SkillsShMirrorDigest) {
  const identity = buildSkillsShMirrorIdentity(digest);
  const repo = buildSkillsShCanonicalGitHubRepo(digest);
  const path = normalizeGitHubPath(digest.githubPath);
  const commit = digest.githubCommit?.trim().toLowerCase();
  const contentHash = digest.scan?.githubContentHash;
  if (
    !identity ||
    !repo ||
    !isPublicSkillsShMirrorDigest(digest) ||
    !path ||
    !commit ||
    !contentHash ||
    !GITHUB_COMMIT_PATTERN.test(commit) ||
    !CONTENT_HASH_PATTERN.test(contentHash)
  ) {
    return null;
  }
  return {
    ok: true as const,
    slug: identity.reference,
    installKind: "github" as const,
    github: {
      repo,
      path,
      commit,
      contentHash,
      sourceUrl: buildGitHubTreeUrl(repo, commit, path),
    },
    provenance: {
      source: "skills.sh" as const,
      reference: identity.reference,
    },
    trust: {
      clawhubScan: "scanned" as const,
      label: SKILLS_SH_SCANNED_LABEL,
      ...(digest.scan?.kind === "local-fixture" ? { simulated: true as const } : {}),
    },
    canonicalRef: null,
  };
}

export function buildUnclaimedSkillsShVerifyResponse(args: {
  digest: SkillsShMirrorDigest;
  origin: string;
}) {
  const install = buildUnclaimedSkillsShInstallResolution(args.digest);
  const identity = buildSkillsShMirrorIdentity(args.digest);
  if (!install || !identity) return null;
  return {
    schema: "clawhub.skill.verify.v1" as const,
    ok: true as const,
    decision: "pass" as const,
    reasons: [],
    slug: identity.reference,
    displayName: args.digest.displayName,
    pageUrl: `${args.origin.replace(/\/+$/g, "")}${identity.route}`,
    publisherHandle: null,
    publisherDisplayName: null,
    publisherProfileUrl: null,
    version: install.github.commit,
    resolvedFrom: "latest" as const,
    tag: null,
    createdAt: args.digest.lastObservedAt,
    card: {
      available: false as const,
      path: "skill-card.md",
      url: null,
      sha256: null,
      size: null,
      contentType: null,
    },
    artifact: {
      sourceFingerprint: install.github.contentHash,
      bundleFingerprints: [install.github.contentHash],
      files: [],
    },
    provenance: { source: "skills.sh" as const, reference: identity.reference },
    security: {
      status: "clean" as const,
      passed: true as const,
      rawStatus: "clean" as const,
      verdict: "clean" as const,
      source: "clawhub" as const,
      checkedAt: args.digest.scan!.completedAt!,
      clawhubScan: "scanned" as const,
      label: SKILLS_SH_SCANNED_LABEL,
      ...(args.digest.scan?.kind === "local-fixture" ? { simulated: true as const } : {}),
    },
    signature: { status: "unsigned" as const },
  };
}
