/* @vitest-environment jsdom */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PackageListItem } from "../lib/packageApi";

const navigateMock = vi.fn();
const convexQueryMock = vi.fn();
const fetchPluginCatalogMock = vi.fn();
const fetchCatalogDiscoveryCapabilitiesMock = vi.fn();

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    className,
    to,
  }: {
    children: React.ReactNode;
    className?: string;
    to?: string;
  }) => (
    <a className={className} href={typeof to === "string" ? to : "/"}>
      {children}
    </a>
  ),
  useNavigate: () => navigateMock,
}));

const convexActionMock = vi.fn();

vi.mock("../convex/client", () => ({
  convexHttp: {
    query: (...args: unknown[]) => convexQueryMock(...args),
    action: (...args: unknown[]) => convexActionMock(...args),
  },
}));

vi.mock("../../convex/_generated/api", () => ({
  api: {
    featuredSkills: { listPublic: "featuredSkills:listPublic" },
    skills: {
      listPublicPageV4: "skills:listPublicPageV4",
      listPublicTrendingPage: "skills:listPublicTrendingPage",
    },
    search: {
      searchNativeSkills: "search:searchNativeSkills",
    },
  },
}));

vi.mock("../lib/packageApi", () => ({
  fetchPluginCatalog: (...args: unknown[]) => fetchPluginCatalogMock(...args),
}));

vi.mock("../lib/catalogDiscoveryCapabilities", () => ({
  fetchCatalogDiscoveryCapabilities: (...args: unknown[]) =>
    fetchCatalogDiscoveryCapabilitiesMock(...args),
}));

import { HomeListingSection } from "../components/HomeListingSection";

const featuredPlugin = {
  name: "demo-plugin",
  displayName: "Demo Plugin",
  family: "code-plugin" as const,
  channel: "community" as const,
  isOfficial: false,
  summary: "Runs workflows.",
  icon: `/api/v1/skill-icons/${"a".repeat(64)}`,
  createdAt: 1,
  updatedAt: 2,
  latestVersion: "1.0.0",
  stats: { stars: 8, downloads: 120, installs: 120, versions: 1 },
};

function initialPluginListing({
  items = [featuredPlugin],
  tab = "featured",
}: {
  items?: PackageListItem[];
  tab?: "featured" | "official";
} = {}) {
  return {
    kind: "plugins" as const,
    tab,
    categorySlugs: [] as [],
    fetchLimit: 20 as const,
    items,
    hasMore: false,
  };
}

function renderSkillsListing() {
  const result = render(
    <HomeListingSection
      initialListing={{
        kind: "skills",
        tab: "trending",
        categorySlugs: [],
        fetchLimit: 20,
        items: [],
        hasMore: false,
        trendingState: "empty",
      }}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "New" }));
  return result;
}

