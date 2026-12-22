import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { runActionRef, runMutationRef, runQueryRef } from "../lib/functionRefs";
import { verifyGitHubActionsSkillsShSyncJwt } from "../lib/githubActionsOidc";
import { buildGitHubApiHeaders } from "../lib/githubAuth";
import { computeGitHubSkillFolderContentHash } from "../lib/githubSkillSync";
import { sha256Hex } from "../lib/hash";
import { applyRateLimit } from "../lib/httpRateLimit";
import {
  buildSkillInstallResolution,
  type InstallResolverSkill,
  type InstallResolverSource,
} from "../lib/installResolver";
import { getRuntimeRolloutCapabilities } from "../lib/rolloutCapabilities";
import {
  getSkillsShCatalogFixture,
  type SkillsShCatalogFixtureRow,
} from "../lib/skillsShCatalogFixtures";
import {
  buildSkillsShMirrorCatalogDetail,
  buildSkillsShCanonicalGitHubRepo,
  isCurrentSkillsShNativeAlias,
  buildUnclaimedSkillsShInstallResolution,
  buildUnclaimedSkillsShVerifyResponse,
  SKILLS_SH_SCANNED_LABEL,
  type SkillsShMirrorDetail,
  type SkillsShMirrorDigest,
} from "../lib/skillsShMirrorPublic";
import { getSkillsShSecurityHold } from "../lib/skillsShSecurityHold";
import {
  json,
  requireAdminOrResponse,
  requireApiTokenUserOrResponse,
  requireModeratorOrResponse,
  formatUserFacingErrorMessage,
  text,
} from "./shared";

const internalRefs = internal as unknown as {
  canonicalTrending: {
    getReadyNativeSnapshotInternal: unknown;
  };
  githubSkillSources: {
    getSkillsShAliasTargetInternal: unknown;
  };
  skillsShCatalog: {
    admitRealScansInternal: unknown;
    assertFreshGitHubOwnerAssignmentsInternal: unknown;
    getRunReconciliationInternal: unknown;
    getStagingLiveControlInternal: unknown;
    processFixtureBatchInternal: unknown;
    processStagingLiveBatchInternal: unknown;
    resolveKnownGitHubOwnersInternal: unknown;
    rollbackFixtureRunInternal: unknown;
    rollbackPublicationInternal: unknown;
    setCatalogPausedInternal: unknown;
    setPublicationEnabledInternal: unknown;
    startControlledCanaryScanRunInternal: unknown;
    startFixtureRunInternal: unknown;
    startStagingLiveRunInternal: unknown;
  };
  skillsShMirror: {
    cancelRunInternal: unknown;
    claimBatchLeaseInternal: unknown;
    configureInternal: unknown;
    getByExternalIdInternal: unknown;
    getClassificationStatesInternal: unknown;
    getDetailByExternalIdInternal: unknown;
    getIsolationInternal: unknown;
    getReplayRowsInternal: unknown;
    getRunInternal: unknown;
    getSourceCaptureSummaryInternal: unknown;
    getStatusInternal: unknown;
    getTrendingJoinStateInternal: unknown;
    hydrateTrendingBatchInternal: unknown;
    listDetailsPageInternal: unknown;
    listDigestsPageInternal: unknown;
    listConflictsByRunInternal: unknown;
    listFacetsPageInternal: unknown;
    processBatchInternal: unknown;
    processTrendingBatchInternal: unknown;
    reconcileBatchInternal: unknown;
    releaseBatchLeaseInternal: unknown;
    setPausedInternal: unknown;
    startRunInternal: unknown;
    storeSourcePageInternal: unknown;
  };
  skillsShMirrorVisibility: {
    deactivateAndMaterializeInternal: unknown;
    prepareNativeTrendingInternal: unknown;
    setPublicGateInternal: unknown;
    verifyAndActivateInternal: unknown;
  };
  rolloutCapabilities: { getPublicCapabilitiesInternal: unknown };
};
const mirrorPageQueries = new Map<string, unknown>([
  ["mirror-page", internalRefs.skillsShMirror.listDigestsPageInternal],
  ["mirror-detail-page", internalRefs.skillsShMirror.listDetailsPageInternal],
  ["mirror-facet-page", internalRefs.skillsShMirror.listFacetsPageInternal],
]);
const mirrorVisibilityActions = new Map<string, unknown>([
  ["mirror-verify-activate", internalRefs.skillsShMirrorVisibility.verifyAndActivateInternal],
  [
    "mirror-prepare-native-trending",
    internalRefs.skillsShMirrorVisibility.prepareNativeTrendingInternal,
  ],
  [
    "mirror-deactivate-native-trending",
    internalRefs.skillsShMirrorVisibility.deactivateAndMaterializeInternal,
  ],
]);
const MAX_GITHUB_OWNER_RESOLUTIONS = 500;
const GITHUB_OWNER_RESOLUTION_CONCURRENCY = 8;
const CONTROLLED_CANARY_FIXTURE_ID = "patrick-html-canary-v1";
const MAX_CONTROLLED_CANARY_FILES = 100;

export function parseSkillsShCatalogReference(value: string) {
  const trimmed = value.trim();
  const body = trimmed.startsWith("skills-sh:") ? trimmed.slice("skills-sh:".length) : "";
  const segments = body.split("/").map((segment) => segment.trim().toLowerCase());
  if (segments.length !== 3) return null;
  const [owner, repo, slug] = segments;
  if (!owner || !repo || !slug || [owner, repo, slug].some((part) => part.includes(":"))) {
    return null;
  }
  return { owner, repo, slug };
}

