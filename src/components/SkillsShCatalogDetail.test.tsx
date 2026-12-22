/* @vitest-environment jsdom */

import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SkillsShCatalogDetail } from "../lib/skillsShCatalog";
import { SkillsShCatalogDetailPage } from "./SkillsShCatalogDetail";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    search,
  }: {
    children?: ReactNode;
    to?: string;
    search?: Record<string, string>;
  }) => <a href={`${to}?${new URLSearchParams(search).toString()}`}>{children}</a>,
}));

describe("SkillsShCatalogDetailPage", () => {
  it("shows skills.sh provenance and simple security audit rows", () => {
    const { container } = render(<SkillsShCatalogDetailPage entry={makeEntry()} />);

    expect(screen.queryByText("Not scanned by ClawHub")).toBeNull();
    expect(screen.getAllByText("ClawHub").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Gen Agent Trust Hub").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Socket").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Snyk").length).toBeGreaterThan(0);
    expect(screen.queryByText("Separate from ClawHub scanning.")).toBeNull();
    expect(screen.queryByText("Observed")).toBeNull();
    expect(screen.queryByText("Trust")).toBeNull();
    expect(screen.queryByText("Path")).toBeNull();
    expect(screen.queryByRole("link", { name: /View on skills\.sh/i })).toBeNull();
    expect(screen.getByRole("link", { name: "skills.sh" }).getAttribute("href")).toBe(
      "https://skills.sh/patrick-erichsen/skills/html",
    );
    expect(screen.getByText("Synced from").closest("a")).toBeNull();
    expect(screen.queryByText("Downloads")).toBeNull();
    expect(screen.queryByText("100")).toBeNull();
    expect(screen.queryByText("Upstream installs")).toBeNull();
    expect(screen.getByText("HTML Artifact Chooser Build useful artifacts.")).toBeTruthy();
    expect(container.querySelector(".catalog-detail__content")).toBeTruthy();
    expect(container.querySelector(".catalog-detail__sidebar")?.textContent).toContain(
      "Security Audits",
    );
    const audits = screen.getByRole("region", { name: "Security Audits" });
    expect(audits.querySelectorAll(".skills-sh-security-audit-row")).toHaveLength(4);
    expect(audits.querySelector("h2")?.classList.contains("sidebar-metadata-label")).toBe(true);
    const verdicts = audits.querySelectorAll(".skills-sh-security-audit-verdict");
    expect(verdicts).toHaveLength(4);
    expect(verdicts[2]?.className).toContain("bg-status-success-bg");
    expect(verdicts[3]?.className).toContain("bg-status-warning-bg");
    expect(container.querySelector(".skills-sh-detail-trust-alert")).toBeNull();
    expect(container.querySelector(".skills-sh-detail-source-badge")).toBeNull();
  });

  it("shows the GitHub owner and repository without a public claim action", () => {
    render(<SkillsShCatalogDetailPage entry={makeEntry()} />);

    expect(screen.getByText("openclaw skills install")).toBeTruthy();
    expect(screen.getByText("skills-sh:patrick-erichsen/skills/html")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "ClawHub" })).toBeNull();
    const owner = screen.getByRole("link", { name: "View openclaw profile" });
    expect(owner.getAttribute("href")).toBe("https://github.com/openclaw");
    expect(owner.querySelector("img")?.getAttribute("src")).toBe(
      "https://github.com/openclaw.png?size=96",
    );
    const repository = screen.getByRole("link", { name: "openclaw/openclaw" });
    expect(repository.getAttribute("href")).toBe(
      "https://github.com/openclaw/openclaw/tree/050daba89f6b6636470add5cb300aac46a412cf8/skills/html",
    );
    expect(repository.classList.contains("plugin-external-link")).toBe(true);
    expect(repository.querySelector("svg")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "View on skills.sh" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Claim this skill" })).toBeNull();
  });

  it("renders only stored bounded content and no file explorer", () => {
    const entry = makeEntry();
    entry.content = {
      ...entry.content!,
      markdown: `---
name: html
description: Build useful HTML artifacts.
---
# Use this skill

Build a useful artifact.`,
    };
    render(<SkillsShCatalogDetailPage entry={entry} />);

    const detailTabs = screen.getByRole("tablist", { name: "Skill detail tabs" });
    expect(detailTabs).toBeTruthy();
    expect(detailTabs.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
      "SKILL.md",
    );
    expect(screen.getByRole("heading", { name: "Use this skill" })).toBeTruthy();
    expect(screen.queryByText("Files")).toBeNull();
    expect(screen.queryByText("File explorer")).toBeNull();
    expect(screen.queryByText("skills/html/SKILL.md")).toBeNull();
    expect(screen.queryByText("name: html")).toBeNull();
    expect(screen.queryByText("description: Build useful HTML artifacts.")).toBeNull();
    expect(screen.getByText("Content is truncated to the stored 64 KiB snapshot.")).toBeTruthy();
  });

  it("uses the normal skill install card with the exact skills.sh reference", () => {
    const { container } = render(<SkillsShCatalogDetailPage entry={makeEntry()} />);

    expect(container.querySelector(".skill-install-command-card")).toBeTruthy();
    expect(screen.getByText("openclaw skills install")).toBeTruthy();
    expect(screen.getByText("skills-sh:patrick-erichsen/skills/html")).toBeTruthy();
    expect(screen.getByRole("link", { name: "skills.sh" })).toBeTruthy();
  });

  it("uses the shared skill detail shell for content and stats", () => {
    render(<SkillsShCatalogDetailPage entry={makeEntry()} />);

    expect(screen.getAllByRole("complementary")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "html", current: "page" }).getAttribute("href")).toBe(
      "/skills-sh/patrick-erichsen/skills/html",
    );
    const breadcrumbs = screen.getByRole("navigation", { name: "Skill breadcrumbs" });
    expect(breadcrumbs.querySelector("a[href*='skills.sh']")).toBeNull();

    expect(screen.getAllByText("Security Audits").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Bookmark skill" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Report" })).toBeNull();
  });

  it("hides install commands without a commit-pinned GitHub folder", () => {
    const entry = makeEntry();
    delete entry.githubCommit;
    render(<SkillsShCatalogDetailPage entry={entry} />);

    expect(screen.queryByText(/^openclaw skills install /)).toBeNull();
    expect(screen.queryByText(/^clawhub install /)).toBeNull();
  });

  it("keeps ownerless upstream entries labeled as skills.sh", () => {
    const entry = makeEntry();
    delete entry.owner;
    render(<SkillsShCatalogDetailPage entry={entry} />);

    const breadcrumbs = screen.getByRole("navigation", { name: "Skill breadcrumbs" });
    expect(breadcrumbs.textContent).toContain("skills.sh");
    expect(breadcrumbs.textContent).not.toContain("patrick-erichsen/skills");
  });
});

