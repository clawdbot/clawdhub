/* @vitest-environment jsdom */

import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptySearchResult } from "./helpers/unifiedSearch";

const navigateMock = vi.fn();
let searchMock: {
  q?: string;
  type?: "all" | "skills" | "plugins" | "templates" | "creators";
} = {};
let loaderDataMock: unknown = null;
const useUnifiedSearchMock = vi.fn();

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (config: { component?: unknown; validateSearch?: unknown }) => ({
    __config: config,
    useLoaderData: () => loaderDataMock,
    useSearch: () => searchMock,
    useRouteContext: () => ({ manualCatalogSearch: null }),
  }),
  useNavigate: () => navigateMock,
}));

vi.mock("../convex/client", () => ({
  convexHttp: {
    action: vi.fn(),
  },
}));

vi.mock("../lib/useUnifiedSearch", () => ({
  useUnifiedSearch: (...args: unknown[]) => useUnifiedSearchMock(...args),
}));

vi.mock("../components/PluginListItem", () => ({
  PluginListItem: ({
    item,
    itemKind,
    href,
  }: {
    item: { name: string };
    itemKind?: string;
    href?: string;
  }) =>
    itemKind === "template" ? (
      <a data-testid="template-result" href={href}>
        {item.name}
      </a>
    ) : (
      <div>{item.name}</div>
    ),
  PluginResultItems: ({ items }: { items: Array<{ name: string }> }) =>
    items.map((item) => <div key={item.name}>{item.name}</div>),
}));

vi.mock("../components/PublisherListItem", () => ({
  PublisherListItem: ({ publisher }: { publisher: { handle: string; displayName: string } }) => (
    <div>
      {publisher.displayName} @{publisher.handle}
    </div>
  ),
}));

vi.mock("../components/SkillListItem", () => ({
  SkillListItem: ({
    skill,
    owner,
  }: {
    skill: { slug: string };
    owner?: { official?: boolean } | null;
  }) => (
    <div>
      {skill.slug}
      {owner?.official ? <span data-testid="skill-official-badge" /> : null}
    </div>
  ),
}));

vi.mock("../components/SkillsShListItem", () => ({
  SkillsShListItem: ({ result }: { result: { displayName: string } }) => (
    <div data-testid="skills-sh-result">{result.displayName}</div>
  ),
}));

