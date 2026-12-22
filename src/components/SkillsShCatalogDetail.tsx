import { ShieldAlert } from "lucide-react";
import { getSkillCategoriesForSkill } from "../lib/categories";
import {
  isSkillsShCatalogInstallable,
  type SkillsShCatalogDetail,
  type SkillsShUpstreamCheck,
} from "../lib/skillsShCatalog";
import { truncateText } from "../lib/truncateText";
import { GitHubIcon } from "./BrandIcons";
import { MarkdownPreview } from "./MarkdownPreview";
import { SidebarMetadata } from "./SidebarMetadata";
import { SkillDetailPageView, type SkillDetailViewSkill } from "./SkillDetailPageView";
import { stripFrontmatter } from "./skillDetailUtils";
import { SkillCommandLineCard } from "./SkillInstallSurface";
import { Alert, AlertDescription } from "./ui/alert";
import { Badge } from "./ui/badge";
import { UserBadge } from "./UserBadge";

const CHECK_PRESENTATION = {
  passed: "success",
  warning: "warning",
  failed: "destructive",
  unavailable: "compact",
} as const;

function skillsShSummary(summary: string | undefined) {
  if (!summary) return "Agent-ready skill pack from skills.sh.";
  const plain = summary
    .replace(/!\[([^\]]*)\]\([^)]+\)/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replace(/^[#>]+\s*/gmu, "")
    .replace(/[*_`~]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  return truncateText(plain, 280);
}

function pinnedGitHubSourceUrl(entry: SkillsShCatalogDetail) {
  const repositoryUrl = `https://github.com/${entry.canonicalGitHubRepo}`;
  if (!entry.githubCommit) return entry.canonicalRepoUrl ?? repositoryUrl;
  if (!entry.githubPath) return `${repositoryUrl}/tree/${entry.githubCommit}`;
  const encodedPath = entry.githubPath.split("/").map(encodeURIComponent).join("/");
  return `${repositoryUrl}/tree/${entry.githubCommit}/${encodedPath}`;
}

export function SkillsShCatalogDetailPage({ entry }: { entry: SkillsShCatalogDetail }) {
  const installable = isSkillsShCatalogInstallable(entry);
  const githubOwner = entry.canonicalGitHubRepo.split("/")[0] ?? entry.canonicalGitHubRepo;
  const skill: SkillDetailViewSkill = {
    slug: entry.slug,
    displayName: entry.displayName,
    summary: skillsShSummary(entry.summary),
    icon: null,
    ...(installable
      ? { installKind: "github" as const, githubSourceRepo: entry.canonicalGitHubRepo }
      : {}),
    categories: entry.categories,
    inferredCategories: [],
    topics: entry.topics,
    badges: {},
    stats: {
      downloads: entry.upstreamInstalls,
      stars: 0,
      installs: entry.upstreamInstalls,
      versions: 0,
      comments: 0,
    },
    updatedAt: entry.lastObservedAt,
  };

  const installContent = installable ? (
    <SkillCommandLineCard
      slug={entry.slug}
      ownerHandle={entry.owner ?? null}
      ownerId={null}
      installTarget={entry.reference}
      skillPageUrl={null}
    />
  ) : (
    <Alert variant="warn">
      <ShieldAlert aria-hidden="true" size={17} />
      <AlertDescription>
        Installation requires a completed ClawHub scan of the pinned GitHub folder.
      </AlertDescription>
    </Alert>
  );

  return (
    <SkillDetailPageView
      pageClassName="skills-sh-detail-page"
      skill={skill}
      owner={null}
      ownerHandle={entry.owner ?? null}
      latestVersion={null}
      modInfo={null}
      canManage={false}
      isAuthenticated={false}
      isStaff={false}
      isStarred={false}
      onToggleStar={() => undefined}
      onOpenReport={() => undefined}
      onRequireSignIn={() => undefined}
      forkOf={null}
      forkOfLabel="fork of"
      forkOfHref={null}
      forkOfOwnerHandle={null}
      canonical={null}
      canonicalHref={null}
      canonicalOwnerHandle={null}
      staffVisibilityTag={null}
      isAutoHidden={false}
      isRemoved={false}
      nixPlugin={undefined}
      hasPluginBundle={false}
      configRequirements={undefined}
      cliHelp={undefined}
      categories={getSkillCategoriesForSkill(skill)}
      showArchiveMetadata={false}
      showBookmarkAction={false}
      showReportAction={false}
      taxonomyPrefix={
        <span className="skills-sh-sync-source-label">
          Synced from{" "}
          <a
            className="skills-sh-sync-source"
            href={entry.sourceUrl}
            data-analytics-public-detail=""
            target="_blank"
            rel="noreferrer"
          >
            skills.sh
          </a>
        </span>
      }
      breadcrumbOwnerHref={null}
      breadcrumbOwnerLabel={entry.owner ?? "skills.sh"}
      breadcrumbSkillHref={entry.route}
      creatorContent={
        <UserBadge
          user={{
            handle: githubOwner,
            displayName: githubOwner,
            image: `https://github.com/${githubOwner}.png?size=96`,
          }}
          fallbackHandle={githubOwner}
          prefix=""
          size="md"
          showName
          showHandle={false}
          showMutedHandle
          stackMutedHandleBelowName
          disableTooltip
          profileHref={`https://github.com/${githubOwner}`}
        />
      }
      installContent={installContent}
      renderSidebarContent={() => <SkillsShSidebar entry={entry} />}
    >
      <SkillsShContentTabs entry={entry} />
    </SkillDetailPageView>
  );
}

function SkillsShSidebar({ entry }: { entry: SkillsShCatalogDetail }) {
  return (
    <div className="skill-hero-sidebar-stack">
      <SidebarMetadata
        ariaLabel="skills.sh metadata"
        density="compact"
        blocks={[
          {
            label: "Repository",
            value: (
              <a
                href={pinnedGitHubSourceUrl(entry)}
                data-analytics-public-detail=""
                target="_blank"
                rel="noreferrer"
                className="plugin-external-link"
              >
                <GitHubIcon size={14} />
                {entry.canonicalGitHubRepo}
              </a>
            ),
          },
          ...(entry.githubCommit
            ? [
                {
                  label: "Commit",
                  value: <code>{entry.githubCommit.slice(0, 12)}</code>,
                },
              ]
            : []),
        ]}
      />

      <section className="skills-sh-security-audits" aria-label="Security Audits">
        <h2 className="sidebar-metadata-label">Security Audits</h2>
        <div className="skills-sh-security-audit-list">
          {entry.clawhubScan?.status === "clean" ? (
            <UpstreamCheck
              check={{
                scanner: entry.clawhubScan.simulated ? "ClawHub (local fixture)" : "ClawHub",
                status: "passed",
                sourceStatus: "clean",
                checkedAt: entry.clawhubScan.checkedAt,
              }}
            />
          ) : null}
          {entry.upstreamChecks.map((check) => (
            <UpstreamCheck key={check.scanner} check={check} />
          ))}
        </div>
      </section>
    </div>
  );
}

function SkillsShContentTabs({ entry }: { entry: SkillsShCatalogDetail }) {
  return (
    <div className="tab-card detail-mobile-tabs skill-detail-tabs-card">
      <div className="tab-header" role="tablist" aria-label="Skill detail tabs">
        <button
          id="skill-tab-readme"
          className="tab-button is-active"
          type="button"
          role="tab"
          aria-selected="true"
          aria-controls="skill-tabpanel-readme"
        >
          {entry.content?.kind === "readme" ? "README" : "SKILL.md"}
        </button>
      </div>
      <div
        className="tab-body skill-readme-body"
        role="tabpanel"
        id="skill-tabpanel-readme"
        aria-labelledby="skill-tab-readme"
      >
        {entry.content ? (
          <>
            {entry.content.truncated ? (
              <p className="skills-sh-content-note">
                Content is truncated to the stored 64 KiB snapshot.
              </p>
            ) : null}
            <div className="skill-readme-preview" data-analytics-public-detail="">
              <MarkdownPreview highlight={false}>
                {stripFrontmatter(entry.content.markdown)}
              </MarkdownPreview>
            </div>
          </>
        ) : (
          <div className="empty-state px-[var(--space-4)] py-[var(--space-6)]">
            <p className="empty-state-title">No stored content available</p>
            <p className="empty-state-body">This skills.sh listing has no stored Markdown.</p>
          </div>
        )}
      </div>
    </div>
  );
}

function UpstreamCheck({ check }: { check: SkillsShUpstreamCheck }) {
  const content = (
    <>
      <span>{check.scanner}</span>
      <Badge
        variant={CHECK_PRESENTATION[check.status]}
        size="sm"
        className="skills-sh-security-audit-verdict"
      >
        {check.sourceStatus}
      </Badge>
    </>
  );
  return check.url ? (
    <a
      className="skills-sh-security-audit-row"
      href={check.url}
      target="_blank"
      rel="noreferrer"
      data-analytics-public-detail=""
    >
      {content}
    </a>
  ) : (
    <div className="skills-sh-security-audit-row">{content}</div>
  );
}