type SkillsShAliasTarget = {
  clawhubScan: { checkedAt: number; simulated?: true };
  source: InstallResolverSource;
  skill: InstallResolverSkill & {
    githubScanStatus?: "clean" | "suspicious" | "malicious" | "pending" | "failed";
    githubCurrentCommit?: string;
    githubCurrentContentHash?: string;
    githubPath?: string;
    createdAt: number;
  };
  publisher: { handle: string; displayName: string };
  canonicalRef: string;
  canonicalRoute: string;
};

async function getSkillsShResolutionState(
  ctx: ActionCtx,
  ref: { owner: string; repo: string; slug: string },
) {
  const externalId = `${ref.owner}/${ref.repo}/${ref.slug}`;
  const digest = await runQueryRef<SkillsShMirrorDigest | null>(
    ctx,
    internalRefs.skillsShMirror.getByExternalIdInternal,
    { externalId },
  );
  // Promotion deliberately outlives external publication: a public, scan-complete
  // native repo/path remains the compatibility target for the original skills.sh ref.
  if (!digest || digest.securityHold || getSkillsShSecurityHold(digest))
    return { externalId, digest: null, alias: null };
  const canonicalRepo = buildSkillsShCanonicalGitHubRepo(digest);
  const alias =
    digest.githubPath && canonicalRepo
      ? await runQueryRef<SkillsShAliasTarget | null>(
          ctx,
          internalRefs.githubSkillSources.getSkillsShAliasTargetInternal,
          { repo: canonicalRepo, path: digest.githubPath },
        )
      : null;
  if (alias && !isCurrentSkillsShNativeAlias(digest, alias))
    return { externalId, digest: null, alias: null };
  return { externalId, digest, alias };
}

async function isSkillsShPublicationEnabled(ctx: ActionCtx) {
  const capabilities = await runQueryRef<{ skillsSh: { publicCatalogEnabled: boolean } }>(
    ctx,
    internalRefs.rolloutCapabilities.getPublicCapabilitiesInternal,
    {},
  );
  return capabilities.skillsSh.publicCatalogEnabled;
}

export async function resolveSkillsShInstall(
  ctx: ActionCtx,
  request: Request,
  ref: { owner: string; repo: string; slug: string },
) {
  const { externalId, digest, alias } = await getSkillsShResolutionState(ctx, ref);
  const reference = `skills-sh:${externalId}`;
  if (!alias) {
    if (!digest || !(await isSkillsShPublicationEnabled(ctx))) return null;
    return buildUnclaimedSkillsShInstallResolution(digest);
  }
  const resolution = buildSkillInstallResolution({
    origin: new URL(request.url).origin,
    skill: alias.skill,
    source: alias.source,
    ownerHandle: alias.publisher.handle,
  });
  if (!resolution.ok) return resolution;
  return {
    ...resolution,
    provenance: {
      source: "skills.sh" as const,
      reference,
      repository: `${ref.owner}/${ref.repo}`,
      path: alias.skill.githubPath!,
      sourceUrl:
        resolution.installKind === "github" ? resolution.github.sourceUrl : digest?.sourceUrl,
    },
    trust: {
      clawhubScan: "scanned" as const,
      label: SKILLS_SH_SCANNED_LABEL,
      ...(alias.clawhubScan.simulated ? { simulated: true as const } : {}),
    },
    canonicalRef: alias.canonicalRef,
  };
}

