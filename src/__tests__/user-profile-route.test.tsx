/* @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import type { AnchorHTMLAttributes, ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildPublisherGroupTabOptions,
  parsePluginCatalogRoute,
  resolveDefaultCatalogTab,
  shouldShowPublisherCatalogLoadMore,
} from "../routes/user/$handle";

const { authStatusMock, loaderDataMock, paginatedQueryMock, queryMock, standingQuery } = vi.hoisted(
  () => ({
    standingQuery: vi.fn(),
    authStatusMock: vi.fn(),
    loaderDataMock: vi.fn(),
    paginatedQueryMock: vi.fn(),
    queryMock: vi.fn(),
  }),
);

vi.mock("convex/react", () => ({
  useQueries: (queries: Record<string, { query: unknown; args: unknown }>) =>
    Object.fromEntries(
      Object.entries(queries).map(([key, { query, args }]) => [key, standingQuery(query, args)]),
    ),
  usePaginatedQuery: (...args: unknown[]) => paginatedQueryMock(...args),
  useQuery: (...args: unknown[]) => queryMock(...args),
}));

vi.mock("@convex-dev/auth/react", () => ({
  useAuthActions: () => ({ signIn: vi.fn() }),
}));

vi.mock("../lib/useAuthStatus", () => ({
  useAuthStatus: () => authStatusMock(),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@tanstack/react-router", async () => {
  const { forwardRef } = await import("react");
  type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
    to?: string;
    params?: Record<string, string>;
    search?: Record<string, string | undefined>;
  };
  return {
    createFileRoute: () => (config: { component?: unknown; head?: unknown; loader?: unknown }) => ({
      __config: config,
      useLoaderData: () => loaderDataMock(),
      useParams: () => ({ handle: "nvidia" }),
      useSearch: () => ({}),
    }),
    Link: forwardRef<HTMLAnchorElement, LinkProps>(function Link(
      { to = "/test", params, search, ...props },
      ref,
    ) {
      const pathname = to.replace(/\$(\w+)/g, (_, key: string) =>
        encodeURIComponent(params?.[key] ?? ""),
      );
      const query = new URLSearchParams(
        Object.entries(search ?? {}).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ).toString();
      return <a ref={ref} href={`${pathname}${query ? `?${query}` : ""}`} {...props} />;
    }),
    notFound: () => ({ notFound: true }),
  };
});

async function loadRoute() {
  return (await import("../routes/user/$handle")).Route as unknown as {
    __config: {
      component?: ComponentType;
    };
  };
}

function createPublishedItemDefaults() {
  return {
    summary: null,
    topics: [],
    icon: null,
    installs: 1,
    stars: 0,
    isOfficial: true,
    updatedAt: 1,
  };
}

const publisher = {
  _id: "publishers:nvidia",
  _creationTime: 1,
  bio: "Official NVIDIA publisher.",
  displayName: "NVIDIA",
  handle: "nvidia",
  image: null,
  kind: "org" as const,
  githubHandle: "nvidia",
  official: true,
  publishedItems: [],
  stats: {
    downloads: 42,
    installs: 27,
    packages: 0,
    skills: 136,
    stars: 0,
  },
};

describe("user profile route", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", window.location.pathname);
    vi.resetModules();
    loaderDataMock.mockReset();
    loaderDataMock.mockReturnValue({ publisher });
    authStatusMock.mockReset();
    authStatusMock.mockReturnValue({ isAuthenticated: false, isLoading: false, me: null });
    paginatedQueryMock.mockReset();
    paginatedQueryMock.mockReturnValue({
      loadMore: vi.fn(),
      results: [],
      status: "Exhausted",
    });
    standingQuery.mockReset().mockReturnValue({ asOf: 1, items: [], complete: true });
    queryMock.mockReset();
    queryMock.mockImplementation((_query, args: Record<string, unknown> | "skip") => {
      if (args === "skip") return undefined;
      if ("publisherHandle" in args) return { publisher, members: [] };
      if ("kind" in args) return null;
      return publisher;
    });
  });

  it("shows downloads in the publisher stat strip", async () => {
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(
      queryMock.mock.calls.find(
        ([query]) => getFunctionName(query as never) === "publishers:listMine",
      )?.[1],
    ).toEqual("skip");

    const stats = screen.getByLabelText("Publisher stats");
    expect(within(stats).getByText("42")).toBeTruthy();
    expect(within(stats).getByText(/downloads/i)).toBeTruthy();
    expect(within(stats).queryByText("installs")).toBeNull();
    expect(within(stats).queryByText(/bookmarks/i)).toBeNull();
  });

  it("keeps catalog tabs usable without inventing badges or a download total for incomplete inventory", async () => {
    const incomplete = {
      ...publisher,
      handle: "plum-quarry",
      displayName: "Plum Quarry",
      stats: {
        skills: 0,
        packages: null,
        plugins: null,
        templates: null,
        installs: null,
        downloads: null,
        stars: null,
      },
    };
    loaderDataMock.mockReturnValue({ publisher: incomplete });
    const fallback = queryMock.getMockImplementation();
    queryMock.mockImplementation((query, args) =>
      getFunctionName(query) === "publishers:getProfileByHandle"
        ? incomplete
        : fallback?.(query, args),
    );
    const Component = (await loadRoute()).__config.component as ComponentType;
    render(<Component />);
    const tabs = within(screen.getByRole("group", { name: "Catalog" }));
    expect(tabs.getByRole("button", { name: /^Plugins$/i, pressed: true })).toBeTruthy();
    expect(tabs.getByRole("button", { name: /Skills 0/i })).toBeTruthy();
    fireEvent.click(tabs.getByRole("button", { name: /^Templates$/i }));
    expect(tabs.getByRole("button", { name: /^Templates$/i, pressed: true })).toBeTruthy();
    expect(within(screen.getByLabelText("Publisher stats")).getByText("Unavailable")).toBeTruthy();
  });

  function signInAsPublisher() {
    const fallback = queryMock.getMockImplementation();
    authStatusMock.mockReturnValue({ isAuthenticated: true, me: { _id: "viewer" } });
    queryMock.mockImplementation((q, args) =>
      getFunctionName(q) === "publishers:listMine"
        ? [{ publisher: loaderDataMock().publisher, role: "publisher" }]
        : fallback?.(q, args),
    );
  }
  it("does not request positions for a visitor or an unrelated account, and clears them on sign-out", async () => {
    signInAsPublisher();
    const Component = (await loadRoute()).__config.component as ComponentType;
    paginatedQueryMock.mockReturnValue({
      results: [
        {
          ...createPublishedItemDefaults(),
          _id: "s1",
          kind: "skill",
          slug: "planner",
          displayName: "Planner",
          href: "/sample/planner",
          publicCategoryListing: true,
          categories: ["automation"],
        },
      ],
      status: "Exhausted",
      loadMore: vi.fn(),
    });
    const fallback = queryMock.getMockImplementation();
    let member = false;
    queryMock.mockImplementation((q, args) =>
      getFunctionName(q) === "publishers:listMine" && !member ? [] : fallback?.(q, args),
    );
    standingQuery.mockReturnValue({
      asOf: 1,
      items: [{ key: "s1", position: 9 }],
      complete: true,
    });
    const { rerender } = render(<Component />);
    expect(standingQuery).not.toHaveBeenCalled();
    member = true;
    rerender(<Component />);
    expect(await screen.findByText("#9")).toBeTruthy();
    authStatusMock.mockReturnValue({ isAuthenticated: false, me: null });
    rerender(<Component />);
    expect(screen.queryByText("#9")).toBeNull();
    expect(standingQuery).toHaveBeenCalledTimes(1);
    member = false;
    authStatusMock.mockReturnValue({ isAuthenticated: true, me: { _id: "different" } });
    rerender(<Component />);
    expect(screen.queryByText("#9")).toBeNull();
    expect(standingQuery).toHaveBeenCalledTimes(1);
  });
  it("removes a mounted position on access loss while the same account and stale membership remain", async () => {
    const personal = { ...publisher, kind: "user", linkedUserId: "viewer" };
    loaderDataMock.mockReturnValue({ publisher: personal });
    signInAsPublisher();
    paginatedQueryMock.mockReturnValue({
      results: [
        {
          ...createPublishedItemDefaults(),
          _id: "s1",
          kind: "skill",
          slug: "planner",
          displayName: "Planner",
          href: "/sample/planner",
          publicCategoryListing: true,
          categories: ["automation"],
        },
      ],
      status: "Exhausted",
      loadMore: vi.fn(),
    });
    standingQuery.mockReturnValue({ asOf: 1, items: [{ key: "s1", position: 9 }], complete: true });
    const Component = (await loadRoute()).__config.component as ComponentType;
    const { rerender } = render(<Component />);
    expect(await screen.findByText("#9")).toBeTruthy();
    standingQuery.mockReturnValue(new Error("Forbidden"));
    rerender(<Component />);
    expect(screen.queryByRole("region", { name: "Category standings" })).toBeNull();
    expect(screen.getByLabelText("Publisher catalog").textContent).toContain("Planner");
  });
  it("shows a visible skill's position in its public category, even in a partial result", async () => {
    const skill = {
      ...createPublishedItemDefaults(),
      _id: "skills:planner",
      publicCategoryListing: true,
      kind: "skill",
      slug: "day-planner",
      displayName: "Day Planner",
      href: "/studio/day-planner",
      inferredCategories: ["automation"],
      latestVersionId: "v1",
      inferredFromVersionId: "v1",
    };
    paginatedQueryMock.mockReturnValue({
      results: [skill],
      status: "Exhausted",
      loadMore: vi.fn(),
    });
    standingQuery.mockReturnValue({
      asOf: Date.UTC(2026, 11, 15, 23, 30),
      complete: false,
      items: [
        { key: "day-planner", position: 1 },
        { key: "skills:planner", position: 4 },
      ],
    });
    signInAsPublisher();
    const Component = (await loadRoute()).__config.component as ComponentType;
    render(<Component />);

    const standings = within(await screen.findByRole("region", { name: "Category standings" }));
    expect(standings.getByText("Day Planner")).toBeTruthy();
    expect(standings.getByText("#4")).toBeTruthy();
    expect(standings.getByText(/As of/).querySelector("time")?.dateTime).toBe(
      "2026-12-15T23:30:00.000Z",
    );
    expect(standings.getByRole("link", { name: /Automation/ }).getAttribute("href")).toBe(
      "/skills?category=automation",
    );
    expect(standings.queryByText("#1")).toBeNull();
    expect(standings.queryByText(/of [0-9]/)).toBeNull();
    const [[fn, args]] = standingQuery.mock.calls;
    expect(getFunctionName(fn)).toBe("categoryStandings:getPublisherCategoryStanding");
    expect(args).toEqual({ handle: "nvidia", kind: "skill", category: "automation" });
  });

  it("exposes each verified visible listing in the same category without another read", async () => {
    const items = ["Morning Planner", "Weekly Planner"].map((title, i) => ({
      ...createPublishedItemDefaults(),
      kind: "skill",
      _id: "skills:" + i,
      publicCategoryListing: true,
      slug: "planner-" + i,
      displayName: title,
      categories: ["automation"],
      href: "/studio/planner-" + i,
    }));
    paginatedQueryMock.mockReturnValue({
      results: items,
      status: "Exhausted",
      loadMore: vi.fn(),
    });
    standingQuery.mockReturnValue({
      asOf: 1,
      complete: false,
      items: [
        { key: "skills:0", position: 2 },
        { key: "skills:1", position: 5 },
      ],
    });
    signInAsPublisher();
    const Component = (await loadRoute()).__config.component as ComponentType;
    render(<Component />);
    const standings = within(await screen.findByRole("region", { name: "Category standings" }));
    expect(standings.getByText("#2")).toBeTruthy();
    fireEvent.click(standings.getByText("1 more listing"));
    expect(standings.getByText("Weekly Planner")).toBeTruthy();
    expect(standings.getByText("#5")).toBeTruthy();
    expect(standingQuery).toHaveBeenCalledTimes(1);
  });

  it("switches standings between scoped packages without borrowing a matching suffix or category", async () => {
    const studio = {
      ...publisher,
      handle: "studio",
      displayName: "Studio",
      stats: { ...publisher.stats, skills: 0, plugins: 1, templates: 1 },
    };
    loaderDataMock.mockReturnValue({ publisher: studio });
    const fallback = queryMock.getMockImplementation();
    queryMock.mockImplementation((query, args) =>
      getFunctionName(query) === "publishers:getProfileByHandle" ? studio : fallback?.(query, args),
    );
    paginatedQueryMock.mockImplementation((_query, args) => ({
      status: "Exhausted",
      loadMore: vi.fn(),
      results: [
        {
          ...createPublishedItemDefaults(),
          _id: "packages:lens",
          kind: args.kind,
          slug: "@studio/lens",
          publicCategoryListing: true,
          displayName: args.kind === "plugin" ? "Research Lens" : "Research Notebook",
          categories: ["research"],
          href: "/studio/" + args.kind + "s/lens",
        },
      ],
    }));
    standingQuery.mockImplementation((_fn, { kind }) => ({
      asOf: 1,
      complete: true,
      items: [
        { key: "@other/lens", position: 1 },
        { key: "lens", position: 2 },
        { key: "@studio/lens", position: kind === "plugin" ? 3 : 7 },
      ],
    }));
    signInAsPublisher();
    const Component = (await loadRoute()).__config.component as ComponentType;
    render(<Component />);
    let standings = within(await screen.findByRole("region", { name: "Category standings" }));
    expect(standings.getByText("#3")).toBeTruthy();
    expect(standings.getByText("Research Lens")).toBeTruthy();
    expect(standings.getByRole("link", { name: /Research/ }).getAttribute("href")).toBe(
      "/plugins?category=research",
    );
    fireEvent.click(screen.getByRole("button", { name: /templates 1/i }));
    expect(screen.queryByText("#3")).toBeNull();
    await screen.findByText("#7");
    standings = within(screen.getByRole("region", { name: "Category standings" }));
    expect(standings.getByText("Research Notebook")).toBeTruthy();
    expect(standings.getByRole("link", { name: /Research/ }).getAttribute("href")).toBe(
      "/templates?category=research",
    );
    expect(standings.queryByText(/^#[12]$/)).toBeNull();
  });

  it("updates the best visible placement when a publisher selects a publisher-arranged group", async () => {
    const section = (key: string, title: string) => ({
      key,
      title,
      items: [
        {
          ...createPublishedItemDefaults(),
          _id: "skills:" + key,
          kind: "skill",
          slug: key,
          displayName: title + " Planner",
          categories: ["automation"],
          href: "/studio/" + key,
        },
      ],
    });
    const sections = [section("home", "Home"), section("work", "Work")];
    paginatedQueryMock.mockReturnValue({
      results: sections.flatMap(({ items }) =>
        items.map((item) => ({ ...item, publicCategoryListing: true })),
      ),
      status: "Exhausted",
      loadMore: vi.fn(),
    });
    const fallback = queryMock.getMockImplementation();
    queryMock.mockImplementation((query, args) =>
      getFunctionName(query) === "publishers:getPublishedDisplayManifest"
        ? {
            mode: "grouped",
            sourceRepos: [],
            sections,
          }
        : fallback?.(query, args),
    );
    standingQuery.mockReturnValue({
      asOf: 1,
      complete: false,
      items: [
        { key: "skills:work", position: 8 },
        { key: "skills:home", position: 2 },
      ],
    });
    signInAsPublisher();
    const Component = (await loadRoute()).__config.component as ComponentType;
    render(<Component />);
    const standings = within(await screen.findByRole("region", { name: "Category standings" }));
    expect(standings.getByText("Home Planner")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /work 1/i }));
    expect(standings.queryByText("Home Planner")).toBeNull();
    expect(standings.getByText("Work Planner")).toBeTruthy();
    expect(standings.getByText("#8")).toBeTruthy();
    // The hook runs again, but selecting a group reuses the same subscription.
    const firstArgs = standingQuery.mock.calls[0][1];
    expect(standingQuery.mock.calls.every(([, args]) => args === firstArgs)).toBe(true);
  });

  it.each([true, false])(
    "does not spend standings reads on an unreleased hosted skill (grouped: %s)",
    async (grouped) => {
      const staged = {
        ...createPublishedItemDefaults(),
        kind: "skill",
        _id: "skills:staged",
        slug: "staged",
        displayName: "Staged Planner",
        href: "/studio/staged",
        categories: ["automation", "development", "operations"],
      };
      const eligible = {
        ...staged,
        _id: "skills:source",
        slug: "source",
        displayName: "Source Planner",
        href: "/studio/source",
        sourceBacked: true,
        categories: ["research"],
      };
      const fallback = queryMock.getMockImplementation();
      queryMock.mockImplementation((query, args) =>
        grouped && getFunctionName(query) === "publishers:getPublishedDisplayManifest"
          ? {
              mode: "grouped",
              sourceRepos: [],
              sections: [
                { key: "other-skills", title: "Other skills", items: [staged] },
                { key: "source", title: "From source", items: [eligible] },
              ],
            }
          : fallback?.(query, args),
      );
      paginatedQueryMock.mockReturnValue({
        results: [staged, { ...eligible, publicCategoryListing: true }],
        status: "Exhausted",
        loadMore: vi.fn(),
      });
      standingQuery.mockReturnValue({
        asOf: 1,
        complete: true,
        items: [{ key: eligible._id, position: 4 }],
      });
      signInAsPublisher();
      const Component = (await loadRoute()).__config.component as ComponentType;
      render(<Component />);
      expect(
        within(screen.getByLabelText("Publisher catalog")).getByText("Staged Planner"),
      ).toBeTruthy();
      const standings = within(await screen.findByRole("region", { name: "Category standings" }));
      expect(standings.getByText("Source Planner")).toBeTruthy();
      expect(standings.getByText("#4")).toBeTruthy();
      expect(standingQuery.mock.calls.map(([, args]) => args)).toEqual([
        { handle: "nvidia", kind: "skill", category: "research" },
      ]);
    },
  );

  it("hides an earlier position when the category is revisited and the new read fails", async () => {
    const skills = ["automation", "research"].map((category) => ({
      ...createPublishedItemDefaults(),
      publicCategoryListing: true,
      _id: "skills:" + category,
      kind: "skill",
      slug: category,
      displayName: category + " listing",
      href: "/studio/" + category,
      categories: [category],
    }));
    paginatedQueryMock.mockReturnValue({
      results: skills,
      status: "Exhausted",
      loadMore: vi.fn(),
    });
    let available = true;
    standingQuery.mockImplementation((_fn, { category }) => {
      if (available && category === "automation")
        return { asOf: 1, complete: true, items: [{ key: "skills:automation", position: 3 }] };
      return new Error("Category unavailable");
    });
    signInAsPublisher();
    const Component = (await loadRoute()).__config.component as ComponentType;
    render(<Component />);
    await screen.findByText("#3");
    available = false;
    fireEvent.click(screen.getByRole("button", { name: "Filter catalog" }));
    const search = screen.getByRole("searchbox", { name: "catalog search" });
    fireEvent.change(search, { target: { value: "research" } });
    expect(screen.queryByRole("region", { name: "Category standings" })).toBeNull();
    fireEvent.change(search, { target: { value: "automation" } });
    expect(screen.getByLabelText("Publisher catalog").textContent).toContain("automation listing");
    expect(screen.queryByRole("region", { name: "Category standings" })).toBeNull();
  });

  it("limits category reads, rejects cross-category matches, and never ranks bookmarked work as the publisher's", async () => {
    const person = { ...publisher, handle: "maker", kind: "user", starredCount: 1 };
    loaderDataMock.mockReturnValue({ publisher: person });
    const fallback = queryMock.getMockImplementation();
    queryMock.mockImplementation((query, args) =>
      getFunctionName(query) === "publishers:getProfileByHandle" ? person : fallback?.(query, args),
    );
    const rows = ["automation", "research", "development", "operations"].map((category) => ({
      ...createPublishedItemDefaults(),
      publicCategoryListing: true,
      _id: "skills:" + category,
      kind: "skill",
      slug: category,
      displayName: category + " listing",
      href: "/maker/" + category,
      categories: [category],
    }));
    paginatedQueryMock.mockImplementation((query) => ({
      results:
        getFunctionName(query) === "publishers:listStarredPage"
          ? [{ ...rows[0], displayName: "Bookmarked listing" }]
          : rows,
      status: "Exhausted",
      loadMore: vi.fn(),
    }));
    standingQuery.mockImplementation((_fn, { category }) => ({
      asOf: 1,
      complete: false,
      items: [{ key: "skills:development", position: category === "development" ? 8 : 1 }],
    }));
    signInAsPublisher();
    const Component = (await loadRoute()).__config.component as ComponentType;
    render(<Component />);
    const standings = within(await screen.findByRole("region", { name: "Category standings" }));
    expect(standings.getByText("#8")).toBeTruthy();
    expect(standings.queryByText("#1")).toBeNull();
    expect(standingQuery).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole("button", { name: /bookmarks 1/i }));
    expect(screen.getByText("Bookmarked listing")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Category standings" })).toBeNull();
    expect(standingQuery).toHaveBeenCalledTimes(3);
  });

  it("links an explicitly categorized Other plugin without guessing an identity from a legacy URL", async () => {
    const studio = { ...publisher, handle: "maker", stats: { ...publisher.stats, plugins: 2 } };
    loaderDataMock.mockReturnValue({ publisher: studio });
    const fallback = queryMock.getMockImplementation();
    queryMock.mockImplementation((query, args) =>
      getFunctionName(query) === "publishers:getProfileByHandle" ? studio : fallback?.(query, args),
    );
    const other = {
      ...createPublishedItemDefaults(),
      kind: "plugin",
      categories: ["other"],
      href: "/maker/plugins/other-tool",
    };
    paginatedQueryMock.mockReturnValue({
      results: [
        { ...other, _id: "packages:legacy", displayName: "Legacy row" },
        // An older DTO can include a blocked package's name/categories without
        // a server eligibility decision. It must not consume all three slots.
        {
          ...other,
          _id: "packages:unverified",
          slug: "unverified",
          displayName: "Unverified listing",
          categories: ["web", "research", "memory"],
        },
        {
          ...other,
          _id: "packages:categorized",
          publicCategoryListing: true,
          slug: "personal-tool",
          displayName: "Personal tool",
          href: "/maker/plugins/personal-tool",
        },
      ],
      status: "Exhausted",
      loadMore: vi.fn(),
    });
    standingQuery.mockReturnValue({
      asOf: 1,
      complete: false,
      items: [
        { key: "other-tool", position: 1 },
        { key: "personal-tool", position: 9 },
      ],
    });
    signInAsPublisher();
    const Component = (await loadRoute()).__config.component as ComponentType;
    render(<Component />);
    const standings = within(await screen.findByRole("region", { name: "Category standings" }));
    expect(standings.getByRole("link", { name: "Other plugins" }).getAttribute("href")).toBe(
      "/plugins?category=other",
    );
    expect(standings.getByText("#9")).toBeTruthy();
    expect(standings.queryByText("Legacy row")).toBeNull();
  });

  it("shows member identities and official badges without exposing roles to visitors", async () => {
    const fallback = queryMock.getMockImplementation();
    queryMock.mockImplementation((query, args) => {
      if (getFunctionName(query) === "publishers:listMembers") {
        return {
          publisher,
          members: [
            {
              role: "owner",
              user: {
                _id: "users:owner",
                handle: "owner",
                displayName: "Org owner",
                image: null,
                official: true,
              },
            },
            {
              role: "admin",
              user: {
                _id: "users:admin",
                handle: null,
                displayName: null,
                image: null,
                official: false,
              },
            },
          ],
        };
      }
      return fallback?.(query, args);
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;
    render(<Component />);

    fireEvent(
      screen.getByRole("button", { name: "Show 2 members" }),
      new MouseEvent("pointerdown", { bubbles: true, button: 0, ctrlKey: false }),
    );
    const menu = await screen.findByRole("menu", { name: "Show 2 members" });
    expect(within(menu).getByText("Org owner")).toBeTruthy();
    expect(within(menu).getByLabelText("Official")).toBeTruthy();
    expect(within(menu).getByText("User")).toBeTruthy();
    expect(within(menu).queryByText("owner", { exact: true })).toBeNull();
    expect(within(menu).queryByText("admin", { exact: true })).toBeNull();
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((item) => item.getAttribute("href"))).toEqual(["/user/owner", "/user/nvidia"]);
    expect(items.every((item) => item.getAttribute("data-slot") === "dropdown-menu-item")).toBe(
      true,
    );
  });

  it("moves keyboard focus through member links and restores the trigger on Escape", async () => {
    const fallback = queryMock.getMockImplementation();
    queryMock.mockImplementation((query, args) => {
      if (getFunctionName(query) === "publishers:listMembers") {
        return {
          publisher,
          members: ["Alpha", "Beta", "Gamma"].map((name) => ({
            role: "publisher",
            user: {
              _id: `users:${name}`,
              handle: name.toLowerCase(),
              displayName: name,
              image: null,
              official: false,
            },
          })),
        };
      }
      return fallback?.(query, args);
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;
    render(<Component />);

    const trigger = screen.getByRole("button", { name: "Show 3 members" });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    const menu = await screen.findByRole("menu", { name: "Show 3 members" });
    const alpha = within(menu).getByRole("menuitem", { name: "Alpha" });
    const beta = within(menu).getByRole("menuitem", { name: "Beta" });
    const gamma = within(menu).getByRole("menuitem", { name: "Gamma" });
    await waitFor(() => expect(document.activeElement).toBe(alpha));
    fireEvent.keyDown(alpha, { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(beta));
    fireEvent.keyDown(beta, { key: "End" });
    await waitFor(() => expect(document.activeElement).toBe(gamma));
    fireEvent.keyDown(gamma, { key: "Home" });
    await waitFor(() => expect(document.activeElement).toBe(alpha));
    fireEvent.keyDown(alpha, { key: "b" });
    await waitFor(() => expect(document.activeElement).toBe(beta));
    fireEvent.keyDown(beta, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it.each([undefined, null])("renders the profile while members are %s", async (members) => {
    const fallback = queryMock.getMockImplementation();
    queryMock.mockImplementation((query, args) =>
      getFunctionName(query) === "publishers:listMembers" ? members : fallback?.(query, args),
    );
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;
    render(<Component />);

    expect(screen.getByLabelText("Publisher profile")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Show .* members/ })).toBeNull();
  });

  it("renders profile actions menu with report option", async () => {
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Follow" })).toBeNull();
    expect(screen.getByRole("button", { name: "Profile actions" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /github/i })).toBeTruthy();
  });

  it("does not guess a GitHub profile for an unlinked organization", async () => {
    const unlinkedPublisher = { ...publisher, githubHandle: undefined };
    loaderDataMock.mockReturnValue({ publisher: unlinkedPublisher });
    queryMock.mockImplementation((_query, args: Record<string, unknown> | "skip") => {
      if (args === "skip") return undefined;
      if ("publisherHandle" in args) return { publisher: unlinkedPublisher, members: [] };
      if ("kind" in args) return null;
      return unlinkedPublisher;
    });

    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(screen.queryByRole("link", { name: /github/i })).toBeNull();
  });

  it("shows edit profile instead of report on the viewer's own publisher page", async () => {
    const personalPublisher = {
      ...publisher,
      kind: "user" as const,
    };
    loaderDataMock.mockReturnValue({ publisher: personalPublisher });
    authStatusMock.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      me: { _id: "users:owner" },
    });
    queryMock.mockImplementation((query, args: Record<string, unknown> | "skip") => {
      if (args === "skip") return undefined;
      if ("publisherHandle" in args) return { publisher: personalPublisher, members: [] };
      if ("kind" in args) return null;
      if (getFunctionName(query) === "publishers:listMine") {
        return [{ publisher: { handle: "nvidia", kind: "user" }, role: "owner" }];
      }
      return personalPublisher;
    });

    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    const editProfile = screen.getByRole("link", { name: "Edit profile" });
    expect(
      queryMock.mock.calls.find(
        ([query]) => getFunctionName(query as never) === "publishers:listMine",
      )?.[1],
    ).toEqual({ includePublishedItems: false });
    const add = screen.getByRole("link", { name: "Add" });

    expect(
      screen.getAllByRole("link", { name: /^(Edit profile|Add)$/ }).map((link) => link.textContent),
    ).toEqual(["Edit profile", "Add"]);
    expect(editProfile.getAttribute("href")).toBe("/settings");
    expect(add.getAttribute("href")).toContain("/add");
    expect(screen.queryByRole("button", { name: "Profile actions" })).toBeNull();
    expect(screen.queryByText("Report profile")).toBeNull();
  });

  it("renders segmented catalog tabs and sort control", async () => {
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    const catalogTabs = screen.getByRole("group", { name: "Catalog" });
    expect(catalogTabs.className).toContain("clawhub-segmented");
    expect(within(catalogTabs).getAllByRole("button")[0].getAttribute("aria-label")).toBe(
      "Skills 136",
    );
    expect(
      within(catalogTabs).getByRole("button", { name: /skills 136/i, pressed: true }),
    ).toBeTruthy();
    expect(
      within(catalogTabs).getByRole("button", { name: /plugins 0/i, pressed: false }),
    ).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Sort" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Sort" }).textContent).toMatch(/^Sort$/i);

    fireEvent.click(screen.getByRole("combobox", { name: "Sort" }));
    expect(screen.getByRole("option", { name: "Recent" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Bookmarks" })).toBeNull();
  });

  it("opens plugins tab when publisher has plugins but no skills", async () => {
    const pluginsOnlyPublisher = {
      ...publisher,
      handle: "expediagroup",
      displayName: "Expedia Group",
      stats: {
        ...publisher.stats,
        skills: 0,
        packages: 1,
      },
    };
    loaderDataMock.mockReturnValue({ publisher: pluginsOnlyPublisher });
    queryMock.mockImplementation((_query, args: Record<string, unknown> | "skip") => {
      if (args === "skip") return undefined;
      if ("publisherHandle" in args) return { publisher: pluginsOnlyPublisher, members: [] };
      if ("kind" in args) return null;
      return pluginsOnlyPublisher;
    });

    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    const catalogTabs = screen.getByRole("group", { name: "Catalog" });
    expect(
      within(catalogTabs).getByRole("button", { name: /skills 0/i, pressed: false }),
    ).toBeTruthy();
    expect(
      within(catalogTabs).getByRole("button", { name: /plugins 1/i, pressed: true }),
    ).toBeTruthy();
  });

  it("shows catalog search trigger when item count meets threshold", async () => {
    paginatedQueryMock.mockReturnValue({
      loadMore: vi.fn(),
      results: Array.from({ length: 8 }, (_, index) => ({
        ...createPublishedItemDefaults(),
        _id: `skills:item-${index}`,
        kind: "skill",
        displayName: `Skill ${index}`,
        href: `/nvidia/skill-${index}`,
      })),
      status: "Exhausted",
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(screen.getByRole("button", { name: "Filter catalog" })).toBeTruthy();
    expect(screen.queryByRole("searchbox", { name: /catalog search/i })).toBeNull();
  });

  it("keeps Official marks on package rows in the Official organization catalog", async () => {
    paginatedQueryMock.mockReturnValue({
      loadMore: vi.fn(),
      results: [
        {
          ...createPublishedItemDefaults(),
          _id: "skills:gpu",
          kind: "skill",
          displayName: "GPU Helper",
          summary: "GPU tasks",
          href: "/nvidia/gpu-helper",
        },
      ],
      status: "Exhausted",
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(screen.getByText("GPU Helper")).toBeTruthy();
    expect(
      within(screen.getByLabelText("Publisher catalog")).getByLabelText("Official"),
    ).toBeTruthy();
  });

  it("keeps official marks on skill and plugin rows for unverified organizations", async () => {
    const unverifiedPublisher = {
      ...publisher,
      official: false,
      stats: {
        ...publisher.stats,
        skills: 1,
        packages: 1,
      },
    };
    loaderDataMock.mockReturnValue({ publisher: unverifiedPublisher });
    queryMock.mockImplementation((_query, args: Record<string, unknown> | "skip") => {
      if (args === "skip") return undefined;
      if ("publisherHandle" in args) return { publisher: unverifiedPublisher, members: [] };
      if ("kind" in args) return null;
      return unverifiedPublisher;
    });
    paginatedQueryMock.mockImplementation((_query, args: Record<string, unknown>) => ({
      loadMore: vi.fn(),
      results:
        args.kind === "plugin"
          ? [
              {
                ...createPublishedItemDefaults(),
                _id: "packages:diagnostics",
                kind: "plugin",
                displayName: "Diagnostics",
                summary: "Plugin diagnostics",
                href: "/plugins/diagnostics",
              },
            ]
          : args.kind === "skill"
            ? [
                {
                  ...createPublishedItemDefaults(),
                  _id: "skills:gpu",
                  kind: "skill",
                  displayName: "GPU Helper",
                  summary: "GPU tasks",
                  href: "/nvidia/gpu-helper",
                },
              ]
            : [],
      status: "Exhausted",
    }));
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    const catalog = screen.getByLabelText("Publisher catalog");
    const tabs = within(screen.getByRole("group", { name: "Catalog" }));
    expect(tabs.getAllByRole("button")[0]).toBe(
      tabs.getByRole("button", { name: /plugins 1/i, pressed: true }),
    );
    expect(
      within(catalog).getByRole("link", { name: "Plugin: Diagnostics" }).getAttribute("href"),
    ).toBe("/nvidia/plugins/diagnostics");
    expect(within(catalog).getByLabelText("Official")).toBeTruthy();

    fireEvent.click(tabs.getByRole("button", { name: /skills 1/i }));

    expect(within(catalog).getByText("GPU Helper")).toBeTruthy();
    expect(within(catalog).getByLabelText("Official")).toBeTruthy();
  });

  it("lists templates on their own tab, separate from plugins", async () => {
    const templatePublisher = {
      ...publisher,
      official: false,
      stats: { ...publisher.stats, skills: 0, packages: 9, plugins: 6, templates: 3 },
    };
    loaderDataMock.mockReturnValue({ publisher: templatePublisher });
    queryMock.mockImplementation((_query, args: Record<string, unknown> | "skip") => {
      if (args === "skip") return undefined;
      if ("publisherHandle" in args) return { publisher: templatePublisher, members: [] };
      if ("kind" in args) return null;
      return templatePublisher;
    });
    paginatedQueryMock.mockImplementation((_query, args: Record<string, unknown>) => ({
      loadMore: vi.fn(),
      results:
        args.kind === "template"
          ? [
              {
                ...createPublishedItemDefaults(),
                _id: "packages:travel-copilot",
                kind: "template",
                displayName: "Travel Copilot",
                href: "/nvidia/templates/travel-copilot",
              },
            ]
          : args.kind === "plugin"
            ? [
                {
                  ...createPublishedItemDefaults(),
                  _id: "packages:diagnostics",
                  kind: "plugin",
                  displayName: "Diagnostics",
                  href: "/nvidia/plugins/diagnostics",
                },
              ]
            : [],
      status: "Exhausted",
    }));
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    const catalogTabs = screen.getByRole("group", { name: "Catalog" });
    const catalog = screen.getByLabelText("Publisher catalog");
    // Plugins no longer include the three templates stored alongside them.
    expect(
      within(catalogTabs).getByRole("button", { name: /plugins 6/i, pressed: true }),
    ).toBeTruthy();
    expect(within(catalog).getByText("Diagnostics")).toBeTruthy();
    expect(within(catalog).queryByText("Travel Copilot")).toBeNull();

    fireEvent.click(within(catalogTabs).getByRole("button", { name: /templates 3/i }));

    expect(window.location.hash).toBe("#templates");
    expect(paginatedQueryMock.mock.calls.map((call) => call[1])).toContainEqual(
      expect.objectContaining({ handle: "nvidia", kind: "template" }),
    );
    expect(within(catalog).queryByText("Diagnostics")).toBeNull();
    expect(within(catalog).getByText("Travel Copilot")).toBeTruthy();
    expect(within(catalog).getByText("Agent template.")).toBeTruthy();
    expect(catalog.querySelector('a[href="/nvidia/templates/travel-copilot"]')).toBeTruthy();
  });

  it("shows an empty Templates tab for publishers without templates", async () => {
    const noTemplatesPublisher = {
      ...publisher,
      stats: { ...publisher.stats, plugins: 0, templates: 0 },
    };
    loaderDataMock.mockReturnValue({ publisher: noTemplatesPublisher });
    queryMock.mockImplementation((_query, args: Record<string, unknown> | "skip") => {
      if (args === "skip") return undefined;
      if ("publisherHandle" in args) return { publisher: noTemplatesPublisher, members: [] };
      if ("kind" in args) return null;
      return noTemplatesPublisher;
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    fireEvent.click(screen.getByRole("button", { name: /templates 0/i }));

    expect(screen.getByText("No published templates yet")).toBeTruthy();
  });

  it("keeps the previous tabs while the backend does not report template counts", async () => {
    const olderBackendPublisher = {
      ...publisher,
      stats: { ...publisher.stats, skills: 0, packages: 9 },
    };
    loaderDataMock.mockReturnValue({ publisher: olderBackendPublisher });
    queryMock.mockImplementation((_query, args: Record<string, unknown> | "skip") => {
      if (args === "skip") return undefined;
      if ("publisherHandle" in args) return { publisher: olderBackendPublisher, members: [] };
      if ("kind" in args) return null;
      return olderBackendPublisher;
    });
    window.history.replaceState(null, "", `${window.location.pathname}#templates`);
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    const catalogTabs = screen.getByRole("group", { name: "Catalog" });
    expect(
      within(catalogTabs).getByRole("button", { name: /plugins 9/i, pressed: true }),
    ).toBeTruthy();
    expect(within(catalogTabs).queryByRole("button", { name: /templates/i })).toBeNull();
    // That backend rejects the template kind, so the page must not request it.
    expect(paginatedQueryMock.mock.calls.map((call) => call[1])).not.toContainEqual(
      expect.objectContaining({ kind: "template" }),
    );
  });

  it("keeps the Templates tab selectable when template counts arrive after page load", async () => {
    // The page loaded from a backend without template counts; the live profile
    // query then reports them after that backend deploys.
    const loadedPublisher = { ...publisher, stats: { ...publisher.stats, skills: 0, packages: 9 } };
    const livePublisher = {
      ...loadedPublisher,
      stats: { ...loadedPublisher.stats, plugins: 6, templates: 3 },
    };
    loaderDataMock.mockReturnValue({ publisher: loadedPublisher });
    queryMock.mockImplementation((_query, args: Record<string, unknown> | "skip") => {
      if (args === "skip") return undefined;
      if ("publisherHandle" in args) return { publisher: livePublisher, members: [] };
      if ("kind" in args) return null;
      return livePublisher;
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    const catalogTabs = screen.getByRole("group", { name: "Catalog" });
    fireEvent.click(within(catalogTabs).getByRole("button", { name: /templates 3/i }));
    // jsdom does not dispatch hashchange for programmatic hash writes.
    fireEvent(window, new HashChangeEvent("hashchange"));

    expect(window.location.hash).toBe("#templates");
    expect(
      within(catalogTabs).getByRole("button", { name: /templates 3/i, pressed: true }),
    ).toBeTruthy();
  });

  it("renders the loader's public page until the matching live page arrives", async () => {
    loaderDataMock.mockReturnValue({
      publisher,
      initialCatalog: {
        tab: "skills",
        items: [
          {
            ...createPublishedItemDefaults(),
            _id: "skills:gpu",
            kind: "skill",
            displayName: "GPU Helper",
            href: "/nvidia/gpu-helper",
          },
        ],
      },
    });
    queryMock.mockReturnValue(undefined);
    paginatedQueryMock.mockReturnValue({
      results: [],
      status: "LoadingFirstPage",
      loadMore: vi.fn(),
    });
    const Component = (await loadRoute()).__config.component as ComponentType;
    const { rerender } = render(<Component />);
    const catalog = within(screen.getByLabelText("Publisher catalog"));
    expect(catalog.getByText("GPU Helper")).toBeTruthy();
    expect(catalog.queryByRole("status", { name: "Loading results" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /plugins 0/i }));
    expect(catalog.queryByText("GPU Helper")).toBeNull();
    expect(catalog.getByRole("status", { name: "Loading results" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /skills 136/i }));
    fireEvent.click(screen.getByRole("combobox", { name: "Sort" }));
    fireEvent.click(screen.getByRole("option", { name: "Recent" }));
    expect(catalog.queryByText("GPU Helper")).toBeNull();
    expect(catalog.getByRole("status", { name: "Loading results" })).toBeTruthy();
    fireEvent.click(screen.getByRole("combobox", { name: "Sort" }));
    fireEvent.click(screen.getByRole("option", { name: "Most downloaded" }));
    expect(catalog.getByText("GPU Helper")).toBeTruthy();

    paginatedQueryMock.mockReturnValue({ results: [], status: "Exhausted", loadMore: vi.fn() });
    rerender(<Component />);
    expect(catalog.queryByText("GPU Helper")).toBeNull();
    expect(catalog.getByText("No published skills yet")).toBeTruthy();
  });

  it("resets the catalog selection to the new publisher's first page on handle navigation", async () => {
    queryMock.mockReturnValue(undefined);
    paginatedQueryMock.mockReturnValue({
      results: [],
      status: "LoadingFirstPage",
      loadMore: vi.fn(),
    });
    const Component = (await loadRoute()).__config.component as ComponentType;
    const { rerender } = render(<Component />);
    fireEvent.click(screen.getByRole("combobox", { name: "Sort" }));
    fireEvent.click(screen.getByRole("option", { name: "Recent" }));

    loaderDataMock.mockReturnValue({
      publisher: { ...publisher, _id: "publishers:e2e", handle: "e2e", displayName: "E2E" },
      initialCatalog: {
        tab: "skills",
        items: [
          {
            ...createPublishedItemDefaults(),
            _id: "skills:verify",
            kind: "skill",
            displayName: "Verify Apps",
            href: "/e2e/verify",
          },
        ],
      },
    });
    rerender(<Component />);
    expect(screen.getByRole("heading", { name: "E2E" })).toBeTruthy();
    expect(screen.getByText("Verify Apps")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Sort" }).textContent).toBe("Sort");
  });

  it("does not announce an empty catalog while both public and live pages are unavailable", async () => {
    loaderDataMock.mockReturnValue({ publisher, initialCatalog: null });
    paginatedQueryMock.mockReturnValue({
      results: [],
      status: "LoadingFirstPage",
      loadMore: vi.fn(),
    });
    const Component = (await loadRoute()).__config.component as ComponentType;
    render(<Component />);
    expect(screen.getByRole("status", { name: "Loading results" })).toBeTruthy();
    expect(screen.queryByText("No published skills yet")).toBeNull();
  });

  it("uses downloads sort for published catalog pages by default", async () => {
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    const args = paginatedQueryMock.mock.calls.map((call) => call[1]);
    expect(args).toContainEqual(expect.objectContaining({ handle: "nvidia", sort: "downloads" }));
  });

  it("keeps later indexed pages reachable when a page has no visible items", async () => {
    const loadMore = vi.fn();
    paginatedQueryMock.mockReturnValue({ loadMore, results: [], status: "CanLoadMore" });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(loadMore).toHaveBeenCalledWith(12);
  });

  it("lists published items together whatever topics they carry", async () => {
    paginatedQueryMock.mockReturnValue({
      loadMore: vi.fn(),
      results: [
        {
          ...createPublishedItemDefaults(),
          _id: "skills:gpu",
          kind: "skill",
          displayName: "GPU Helper",
          summary: "GPU tasks",
          topics: ["GPU development", "CUDA"],
          href: "/nvidia/gpu-helper",
        },
        {
          ...createPublishedItemDefaults(),
          _id: "skills:travel",
          kind: "skill",
          displayName: "Travel Helper",
          summary: "Travel tasks",
          topics: ["Travel"],
          href: "/nvidia/travel-helper",
        },
        {
          ...createPublishedItemDefaults(),
          _id: "skills:orphan",
          kind: "skill",
          displayName: "Orphan Helper",
          summary: "No topic",
          href: "/nvidia/orphan-helper",
        },
      ],
      status: "Exhausted",
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    expect(screen.queryByRole("radiogroup", { name: "Catalog groups" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "GPU development" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Travel" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Uncategorized" })).toBeNull();
    expect(screen.getByText("GPU Helper")).toBeTruthy();
    expect(screen.getByText("Travel Helper")).toBeTruthy();
    expect(screen.getByText("Orphan Helper")).toBeTruthy();
  });

  it("does not label loaded groups as a verified All count while more skill pages remain", async () => {
    const profile = {
      ...publisher,
      handle: "fern-quarry",
      displayName: "Fern Quarry",
      stats: {
        skills: null,
        packages: 0,
        plugins: 0,
        templates: 0,
        downloads: null,
        installs: null,
        stars: null,
      },
    };
    const sections = ["Meadow", "Woodland"].map((title) => ({
      key: title,
      title,
      items: [
        {
          ...createPublishedItemDefaults(),
          _id: "skills:" + title,
          kind: "skill",
          displayName: title + " Notes",
          href: "/fern-quarry/" + title.toLowerCase(),
        },
      ],
    }));
    loaderDataMock.mockReturnValue({ publisher: profile });
    const fallback = queryMock.getMockImplementation();
    queryMock.mockImplementation((query, args) => {
      const name = getFunctionName(query);
      if (name === "publishers:getProfileByHandle") return profile;
      if (name === "publishers:getPublishedDisplayManifest")
        return { mode: "grouped", sourceRepos: [], sections };
      return fallback?.(query, args);
    });
    paginatedQueryMock.mockReturnValue({
      results: sections[0].items,
      status: "CanLoadMore",
      loadMore: vi.fn(),
    });
    const Component = (await loadRoute()).__config.component as ComponentType;
    render(<Component />);
    const tabs = within(screen.getByRole("radiogroup", { name: "Catalog groups" }));
    expect(tabs.getByRole("radio", { name: /^All$/ })).toBeTruthy();
    expect(tabs.getByRole("radio", { name: /Meadow 1/i })).toBeTruthy();
  });

  it("keeps the sections a publisher arranged in skills.sh.json", async () => {
    const section = (key: string, title: string, displayName: string) => ({
      key,
      title,
      description: `${title} skills.`,
      sourceRepo: "NVIDIA/skills",
      items: [
        {
          ...createPublishedItemDefaults(),
          _id: `skills:${key}`,
          kind: "skill" as const,
          displayName,
          href: `/nvidia/${key}`,
        },
      ],
    });
    queryMock.mockImplementation((_query, args: Record<string, unknown> | "skip") => {
      if (args === "skip") return undefined;
      if ("publisherHandle" in args) return { publisher, members: [] };
      if ("kind" in args) {
        return {
          mode: "grouped",
          sourceRepos: ["NVIDIA/skills"],
          sections: [
            section("agentic", "Agentic AI", "AIQ Deploy"),
            section("robotics", "Robotics", "Isaac Helper"),
          ],
        };
      }
      return publisher;
    });
    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    const groupTabs = screen.getByRole("radiogroup", { name: "Catalog groups" });
    expect(within(groupTabs).getByRole("radio", { name: /all 136/i })).toBeTruthy();
    expect(within(groupTabs).getByRole("radio", { name: /agentic ai 1/i })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Agentic AI" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Robotics" })).toBeTruthy();

    fireEvent.click(within(groupTabs).getByRole("radio", { name: /robotics 1/i }));

    expect(screen.queryByRole("heading", { name: "Agentic AI" })).toBeNull();
    expect(screen.getByText("Isaac Helper")).toBeTruthy();
    expect(screen.queryByText("AIQ Deploy")).toBeNull();
  });

  it("lists a paginated plugin catalog without topic groups", async () => {
    const openclawPublisher = {
      ...publisher,
      handle: "openclaw",
      displayName: "OpenClaw",
      stats: {
        ...publisher.stats,
        skills: 6,
        packages: 59,
      },
    };
    loaderDataMock.mockReturnValue({ publisher: openclawPublisher });
    queryMock.mockImplementation((_query, args: Record<string, unknown> | "skip") => {
      if (args === "skip") return undefined;
      if ("publisherHandle" in args) return { publisher: openclawPublisher, members: [] };
      if ("kind" in args) return null;
      return openclawPublisher;
    });
    paginatedQueryMock.mockReturnValue({
      loadMore: vi.fn(),
      results: [
        {
          ...createPublishedItemDefaults(),
          _id: "packages:codex",
          kind: "plugin",
          displayName: "Codex",
          topics: ["Codex"],
          href: "/openclaw/plugins/codex",
        },
        {
          ...createPublishedItemDefaults(),
          _id: "packages:diagnostics",
          kind: "plugin",
          displayName: "Diagnostics",
          topics: ["Diagnostics"],
          href: "/openclaw/plugins/diagnostics",
        },
        ...Array.from({ length: 10 }, (_, index) => ({
          ...createPublishedItemDefaults(),
          _id: `packages:plugin-${index}`,
          kind: "plugin" as const,
          displayName: `Plugin ${index}`,
          topics: ["Feishu"],
          href: `/openclaw/plugins/plugin-${index}`,
        })),
      ],
      status: "CanLoadMore",
    });

    const route = await loadRoute();
    const Component = route.__config.component as ComponentType;

    render(<Component />);

    fireEvent.click(screen.getByRole("button", { name: /plugins 59/i }));

    expect(screen.queryByRole("radiogroup", { name: "Catalog groups" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Feishu" })).toBeNull();
    expect(screen.getByText("Codex")).toBeTruthy();
    expect(screen.getByText("Plugin 9")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Load more" })).toBeTruthy();
  });
});

describe("publisher profile helpers", () => {
  it("resolves default catalog tab from publisher stats", () => {
    expect(resolveDefaultCatalogTab({ stats: { skills: 10, packages: 0 } } as never)).toBe(
      "skills",
    );
    expect(resolveDefaultCatalogTab({ stats: { skills: 0, packages: 3 } } as never)).toBe(
      "plugins",
    );
    expect(resolveDefaultCatalogTab({ stats: { skills: 5, packages: 2 } } as never)).toBe(
      "plugins",
    );
    expect(resolveDefaultCatalogTab({ stats: { skills: 0, packages: 0 } } as never)).toBe("skills");
    expect(
      resolveDefaultCatalogTab({
        stats: { skills: 0, packages: 3, plugins: 0, templates: 3 },
      } as never),
    ).toBe("templates");
    expect(
      resolveDefaultCatalogTab({
        stats: { skills: 0, packages: 4, plugins: 1, templates: 3 },
      } as never),
    ).toBe("plugins");
  });

  it("uses publisher total for grouped All tab when provided", () => {
    const groups = ["Agentic AI", "Robotics"].map((title) => ({
      key: title,
      title,
      items: [
        {
          ...createPublishedItemDefaults(),
          _id: `skills:${title}`,
          kind: "skill" as const,
          displayName: title,
          href: `/nvidia/${title}`,
        },
      ],
    }));

    expect(
      buildPublisherGroupTabOptions(groups).find((option) => option.value === "all")?.count,
    ).toBeUndefined();
    expect(
      buildPublisherGroupTabOptions(groups, { totalCount: 59 }).find(
        (option) => option.value === "all",
      )?.count,
    ).toBe("59");
  });

  it("parses publisher-scoped plugin routes from catalog hrefs", () => {
    expect(
      parsePluginCatalogRoute({
        _id: "packages:gateway",
        kind: "plugin",
        displayName: "Gateway",
        summary: null,
        icon: null,
        href: "/expediagroup/plugins/travel-gateway",
        stars: 0,
        isOfficial: true,
        updatedAt: 1,
      }),
    ).toEqual({
      ownerHandle: "expediagroup",
      name: "@expediagroup/travel-gateway",
    });
  });

  it("keeps catalog load more available unless the manifest is active", () => {
    expect(
      shouldShowPublisherCatalogLoadMore({
        activeStatus: "CanLoadMore",
        catalogSearch: "",
        activePublishedDisplay: null,
      }),
    ).toBe(true);

    expect(
      shouldShowPublisherCatalogLoadMore({
        activeStatus: "CanLoadMore",
        catalogSearch: "",
        activePublishedDisplay: {
          mode: "grouped",
          sourceRepos: [],
          sections: [],
        },
      }),
    ).toBe(false);

    expect(
      shouldShowPublisherCatalogLoadMore({
        activeStatus: "CanLoadMore",
        catalogSearch: "weather",
        activePublishedDisplay: null,
      }),
    ).toBe(true);
  });
});