vi.mock("../components/ui/card", () => ({
  Card: ({ children, className }: { children: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
}));

async function loadRoute() {
  return (await import("../routes/search")).Route as unknown as {
    __config: {
      component?: ComponentType;
    };
  };
}

describe("search route", () => {
  beforeEach(() => {
    searchMock = { q: "first" };
    loaderDataMock = null;
    navigateMock.mockReset();
    useUnifiedSearchMock.mockReset();
    useUnifiedSearchMock.mockReturnValue(createEmptySearchResult());
  });

  it("keeps the input synced with query param changes while mounted", async () => {
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;
    const rendered = render(<Component />);

    const input = screen.getByPlaceholderText(
      "Search skills, plugins, templates, and creators...",
    ) as HTMLInputElement;
    expect(input.value).toBe("first");

    fireEvent.change(input, { target: { value: "draft" } });
    expect(input.value).toBe("draft");

    searchMock = { q: "second" };
    rendered.rerender(<Component />);

    expect(
      (
        screen.getByPlaceholderText(
          "Search skills, plugins, templates, and creators...",
        ) as HTMLInputElement
      ).value,
    ).toBe("second");
  });

  it("does not render a public users search tab", async () => {
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(screen.queryByRole("button", { name: /users/i })).toBeNull();
  });

  it("uses result skeletons instead of a boxed searching message", async () => {
    useUnifiedSearchMock.mockReturnValue({
      results: [],
      skillResults: [],
      pluginResults: [],
      creatorResults: [],
      skillCount: 0,
      pluginCount: 0,
      creatorCount: 0,
      isSearching: true,
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(screen.getByRole("status", { name: "Loading results" })).toBeTruthy();
    expect(screen.queryByText("Searching...")).toBeNull();
  });

  it("shows plain Official and Community sections without dropping community matches", async () => {
    searchMock = { q: "cluodport", type: "plugins" };
    const pluginResults = [
      {
        type: "plugin",
        plugin: {
          name: "cloud-port-plus",
          displayName: "CloudPort Plus",
          isOfficial: false,
          ownerOfficial: true,
        },
      },
      {
        type: "plugin",
        plugin: { name: "@cloud-port/openclaw", displayName: "CloudPort", isOfficial: true },
      },
    ];
    useUnifiedSearchMock.mockReturnValue({
      ...createEmptySearchResult(),
      results: pluginResults,
      pluginResults,
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;
    render(<Component />);
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent),
    ).toEqual(["Official", "Community"]);
    expect(
      within(screen.getByRole("region", { name: "Official" })).getByText("@cloud-port/openclaw"),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "Community" })).getByText("cloud-port-plus"),
    ).toBeTruthy();
    expect(screen.getByText(/Showing results for/).textContent).toContain("CloudPort");
  });

  it("does not render count chips in active search tabs", async () => {
    useUnifiedSearchMock.mockReturnValue({
      ...createEmptySearchResult(),
      pluginResults: [{ type: "plugin", plugin: { name: "github-plugin" } }],
      pluginCount: 3,
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(screen.getByRole("button", { name: "All" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Skills" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Plugins" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Creators" })).toBeTruthy();
    expect(screen.queryByText("0")).toBeNull();
    expect(screen.queryByText("3")).toBeNull();
  });

  it("clears the active search query from the input", async () => {
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));

    expect(navigateMock).toHaveBeenCalledWith({
      to: "/search",
      search: { q: undefined, type: undefined },
      replace: true,
    });
  });

  it.each(["skills", "all"] as const)(
    "preserves canonical mixed skill order on %s",
    async (type) => {
      searchMock = { q: "calendar", type };
      const skillResults = [
        {
          type: "skill",
          skill: {
            _id: "s1",
            slug: "calendar",
            displayName: "Calendar",
            badges: { highlighted: { at: 1, byUserId: "u1" } },
          },
          ownerHandle: "tools",
        },
        {
          type: "skill",
          skill: {
            _id: "s2",
            slug: "office-tools",
            displayName: "Office Tools",
            summary: "Includes calendar",
          },
          owner: { kind: "org", official: true },
          ownerHandle: "office",
        },
      ];
      const pluginResults = [
        { type: "plugin", plugin: { name: "calendar-plugin", isOfficial: true } },
      ];
      useUnifiedSearchMock.mockReturnValue({
        ...createEmptySearchResult(),
        results: [...pluginResults, ...skillResults],
        pluginResults,
        skillResults,
        skillCount: 2,
        pluginCount: 1,
      });
      const Component = (await loadRoute()).__config.component as ComponentType;
      render(<Component />);
      expect(
        screen.getAllByText(/^(calendar|office-tools)$/).map((row) => row.textContent),
      ).toEqual(["calendar", "office-tools"]);
    },
  );

  it("renders canonical external skill results in their backend order", async () => {
    searchMock = {
      q: "skills-sh:patrick-erichsen/skills/html",
      type: "skills",
    };
    const external = {
      type: "skills-sh",
      result: {
        source: "skills.sh",
        externalId: "patrick-erichsen/skills/html",
        route: "/skills-sh/patrick-erichsen/skills/html",
        reference: "skills-sh:patrick-erichsen/skills/html",
        owner: "patrick-erichsen",
        repo: "skills",
        slug: "html",
        displayName: "HTML Artifact Chooser",
        upstreamInstalls: 100,
        lastObservedAt: 1,
      },
      score: 5000,
    };
    useUnifiedSearchMock.mockReturnValue({
      ...createEmptySearchResult(),
      results: [external],
      skillResults: [external],
      skillCount: 1,
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(screen.getByTestId("skills-sh-result").textContent).toBe("HTML Artifact Chooser");
  });

  it("can request more results from global search", async () => {
    searchMock = { q: "weather", type: "skills" };
    const skills = Array.from({ length: 25 }, (_, index) => ({
      type: "skill",
      skill: {
        _id: `skill-${index}`,
        slug: `weather-${index}`,
        displayName: `Weather ${index}`,
        ownerUserId: "users:1",
        stats: { downloads: 0, stars: 0 },
        updatedAt: 1,
        createdAt: 1,
      },
      ownerHandle: "clawhub",
      score: 1,
    }));
    useUnifiedSearchMock.mockReturnValue({
      ...createEmptySearchResult(),
      results: skills,
      skillResults: skills,
      skillCount: 25,
      skillHasMore: true,
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(useUnifiedSearchMock).toHaveBeenCalledWith("weather", {
      limits: { skills: 25, plugins: 25, templates: 25, creators: 25 },
    });

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    expect(useUnifiedSearchMock).toHaveBeenCalledWith("weather", {
      limits: { skills: 50, plugins: 50, templates: 50, creators: 50 },
    });
  });

  it("keeps inactive tab labels visible while rendering the active tab", async () => {
    searchMock = { q: "weather", type: "skills" };
    useUnifiedSearchMock.mockReturnValue({
      ...createEmptySearchResult(),
      results: [
        {
          type: "creator",
          creator: {
            _id: "publishers:weather",
            handle: "weather",
            displayName: "Weather Creator",
            official: true,
          },
        },
        {
          type: "skill",
          skill: {
            _id: "skill-weather",
            slug: "weather",
            displayName: "Weather",
            ownerUserId: "users:1",
            stats: { downloads: 0, stars: 0 },
            updatedAt: 1,
            createdAt: 1,
          },
          ownerHandle: "clawhub",
          score: 1,
        },
        { type: "plugin", plugin: { name: "weather-plugin" } },
      ],
      skillResults: [
        {
          type: "skill",
          skill: {
            _id: "skill-weather",
            slug: "weather",
            displayName: "Weather",
            ownerUserId: "users:1",
            stats: { downloads: 0, stars: 0 },
            updatedAt: 1,
            createdAt: 1,
          },
          ownerHandle: "clawhub",
          score: 1,
        },
      ],
      pluginResults: [{ type: "plugin", plugin: { name: "weather-plugin" } }],
      creatorResults: [
        {
          type: "creator",
          creator: {
            _id: "publishers:weather",
            _creationTime: 1,
            kind: "org",
            handle: "weather",
            displayName: "Weather Creator",
            image: undefined,
            bio: "Weather creator",
            linkedUserId: undefined,
            official: true,
            stats: { skills: 0, packages: 0, installs: 0, downloads: 0, stars: 0 },
            publishedItems: [],
          },
        },
      ],
      skillCount: 1,
      pluginCount: 1,
      creatorCount: 1,
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    const rendered = render(<Component />);

    expect(screen.getByRole("button", { name: "All" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Plugins" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Creators" })).toBeTruthy();
    expect(screen.getByText("weather")).toBeTruthy();
    expect(screen.queryByText("weather-plugin")).toBeNull();
    expect(screen.queryByText("Weather Creator @weather")).toBeNull();

    searchMock = { q: "weather" };
    rendered.rerender(<Component />);
    expect(
      screen.getAllByRole("region").map((section) => section.getAttribute("aria-label")),
    ).toEqual(["Official", "Community"]);
    expect(Array.from(document.querySelectorAll(".search-tab"), (tab) => tab.textContent)).toEqual([
      "All",
      "Plugins",
      "Skills",
      "Templates",
      "Creators",
    ]);
  });

  it("passes official owner metadata to skill search rows", async () => {
    searchMock = { q: "weather", type: "skills" };
    const skill = {
      type: "skill",
      skill: {
        _id: "skill-weather",
        slug: "weather",
        displayName: "Weather",
        ownerUserId: "users:1",
        stats: { downloads: 0, stars: 0 },
        updatedAt: 1,
        createdAt: 1,
      },
      ownerHandle: "openclaw",
      owner: { official: true },
      score: 1,
    };
    useUnifiedSearchMock.mockReturnValue({
      ...createEmptySearchResult(),
      results: [skill],
      skillResults: [skill],
      skillCount: 1,
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(screen.getByTestId("skill-official-badge")).toBeTruthy();
  });

  it("does not render partial count labels when more results are available", async () => {
    useUnifiedSearchMock.mockReturnValue({
      ...createEmptySearchResult(),
      pluginResults: [{ type: "plugin", plugin: { name: "github-plugin" } }],
      pluginCount: 25,
      pluginHasMore: true,
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(screen.getByRole("button", { name: "All" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Plugins" })).toBeTruthy();
    expect(screen.queryByText("25+")).toBeNull();
  });

  it("does not show load more only because the current page is full", async () => {
    searchMock = { q: "weather", type: "skills" };
    useUnifiedSearchMock.mockReturnValue({
      ...createEmptySearchResult(),
      results: Array.from({ length: 25 }, (_, index) => ({
        type: "skill",
        skill: {
          _id: `skill-${index}`,
          slug: `weather-${index}`,
          displayName: `Weather ${index}`,
          ownerUserId: "users:1",
          stats: { downloads: 0, stars: 0 },
          updatedAt: 1,
          createdAt: 1,
        },
        ownerHandle: "clawhub",
        score: 1,
      })),
      skillCount: 25,
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("links to skills browse when search has no matches", async () => {
    searchMock = { q: "zzzz", type: "skills" };
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(screen.getByText('No matches for "zzzz"')).toBeTruthy();
    expect(screen.getByRole("link", { name: "Show all skills" }).getAttribute("href")).toBe(
      "/skills",
    );
    expect(screen.queryByRole("link", { name: "Show all plugins" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Show all creators" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Search all types" })).toBeNull();
  });

  it("links to official organizations when creator search has no matches", async () => {
    searchMock = { q: "zzzz", type: "creators" };
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(screen.getByText('No matches for "zzzz"')).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Browse official organizations" }).getAttribute("href"),
    ).toBe("/official");
    expect(screen.queryByRole("link", { name: "Show all skills" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Show all plugins" })).toBeNull();
  });

  it("offers all-types recovery when the active type is empty but another type matched", async () => {
    searchMock = { q: "weather", type: "skills" };
    useUnifiedSearchMock.mockReturnValue({
      ...createEmptySearchResult(),
      results: [{ type: "plugin", plugin: { name: "weather-plugin" } }],
      pluginResults: [{ type: "plugin", plugin: { name: "weather-plugin" } }],
      pluginCount: 1,
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    fireEvent.click(screen.getByRole("button", { name: "Search all types" }));
    expect(navigateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/search",
        replace: true,
        search: expect.objectContaining({ type: undefined }),
      }),
    );
  });

  it("passes only result limits to unified search", async () => {
    searchMock = { q: "hello" };
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(useUnifiedSearchMock).toHaveBeenLastCalledWith("hello", {
      limits: { skills: 25, plugins: 25, templates: 25, creators: 25 },
    });
  });

  it("passes loader-backed skill results to unified search", async () => {
    searchMock = { q: "japanese-reading-grader" };
    loaderDataMock = {
      query: "japanese-reading-grader",
      activeType: "all",
      limits: { skills: 25, plugins: 25, templates: 25, creators: 25 },
      skillResults: [
        {
          type: "skill",
          skill: {
            _id: "skill-japanese-reading-grader",
            slug: "japanese-reading-grader",
            displayName: "Japanese Reading Grader",
            ownerUserId: "users:1",
            stats: { downloads: 0, stars: 0 },
            updatedAt: 1,
            createdAt: 1,
          },
          ownerHandle: "bianmaxingkong",
          score: 1,
        },
      ],
      pluginResults: [],
      templateResults: [],
      creatorResults: [],
      skillHasMore: false,
      pluginHasMore: false,
      templateHasMore: false,
      creatorHasMore: false,
    };
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(useUnifiedSearchMock).toHaveBeenLastCalledWith("japanese-reading-grader", {
      initialData: loaderDataMock,
      limits: { skills: 25, plugins: 25, templates: 25, creators: 25 },
    });
  });

  it("renders official creators across all results and the creators tab", async () => {
    searchMock = { q: "weather" };
    useUnifiedSearchMock.mockReturnValue({
      ...createEmptySearchResult(),
      results: [
        {
          type: "creator",
          creator: {
            _id: "publishers:weather",
            _creationTime: 1,
            kind: "org",
            handle: "weather",
            displayName: "Weather Creator",
            image: undefined,
            bio: "Weather creator",
            linkedUserId: undefined,
            official: true,
            stats: { skills: 0, packages: 0, installs: 0, downloads: 0, stars: 0 },
            publishedItems: [],
          },
        },
      ],
      creatorResults: [
        {
          type: "creator",
          creator: {
            _id: "publishers:weather",
            _creationTime: 1,
            kind: "org",
            handle: "weather",
            displayName: "Weather Creator",
            image: undefined,
            bio: "Weather creator",
            linkedUserId: undefined,
            official: true,
            stats: { skills: 0, packages: 0, installs: 0, downloads: 0, stars: 0 },
            publishedItems: [],
          },
        },
      ],
      creatorCount: 1,
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    const rendered = render(<Component />);

    expect(screen.getByRole("button", { name: "Creators" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Official" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Community" })).toBeNull();
    expect(screen.getByText("Weather Creator @weather")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Creators" }));
    expect(navigateMock).toHaveBeenCalledWith({
      to: "/search",
      search: { q: "weather", type: "creators" },
      replace: true,
    });

    searchMock = { q: "weather", type: "creators" };
    rendered.rerender(<Component />);

    expect(screen.getByText("Weather Creator @weather")).toBeTruthy();
  });

  it("keeps Template results in their publisher section and active tab", async () => {
    searchMock = { q: "briefing" };
    const template = {
      type: "template",
      template: {
        name: "@maker/release-brief",
        displayName: "Release Brief",
        family: "template",
        ownerHandle: "maker",
      },
    };
    const orphanTemplate = {
      type: "template",
      template: { name: "orphan-template", displayName: "Orphan", family: "template" },
    };
    useUnifiedSearchMock.mockReturnValue({
      ...createEmptySearchResult(),
      results: [{ type: "plugin", plugin: { name: "brief-plugin" } }, template, orphanTemplate],
      pluginResults: [{ type: "plugin", plugin: { name: "brief-plugin" } }],
      templateResults: [template, orphanTemplate],
      pluginCount: 1,
      templateCount: 2,
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    const rendered = render(<Component />);

    const section = screen.getByRole("region", { name: "Community" });
    const rows = within(section).getAllByTestId("template-result");
    // A Template without a resolvable publisher has no detail page, so it is not listed.
    expect(rows.map((row) => row.textContent)).toEqual(["@maker/release-brief"]);
    expect(rows[0].getAttribute("href")).toBe("/maker/templates/release-brief");

    fireEvent.click(screen.getByRole("button", { name: "Templates" }));
    expect(navigateMock).toHaveBeenCalledWith({
      to: "/search",
      search: { q: "briefing", type: "templates" },
      replace: true,
    });

    searchMock = { q: "briefing", type: "templates" };
    rendered.rerender(<Component />);

    expect(screen.queryByRole("region", { name: "Official" })).toBeNull();
    expect(screen.getByTestId("template-result").textContent).toBe("@maker/release-brief");
    expect(screen.queryByText("brief-plugin")).toBeNull();
  });

  it("offers more Template results and the Template catalog when none match", async () => {
    searchMock = { q: "briefing", type: "templates" };
    const templates = Array.from({ length: 25 }, (_, index) => ({
      type: "template",
      template: { name: `@maker/brief-${index}`, family: "template", ownerHandle: "maker" },
    }));
    useUnifiedSearchMock.mockReturnValue({
      ...createEmptySearchResult(),
      results: templates,
      templateResults: templates,
      templateCount: 25,
      templateHasMore: true,
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    const rendered = render(<Component />);

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(useUnifiedSearchMock).toHaveBeenCalledWith("briefing", {
      limits: { skills: 50, plugins: 50, templates: 50, creators: 50 },
    });

    useUnifiedSearchMock.mockReturnValue(createEmptySearchResult());
    rendered.rerender(<Component />);

    expect(screen.getByText('No matches for "briefing"')).toBeTruthy();
    expect(screen.getByRole("link", { name: "Show all templates" }).getAttribute("href")).toBe(
      "/templates",
    );
    expect(screen.queryByRole("link", { name: /Add a/ })).toBeNull();
  });

  it("reports an unavailable Template catalog instead of an empty result", async () => {
    searchMock = { q: "briefing", type: "templates" };
    useUnifiedSearchMock.mockReturnValue({
      ...createEmptySearchResult(),
      templateSearchError: true,
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(screen.getByRole("alert").textContent).toContain("Unable to search templates");
    expect(screen.queryByText('No matches for "briefing"')).toBeNull();
  });

  it("does not render a warning-filter chip on the plugins tab", async () => {
    searchMock = { q: "hello", type: "plugins" };
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(screen.queryByRole("button", { name: /warnings/i })).toBeNull();
  });
});
