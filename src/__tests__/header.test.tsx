/* @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AriaAttributes, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptySearchResult } from "./helpers/unifiedSearch";

type HeaderAuthStatus = {
  isAuthenticated: boolean;
  isLoading: boolean;
  me: Record<string, unknown> | null;
};

const navigateMock = vi.fn();
const { profileHandleMock, signInMock, useUnifiedSearchMock } = vi.hoisted(() => ({
  profileHandleMock: vi.fn(),
  signInMock: vi.fn(),
  useUnifiedSearchMock: vi.fn(),
}));

const defaultUnifiedSearchResult = {
  ...createEmptySearchResult(),
  skillResults: [
    {
      type: "skill",
      ownerHandle: "local",
      score: 10,
      skill: {
        _id: "skills:weather",
        slug: "weather",
        displayName: "Weather Skill",
        categories: ["development"],
        ownerUserId: "users:local",
        stats: { downloads: 1, stars: 2 },
        createdAt: 1,
        updatedAt: 2,
      },
      owner: null,
    },
  ],
  pluginResults: [
    {
      type: "plugin",
      plugin: {
        name: "weather-plugin",
        displayName: "Weather Plugin",
        family: "code-plugin",
        channel: "community",
        isOfficial: false,
        summary: "Plugin weather tools.",
        categories: ["channels"],
        ownerHandle: "local",
        createdAt: 1,
        updatedAt: 2,
        latestVersion: "1.0.0",
        capabilityTags: [],
        executesCode: true,
        verificationTier: null,
      },
    },
  ],
  creatorResults: [
    {
      type: "creator",
      creator: {
        _id: "publishers:local",
        _creationTime: 1,
        kind: "org",
        handle: "local",
        displayName: "Local Creator",
        image: undefined,
        bio: "Creator weather tools.",
        linkedUserId: undefined,
        official: true,
        stats: {
          skills: 1,
          packages: 1,
          installs: 0,
          downloads: 3,
          stars: 0,
        },
        publishedItems: [],
      },
    },
  ],
  skillCount: 1,
  pluginCount: 1,
  creatorCount: 1,
};

vi.mock("@tanstack/react-router", () => ({
  Link: (props: {
    children: ReactNode;
    className?: string;
    hash?: string;
    params?: { handle?: string; slug?: string };
    to?: string;
  }) => {
    const to =
      props.to
        ?.replace("$handle", props.params?.handle ?? "$handle")
        .replace("$slug", props.params?.slug ?? "$slug") ?? "/";
    return (
      <a href={`${to}${props.hash ? `#${props.hash}` : ""}`} className={props.className}>
        {props.children}
      </a>
    );
  },
  useLocation: () => ({ pathname: "/" }),
  useNavigate: () => navigateMock,
}));

vi.mock("@convex-dev/auth/react", () => ({
  useAuthActions: () => ({
    signIn: signInMock,
    signOut: vi.fn(),
  }),
}));

vi.mock("convex/react", () => ({
  useQuery: () => profileHandleMock(),
}));

const authStatusMock = vi.fn<() => HeaderAuthStatus>(() => ({
  isAuthenticated: false,
  isLoading: false,
  me: null,
}));

vi.mock("../lib/useAuthStatus", () => ({
  useAuthStatus: () => authStatusMock(),
}));

const setModeMock = vi.fn();

vi.mock("../lib/theme", () => ({
  applyTheme: vi.fn(),
  useThemeMode: () => ({
    theme: "claw",
    mode: "system",
    setMode: setModeMock,
  }),
}));

vi.mock("../lib/theme-transition", () => ({
  startThemeTransition: ({
    setTheme,
    nextTheme,
  }: {
    setTheme: (value: string) => void;
    nextTheme: string;
  }) => setTheme(nextTheme),
}));

vi.mock("../lib/useAuthError", () => ({
  clearAuthError: vi.fn(),
  setAuthError: vi.fn(),
}));

vi.mock("../lib/site", () => ({
  SITE_NAME: "ClawHub",
}));

vi.mock("../lib/gravatar", () => ({
  gravatarUrl: vi.fn(),
}));

vi.mock("../lib/useUnifiedSearch", () => ({
  isUnifiedNativeSkillResult: (result: { type: string }) => result.type === "skill",
  useUnifiedSearch: (...args: unknown[]) => useUnifiedSearchMock(...args),
}));

vi.mock("../components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children, className }: { children: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    className,
    onClick,
    ...props
  }: {
    children: ReactNode;
    className?: string;
    onClick?: () => void;
    "aria-current"?: AriaAttributes["aria-current"];
    "aria-label"?: string;
    "data-status"?: string;
    title?: string;
  }) => (
    <div
      aria-current={props["aria-current"]}
      aria-label={props["aria-label"]}
      className={className}
      data-status={props["data-status"]}
      onClick={onClick}
      title={props.title}
    >
      {children}
    </div>
  ),
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock("../components/ui/toggle-group", () => ({
  ToggleGroup: ({
    children,
    className,
    ...props
  }: {
    children: ReactNode;
    className?: string;
    "aria-label"?: string;
  }) => (
    <div className={className} aria-label={props["aria-label"]}>
      {children}
    </div>
  ),
  ToggleGroupItem: ({
    children,
    value,
    ...props
  }: {
    children: ReactNode;
    value?: string;
    "aria-label"?: string;
  }) => (
    <button type="button" aria-label={props["aria-label"]} data-value={value}>
      {children}
    </button>
  ),
}));

import Header from "../components/Header";

const scrollIntoViewMock = vi.fn();

describe("Header", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = scrollIntoViewMock;
    authStatusMock.mockReturnValue({
      isAuthenticated: false,
      isLoading: false,
      me: null,
    });
    profileHandleMock.mockReturnValue(null);
    useUnifiedSearchMock.mockReturnValue(defaultUnifiedSearchResult);
    signInMock.mockReset();
    signInMock.mockResolvedValue({ signingIn: true });
  });

  it("fills the sticky header only while the page is scrolled down", () => {
    const scrollY = vi.spyOn(window, "scrollY", "get");
    try {
      scrollY.mockReturnValue(0);
      render(<Header />);
      const header = screen.getByRole("banner");
      expect(header.hasAttribute("data-scrolled")).toBe(false);

      scrollY.mockReturnValue(1);
      fireEvent.scroll(window);
      expect(header.getAttribute("data-scrolled")).toBe("true");

      scrollY.mockReturnValue(0);
      fireEvent.scroll(window);
      expect(header.hasAttribute("data-scrolled")).toBe(false);
    } finally {
      scrollY.mockRestore();
    }
  });

  it("reads the existing scroll position when mounted", () => {
    const scrollY = vi.spyOn(window, "scrollY", "get").mockReturnValue(200);
    try {
      render(<Header />);
      expect(screen.getByRole("banner").getAttribute("data-scrolled")).toBe("true");
    } finally {
      scrollY.mockRestore();
    }
  });

  it("renders calm text-only content links in the top navbar", () => {
    setModeMock.mockClear();

    render(<Header />);

    const topNav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(document.querySelector(".navbar-calm")).toBeTruthy();
    expect(document.querySelector(".navbar-calm-rail")).toBeTruthy();
    expect(document.querySelector(".navbar-top-links")).toBeNull();
    expect(document.querySelector(".navbar-tabs")).toBeNull();
    expect(document.querySelector(".theme-mode-toggle")).toBeNull();
    expect(document.querySelector('.brand-mark-image[src="/logo-transparent.png"]')).toBeTruthy();
    expect(within(topNav).getByText("Skills").closest("a")?.querySelector("svg")).toBeNull();
    expect(within(topNav).getByText("Plugins").closest("a")?.querySelector("svg")).toBeNull();
    expect(
      topNav.querySelector(
        '.navbar-calm-rail-link-secondary[href="https://docs.openclaw.ai/clawhub/"]',
      ),
    ).toBeTruthy();
    expect(
      topNav.querySelector('.navbar-calm-more-link[href="https://docs.openclaw.ai/clawhub/"]'),
    ).toBeTruthy();
    expect(screen.getAllByText("Skills")).toHaveLength(1);
    expect(screen.getAllByText("Plugins")).toHaveLength(1);
    expect(within(topNav).getByRole("link", { name: "Templates" }).getAttribute("href")).toBe(
      "/templates",
    );
    expect(screen.queryByText("Official")).toBeNull();
    expect(screen.getAllByText("Docs")).toHaveLength(2);
    expect(screen.queryByText("About")).toBeNull();
    expect(screen.queryByText("Dashboard")).toBeNull();
    expect(screen.queryByText("Manage")).toBeNull();
    expect(
      screen.getByPlaceholderText("Search skills, plugins, templates, and creators"),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));

    expect(screen.getAllByText("Home")).toHaveLength(1);
    expect(screen.getAllByText("Skills")).toHaveLength(2);
    expect(screen.getAllByText("Plugins")).toHaveLength(2);
    expect(
      screen.getAllByText("Templates").map((el) => el.closest("a")?.getAttribute("href")),
    ).toEqual(["/templates", "/templates"]);
    expect(screen.queryByText("Official")).toBeNull();
    expect(screen.getAllByText("Docs")).toHaveLength(3);
    expect(screen.queryByText("About")).toBeNull();
  });

  it("routes desktop, overflow, and mobile support links to official OpenClaw support", () => {
    render(<Header />);

    const topNav = screen.getByRole("navigation", { name: "Primary navigation" });
    const desktopSupport = topNav.querySelector(
      '.navbar-calm-rail-link-secondary[href="https://community.openclaw.ai/"]',
    );
    const overflowSupport = topNav.querySelector(
      '.navbar-calm-more-link[href="https://community.openclaw.ai/"]',
    );
    expect(desktopSupport?.textContent).toBe("Support");
    expect(overflowSupport?.textContent).toBe("Support");

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));

    const mobileMenu = screen.getByRole("dialog");
    expect(within(mobileMenu).getByRole("link", { name: "Support" }).getAttribute("href")).toBe(
      "https://community.openclaw.ai/",
    );
  });

  it("renders theme mode controls as a compact row between Settings and Sign out", () => {
    authStatusMock.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      me: {
        displayName: "Patrick",
        email: "patrick@example.com",
        handle: "patrick",
        image: null,
        name: "Patrick",
      },
    });

    render(<Header />);

    expect(document.querySelector(".theme-mode-toggle")).toBeNull();
    expect(screen.queryByText("Theme")).toBeNull();

    const themeRow = document.querySelector(".user-dropdown-theme-row");
    const settings = screen.getByText("Settings");
    const signOut = screen.getByText("Sign out");

    expect(themeRow).toBeTruthy();
    expect(themeRow?.children).toHaveLength(3);
    expect(settings.compareDocumentPosition(themeRow!) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(themeRow!.compareDocumentPosition(signOut) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(themeRow?.previousElementSibling?.tagName).toBe("HR");
    expect(signOut.previousElementSibling?.tagName).toBe("HR");

    expect(screen.getByLabelText("System theme").getAttribute("aria-current")).toBe("true");
    expect(screen.getByLabelText("System theme").getAttribute("data-status")).toBe("active");
    expect(screen.getByLabelText("Light theme").getAttribute("aria-current")).toBeNull();
    fireEvent.click(screen.getByLabelText("Light theme"));
    expect(setModeMock).toHaveBeenCalledWith("light");
    fireEvent.click(screen.getByLabelText("Dark theme"));
    expect(setModeMock).toHaveBeenCalledWith("dark");
  });

  it("renders the GitHub sign-in button with desktop and compact labels", () => {
    render(<Header />);

    const signInButton = screen.getByRole("button", { name: "Sign in with GitHub" });
    expect(signInButton.className).toContain("github-sign-in-button");
    const fullCopy = signInButton.querySelector(".sign-in-full-copy");
    expect(fullCopy?.textContent).toBe("Sign in with GitHub");
    expect(fullCopy?.childNodes).toHaveLength(1);
    expect(signInButton.querySelector(".sign-in-with")).toBeNull();
    expect(signInButton.querySelector(".sign-in-compact-copy")?.textContent).toBe("Sign in");
  });

  it("shows an auth error when the GitHub sign-in request does not start", async () => {
    const { setAuthError } = await import("../lib/useAuthError");
    signInMock.mockResolvedValue({ signingIn: false });

    render(<Header />);

    fireEvent.click(screen.getByRole("button", { name: "Sign in with GitHub" }));

    expect(signInMock).toHaveBeenCalledWith("github", { redirectTo: "/dashboard" });
    await waitFor(() => {
      expect(setAuthError).toHaveBeenCalledWith("Sign in failed. Please try again.");
    });
  });

  it("does not show an auth error when GitHub sign-in starts a redirect", async () => {
    const { setAuthError } = await import("../lib/useAuthError");
    signInMock.mockResolvedValue({
      signingIn: false,
      redirect: new URL("https://github.com/login/oauth/authorize"),
    });

    render(<Header />);

    fireEvent.click(screen.getByRole("button", { name: "Sign in with GitHub" }));

    expect(signInMock).toHaveBeenCalledWith("github", { redirectTo: "/dashboard" });
    await Promise.resolve();
    expect(setAuthError).not.toHaveBeenCalled();
  });

  it("routes plain search-form submits to the search page", () => {
    navigateMock.mockReset();

    render(<Header />);

    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.change(input, { target: { value: "weather" } });
    fireEvent.submit(screen.getByRole("search", { name: "Site search" }));

    expect(navigateMock).toHaveBeenCalledWith({
      to: "/search",
      search: { q: "weather", type: undefined },
    });
  });

  it("opens the empty typeahead state from the global search shortcut", () => {
    render(<Header />);

    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.keyDown(window, { key: "k", metaKey: true });

    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByRole("tablist", { name: "Result type" })).toBeNull();
    expect(
      screen.getByText("Start typing to search skills, plugins, templates, and creators"),
    ).toBeTruthy();
    expect(useUnifiedSearchMock).toHaveBeenLastCalledWith(
      "",
      expect.objectContaining({ enabled: false }),
    );
  });

  it("preserves caret navigation and moves through the unified results with vertical arrows", () => {
    render(<Header />);

    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "weather plugin" } });

    expect(fireEvent.keyDown(input, { key: "ArrowLeft" })).toBe(true);
    const firstActiveId = input.getAttribute("aria-activedescendant");
    const initialScrollCount = scrollIntoViewMock.mock.calls.length;
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).not.toBe(firstActiveId);
    expect(scrollIntoViewMock.mock.calls.length).toBeGreaterThan(initialScrollCount);
    expect(scrollIntoViewMock).toHaveBeenLastCalledWith({ block: "nearest" });
  });

  it("narrows official brand suggestions but keeps partial matches and a keyboard path to all results", () => {
    const plugin = defaultUnifiedSearchResult.pluginResults[0]!.plugin;
    const skill = defaultUnifiedSearchResult.skillResults[0]!;
    const creator = defaultUnifiedSearchResult.creatorResults[0]!;
    useUnifiedSearchMock.mockReturnValue({
      ...createEmptySearchResult(),
      skillResults: [
        skill,
        {
          ...skill,
          skill: { ...skill.skill, _id: "skill:cloud", displayName: "Cloudport" },
          owner: { kind: "org", official: true },
        },
      ],
      creatorResults: [
        creator,
        {
          ...creator,
          creator: {
            ...creator.creator,
            _id: "creator:cloud",
            handle: "cloud-port",
            displayName: "Cloud Port",
          },
        },
      ],
      pluginResults: [
        {
          type: "plugin",
          plugin: { ...plugin, name: "community-addon", displayName: "CloudPort Plus" },
        },
        {
          type: "plugin",
          plugin: {
            ...plugin,
            name: "@cloud-port/tools",
            displayName: "CloudPort",
            isOfficial: true,
            ownerOfficial: true,
          },
        },
      ],
    });
    render(<Header />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "clou" } });
    for (const label of ["CloudPort Plus", "Weather Skill", "Local Creator"]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    for (const query of ["CLOUD PORT", "cluodport"]) {
      fireEvent.change(input, { target: { value: query } });
      for (const group of ["Plugins", "Skills", "Creators"]) {
        const options = within(screen.getByRole("group", { name: group })).getAllByRole("option");
        expect(options).toHaveLength(2);
        expect(options[1].textContent).toBe(
          `See all ${group.slice(0, -1).toLowerCase()} results for “CloudPort”`,
        );
      }
      if (query === "CLOUD PORT") expect(screen.queryByText(/Showing results for/)).toBeNull();
    }
    expect(screen.getByText(/Showing results for/).textContent).toContain("CloudPort");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(navigateMock).toHaveBeenCalledWith({
      to: "/search",
      search: { q: "CloudPort", type: "plugins" },
    });
  });

  it("shows plugins before skills and creators in grouped typeahead sections", () => {
    navigateMock.mockReset();

    render(<Header />);

    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "weather" } });

    const typeahead = screen.getByRole("listbox");
    const skillGroup = within(typeahead).getByRole("group", { name: "Skills" });
    const pluginGroup = within(typeahead).getByRole("group", { name: "Plugins" });
    const creatorGroup = within(typeahead).getByRole("group", { name: "Creators" });
    expect(within(typeahead).getAllByRole("group")).toEqual([
      pluginGroup,
      skillGroup,
      creatorGroup,
    ]);
    expect(screen.getByText("Weather Skill")).toBeTruthy();
    expect(screen.getByText("Weather Plugin")).toBeTruthy();
    expect(screen.getByText("Local Creator")).toBeTruthy();
    expect(
      screen.getByText("Weather Skill").closest(".navbar-search-typeahead-row")?.textContent,
    ).toContain("@local / weather");
    expect(
      screen.getByText("Weather Plugin").closest(".navbar-search-typeahead-row")?.textContent,
    ).toContain("@local / weather-plugin");
    const creatorRowText = screen
      .getByText("Local Creator")
      .closest(".navbar-search-typeahead-row")?.textContent;
    expect(creatorRowText).toContain("@local");
    expect(creatorRowText).not.toContain("/ Org");
    expect(skillGroup.querySelector("svg.lucide-wrench")).not.toBeNull();
    expect(pluginGroup.querySelector("svg.marketplace-icon-glyph.lucide-plug")).not.toBeNull();
    expect(creatorGroup.querySelector("svg.lucide-building-2")).not.toBeNull();
    expect(typeahead.querySelector("svg.lucide-package")).toBeNull();
    expect(screen.queryByRole("tablist", { name: "Result type" })).toBeNull();
    expect(input.getAttribute("role")).toBe("combobox");
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    const activeDescendant = input.getAttribute("aria-activedescendant");
    expect(activeDescendant).toBeTruthy();
    expect(document.getElementById(activeDescendant ?? "")?.textContent).toContain(
      "Weather Plugin",
    );
    expect(within(typeahead).queryByText("Publishers")).toBeNull();
    expect(within(typeahead).queryByText('See user results for "weather"')).toBeNull();
    expect(within(typeahead).getByText("See all creator results for “weather”")).toBeTruthy();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(navigateMock).toHaveBeenCalledWith({
      to: "/search",
      search: { q: "weather", type: "plugins" },
    });
  });

  it("shows a plugin's bundled artwork in typeahead rows and keeps the plug for plugins without art", () => {
    const hostedIcon = `/api/v1/skill-icons/${"a".repeat(64)}`;
    const [weatherPlugin] = defaultUnifiedSearchResult.pluginResults;
    useUnifiedSearchMock.mockReturnValue({
      ...defaultUnifiedSearchResult,
      pluginResults: [
        {
          ...weatherPlugin,
          plugin: {
            ...weatherPlugin.plugin,
            name: "art-plugin",
            displayName: "Art Plugin",
            icon: hostedIcon,
          },
        },
        weatherPlugin,
      ],
    });
    render(<Header />);
    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "weather" } });

    const artRow = screen.getByText("Art Plugin").closest(".navbar-search-typeahead-row");
    expect(artRow?.querySelector("img.marketplace-icon-image")?.getAttribute("src")).toBe(
      hostedIcon,
    );
    expect(artRow?.querySelector("svg.lucide-plug")).toBeNull();
    const plainRow = screen.getByText("Weather Plugin").closest(".navbar-search-typeahead-row");
    expect(plainRow?.querySelector("img")).toBeNull();
    expect(plainRow?.querySelector("svg.marketplace-icon-glyph.lucide-plug")).not.toBeNull();
  });

  it("lists Template suggestions after skills and opens the Template or its results", () => {
    navigateMock.mockReset();
    const hostedIcon = `/api/v1/skill-icons/${"b".repeat(64)}`;
    useUnifiedSearchMock.mockReturnValue({
      ...defaultUnifiedSearchResult,
      templateResults: [
        {
          type: "template",
          template: {
            name: "@maker/release-brief",
            displayName: "Release Brief",
            family: "template",
            channel: "community",
            isOfficial: false,
            ownerHandle: "maker",
            ownerOfficial: true,
            icon: hostedIcon,
            createdAt: 1,
            updatedAt: 2,
          },
        },
        {
          type: "template",
          template: {
            name: "plain-template",
            displayName: "Plain Template",
            family: "template",
            channel: "community",
            isOfficial: false,
            ownerHandle: "local",
            createdAt: 1,
            updatedAt: 2,
          },
        },
      ],
      templateCount: 2,
    });
    render(<Header />);
    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "brief" } });

    const typeahead = screen.getByRole("listbox");
    expect(
      within(typeahead)
        .getAllByRole("group")
        .map((group) => group.getAttribute("aria-labelledby")),
    ).toEqual([
      "navbar-search-typeahead-plugins-heading",
      "navbar-search-typeahead-skills-heading",
      "navbar-search-typeahead-templates-heading",
      "navbar-search-typeahead-creators-heading",
    ]);
    const templateGroup = within(typeahead).getByRole("group", { name: "Templates" });
    const artRow = within(templateGroup).getByRole("option", { name: /Release Brief/ });
    expect(artRow.textContent).toContain("@maker / release-brief");
    expect(artRow.querySelector(".official-badge")).not.toBeNull();
    expect(artRow.querySelector(".marketplace-icon-template img")?.getAttribute("src")).toBe(
      hostedIcon,
    );
    const plainRow = within(templateGroup).getByRole("option", { name: /Plain Template/ });
    expect(plainRow.textContent).toContain("@local / plain-template");
    expect(plainRow.querySelector("img")).toBeNull();
    expect(plainRow.querySelector(".marketplace-icon-template svg")).not.toBeNull();

    fireEvent.click(artRow);
    expect(navigateMock).toHaveBeenCalledWith({ to: "/maker/templates/release-brief" });

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "brief" } });
    fireEvent.click(screen.getByRole("option", { name: "See all template results for “brief”" }));
    expect(navigateMock).toHaveBeenLastCalledWith({
      to: "/search",
      search: { q: "brief", type: "templates" },
    });
  });

  it("reports an unavailable Template catalog beside the other suggestions", () => {
    useUnifiedSearchMock.mockReturnValue({
      ...defaultUnifiedSearchResult,
      templateSearchError: true,
    });
    render(<Header />);
    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "weather" } });

    expect(screen.getByRole("alert").textContent).toContain("Unable to search templates");
    expect(screen.getByRole("option", { name: /Weather Plugin/ })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Templates" })).toBeNull();
  });

  it("indicates that more suggestions are pending beside ready matches", () => {
    useUnifiedSearchMock.mockReturnValue({ ...defaultUnifiedSearchResult, isSearching: true });
    const { rerender } = render(<Header />);
    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "weather" } });
    expect(screen.getByRole("option", { name: /Weather Skill/i })).toBeTruthy();
    expect(screen.getByRole("status", { name: "Searching" })).toBeTruthy();
    useUnifiedSearchMock.mockReturnValue(defaultUnifiedSearchResult);
    rerender(<Header />);
    expect(screen.queryByRole("status", { name: "Searching" })).toBeNull();
  });

  it.each(["desktop", "mobile"])(
    "traverses every suggestion and footer in order with wraparound (%s)",
    (surface) => {
      render(<Header />);
      if (surface === "mobile") fireEvent.click(screen.getByRole("button", { name: "Search" }));
      const input = screen
        .getAllByPlaceholderText("Search skills, plugins, templates, and creators")
        .at(-1)!;
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "weather" } });
      const rows = screen.getAllByRole("option");
      expect(rows.map((row) => row.textContent)).toEqual([
        expect.stringContaining("Weather Plugin"),
        "See all plugin results for “weather”",
        expect.stringContaining("Weather Skill"),
        "See all skill results for “weather”",
        expect.stringContaining("Local Creator"),
        "See all creator results for “weather”",
      ]);
      expect(input.getAttribute("aria-activedescendant")).toBe(rows[0].id);
      for (const row of rows.slice(1)) {
        fireEvent.keyDown(input, { key: "ArrowDown" });
        expect(input.getAttribute("aria-activedescendant")).toBe(row.id);
        expect(row.getAttribute("aria-selected")).toBe("true");
      }
      fireEvent.keyDown(input, { key: "ArrowDown" });
      expect(input.getAttribute("aria-activedescendant")).toBe(rows[0].id);
      fireEvent.keyDown(input, { key: "ArrowUp" });
      expect(input.getAttribute("aria-activedescendant")).toBe(rows.at(-1)!.id);
    },
  );

  it.each(["desktop", "mobile"])(
    "keeps creator selection aligned when the skill group is empty (%s)",
    (surface) => {
      useUnifiedSearchMock.mockReturnValue({ ...defaultUnifiedSearchResult, skillResults: [] });
      render(<Header />);
      if (surface === "mobile") fireEvent.click(screen.getByRole("button", { name: "Search" }));
      const input = screen
        .getAllByPlaceholderText("Search skills, plugins, templates, and creators")
        .at(-1)!;
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "weather" } });
      expect(
        screen
          .getAllByRole("group")
          .filter((group) => group.className === "navbar-search-typeahead-section")
          .map((group) => group.getAttribute("aria-labelledby")),
      ).toEqual([
        "navbar-search-typeahead-plugins-heading",
        "navbar-search-typeahead-creators-heading",
      ]);
      fireEvent.keyDown(input, { key: "ArrowDown" });
      fireEvent.keyDown(input, { key: "ArrowDown" });
      const creator = screen.getByRole("option", { name: /Local Creator/ });
      expect(input.getAttribute("aria-activedescendant")).toBe(creator.id);
      fireEvent.keyDown(input, { key: "Enter" });
      expect(navigateMock).toHaveBeenLastCalledWith({ to: "/local" });
    },
  );

  it.each(["desktop", "mobile"])(
    "drops a hovered snapshot when the query changes (%s)",
    (surface) => {
      useUnifiedSearchMock.mockReturnValue({
        ...defaultUnifiedSearchResult,
        pluginResults: [],
        creatorResults: [],
        isSearching: true,
      });
      const { rerender } = render(<Header />);
      if (surface === "mobile") fireEvent.click(screen.getByRole("button", { name: "Search" }));
      const input = screen
        .getAllByPlaceholderText("Search skills, plugins, templates, and creators")
        .at(-1)!;
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "weather" } });
      fireEvent.mouseEnter(screen.getByRole("option", { name: /Weather Skill/ }));
      useUnifiedSearchMock.mockReturnValue(defaultUnifiedSearchResult);
      rerender(<Header />);
      expect(screen.queryByRole("option", { name: /Weather Plugin/ })).toBeNull();

      fireEvent.change(input, { target: { value: "replacement" } });

      expect(screen.getByRole("option", { name: /Weather Plugin/ })).toBeTruthy();
      expect(
        screen.getByRole("option", { name: "See all plugin results for “replacement”" }),
      ).toBeTruthy();
      expect(
        screen.queryByRole("option", { name: "See all skill results for “weather”" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Update results" })).toBeNull();
      expect(input.getAttribute("aria-activedescendant")).toBe(screen.getAllByRole("option")[0].id);
    },
  );

  it("carries the held suggestion snapshot from desktop into mobile search", () => {
    useUnifiedSearchMock.mockReturnValue({
      ...defaultUnifiedSearchResult,
      pluginResults: [],
      creatorResults: [],
      isSearching: true,
    });
    const { rerender } = render(<Header />);
    const desktopInput = screen.getByPlaceholderText(
      "Search skills, plugins, templates, and creators",
    );
    fireEvent.focus(desktopInput);
    fireEvent.change(desktopInput, { target: { value: "weather" } });
    fireEvent.mouseEnter(screen.getByRole("option", { name: /Weather Skill/ }));
    const activeId = desktopInput.getAttribute("aria-activedescendant");
    useUnifiedSearchMock.mockReturnValue(defaultUnifiedSearchResult);
    rerender(<Header />);

    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    const mobileInput = screen
      .getAllByPlaceholderText("Search skills, plugins, templates, and creators")
      .at(-1)!;
    expect(mobileInput.getAttribute("aria-activedescendant")).toBe(activeId);
    expect(screen.getAllByRole("listbox")).toHaveLength(1);
    expect(screen.queryByRole("option", { name: /Weather Plugin/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Update results" }));
    expect(screen.getByRole("option", { name: /Weather Plugin/ })).toBeTruthy();
    expect(document.activeElement).toBe(mobileInput);
  });

  it.each(["keyboard", "pointer"])(
    "preserves the selected suggestion when other groups arrive (%s)",
    (method) => {
      useUnifiedSearchMock.mockReturnValue({
        ...defaultUnifiedSearchResult,
        pluginResults: [],
        creatorResults: [],
        isSearching: true,
      });
      const { rerender } = render(<Header />);
      const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "weather" } });
      if (method === "keyboard") {
        fireEvent.keyDown(input, { key: "ArrowDown" });
      } else {
        fireEvent.mouseEnter(screen.getByRole("option", { name: /Weather Skill/i }));
      }
      const selected = input.getAttribute("aria-activedescendant");
      expect(selected).toBeTruthy();
      scrollIntoViewMock.mockClear();
      useUnifiedSearchMock.mockReturnValue(defaultUnifiedSearchResult);
      rerender(<Header />);
      expect(input.getAttribute("aria-activedescendant")).toBe(selected);
      if (method === "pointer") {
        expect(screen.queryByRole("option", { name: /Weather Plugin/i })).toBeNull();
        expect(screen.getByRole("button", { name: "Update results" })).toBeTruthy();
        fireEvent.mouseLeave(document.querySelector(".navbar-search-typeahead")!);
      }
      expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: "nearest" });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(navigateMock).toHaveBeenCalledWith(
        method === "keyboard"
          ? { to: "/search", search: { q: "weather", type: "skills" } }
          : { to: "/local/skills/weather" },
      );
    },
  );

  it("can explicitly apply buffered matches without losing search focus", () => {
    useUnifiedSearchMock.mockReturnValue({
      ...defaultUnifiedSearchResult,
      pluginResults: [],
      skillResults: [],
      isSearching: true,
    });
    const { rerender } = render(<Header />);
    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "weather" } });
    fireEvent.mouseEnter(screen.getByRole("option", { name: /Local Creator/i }));
    const selected = input.getAttribute("aria-activedescendant");
    useUnifiedSearchMock.mockReturnValue(defaultUnifiedSearchResult);
    rerender(<Header />);
    expect(input.getAttribute("aria-activedescendant")).toBe(selected);
    expect(screen.queryByRole("option", { name: /Weather Plugin/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Update results" }));
    expect(screen.getByRole("option", { name: /Weather Plugin/i })).toBeTruthy();
    expect(document.activeElement).toBe(input);
  });

  it("does not insert a late error above a hovered suggestion", () => {
    const partial = {
      ...defaultUnifiedSearchResult,
      pluginResults: [],
      skillResults: [],
      isSearching: true,
    };
    useUnifiedSearchMock.mockReturnValue(partial);
    const { rerender } = render(<Header />);
    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "weather" } });
    fireEvent.mouseEnter(screen.getByRole("option", { name: /Local Creator/i }));
    useUnifiedSearchMock.mockReturnValue({
      ...partial,
      isSearching: false,
      pluginSearchError: true,
    });
    rerender(<Header />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("option", { name: /Local Creator/i })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Update results" }));
    expect(screen.getByRole("alert").textContent).toContain("Unable to search plugins");
  });

  it("opens external skill typeahead results on their stored catalog route", () => {
    navigateMock.mockReset();
    useUnifiedSearchMock.mockReturnValue({
      ...defaultUnifiedSearchResult,
      skillResults: [
        {
          type: "skills-sh",
          score: 5000,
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
        },
      ],
      skillCount: 1,
      pluginResults: [],
      pluginCount: 0,
      creatorResults: [],
      creatorCount: 0,
    });

    render(<Header />);

    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "html" } });
    const option = screen.getByRole("option", { name: /HTML Artifact Chooser/i });
    expect(option.textContent).toContain("patrick-erichsen/skills / html");
    fireEvent.click(option);

    expect(navigateMock).toHaveBeenCalledWith({
      to: "/skills-sh/patrick-erichsen/skills/html",
    });
  });

  it("navigates creator typeahead rows to profiles and creator footers to scoped search", () => {
    navigateMock.mockReset();

    render(<Header />);

    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "weather" } });
    fireEvent.click(screen.getByRole("option", { name: /Local Creator/i }));

    expect(navigateMock).toHaveBeenCalledWith({
      to: "/local",
    });

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "weather" } });
    fireEvent.click(screen.getByRole("option", { name: /See all creator results/i }));

    expect(navigateMock).toHaveBeenCalledWith({
      to: "/search",
      search: { q: "weather", type: "creators" },
    });
  });

  it.each([true, false])(
    "uses publisher status for community plugin badges (%s)",
    (ownerOfficial) => {
      useUnifiedSearchMock.mockReturnValue({
        ...defaultUnifiedSearchResult,
        pluginResults: [
          {
            ...defaultUnifiedSearchResult.pluginResults[0],
            plugin: { ...defaultUnifiedSearchResult.pluginResults[0].plugin, ownerOfficial },
          },
        ],
      });
      render(<Header />);
      const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "weather" } });
      const group = screen.getByRole("group", { name: "Plugins" });
      expect(within(group).queryByLabelText("Official") !== null).toBe(ownerOfficial);
    },
  );

  it("keeps explicit package endorsements in typeahead without an Official owner", () => {
    const skill = defaultUnifiedSearchResult.skillResults[0];
    const plugin = defaultUnifiedSearchResult.pluginResults[0];
    useUnifiedSearchMock.mockReturnValue({
      ...defaultUnifiedSearchResult,
      skillResults: [
        {
          ...skill,
          skill: { ...skill.skill, badges: { official: { at: 1, byUserId: "users:staff" } } },
        },
      ],
      pluginResults: [
        { ...plugin, plugin: { ...plugin.plugin, ownerHandle: null, isOfficial: true } },
      ],
    });
    render(<Header />);
    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "weather" } });
    for (const name of ["Skills", "Plugins"]) {
      expect(within(screen.getByRole("group", { name })).getByLabelText("Official")).toBeTruthy();
    }
  });

  it("omits scoped package prefixes from plugin typeahead metadata", () => {
    useUnifiedSearchMock.mockReturnValue({
      ...defaultUnifiedSearchResult,
      pluginResults: [
        {
          ...defaultUnifiedSearchResult.pluginResults[0],
          plugin: {
            ...defaultUnifiedSearchResult.pluginResults[0].plugin,
            name: "@openclaw/firecrawl-plugin",
            displayName: "OpenClaw Firecrawl Plugin",
            ownerHandle: "openclaw",
          },
        },
      ],
    });

    render(<Header />);

    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "firecrawl" } });

    expect(screen.getByText("OpenClaw Firecrawl Plugin")).toBeTruthy();
    const pluginRow = screen
      .getByText("OpenClaw Firecrawl Plugin")
      .closest(".navbar-search-typeahead-row");
    expect(pluginRow?.textContent).toContain("@openclaw / firecrawl-plugin");
    expect(pluginRow?.textContent).not.toContain("@openclaw / @openclaw/firecrawl-plugin");
  });

  it("falls back to typed skill search when a typeahead skill has no owner handle", () => {
    navigateMock.mockReset();
    useUnifiedSearchMock.mockReturnValue({
      ...defaultUnifiedSearchResult,
      skillResults: [
        {
          ...defaultUnifiedSearchResult.skillResults[0],
          ownerHandle: null,
          skill: {
            ...defaultUnifiedSearchResult.skillResults[0].skill,
            ownerUserId: "users:opaque-id",
            ownerPublisherId: "publishers:opaque-id",
          },
        },
      ],
      pluginResults: [],
      pluginCount: 0,
    });

    render(<Header />);

    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "weather" } });
    fireEvent.click(screen.getByRole("option", { name: /Weather Skill/i }));

    expect(navigateMock).toHaveBeenCalledWith({
      to: "/search",
      search: { q: "weather", type: "skills" },
    });
    expect(navigateMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/publishers%3Aopaque-id/weather",
      }),
    );
  });

  it("shows a single no-results state without section footers", () => {
    useUnifiedSearchMock.mockReturnValue(createEmptySearchResult());

    render(<Header />);

    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "zzzz" } });

    expect(
      screen.getByText('No skills, plugins, templates, or creators found for "zzzz"'),
    ).toBeTruthy();
    expect(screen.queryByRole("tablist", { name: "Result type" })).toBeNull();
    expect(screen.queryByText("See all skill results for “zzzz”")).toBeNull();
    expect(screen.queryByText("See all plugin results for “zzzz”")).toBeNull();
    expect(screen.queryByText("See all creator results for “zzzz”")).toBeNull();
  });

  it("shows Home above Skills in the mobile menu", () => {
    render(<Header />);

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));

    expect(
      document.querySelector('.mobile-nav-brand-mark-image[src="/logo-transparent.png"]'),
    ).toBeTruthy();

    const labels = Array.from(document.querySelectorAll(".mobile-nav-section .mobile-nav-link"))
      .map((element) => element.textContent?.trim())
      .filter((label): label is string => Boolean(label));

    expect(labels.slice(0, 5)).toEqual(["Home", "Skills", "Plugins", "Templates", "Docs"]);
    expect(
      document.querySelector(".mobile-nav-appearance-section .navbar-theme-switcher"),
    ).toBeTruthy();
  });

  it("keeps signed-in account links out of the mobile menu", () => {
    authStatusMock.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      me: {
        displayName: "Patrick",
        email: "patrick@example.com",
        handle: "patrick",
        image: null,
        name: "Patrick",
      },
    });

    render(<Header />);

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));

    const labels = Array.from(document.querySelectorAll(".mobile-nav-section .mobile-nav-link"))
      .map((element) => element.textContent?.trim())
      .filter((label): label is string => Boolean(label));

    expect(labels).toEqual(["Home", "Skills", "Plugins", "Templates", "Docs", "Support"]);
  });

  it("links profile and bookmarks from the signed-in avatar menu", () => {
    profileHandleMock.mockReturnValue("patrick-profile");
    authStatusMock.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      me: {
        displayName: "Patrick",
        email: "patrick@example.com",
        handle: "patrick",
        image: null,
        name: "Patrick",
      },
    });

    render(<Header />);

    const profile = screen.getByText("Profile");
    const dashboard = screen.getAllByText("Dashboard").at(-1)!;

    expect(profile.closest("a")?.getAttribute("href")).toBe("/patrick-profile");
    expect(profile.compareDocumentPosition(dashboard) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    const bookmarksLink = screen.getByText("Bookmarks").closest("a");
    expect(bookmarksLink?.getAttribute("href")).toBe("/stars");
    expect(bookmarksLink?.querySelector(".lucide-bookmark")).toBeTruthy();
    expect(bookmarksLink?.querySelector(".lucide-star")).toBeNull();
    expect(screen.getAllByText("Dashboard").length).toBeGreaterThan(0);
    expect(screen.getByText("Settings")).toBeTruthy();
  });

  it("shows compact official badges beside official typeahead publishers", () => {
    useUnifiedSearchMock.mockReturnValue({
      ...defaultUnifiedSearchResult,
      skillResults: [
        {
          ...defaultUnifiedSearchResult.skillResults[0],
          owner: {
            _id: "publishers:local",
            _creationTime: 1,
            kind: "org",
            handle: "local",
            displayName: "Local",
            image: undefined,
            bio: undefined,
            linkedUserId: undefined,
            official: true,
          },
        },
      ],
      pluginResults: [
        {
          ...defaultUnifiedSearchResult.pluginResults[0],
          plugin: {
            ...defaultUnifiedSearchResult.pluginResults[0].plugin,
            isOfficial: true,
          },
        },
      ],
    });

    render(<Header />);

    const input = screen.getByPlaceholderText("Search skills, plugins, templates, and creators");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "weather" } });

    const skillRow = screen.getByText("Weather Skill").closest(".navbar-search-typeahead-row");
    const pluginRow = screen.getByText("Weather Plugin").closest(".navbar-search-typeahead-row");
    const creatorRow = screen.getByText("Local Creator").closest(".navbar-search-typeahead-row");

    expect(skillRow?.querySelector(".navbar-search-typeahead-meta")?.textContent).toContain(
      "@local / weather",
    );
    expect(pluginRow?.querySelector(".navbar-search-typeahead-meta")?.textContent).toContain(
      "@local / weather-plugin",
    );
    expect(creatorRow?.querySelector(".navbar-search-typeahead-meta")?.textContent).toContain(
      "@local",
    );
    expect(creatorRow?.querySelector(".navbar-search-typeahead-meta")?.textContent).not.toContain(
      "/ Org",
    );
    expect(skillRow?.querySelector(".official-badge")).toBeTruthy();
    expect(pluginRow?.querySelector(".official-badge")).toBeTruthy();
    expect(creatorRow?.querySelector(".official-badge")).toBeTruthy();
  });
});