export async function resolveSkillsShVerify(
  ctx: ActionCtx,
  request: Request,
  ref: { owner: string; repo: string; slug: string },
) {
  const { externalId, digest, alias } = await getSkillsShResolutionState(ctx, ref);
  if (!alias) {
    return digest && (await isSkillsShPublicationEnabled(ctx))
      ? buildUnclaimedSkillsShVerifyResponse({ digest, origin: new URL(request.url).origin })
      : null;
  }
  const reference = `skills-sh:${externalId}`;
  const passed = alias.skill.githubScanStatus === "clean";
  const commit = alias.skill.githubCurrentCommit!;
  const contentHash = alias.skill.githubCurrentContentHash!;
  return {
    schema: "clawhub.skill.verify.v1" as const,
    ok: passed,
    decision: passed ? ("pass" as const) : ("fail" as const),
    reasons: passed ? [] : ["security.status_not_clean"],
    slug: alias.skill.slug,
    displayName: alias.skill.displayName,
    pageUrl: `${new URL(request.url).origin}${alias.canonicalRoute}`,
    publisherHandle: alias.publisher.handle,
    publisherDisplayName: alias.publisher.displayName,
    publisherProfileUrl: `${new URL(request.url).origin}/${alias.publisher.handle}`,
    version: commit,
    resolvedFrom: "skills-sh-alias" as const,
    tag: null,
    createdAt: alias.skill.createdAt,
    card: {
      available: false,
      path: "skill-card.md",
      url: null,
      sha256: null,
      size: null,
      contentType: null,
    },
    artifact: { sourceFingerprint: contentHash, bundleFingerprints: [], files: [] },
    provenance: {
      source: "skills.sh" as const,
      reference,
      repository: `${ref.owner}/${ref.repo}`,
      path: alias.skill.githubPath!,
      commit,
      contentHash,
      sourceUrl: digest?.sourceUrl ?? null,
    },
    security: {
      status: alias.skill.githubScanStatus,
      passed,
      rawStatus: alias.skill.githubScanStatus,
      verdict: alias.skill.githubScanStatus,
      source: "clawhub" as const,
      checkedAt: alias.clawhubScan.checkedAt,
      clawhubScan: "scanned" as const,
      label: SKILLS_SH_SCANNED_LABEL,
      ...(alias.clawhubScan.simulated ? { simulated: true as const } : {}),
    },
    canonicalRef: alias.canonicalRef,
    signature: { status: "unsigned" as const },
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function requireString(record: Record<string, unknown>, key: string) {
  const value = record[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`${key} is required`);
  return value;
}

function requireNumber(record: Record<string, unknown>, key: string) {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${key} is required`);
  return value;
}

function requireBoolean(record: Record<string, unknown>, key: string) {
  const value = record[key];
  if (typeof value !== "boolean") throw new Error(`${key} is required`);
  return value;
}

function optionalMirrorSourceView(record: Record<string, unknown>) {
  const value = record.sourceView;
  if (value === undefined) return undefined;
  if (value === "leaderboard" || value === "trending") return value;
  throw new Error("sourceView must be leaderboard or trending");
}

function requireStringArray(record: Record<string, unknown>, key: string, maxItems: number) {
  const value = record[key];
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > maxItems ||
    value.some((item) => typeof item !== "string" || !item.trim())
  ) {
    throw new Error(`${key} must contain between 1 and ${maxItems} strings`);
  }
  return value as string[];
}

function decodeBase64(value: string) {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function normalizeGitHubOwners(ownersValue: unknown) {
  if (!Array.isArray(ownersValue)) throw new Error("owners is required");
  const owners = Array.from(
    new Set(
      ownersValue.map((owner) => {
        if (typeof owner !== "string" || !owner.trim()) {
          throw new Error("owner must be a non-empty string");
        }
        return owner.trim().toLowerCase();
      }),
    ),
  ).sort();
  if (owners.length < 1 || owners.length > MAX_GITHUB_OWNER_RESOLUTIONS) {
    throw new Error(`owners must contain between 1 and ${MAX_GITHUB_OWNER_RESOLUTIONS} entries`);
  }
  return owners;
}

async function fetchAuthenticatedGitHubOwners(owners: string[]) {
  if (owners.length === 0) return [];
  const headers = await buildGitHubApiHeaders({
    userAgent: "clawhub/skills-sh-catalog-test",
    allowAnonymous: false,
    useGitHubApp: false,
  });
  const resolved: Array<{ owner: string; id: number; login: string }> = [];
  for (let offset = 0; offset < owners.length; offset += GITHUB_OWNER_RESOLUTION_CONCURRENCY) {
    const batch = owners.slice(offset, offset + GITHUB_OWNER_RESOLUTION_CONCURRENCY);
    resolved.push(
      ...(await Promise.all(
        batch.map(async (owner) => {
          const response = await fetch(
            `https://api.github.com/users/${encodeURIComponent(owner)}`,
            {
              headers,
            },
          );
          if (!response.ok) {
            throw new Error(
              `Authenticated GitHub owner lookup failed with HTTP ${response.status}: ${owner}`,
            );
          }
          const payload = (await response.json()) as { id?: unknown; login?: unknown };
          const id = typeof payload.id === "number" ? payload.id : Number.NaN;
          const login = typeof payload.login === "string" ? payload.login.trim().toLowerCase() : "";
          if (!Number.isSafeInteger(id) || id <= 0 || login !== owner) {
            throw new Error(
              `Authenticated GitHub owner lookup returned invalid identity: ${owner}`,
            );
          }
          return { owner, id, login };
        }),
      )),
    );
  }
  return resolved;
}

async function fetchGitHubJson(
  url: string,
  headers: Record<string, string>,
  label: string,
  fetchImpl: typeof fetch,
) {
  const response = await fetchImpl(url, { headers });
  if (!response.ok) {
    throw new Error(`${label} failed with HTTP ${response.status}`);
  }
  return (await response.json()) as Record<string, unknown>;
}

function decodeGitHubBlob(payload: Record<string, unknown>, path: string) {
  if (payload.encoding !== "base64" || typeof payload.content !== "string") {
    throw new Error(`Controlled canary returned invalid GitHub blob content: ${path}`);
  }
  return decodeBase64(payload.content.replace(/\s+/g, ""));
}

