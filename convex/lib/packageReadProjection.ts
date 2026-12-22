import type { WorkflowPublication } from "clawhub-schema";
import type { Doc, Id } from "../_generated/dataModel";
import { toReleaseArtifact } from "./packageArtifacts";
import { resolvePackageReleaseScanStatus } from "./packageSecurity";
import type { PublicPublisher } from "./public";

export type ReleaseLike = {
  agentPluginSchema?: string;
  _id: Id<"packageReleases">;
  packageId: Id<"packages">;
  version: string;
  publication?: WorkflowPublication;
  createdAt: number;
  changelog: string;
  icon?: Doc<"packageReleases">["icon"];
  distTags?: string[];
  files: Array<{
    path: string;
    size: number;
    sha256: string;
    storageId: Id<"_storage">;
    contentType?: string;
  }>;
  compatibility?: Doc<"packageReleases">["compatibility"];
  pluginManifestSummary?: Doc<"packageReleases">["pluginManifestSummary"];
  templateManifestSummary?: Doc<"packageReleases">["clawManifestSummary"];
  templateInventory?: Doc<"packageReleases">["templateInventory"];
  clawManifestSummary?: Doc<"packageReleases">["clawManifestSummary"];
  verification?: Doc<"packageReleases">["verification"];
  extractedPackageJson?: Doc<"packageReleases">["extractedPackageJson"];
  sha256hash?: string;
  aigAnalysis?: Doc<"packageReleases">["aigAnalysis"];
  skillSpectorAnalysis?: Doc<"packageReleases">["skillSpectorAnalysis"];
  endorAnalysis?: Doc<"packageReleases">["endorAnalysis"];
  llmAnalysis?: Doc<"packageReleases">["llmAnalysis"];
  manualModeration?: Doc<"packageReleases">["manualModeration"];
  integritySha256?: string;
  artifactKind?: Doc<"packageReleases">["artifactKind"];
  clawpackStorageId?: Doc<"packageReleases">["clawpackStorageId"];
  clawpackSha256?: string;
  clawpackSize?: number;
  clawpackFormat?: "tgz";
  npmIntegrity?: string;
  npmShasum?: string;
  npmTarballName?: string;
  npmUnpackedSize?: number;
  npmFileCount?: number;
  softDeletedAt?: number;
  ownerDeletedAt?: number;
  publicationStatus?: "pending" | "published" | "blocked";
};

export type PublicPackageDocLike = {
  _id: Id<"packages">;
  name: string;
  displayName: string;
  family: "skill" | "code-plugin" | "bundle-plugin" | "template";
  tags: Record<string, Id<"packageReleases">>;
  latestReleaseId?: Id<"packageReleases">;
  channel: "official" | "community" | "private";
  isOfficial: boolean;
  inheritsOfficial?: boolean;
  scanStatus?: Doc<"packages">["scanStatus"];
  publicDownloadBlocked?: boolean;
  runtimeId?: string;
  summary?: string;
  latestVersion?: string | null;
  latestVersionPublication?: WorkflowPublication;
  compatibility?: Doc<"packages">["compatibility"];
  verification?: Doc<"packages">["verification"];
  artifact?: NonNullable<NonNullable<Doc<"packages">["latestVersionSummary"]>["artifact"]>;
  templateManifestSummary?: Doc<"packageReleases">["clawManifestSummary"];
  templateInventory?: Doc<"packageReleases">["templateInventory"];
  stats?: { downloads: number; installs: number; stars: number; versions: number };
  createdAt: number;
  updatedAt: number;
};

export function toPackageVersionResponse(release: ReleaseLike, packageName: string) {
  const scanStatus = resolvePackageReleaseScanStatus(release);
  const verification = release.verification ? { ...release.verification, scanStatus } : null;
  return {
    version: release.version,
    ...(release.publication ? { publication: release.publication } : {}),
    createdAt: release.createdAt,
    changelog: release.changelog,
    icon: release.icon ?? null,
    distTags: release.distTags ?? [],
    files: release.files.map((file) => ({
      path: file.path,
      size: file.size,
      sha256: file.sha256,
      contentType: file.contentType,
    })),
    compatibility: release.compatibility ?? null,
    pluginManifestSummary: release.pluginManifestSummary ?? null,
    templateManifestSummary: release.templateManifestSummary ?? release.clawManifestSummary ?? null,
    ...(release.templateInventory ? { templateInventory: release.templateInventory } : {}),
    verification,
    artifact: toReleaseArtifact(release, packageName),
    sha256hash: release.sha256hash ?? null,
    ...(release.aigAnalysis ? { aigAnalysis: release.aigAnalysis } : {}),
    skillSpectorAnalysis: release.skillSpectorAnalysis ?? null,
    ...(release.endorAnalysis ? { endorAnalysis: release.endorAnalysis } : {}),
    llmAnalysis: release.llmAnalysis ?? null,
  };
}

export function toPackageMetadataResponse(
  pkg: PublicPackageDocLike,
  owner: PublicPublisher | null,
  tags: Record<string, string>,
) {
  return {
    package: {
      ...toPackageDetailResponsePackage(pkg),
      isOfficial: pkg.isOfficial || pkg.inheritsOfficial === true,
      tags,
    },
    owner: owner
      ? {
          handle: owner.handle ?? null,
          displayName: owner.displayName ?? null,
          image: owner.image ?? null,
          official: owner.official === true,
        }
      : null,
  };
}

function toPackageDetailResponsePackage(pkg: PublicPackageDocLike) {
  const {
    inheritsOfficial: _inheritsOfficial,
    capabilityTags: _capabilityTags,
    capabilities: _capabilities,
    executesCode: _executesCode,
    ...publicPackage
  } = pkg as PublicPackageDocLike & {
    capabilityTags?: unknown;
    capabilities?: unknown;
    executesCode?: unknown;
  };
  return publicPackage;
}
