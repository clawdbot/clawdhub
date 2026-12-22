/* @vitest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import type React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { TooltipProvider } from "../components/ui/tooltip";
import { Dashboard } from "./dashboard";

class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.stubGlobal("ResizeObserver", TestResizeObserver);

vi.mock("../components/dashboard/DashboardPublisherSelect", () => ({
  DashboardPublisherSelect: ({
    value,
    onValueChange,
    publishers,
  }: {
    value: string;
    onValueChange: (value: string) => void;
    publishers: Array<{ publisher?: { _id: string; handle: string } | null }>;
  }) => (
    <select
      aria-label="Dashboard publisher"
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {publishers
        .filter((entry) => entry.publisher)
        .map((entry) => (
          <option key={entry.publisher!._id} value={entry.publisher!._id}>
            @{entry.publisher!.handle}
          </option>
        ))}
    </select>
  ),
}));

const mocks = vi.hoisted(() => ({
  useQuery: vi.fn(),
  usePaginatedQuery: vi.fn(),
  readDaily: vi.fn(),
  useAuthStatus: vi.fn(),
  dashboardSearch: {} as Record<string, unknown>,
  rerenderDashboard: null as null | (() => void),
}));

const writeTextMock = vi.fn();

vi.mock("@convex-dev/auth/react", () => ({ useAuthActions: () => ({ signIn: vi.fn() }) }));

vi.mock("convex/react", () => ({
  useQuery: (...args: unknown[]) => mocks.useQuery(...args),
  useAction: () => mocks.readDaily,
  usePaginatedQuery: (...args: unknown[]) => mocks.usePaginatedQuery(...args),
}));

vi.mock("../lib/useAuthStatus", () => ({
  useAuthStatus: () => mocks.useAuthStatus(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (config: Record<string, unknown>) => ({
    ...config,
    useSearch: () => mocks.dashboardSearch,
    useNavigate: () => (options: { search?: Record<string, unknown> }) => {
      mocks.dashboardSearch = options.search ?? {};
      mocks.rerenderDashboard?.();
    },
  }),
  Link: ({
    children,
    to,
    params,
    search,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    children: React.ReactNode;
    to?: string;
    params?: Record<string, string>;
    search?: unknown;
  }) => (
    <a
      href={
        to === "/$owner/$slug" && params
          ? `/${params.owner}/${params.slug}`
          : typeof to === "string"
            ? `${to}${formatSearch(search)}`
            : "/test"
      }
      {...props}
    >
      {children}
    </a>
  ),
}));

function formatSearch(search: unknown) {
  if (!search || typeof search !== "object") return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (typeof value === "string" && value.length > 0) params.set(key, value);
  }
  const value = params.toString();
  return value ? `?${value}` : "";
}

vi.mock("../components/ui/select", () => ({
  Select: ({
    children,
    value,
    onValueChange,
  }: {
    children: React.ReactNode;
    value: string;
    onValueChange: (value: string) => void;
  }) => (
    <select
      aria-label="Dashboard publisher"
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: ({ children }: { children: React.ReactNode }) => children,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => children,
  SelectItem: ({ children, value }: { children: React.ReactNode; value: string }) => (
    <option value={value}>{children}</option>
  ),
}));

type TestSkill = {
  _id: Id<"skills">;
  _creationTime: number;
  slug: string;
  displayName: string;
  summary: string;
  ownerPath: string;
  detailHref: string;
  settingsHref: string;
  ownerUserId: Id<"users">;
  ownerPublisherId: Id<"publishers">;
  tags: {};
  badges: {};
  stats: {
    downloads: number;
    installs: number;
    stars: number;
    versions: number;
  };
  moderationVerdict?: "suspicious" | "malicious";
  moderationFlags?: string[];
  isSuspicious?: boolean;
  createdAt: number;
  updatedAt: number;
  latestVersion: {
    version: string;
    createdAt: number;
    llmStatus: string | null;
  };
};

type TestPackage = {
  _id: Id<"packages">;
  name: string;
  displayName: string;
  family: "code-plugin";
  channel: "community";
  isOfficial: false;
  runtimeId: string | null;
  sourceRepo: string | null;
  summary: string;
  latestVersion: string;
  inspectorWarningCount?: number;
  topInspectorFinding?: {
    message: string;
    remediation?: string;
  };
  updatedAt: number;
  stats: {
    downloads: number;
    installs: number;
    stars: number;
    versions: number;
  };
  verification: null;
  scanStatus: "clean" | "suspicious" | "malicious" | "pending" | "not-run";
  latestRelease: {
    version: string;
    createdAt: number;
    llmStatus: string | null;
  };
};

const me = {
  _id: "users:local" as Id<"users">,
  handle: "local",
  name: "Local Dev",
  displayName: "Local Dev",
};

const publishers = [
  {
    publisher: {
      _id: "publishers:local" as Id<"publishers">,
      handle: "local",
      displayName: "Local",
      kind: "user" as const,
    },
    role: "owner" as const,
  },
];

const downloadMetrics = {
  endDay: 30,
  allTimeDownloads: 42,
  skills: {
    allTimeDownloads: 0,
    points: Array.from({ length: 30 }, (_, index) => ({ day: index + 1, value: 0 })),
  },
  plugins: {
    allTimeDownloads: 42,
    points: Array.from({ length: 30 }, (_, index) => ({ day: index + 1, value: index % 3 })),
  },
};

function createSkill(overrides?: Partial<TestSkill>): TestSkill {
  return {
    _id: "skillsbelowcap" as Id<"skills">,
    _creationTime: 1,
    slug: "local-flagged-skill",
    displayName: "Local Flagged Skill",
    summary: "Flagged skill fixture.",
    ownerPath: "local",
    detailHref: "/local/local-flagged-skill",
    settingsHref: "/local/local-flagged-skill/settings",
    ownerUserId: me._id,
    ownerPublisherId: publishers[0].publisher._id,
    tags: {},
    badges: {},
    stats: { downloads: 1_234, installs: 56, stars: 7, versions: 3 },
    moderationVerdict: "suspicious",
    moderationFlags: ["flagged.suspicious"],
    isSuspicious: true,
    createdAt: 1,
    updatedAt: 1,
    latestVersion: {
      version: "1.0.0",
      createdAt: 1,
      llmStatus: "suspicious",
    },
    ...overrides,
  };
}

function createPackage(overrides?: Partial<TestPackage>): TestPackage {
  return {
    _id: "packagesatcap" as Id<"packages">,
    name: "local-flagged-runtime-plugin",
    displayName: "Local Flagged Runtime Plugin",
    family: "code-plugin",
    channel: "community",
    isOfficial: false,
    runtimeId: null,
    sourceRepo: null,
    summary: "Flagged plugin fixture.",
    latestVersion: "1.0.0",
    inspectorWarningCount: 0,
    updatedAt: 1,
    stats: { downloads: 0, installs: 0, stars: 0, versions: 1 },
    verification: null,
    scanStatus: "malicious",
    latestRelease: {
      version: "1.0.0",
      createdAt: 1,
      llmStatus: "malicious",
    },
    ...overrides,
  };
}

function createCatalogSkill(overrides?: Partial<TestSkill>): TestSkill {
  return createSkill({
    moderationVerdict: undefined,
    isSuspicious: false,
    moderationFlags: [],
    latestVersion: {
      version: "1.0.0",
      createdAt: 1,
      llmStatus: "clean",
    },
    ...overrides,
  });
}

function createCatalogPackage(overrides?: Partial<TestPackage>): TestPackage {
  return createPackage({
    scanStatus: "clean",
    stats: { downloads: 42, installs: 9, stars: 0, versions: 1 },
    latestRelease: {
      version: "1.0.0",
      createdAt: 1,
      llmStatus: "clean",
    },
    ...overrides,
  });
}

function arrangeDashboard({
  skills = [],
  packages = [],
}: {
  skills?: TestSkill[];
  packages?: TestPackage[];
}) {
  mocks.usePaginatedQuery.mockReturnValue({
    results: skills,
    status: "Exhausted",
    loadMore: vi.fn(),
  });
  mocks.useQuery.mockImplementation((query: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(query as never);
    if (name === "publishers:listMine") return publishers;
    if (name === "packages:list") return packages;
    if (name === "dashboard:getDownloadMetrics") return downloadMetrics;
    return packages;
  });
}

function renderDashboard(search: Record<string, unknown> = {}) {
  mocks.dashboardSearch = search;
  const view = render(
    <TooltipProvider>
      <Dashboard />
    </TooltipProvider>,
  );
  mocks.rerenderDashboard = () => {
    view.rerender(
      <TooltipProvider>
        <Dashboard />
      </TooltipProvider>,
    );
  };
  return view;
}

describe("Dashboard rows", () => {
  beforeEach(() => {
    mocks.useQuery.mockReset();
    mocks.readDaily.mockReset().mockImplementation(() => new Promise(() => {}));
    mocks.usePaginatedQuery.mockReset();
    mocks.useAuthStatus.mockReset();
    mocks.dashboardSearch = {};
    mocks.rerenderDashboard = null;
    window.localStorage.clear();
    writeTextMock.mockReset();
    writeTextMock.mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeTextMock },
    });
    mocks.usePaginatedQuery.mockReturnValue({
      results: [],
      status: "LoadingFirstPage",
      loadMore: vi.fn(),
    });
    mocks.useAuthStatus.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      me,
    });
  });

  it("waits for the publisher scope before loading dashboard skills", () => {
    mocks.useQuery.mockImplementation((query: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query as never);
      if (name === "publishers:listMine") return undefined;
      return [];
    });

    renderDashboard();

    expect(mocks.usePaginatedQuery).toHaveBeenCalledWith(expect.anything(), "skip", {
      initialNumItems: 50,
    });
  });

  it("loads personal dashboard skills by publisher scope", () => {
    arrangeDashboard({});

    renderDashboard();

    expect(
      mocks.useQuery.mock.calls.find(
        ([query]) => getFunctionName(query as never) === "publishers:listMine",
      )?.[1],
    ).toEqual({ includePublishedItems: false });

    expect(mocks.usePaginatedQuery).toHaveBeenCalledWith(
      expect.anything(),
      { ownerPublisherId: "publishers:local" },
      { initialNumItems: 50 },
    );
  });

  it("skips publisher memberships while signed out", () => {
    mocks.useAuthStatus.mockReturnValue({ isAuthenticated: false, isLoading: false, me: null });
    arrangeDashboard({});
    renderDashboard();
    expect(
      mocks.useQuery.mock.calls.find(
        ([query]) => getFunctionName(query as never) === "publishers:listMine",
      )?.[1],
    ).toEqual("skip");
    expect(screen.getByText("Sign in to access your dashboard.")).toBeTruthy();
    expect(mocks.readDaily).not.toHaveBeenCalled();
  });

  it("shows daily reporting for an authorized publisher even with an empty inventory", () => {
    arrangeDashboard({});
    renderDashboard();
    expect(screen.getByRole("region", { name: "Daily download report" })).toBeTruthy();
    expect(mocks.readDaily.mock.lastCall?.[0].handle).toBe(publishers[0].publisher.handle);
  });

  it("advances past an empty filtered skill page", async () => {
    const loadMore = vi.fn();
    mocks.usePaginatedQuery.mockReturnValue({
      results: [],
      status: "CanLoadMore",
      loadMore,
    });
    mocks.useQuery.mockImplementation((query: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query as never);
      if (name === "publishers:listMine") return publishers;
      if (name === "dashboard:getDownloadMetrics") return downloadMetrics;
      return [];
    });

    renderDashboard();

    await waitFor(() => expect(loadMore).toHaveBeenCalledWith(50));
  });

  it("filters catalog items by kind", () => {
    arrangeDashboard({
      skills: [
        createSkill({
          moderationVerdict: undefined,
          isSuspicious: false,
          moderationFlags: [],
          latestVersion: {
            version: "1.0.0",
            createdAt: 1,
            llmStatus: "clean",
          },
        }),
      ],
      packages: [
        createPackage({
          scanStatus: "clean",
          stats: { downloads: 42, installs: 9, stars: 0, versions: 1 },
          latestRelease: {
            version: "1.0.0",
            createdAt: 1,
            llmStatus: "clean",
          },
        }),
      ],
    });

    renderDashboard();

    fireEvent.click(screen.getByRole("button", { name: "Skills" }));

    expect(screen.getAllByText("Local Flagged Skill").length).toBeGreaterThan(0);
    expect(screen.queryByText("Local Flagged Runtime Plugin")).toBeNull();
  });

  it("reorders catalog items when sort changes", () => {
    arrangeDashboard({
      skills: [
        createSkill({
          moderationVerdict: undefined,
          isSuspicious: false,
          moderationFlags: [],
          stats: { downloads: 5, installs: 5, stars: 0, versions: 1 },
          updatedAt: 500,
          latestVersion: {
            version: "1.0.0",
            createdAt: 1,
            llmStatus: "clean",
          },
        }),
      ],
      packages: [
        createPackage({
          scanStatus: "clean",
          stats: { downloads: 99, installs: 99, stars: 0, versions: 1 },
          updatedAt: 100,
          latestRelease: {
            version: "1.0.0",
            createdAt: 1,
            llmStatus: "clean",
          },
        }),
      ],
    });

    renderDashboard();

    const inventory = screen.getByRole("region", { name: "Packages" });
    fireEvent.click(within(inventory).getByRole("combobox", { name: "Sort" }));
    fireEvent.click(screen.getByRole("option", { name: "Most downloaded" }));

    expect(screen.getAllByText(/Local Flagged/)[0]?.textContent).toContain("Plugin");
  });

  it("filters the catalog with the search box", () => {
    arrangeDashboard({
      skills: [
        createSkill({
          moderationVerdict: undefined,
          isSuspicious: false,
          moderationFlags: [],
          latestVersion: {
            version: "1.0.0",
            createdAt: 1,
            llmStatus: "clean",
          },
        }),
      ],
      packages: [
        createPackage({
          scanStatus: "clean",
          latestRelease: {
            version: "1.0.0",
            createdAt: 1,
            llmStatus: "clean",
          },
        }),
      ],
    });

    renderDashboard();

    fireEvent.change(screen.getAllByLabelText("Search catalog")[1]!, {
      target: { value: "runtime" },
    });

    expect(screen.getByText("Local Flagged Runtime Plugin")).toBeTruthy();
    expect(screen.queryByText("Local Flagged Skill")).toBeNull();

    fireEvent.change(screen.getAllByLabelText("Search catalog")[1]!, {
      target: { value: "nothing-matches" },
    });

    expect(screen.getByText(/No matches for/i)).toBeTruthy();
  });

  it("renders catalog rows in list view by default and toggles to grid", () => {
    arrangeDashboard({
      skills: [createCatalogSkill()],
      packages: [createCatalogPackage()],
    });

    renderDashboard();

    expect(document.querySelector(".browse-list-stack")).toBeTruthy();
    expect(document.querySelectorAll(".dashboard-catalog-row").length).toBe(2);

    fireEvent.click(screen.getByRole("button", { name: "Grid" }));

    expect(document.querySelector(".dashboard-catalog-grid")).toBeTruthy();
  });

  it("shows dashboard header identity without inventory count", () => {
    arrangeDashboard({
      skills: [createCatalogSkill()],
      packages: [createCatalogPackage()],
    });

    renderDashboard();

    const heading = screen.getByRole("heading", { name: "Dashboard" });
    expect(heading.classList.contains("browse-title")).toBe(true);
    expect(heading.closest(".dashboard-scope-bar")).toBeNull();
    expect(document.querySelector(".dashboard-scope-bar")).toBeNull();
    expect(document.querySelector(".dashboard-header-count")).toBeNull();
    expect(screen.getByRole("heading", { name: "Packages" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Add skill or plugin" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /dashboard sidebar/i })).toBeNull();
    expect(document.querySelector(".dashboard-right-sidebar")).toBeNull();
    expect(screen.getByRole("heading", { name: "Import from GitHub" })).toBeTruthy();
    expect(screen.getByText("Import skills directly from your GitHub repositories.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss GitHub import banner" })).toBeTruthy();
    expect(screen.queryByText("Latest updates")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss GitHub import banner" }));
    expect(screen.queryByRole("heading", { name: "Import from GitHub" })).toBeNull();
    expect(window.localStorage.getItem("clawhub.dashboard.importBannerDismissed")).toBe("1");
  });

  it("renders scannable list rows with status, downloads, summaries, and row menus", () => {
    arrangeDashboard({
      skills: [createSkill()],
      packages: [createPackage({ stats: { downloads: 42, installs: 9, stars: 0, versions: 1 } })],
    });

    renderDashboard();

    expect(screen.getByLabelText("Needs attention")).toBeTruthy();
    expect(document.querySelectorAll(".dashboard-attention-row").length).toBe(2);
    expect(screen.getAllByText("Local Flagged Skill").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("Local Flagged Runtime Plugin").length).toBeGreaterThanOrEqual(2);
    const attention = screen.getByLabelText("Needs attention");
    const skillAttention = within(attention).getByRole("button", { name: /Local Flagged Skill/ });
    const pluginAttention = within(attention).getByRole("button", {
      name: /Local Flagged Runtime Plugin/,
    });
    expect(pluginAttention.textContent).toContain("Blocked");
    expect(skillAttention.getAttribute("aria-label")).toContain("Security: Needs review");
    expect(pluginAttention.getAttribute("aria-label")).toContain("Security: Blocked");
    expect(document.querySelectorAll(".dashboard-catalog-row").length).toBe(2);
    expect(screen.getAllByText("Needs review").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("Blocked").length).toBeGreaterThanOrEqual(2);

    expect(screen.queryByText("VT")).toBeNull();
    expect(screen.queryByText("LLM")).toBeNull();
    expect(screen.queryByText("Static")).toBeNull();
    expect(screen.queryByText(/rescans/i)).toBeNull();
    expect(screen.queryByText("Limit reached (3/3)")).toBeNull();
    const downloads = screen.getAllByRole("region", { name: "Download metrics" })[0];
    expect(downloads.textContent).toContain("Downloads");
    expect(downloads.textContent).toContain("Skills");
  });

  it("groups issues by artifact without merging distinct Convex ids", () => {
    arrangeDashboard({
      packages: [
        createPackage({
          _id: "packagesfirst" as Id<"packages">,
          inspectorWarningCount: 1,
          topInspectorFinding: {
            message: "deprecated hook",
            remediation: "Replace the deprecated hook",
          },
          scanStatus: "pending",
          latestRelease: {
            version: "1.0.0",
            createdAt: 1,
            llmStatus: "suspicious",
          },
        }),
        createPackage({
          _id: "packagessecond" as Id<"packages">,
          name: "second-runtime-plugin",
          displayName: "Second Runtime Plugin",
          scanStatus: "suspicious",
          latestRelease: {
            version: "1.0.0",
            createdAt: 1,
            llmStatus: "suspicious",
          },
        }),
      ],
    });

    renderDashboard();

    expect(document.querySelectorAll(".dashboard-attention-row")).toHaveLength(2);
    const groupedRow = screen.getByRole("button", {
      name: /Local Flagged Runtime Plugin\. 2 issues/i,
    });
    expect(groupedRow.getAttribute("aria-label")).toContain("Validation");
    expect(groupedRow.getAttribute("aria-label")).toContain("Security");
    fireEvent.click(groupedRow);
    expect(
      screen.getByRole("dialog", { name: "Local Flagged Runtime Plugin review" }),
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: "View plugin" })).toBeNull();
    const securityReview = within(screen.getByLabelText("Security review"));
    expect(securityReview.getByText("Scan pending")).toBeTruthy();
    expect(
      securityReview.getByRole("link", { name: "Security audit" }).getAttribute("href"),
    ).toContain("/security-audit");
    expect(screen.getByRole("button", { name: /Second Runtime Plugin\. 1 issue/i })).toBeTruthy();
  });

  it("links public plugin finding counts to the plugin validation tab", () => {
    const packages = [
      createPackage({
        inspectorWarningCount: 2,
        scanStatus: "clean",
        stats: { downloads: 42, installs: 9, stars: 0, versions: 1 },
        latestRelease: {
          version: "1.0.0",
          createdAt: 1,
          llmStatus: "clean",
        },
      }),
    ];
    arrangeDashboard({ packages });
    mocks.useQuery.mockImplementation((query: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query as never);
      if (name === "publishers:listMine") return publishers;
      if (name === "packages:list") return packages;
      if (name === "dashboard:getDownloadMetrics") return downloadMetrics;
      if (name === "packages:listPackageInspectorWarningsForManager") {
        return [
          {
            _id: "packageInspectorWarnings:1",
            packageName: "local-scanned-runtime-plugin",
            version: "1.0.0",
            findingKind: "warning",
            code: "legacy-before-agent-start",
            issueClass: "deprecation-warning",
            severity: "P2",
            message: "legacy before_agent_start hook is deprecated",
            targetOpenClawVersion: "0.9.0",
          },
        ];
      }
      return [];
    });

    renderDashboard();

    const attentionRow = screen.getByRole("button", {
      name: /Local Flagged Runtime Plugin\. 1 issue/i,
    });
    expect(attentionRow.getAttribute("aria-label")).toContain("2 validation warnings");
    fireEvent.click(attentionRow);
    expect(
      screen.getByRole("dialog", { name: "Local Flagged Runtime Plugin review" }),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Validation" })).toBeTruthy();
    expect(
      screen.getByText("clawhub package validate <path-to-plugin> --openclaw-version 0.9.0"),
    ).toBeTruthy();
  });

  it("copies one exact validation command per recorded OpenClaw target", async () => {
    const packages = [
      createPackage({
        inspectorWarningCount: 2,
        scanStatus: "clean",
        latestRelease: {
          version: "1.0.0",
          createdAt: 1,
          llmStatus: "clean",
        },
      }),
    ];
    arrangeDashboard({ packages });
    mocks.useQuery.mockImplementation((query: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query as never);
      if (name === "publishers:listMine") return publishers;
      if (name === "packages:list") return packages;
      if (name === "dashboard:getDownloadMetrics") return downloadMetrics;
      if (name === "packages:listPackageInspectorWarningsForManager") {
        return [
          {
            _id: "packageInspectorWarnings:1",
            findingKind: "warning",
            code: "legacy-before-agent-start",
            message: "legacy hook is deprecated",
            targetOpenClawVersion: "0.9.0",
          },
          {
            _id: "packageInspectorWarnings:2",
            findingKind: "error",
            code: "missing-expected-seam",
            message: "registerTool is no longer available",
            targetOpenClawVersion: "0.10.0",
          },
        ];
      }
      return [];
    });

    renderDashboard();
    fireEvent.click(
      screen.getByRole("button", { name: /Local Flagged Runtime Plugin\. 1 issue/i }),
    );
    expect(document.querySelector(".plugin-validation-command")?.textContent).toContain(
      "clawhub package validate <path-to-plugin> --openclaw-version 0.9.0",
    );
    expect(document.querySelector(".plugin-validation-command")?.textContent).toContain(
      "clawhub package validate <path-to-plugin> --openclaw-version 0.10.0",
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy validate commands" }));
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(
        [
          "clawhub package validate <path-to-plugin> --openclaw-version 0.9.0",
          "clawhub package validate <path-to-plugin> --openclaw-version 0.10.0",
        ].join("\n"),
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Copy fix instructions" }));

    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(
        expect.stringContaining(
          "clawhub package validate <path-to-plugin> --openclaw-version 0.9.0",
        ),
      );
      expect(writeTextMock).toHaveBeenCalledWith(
        expect.stringContaining(
          "clawhub package validate <path-to-plugin> --openclaw-version 0.10.0",
        ),
      );
    });
  });

  it("shows a publisher selector and loads org packages when switching publishers", async () => {
    const orgPublishers = [
      publishers[0],
      {
        publisher: {
          _id: "publishers:clawkit" as Id<"publishers">,
          handle: "clawkit",
          displayName: "ClawKit",
          kind: "org" as const,
        },
        role: "admin" as const,
      },
    ];
    const orgPackage = createPackage({
      _id: "packages:clawkit" as Id<"packages">,
      name: "@clawkit/clawkit-for-lovable",
      displayName: "ClawKit for Lovable",
      scanStatus: "clean",
    });

    mocks.usePaginatedQuery.mockReturnValue({
      results: [
        createSkill({
          moderationVerdict: undefined,
          isSuspicious: false,
          moderationFlags: [],
          latestVersion: {
            version: "1.0.0",
            createdAt: 1,
            llmStatus: "clean",
          },
        }),
      ],
      status: "Exhausted",
      loadMore: vi.fn(),
    });
    mocks.useQuery.mockImplementation((query: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query as never);
      if (name === "publishers:listMine") return orgPublishers;
      if (name === "dashboard:getDownloadMetrics") return downloadMetrics;
      if (
        typeof args === "object" &&
        args !== null &&
        "ownerPublisherId" in args &&
        (args as { ownerPublisherId?: string }).ownerPublisherId === "publishers:clawkit"
      ) {
        return [orgPackage];
      }
      return [];
    });

    const oldHandle = publishers[0].publisher.handle;
    mocks.readDaily.mockImplementation((args) =>
      args.handle === oldHandle
        ? Promise.resolve({
            ...args,
            nextCursor: null,
            items: [{ kind: "skill", artifact: "old-private-stat", days: [] }],
          })
        : new Promise(() => {}),
    );
    renderDashboard();
    const selector = await screen.findByLabelText("Dashboard publisher");
    fireEvent.change(screen.getByLabelText("Artifact kind"), { target: { value: "skill" } });
    fireEvent.change(screen.getByLabelText("Exact artifact"), { target: { value: "old-draft" } });
    expect(await screen.findByRole("article", { name: "old-private-stat" })).toBeTruthy();
    await waitFor(() =>
      expect(mocks.useQuery).toHaveBeenCalledWith(expect.anything(), {
        ownerPublisherId: "publishers:local",
        limit: 100,
      }),
    );
    expect(screen.getByText(/@clawkit/)).toBeTruthy();

    fireEvent.change(selector, { target: { value: "publishers:clawkit" } });
    expect(screen.queryByRole("article", { name: "old-private-stat" })).toBeNull();
    expect((screen.getByLabelText("Exact artifact") as HTMLInputElement).value).toBe("");
    expect(screen.getByText("Loading daily report…")).toBeTruthy();

    await waitFor(() =>
      expect(mocks.useQuery).toHaveBeenCalledWith(expect.anything(), {
        ownerPublisherId: "publishers:clawkit",
        limit: 100,
      }),
    );
    await waitFor(() =>
      expect(screen.getAllByText("ClawKit for Lovable").length).toBeGreaterThan(0),
    );
  });

  it("passes the selected publisher into skill publishing links", async () => {
    const orgPublishers = [
      publishers[0],
      {
        publisher: {
          _id: "publishers:clawkit" as Id<"publishers">,
          handle: "clawkit",
          displayName: "ClawKit",
          kind: "org" as const,
        },
        role: "admin" as const,
      },
    ];
    mocks.usePaginatedQuery.mockReturnValue({
      results: [
        createSkill({
          moderationVerdict: undefined,
          isSuspicious: false,
          moderationFlags: [],
          latestVersion: {
            version: "1.0.0",
            createdAt: 1,
            llmStatus: "clean",
          },
        }),
      ],
      status: "Exhausted",
      loadMore: vi.fn(),
    });
    mocks.useQuery.mockImplementation((query: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query as never);
      if (name === "publishers:listMine") return orgPublishers;
      if (name === "dashboard:getDownloadMetrics") return downloadMetrics;
      return [];
    });

    renderDashboard();

    fireEvent.change(await screen.findByLabelText("Dashboard publisher"), {
      target: { value: "publishers:clawkit" },
    });

    expect(
      (await screen.findByRole("link", { name: "Add skill or plugin" })).getAttribute("href"),
    ).toBe("/add?kind=skill&ownerHandle=clawkit");
  });

  it("renders a skeleton while auth state is loading", () => {
    mocks.useAuthStatus.mockReturnValue({
      isAuthenticated: false,
      isLoading: true,
      me: undefined,
    });
    mocks.useQuery.mockReturnValue(undefined);

    renderDashboard();

    expect(screen.queryByText("Sign in to access your dashboard.")).toBeNull();
    expect(screen.queryByText("Dashboard")).toBeNull();
    expect(document.querySelectorAll(".animate-pulse").length).toBeGreaterThan(0);
  });

  it("keeps scanner rerun actions out of the dashboard", () => {
    arrangeDashboard({ skills: [createSkill()], packages: [createPackage()] });

    renderDashboard();

    expect(screen.queryByRole("button", { name: /rescan/i })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /rescan/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /new version/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /new release/i })).toBeNull();
  });

  it("uses the canonical skill href when publisher selection is stale", () => {
    arrangeDashboard({
      skills: [createCatalogSkill()],
    });
    mocks.useAuthStatus.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      me: { ...me, handle: "Local Owner" },
    });
    mocks.useQuery.mockImplementation((query: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query as never);
      if (name === "dashboard:getDownloadMetrics") return downloadMetrics;
      if (name === "publishers:listMine")
        return [
          {
            publisher: {
              _id: "publishers:stale" as Id<"publishers">,
              handle: "Local Owner",
              displayName: "Local Owner",
              kind: "user" as const,
            },
            role: "owner" as const,
          },
        ];
      return [];
    });

    renderDashboard();

    expect(
      screen.getAllByRole("link", { name: /Local Flagged Skill/i })[0]?.getAttribute("href"),
    ).toBe("/local/local-flagged-skill");
  });

  it("exposes row actions inside the overflow menu", () => {
    arrangeDashboard({ packages: [createCatalogPackage()] });

    renderDashboard();

    expect(
      screen.getByRole("button", { name: "Open actions for Local Flagged Runtime Plugin" }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /delete plugin/i })).toBeNull();
  });

  it("does not render legacy table column titles or scanner prefixes", () => {
    arrangeDashboard({ skills: [createSkill()], packages: [createPackage()] });

    renderDashboard();

    expect(screen.queryByText("Summary")).toBeNull();
    expect(screen.queryByText("Status")).toBeNull();
    expect(screen.queryByText(/^VT:/)).toBeNull();
    expect(screen.queryByText(/^LLM:/)).toBeNull();
    expect(screen.queryByText(/^ClawScan:/)).toBeNull();
    expect(screen.queryByText(/^Static:/)).toBeNull();
  });
});