export async function verifyControlledCanaryGitHubSource(options: {
  expected?: SkillsShCatalogFixtureRow;
  fetchImpl?: typeof fetch;
  checkedAt?: string;
}) {
  const expected =
    options.expected ??
    getSkillsShCatalogFixture(CONTROLLED_CANARY_FIXTURE_ID).findByExternalId(
      "patrick-erichsen/skills/html",
    );
  if (!expected || !expected.githubPath || !expected.githubCommit || !expected.githubContentHash) {
    throw new Error("Controlled canary fixture lacks immutable GitHub provenance");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers = await buildGitHubApiHeaders({
    userAgent: "clawhub/skills-sh-catalog-canary",
    allowAnonymous: false,
    useGitHubApp: false,
  });
  const repository = await fetchGitHubJson(
    `https://api.github.com/repos/${encodeURIComponent(expected.owner)}/${encodeURIComponent(expected.repo)}`,
    headers,
    "Controlled canary GitHub repository lookup",
    fetchImpl,
  );
  const repositoryOwner = asRecord(repository.owner);
  if (
    repository.private !== false ||
    requireString(repository, "full_name").toLowerCase() !==
      `${expected.owner}/${expected.repo}`.toLowerCase() ||
    requireNumber(repositoryOwner ?? {}, "id") !== expected.githubOwnerId ||
    requireString(repositoryOwner ?? {}, "login").toLowerCase() !== expected.owner.toLowerCase()
  ) {
    throw new Error("Controlled canary GitHub repository identity mismatch");
  }
  const commit = await fetchGitHubJson(
    `https://api.github.com/repos/${encodeURIComponent(expected.owner)}/${encodeURIComponent(expected.repo)}/git/commits/${encodeURIComponent(expected.githubCommit)}`,
    headers,
    "Controlled canary GitHub commit lookup",
    fetchImpl,
  );
  const commitSha = requireString(commit, "sha").toLowerCase();
  const commitTree = asRecord(commit.tree);
  const treeSha = requireString(commitTree ?? {}, "sha");
  if (commitSha !== expected.githubCommit.toLowerCase()) {
    throw new Error("Controlled canary GitHub commit mismatch");
  }
  const tree = await fetchGitHubJson(
    `https://api.github.com/repos/${encodeURIComponent(expected.owner)}/${encodeURIComponent(expected.repo)}/git/trees/${encodeURIComponent(treeSha)}?recursive=1`,
    headers,
    "Controlled canary GitHub tree lookup",
    fetchImpl,
  );
  if (tree.truncated !== false || !Array.isArray(tree.tree)) {
    throw new Error("Controlled canary GitHub tree is incomplete");
  }
  const prefix = `${expected.githubPath.replace(/\/+$/g, "")}/`;
  const blobs = tree.tree
    .map(asRecord)
    .filter(
      (entry): entry is Record<string, unknown> =>
        entry !== null &&
        entry.type === "blob" &&
        typeof entry.path === "string" &&
        entry.path.startsWith(prefix),
    )
    .sort((left, right) => String(left.path).localeCompare(String(right.path)));
  if (blobs.length < 1 || blobs.length > MAX_CONTROLLED_CANARY_FILES) {
    throw new Error("Controlled canary GitHub folder has an invalid file count");
  }
  const entries: Record<string, Uint8Array> = {};
  for (const blob of blobs) {
    const path = requireString(blob, "path");
    const blobSha = requireString(blob, "sha");
    const payload = await fetchGitHubJson(
      `https://api.github.com/repos/${encodeURIComponent(expected.owner)}/${encodeURIComponent(expected.repo)}/git/blobs/${encodeURIComponent(blobSha)}`,
      headers,
      `Controlled canary GitHub blob lookup: ${path}`,
      fetchImpl,
    );
    entries[path] = decodeGitHubBlob(payload, path);
  }
  const contentHash = await computeGitHubSkillFolderContentHash(entries, expected.githubPath);
  if (contentHash !== expected.githubContentHash.toLowerCase()) {
    throw new Error("Controlled canary GitHub content hash mismatch");
  }
  const checkedAt = options.checkedAt ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(checkedAt))) {
    throw new Error("Controlled canary GitHub checked time is invalid");
  }
  return {
    authentication: "clawhub-github-authenticated" as const,
    fixtureId: CONTROLLED_CANARY_FIXTURE_ID,
    externalId: expected.externalId,
    githubOwnerId: expected.githubOwnerId,
    githubRepo: `${expected.owner}/${expected.repo}`,
    githubPath: expected.githubPath,
    githubCommit: commitSha,
    githubContentHash: contentHash,
    githubCheckedAt: checkedAt,
    githubFetches: 3 + blobs.length,
  };
}

async function resolveAuthenticatedGitHubOwners(ctx: ActionCtx, ownersValue: unknown) {
  const owners = normalizeGitHubOwners(ownersValue);
  const known = await runQueryRef<{
    provenance: "stored-authenticated-staging-live";
    owners: Array<{ owner: string; id: number; login: string }>;
    missingOwners: string[];
  }>(ctx, internalRefs.skillsShCatalog.resolveKnownGitHubOwnersInternal, { owners });
  const fetched = await fetchAuthenticatedGitHubOwners(known.missingOwners);
  if (fetched.length > 0) {
    await runQueryRef(ctx, internalRefs.skillsShCatalog.assertFreshGitHubOwnerAssignmentsInternal, {
      owners: fetched.map(({ owner, id }) => ({ owner, id })),
    });
  }
  const resolved = [...known.owners, ...fetched].sort((left, right) =>
    left.owner.localeCompare(right.owner),
  );
  if (resolved.length !== owners.length) {
    throw new Error("GitHub owner resolution did not return complete coverage");
  }
  return {
    authentication: "clawhub-github-authenticated" as const,
    provenance:
      known.owners.length === 0
        ? ("live-github" as const)
        : fetched.length === 0
          ? ("stored-authenticated-staging-live" as const)
          : ("stored-authenticated-staging-live+live-github" as const),
    fetches: fetched.length,
    reused: known.owners.length,
    owners: resolved,
  };
}

