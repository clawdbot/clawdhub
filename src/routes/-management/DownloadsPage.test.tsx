/* @vitest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DownloadsPage } from "./DownloadsPage";

const { query, installSourcesQuery, refresh, client, unsubscribe } = vi.hoisted(() => {
  const queryMock = vi.fn();
  const installSourcesQueryMock = vi.fn();
  const unsubscribeMock = vi.fn();
  return {
    query: queryMock,
    installSourcesQuery: installSourcesQueryMock,
    refresh: vi.fn(),
    unsubscribe: unsubscribeMock,
    client: {
      watchQuery: (...args: unknown[]) => {
        // Install source reads carry hourStart; everything else is the Template summary.
        const installSourcesRead =
          typeof args[1] === "object" && args[1] !== null && "hourStart" in args[1];
        const read = installSourcesRead ? installSourcesQueryMock : queryMock;
        let value: unknown;
        let error: Error | undefined;
        return {
          localQueryResult: () => {
            if (error) throw error;
            return value;
          },
          onUpdate: (callback: () => void) => {
            let active = true;
            void Promise.resolve(read(...args)).then(
              (result) => {
                value = result;
                if (active) callback();
              },
              (failure) => {
                error = failure;
                if (active) callback();
              },
            );
            return () => {
              active = false;
              if (!installSourcesRead) unsubscribeMock();
            };
          },
        };
      },
    },
  };
});
vi.mock("convex/react", () => ({
  useConvex: () => client,
  useMutation: () => refresh,
}));

const summary = {
  scope: "templates",
  status: "ready",
  generatedAt: 1_793_930_400_000,
  windowStartAt: 1_793_844_000_000,
  windowEndAt: 1_793_930_400_000,
  downloadsLast24h: 42,
  downloadsAllTime: 12345,
  countingPaused: false,
};

const pkg = (index: number, downloadsAllTime: number) => ({
  packageId: `pkg${index}`,
  packageName: `@proof/plugin-${index}`,
  downloadsAllTime,
});
const source = (
  name: string,
  identitiesLast24h: number,
  identitiesAllTime: number,
  packages: ReturnType<typeof pkg>[],
) => ({
  source: name,
  identitiesLast24h,
  downloadsLast24h: identitiesLast24h,
  identitiesAllTime,
  downloadsAllTime: identitiesAllTime,
  lastCountedAt: 1_793_930_000_000,
  packages,
  packagesTruncated: false,
});
const installSources = {
  windowStartAt: 1_793_847_600_000,
  windowEndAt: 1_793_934_000_000,
  countingPaused: false,
  sources: [
    source("openclaw-control-ui", 3, 40, [pkg(0, 1)]),
    source("openclaw-chat", 2, 25, [pkg(0, 2), pkg(1, 2)]),
    source("openclaw-cli", 1, 9, [pkg(2, 3)]),
    // Seven plugins from the welcome chat, so the list starts collapsed.
    source(
      "openclaw-welcome",
      7,
      1234,
      Array.from({ length: 7 }, (_, index) => pkg(index, 64 - index)),
    ),
  ],
  accuracyNote: "Counts are labelled OpenClaw plugin downloads.",
};

beforeEach(() => {
  vi.resetAllMocks();
  query.mockResolvedValue(summary);
  installSourcesQuery.mockResolvedValue(installSources);
  refresh.mockResolvedValue({ ...summary, refreshInProgress: true });
});

describe("admin download dashboard", () => {
  it("shows rolling 24-hour and lifetime counts from the same summary", async () => {
    render(<DownloadsPage />);
    expect(await screen.findByText("12,345")).toBeTruthy();
    expect(screen.getByText("42")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Template downloads" })).toBeTruthy();
    expect(screen.getByText(/not yesterday/i)).toBeTruthy();
    expect(screen.getByText("Recorded downloads across public, undeleted Templates.")).toBeTruthy();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("shows no fabricated zeros before the first summary exists", async () => {
    // Keep install sources pending so only Template figures can render a zero.
    installSourcesQuery.mockReturnValue(new Promise(() => {}));
    query.mockResolvedValue({
      ...summary,
      status: "pending",
      generatedAt: null,
      windowStartAt: null,
      windowEndAt: null,
      downloadsLast24h: null,
      downloadsAllTime: null,
    });
    render(<DownloadsPage />);
    expect(await screen.findByText(/first summary is not ready/i)).toBeTruthy();
    expect(screen.queryByText("0")).toBeNull();
    expect(screen.queryByText(/^Report completed:/)).toBeNull();
    expect(screen.queryByText(/^Window start/)).toBeNull();
    expect(screen.queryByText(/^Window end/)).toBeNull();
  });

  it("labels report completion separately from the included and excluded window bounds", async () => {
    query.mockResolvedValue({ ...summary, generatedAt: summary.windowEndAt + 5_000 });
    render(<DownloadsPage />);

    await screen.findByText("Report completed:");
    for (const [label, instant] of [
      ["Report completed:", "2026-11-06T02:00:05.000Z"],
      ["Window start (included):", "2026-11-05T02:00:00.000Z"],
      ["Window end (excluded):", "2026-11-06T02:00:00.000Z"],
    ]) {
      const time = screen.getByText(label).querySelector("time");
      expect(time?.dateTime).toBe(instant);
    }
    expect(screen.getByText(/window ending when the report began/i)).toBeTruthy();
  });

  it("distinguishes a recorded zero from unavailable data", async () => {
    // Keep install sources pending so only Template figures can render a zero.
    installSourcesQuery.mockReturnValue(new Promise(() => {}));
    query.mockResolvedValue({ ...summary, downloadsLast24h: 0, downloadsAllTime: 0 });
    render(<DownloadsPage />);
    await waitFor(() => expect(screen.getAllByText("0")).toHaveLength(2));
    expect(screen.queryByText(/first summary is not ready/i)).toBeNull();
  });

  it("keeps a failed refresh visible while background reads fail and recover", async () => {
    vi.useFakeTimers();
    let page: ReturnType<typeof render> | undefined;
    try {
      refresh.mockRejectedValueOnce(new Error("Request failed"));
      await act(async () => {
        page = render(<DownloadsPage />);
      });
      const button = screen.getByRole("button", { name: "Refresh summary" });
      await act(async () => fireEvent.click(button));
      const refreshFailure = /could not refresh the download summary/i;
      expect(screen.getByText(refreshFailure)).toBeTruthy();
      expect(screen.getByText("12,345")).toBeTruthy();

      query.mockRejectedValueOnce(new Error("Read failed"));
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      const readFailure = /could not load the download summary/i;
      expect(screen.getByText(readFailure)).toBeTruthy();
      expect(screen.getByText(refreshFailure)).toBeTruthy();

      query.mockResolvedValueOnce({ ...summary, downloadsAllTime: 12346 });
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(screen.queryByText(readFailure)).toBeNull();
      expect(screen.getByText(refreshFailure)).toBeTruthy();
      expect(screen.getByText("12,346")).toBeTruthy();

      await act(async () => fireEvent.click(button));
      expect(refresh).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(refreshFailure)).toBeNull();
      expect(
        screen.getByRole("button", { name: "Refresh in progress…" }).getAttribute("aria-disabled"),
      ).toBe("true");
    } finally {
      page?.unmount();
      vi.useRealTimers();
    }
  });

  it("clears the initial read error when a manual refresh returns a summary", async () => {
    query.mockRejectedValueOnce(new Error("Read failed"));
    render(<DownloadsPage />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not load/i);
    fireEvent.click(screen.getByRole("button", { name: "Refresh summary" }));
    expect(await screen.findByText("12,345")).toBeTruthy();
    expect(screen.queryByText(/could not load/i)).toBeNull();
  });

  it("reports a failed initial read without displaying zero counts", async () => {
    // Keep install sources pending so only Template figures can render a zero.
    installSourcesQuery.mockReturnValue(new Promise(() => {}));
    query.mockRejectedValue(new Error("Request failed"));
    render(<DownloadsPage />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not load/i);
    expect(screen.queryByText("0")).toBeNull();
  });

  it("retries the initial summary read without starting a refresh", async () => {
    let resolveRead!: (value: typeof summary) => void;
    query.mockRejectedValueOnce(new Error("Read failed")).mockReturnValueOnce(
      new Promise<typeof summary>((resolve) => {
        resolveRead = resolve;
      }),
    );
    render(<DownloadsPage />);
    const retry = await screen.findByRole("button", { name: "Retry loading summary" });
    retry.focus();
    fireEvent.click(retry);
    expect(retry.textContent).toBe("Retrying summary…");
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    expect(query).toHaveBeenCalledTimes(2);
    expect(getFunctionName(query.mock.calls[1][0])).toBe("downloadAnalytics:getSummary");
    expect(query.mock.calls[1][1]).toEqual({});
    expect(refresh).not.toHaveBeenCalled();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText("—")).toHaveLength(2);

    await act(async () => resolveRead(summary));
    expect(unsubscribe).toHaveBeenCalledTimes(2);
    expect(screen.getByText("12,345")).toBeTruthy();
    expect(screen.queryByText(/could not load/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry loading summary" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Summary freshness" }));
  });

  it("unsubscribes if the page is left while waiting for a retry result", async () => {
    let resolveRead!: (value: typeof summary) => void;
    query.mockRejectedValueOnce(new Error("Read failed")).mockReturnValueOnce(
      new Promise<typeof summary>((resolve) => {
        resolveRead = resolve;
      }),
    );
    const page = render(<DownloadsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry loading summary" }));
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    page.unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(2);
    await act(async () => resolveRead(summary));
    expect(unsubscribe).toHaveBeenCalledTimes(2);
  });

  it("keeps stale counts and the manual refresh error through unsuccessful and successful read retries", async () => {
    vi.useFakeTimers();
    let page: ReturnType<typeof render> | undefined;
    try {
      const oldSummary = { ...summary, staleAfterAt: Date.now() - 1 };
      query.mockResolvedValueOnce(oldSummary);
      refresh.mockRejectedValueOnce(new Error("Refresh failed"));
      await act(async () => {
        page = render(<DownloadsPage />);
      });
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Refresh summary" })),
      );

      query.mockRejectedValueOnce(new Error("Poll failed"));
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      const retry = screen.getByRole("button", { name: "Retry loading summary" });
      query.mockRejectedValueOnce(new Error("Retry failed"));
      await act(async () => fireEvent.click(retry));
      expect(retry.getAttribute("aria-disabled")).toBeNull();
      expect(screen.getByText(/showing the last loaded summary/i)).toBeTruthy();
      expect(screen.getByText(/reporting window ended at least 30 minutes ago/i)).toBeTruthy();
      expect(screen.getByText("12,345")).toBeTruthy();

      query.mockResolvedValueOnce({ ...oldSummary, downloadsAllTime: 12346 });
      await act(async () => fireEvent.click(retry));
      expect(screen.getByText("12,346")).toBeTruthy();
      expect(screen.queryByText(/could not load/i)).toBeNull();
      expect(screen.getByText(/could not refresh/i)).toBeTruthy();
      expect(refresh).toHaveBeenCalledOnce();
    } finally {
      page?.unmount();
      vi.useRealTimers();
    }
  });

  it("joins an in-flight poll and cannot replace a newer manual refresh result", async () => {
    vi.useFakeTimers();
    let page: ReturnType<typeof render> | undefined;
    try {
      let resolvePoll!: (value: typeof summary) => void;
      query.mockRejectedValueOnce(new Error("Initial read failed")).mockReturnValueOnce(
        new Promise<typeof summary>((resolve) => {
          resolvePoll = resolve;
        }),
      );
      refresh.mockResolvedValueOnce({
        ...summary,
        downloadsAllTime: 12346,
        refreshInProgress: true,
      });
      await act(async () => {
        page = render(<DownloadsPage />);
      });
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      fireEvent.click(screen.getByRole("button", { name: "Retry loading summary" }));
      expect(query).toHaveBeenCalledTimes(2);
      expect(refresh).not.toHaveBeenCalled();
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Refresh summary" })),
      );
      await act(async () => resolvePoll(summary));
      expect(screen.queryByText("12,345")).toBeNull();
      expect(screen.getByText("12,346")).toBeTruthy();
      const busy = screen.getByRole("button", { name: "Refresh in progress…" });
      expect(busy.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(busy);
      expect(refresh).toHaveBeenCalledOnce();

      query.mockResolvedValueOnce({ ...summary, downloadsAllTime: 12347 });
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(query).toHaveBeenCalledTimes(3);
      expect(screen.getByText("12,347")).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Refresh summary" }).hasAttribute("aria-disabled"),
      ).toBe(false);
    } finally {
      page?.unmount();
      vi.useRealTimers();
    }
  });

  it("marks an old summary stale without hiding its counts", async () => {
    query.mockResolvedValue({ ...summary, staleAfterAt: Date.now() - 1 });
    render(<DownloadsPage />);
    expect(await screen.findByText(/reporting window ended at least 30 minutes ago/i)).toBeTruthy();
    expect(screen.getByText("12,345")).toBeTruthy();
  });

  it("disables refresh for a background build found on load and allows retry after failure", async () => {
    vi.useFakeTimers();
    let page: ReturnType<typeof render> | undefined;
    try {
      query.mockResolvedValueOnce({ ...summary, refreshInProgress: true });
      await act(async () => {
        page = render(<DownloadsPage />);
      });
      const busyButton = screen.getByRole<HTMLButtonElement>("button", {
        name: "Refresh in progress…",
      });
      expect(busyButton.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(busyButton);
      expect(refresh).not.toHaveBeenCalled();

      query.mockResolvedValueOnce({
        ...summary,
        refreshInProgress: false,
        lastError: "Report refresh failed. Retry refresh.",
      });
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(screen.getByRole("alert").textContent).toMatch(/Report refresh failed/);
      expect(screen.getByText("12,345")).toBeTruthy();
      const retry = screen.getByRole("button", { name: "Refresh summary" });
      expect(retry.hasAttribute("aria-disabled")).toBe(false);
      await act(async () => {
        fireEvent.click(retry);
      });
      expect(refresh).toHaveBeenCalledOnce();
    } finally {
      page?.unmount();
      vi.useRealTimers();
    }
  });

  it("keeps the refresh button focusable but ignores activations while refresh is pending", async () => {
    const queued = { ...summary, refreshInProgress: true };
    let resolveRefresh!: (value: typeof queued) => void;
    refresh.mockReturnValueOnce(
      new Promise<typeof queued>((resolve) => {
        resolveRefresh = resolve;
      }),
    );
    render(<DownloadsPage />);
    await screen.findByText("12,345");
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Refresh summary" });
    button.focus();
    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "Requesting refresh…" })).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.disabled).toBe(false);
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(refresh).toHaveBeenCalledOnce();
    await act(async () => {
      resolveRefresh(queued);
    });
    expect(screen.getByRole("button", { name: "Refresh in progress…" })).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.disabled).toBe(false);
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(refresh).toHaveBeenCalledOnce();
    expect(screen.getByText(/background processing may take a few minutes/i)).toBeTruthy();
    expect(refresh).toHaveBeenCalledWith({});
    expect(screen.getByText("12,345")).toBeTruthy();
  });

  it("allows a retry when the active build reaches its expiry deadline", async () => {
    vi.useFakeTimers();
    let page: ReturnType<typeof render> | undefined;
    try {
      query.mockResolvedValue({
        ...summary,
        refreshInProgress: true,
        refreshExpiresAt: Date.now() + 30_000,
      });
      await act(async () => {
        page = render(<DownloadsPage />);
      });
      expect(
        screen.getByRole("button", { name: "Refresh in progress…" }).getAttribute("aria-disabled"),
      ).toBe("true");

      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(screen.queryByText(/background processing may take a few minutes/i)).toBeNull();
      const retry = screen.getByRole("button", { name: "Refresh summary" });
      expect(retry.hasAttribute("aria-disabled")).toBe(false);
      await act(async () => {
        fireEvent.click(retry);
      });
      expect(refresh).toHaveBeenCalledOnce();
    } finally {
      page?.unmount();
      vi.useRealTimers();
    }
  });

  it("updates freshness and unlocks refresh when the next summary read fails", async () => {
    vi.useFakeTimers();
    let page: ReturnType<typeof render> | undefined;
    try {
      const startedAt = Date.now();
      query.mockResolvedValueOnce({
        ...summary,
        staleAfterAt: startedAt + 35_000,
        refreshInProgress: true,
        refreshExpiresAt: startedAt + 40_000,
      });
      query.mockRejectedValueOnce(new Error("Poll failed"));
      await act(async () => {
        page = render(<DownloadsPage />);
      });
      const button = screen.getByRole("button", { name: "Refresh in progress…" });
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(screen.getByRole("alert").textContent).toMatch(/showing the last loaded summary/i);
      expect(screen.queryByText(/reporting window ended at least 30 minutes ago/i)).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(6_000));
      expect
        .soft(screen.queryByText(/reporting window ended at least 30 minutes ago/i))
        .toBeTruthy();
      expect(button.getAttribute("aria-disabled")).toBe("true");
      await act(() => vi.advanceTimersByTimeAsync(4_000));
      expect(button.textContent).toBe("Refresh summary");
      expect(button.hasAttribute("aria-disabled")).toBe(false);
      expect(screen.getByText("12,345")).toBeTruthy();
      expect(query).toHaveBeenCalledTimes(2);
      await act(async () => fireEvent.click(button));
      expect(refresh).toHaveBeenCalledOnce();
    } finally {
      page?.unmount();
      vi.useRealTimers();
    }
  });

  it("does not invent a queued refresh during the server cooldown", async () => {
    refresh.mockResolvedValue({ ...summary, refreshInProgress: false });
    render(<DownloadsPage />);
    await screen.findByText("12,345");
    fireEvent.click(screen.getByRole("button", { name: /refresh summary/i }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(screen.queryByText(/background processing may take a few minutes/i)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Refresh summary" }).hasAttribute("aria-disabled"),
    ).toBe(false);
  });

  it("warns that paused counting can leave gaps", async () => {
    query.mockResolvedValue({ ...summary, countingPaused: true });
    render(<DownloadsPage />);
    expect(await screen.findByText(/download counting is paused/i)).toBeTruthy();
  });
});

describe("install sources section", () => {
  const section = () => screen.getByRole("region", { name: "Install sources" }) as HTMLElement;

  it("leads with welcome chat counts, then every source and the top plugins", async () => {
    render(<DownloadsPage />);
    expect(await within(section()).findByText("@proof/plugin-0")).toBeTruthy();
    const welcomeLifetime = screen.getByRole("heading", { name: "Welcome chat · lifetime" });
    expect(welcomeLifetime.nextElementSibling?.textContent).toBe("1,234");
    const welcomeToday = screen.getByRole("heading", { name: "Welcome chat · past 24 hours" });
    expect(welcomeToday.nextElementSibling?.textContent).toBe("7");
    const sourceRows = within(section()).getAllByRole("row");
    expect(
      sourceRows.slice(1, 5).map((row) => row.textContent?.replace(/\s+/g, " ").trim()),
    ).toEqual([
      "Welcome chatopenclaw-welcome71,234",
      "Chatopenclaw-chat225",
      "Control UIopenclaw-control-ui340",
      "CLIopenclaw-cli19",
    ]);
    // Per-source plugin lists merge into one row per plugin: 64 welcome + 2 chat + 1 Control UI.
    const firstPlugin = within(section()).getByRole("row", { name: /@proof\/plugin-0/ });
    expect(
      within(firstPlugin)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["64", "2", "1", "0", "67"]);
    expect(within(section()).getByText("@proof/plugin-4")).toBeTruthy();
    expect(within(section()).queryByText("@proof/plugin-5")).toBeNull();
    fireEvent.click(within(section()).getByRole("button", { name: "Show top 7 plugins" }));
    expect(within(section()).getByText("@proof/plugin-6")).toBeTruthy();
    expect(screen.getByText(/about once per source per UTC day/)).toBeTruthy();
    expect(screen.getByText(/installs made with telemetry disabled are not included/)).toBeTruthy();
  });

  it("asks for the current UTC hour and reads again after a manual refresh", async () => {
    render(<DownloadsPage />);
    await screen.findByText("@proof/plugin-0");
    const [, args] = installSourcesQuery.mock.calls[0] as [unknown, { hourStart: number }];
    expect(args.hourStart % 3_600_000).toBe(0);
    expect(Date.now() - args.hourStart).toBeLessThan(3_600_000);
    fireEvent.click(screen.getByRole("button", { name: "Refresh summary" }));
    await waitFor(() => expect(installSourcesQuery).toHaveBeenCalledTimes(2));
  });

  it("shows recorded zeros and an empty plugin list before any labelled install", async () => {
    installSourcesQuery.mockResolvedValue({
      ...installSources,
      sources: installSources.sources.map((entry) => ({
        ...entry,
        identitiesLast24h: 0,
        identitiesAllTime: 0,
        packages: [],
      })),
    });
    render(<DownloadsPage />);
    expect(
      await within(await screen.findByRole("region", { name: "Install sources" })).findByText(
        "No plugin installs with a source have been recorded yet.",
      ),
    ).toBeTruthy();
    expect(within(section()).getAllByText("0")).toHaveLength(10);
  });

  it("shows placeholders while loading, not zeros", async () => {
    installSourcesQuery.mockReturnValue(new Promise(() => {}));
    render(<DownloadsPage />);
    await screen.findByText("12,345");
    expect(within(section()).getByText("Loading install sources…")).toBeTruthy();
    expect(within(section()).queryByText("0")).toBeNull();
  });

  it("reports a failed read separately from the Template summary and recovers on retry", async () => {
    installSourcesQuery.mockRejectedValueOnce(new Error("Read failed"));
    render(<DownloadsPage />);
    expect(
      await within(await screen.findByRole("region", { name: "Install sources" })).findByRole(
        "alert",
      ),
    ).toBeTruthy();
    expect(within(section()).getByRole("alert").textContent).toBe(
      "Could not load install sources.",
    );
    expect(screen.getByText("12,345")).toBeTruthy();
    expect(within(section()).queryByText("@proof/plugin-0")).toBeNull();
    fireEvent.click(
      within(section()).getByRole("button", { name: "Retry loading install sources" }),
    );
    expect(await within(section()).findByText("@proof/plugin-0")).toBeTruthy();
    expect(within(section()).queryByRole("alert")).toBeNull();
  });

  it("warns when counting is paused", async () => {
    installSourcesQuery.mockResolvedValue({ ...installSources, countingPaused: true });
    render(<DownloadsPage />);
    expect(await screen.findByText(/install source counting is paused/i)).toBeTruthy();
  });

  it("shows unknown counts and minimum totals when a source lists only its top plugins", async () => {
    installSourcesQuery.mockResolvedValue({
      ...installSources,
      sources: installSources.sources.map((entry) =>
        entry.source === "openclaw-cli" ? { ...entry, packagesTruncated: true } : entry,
      ),
    });
    render(<DownloadsPage />);
    const row = await within(
      await screen.findByRole("region", { name: "Install sources" }),
    ).findByRole("row", { name: /@proof\/plugin-0/ });
    // plugin-0 is missing from the truncated CLI list, so CLI is unknown and 67 is a minimum.
    expect(
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["64", "2", "1", "—", "67+"]);
    // plugin-2 is in the CLI list, so its total is complete.
    const listed = within(section()).getByRole("row", { name: /@proof\/plugin-2/ });
    expect(within(listed).getAllByRole("cell").at(-1)?.textContent).toBe("65");
    expect(screen.getByText(/this ranking may be incomplete/i)).toBeTruthy();
  });
});