describe("HomeListingSection", () => {
  beforeEach(() => {
    navigateMock.mockReset();
    convexQueryMock.mockReset();
    convexActionMock.mockReset();
    fetchPluginCatalogMock.mockReset();
    fetchCatalogDiscoveryCapabilitiesMock.mockReset();
    fetchCatalogDiscoveryCapabilitiesMock.mockResolvedValue({
      apiVersion: 1,
      canonicalTrendingEnabled: true,
    });
    convexQueryMock.mockResolvedValue({
      page: [
        {
          skill: {
            _id: "skills:1",
            slug: "demo-skill",
            displayName: "Demo Skill",
            summary: "A helpful skill.",
            stats: { stars: 12, downloads: 340 },
          },
          ownerHandle: "builder",
        },
      ],
    });
    fetchPluginCatalogMock.mockResolvedValue({
      items: [
        {
          name: "demo-plugin",
          displayName: "Demo Plugin",
          family: "code-plugin",
          channel: "community",
          isOfficial: false,
          summary: "Runs workflows.",
          createdAt: 1,
          updatedAt: 2,
          latestVersion: "1.0.0",
          stats: { stars: 8, downloads: 120, installs: 120, versions: 1 },
        },
      ],
      nextCursor: null,
    });
  });

  it.each([
    { isOfficial: false, ownerOfficial: true, expected: true },
    { isOfficial: true, ownerOfficial: false, expected: true },
    { isOfficial: false, ownerOfficial: false, expected: false },
  ])(
    "badges Featured packages independently of curation: %j",
    ({ isOfficial, ownerOfficial, expected }) => {
      const item = { ...featuredPlugin, isOfficial, ownerOfficial, featuredAt: 100 };
      render(<HomeListingSection initialListing={initialPluginListing({ items: [item] })} />);
      const row = screen.getByRole("link", { name: /Demo Plugin/ });
      expect(Boolean(row.querySelector('[aria-label="Official"]'))).toBe(expected);
    },
  );

  it("shows featured publisher logos without overlays and preserves the artwork fallback order", () => {
    const plugin = {
      ...featuredPlugin,
      name: "@demo/demo-plugin",
      ownerHandle: "demo",
      ownerImage: "https://example.com/publisher-logo.png",
      ownerOfficial: true,
      featuredAt: 100,
      channel: "official" as const,
      isOfficial: true,
    };
    const listing = (icon: string | null) => (
      <HomeListingSection initialListing={initialPluginListing({ items: [{ ...plugin, icon }] })} />
    );

    const { unmount } = render(listing(null));
    const missing = screen.getByRole("link", { name: /Demo Plugin/ });
    expect(missing.getAttribute("href")).toBe("/demo/plugins/demo-plugin");
    expect(missing.querySelector("img")?.getAttribute("src")).toBe(plugin.ownerImage);
    expect(missing.querySelector(".marketplace-icon img:only-child")).toBeTruthy();
    unmount();

    render(listing(plugin.icon));
    const branded = screen.getByRole("link", { name: /Demo Plugin/ });
    const image = branded.querySelector(".marketplace-icon-image");
    expect(image?.getAttribute("src")).toBe(plugin.icon);
    expect(image).not.toBeNull();
    fireEvent.error(image!);
    const publisherImage = branded.querySelector("img");
    expect(publisherImage?.getAttribute("src")).toBe(plugin.ownerImage);
    expect(branded.querySelector(".marketplace-icon img:only-child")).toBeTruthy();
    fireEvent.error(publisherImage!);
    expect(branded.querySelector(".marketplace-icon-glyph.lucide-plug")).toBeTruthy();
    expect(branded.querySelector(".marketplace-icon-image")).toBeNull();
  });

  it.each([
    ["not curated", { featuredAt: undefined }, "featured"],
    ["unofficial publisher", { ownerOfficial: false }, "featured"],
    ["missing publisher identity", { ownerHandle: null }, "featured"],
    ["missing logo", { ownerImage: null }, "featured"],
    ["untrusted URL scheme", { ownerImage: "http://example.com/logo.png" }, "featured"],
    ["non-featured tab", {}, "official"],
  ] as const)("keeps the plug for %s", (_reason, overrides, tab) => {
    const plugin = {
      ...featuredPlugin,
      icon: null,
      ownerHandle: "demo",
      ownerImage: "https://example.com/publisher-logo.png",
      ownerOfficial: true,
      featuredAt: 100,
      channel: "official" as const,
      isOfficial: true,
      ...overrides,
    };
    render(<HomeListingSection initialListing={initialPluginListing({ items: [plugin], tab })} />);
    const row = screen.getByRole("link", { name: /Demo Plugin/ });
    expect(row.querySelector(".marketplace-icon-glyph.lucide-plug")).toBeTruthy();
    expect(row.querySelector("img")).toBeNull();
  });

  it("renders kind and its tabs on the left, secondary controls on the right, and only lists", async () => {
    render(<HomeListingSection initialListing={initialPluginListing()} />);

    const toolbar = document.querySelector(".home-v2-listing-toolbar");
    const primary = document.querySelector(".home-v2-listing-primary");
    const divider = document.querySelector(".browse-controls-divider");
    const catalogTabs = screen.getByRole("tablist", { name: "Catalog view" });
    const contentType = screen.getByRole("group", { name: "Content type" });
    const contentTypeButtons = contentType.querySelectorAll("button");
    expect(toolbar?.firstElementChild).toBe(primary);
    expect(primary?.firstElementChild).toBe(contentType);
    expect(contentType.nextElementSibling).toBe(divider);
    expect(divider?.getAttribute("aria-hidden")).toBe("true");
    expect(divider?.nextElementSibling?.contains(catalogTabs)).toBe(true);
    expect(primary?.lastElementChild?.contains(catalogTabs)).toBe(true);
    expect(toolbar?.lastElementChild?.classList.contains("home-v2-listing-actions")).toBe(true);
    const searchPanel = document.querySelector(".browse-search-panel");
    expect(toolbar?.nextElementSibling).toBe(searchPanel);
    expect(Array.from(contentTypeButtons, (button) => button.textContent)).toEqual([
      "Plugins",
      "Skills",
    ]);
    expect(screen.getByRole("button", { name: "Plugins" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByRole("tab", { name: "Featured" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Featured",
      "Trending",
      "Official",
      "New",
    ]);
    expect(screen.getByRole("button", { name: "Filter featured plugins" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Category" }).textContent).toContain(
      "All categories",
    );
    expect(screen.queryByRole("button", { name: "List view" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Grid view" })).toBeNull();
    expect(screen.getByText("Demo Plugin")).toBeTruthy();
    expect(document.querySelector(".home-v2-listing-list")).toBeTruthy();
    expect(document.querySelectorAll(".home-v2-listing-row-icon")).toHaveLength(1);
    expect(
      document
        .querySelector<HTMLImageElement>(".home-v2-listing-row-icon img")
        ?.getAttribute("src"),
    ).toBe(featuredPlugin.icon);
    expect(document.querySelector(".home-v2-listing-row-stats svg")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Filter featured plugins" }));
    const searchInput = screen.getByRole("searchbox", { name: "Filter featured plugins" });
    await waitFor(() => expect(document.activeElement).toBe(searchInput));
    expect(searchPanel?.hasAttribute("hidden")).toBe(false);
    expect(searchPanel?.contains(searchInput)).toBe(true);
    expect(screen.getByRole("button", { name: "Close search" })).toBeTruthy();
  });

  it("offers full plugin search as soon as a query is typed without widening Featured", async () => {
    fetchPluginCatalogMock.mockResolvedValue({ items: [], nextCursor: null });
    render(<HomeListingSection initialListing={initialPluginListing()} />);
    fireEvent.keyDown(window, { key: "/" });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Togglelogic" } });

    expect(screen.getByRole("link", { name: "Search all plugins" })).toBeTruthy();
    await screen.findByText("No featured plugins match “Togglelogic”");
    expect(fetchPluginCatalogMock).toHaveBeenCalledWith(
      expect.objectContaining({ q: "Togglelogic", featured: true }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.queryByRole("link", { name: "Search all plugins" })).toBeNull();
    expect(screen.getByText("Demo Plugin")).toBeTruthy();
  });

  it("defaults to Plugins without loader data and selects Featured first when switching to Skills", async () => {
    render(<HomeListingSection />);
    expect(screen.getByRole("button", { name: "Plugins" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByRole("tab", { name: "Featured" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    await screen.findByText("Demo Plugin");
    expect(convexQueryMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: "Official" }));
    fireEvent.click(screen.getByRole("button", { name: "Skills" }));
    expect(screen.getByRole("button", { name: "Skills" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Featured",
      "Trending",
      "Official",
      "New",
    ]);
    expect(screen.getByRole("tab", { name: "Featured" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    await screen.findByText("Demo Skill");
  });

  it("reports kind and tab switches for the URL without reporting the initial view", async () => {
    const onViewChange = vi.fn();
    render(
      <HomeListingSection
        initialListing={initialPluginListing()}
        requestedView={{ kind: "plugins", tab: "featured" }}
        onViewChange={onViewChange}
      />,
    );
    await screen.findByText("Demo Plugin");
    expect(onViewChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("tab", { name: "New" }));
    expect(onViewChange).toHaveBeenLastCalledWith({ kind: "plugins", tab: "new" });
    fireEvent.click(screen.getByRole("button", { name: "Skills" }));
    expect(onViewChange).toHaveBeenLastCalledWith({ kind: "skills", tab: "featured" });
    fireEvent.click(screen.getByRole("tab", { name: "Trending" }));
    expect(onViewChange).toHaveBeenLastCalledWith({ kind: "skills", tab: "trending" });
    expect(onViewChange).toHaveBeenCalledTimes(3);
  });

  it("opens the URL-requested view instead of a loader listing for another view", async () => {
    render(
      <HomeListingSection
        initialListing={initialPluginListing()}
        requestedView={{ kind: "skills", tab: "official" }}
      />,
    );

    expect(screen.getByRole("button", { name: "Skills" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByRole("tab", { name: "Official" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.queryByText("Demo Plugin")).toBeNull();
    await screen.findByText("Demo Skill");
    expect(convexQueryMock).toHaveBeenCalledWith(
      "skills:listPublicPageV4",
      expect.objectContaining({ officialOnly: true }),
    );
  });

  it("follows outside URL changes without echoing them back", async () => {
    const onViewChange = vi.fn();
    const { rerender } = render(
      <HomeListingSection
        initialListing={initialPluginListing()}
        requestedView={{ kind: "skills", tab: "new" }}
        onViewChange={onViewChange}
      />,
    );
    await screen.findByText("Demo Skill");

    rerender(
      <HomeListingSection
        initialListing={initialPluginListing()}
        requestedView={{ kind: "plugins", tab: "featured" }}
        onViewChange={onViewChange}
      />,
    );

    expect(screen.getByRole("button", { name: "Plugins" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByRole("tab", { name: "Featured" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    await screen.findByText("Demo Plugin");
    expect(onViewChange).not.toHaveBeenCalled();
  });

  it("reports the Featured fallback when a requested Trending feed is unavailable", async () => {
    const onViewChange = vi.fn();
    render(
      <HomeListingSection
        initialListing={{
          kind: "skills",
          tab: "trending",
          categorySlugs: [],
          fetchLimit: 20,
          items: [],
          hasMore: false,
          trendingState: "unavailable",
        }}
        requestedView={{ kind: "skills", tab: "trending" }}
        onViewChange={onViewChange}
      />,
    );

    expect(screen.getByRole("tab", { name: "Featured" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.queryByRole("tab", { name: "Trending" })).toBeNull();
    expect(onViewChange).toHaveBeenCalledWith({ kind: "skills", tab: "featured" });
    await screen.findByText("Demo Skill");
  });

  it("keeps the Skills skeleton iconless after switching from Plugins", () => {
    convexQueryMock.mockReturnValue(new Promise(() => {}));

    render(<HomeListingSection />);
    fireEvent.click(screen.getByRole("button", { name: "Skills" }));

    expect(screen.getByRole("tab", { name: "Featured" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    const loadingResults = screen.getByRole("status", { name: "Loading results" });
    expect(loadingResults.querySelector(".browse-results-skeleton-icon")).toBeNull();
    expect(loadingResults.querySelectorAll(".skill-listing-row")).toHaveLength(6);
  });

  it("counts settled shelf input once while excluding switches, pagination, and repeat whitespace", async () => {
    convexActionMock.mockResolvedValue(
      Array.from({ length: 20 }, (_, i) => ({
        skill: {
          _id: `skills:${i}`,
          slug: `result-${i}`,
          displayName: `Result ${i}`,
          stats: { downloads: 1 },
        },
      })),
    );
    renderSkillsListing();
    fireEvent.click(screen.getByRole("button", { name: "Filter new skills" }));
    const input = screen.getByRole("searchbox", { name: "Filter new skills" });
    fireEvent.change(input, { target: { value: "l" } });
    fireEvent.change(input, { target: { value: "local" } });
    expect(convexActionMock).not.toHaveBeenCalled();
    await screen.findByText("Result 0");
    expect(convexActionMock.mock.calls.filter(([, args]) => args.searchSource)).toHaveLength(1);
    fireEvent.change(input, { target: { value: "local " } });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(convexActionMock).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("tab", { name: "Official" }));
    await waitFor(() => expect(convexActionMock).toHaveBeenCalledTimes(3));
    fireEvent.click(screen.getByRole("combobox", { name: "Category" }));
    fireEvent.click(screen.getByRole("radio", { name: "Development" }));
    await waitFor(() => expect(convexActionMock).toHaveBeenCalledTimes(4));
    expect(convexActionMock.mock.calls.filter(([, args]) => args.searchSource)).toHaveLength(1);
    fireEvent.change(input, { target: { value: "pending" } });
    fireEvent.click(screen.getByRole("tab", { name: "Featured" }));
    await waitFor(() =>
      expect(convexQueryMock).toHaveBeenCalledWith("featuredSkills:listPublic", {
        query: "pending",
      }),
    );
    expect(convexActionMock.mock.calls.filter(([, args]) => args.searchSource)).toHaveLength(1);
  });

  it("searches skills within the selected tab and category", async () => {
    convexQueryMock.mockResolvedValue({
      page: [
        {
          skill: {
            _id: "skills:featured-development",
            slug: "featured-development",
            displayName: "Featured Development Skill",
            summary: "Builds software.",
            categories: ["development"],
            stats: { stars: 1, downloads: 10 },
          },
          ownerHandle: "builder",
        },
      ],
    });

    render(<HomeListingSection initialListing={initialPluginListing()} />);
    fireEvent.click(screen.getByRole("button", { name: "Skills" }));
    fireEvent.click(screen.getByRole("tab", { name: "Featured" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Category" }));
    fireEvent.click(screen.getByRole("radio", { name: "Development" }));
    fireEvent.click(screen.getByRole("button", { name: "Filter featured skills" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter featured skills" }), {
      target: { value: "development" },
    });

    await waitFor(() => {
      expect(convexQueryMock).toHaveBeenCalledWith("featuredSkills:listPublic", {
        query: "development",
      });
      expect(screen.getByText("Featured Development Skill")).toBeTruthy();
    });
    expect(screen.getByRole("link", { name: "Search all skills" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Featured" }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("passes Official and New skill eligibility into native search", async () => {
    convexActionMock.mockResolvedValue([]);
    const { unmount } = render(<HomeListingSection initialListing={initialPluginListing()} />);
    fireEvent.click(screen.getByRole("button", { name: "Skills" }));
    fireEvent.click(screen.getByRole("tab", { name: "Official" }));
    fireEvent.click(screen.getByRole("button", { name: "Filter official skills" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter official skills" }), {
      target: { value: "official" },
    });

    await waitFor(() => {
      expect(convexActionMock).toHaveBeenCalledWith(
        "search:searchNativeSkills",
        expect.objectContaining({ query: "official", limit: 20, officialOnly: true }),
      );
    });

    unmount();
    convexActionMock.mockClear();
    render(<HomeListingSection initialListing={initialPluginListing()} />);
    fireEvent.click(screen.getByRole("button", { name: "Skills" }));
    fireEvent.click(screen.getByRole("tab", { name: "New" }));
    fireEvent.click(screen.getByRole("button", { name: "Filter new skills" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter new skills" }), {
      target: { value: "recent" },
    });

    await waitFor(() => {
      expect(convexActionMock).toHaveBeenCalledWith(
        "search:searchNativeSkills",
        expect.objectContaining({
          query: "recent",
          limit: 20,
          createdAfter: expect.any(Number),
        }),
      );
    });
  });

  it("searches plugins within the selected tab and category", async () => {
    fetchPluginCatalogMock.mockResolvedValue({
      items: [
        {
          ...featuredPlugin,
          name: "official-channel-plugin",
          displayName: "Official Channel Plugin",
          isOfficial: true,
          categories: ["channels"],
        },
      ],
      nextCursor: null,
    });

    render(<HomeListingSection initialListing={initialPluginListing()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Official" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Category" }));
    fireEvent.click(screen.getByRole("radio", { name: "Channels" }));
    fireEvent.click(screen.getByRole("button", { name: "Filter official plugins" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter official plugins" }), {
      target: { value: "channel" },
    });

    await waitFor(() => {
      expect(fetchPluginCatalogMock).toHaveBeenCalledWith(
        expect.objectContaining({
          q: "channel",
          category: "channels",
          isOfficial: true,
          limit: 20,
        }),
      );
      expect(screen.getByText("Official Channel Plugin")).toBeTruthy();
    });
    expect(screen.getByRole("tab", { name: "Official" }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("browses, searches, and restores cached plugin Trending without category or relevance sorting", async () => {
    const ranked = Array.from({ length: 25 }, (_, index) => ({
      ...featuredPlugin,
      name: `ranked-${index}`,
      displayName: `Ranked Plugin ${index}`,
      summary: index === 0 || index === 24 ? "Calendar workflow" : "Other workflow",
      updatedAt: index,
    }));
    fetchPluginCatalogMock.mockImplementation(
      ({ cursor, limit }: { cursor?: string; limit: number }) => {
        const start = cursor ? Number(cursor) : 0;
        return Promise.resolve({
          items: ranked.slice(start, start + limit),
          nextCursor: start + limit < ranked.length ? String(start + limit) : null,
        });
      },
    );
    render(<HomeListingSection initialListing={initialPluginListing()} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Category" }));
    fireEvent.click(screen.getByRole("radio", { name: "Channels" }));
    fireEvent.click(screen.getByRole("tab", { name: "Trending" }));
    expect(screen.queryByRole("combobox", { name: "Category" })).toBeNull();
    await screen.findByText("Ranked Plugin 0");
    expect(screen.queryByText("Ranked Plugin 24")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("Ranked Plugin 24");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(
      Array.from(
        document.querySelectorAll(".home-v2-listing-row-name"),
        (node) => node.textContent,
      ),
    ).toEqual(ranked.map((item) => item.displayName));

    fireEvent.click(screen.getByRole("button", { name: "Filter trending plugins" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter trending plugins" }), {
      target: { value: "calendar" },
    });
    await waitFor(() =>
      expect(document.querySelectorAll(".home-v2-listing-row-name")).toHaveLength(2),
    );
    expect(screen.getByText("Ranked Plugin 0")).toBeTruthy();
    expect(screen.getByText("Ranked Plugin 24")).toBeTruthy();
    expect(fetchPluginCatalogMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "trending", limit: 100 }),
    );
    expect(fetchPluginCatalogMock.mock.calls.some(([args]) => args.q)).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Close search" }));
    await screen.findByText("Ranked Plugin 19");
    fireEvent.click(screen.getByRole("tab", { name: "Featured" }));
    await screen.findByText("Demo Plugin");
    expect(screen.getByRole("combobox", { name: "Category" }).textContent).toContain(
      "All categories",
    );
    const callsBefore = fetchPluginCatalogMock.mock.calls.length;
    fireEvent.click(screen.getByRole("tab", { name: "Trending" }));
    await screen.findByText("Ranked Plugin 0");
    expect(fetchPluginCatalogMock).toHaveBeenCalledTimes(callsBefore);
  });

  it("keeps plugin Trending rows visible when loading more fails", async () => {
    fetchPluginCatalogMock.mockRejectedValue(new Error("Feed unavailable"));
    render(
      <HomeListingSection
        initialListing={{ ...initialPluginListing(), tab: "trending", hasMore: true }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Load more" }).hasAttribute("disabled")).toBe(
        false,
      ),
    );
    expect(screen.getByText("Demo Plugin")).toBeTruthy();
    expect(screen.queryByText("Listings took a coffee break")).toBeNull();
  });

  it("hides plugin download counts on Featured and shows them on the other tabs", async () => {
    render(<HomeListingSection initialListing={initialPluginListing()} />);

    const featuredRow = document.querySelector(".home-v2-listing-row");
    expect(featuredRow?.textContent).toContain("Demo Plugin");
    expect(featuredRow?.textContent).not.toContain("120");
    expect(featuredRow?.classList.contains("has-no-stats")).toBe(true);
    expect(document.querySelector(".home-v2-listing-row-stats")).toBeNull();
    expect(screen.queryByText("Downloads")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Official" }));
    const downloads = await screen.findByTitle("Downloads");
    expect(downloads.textContent).toBe("Downloads: 120");
    expect(downloads.querySelector(".lucide-download")).not.toBeNull();
    expect(screen.queryByText("Downloads", { exact: true })).toBeNull();
    expect(document.querySelector(".home-v2-listing-row")?.classList.contains("has-no-stats")).toBe(
      false,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Featured" }));
    await waitFor(() => expect(document.querySelector(".home-v2-listing-row-stats")).toBeNull());
    expect(screen.getByText("Demo Plugin")).toBeTruthy();
    expect(screen.queryByText("Downloads")).toBeNull();
  });

  it("hides skill download counts on Featured and shows them on the other tabs", async () => {
    render(<HomeListingSection requestedView={{ kind: "skills", tab: "featured" }} />);

    await screen.findByText("Demo Skill");
    expect(convexQueryMock).toHaveBeenCalledWith("featuredSkills:listPublic", expect.anything());
    expect(document.querySelector(".skill-listing-row")?.textContent).not.toContain("340");
    expect(document.querySelector(".home-v2-listing-row-stats")).toBeNull();
    expect(screen.queryByTitle("Downloads")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "New" }));
    const downloads = await screen.findByTitle("Downloads");
    expect(downloads.textContent).toBe("Downloads: 340");
    expect(downloads.querySelector(".lucide-download")).not.toBeNull();
    expect(screen.queryByText("Downloads", { exact: true })).toBeNull();
  });

  it("shows metric placeholders only on tabs with downloads, without a header", () => {
    fetchPluginCatalogMock.mockReturnValue(new Promise(() => {}));
    convexQueryMock.mockReturnValue(new Promise(() => {}));

    render(<HomeListingSection />);
    const pluginLoading = screen.getByRole("status", { name: "Loading results" });
    expect(pluginLoading.children).toHaveLength(1);
    expect(pluginLoading.querySelector(".skill-list-item-meta")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Official" }));
    const officialLoading = screen.getByRole("status", { name: "Loading results" });
    expect(officialLoading.children).toHaveLength(1);
    expect(officialLoading.querySelector(".skill-list-item-meta")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Skills" }));
    const skillLoading = screen.getByRole("status", { name: "Loading results" });
    expect(skillLoading.children).toHaveLength(6);
    expect(skillLoading.querySelector(".skill-listing-row")?.children).toHaveLength(1);
  });

  it("shows 24-hour downloads for plugin Trending instead of lifetime totals", () => {
    render(
      <HomeListingSection
        initialListing={{
          ...initialPluginListing(),
          tab: "trending",
          items: [
            {
              ...featuredPlugin,
              trending24h: { downloads: 7, installs: 2, windowStart: 0, windowEnd: 86400000 },
            },
          ],
        }}
      />,
    );
    expect(screen.getByTitle("24-hour downloads").textContent).toBe("24-hour downloads: 7");
    expect(document.querySelector(".home-v2-listing-row")?.textContent).not.toContain("120");
  });

  it("explains the 24-hour window when plugin Trending has no eligible activity", () => {
    render(
      <HomeListingSection
        initialListing={{ ...initialPluginListing({ items: [] }), tab: "trending" }}
      />,
    );
    expect(
      screen.getByText("No plugins have eligible activity in the current 24-hour window."),
    ).toBeTruthy();
  });

  it("passes New plugin eligibility into catalog search", async () => {
    render(<HomeListingSection initialListing={initialPluginListing()} />);
    fireEvent.click(screen.getByRole("tab", { name: "New" }));
    fireEvent.click(screen.getByRole("button", { name: "Filter new plugins" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter new plugins" }), {
      target: { value: "calendar" },
    });

    await waitFor(() => {
      expect(fetchPluginCatalogMock).toHaveBeenCalledWith(
        expect.objectContaining({
          q: "calendar",
          createdAfter: expect.any(Number),
          limit: 20,
        }),
      );
    });
  });

  it("clears a pending search load-more state when search closes", async () => {
    type PluginResult = {
      items: (typeof featuredPlugin)[];
      nextCursor: string | null;
    };
    let resolveExpanded!: (result: PluginResult) => void;
    const expandedResult = new Promise<PluginResult>((resolve) => {
      resolveExpanded = resolve;
    });
    const searchItems = Array.from({ length: 20 }, (_, index) => ({
      ...featuredPlugin,
      name: `demo-plugin-${index}`,
      displayName: `Demo Plugin ${index}`,
    }));
    fetchPluginCatalogMock.mockImplementation((args: { limit?: number }) =>
      args.limit === 40
        ? expandedResult
        : Promise.resolve({ items: searchItems, nextCursor: "more" }),
    );

    render(<HomeListingSection initialListing={{ ...initialPluginListing(), hasMore: true }} />);
    fireEvent.click(screen.getByRole("button", { name: "Filter featured plugins" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter featured plugins" }), {
      target: { value: "demo" },
    });

    const loadMore = await screen.findByRole("button", { name: "Load more" });
    fireEvent.click(loadMore);
    await screen.findByRole("button", { name: "Loading…" });
    fireEvent.click(screen.getByRole("button", { name: "Close search" }));

    const restoredLoadMore = await screen.findByRole("button", { name: "Load more" });
    expect(restoredLoadMore.hasAttribute("disabled")).toBe(false);
    expect(screen.getByText("Demo Plugin")).toBeTruthy();

    resolveExpanded({ items: searchItems, nextCursor: null });
  });

  it("clears and hides the category filter when Trending is selected", async () => {
    render(<HomeListingSection initialListing={initialPluginListing()} />);
    fireEvent.click(screen.getByRole("button", { name: "Skills" }));
    fireEvent.click(screen.getByRole("tab", { name: "Featured" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Category" }));
    fireEvent.click(screen.getByRole("radio", { name: "Development" }));

    expect(screen.getByRole("combobox", { name: "Category" }).textContent).toContain("Development");
    fireEvent.click(screen.getByRole("tab", { name: "Trending" }));
    expect(screen.queryByRole("combobox", { name: "Category" })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Featured" }));
    expect(screen.getByRole("combobox", { name: "Category" }).textContent).toContain(
      "All categories",
    );
  });

  it("previews long skill and plugin names while retaining their full labels", async () => {
    const skillName = "S".repeat(71);
    const pluginName = "P".repeat(71);
    convexQueryMock.mockResolvedValue({
      page: [
        {
          skill: {
            _id: "skills:long",
            slug: "long-skill",
            displayName: skillName,
            summary: "A helpful skill.",
            stats: { stars: 12, downloads: 340 },
          },
          ownerHandle: "builder",
        },
      ],
    });
    fetchPluginCatalogMock.mockResolvedValue({
      items: [
        {
          name: "long-plugin",
          displayName: pluginName,
          family: "code-plugin",
          channel: "community",
          isOfficial: false,
          summary: "Runs workflows.",
          createdAt: 1,
          updatedAt: 2,
          latestVersion: "1.0.0",
          stats: { stars: 8, downloads: 120, installs: 120, versions: 1 },
        },
      ],
      nextCursor: null,
    });

    render(
      <HomeListingSection
        initialListing={initialPluginListing({
          items: [{ ...featuredPlugin, name: "long-plugin", displayName: pluginName }],
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Skills" }));
    fireEvent.click(screen.getByRole("tab", { name: "New" }));

    await waitFor(() => {
      expect(screen.getByText(`${"S".repeat(69)}…`).getAttribute("title")).toBe(skillName);
    });

    fireEvent.click(screen.getByRole("button", { name: "Plugins" }));
    fireEvent.click(screen.getByRole("tab", { name: "Featured" }));

    await waitFor(() => {
      expect(screen.getByText(`${"P".repeat(69)}…`).getAttribute("title")).toBe(pluginName);
    });
  });

  it("shows an Official publisher on an initial Skills New listing without refetching on mount", async () => {
    render(
      <HomeListingSection
        initialListing={{
          kind: "skills",
          tab: "new",
          categorySlugs: [],
          fetchLimit: 20,
          items: [
            {
              skill: {
                _id: "skills:initial" as never,
                slug: "initial-skill",
                displayName: "Initial Skill",
                summary: "Already loaded by the route.",
                stats: {
                  comments: 0,
                  downloads: 0,
                  installs: 42,
                  stars: 0,
                  versions: 1,
                },
              } as never,
              ownerHandle: "builder",
              owner: {
                _id: "publishers:builder" as never,
                _creationTime: 1,
                kind: "org",
                handle: "builder",
                displayName: "Builder",
                official: true,
              },
            },
          ],
          hasMore: true,
        }}
      />,
    );

    expect(screen.getByText("Initial Skill")).toBeTruthy();
    expect(screen.getByLabelText("Official")).toBeTruthy();
    expect(document.querySelector(".home-v2-listing-row-icon")).toBeNull();
    expect(document.querySelector(".marketplace-icon-skill")).toBeNull();
    expect(screen.getByRole("button", { name: "Load more" })).toBeTruthy();
    await waitFor(() => {
      expect(convexQueryMock).not.toHaveBeenCalled();
    });
  });

  it("expands the listing preview when see more is clicked", async () => {
    const rows = Array.from({ length: 35 }, (_, index) => ({
      skill: {
        _id: `skills:${index}`,
        slug: `skill-${index}`,
        displayName: `Skill ${index}`,
        summary: "Summary",
        stats: { stars: 1, downloads: 1 },
      },
      ownerHandle: "builder",
    }));
    convexQueryMock.mockImplementation((_, args: { numItems: number }) =>
      Promise.resolve({
        page: rows.slice(0, args.numItems),
        hasMore: args.numItems < rows.length,
      }),
    );

    renderSkillsListing();

    await waitFor(() => {
      expect(screen.getByText("Skill 0")).toBeTruthy();
    });
    expect(screen.queryByText("Skill 20")).toBeNull();
    expect(screen.getByText("Skill 19")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    await waitFor(() => {
      expect(screen.getByText("Skill 34")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("reuses cached skill tabs instead of refetching when switching back", async () => {
    convexQueryMock.mockImplementation((name) => {
      const featured = name === "featuredSkills:listPublic";
      return Promise.resolve({
        page: [
          {
            skill: {
              _id: featured ? "skills:featured" : "skills:new",
              slug: featured ? "featured-skill" : "new-skill",
              displayName: featured ? "Featured Skill" : "New Skill",
              summary: featured ? "Editorial." : "Recently published.",
              stats: { installs: 100 },
            },
            ownerHandle: "builder",
          },
        ],
        hasMore: false,
        nextCursor: null,
      });
    });

    renderSkillsListing();

    await waitFor(() => {
      expect(screen.getByText("New Skill")).toBeTruthy();
    });
    expect(convexQueryMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("tab", { name: "Featured" }));

    await waitFor(() => {
      expect(screen.getByText("Featured Skill")).toBeTruthy();
    });
    expect(convexQueryMock).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("tab", { name: "New" }));

    await waitFor(() => {
      expect(screen.getByText("New Skill")).toBeTruthy();
    });
    expect(convexQueryMock).toHaveBeenCalledTimes(2);
  });

  it("reuses cached plugin tabs instead of refetching when switching back", async () => {
    fetchPluginCatalogMock.mockImplementation((args: { isOfficial?: boolean }) =>
      Promise.resolve({
        items: [
          {
            name: args.isOfficial ? "official-plugin" : "new-plugin",
            displayName: args.isOfficial ? "Official Plugin" : "New Plugin",
            family: "code-plugin",
            channel: "community",
            isOfficial: false,
            summary: "Cached plugin.",
            createdAt: 1,
            updatedAt: 2,
            latestVersion: "1.0.0",
            stats: {
              stars: 1,
              downloads: 2,
              installs: args.isOfficial ? 50 : 75,
              versions: 1,
            },
          },
        ],
        nextCursor: null,
      }),
    );

    render(<HomeListingSection initialListing={initialPluginListing()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Official" }));

    await waitFor(() => {
      expect(screen.getByText("Official Plugin")).toBeTruthy();
    });
    expect(fetchPluginCatalogMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("tab", { name: "Featured" }));

    await waitFor(() => {
      expect(screen.getByText("Demo Plugin")).toBeTruthy();
    });
    expect(fetchPluginCatalogMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("tab", { name: "Official" }));

    await waitFor(() => {
      expect(screen.getByText("Official Plugin")).toBeTruthy();
    });
    expect(fetchPluginCatalogMock).toHaveBeenCalledTimes(1);
  });

  it.each(["skills", "plugins"] as const)(
    "does not publish or cache an abandoned %s listing response",
    async (kind) => {
      const listingResult = (name: string) =>
        kind === "skills"
          ? {
              page: [
                {
                  skill: {
                    _id: `skills:${name}`,
                    slug: name,
                    displayName: name,
                    summary: "Listing response.",
                    stats: { downloads: 1 },
                  },
                  ownerHandle: "builder",
                },
              ],
              nextCursor: null,
            }
          : {
              items: [{ ...featuredPlugin, name, displayName: name }],
              nextCursor: null,
            };
      let resolveAbandoned!: (value: ReturnType<typeof listingResult>) => void;
      const abandoned = new Promise<ReturnType<typeof listingResult>>((resolve) => {
        resolveAbandoned = resolve;
      });
      const fetchListing = kind === "skills" ? convexQueryMock : fetchPluginCatalogMock;
      fetchListing
        .mockReturnValueOnce(abandoned)
        .mockResolvedValueOnce(listingResult("Fresh listing"));

      render(
        <HomeListingSection
          initialListing={
            kind === "skills"
              ? { ...initialPluginListing(), kind: "skills", items: [] }
              : initialPluginListing()
          }
        />,
      );
      fireEvent.click(screen.getByRole("tab", { name: "Official" }));
      await waitFor(() => expect(fetchListing).toHaveBeenCalledTimes(1));

      fireEvent.click(screen.getByRole("tab", { name: "Featured" }));
      await act(async () => {
        resolveAbandoned(listingResult("Abandoned listing"));
        await abandoned;
      });
      expect(screen.queryByText("Abandoned listing")).toBeNull();
      expect(screen.getByRole("tab", { name: "Featured" }).getAttribute("aria-selected")).toBe(
        "true",
      );

      fireEvent.click(screen.getByRole("tab", { name: "Official" }));
      expect(await screen.findByText("Fresh listing")).toBeTruthy();
      expect(fetchListing).toHaveBeenCalledTimes(2);
      expect(screen.queryByText("Abandoned listing")).toBeNull();
    },
  );

  it("uses the skills cursor when loading beyond the first page", async () => {
    const firstSkill = {
      skill: {
        _id: "skills:first",
        slug: "first-skill",
        displayName: "First Skill",
        summary: "First page.",
        stats: { installs: 100 },
      },
      ownerHandle: "builder",
    };
    const secondSkill = {
      skill: {
        _id: "skills:second",
        slug: "second-skill",
        displayName: "Second Skill",
        summary: "Second page.",
        stats: { installs: 90 },
      },
      ownerHandle: "builder",
    };
    convexQueryMock
      .mockResolvedValueOnce({
        page: [firstSkill],
        hasMore: true,
        nextCursor: "skills-cursor-2",
      })
      .mockResolvedValueOnce({
        page: [firstSkill],
        hasMore: true,
        nextCursor: "skills-cursor-2",
      })
      .mockResolvedValueOnce({
        page: [secondSkill],
        hasMore: false,
        nextCursor: null,
      });

    renderSkillsListing();

    await waitFor(() => {
      expect(screen.getByText("First Skill")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    await waitFor(() => {
      expect(screen.getByText("Second Skill")).toBeTruthy();
    });
    expect(convexQueryMock).toHaveBeenCalledWith(
      "skills:listPublicPageV4",
      expect.objectContaining({ cursor: "skills-cursor-2" }),
    );
  });
});