async function storeArtifactFiles(
  ctx: ActionCtx,
  artifactsValue: unknown,
): Promise<{
  artifacts: Array<{
    externalId: string;
    artifactContentHash: string;
    files: Array<{
      path: string;
      size: number;
      storageId: Id<"_storage">;
      sha256: string;
      contentType?: string;
    }>;
  }>;
  storageIds: Id<"_storage">[];
}> {
  if (!Array.isArray(artifactsValue) || artifactsValue.length < 1 || artifactsValue.length > 10) {
    throw new Error("artifacts must contain between 1 and 10 entries");
  }
  const storageIds: Id<"_storage">[] = [];
  const artifacts = [];
  const externalIds = new Set<string>();
  try {
    for (const artifactValue of artifactsValue) {
      const artifact = asRecord(artifactValue);
      if (!artifact) throw new Error("artifact must be an object");
      const externalId = requireString(artifact, "externalId").trim().toLowerCase();
      if (externalIds.has(externalId)) throw new Error(`duplicate artifact: ${externalId}`);
      externalIds.add(externalId);
      const filesValue = artifact.files;
      if (!Array.isArray(filesValue) || filesValue.length < 1 || filesValue.length > 100) {
        throw new Error("artifact files must contain between 1 and 100 entries");
      }
      const files = [];
      const filePaths = new Set<string>();
      for (const fileValue of filesValue) {
        const file = asRecord(fileValue);
        if (!file) throw new Error("artifact file must be an object");
        const path = requireString(file, "path");
        if (filePaths.has(path)) throw new Error(`duplicate artifact file path: ${path}`);
        filePaths.add(path);
        const contentBase64 = requireString(file, "contentBase64");
        const bytes = decodeBase64(contentBase64);
        const declaredSha256 = requireString(file, "sha256").toLowerCase();
        if ((await sha256Hex(bytes)) !== declaredSha256) {
          throw new Error(`artifact file hash mismatch: ${path}`);
        }
        const contentType =
          typeof file.contentType === "string" && file.contentType.trim()
            ? file.contentType.trim()
            : undefined;
        const storageId = await ctx.storage.store(
          new Blob([bytes], { type: contentType ?? "application/octet-stream" }),
        );
        storageIds.push(storageId);
        files.push({
          path,
          size: bytes.byteLength,
          storageId,
          sha256: declaredSha256,
          ...(contentType ? { contentType } : {}),
        });
      }
      files.sort((left, right) => left.path.localeCompare(right.path));
      const artifactContentHash = requireString(artifact, "artifactContentHash").toLowerCase();
      const manifest = files.map((file) => `${file.path}\0${file.sha256}\n`).join("");
      const computedArtifactHash = await sha256Hex(new TextEncoder().encode(manifest));
      if (computedArtifactHash !== artifactContentHash) {
        throw new Error(`artifact manifest hash mismatch: ${externalId}`);
      }
      artifacts.push({
        externalId,
        artifactContentHash,
        files,
      });
    }
  } catch (error) {
    await Promise.allSettled(
      storageIds.map(async (storageId) => await ctx.storage.delete(storageId)),
    );
    throw error;
  }
  return { artifacts, storageIds };
}