function makeEntry(): SkillsShCatalogDetail {
  return {
    source: "skills.sh",
    externalId: "patrick-erichsen/skills/html",
    route: "/skills-sh/patrick-erichsen/skills/html",
    reference: "skills-sh:patrick-erichsen/skills/html",
    owner: "patrick-erichsen",
    repo: "skills",
    slug: "html",
    displayName: "HTML Artifact Chooser",
    summary: "# HTML Artifact Chooser **Build useful artifacts.**",
    categories: ["development"],
    topics: [],
    sourceUrl: "https://skills.sh/patrick-erichsen/skills/html",
    canonicalRepoUrl: "https://github.com/patrick-erichsen/skills",
    canonicalGitHubRepo: "openclaw/openclaw",
    githubPath: "skills/html",
    githubCommit: "050daba89f6b6636470add5cb300aac46a412cf8",
    githubContentHash: "a".repeat(64),
    clawhubScan: { status: "clean", checkedAt: 123 },
    sourceContentHash: "b".repeat(64),
    upstreamInstalls: 100,
    lastObservedAt: Date.now() - 60000,
    upstreamChecks: [
      { scanner: "Gen Agent Trust Hub", status: "unavailable", sourceStatus: "unavailable" },
      { scanner: "Socket", status: "passed", sourceStatus: "pass" },
      { scanner: "Snyk", status: "warning", sourceStatus: "warning" },
    ],
    content: {
      kind: "skill-md",
      path: "skills/html/SKILL.md",
      markdown: "# Use this skill\n\nBuild a useful artifact.",
      bytes: 65536,
      truncated: true,
    },
  };
}
