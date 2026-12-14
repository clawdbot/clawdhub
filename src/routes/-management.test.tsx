/* @vitest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import type { ComponentProps, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Management, Route } from "./management";

const useQueryMock = vi.fn();
const usePaginatedQueryMock = vi.fn();
const useMutationMock = vi.fn();
const useActionMock = vi.fn();
const convexClientMock = { query: vi.fn(), watchQuery: vi.fn() };
const navigateMock = vi.fn();
const useBlockerMock = vi.fn();
const useAuthStatusMock = vi.fn();
const signInMock = vi.fn();
let searchState: Record<string, unknown> = {};
let historyIndex = 0;
let authUser: { _id: string; handle: string; role: "admin" | "moderator" | "user" } = {
  _id: "users:admin",
  handle: "admin",
  role: "admin",
};

function makeEmptyPublisherAbuseDashboard(overrides: Record<string, unknown> = {}) {
  return {
    latestRun: null,
    // The backend returns per-tab queues so one label cannot be hidden by
    // the capped combined list.
    pendingItems: [],
    pendingPotentialBanCandidateItems: [],
    pendingReviewItems: [],
    recentResolvedItems: [],
    ...overrides,
  };
}

function makePublisherAbuseItem({
  handle = "spammy-pub",
  id = "1",
  label = "potential_ban_candidate",
  ownerKey = "user:spammy",
  ownerRole = "user",
  ownerUserId = "users:spammy",
  openedByRun = null,
  rank = Number(id),
  scoreOverrides = {},
  scoreRunId = "publisherAbuseScoreRuns:1",
  status = "pending",
  zScore = 3.1,
} = {}) {
  const score = {
    _id: `publisherAbuseScores:${id}`,
    runId: scoreRunId,
    ownerKey,
    ownerPublisherId: undefined,
    ownerUserId,
    handleSnapshot: handle,
    modelVersion: "v1",
    label,
    rank,
    pressure: 9,
    logPressure: 2,
    zScore,
    publishedSkills: 120,
    totalInstalls: 12,
    totalStars: 1,
    totalDownloads: 30,
    installsPerSkill: 0.1,
    starsPerSkill: 0.01,
    downloadsPerSkill: 0.25,
    reasonCodes: ["extreme_volume_low_engagement", "low_installs_per_skill"],
    createdAt: 1716000000000,
    ...scoreOverrides,
  };
  const nomination = {
    _id: `publisherAbuseReviewNominations:${id}`,
    ownerKey,
    ownerPublisherId: undefined,
    ownerUserId,
    handleSnapshot: handle,
    latestScoreId: `publisherAbuseScores:${id}`,
    modelVersion: "v1",
    label,
    status,
    openedAt: 1,
    openedByRunId: "publisherAbuseScoreRuns:1",
    lastScoredAt: 1716000000000 + Number(id),
    reviewedByUserId: status === "pending" ? undefined : "users:moderator",
    reviewedAt: status === "pending" ? undefined : 1716000005000,
    notes: status === "pending" ? undefined : "already checked",
    updatedAt: 1,
  };
  return {
    nomination,
    latestScore: score,
    publisher: null,
    ownerUser: {
      _id: ownerUserId,
      handle: ownerUserId.split(":").at(-1) ?? "spammy",
      name: handle,
      displayName: null,
      role: ownerRole,
    },
    openedByRun,
  };
}

function makePublisherAbuseSignal(signalOverrides: Record<string, unknown> = {}) {
  return {
    signal: {
      _id: "publisherAbuseSignals:ratio",
      signalType: "high_install_download_ratio",
      ownerKey: "publisher:publishers:ratio-owner",
      ownerPublisherId: "publishers:ratio-owner",
      ownerUserId: "users:ratio-owner",
      handleSnapshot: "ratio-owner",
      skillId: "skills:ratio",
      skillSlug: "ratio-skill",
      skillDisplayName: "Ratio Skill",
      latestRunId: "publisherAbuseScoreRuns:temporal",
      firstSeenAt: 1715900000000,
      lastSeenAt: 1716000000000,
      seenCount: 2,
      recent7Downloads: 800,
      recent7Installs: 96,
      recent7InstallDownloadRatio: 0.12,
      recent30Downloads: 2_400,
      recent30Installs: 288,
      recent30InstallDownloadRatio: 0.12,
      allTimeDownloads: 10_000,
      allTimeInstalls: 1_200,
      allTimeInstallDownloadRatio: 0.12,
      temporalBenchmark: {
        scope: "all_active_skills",
        sampleSize: 1000,
        downloads30dAverage: 180,
        downloads30dMedian: 45,
        downloads30dP95: 900,
        downloads30dP99: 3000,
        spikeMultiplier7dP95: 4,
        spikeMultiplier7dP99: 12,
      },
      ...signalOverrides,
    },
    publisher: {
      _id: "publishers:ratio-owner",
      handle: "ratio-owner",
      displayName: null,
      kind: "user",
      linkedUserId: "users:ratio-owner",
    },
    ownerUser: {
      _id: "users:ratio-owner",
      handle: "ratio-owner",
      name: "Ratio Owner",
      displayName: null,
      role: "user",
    },
  };
}

function makeSignalActivityTrend() {
  const points = Array.from({ length: 30 }, (_, index) => ({
    day: 20_500 + index,
    value: index + 1,
  }));
  return {
    downloads: { range: "daily", days: 30, total: 465, points },
    installs: {
      range: "daily",
      days: 30,
      total: 30,
      points: points.map((point) => ({ ...point, value: point.value % 3 })),
    },
  };
}

function makeManagementUser(
  id: string,
  handle: string,
  role: "admin" | "moderator" | "user" = "user",
) {
  return {
    _id: id,
    _creationTime: 1,
    handle,
    name: handle,
    displayName: handle,
    role,
    createdAt: 1,
    updatedAt: 1,
  };
}

function makeSelectedSkill(owner = makeManagementUser("users:owner", "owner")) {
  return {
    skill: {
      _id: "skills:owned",
      _creationTime: 1,
      slug: "owned-skill",
      displayName: "Owned Skill",
      ownerUserId: owner._id,
      updatedAt: 1716000000000,
      badges: {},
      moderationFlags: [],
    },
    latestVersion: null,
    owner: {
      _id: `publishers:${owner.handle}`,
      _creationTime: 1,
      kind: "user",
      handle: owner.handle,
      displayName: owner.displayName,
      linkedUserId: owner._id,
    },
    overrideReviewer: null,
    auditLogs: [],
    canonical: null,
  };
}

function linkHref(to: string, search: unknown) {
  if (!search || typeof search !== "object") return to;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (typeof value === "string" && value.trim()) {
      params.set(key, value);
    }
  }
  const query = params.toString();
  return query ? `${to}?${query}` : to;
}

function validateManagementSearch(search: Record<string, unknown>) {
  return (
    Route as unknown as {
      validateSearch: (search: Record<string, unknown>) => Record<string, string | undefined>;
    }
  ).validateSearch(search);
}

vi.mock("convex/react", () => ({
  useConvex: () => convexClientMock,
  useAction: (...args: unknown[]) => useActionMock(...args),
  usePaginatedQuery: (...args: unknown[]) => usePaginatedQueryMock(...args),
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useMutation: (...args: unknown[]) => useMutationMock(...args),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (config: object) => ({
    ...config,
    useSearch: () => searchState,
  }),
  Link: ({
    "aria-current": current,
    children,
    onClick,
    search,
    to,
  }: {
    children: ReactNode;
    to: string;
    params?: Record<string, string>;
    search?: unknown;
  } & Pick<ComponentProps<"a">, "aria-current" | "onClick">) => (
    <a
      aria-current={current}
      href={linkHref(to, search)}
      onClick={(event) => {
        onClick?.(event);
        event.preventDefault();
      }}
    >
      {children}
    </a>
  ),
  useLocation: ({
    select,
  }: {
    select: (location: { searchStr: string; state: { __TSR_index: number } }) => unknown;
  }) =>
    select({
      searchStr: linkHref("/management", searchState).slice("/management".length),
      state: { __TSR_index: historyIndex },
    }),
  useNavigate: () => navigateMock,
  useBlocker: (...args: unknown[]) => useBlockerMock(...args),
}));

vi.mock("../lib/useAuthStatus", () => ({
  useAuthStatus: () => useAuthStatusMock(),
}));

vi.mock("@convex-dev/auth/react", () => ({
  useAuthActions: () => ({ signIn: signInMock }),
}));

describe("Management", () => {
  beforeEach(() => {
    useQueryMock.mockReset();
    usePaginatedQueryMock.mockReset();
    useMutationMock.mockReset();
    useActionMock.mockReset();
    navigateMock.mockReset();
    useBlockerMock.mockReset();
    useAuthStatusMock.mockReset().mockImplementation(() => ({
      me: authUser,
      isAuthenticated: true,
      isLoading: false,
    }));
    signInMock.mockReset().mockResolvedValue({ signingIn: true });
    searchState = {};
    historyIndex = 0;
    authUser = {
      _id: "users:admin",
      handle: "admin",
      role: "admin",
    };
    useMutationMock.mockReturnValue(vi.fn());
    useActionMock.mockReturnValue(vi.fn());
    usePaginatedQueryMock.mockReturnValue({
      results: [],
      status: "Exhausted",
      loadMore: vi.fn(),
    });
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return makeEmptyPublisherAbuseDashboard();
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });
  });

  it("offers GitHub sign-in with a return to the current management URL to signed-out visitors", () => {
    useAuthStatusMock.mockReturnValue({ me: null, isAuthenticated: false, isLoading: false });
    const previousUrl = window.location.href;
    window.history.replaceState(null, "", "/management?view=users");

    try {
      render(<Management />);

      expect(screen.getByRole("heading", { name: "Sign in to access management" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Sign in with GitHub" }));
      expect(signInMock).toHaveBeenCalledWith("github", { redirectTo: "/management?view=users" });
      expect(screen.queryByRole("navigation", { name: "Management sections" })).toBeNull();
    } finally {
      window.history.replaceState(null, "", previousUrl);
    }
  });

  it("offers signed-in non-staff users a way back without loading staff data", () => {
    authUser = { _id: "users:reader", handle: "reader", role: "user" };
    searchState = { view: "users", skill: "owned-skill", plugin: "owned-plugin" };

    render(<Management />);

    expect(screen.getByRole("heading", { name: "Management is for ClawHub staff" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to ClawHub" }).getAttribute("href")).toBe("/");
    expect(screen.queryByRole("button", { name: "Sign in with GitHub" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Management sections" })).toBeNull();
    expect(useQueryMock.mock.calls.every(([, args]) => args === "skip")).toBe(true);
    expect(usePaginatedQueryMock.mock.calls.every(([, args]) => args === "skip")).toBe(true);
  });

  it("renders the publisher abuse review dashboard for staff", () => {
    render(<Management />);

    expect(screen.getByRole("navigation", { name: "Management sections" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Publisher abuse review" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Users" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Users 0/ })).toBeNull();
  });

  it("shows an empty scan state after the abuse dashboard loads without a run", () => {
    render(<Management />);

    expect(screen.getByText("No scans yet")).toBeTruthy();
  });

  it("shows resolved publisher abuse nominations in a resolved tab", () => {
    const resolvedItem = makePublisherAbuseItem({
      handle: "cleared-pub",
      id: "9",
      label: "review",
      ownerKey: "user:cleared",
      ownerUserId: "users:cleared",
      status: "false_positive",
      zScore: 1.4,
    });
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return makeEmptyPublisherAbuseDashboard({ recentResolvedItems: [resolvedItem] });
      }
      if (name === "publisherAbuse:getReviewNominationDetail") {
        return { item: resolvedItem, scoreHistory: [] };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    expect(screen.queryByText("cleared-pub")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /Resolved/ }));
    fireEvent.click(screen.getByText("cleared-pub"));

    expect(screen.getByText("Resolution")).toBeTruthy();
    expect(screen.getByText("False positive")).toBeTruthy();
    expect(screen.getByText("already checked")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Mark reviewed" })).toBeNull();
  });

  it("does not mark unresolved resolved-tab rows as reachable", () => {
    const resolvedItem = makePublisherAbuseItem({
      handle: "recently-cleared",
      id: "11",
      label: "review",
      ownerKey: "user:recently-cleared",
      ownerUserId: "users:recently-cleared",
      status: "reviewed_no_action",
      zScore: 1.2,
    });
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return {
          latestRun: null,
          pendingItems: [],
          pendingPotentialBanCandidateItems: [],
          pendingReviewItems: [],
          recentResolvedItems: [resolvedItem],
          recentResolvedCount: 25,
          recentResolvedCountHasMore: true,
        };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    expect(screen.getByRole("tab", { name: /Resolved 1$/ })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /Resolved 25\+/ })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: /Resolved/ }));

    expect(screen.getByText("Showing 1 of 1 nominations")).toBeTruthy();
    expect(screen.queryByText("Showing 1 of 25+ nominations")).toBeNull();
  });

  it("announces a search miss in the recent resolved nominations without moving focus", () => {
    searchState = { view: "abuse", tab: "resolved" };
    const item = makePublisherAbuseItem({ handle: "recently-cleared", status: "false_positive" });
    usePaginatedQueryMock.mockImplementation((query, args) => ({
      results:
        getFunctionName(query) === "publisherAbuse:listReviewItemsPage" && args?.tab === "resolved"
          ? [item]
          : [],
      status: "Exhausted",
      loadMore: vi.fn(),
    }));

    render(<Management />);

    const queue = within(screen.getByRole("tabpanel", { name: /^Resolved/ }));
    const filter = queue.getByRole("searchbox", { name: "Filter nominations" });
    expect(queue.getByRole("button", { name: "Open details for recently-cleared" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Resolved 1" })).toBeTruthy();
    expect(queue.getByText("Showing 1 of 1 nominations")).toBeTruthy();
    const status = queue.getByRole("status");
    expect(status.textContent).toBe("");
    filter.focus();

    fireEvent.change(filter, { target: { value: "missing-publisher" } });

    expect(queue.getByRole("status")).toBe(status);
    expect(within(status).getByText("No matches in recent resolved nominations")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Resolved 1" })).toBeTruthy();
    expect(queue.getByText("Showing 0 of 1 nominations")).toBeTruthy();
    expect(queue.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(document.activeElement).toBe(filter);

    fireEvent.change(filter, { target: { value: "" } });

    expect(status.textContent).toBe("");
    expect(queue.getByRole("button", { name: "Open details for recently-cleared" })).toBeTruthy();
    expect(queue.getByText("Showing 1 of 1 nominations")).toBeTruthy();
  });

  it("shows only the active publisher abuse tab rows", () => {
    const potentialBanItem = makePublisherAbuseItem();
    const reviewItem = makePublisherAbuseItem({
      handle: "review-pub",
      id: "3",
      label: "review",
      ownerKey: "user:review",
      ownerUserId: "users:review",
      zScore: 1.8,
    });
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return {
          latestRun: null,
          pendingItems: [],
          pendingPotentialBanCandidateItems: [potentialBanItem],
          pendingReviewItems: [reviewItem],
          recentResolvedItems: [],
          signalCount: 1,
          signalCountHasMore: false,
        };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    expect(screen.getByText("Showing 1 of 1 nominations")).toBeTruthy();
    expect(screen.getByText("spammy-pub")).toBeTruthy();
    expect(screen.queryByText("review-pub")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: /On the brink/ }));

    expect(screen.getByText("Showing 1 of 1 nominations")).toBeTruthy();
    expect(screen.queryByText("spammy-pub")).toBeNull();
    expect(screen.getByText("review-pub")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /All flagged/ }));

    expect(screen.getByText("Showing 2 of 2 nominations")).toBeTruthy();
    expect(screen.getByText("spammy-pub")).toBeTruthy();
    expect(screen.getByText("review-pub")).toBeTruthy();
  });

  it("shows stored publisher abuse signals without querying nominations for the signals tab", () => {
    const signal = makePublisherAbuseSignal();
    const potentialBanItem = makePublisherAbuseItem();
    const reviewItem = makePublisherAbuseItem({
      handle: "review-pub",
      id: "3",
      label: "review",
      ownerKey: "user:review",
      ownerUserId: "users:review",
      zScore: 1.8,
    });
    const loadMoreSignals = vi.fn();
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return {
          latestRun: {
            status: "completed",
            scannedPublishers: 2,
            scoredPublishers: 2,
            potentialBanCandidateCount: 0,
            reviewCount: 0,
          },
          pendingItems: [],
          pendingPotentialBanCandidateItems: [potentialBanItem],
          pendingReviewItems: [reviewItem],
          recentResolvedItems: [],
          signalCount: 1,
          signalCountHasMore: false,
        };
      }
      if (name === "publisherAbuse:getSignalActivityTrend") {
        return makeSignalActivityTrend();
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });
    usePaginatedQueryMock.mockImplementation((query, args) => {
      const name = getFunctionName(query);
      if (name === "publisherAbuse:listSignalsPage") {
        return {
          results: args === "skip" ? [] : [signal],
          status: args === "skip" ? "LoadingFirstPage" : "Exhausted",
          loadMore: loadMoreSignals,
        };
      }
      return {
        results: [],
        status: args === "skip" ? "LoadingFirstPage" : "Exhausted",
        loadMore: vi.fn(),
      };
    });

    render(<Management />);

    expect(screen.queryByLabelText("Loading")).toBeNull();
    expect(screen.getByRole("tab", { name: /Signals 1/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /Signals/ }));

    expect(navigateMock).toHaveBeenCalledWith({
      to: "/management",
      search: {
        view: "abuse",
        tab: "signals",
        skill: undefined,
        plugin: undefined,
      },
    });
    expect(screen.queryByLabelText("Loading")).toBeNull();
    expect(screen.getByRole("tab", { name: /Potential ban 1/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /On the brink 1/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /All flagged 2/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Resolved 0/ })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Signal" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Subject" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Evidence" })).toBeTruthy();
    expect(screen.queryByRole("columnheader", { name: "Status" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Actions" })).toBeNull();
    expect(screen.getByText("High install/download ratio")).toBeTruthy();
    expect(screen.getByText("Ratio Skill")).toBeTruthy();
    expect(screen.getByText("@ratio-owner / ratio-skill")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open skill Ratio Skill" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Open publisher ratio-owner" })).toBeNull();
    expect(screen.getAllByText("12%")).toHaveLength(1);
    expect(screen.getByText("Showing 1 signals")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Signal status" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open details for Ratio Skill" }));
    expect(screen.getByRole("heading", { name: "Ratio Skill" })).toBeTruthy();
    const skillLink = screen.getByRole("link", { name: "Open skill Ratio Skill" });
    const publisherLink = screen.getByRole("link", { name: "Open publisher ratio-owner" });
    expect(skillLink.getAttribute("href")).toBe("/ratio-owner/skills/ratio-skill");
    expect(skillLink.getAttribute("target")).toBe("_blank");
    expect(publisherLink.getAttribute("href")).toBe("/ratio-owner");
    expect(publisherLink.getAttribute("target")).toBe("_blank");
    expect(screen.getByText("Install / download evidence")).toBeTruthy();
    expect(screen.getByText("96 installs / 800 downloads")).toBeTruthy();
    expect(screen.getByText("288 installs / 2,400 downloads")).toBeTruthy();
    expect(screen.getByText("1,200 installs / 10,000 downloads")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Daily downloads over the last 30 days" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Daily installs over the last 30 days" })).toBeTruthy();
    expect(screen.getByText("30-day activity")).toBeTruthy();
    expect(screen.getByText("Downloads")).toBeTruthy();
    expect(screen.getByText("Installs")).toBeTruthy();
    expect(
      screen.getByText(/Platform 30d downloads across all 1,000 active skills: P95 900, P99 3,000/),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Snooze/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Dismiss signal$/ })).toBeNull();
    expect(
      usePaginatedQueryMock.mock.calls.some(
        ([query, args]) =>
          getFunctionName(query) === "publisherAbuse:listReviewItemsPage" && args === "skip",
      ),
    ).toBe(true);
    expect(
      usePaginatedQueryMock.mock.calls.some(
        ([query, args]) =>
          getFunctionName(query) === "publisherAbuse:listSignalsPage" &&
          JSON.stringify(args) === JSON.stringify({}),
      ),
    ).toBe(true);
    expect(
      useQueryMock.mock.calls.some(
        ([query, args]) =>
          getFunctionName(query) === "publisherAbuse:getSignalActivityTrend" &&
          typeof args === "object" &&
          args !== null &&
          "signalId" in args &&
          args.signalId === "publisherAbuseSignals:ratio" &&
          "endDay" in args &&
          typeof args.endDay === "number",
      ),
    ).toBe(true);
  });

  it("shows the exact threshold evidence behind a download spike", () => {
    searchState = { view: "abuse", tab: "signals" };
    const signal = makePublisherAbuseSignal({
      signalType: "download_spike_flat_installs",
      skillDisplayName: "Spike Skill",
      recent7Downloads: 7_000,
      expected7Downloads: 500,
      excess7Downloads: 6_500,
      spikeMultiplier: 14,
      temporalBenchmark: {
        scope: "all_active_skills",
        sampleSize: 1_000,
        downloads30dAverage: 180,
        downloads30dMedian: 45,
        downloads30dP95: 900,
        downloads30dP99: 3_000,
        spikeMultiplier7dP95: 4,
        spikeMultiplier7dP99: 12,
        excess7DownloadsP95: 2_000,
        excess7DownloadsP99: 6_000,
      },
    });
    const sustainedSignal = makePublisherAbuseSignal({
      _id: "publisherAbuseSignals:sustained",
      signalType: "sustained_abnormal_download_days",
      skillDisplayName: "Sustained Skill",
      sustainedDaysAboveThreshold: 10,
      sustainedWindowDays: 14,
      sustainedDailyDownloadThreshold: 500,
      sustainedExpectedDailyDownloads: 20,
      sustainedWindowDownloads: 7_000,
      sustainedWindowInstalls: 2,
    });
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "publisherAbuse:listReviewDashboard") {
        return {
          latestRun: null,
          pendingPotentialBanCandidateItems: [],
          pendingReviewItems: [],
          recentResolvedItems: [],
          signalCount: 2,
          signalCountHasMore: false,
        };
      }
      if (name === "publisherAbuse:getSignalActivityTrend") return makeSignalActivityTrend();
      if (name === "users:list") return { items: [], total: 0 };
      return [];
    });
    usePaginatedQueryMock.mockImplementation((query, args) => ({
      results:
        getFunctionName(query) === "publisherAbuse:listSignalsPage" && args !== "skip"
          ? [signal, sustainedSignal]
          : [],
      status: args === "skip" ? "LoadingFirstPage" : "Exhausted",
      loadMore: vi.fn(),
    }));

    render(<Management />);
    fireEvent.click(screen.getByRole("button", { name: "Open details for Spike Skill" }));

    expect(screen.getByText("Why this crossed the spike threshold")).toBeTruthy();
    expect(screen.getByText("Expected downloads (7d)").nextSibling?.textContent).toBe("500");
    expect(screen.getByText("Actual downloads (7d)").nextSibling?.textContent).toBe("7,000");
    expect(screen.getByText("Excess downloads (7d)").nextSibling?.textContent).toBe("6,500");
    expect(screen.getByText("Increase over baseline").nextSibling?.textContent).toBe("14×");
    expect(screen.getByText("Platform P99 increase").nextSibling?.textContent).toBe("12×");
    expect(screen.getByText("Platform P99 excess").nextSibling?.textContent).toBe("6,000");

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Open details for Sustained Skill" }));
    expect(screen.getByText("Why this crossed the sustained threshold")).toBeTruthy();
    expect(screen.getByText("Unusual days").nextSibling?.textContent).toBe("10 of 14");
    expect(screen.getByText("Daily download threshold").nextSibling?.textContent).toBe("500");
  });

  it("opens the signals tab from the management search param", () => {
    searchState = { view: "abuse", tab: "signals" };
    const signal = makePublisherAbuseSignal();
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return {
          latestRun: null,
          pendingItems: [],
          pendingPotentialBanCandidateItems: [],
          pendingReviewItems: [],
          recentResolvedItems: [],
          signalCount: 1,
          signalCountHasMore: false,
        };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });
    usePaginatedQueryMock.mockImplementation((query, args) => ({
      results:
        getFunctionName(query) === "publisherAbuse:listSignalsPage" && args !== "skip"
          ? [signal]
          : [],
      status: args === "skip" ? "LoadingFirstPage" : "Exhausted",
      loadMore: vi.fn(),
    }));

    render(<Management />);

    expect(screen.getByRole("tab", { name: /Signals 1/ }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByText("High install/download ratio")).toBeTruthy();
    expect(
      usePaginatedQueryMock.mock.calls.some(
        ([query, args]) =>
          getFunctionName(query) === "publisherAbuse:listSignalsPage" &&
          JSON.stringify(args) === JSON.stringify({}),
      ),
    ).toBe(true);
  });

  it("updates publisher abuse tab badges when live counts decrease", () => {
    const firstItem = makePublisherAbuseItem({ id: "1", handle: "first-pub" });
    const secondItem = makePublisherAbuseItem({ id: "2", handle: "second-pub" });
    let potentialBanItems = [firstItem, secondItem];
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return {
          latestRun: {
            status: "completed",
            scannedPublishers: potentialBanItems.length,
            scoredPublishers: potentialBanItems.length,
            potentialBanCandidateCount: potentialBanItems.length,
            reviewCount: 0,
          },
          pendingItems: potentialBanItems,
          pendingPotentialBanCandidateItems: potentialBanItems,
          pendingReviewItems: [],
          recentResolvedItems: [],
          signalCount: 0,
          signalCountHasMore: false,
        };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });
    usePaginatedQueryMock.mockImplementation((query, args) => {
      if (getFunctionName(query) === "publisherAbuse:listReviewItemsPage" && args !== "skip") {
        return {
          results: potentialBanItems,
          status: "Exhausted",
          loadMore: vi.fn(),
        };
      }
      return {
        results: [],
        status: args === "skip" ? "LoadingFirstPage" : "Exhausted",
        loadMore: vi.fn(),
      };
    });

    const { rerender } = render(<Management />);

    expect(screen.getByRole("tab", { name: /Potential ban 2/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /All flagged 2/ })).toBeTruthy();
    expect(screen.getByText("Showing 2 of 2 nominations")).toBeTruthy();

    potentialBanItems = [firstItem];
    rerender(<Management />);

    expect(screen.getByRole("tab", { name: /Potential ban 1/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /All flagged 1/ })).toBeTruthy();
    expect(screen.getByText("Showing 1 of 1 nominations")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /Potential ban 2/ })).toBeNull();
  });

  it("keeps the signals badge on the raw total and loads more signal pages", () => {
    const signal = makePublisherAbuseSignal({
      signalType: "owner_synchronized_download_trends",
      portfolioEvidence: {
        skillCount: 3,
        publisherSkillCount: 4,
        catalogCoverage: 0.75,
        allPublisherSkills: false,
        correlationFloor: 0.98,
        peak7DownloadsMin: 1_000,
        peak7DownloadsMax: 1_100,
      },
    });
    const loadMoreSignals = vi.fn();
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return {
          latestRun: null,
          pendingItems: [],
          pendingPotentialBanCandidateItems: [],
          pendingReviewItems: [],
          recentResolvedItems: [],
          signalCount: 25,
          signalCountHasMore: true,
        };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });
    usePaginatedQueryMock.mockImplementation((query, args) => {
      const name = getFunctionName(query);
      if (name === "publisherAbuse:listSignalsPage") {
        return {
          results: args === "skip" ? [] : [signal],
          status: args === "skip" ? "LoadingFirstPage" : "CanLoadMore",
          loadMore: loadMoreSignals,
        };
      }
      return {
        results: [],
        status: args === "skip" ? "LoadingFirstPage" : "Exhausted",
        loadMore: vi.fn(),
      };
    });

    render(<Management />);

    expect(screen.getByRole("tab", { name: /Signals 25\+/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /Signals/ }));

    expect(screen.getByRole("tab", { name: /Signals 25\+/ })).toBeTruthy();
    expect(screen.getByText("Showing 1 of 1+ signals")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Open details for @ratio-owner portfolio" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Open details for @ratio-owner portfolio" }),
    );
    expect(
      screen.getByText(
        (_content, element) =>
          element?.tagName === "STRONG" &&
          element.textContent?.includes("3 of 4 skills") === true &&
          element.textContent.includes("75%"),
      ),
    ).toBeTruthy();
    expect(screen.getByText("At least 98% aligned")).toBeTruthy();
    expect(
      screen.getByText(/seven-day peaks range from 1,000 to 1,100 downloads per day/),
    ).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText("Search signal, skill, publisher, or user"), {
      target: { value: "does-not-match" },
    });

    expect(screen.getByRole("tab", { name: /Signals 25\+/ })).toBeTruthy();
    expect(screen.getByText("No matching signals")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(loadMoreSignals).toHaveBeenCalledWith(25);
  });

  it("keeps nomination tab badges accurate while the signals tab is active", () => {
    searchState = { view: "abuse", tab: "signals" };
    const signal = makePublisherAbuseSignal();
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return {
          latestRun: {
            status: "completed",
            scannedPublishers: 10,
            scoredPublishers: 10,
            potentialBanCandidateCount: 99,
            reviewCount: 12,
          },
          pendingItems: [],
          pendingPotentialBanCandidateItems: [],
          pendingReviewItems: [],
          recentResolvedItems: [],
          pendingPotentialBanCandidateCount: 13,
          pendingReviewCount: 0,
          pendingCount: 13,
          recentResolvedCount: 0,
          signalCount: 8,
          signalCountHasMore: false,
        };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });
    usePaginatedQueryMock.mockImplementation((query, args) => {
      const name = getFunctionName(query);
      if (name === "publisherAbuse:listSignalsPage") {
        return {
          results: args === "skip" ? [] : [signal],
          status: args === "skip" ? "LoadingFirstPage" : "Exhausted",
          loadMore: vi.fn(),
        };
      }
      return {
        results: [],
        status: args === "skip" ? "LoadingFirstPage" : "Exhausted",
        loadMore: vi.fn(),
      };
    });

    render(<Management />);

    expect(screen.getByRole("tab", { name: /Potential ban 13/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /All flagged 13/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Signals 8/ })).toBeTruthy();
  });

  it("marks bounded nomination badge counts as approximate", () => {
    searchState = { view: "abuse", tab: "potential_ban_candidate" };
    const item = makePublisherAbuseItem({
      ownerKey: "user:bounded",
      handle: "bounded",
      zScore: 3.8,
    });
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return {
          latestRun: {
            status: "completed",
            scannedPublishers: 30,
            scoredPublishers: 30,
            potentialBanCandidateCount: 30,
            reviewCount: 0,
          },
          pendingItems: [],
          pendingPotentialBanCandidateItems: [],
          pendingReviewItems: [],
          recentResolvedItems: [],
          pendingPotentialBanCandidateCount: 25,
          pendingReviewCount: 0,
          pendingCount: 25,
          recentResolvedCount: 0,
          pendingPotentialBanCandidateCountHasMore: true,
          pendingReviewCountHasMore: false,
          pendingCountHasMore: true,
          recentResolvedCountHasMore: false,
          signalCount: 0,
          signalCountHasMore: false,
        };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });
    usePaginatedQueryMock.mockImplementation((query, args) => {
      const name = getFunctionName(query);
      if (name === "publisherAbuse:listReviewItemsPage") {
        return {
          results: args === "skip" ? [] : [item],
          status: args === "skip" ? "LoadingFirstPage" : "Exhausted",
          loadMore: vi.fn(),
        };
      }
      return {
        results: [],
        status: args === "skip" ? "LoadingFirstPage" : "Exhausted",
        loadMore: vi.fn(),
      };
    });

    render(<Management />);

    expect(screen.getByRole("tab", { name: /Potential ban 25\+/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /All flagged 25\+/ })).toBeTruthy();
    expect(screen.getByText("Showing 1 of 25+ nominations")).toBeTruthy();
  });

  it("shows table skeleton rows while the active publisher abuse page is loading", () => {
    usePaginatedQueryMock.mockImplementation((query, args) => ({
      results: [],
      status:
        getFunctionName(query) === "publisherAbuse:listReviewItemsPage" && args !== "skip"
          ? "LoadingFirstPage"
          : "Exhausted",
      loadMore: vi.fn(),
    }));

    render(<Management />);

    expect(
      screen.getByRole("status", { name: "Loading publisher abuse nominations" }),
    ).toBeTruthy();
    expect(screen.queryByText("Loading publisher abuse nominations…")).toBeNull();
  });

  it("shows the empty Potential ban queue without a horizontally scrolling table", () => {
    render(<Management />);

    const panel = within(screen.getByRole("tabpanel", { name: /Potential ban/ }));
    expect(panel.getByText("Queue clear")).toBeTruthy();
    expect(panel.getByText("No publishers in this view from the latest scoring run.")).toBeTruthy();
    expect(panel.getByText("Showing 0 of 0 nominations")).toBeTruthy();
    expect(panel.queryByRole("table")).toBeNull();
  });

  it("uses Signal-first loading placeholders on the Signals tab", () => {
    searchState = { view: "abuse", tab: "signals" };
    usePaginatedQueryMock.mockImplementation((query, args) => ({
      results: [],
      status:
        getFunctionName(query) === "publisherAbuse:listSignalsPage" && args !== "skip"
          ? "LoadingFirstPage"
          : "Exhausted",
      loadMore: vi.fn(),
    }));

    render(<Management />);

    const loadingStatus = screen.getByRole("status", {
      name: "Loading publisher abuse signals",
    });
    const loadingRow = loadingStatus.closest("tr");
    expect(loadingRow?.querySelectorAll("td")).toHaveLength(4);
    expect(
      loadingStatus.parentElement?.querySelector(".pa-table-skeleton-bar")?.getAttribute("style"),
    ).toBe("width: 148px;");
  });

  it("starts a manual publisher abuse scan without exposing force-new", async () => {
    const startScan = vi.fn(async () => ({
      ok: true,
      runId: "publisherAbuseScoreRuns:manual",
      pages: 1,
      isDone: false,
    }));
    useActionMock.mockImplementation((action) =>
      getFunctionName(action) === "publisherAbuse:startPublisherAbuseScoreRun"
        ? startScan
        : vi.fn(),
    );

    render(<Management />);

    fireEvent.click(screen.getByRole("button", { name: "Run new scan" }));
    fireEvent.click(screen.getByRole("button", { name: "Run scan" }));

    await waitFor(() => {
      expect(startScan).toHaveBeenCalledWith({});
    });
  });

  it("runs every signal check from the Signals tab rescan control", async () => {
    searchState = { view: "abuse", tab: "signals" };
    const startScoreScan = vi.fn();
    const startSignalScan = vi.fn(async () => ({
      ok: true,
      runId: "publisherAbuseScoreRuns:signals",
      completed: false,
      phase: "collecting",
    }));
    useActionMock.mockImplementation((action) => {
      const name = getFunctionName(action);
      if (name === "publisherAbuse:startPublisherAbuseScoreRun") return startScoreScan;
      if (name === "publisherAbuseTemporalScan:startPublisherAbuseSignalScan") {
        return startSignalScan;
      }
      return vi.fn();
    });

    render(<Management />);

    fireEvent.click(screen.getByRole("button", { name: "Rescan signals" }));
    fireEvent.click(screen.getByRole("button", { name: "Run signal scan" }));

    await waitFor(() => {
      expect(startSignalScan).toHaveBeenCalledWith({});
    });
    expect(startScoreScan).not.toHaveBeenCalled();
  });

  it("cancels a running signal scan from the Signals tab after confirmation", async () => {
    searchState = { view: "abuse", tab: "signals" };
    let scanStatus: "running" | "failed" = "running";
    let canceledAt: number | undefined;
    const cancelScan = vi.fn(async () => {
      scanStatus = "failed";
      canceledAt = 1_700_000_000_000;
      return { ok: true, canceled: true, runId: "publisherAbuseScoreRuns:running" };
    });
    useMutationMock.mockImplementation((mutation) =>
      getFunctionName(mutation) === "publisherAbuseTemporalScan:cancelPublisherAbuseSignalScan"
        ? cancelScan
        : vi.fn(),
    );
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return {
          latestRun: null,
          latestSignalRunIsCurrentModel: true,
          latestSignalRun: {
            _id: "publisherAbuseScoreRuns:running",
            status: scanStatus,
            canceledAt,
            temporalPipelineKind: "signals",
            temporalPipelinePhase: "classifying",
            scannedPublishers: 3,
            temporalSampleSize: 3,
            transientErrorCount: 0,
          },
          pendingItems: [],
          pendingPotentialBanCandidateItems: [],
          pendingReviewItems: [],
          recentResolvedItems: [],
          signalCount: 0,
          signalCountHasMore: false,
        };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    const { rerender } = render(<Management />);

    expect(screen.getByRole("button", { name: "Scanning signals" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel scan" }));
    expect(cancelScan).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel scan now" }));

    await waitFor(() => {
      expect(cancelScan).toHaveBeenCalledWith({ runId: "publisherAbuseScoreRuns:running" });
    });
    rerender(<Management />);
    expect(screen.getByText("Canceled")).toBeTruthy();
  });

  it("lets staff replace an outdated running signal scan", () => {
    searchState = { view: "abuse", tab: "signals" };
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return {
          latestRun: null,
          latestSignalRunIsCurrentModel: false,
          latestSignalRun: {
            _id: "publisherAbuseScoreRuns:outdated",
            status: "running",
            temporalPipelinePhase: "classifying",
            temporalSampleSize: 60_600,
            transientErrorCount: 1,
            lastTransientError: "Old worker stopped.",
          },
          pendingItems: [],
          pendingPotentialBanCandidateItems: [],
          pendingReviewItems: [],
          recentResolvedItems: [],
          signalCount: 0,
          signalCountHasMore: false,
        };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    expect(screen.getByText("Outdated")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rescan signals" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(screen.queryByRole("button", { name: "Cancel scan" })).toBeNull();
    expect(screen.queryByText(/Retrying after/)).toBeNull();
  });

  it("shows a focused signal scan summary without unrelated scoring or auto-ban controls", () => {
    searchState = { view: "abuse", tab: "signals" };
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return {
          latestRun: null,
          latestSignalRun: {
            status: "completed",
            scannedPublishers: 0,
            scoredPublishers: 0,
            temporalSampleSize: 70_679,
          },
          pendingItems: [],
          pendingPotentialBanCandidateItems: [],
          pendingReviewItems: [],
          recentResolvedItems: [],
        };
      }
      if (name === "publisherAbuse:getAutobanSetting") return { enabled: false };
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    expect(screen.getByText("Latest signal scan")).toBeTruthy();
    expect(screen.getByText("70,679 skills checked")).toBeTruthy();
    expect(screen.queryByText("Scored")).toBeNull();
    expect(screen.queryByText("Auto-ban is off")).toBeNull();
    expect(screen.queryByLabelText("Publisher abuse auto-ban")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel scan" })).toBeNull();
  });

  it("shows the terminal signal scan error after five failed attempts", () => {
    searchState = { view: "abuse", tab: "signals" };
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return {
          latestRun: null,
          latestSignalRun: {
            status: "failed",
            scannedPublishers: 120,
            scoredPublishers: 0,
            transientErrorCount: 5,
            errorMessage: "Query exceeded the document read limit.",
          },
          pendingItems: [],
          pendingPotentialBanCandidateItems: [],
          pendingReviewItems: [],
          recentResolvedItems: [],
        };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    expect(screen.getByText("Stopped after 5 failed attempts")).toBeTruthy();
    expect(screen.getByText("Query exceeded the document read limit.")).toBeTruthy();
  });

  it("shows retry progress for the current running signal scan", () => {
    searchState = { view: "abuse", tab: "signals" };
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return {
          latestRun: null,
          latestSignalRunIsCurrentModel: true,
          latestSignalRun: {
            status: "running",
            scannedPublishers: 120,
            scoredPublishers: 12,
            transientErrorCount: 1,
            lastTransientError: "Temporary timeout.",
          },
          pendingItems: [],
          pendingPotentialBanCandidateItems: [],
          pendingReviewItems: [],
          recentResolvedItems: [],
        };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    expect(screen.getByText("Retrying after 1 of 5 failed attempts")).toBeTruthy();
  });

  it("shows the number of skills processed by a running signal scan", () => {
    searchState = { view: "abuse", tab: "signals" };
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return {
          latestRun: null,
          latestSignalRunIsCurrentModel: true,
          latestSignalRun: {
            status: "running",
            scannedPublishers: 0,
            scoredPublishers: 0,
            temporalSampleSize: 4_600,
            transientErrorCount: 0,
          },
          pendingItems: [],
          pendingPotentialBanCandidateItems: [],
          pendingReviewItems: [],
          recentResolvedItems: [],
        };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    expect(screen.getByText("4,600 skills checked")).toBeTruthy();
    const scanningButton = screen.getByRole("button", { name: "Scanning signals" });
    expect(scanningButton.textContent).toContain("Scanning…");
    expect(scanningButton.hasAttribute("disabled")).toBe(true);
  });

  it("shows users as a separate management view", () => {
    searchState = { view: "users" };

    render(<Management />);

    expect(screen.getByRole("heading", { name: "Users" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Publisher abuse review" })).toBeNull();
    expect(
      useQueryMock.mock.calls.find(
        ([query]) => getFunctionName(query) === "publisherAbuse:listReviewDashboard",
      )?.[1],
    ).toBe("skip");
  });

  it.each(["Escape", "Cancel"])(
    "restores the exact Users ban launcher after unfocused activation and %s",
    async (dismissal) => {
      searchState = { view: "users" };
      const staff = makeManagementUser("users:member", "member");
      const banUser = vi.fn();
      useQueryMock.mockImplementation((query, args) => {
        if (args === "skip") return undefined;
        if (getFunctionName(query) === "users:list") return { items: [staff], total: 1 };
        return undefined;
      });
      useMutationMock.mockImplementation((mutation) =>
        getFunctionName(mutation) === "users:banUser" ? banUser : vi.fn(),
      );

      render(<Management />);

      const launcher = screen.getByRole("button", { name: /^Ban user/ });
      const search = screen.getByRole("searchbox");
      search.focus();
      expect(document.activeElement).toBe(search);
      // fireEvent.click activates the button without first moving DOM focus to it.
      fireEvent.click(launcher);
      const dialog = screen.getByRole("dialog", { name: "Ban @member?" });
      if (dismissal === "Escape") fireEvent.keyDown(dialog, { key: "Escape" });
      else fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

      await waitFor(() => expect(document.activeElement).toBe(launcher));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(banUser).not.toHaveBeenCalled();
    },
  );

  it("shows users while unrelated management queues are still loading", () => {
    searchState = { view: "users" };
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    expect(screen.getByRole("heading", { name: "Users" })).toBeTruthy();
    expect(screen.queryByText("Loading management console…")).toBeNull();
  });

  it("labels the Users filter and announces only settled results without moving focus", () => {
    searchState = { view: "users" };
    const alice = { _id: "users:alice", _creationTime: 1, handle: "alice", role: "user" };
    const bob = { _id: "users:bob", _creationTime: 2, handle: "bob", role: "user" };
    const results = new Map<string | undefined, { items: (typeof alice)[]; total: number }>();
    useQueryMock.mockImplementation((query, args) => {
      if (args !== "skip" && getFunctionName(query) === "users:list") {
        return results.get(args.search);
      }
      return undefined;
    });
    vi.useFakeTimers();
    try {
      const finishDebounce = () => {
        act(() => {
          vi.advanceTimersByTime(250);
        });
      };
      const finishAnnouncement = () => {
        act(() => {
          vi.advanceTimersByTime(100);
        });
      };
      const { rerender } = render(<Management />);
      const filter = screen.getByRole("searchbox", { name: "Filter users" });
      expect(screen.getByLabelText("Filter users", { selector: "input" })).toBe(filter);
      const description = screen.getByText(/enter an exact handle for older accounts/);
      expect(filter.getAttribute("aria-describedby")).toBe(description.id);
      const emptyHint = "Try an exact handle to find an older account.";
      const status = screen.getByRole("status");
      expect(status.textContent).toBe("");
      expect(screen.getByText("Loading users…")).toBeTruthy();

      results.set(undefined, { items: [alice, bob], total: 2 });
      rerender(<Management />);
      finishAnnouncement();
      expect(status.textContent).toBe("Showing 2 recent users");
      filter.focus();
      fireEvent.change(filter, { target: { value: "alice" } });
      expect(status.textContent).toBe("");
      expect(screen.getByText("Updating users…")).toBeTruthy();
      expect(screen.getByText("@bob")).toBeTruthy();
      finishDebounce();
      expect(status.textContent).toBe("");
      expect(screen.getByText("@bob")).toBeTruthy();
      expect(screen.queryByText(emptyHint)).toBeNull();

      results.set("alice", { items: [alice], total: 1 });
      rerender(<Management />);
      finishAnnouncement();
      expect(status.textContent).toBe("1 match found");
      expect(screen.queryByText("@bob")).toBeNull();
      expect(document.activeElement).toBe(filter);

      results.set("bob", { items: [bob], total: 1 });
      fireEvent.change(filter, { target: { value: "bob" } });
      expect(status.textContent).toBe("");
      finishDebounce();
      finishAnnouncement();
      expect(screen.getByRole("status")).toBe(status);
      expect(status.textContent).toBe("1 match found");
      expect(screen.getByText("@bob")).toBeTruthy();
      expect(screen.queryByText("@alice")).toBeNull();
      expect(document.activeElement).toBe(filter);

      results.set("missing", { items: [], total: 0 });
      fireEvent.change(filter, { target: { value: "missing" } });
      expect(status.textContent).toBe("");
      expect(screen.queryByText(emptyHint)).toBeNull();
      finishDebounce();
      finishAnnouncement();
      expect(status.textContent).toBe("No matches found");
      expect(screen.getByText(emptyHint)).toBeTruthy();

      fireEvent.change(filter, { target: { value: "" } });
      expect(status.textContent).toBe("");
      expect(screen.queryByText(emptyHint)).toBeNull();
      finishDebounce();
      finishAnnouncement();
      expect(screen.getByRole("status")).toBe(status);
      expect(status.textContent).toBe("Showing 2 recent users");
      expect(screen.getByText("@bob")).toBeTruthy();
      expect(document.activeElement).toBe(filter);
    } finally {
      vi.useRealTimers();
    }
  });

  it("routes sidebar links to separate management views", () => {
    render(<Management />);

    expect(screen.getByRole("link", { name: "Publisher abuse" }).getAttribute("href")).toBe(
      "/management?view=abuse",
    );
    expect(screen.getByRole("link", { name: "Content reports" }).getAttribute("href")).toBe(
      "/management?view=reports",
    );
    expect(screen.getByRole("link", { name: "Duplicate candidates" }).getAttribute("href")).toBe(
      "/management?view=duplicates",
    );
    expect(screen.getByRole("link", { name: "Recent pushes" }).getAttribute("href")).toBe(
      "/management?view=recent",
    );
    expect(screen.getByRole("link", { name: "Users" }).getAttribute("href")).toBe(
      "/management?view=users",
    );
  });

  it.each([
    ["downloads", "Template downloads"],
    ["search-insights", "Search intelligence"],
    ["overview", "Overview"],
    ["abuse", "Publisher abuse"],
    ["reports", "Content reports"],
    ["users", "Users"],
    ["publishers", "Publishers"],
    ["skills", "Skills"],
    ["plugins", "Plugins"],
    ["promotions", "Promotions"],
    ["duplicates", "Duplicate candidates"],
    ["recent", "Recent pushes"],
    ["audit", "Audit log"],
    ["system", "System"],
    ["settings", "Settings"],
  ])("preserves the %s URL and breadcrumb label", async (view, label) => {
    if (view === "downloads") {
      // The Template summary and the install sources section each start one read.
      convexClientMock.watchQuery
        .mockReturnValueOnce({ onUpdate: () => () => {} })
        .mockReturnValueOnce({ onUpdate: () => () => {} });
    }
    if (view === "search-insights") {
      useMutationMock.mockReturnValue(
        vi.fn().mockResolvedValue({ reportId: "report:1", status: "pending" }),
      );
    }
    const url = new URL(`/management?view=${view}`, "https://example.invalid");
    searchState = validateManagementSearch(Object.fromEntries(url.searchParams));
    expect(searchState).toEqual({ view });

    const { container } = render(<Management />);

    if (view === "downloads") {
      expect(
        convexClientMock.watchQuery.mock.calls.map(([query]) => getFunctionName(query)).sort(),
      ).toEqual(["downloadAnalytics:getInstallSourceSummary", "downloadAnalytics:getSummary"]);
    }
    await waitFor(() =>
      expect(container.querySelector(".management-breadcrumb strong")?.textContent).toBe(label),
    );
    const link = container.querySelector(`a[href="/management?view=${view}"]`);
    if (link) expect(link.querySelector("span")?.textContent).toBe(label);
    if (view === "search-insights") {
      expect(useBlockerMock).toHaveBeenCalledWith(
        expect.objectContaining({
          enableBeforeUnload: false,
          shouldBlockFn: expect.any(Function),
        }),
      );
    }
  });

  it.each(["constructor", "__proto__", "toString", "Skills", " skills", "skills ", "missing", ""])(
    "omits the unsupported view %j from validated search",
    (view) => {
      const url = new URL("/management", "https://example.invalid");
      url.searchParams.set("view", view);
      expect(validateManagementSearch(Object.fromEntries(url.searchParams))).toEqual({});
    },
  );

  it.each([undefined, null, 1, {}, ["skills"]])("rejects a non-string view %j", (view) => {
    expect(validateManagementSearch({ view })).toEqual({});
  });

  it.each(
    [
      "constructor",
      "__proto__",
      "toString",
      "Skills",
      " skills",
      "skills ",
      "missing",
      "",
      undefined,
      null,
      1,
      {},
      ["skills"],
    ].map((view) => [view]),
  )("shows the default view when raw search retains %j", (view) => {
    const rawSearch = { view };
    searchState = { ...rawSearch, ...validateManagementSearch(rawSearch) };

    const { container } = render(<Management />);

    expect(container.querySelector(".management-breadcrumb strong")?.textContent).toBe(
      "Publisher abuse",
    );
    expect(screen.getByRole("heading", { name: "Publisher abuse review" })).toBeTruthy();
  });

  it.each([
    [{ view: "reports", skill: "owned-skill", plugin: "example-plugin" }, "Skills"],
    [{ skill: " owned-skill " }, "Skills"],
    [{ view: "reports", plugin: "example-plugin" }, "Plugins"],
    [{ view: "reports", skill: " ", plugin: "example-plugin" }, "Plugins"],
    [{ view: "reports", skill: " ", plugin: " " }, "Content reports"],
    [{ view: "constructor", skill: "owned-skill", plugin: "example-plugin" }, "Skills"],
    [{ view: "constructor", plugin: "example-plugin" }, "Plugins"],
  ])("preserves selected item precedence for %j", (search, label) => {
    searchState = { ...search, ...validateManagementSearch(search) };

    const { container } = render(<Management />);

    expect(container.querySelector(".management-breadcrumb strong")?.textContent).toBe(label);
  });

  it.each(["admin", "moderator"] as const)("keeps %s navigation order and groups", (role) => {
    authUser = { ...authUser, role };
    render(<Management />);
    const nav = screen.getByRole("navigation", { name: "Management sections" });
    fireEvent.click(
      within(nav).getByRole("button", { name: "Management section Publisher abuse" }),
    );
    const expectedViews = ["abuse", "reports", "duplicates", "recent"];
    if (role === "admin") expectedViews.push("downloads");
    expectedViews.push("search-insights");
    if (role === "admin") expectedViews.push("users");
    expectedViews.push("skills", "plugins");
    if (role === "admin") expectedViews.push("promotions");
    expect(Array.from(nav.querySelectorAll("a"), (link) => link.getAttribute("href"))).toEqual(
      expectedViews.map((view) => `/management?view=${view}`),
    );
    expect(
      Array.from(
        nav.querySelectorAll(".management-sidebar-section-title"),
        (group) => group.textContent,
      ),
    ).toEqual(["Review", "Queues", "Staff tools"]);
  });

  it("uses the resolved deep-link section and restores focus when the picker closes", () => {
    searchState = { view: "reports", plugin: "example-plugin" };
    render(<Management />);
    const nav = within(screen.getByRole("navigation", { name: "Management sections" }));
    const picker = nav.getByRole("button", { name: "Management section Plugins" });
    const plugins = nav.getByRole("link", { name: "Plugins" });
    const reports = nav.getByRole("link", { name: "Content reports" });

    expect(picker.getAttribute("aria-expanded")).toBe("false");
    expect(
      document.getElementById(picker.getAttribute("aria-controls") ?? "")?.contains(plugins),
    ).toBe(true);
    expect(plugins.getAttribute("aria-current")).toBe("page");
    expect(reports.hasAttribute("aria-current")).toBe(false);
    expect(reports.getAttribute("href")).toBe("/management?view=reports");

    fireEvent.click(picker);
    expect(picker.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(reports, { ctrlKey: true });
    expect(picker.getAttribute("aria-expanded")).toBe("true");
    reports.focus();
    fireEvent.keyDown(reports, { key: "Escape" });
    expect(picker.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(picker);

    fireEvent.click(picker);
    plugins.focus();
    fireEvent.click(plugins);
    expect(picker.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(picker);
  });

  it.each([undefined, 0, 2])("keeps queue badge visibility for count %j", (count) => {
    const originalQuery = useQueryMock.getMockImplementation();
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "publisherAbuse:listReviewDashboard") {
        return count === undefined
          ? undefined
          : makeEmptyPublisherAbuseDashboard({
              pendingPotentialBanCandidateItems: Array.from({ length: count }, (_, index) =>
                makePublisherAbuseItem({ id: String(index + 1) }),
              ),
            });
      }
      if (
        [
          "skills:listReportedSkills",
          "skills:listDuplicateCandidates",
          "skills:listRecentVersions",
        ].includes(name)
      ) {
        return count === undefined ? undefined : Array.from({ length: count }, () => ({}));
      }
      return originalQuery?.(query, args);
    });
    render(<Management />);
    const nav = screen.getByRole("navigation", { name: "Management sections" });
    for (const view of ["abuse", "reports", "duplicates", "recent"]) {
      expect(nav.querySelector(`a[href="/management?view=${view}"] small`)?.textContent).toBe(
        count ? String(count) : undefined,
      );
    }
  });

  it("links admins to Template download analytics", () => {
    render(<Management />);
    expect(screen.getByRole("link", { name: "Template downloads" }).getAttribute("href")).toBe(
      "/management?view=downloads",
    );
  });

  it("rejects a moderator opening the downloads view directly", () => {
    authUser = { _id: "users:moderator", handle: "moderator", role: "moderator" };
    searchState = { view: "downloads" };
    render(<Management />);
    expect(screen.queryByRole("link", { name: "Template downloads" })).toBeNull();
    expect(screen.getByText("Admin access is required to view download analytics.")).toBeTruthy();
  });

  it("does not expose the users sidebar link to moderators", () => {
    authUser = {
      _id: "users:moderator",
      handle: "moderator",
      role: "moderator",
    };

    render(<Management />);

    expect(screen.queryByRole("link", { name: /Users/ })).toBeNull();
  });

  it("shows recent pushes as a separate management view", () => {
    searchState = { view: "recent" };

    render(<Management />);

    expect(screen.getByRole("heading", { name: "Recent pushes" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Publisher abuse review" })).toBeNull();
  });

  it("shows duplicate candidates as a separate management view", () => {
    searchState = { view: "duplicates" };

    render(<Management />);

    expect(screen.getByRole("heading", { name: "Duplicate candidates" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Publisher abuse review" })).toBeNull();
  });

  it("lets admins toggle publisher abuse autobans from the abuse view", async () => {
    searchState = { view: "abuse" };
    const setAutobanEnabled = vi.fn(async () => ({
      enabled: false,
      updatedAt: 1716000000000,
      updatedByUserId: "users:admin",
    }));
    useMutationMock.mockImplementation((mutation) =>
      getFunctionName(mutation) === "publisherAbuse:setPublisherAbuseAutobanEnabled"
        ? setAutobanEnabled
        : vi.fn(),
    );
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return makeEmptyPublisherAbuseDashboard();
      }
      if (name === "publisherAbuse:getPublisherAbuseAutobanSetting") {
        return {
          enabled: true,
          updatedAt: 1715000000000,
          updatedByUserId: "users:admin",
        };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    expect(screen.getByRole("heading", { name: "Publisher abuse review" })).toBeTruthy();
    expect(screen.getByText("Auto-ban is on")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Turn off auto-ban" }));
    fireEvent.click(screen.getByRole("button", { name: "Turn off auto-ban now" }));

    await waitFor(() => {
      expect(setAutobanEnabled).toHaveBeenCalledWith({ enabled: false });
    });
  });

  it("does not let moderators toggle publisher abuse autobans", () => {
    searchState = { view: "abuse" };
    authUser = {
      _id: "users:moderator",
      handle: "moderator",
      role: "moderator",
    };
    const setAutobanEnabled = vi.fn(async () => ({
      enabled: false,
      updatedAt: 1716000000000,
      updatedByUserId: "users:moderator",
    }));
    useMutationMock.mockImplementation((mutation) =>
      getFunctionName(mutation) === "publisherAbuse:setPublisherAbuseAutobanEnabled"
        ? setAutobanEnabled
        : vi.fn(),
    );
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return makeEmptyPublisherAbuseDashboard();
      }
      if (name === "publisherAbuse:getPublisherAbuseAutobanSetting") {
        return {
          enabled: true,
          updatedAt: 1715000000000,
          updatedByUserId: "users:admin",
        };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    expect(screen.getByText("Auto-ban is on")).toBeTruthy();
    const button = screen.getByRole("button", { name: "Admins only" });
    expect(button).toHaveProperty("disabled", true);
    fireEvent.click(button);
    expect(setAutobanEnabled).not.toHaveBeenCalled();
  });

  it.each([false, true])("labels the plugin curation action for featured=%s", (featured) => {
    searchState = { view: "plugins", plugin: "example-plugin" };
    const setBatch = vi.fn().mockResolvedValue(undefined);
    useMutationMock.mockImplementation((ref) =>
      getFunctionName(ref) === "packages:setBatch" ? setBatch : vi.fn(),
    );
    useQueryMock.mockImplementation((ref, args) =>
      args !== "skip" && getFunctionName(ref) === "packages:getByNameForStaff"
        ? {
            package: {
              _id: "packages:example",
              name: "example-plugin",
              displayName: "Example",
              family: "code-plugin",
              channel: "community",
              updatedAt: 1,
            },
            owner: { handle: "composio", kind: "org", official: true },
            highlighted: featured ? { at: 1 } : null,
          }
        : undefined,
    );
    render(<Management />);
    expect(screen.getByText(featured ? /^Featured \d/ : "Not featured")).toBeTruthy();
    expect(screen.getByText("Official", { exact: true })).toBeTruthy();
    expect(screen.getByText("community", { exact: true })).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: `${featured ? "Unfeature" : "Feature"} example-plugin` }),
    );
    expect(setBatch).toHaveBeenCalledWith({
      packageId: "packages:example",
      batch: featured ? undefined : "highlighted",
    });
  });

  it.each([
    { view: "skills", key: "skill", label: "Skill" },
    { view: "plugins", key: "plugin", label: "Package" },
  ])("restores the $view lookup when navigating to the same selection", ({ view, key, label }) => {
    searchState = { [key]: "selected-item" };
    const { rerender } = render(<Management />);
    const lookup = screen.getByRole("searchbox", { name: label });
    expect(lookup).toHaveProperty("value", "selected-item");

    historyIndex = 1;
    searchState = { view, [key]: "selected-item" };
    rerender(<Management />);
    fireEvent.change(lookup, { target: { value: "unsubmitted-draft" } });
    rerender(<Management />);
    expect(lookup).toHaveProperty("value", "unsubmitted-draft");

    historyIndex = 0;
    searchState = { [key]: "selected-item" };
    rerender(<Management />);
    expect(lookup).toHaveProperty("value", "selected-item");

    // Consecutive history entries can even share a URL.
    fireEvent.change(lookup, { target: { value: "another-draft" } });
    historyIndex = 1;
    rerender(<Management />);
    expect(lookup).toHaveProperty("value", "selected-item");
  });

  it.each([
    { view: "skills", otherView: "plugins", label: "Skill" },
    { view: "plugins", otherView: "skills", label: "Package" },
  ])(
    "restores the empty $view lookup when returning from another view",
    ({ view, otherView, label }) => {
      searchState = { view };
      const { rerender } = render(<Management />);
      fireEvent.change(screen.getByRole("searchbox", { name: label }), {
        target: { value: "unsubmitted-draft" },
      });

      historyIndex = 1;
      searchState = { view: otherView };
      rerender(<Management />);

      historyIndex = 0;
      searchState = { view };
      rerender(<Management />);
      expect(screen.getByRole("searchbox", { name: label })).toHaveProperty("value", "");
    },
  );

  it("labels the skill lookup and submits a trimmed slug from Manage", () => {
    searchState = { view: "skills" };

    render(<Management />);

    const lookup = screen.getByRole("searchbox", { name: "Skill" });
    fireEvent.change(lookup, { target: { value: "  owned-skill  " } });
    fireEvent.click(screen.getByRole("button", { name: /^Manage$/ }));

    expect(navigateMock).toHaveBeenCalledExactlyOnceWith({
      to: "/management",
      search: { view: "skills", skill: "owned-skill", plugin: undefined },
    });
  });

  it("does not navigate when submitting a blank skill lookup", () => {
    searchState = { view: "skills" };

    render(<Management />);

    const lookup = screen.getByRole("searchbox", { name: "Skill" });
    const manage = screen.getByRole("button", { name: /^Manage$/ });
    fireEvent.change(lookup, { target: { value: "   " } });
    expect(manage).toHaveProperty("disabled", true);
    expect(manage).toHaveProperty("type", "submit");
    const form = lookup.closest("form");
    if (!form) throw new Error("Expected the skill lookup to belong to a form");
    expect(fireEvent.submit(form)).toBe(false);

    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("leaves Enter during IME composition to the browser", () => {
    searchState = { view: "skills" };

    render(<Management />);

    const lookup = screen.getByPlaceholderText("skill-slug");
    fireEvent.change(lookup, { target: { value: "owned-skill" } });
    expect(fireEvent.keyDown(lookup, { key: "Enter", isComposing: true })).toBe(true);

    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("keeps owner search available in the skill tools view", async () => {
    searchState = { view: "skills", skill: "owned-skill" };
    const currentOwner = makeManagementUser("users:owner", "owner");
    const futureOwner = makeManagementUser("users:future", "future-owner");

    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:getBySlugForStaff") return makeSelectedSkill(currentOwner);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return makeEmptyPublisherAbuseDashboard();
      }
      if (name === "users:list") {
        return args &&
          typeof args === "object" &&
          "search" in args &&
          args.search === "future-owner"
          ? { items: [futureOwner], total: 1 }
          : { items: [currentOwner], total: 201 };
      }
      return undefined;
    });

    render(<Management />);

    expect(screen.getByRole("heading", { name: "Skill tools" })).toBeTruthy();
    expect(screen.getByText("Showing 1 of 201")).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText("Search users by handle"), {
      target: { value: "future-owner" },
    });

    await waitFor(() => {
      expect(screen.getByText("Showing 2 of 2")).toBeTruthy();
      expect(
        useQueryMock.mock.calls.some(([query, args]) => {
          return (
            getFunctionName(query) === "users:list" &&
            args &&
            typeof args === "object" &&
            "search" in args &&
            args.search === "future-owner"
          );
        }),
      ).toBe(true);
    });
  });

  it("renders nomination rows in the trimmed queue table with detail in the inspector", () => {
    const item = makePublisherAbuseItem();
    const secondItem = makePublisherAbuseItem({
      handle: "second-pub",
      id: "2",
      ownerKey: "user:second",
      ownerUserId: "users:second",
      zScore: 2.9,
    });

    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return makeEmptyPublisherAbuseDashboard({
          latestRun: {
            status: "completed",
            startedAt: 1715000000000,
            completedAt: 1716000000000,
            phase: "completed",
            scannedPublishers: 194083,
            scoredPublishers: 10349,
            reviewCount: 0,
            potentialBanCandidateCount: 1,
          },
          pendingPotentialBanCandidateItems: [item, secondItem],
        });
      }
      if (name === "publisherAbuse:getReviewNominationDetail") {
        return {
          item,
          latestScoreRun: {
            _id: "publisherAbuseScoreRuns:detail",
            scoredPublishers: 42,
          },
          scoreHistory: [],
          events: [],
        };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    // Trimmed queue keeps these column headers.
    expect(screen.getByRole("columnheader", { name: "Z-score" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Reasons" })).toBeTruthy();
    // Empty-state copy must not show when there are rows.
    expect(screen.queryByText("Queue clear")).toBeNull();
    // Latest-run candidate counts are not the same as the open queue size.
    expect(screen.getByRole("tab", { name: /Potential ban 2/ })).toBeTruthy();
    expect(screen.getByText("Showing 2 of 2 nominations")).toBeTruthy();

    // The handle shows in the queue row; the detail drawer is closed until a
    // row is activated, so detail-only content is not on screen yet.
    expect(screen.getAllByText("spammy-pub").length).toBe(1);
    expect(screen.queryByText("Published skills")).toBeNull();

    // Keyboard activation opens the detail drawer with the full metrics.
    fireEvent.keyDown(screen.getByRole("button", { name: "Open details for spammy-pub" }), {
      key: "Enter",
    });
    expect(screen.getByText("Published skills")).toBeTruthy();
    expect(screen.getByText("of 42 scored")).toBeTruthy();
    expect(screen.getByText("Elevated (9)")).toBeTruthy();
    expect(screen.getAllByText("spammy-pub").length).toBeGreaterThanOrEqual(2);

    expect(screen.getByText("Triage note")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ban user" })).toBeTruthy();
    expect(screen.getByPlaceholderText("Why are you taking this action? (optional)")).toBeTruthy();
  });

  it("labels the pending publisher abuse nomination's triage note textarea", () => {
    const item = makePublisherAbuseItem();
    usePaginatedQueryMock.mockImplementation((query, args) => ({
      results:
        getFunctionName(query) === "publisherAbuse:listReviewItemsPage" && args !== "skip"
          ? [item]
          : [],
      status: "Exhausted",
      loadMore: vi.fn(),
    }));

    render(<Management />);
    fireEvent.click(screen.getByRole("button", { name: "Open details for spammy-pub" }));

    const sheet = within(screen.getByRole("dialog", { name: "spammy-pub" }));
    const textarea = sheet.getByRole<HTMLTextAreaElement>("textbox", { name: "Triage note" });
    expect(textarea.labels?.item(0)).toBe(sheet.getByText("Triage note", { exact: true }));
  });

  it("closes the abuse drawer when search hides the selected nomination", async () => {
    const item = makePublisherAbuseItem();
    const secondItem = makePublisherAbuseItem({
      handle: "second-pub",
      id: "2",
      ownerKey: "user:second",
      ownerUserId: "users:second",
      zScore: 2.9,
    });

    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return makeEmptyPublisherAbuseDashboard({
          pendingPotentialBanCandidateItems: [item, secondItem],
        });
      }
      if (name === "publisherAbuse:getReviewNominationDetail") {
        const nominationId =
          args && typeof args === "object" && "nominationId" in args ? args.nominationId : "";
        const selectedItem = nominationId === secondItem.nomination._id ? secondItem : item;
        return {
          item: selectedItem,
          latestScoreRun: null,
          scoreHistory: [],
          events: [],
        };
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    fireEvent.click(screen.getByText("spammy-pub"));
    expect(screen.getByText("Published skills")).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText("Search handle, user, ID, or reason"), {
      target: { value: "second-pub" },
    });

    await waitFor(() => {
      expect(screen.queryByText("Published skills")).toBeNull();
    });
    expect(screen.queryByText("spammy-pub")).toBeNull();
    expect(screen.getByText("second-pub")).toBeTruthy();
  });

  it("shows review nominations as calibration-only", () => {
    const reviewItem = makePublisherAbuseItem({
      handle: "review-pub",
      id: "3",
      label: "review",
      ownerKey: "user:review",
      ownerUserId: "users:review",
      zScore: 1.8,
    });
    useMutationMock.mockImplementation(() => vi.fn(async () => ({ ok: true })));
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return makeEmptyPublisherAbuseDashboard({ pendingReviewItems: [reviewItem] });
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    fireEvent.click(screen.getByRole("tab", { name: /On the brink/ }));
    fireEvent.click(screen.getByText("review-pub"));

    expect(screen.getByText("Calibration signal")).toBeTruthy();
    expect(screen.getByText(/close to the ban line/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Mark reviewed" })).toBeNull();
    expect(screen.queryByRole("button", { name: "False positive" })).toBeNull();
  });

  it("shows temporal download/install evidence in the abuse drawer", () => {
    const legacyTemporalEvidence = [
      {
        skillId: "skills:burst",
        slug: "download-burst",
        displayName: "Download Burst",
        spike: false,
        sustained: true,
        pressure: 18,
        recent7Downloads: 5000,
        recent7Installs: 0,
        previous30Downloads: 120,
        baseline7Downloads: 100,
        spikeMultiplier: 8,
        recent30Downloads: 16_200,
        recent30Installs: 0,
        downloadInstallRatio30: 16_200,
        downloads30dCohortBand: "p99",
        downloads30dVsPeerP95: 18,
        spikeMultiplierVsPeerP95: 2,
        sustainedWindowStartDay: 1,
        sustainedWindowEndDay: 30,
        reasonCodes: ["temporal_sustained_downloads_flat_installs"],
      },
    ];
    const temporalEvidence = [
      {
        ...legacyTemporalEvidence[0],
        expected7Downloads: 2_320,
        excess7Downloads: 3_963,
        excess7DownloadsCohortBand: "p99",
        excess7DownloadsVsPeerP95: 9.9,
        sustainedDaysAboveThreshold: 11,
        sustainedWindowDays: 14,
        sustainedDailyDownloadThreshold: 265,
        sustainedExpectedDailyDownloads: 66,
        sustainedWindowDownloads: 14_269,
        sustainedWindowInstalls: 5,
        reasonCodes: ["temporal_sustained_abnormal_download_days"],
      },
    ];
    const item = makePublisherAbuseItem({
      handle: "temporal-pub",
      zScore: 2.65,
      scoreOverrides: {
        modelVersion: "publisher-abuse-temporal.v2",
        pressure: 1101,
        temporalMaxPressure: 1,
        reasonCodes: ["temporal_sustained_abnormal_download_days"],
        temporalBenchmark: {
          scope: "all_active_skills",
          sampleSize: 1000,
          downloads30dAverage: 180,
          downloads30dMedian: 45,
          downloads30dP95: 900,
          downloads30dP99: 3000,
          spikeMultiplier7dP95: 4,
          spikeMultiplier7dP99: 12,
          excess7DownloadsP95: 400,
          excess7DownloadsP99: 1200,
        },
        temporalEvidence,
      },
    });
    const legacyItem = makePublisherAbuseItem({
      handle: "legacy-temporal-pub",
      id: "2",
      scoreOverrides: {
        modelVersion: "publisher-abuse-temporal.v1",
        pressure: 1101,
        temporalMaxPressure: 1,
        reasonCodes: ["temporal_sustained_downloads_flat_installs"],
        temporalBenchmark: {
          sampleSize: 1000,
          downloads30dAverage: 180,
          downloads30dMedian: 45,
          downloads30dP95: 900,
          downloads30dP99: 3000,
          spikeMultiplier7dP95: 4,
          spikeMultiplier7dP99: 12,
        },
        temporalEvidence: legacyTemporalEvidence,
      },
    });

    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return makeEmptyPublisherAbuseDashboard({
          pendingPotentialBanCandidateItems: [item, legacyItem],
        });
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    fireEvent.click(screen.getByText("temporal-pub"));

    expect(screen.getByText("Temporal signal")).toBeTruthy();
    expect(screen.getByText("Low (1)")).toBeTruthy();
    expect(screen.queryByText("Very High")).toBeNull();
    expect(screen.getByText(/Compared with all 1,000 active skills/)).toBeTruthy();
    expect(screen.getByText("Download Burst")).toBeTruthy();
    expect(screen.getByText("14,269")).toBeTruthy();
    expect(screen.getByText("Abnormal days (14d)")).toBeTruthy();
    expect(screen.getByText("Platform excess P99")).toBeTruthy();

    fireEvent.click(screen.getByText("legacy-temporal-pub"));

    expect(screen.getByText(/Compared with a legacy cohort of 1,000 active skills/)).toBeTruthy();
    expect(screen.getByText("Legacy cohort 30d P95")).toBeTruthy();
  });

  it("bans potential-ban nominations through the publisher abuse flow", async () => {
    const banUser = vi.fn(async () => ({ ok: true }));
    const banPublisherAbuseOwner = vi.fn(async () => ({ ok: true }));
    const item = makePublisherAbuseItem();
    useMutationMock.mockImplementation((mutation) => {
      const name = getFunctionName(mutation);
      if (name === "users:banUser") return banUser;
      if (name === "publisherAbuse:banPublisherAbuseOwner") return banPublisherAbuseOwner;
      return vi.fn(async () => ({ ok: true }));
    });
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return makeEmptyPublisherAbuseDashboard({ pendingPotentialBanCandidateItems: [item] });
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    fireEvent.click(screen.getByText("spammy-pub"));

    expect(screen.getByRole("button", { name: "Ban user" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mark reviewed" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "False positive" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Needs discussion" })).toBeNull();
    expect(screen.queryByText(/Non-ban decisions remove/i)).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("Why are you taking this action? (optional)"), {
      target: { value: "bulk spam publisher" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Ban user" }));
    expect(screen.getByRole("heading", { name: "Ban @spammy?" })).toBeTruthy();
    const banButtons = screen.getAllByRole("button", { name: "Ban user" });
    fireEvent.click(banButtons[banButtons.length - 1]);

    await waitFor(() => {
      expect(banPublisherAbuseOwner).toHaveBeenCalledWith({
        nominationId: item.nomination._id,
        expectedLatestScoreId: item.nomination.latestScoreId,
        expectedUpdatedAt: item.nomination.updatedAt,
        reason: "bulk spam publisher",
      });
    });
    expect(banUser).not.toHaveBeenCalled();
  });

  it("marks potential-ban nominations reviewed from the publisher abuse drawer", async () => {
    const markReviewed = vi.fn(async () => ({ ok: true, status: "reviewed_no_action" }));
    const item = makePublisherAbuseItem();
    useMutationMock.mockImplementation((mutation) => {
      const name = getFunctionName(mutation);
      if (name === "publisherAbuse:markPublisherAbuseNominationReviewed") return markReviewed;
      return vi.fn(async () => ({ ok: true }));
    });
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return makeEmptyPublisherAbuseDashboard({ pendingPotentialBanCandidateItems: [item] });
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    fireEvent.click(screen.getByText("spammy-pub"));
    fireEvent.change(screen.getByPlaceholderText("Why are you taking this action? (optional)"), {
      target: { value: "tracked as signal now" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mark reviewed" }));
    expect(screen.getByRole("heading", { name: "Mark spammy-pub reviewed?" })).toBeTruthy();
    const reviewButtons = screen.getAllByRole("button", { name: "Mark reviewed" });
    fireEvent.click(reviewButtons[reviewButtons.length - 1]);

    await waitFor(() => {
      expect(markReviewed).toHaveBeenCalledWith({
        nominationId: item.nomination._id,
        expectedLatestScoreId: item.nomination.latestScoreId,
        expectedUpdatedAt: item.nomination.updatedAt,
        note: "tracked as signal now",
      });
    });
  });

  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ] as const)(
    "identifies the individual action target without confusing publisher ownership (%s, %s)",
    async (organization, userAvailable) => {
      const person = makeManagementUser("users:member", "member-alex");
      const selected = makeSelectedSkill(person);
      if (organization) {
        Object.assign(selected.skill, { ownerPublisherId: "publishers:lantern" });
        Object.assign(selected.owner, {
          _id: "publishers:lantern",
          kind: "org",
          handle: "lantern-team",
          displayName: "Lantern Team",
          linkedUserId: undefined,
        });
      }
      searchState = { view: "skills", skill: "owned-skill" };
      const banUser = vi.fn(async () => ({ ok: true }));
      const forbidden = vi.fn(() => {
        throw new Error("Unexpected callback");
      });
      useMutationMock.mockImplementation((f) =>
        getFunctionName(f) === "users:banUser" ? banUser : forbidden,
      );
      useQueryMock.mockImplementation((f, args) => {
        if (args === "skip") return undefined;
        const name = getFunctionName(f);
        if (name === "skills:getBySlugForStaff") return selected;
        if (name === "users:list")
          return { items: userAvailable ? [person] : [], total: userAvailable ? 1 : 0 };
        return undefined;
      });
      render(<Management />);
      expect(screen.getByText(organization ? /@lantern-team ·/ : /@member-alex ·/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Ban user" }));
      const dialog = screen.getByRole("dialog", {
        name: userAvailable || !organization ? "Ban @member-alex?" : "Ban users:member?",
      });
      expect(screen.queryByRole("dialog", { name: "Ban @lantern-team?" })).toBeNull();
      expect(banUser).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole("button", { name: "Ban user" }));
      await waitFor(() =>
        expect(banUser).toHaveBeenCalledWith({ userId: "users:member", reason: undefined }),
      );
      expect(forbidden).not.toHaveBeenCalled();
    },
  );

  it("does not offer publisher abuse bans for staff owners", () => {
    const banPublisherAbuseOwner = vi.fn(async () => ({ ok: true }));
    const item = makePublisherAbuseItem({
      handle: "staff-pub",
      ownerRole: "moderator",
      ownerUserId: "users:staff",
    });
    useMutationMock.mockImplementation((mutation) => {
      if (getFunctionName(mutation) === "publisherAbuse:banPublisherAbuseOwner") {
        return banPublisherAbuseOwner;
      }
      return vi.fn(async () => ({ ok: true }));
    });
    useQueryMock.mockImplementation((query, args) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(query);
      if (name === "skills:listRecentVersions") return [];
      if (name === "skills:listReportedSkills") return [];
      if (name === "skills:listDuplicateCandidates") return [];
      if (name === "publisherAbuse:listReviewDashboard") {
        return makeEmptyPublisherAbuseDashboard({ pendingPotentialBanCandidateItems: [item] });
      }
      if (name === "users:list") return { items: [], total: 0 };
      return undefined;
    });

    render(<Management />);

    fireEvent.click(screen.getByText("staff-pub"));

    const banButton = screen.getByRole("button", { name: "Ban user" }) as HTMLButtonElement;
    expect(banButton.disabled).toBe(true);
    fireEvent.click(banButton);
    expect(banPublisherAbuseOwner).not.toHaveBeenCalled();
  });
});
