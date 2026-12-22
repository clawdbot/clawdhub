/* @vitest-environment jsdom */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DashboardDailyReport } from "./DashboardDailyReport";

const readDaily = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({ useAction: () => readDaily }));

beforeEach(() => {
  readDaily.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});
describe("publisher daily report", () => {
  it("continues a sparse page with the original date range after UTC midnight", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-10T23:59:59Z"));
    readDaily.mockImplementation(async (args) => ({
      ...args,
      items: [],
      nextCursor: args.cursor ? null : "opaque-page",
    }));
    render(<DashboardDailyReport handle="demo" />);
    const next = await screen.findByRole("button", { name: "Next page" });
    vi.setSystemTime(new Date("2026-11-11T00:00:01Z"));
    fireEvent.click(next);
    expect(readDaily.mock.lastCall?.[0]).toEqual({
      handle: "demo",
      from: "2026-11-03",
      to: "2026-11-09",
      cursor: "opaque-page",
      limit: 5,
    });
    fireEvent.click(await screen.findByRole("button", { name: "Previous page" }));
    expect(readDaily.mock.lastCall?.[0].cursor).toBeUndefined();
    await screen.findByText("No matching artifacts on this page.");
  });
  it("keeps missing, recorded zero and independently labeled starts distinct", async () => {
    readDaily.mockImplementation(async (args) => ({
      ...args,
      nextCursor: null,
      items: [
        {
          artifact: "@demo/pkg",
          kind: "plugin",
          days: [
            {
              date: args.from,
              downloads: null,
              labeledDownloads: [{ source: "openclaw-cli", downloads: 3 }],
            },
            { date: args.to, downloads: 0, labeledDownloads: [] },
          ],
        },
      ],
    }));
    render(<DashboardDailyReport handle="demo" />);
    const rows = within(await screen.findByRole("article", { name: "@demo/pkg" })).getAllByRole(
      "row",
    );
    expect(rows[1]?.textContent).toContain("Not recorded");
    expect(rows[1]?.textContent).toContain("OpenClaw CLI: 3");
    expect(within(rows[2]!).getByRole("cell", { name: "0" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Plugin source"), {
      target: { value: "openclaw-chat" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    await screen.findByRole("article", { name: "@demo/pkg" });
    expect(screen.queryByText("OpenClaw CLI: 3")).toBeNull();
    expect(screen.getByText("Not recorded")).toBeTruthy();
    expect(screen.getByRole("cell", { name: "0" })).toBeTruthy();
  });
  it("rejects more than 30 complete UTC days before requesting them", () => {
    readDaily.mockImplementation(() => new Promise(() => {}));
    render(<DashboardDailyReport handle="demo" />);
    fireEvent.change(screen.getByLabelText("From (UTC)"), { target: { value: "2024-01-01" } });
    fireEvent.change(screen.getByLabelText("To (UTC)"), { target: { value: "2024-01-31" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    expect(screen.getByRole("alert").textContent).toContain("1–30 complete UTC days");
    expect(readDaily).toHaveBeenCalledTimes(1);
  });
  it("ignores a late action result when the publisher has changed and hides raw errors", async () => {
    let finish: () => void = () => {
      throw Error("missing read");
    };
    readDaily
      .mockImplementationOnce(
        (args) =>
          new Promise((resolve) => {
            finish = () =>
              resolve({
                ...args,
                nextCursor: null,
                items: [{ artifact: "old-private-item", kind: "skill", days: [] }],
              });
          }),
      )
      .mockRejectedValueOnce(new Error("private details"));
    const { rerender } = render(<DashboardDailyReport key="old" handle="old" />);
    rerender(<DashboardDailyReport key="other" handle="other" />);
    await screen.findByRole("alert");
    await act(async () => {
      finish();
    });
    expect(screen.queryByText("old-private-item")).toBeNull();
    expect(screen.queryByText(/private details/)).toBeNull();
    expect(screen.getByRole("alert")).toBeTruthy();
  });
});
