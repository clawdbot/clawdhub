import { resolvePluginLinks } from "clawhub-schema/pluginLinks";
import { ArrowUpRight, Pencil, Plus } from "lucide-react";
import type { ReactNode } from "react";
import {
  buildPluginCategoryBrowseHref,
  buildPluginTopicBrowseHref,
  formatCatalogTopicLabel,
  getPluginCategoryBySlug,
} from "../lib/categories";
import type { PackageDetailResponse, PackageVersionDetail } from "../lib/packageApi";
import { buildPluginSecurityAuditHref } from "../lib/pluginRoutes";
import { GitHubIcon } from "./BrandIcons";
import { CatalogDetailFact, useCatalogDateFormatter } from "./CatalogDetailLayout";
import { DetailSecuritySummary, DetailSecuritySummaryLabel } from "./DetailSecuritySummary";
import { WorkflowPublicationFact } from "./WorkflowPublicationFact";

function RailLink({
  href,
  label,
  icon,
  nofollow = false,
}: {
  href: string;
  label: string;
  icon?: ReactNode;
  nofollow?: boolean;
}) {
  return (
    <a
      className="plugin-catalog-external-link"
      href={href}
      target="_blank"
      rel={nofollow ? "noopener noreferrer nofollow" : "noopener noreferrer"}
      data-analytics-public-detail=""
      title={label}
    >
      {icon}
      <span className="plugin-catalog-external-link__path">{label}</span>
      <ArrowUpRight size={12} aria-hidden="true" />
    </a>
  );
}

function repositoryLink(raw: string | undefined) {
  if (!raw) return null;
  const input = /^[\w.-]+\/[\w.-]+$/u.test(raw)
    ? `https://github.com/${raw}`
    : raw.replace(/^git\+/u, "");
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
  const github = url.hostname === "github.com";
  const [owner, repo] = url.pathname.split("/").filter(Boolean);
  const label =
    github && owner && repo
      ? `${owner}/${repo.replace(/\.git$/u, "")}`
      : url.hostname + url.pathname.replace(/\/$/u, "");
  return (
    <RailLink
      href={github && owner && repo ? `https://github.com/${label}` : url.href}
      label={label}
      icon={github && <GitHubIcon size={15} />}
    />
  );
}

// Same precision as the catalog in Control UI; never substitute a period-specific count.
function compactCount(value: number) {
  if (value < 1_000) return value.toLocaleString("en-US");
  const scale = value >= 999_500_000 ? 1_000_000_000 : value >= 999_500 ? 1_000_000 : 1_000;
  const count = value / scale;
  return (
    String(count >= 100 ? Math.round(count) : Number(count.toFixed(1))) +
    (scale === 1_000 ? "k" : scale === 1_000_000 ? "m" : "b")
  );
}

export function PluginCatalogRail({
  pkg,
  release,
  ownerHandle,
  releaseDetails,
  onEditTopics,
}: {
  pkg: NonNullable<PackageDetailResponse["package"]>;
  release: PackageVersionDetail["version"];
  ownerHandle?: string | null;
  releaseDetails: ReactNode;
  onEditTopics?: () => void;
}) {
  const publishedDate = useCatalogDateFormatter();
  const categories = (pkg.categories ?? []).flatMap(
    (value) => getPluginCategoryBySlug(value) ?? [],
  );
  const topics = (pkg.topics ?? []).map((topic) => topic.trim()).filter(Boolean);
  const repo = repositoryLink((release?.verification ?? pkg.verification)?.sourceRepo);
  const links = resolvePluginLinks({ openclaw: release?.pluginManifestSummary });
  const serviceLinks = [
    ["Website", links.homepage],
    ["Privacy Policy", links.privacyPolicyUrl],
    ["Terms of Service", links.termsOfServiceUrl],
  ] as const;
  const blocked =
    pkg.scanStatus === "malicious" || release?.verification?.scanStatus === "malicious";
  return (
    <div className="catalog-detail__facts" role="group" aria-label="Plugin metadata">
      {release || pkg.latestVersion ? (
        <CatalogDetailFact label={<DetailSecuritySummaryLabel />} wide>
          <DetailSecuritySummary
            auditHref={buildPluginSecurityAuditHref(pkg.name, {
              ownerHandle: ownerHandle ?? pkg.ownerHandle,
              ...(pkg.latestVersion || !release ? {} : { version: release.version }),
            })}
            llmAnalysis={blocked ? null : release?.llmAnalysis}
            githubScanStatus={blocked ? "malicious" : undefined}
          />
        </CatalogDetailFact>
      ) : null}
      <CatalogDetailFact label="Version">{releaseDetails}</CatalogDetailFact>
      <CatalogDetailFact label="Updated">
        <time dateTime={new Date(pkg.updatedAt).toISOString()}>
          {publishedDate.format(pkg.updatedAt)}
        </time>
      </CatalogDetailFact>
      <CatalogDetailFact label="Published">
        <time dateTime={new Date(pkg.createdAt).toISOString()}>
          {publishedDate.format(pkg.createdAt)}
        </time>
      </CatalogDetailFact>
      {pkg.stats ? (
        <CatalogDetailFact label="Downloads">{compactCount(pkg.stats.downloads)}</CatalogDetailFact>
      ) : null}
      <WorkflowPublicationFact version={release?.version} publication={release?.publication} />
      {categories.length ? (
        // Full row like Topics: half of the 248px sidebar is narrower than labels such as
        // "Documents & files", which used to wrap inside their fixed-height chip.
        <CatalogDetailFact label="Categories" wide>
          <span className="plugin-catalog-chips" aria-label="Categories">
            {categories.map((category) => (
              <a
                key={category.slug}
                href={buildPluginCategoryBrowseHref(category)}
                aria-label={`View ${category.label} plugins`}
              >
                <span>{category.label}</span>
              </a>
            ))}
          </span>
        </CatalogDetailFact>
      ) : null}
      {repo ? (
        <CatalogDetailFact label="Repository" wide>
          {repo}
        </CatalogDetailFact>
      ) : null}
      {topics.length || onEditTopics ? (
        <CatalogDetailFact label="Topics" wide>
          <span className="plugin-catalog-chips" aria-label="Topics">
            {topics.map((topic) => (
              <a
                key={topic}
                href={buildPluginTopicBrowseHref(topic)}
                aria-label={`View plugins tagged ${formatCatalogTopicLabel(topic)}`}
              >
                <span>{formatCatalogTopicLabel(topic)}</span>
              </a>
            ))}
            {onEditTopics ? (
              <button
                type="button"
                aria-label={topics.length ? "Edit topics" : "Add topics"}
                onClick={onEditTopics}
              >
                {topics.length ? <Pencil size={12} /> : <Plus size={12} />}{" "}
                {topics.length ? "Edit" : "Add topics"}
              </button>
            ) : null}
          </span>
        </CatalogDetailFact>
      ) : null}
      {serviceLinks.map(([label, href]) =>
        href ? (
          <CatalogDetailFact key={label} label={label} wide>
            <RailLink
              href={href}
              label={href.slice("https://".length).replace(/\/$/u, "")}
              nofollow
            />
          </CatalogDetailFact>
        ) : null,
      )}
    </div>
  );
}