export async function skillsShCatalogTestV1Handler(ctx: ActionCtx, request: Request) {
  const runtime = getRuntimeRolloutCapabilities();
  if (!runtime.skillsSh.runtimeEnabled) {
    return text("Not found", 404);
  }
  // Production sync uses its exact GitHub Actions identity below. Anonymous
  // ingress would redirect across origins and strip that workflow credential.
  const rate =
    runtime.environment === "production"
      ? { ok: true as const, headers: {} }
      : await applyRateLimit(ctx, request, request.method === "GET" ? "read" : "write");
  if (!rate.ok) return rate.response;
  let actor: string;
  let actorUserId: string | null = null;
  if (runtime.environment === "production") {
    if (new URL(request.url).pathname !== "/api/v1/operator/skills-sh/mirror") {
      return text("Not found", 404, rate.headers);
    }
    const authorization = request.headers.get("authorization")?.trim() ?? "";
    const match = /^Bearer\s+(.+)$/i.exec(authorization);
    if (!match) return text("Unauthorized", 401, rate.headers);
    try {
      const identity = await verifyGitHubActionsSkillsShSyncJwt(match[1]!);
      actor = `github-actions:${identity.runId}:${identity.runAttempt}`;
    } catch {
      return text("Unauthorized", 401, rate.headers);
    }
  } else {
    const auth = await requireApiTokenUserOrResponse(ctx, request, rate.headers);
    if (!auth.ok) return auth.response;
    const admin = requireAdminOrResponse(auth.user, rate.headers);
    if (!admin.ok) return admin.response;
    actor = auth.user.handle ?? String(auth.userId);
    actorUserId = String(auth.userId);
  }

  try {
    const staging =
      runtime.environment === "test"
        ? await runQueryRef<{
            environment: "test";
            deploymentName: string | null;
            buildSha: string | null;
            control: Record<string, unknown>;
          }>(ctx, internalRefs.skillsShCatalog.getStagingLiveControlInternal, {})
        : null;
    if (request.method === "GET") {
      if (!staging) return text("Not found", 404, rate.headers);
      return json(staging, 200, rate.headers);
    }
    if (request.method !== "POST") return text("Not found", 404, rate.headers);

    const body = asRecord(await request.json());
    if (!body) return text("Invalid JSON", 400, rate.headers);
    const operation = requireString(body, "operation");
    if (runtime.environment === "production" && !operation.startsWith("mirror-")) {
      return text("Not found", 404, rate.headers);
    }
    if (operation === "mirror-status") {
      const [status, nativeTrending] = await Promise.all([
        runQueryRef<Record<string, unknown>>(
          ctx,
          internalRefs.skillsShMirror.getStatusInternal,
          {},
        ),
        runQueryRef(ctx, internalRefs.canonicalTrending.getReadyNativeSnapshotInternal, {
          now: Date.now(),
        }),
      ]);
      return json({ ...status, nativeTrending }, 200, rate.headers);
    }
    if (operation === "mirror-isolation") {
      return json(
        await runQueryRef(ctx, internalRefs.skillsShMirror.getIsolationInternal, {}),
        200,
        rate.headers,
      );
    }
    const visibilityAction = mirrorVisibilityActions.get(operation);
    if (visibilityAction) {
      return json(
        await runActionRef(ctx, visibilityAction, {
          actor,
          reason: requireString(body, "reason"),
          confirm: requireString(body, "confirm"),
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "mirror-public-gate") {
      return json(
        await runMutationRef(ctx, internalRefs.skillsShMirrorVisibility.setPublicGateInternal, {
          enabled: requireBoolean(body, "enabled"),
          actor,
          reason: requireString(body, "reason"),
          confirm: requireString(body, "confirm"),
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "mirror-run") {
      return json(
        await runQueryRef(ctx, internalRefs.skillsShMirror.getRunInternal, {
          runId: requireString(body, "runId"),
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "mirror-conflicts") {
      const conflicts = await runQueryRef(
        ctx,
        internalRefs.skillsShMirror.listConflictsByRunInternal,
        {
          runId: requireString(body, "runId"),
          limit: requireNumber(body, "limit"),
        },
      );
      return json({ conflicts }, 200, rate.headers);
    }
    if (operation === "mirror-read") {
      const externalId = requireString(body, "externalId");
      const [digest, detail] = await Promise.all([
        runQueryRef(ctx, internalRefs.skillsShMirror.getByExternalIdInternal, { externalId }),
        runQueryRef(ctx, internalRefs.skillsShMirror.getDetailByExternalIdInternal, {
          externalId,
        }),
      ]);
      return json({ digest, detail }, 200, rate.headers);
    }
    if (operation === "mirror-classification-states") {
      const states = await runQueryRef(
        ctx,
        internalRefs.skillsShMirror.getClassificationStatesInternal,
        {
          externalIds: requireStringArray(body, "externalIds", 50),
        },
      );
      return json({ states }, 200, rate.headers);
    }
    if (operation === "mirror-trending-join-state") {
      return json(
        await runQueryRef(ctx, internalRefs.skillsShMirror.getTrendingJoinStateInternal, {
          externalIds: requireStringArray(body, "externalIds", 50),
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "mirror-replay-rows") {
      const rows = await runQueryRef(ctx, internalRefs.skillsShMirror.getReplayRowsInternal, {
        externalIds: requireStringArray(body, "externalIds", 50),
      });
      return json({ rows }, 200, rate.headers);
    }
    if (operation === "mirror-source-summary") {
      return json(
        await runQueryRef(ctx, internalRefs.skillsShMirror.getSourceCaptureSummaryInternal, {
          snapshotHash: requireString(body, "snapshotHash"),
        }),
        200,
        rate.headers,
      );
    }
    const pageQuery = mirrorPageQueries.get(operation);
    if (pageQuery) {
      const cursor = body.cursor;
      if (cursor !== null && typeof cursor !== "string") throw new Error("cursor is required");
      return json(
        await runQueryRef(ctx, pageQuery, {
          cursor,
          limit: requireNumber(body, "limit"),
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "mirror-configure") {
      return json(
        await runMutationRef(ctx, internalRefs.skillsShMirror.configureInternal, {
          actor,
          reason: requireString(body, "reason"),
          confirm: requireString(body, "confirm"),
          enabled: requireBoolean(body, "enabled"),
          maxRowsPerRun: requireNumber(body, "maxRowsPerRun"),
          maxRowsPerBatch: requireNumber(body, "maxRowsPerBatch"),
          maxDetailBytes: requireNumber(body, "maxDetailBytes"),
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "mirror-start") {
      const sourceView = optionalMirrorSourceView(body);
      return json(
        await runMutationRef(ctx, internalRefs.skillsShMirror.startRunInternal, {
          actor,
          reason: requireString(body, "reason"),
          snapshotId: requireString(body, "snapshotId"),
          ...(sourceView ? { sourceView } : {}),
          ...(typeof body.sourceSnapshotHash === "string"
            ? { sourceSnapshotHash: requireString(body, "sourceSnapshotHash") }
            : {}),
          ...(typeof body.sourceCaptureWrites === "number"
            ? { sourceCaptureWrites: requireNumber(body, "sourceCaptureWrites") }
            : {}),
          sourceTotal: requireNumber(body, "sourceTotal"),
          sourcePageSize: requireNumber(body, "sourcePageSize"),
          sourceMeasuredAt: requireString(body, "sourceMeasuredAt"),
          ...(typeof body.sourceRequests === "number"
            ? { sourceRequests: requireNumber(body, "sourceRequests") }
            : {}),
          ...(typeof body.sourceDurationMs === "number"
            ? { sourceDurationMs: requireNumber(body, "sourceDurationMs") }
            : {}),
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "mirror-source-page-store") {
      if (!Array.isArray(body.rows)) throw new Error("rows is required");
      const sourceView = optionalMirrorSourceView(body);
      return json(
        await runMutationRef(ctx, internalRefs.skillsShMirror.storeSourcePageInternal, {
          snapshotHash: requireString(body, "snapshotHash"),
          ...(sourceView ? { sourceView } : {}),
          page: requireNumber(body, "page"),
          sourceTotal: requireNumber(body, "sourceTotal"),
          pageLength: requireNumber(body, "pageLength"),
          hasMore: requireBoolean(body, "hasMore"),
          identityHash: requireString(body, "identityHash"),
          contentHash: requireString(body, "contentHash"),
          sourceBytes: requireNumber(body, "sourceBytes"),
          serializedBytes: requireNumber(body, "serializedBytes"),
          rows: body.rows,
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "mirror-batch") {
      if (!Array.isArray(body.rows)) throw new Error("rows is required");
      return json(
        await runMutationRef(ctx, internalRefs.skillsShMirror.processBatchInternal, {
          runId: requireString(body, "runId"),
          leaseToken: requireString(body, "leaseToken"),
          page: requireNumber(body, "page"),
          offset: requireNumber(body, "offset"),
          pageLength: requireNumber(body, "pageLength"),
          hasMore: requireBoolean(body, "hasMore"),
          sourceTotal: requireNumber(body, "sourceTotal"),
          sourceRequests: requireNumber(body, "sourceRequests"),
          sourceBytes: requireNumber(body, "sourceBytes"),
          rows: body.rows,
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "mirror-trending-hydrate") {
      if (!Array.isArray(body.rows)) throw new Error("rows is required");
      return json(
        await runMutationRef(ctx, internalRefs.skillsShMirror.hydrateTrendingBatchInternal, {
          runId: requireString(body, "runId"),
          leaseToken: requireString(body, "leaseToken"),
          page: requireNumber(body, "page"),
          offset: requireNumber(body, "offset"),
          ...(typeof body.sourceRequests === "number"
            ? { sourceRequests: requireNumber(body, "sourceRequests") }
            : {}),
          ...(typeof body.sourceBytes === "number"
            ? { sourceBytes: requireNumber(body, "sourceBytes") }
            : {}),
          rows: body.rows,
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "mirror-trending-batch") {
      if (!Array.isArray(body.rows)) throw new Error("rows is required");
      return json(
        await runMutationRef(ctx, internalRefs.skillsShMirror.processTrendingBatchInternal, {
          runId: requireString(body, "runId"),
          leaseToken: requireString(body, "leaseToken"),
          page: requireNumber(body, "page"),
          offset: requireNumber(body, "offset"),
          pageLength: requireNumber(body, "pageLength"),
          hasMore: requireBoolean(body, "hasMore"),
          sourceTotal: requireNumber(body, "sourceTotal"),
          rows: body.rows,
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "mirror-batch-claim" || operation === "mirror-batch-release") {
      const args = {
        runId: requireString(body, "runId"),
        page: requireNumber(body, "page"),
        offset: requireNumber(body, "offset"),
        leaseToken: requireString(body, "leaseToken"),
      };
      return json(
        await runMutationRef(
          ctx,
          operation === "mirror-batch-claim"
            ? internalRefs.skillsShMirror.claimBatchLeaseInternal
            : internalRefs.skillsShMirror.releaseBatchLeaseInternal,
          args,
        ),
        200,
        rate.headers,
      );
    }
    if (operation === "mirror-pause") {
      return json(
        await runMutationRef(ctx, internalRefs.skillsShMirror.setPausedInternal, {
          runId: requireString(body, "runId"),
          paused: requireBoolean(body, "paused"),
          actor,
          reason: requireString(body, "reason"),
          confirm: requireString(body, "confirm"),
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "mirror-cancel") {
      return json(
        await runMutationRef(ctx, internalRefs.skillsShMirror.cancelRunInternal, {
          runId: requireString(body, "runId"),
          actor,
          reason: requireString(body, "reason"),
          confirm: requireString(body, "confirm"),
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "mirror-reconcile") {
      return json(
        await runMutationRef(ctx, internalRefs.skillsShMirror.reconcileBatchInternal, {
          runId: requireString(body, "runId"),
          limit: requireNumber(body, "limit"),
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "verify-canary") {
      return json(await verifyControlledCanaryGitHubSource({}), 200, rate.headers);
    }
    if (operation === "start-canary") {
      const verification = await verifyControlledCanaryGitHubSource({});
      const sourceVerification = {
        githubOwnerId: verification.githubOwnerId,
        githubCommit: verification.githubCommit,
        githubContentHash: verification.githubContentHash,
        githubCheckedAt: verification.githubCheckedAt,
        githubFetches: verification.githubFetches,
      };
      const result = await runMutationRef<{ runId: string }>(
        ctx,
        internalRefs.skillsShCatalog.startFixtureRunInternal,
        {
          fixtureId: CONTROLLED_CANARY_FIXTURE_ID,
          actor,
          reason: requireString(body, "reason"),
          sourceVerification,
        },
      );
      return json({ ...result, sourceVerification: verification }, 200, rate.headers);
    }
    if (operation === "start-canary-scan") {
      return json(
        await runMutationRef(
          ctx,
          internalRefs.skillsShCatalog.startControlledCanaryScanRunInternal,
          {
            actor,
            reason: requireString(body, "reason"),
          },
        ),
        200,
        rate.headers,
      );
    }
    if (operation === "set-publication") {
      return json(
        await runMutationRef(ctx, internalRefs.skillsShCatalog.setPublicationEnabledInternal, {
          enabled: requireBoolean(body, "enabled"),
          actor,
          reason: requireString(body, "reason"),
          confirm: requireString(body, "confirm"),
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "set-pause") {
      return json(
        await runMutationRef(ctx, internalRefs.skillsShCatalog.setCatalogPausedInternal, {
          paused: requireBoolean(body, "paused"),
          actor,
          reason: requireString(body, "reason"),
          confirm: requireString(body, "confirm"),
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "rollback-publication") {
      return json(
        await runMutationRef(ctx, internalRefs.skillsShCatalog.rollbackPublicationInternal, {
          externalId: requireString(body, "externalId"),
          attemptId: requireString(body, "attemptId"),
          actor,
          reason: requireString(body, "reason"),
          confirm: requireString(body, "confirm"),
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "process-fixture") {
      return json(
        await runMutationRef(ctx, internalRefs.skillsShCatalog.processFixtureBatchInternal, {
          runId: requireString(body, "runId"),
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "reconcile") {
      return json(
        await runQueryRef(ctx, internalRefs.skillsShCatalog.getRunReconciliationInternal, {
          runId: requireString(body, "runId"),
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "rollback-canary") {
      return json(
        await runMutationRef(ctx, internalRefs.skillsShCatalog.rollbackFixtureRunInternal, {
          runId: requireString(body, "runId"),
          actor,
          reason: requireString(body, "reason"),
          confirm: requireString(body, "confirm"),
        }),
        200,
        rate.headers,
      );
    }
    if (operation === "resolve-owners") {
      return json(await resolveAuthenticatedGitHubOwners(ctx, body.owners), 200, rate.headers);
    }
    if (operation === "start") {
      const result = await runMutationRef(
        ctx,
        internalRefs.skillsShCatalog.startStagingLiveRunInternal,
        {
          actor,
          reason: requireString(body, "reason"),
          snapshotId: requireString(body, "snapshotId"),
          sourceCapturedAt: requireString(body, "sourceCapturedAt"),
          snapshotCaptureFetches: requireNumber(body, "snapshotCaptureFetches"),
          fixtureLength: requireNumber(body, "fixtureLength"),
        },
      );
      return json(result, 200, rate.headers);
    }
    if (operation === "batch") {
      if (!Array.isArray(body.rows)) throw new Error("rows is required");
      const result = await runMutationRef(
        ctx,
        internalRefs.skillsShCatalog.processStagingLiveBatchInternal,
        {
          runId: requireString(body, "runId"),
          cursor: requireNumber(body, "cursor"),
          rows: body.rows,
        },
      );
      return json(result, 200, rate.headers);
    }
    if (operation === "admit") {
      if (!actorUserId) throw new Error("Test operator user is required");
      if (!Array.isArray(body.externalIds)) throw new Error("externalIds is required");
      const stored = await storeArtifactFiles(ctx, body.artifacts);
      let result: {
        admittedExternalIds: string[];
        [key: string]: unknown;
      };
      try {
        result = await runActionRef(ctx, internalRefs.skillsShCatalog.admitRealScansInternal, {
          runId: requireString(body, "runId"),
          externalIds: body.externalIds,
          actorUserId,
          artifacts: stored.artifacts,
        });
      } catch (error) {
        await Promise.allSettled(
          stored.storageIds.map(async (storageId) => await ctx.storage.delete(storageId)),
        );
        throw error;
      }
      const admittedExternalIds = new Set(result.admittedExternalIds);
      const unlinkedStorageIds = stored.artifacts
        .filter((artifact) => !admittedExternalIds.has(artifact.externalId))
        .flatMap((artifact) => artifact.files.map((file) => file.storageId));
      await Promise.allSettled(
        unlinkedStorageIds.map(async (storageId) => await ctx.storage.delete(storageId)),
      );
      return json(result, 200, rate.headers);
    }
    return text("Unknown operation", 400, rate.headers);
  } catch (error) {
    const message = error instanceof Error ? error.message : "skills.sh Test operation failed";
    const unavailable =
      message.includes("permanent Test") || message.includes("available only in permanent Test");
    return text(unavailable ? "Not found" : message, unavailable ? 404 : 400, rate.headers);
  }
}

export async function skillsShCatalogPublicV1Handler(ctx: ActionCtx, request: Request) {
  if (!getRuntimeRolloutCapabilities().skillsSh.runtimeEnabled) {
    return text("Not found", 404);
  }
  const rate = await applyRateLimit(ctx, request, request.method === "GET" ? "read" : "write");
  if (!rate.ok) return rate.response;
  const prefix = "/api/v1/skills-sh/";
  const pathname = new URL(request.url).pathname;
  if (!pathname.startsWith(prefix)) return text("Not found", 404, rate.headers);
  let segments: string[];
  try {
    segments = pathname
      .slice(prefix.length)
      .split("/")
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment).trim().toLowerCase());
  } catch {
    return text("Not found", 404, rate.headers);
  }
  const featured = segments.at(-1) === "featured";
  if (request.method === "POST" && featured && segments.length === 4) {
    const headers = new Headers(rate.headers);
    headers.set("Cache-Control", "private, no-store");
    const auth = await requireApiTokenUserOrResponse(ctx, request, headers);
    if (!auth.ok) return auth.response;
    const staff = requireModeratorOrResponse(auth.user, headers);
    if (!staff.ok) return staff.response;
    let body: Record<string, unknown> | null;
    try {
      body = asRecord(await request.json());
    } catch {
      return text("Invalid JSON body", 400, headers);
    }
    if (typeof body?.featured !== "boolean")
      return text("featured must be a boolean", 400, headers);
    try {
      const result = await ctx.runMutation(internal.featuredSkills.setExternalForUserInternal, {
        actorUserId: auth.userId,
        externalId: segments.slice(0, 3).join("/"),
        featured: body.featured,
      });
      return json(result, 200, headers);
    } catch (error) {
      if (
        !(error instanceof ConvexError) &&
        !/(?:Uncaught\s+)?ConvexError:/.test(error instanceof Error ? error.message : "")
      )
        return text("Internal Server Error", 500, headers);
      return text(formatUserFacingErrorMessage(error, "Feature update failed"), 400, headers);
    }
  }
  if (request.method !== "GET") return text("Not found", 404, rate.headers);
  const install = segments.at(-1) === "install";
  if ((install && segments.length !== 4) || (!install && segments.length !== 3)) {
    return text("Not found", 404, rate.headers);
  }
  const [owner, repo, slug] = segments;
  if (!owner || !repo || !slug || [owner, repo, slug].some((part) => part.includes(":"))) {
    return text("Not found", 404, rate.headers);
  }
  const ref = { owner, repo, slug };
  if (install) {
    const resolution = await resolveSkillsShInstall(ctx, request, ref);
    if (!resolution) return text("Skill not found", 404, rate.headers);
    return json(resolution, resolution.ok ? 200 : resolution.status, rate.headers);
  }
  const externalId = `${owner}/${repo}/${slug}`;
  const [digest, detail] = await Promise.all([
    runQueryRef<SkillsShMirrorDigest | null>(
      ctx,
      internalRefs.skillsShMirror.getByExternalIdInternal,
      { externalId },
    ),
    runQueryRef<SkillsShMirrorDetail | null>(
      ctx,
      internalRefs.skillsShMirror.getDetailByExternalIdInternal,
      { externalId },
    ),
  ]);
  if (!digest || !(await isSkillsShPublicationEnabled(ctx))) {
    return text("Skill not found", 404, rate.headers);
  }
  const entry = digest ? buildSkillsShMirrorCatalogDetail({ digest, detail }) : null;
  return entry ? json(entry, 200, rate.headers) : text("Skill not found", 404, rate.headers);
}
