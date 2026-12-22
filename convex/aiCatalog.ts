import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { isPublishedPackageRelease } from "./lib/packageReleaseVisibility";
import { getPackageDownloadSecurityBlock, isPackageBlockedFromPublic } from "./lib/packageSecurity";
import {
  resolvePublicBrowseVersionForSkill,
  shouldExcludeSkillFromPublicBrowse,
} from "./lib/publicBrowse";
import { isSecurityScanStatusCompletedNonBlocked } from "./lib/securityScanPolicy";
import {
  getPublicSkillVersionDownloadBlock,
  getSkillFileModerationInfoFromSkill,
} from "./lib/skillFileAccess";

// Unlike the general publisher helper, the legacy path must not collect an
// unbounded membership list. Overflow is an explicit error, not a partial catalog.
export function catalogPublisherReadBudget() {
  let bytes = 0;
  return (value: unknown) => {
    bytes += new TextEncoder().encode(JSON.stringify(value)).length;
    if (bytes > 4_000_000) throw new ConvexError("ai_catalog_read_budget_exceeded");
  };
}

export async function getCatalogPublisher(
  ctx: Pick<QueryCtx, "db">,
  publisher: Doc<"publishers"> | null,
  charge = catalogPublisherReadBudget(),
) {
  charge(publisher);
  if (!publisher || publisher.deletedAt || publisher.deactivatedAt) return null;
  if (publisher.kind !== "user") return publisher;
  if (publisher.linkedUserId) {
    const user = await ctx.db.get(publisher.linkedUserId);
    charge(user);
    return user && !user.deletedAt && !user.deactivatedAt ? publisher : null;
  }
  const owners = await ctx.db
    .query("publisherMembers")
    .withIndex("by_publisher_and_role", (q) =>
      q.eq("publisherId", publisher._id).eq("role", "owner"),
    )
    .take(17);
  charge(owners);
  if (owners.length > 16) throw new ConvexError("ai_catalog_legacy_owner_limit_exceeded");
  for (const owner of owners) {
    const user = await ctx.db.get(owner.userId);
    charge(user);
    if (user && !user.deletedAt && !user.deactivatedAt) return publisher;
  }
  return null;
}

export const catalogArtifact = v.object({
  displayName: v.string(),
  description: v.union(v.string(), v.null()),
  tags: v.array(v.string()),
  kind: v.string(),
  name: v.string(),
  version: v.string(),
  representativeQueries: v.array(v.string()),
  gzip: v.boolean(),
  path: v.string(),
});

function metadata(row: Doc<"skills"> | Doc<"packages">) {
  return {
    displayName: row.displayName,
    description: row.summary ?? null,
    tags: [...new Set([...(row.categories ?? []), ...(row.topics ?? [])])].slice(0, 32),
  };
}

function representativeQueries(manifest: unknown) {
  if (!manifest || typeof manifest !== "object" || !("representativeQueries" in manifest))
    return [];
  const queries = manifest.representativeQueries;
  return Array.isArray(queries)
    ? queries
        .filter((s): s is string => typeof s === "string" && !!s.trim() && s.length <= 512)
        .slice(0, 10)
    : [];
}

export async function packageEntries(ctx: QueryCtx, pkg: Doc<"packages">) {
  if (
    (pkg.family !== "code-plugin" && pkg.family !== "bundle-plugin") ||
    pkg.channel === "private" ||
    pkg.consolidatedInto ||
    pkg.softDeletedAt ||
    !pkg.latestReleaseId ||
    isPackageBlockedFromPublic(pkg.scanStatus)
  )
    return [];
  const release = await ctx.db.get(pkg.latestReleaseId);
  if (!isPublishedPackageRelease(release, pkg._id) || getPackageDownloadSecurityBlock(release))
    return [];
  const gzip = release.artifactKind === "npm-pack";
  if (gzip ? !release.clawpackStorageId : !release.files.length && !release.clawpackStorageId)
    return [];
  const kinds: string[] = [];
  if (pkg.family === "code-plugin") kinds.push("openclaw-plugin");
  else if (release.bundleManifestFormat && release.bundleManifestFormat !== "agent")
    kinds.push(release.bundleManifestFormat + "-plugin");
  if (release.agentPluginSchema) kinds.push("agent-plugin");
  if (!kinds.length) kinds.push("bundle-plugin");
  const queries = representativeQueries(
    release.extractedPluginManifest ?? release.normalizedBundleManifest,
  );
  const path = "/api/v1/packages/" + encodeURIComponent(pkg.name);
  return kinds.map((kind) => ({
    ...metadata(pkg),
    kind,
    name: pkg.normalizedName,
    version: release.version,
    representativeQueries: queries.length
      ? queries
      : (release.pluginManifestSummary?.recommendedPrompts ?? []),
    // The normal compatibility ZIP wraps files in package/; Agent Plugins require a root plugin.json.
    gzip: gzip && kind !== "agent-plugin",
    path:
      gzip && kind !== "agent-plugin"
        ? path + "/versions/" + encodeURIComponent(release.version) + "/artifact/download"
        : path +
          "/download?version=" +
          encodeURIComponent(release.version) +
          (kind === "agent-plugin" ? "&format=agent-plugin" : ""),
  }));
}

export async function skillEntries(ctx: QueryCtx, skill: Doc<"skills">, handle: string) {
  if (shouldExcludeSkillFromPublicBrowse(skill)) return [];
  const path =
    "/api/v1/agent-skills/" +
    encodeURIComponent(handle) +
    "/" +
    encodeURIComponent(skill.slug) +
    "/archive?";
  const base = {
    ...metadata(skill),
    name: skill.slug,
    kind: "skill",
    gzip: false,
    representativeQueries: [] as string[],
  };
  if (skill.installKind === "github") {
    const { githubCurrentCommit: commit, githubCurrentContentHash: contentHash } = skill;
    if (
      !commit ||
      !contentHash ||
      !skill.githubSourceId ||
      skill.githubRemovedAt ||
      skill.githubCurrentStatus !== "present" ||
      !isSecurityScanStatusCompletedNonBlocked(skill.githubScanStatus)
    )
      return [];
    const source = await ctx.db.get(skill.githubSourceId);
    if (!source || source.ownerPublisherId !== skill.ownerPublisherId) return [];
    return [
      {
        ...base,
        version: commit,
        path: path + new URLSearchParams({ commit, contentHash }).toString(),
      },
    ];
  }
  const version = await resolvePublicBrowseVersionForSkill(ctx, skill);
  if (
    !version ||
    !version.files.some((file) => /^skills?[.]md$/i.test(file.path)) ||
    getPublicSkillVersionDownloadBlock(
      getSkillFileModerationInfoFromSkill(skill),
      version,
      skill.latestVersionId,
    )
  )
    return [];
  return [
    {
      ...base,
      version: version.version,
      path: path + "version=" + encodeURIComponent(version.version),
    },
  ];
}
