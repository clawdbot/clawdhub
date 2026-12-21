import { useConvex, useMutation } from "convex/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { InstallSourcesSection } from "./InstallSourcesSection";

type DownloadSummary = {
  scope: "templates";
  status: "pending" | "ready";
  generatedAt: number | null;
  windowStartAt: number | null;
  windowEndAt: number | null;
  downloadsLast24h: number | null;
  downloadsAllTime: number | null;
  countingPaused: boolean;
  refreshInProgress?: boolean;
  refreshExpiresAt?: number | null;
  staleAfterAt?: number | null;
  lastError?: string | null;
  counterLagNote?: string;
  consistencyNote?: string;
};

const numbers = new Intl.NumberFormat("en-US");

function SummaryTime({ value }: { value: number }) {
  const date = new Date(value);
  return (
    <time dateTime={date.toISOString()}>
      {date.toLocaleString(undefined, { timeZone: "UTC", timeZoneName: "short" })}
    </time>
  );
}

export function DownloadsPage() {
  const convex = useConvex();
  const requestRefresh = useMutation(api.downloadAnalytics.refresh);
  const [summary, setSummary] = useState<DownloadSummary | null>(null);
  const [summaryReadFailed, setSummaryReadFailed] = useState(false);
  const [retryingSummary, setRetryingSummary] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [installSourcesReload, setInstallSourcesReload] = useState(0);
  const retryRead = useRef<(() => void) | null>(null);
  const refreshRevision = useRef(0);
  const retryButton = useRef<HTMLButtonElement>(null);
  const freshnessHeading = useRef<HTMLHeadingElement>(null);

  const applySummary = useCallback((value: DownloadSummary) => {
    // The retry button disappears on recovery; only move focus if it still had focus.
    if (retryButton.current && document.activeElement === retryButton.current) {
      freshnessHeading.current?.focus();
    }
    setSummary(value);
    setSummaryReadFailed(false);
    setNow(Date.now());
  }, []);

  useEffect(() => {
    let stopRead: (() => void) | undefined;
    const finishRead = () => {
      stopRead?.();
      stopRead = undefined;
      setRetryingSummary(false);
    };
    const read = (retry = false) => {
      if (retry) setRetryingSummary(true);
      // Retry and polling share one read without resetting the polling cadence.
      if (stopRead) return;
      const revision = refreshRevision.current;
      // Wait for a new result: query() can throw a cached error until the last unsubscribe reaches the server.
      const watch = convex.watchQuery(api.downloadAnalytics.getSummary, {});
      stopRead = watch.onUpdate(() => {
        let value: DownloadSummary | undefined;
        try {
          value = watch.localQueryResult();
        } catch {
          finishRead();
          if (revision === refreshRevision.current) setSummaryReadFailed(true);
          return;
        }
        if (value === undefined) return;
        finishRead();
        // An older read must not undo the summary returned by a manual refresh.
        if (revision === refreshRevision.current) applySummary(value);
      });
    };
    retryRead.current = () => read(true);
    read();
    const timer = setInterval(read, 30_000);
    return () => {
      stopRead?.();
      retryRead.current = null;
      clearInterval(timer);
    };
  }, [applySummary, convex]);

  const refresh = async () => {
    setRefreshing(true);
    setRefreshError(null);
    try {
      const value = await requestRefresh({});
      refreshRevision.current++;
      applySummary(value);
      // Install sources are live tallies, so a refresh only needs a fresh read.
      setInstallSourcesReload((key) => key + 1);
    } catch {
      setRefreshError(
        "Could not refresh the download summary. The last available numbers are unchanged.",
      );
    } finally {
      setRefreshing(false);
    }
  };
  const ready = summary?.status === "ready";
  const staleAt =
    summary?.generatedAt != null
      ? (summary.staleAfterAt ?? summary.generatedAt + 30 * 60_000)
      : null;
  const expiresAt = summary?.refreshInProgress ? summary.refreshExpiresAt : null;
  useEffect(() => {
    // A failed or stalled poll must not freeze the last report's local deadlines.
    const next = Math.min(
      staleAt != null && staleAt > now ? staleAt : Infinity,
      expiresAt != null && expiresAt > now ? expiresAt : Infinity,
    );
    if (!Number.isFinite(next)) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt, now, staleAt]);
  const stale = staleAt != null && now >= staleAt;
  // The server allows a retry once the build expires, even if it has not cleared it yet.
  const refreshInProgress = summary?.refreshInProgress && (expiresAt == null || now < expiresAt);
  const refreshDisabled = refreshing || refreshInProgress;
  const count = (value: number | null | undefined) =>
    ready && value != null ? numbers.format(value) : "—";

  return (
    // min-w-0 lets the plugin table scroll inside its card instead of widening the page.
    <div className="flex min-w-0 flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1>Template downloads</h1>
          <p className="text-muted-foreground">
            Recorded downloads across public, undeleted Templates.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          aria-disabled={refreshDisabled || undefined}
          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
          onClick={() => {
            // Keep keyboard focus on the control without admitting another refresh.
            if (!refreshDisabled) void refresh();
          }}
        >
          {refreshing
            ? "Requesting refresh…"
            : refreshInProgress
              ? "Refresh in progress…"
              : "Refresh summary"}
        </Button>
      </header>
      {refreshError ? (
        <p role="alert" className="text-destructive">
          {refreshError}
        </p>
      ) : null}
      {summaryReadFailed ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-destructive">
            Could not load the download summary.
            {summary ? " Showing the last loaded summary." : null}
          </p>
          <Button
            ref={retryButton}
            type="button"
            variant="outline"
            aria-disabled={retryingSummary || undefined}
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
            onClick={() => {
              if (!retryingSummary) retryRead.current?.();
            }}
          >
            {retryingSummary ? "Retrying summary…" : "Retry loading summary"}
          </Button>
        </div>
      ) : null}
      {summary?.lastError ? <p role="alert">{summary.lastError}</p> : null}
      {summary?.countingPaused ? (
        <Card>
          <p>
            Download counting is paused. New downloads may not be recorded; totals can contain gaps.
          </p>
        </Card>
      ) : null}
      <div
        className="grid grid-cols-1 gap-4 md:grid-cols-2"
        aria-busy={!summary && !summaryReadFailed}
      >
        <Card>
          <h2 className="text-sm text-muted-foreground">Past 24 hours</h2>
          <p className="text-4xl font-semibold tabular-nums [overflow-wrap:anywhere]">
            {count(summary?.downloadsLast24h)}
          </p>
          <p className="text-sm text-muted-foreground">
            A rolling 24-hour window ending when the report began, not yesterday’s UTC total.
          </p>
        </Card>
        <Card>
          <h2 className="text-sm text-muted-foreground">Lifetime</h2>
          <p className="text-4xl font-semibold tabular-nums [overflow-wrap:anywhere]">
            {count(summary?.downloadsAllTime)}
          </p>
          <p className="text-sm text-muted-foreground">
            Durable recorded totals, including events no longer retained.
          </p>
        </Card>
      </div>
      <Card>
        <h2 ref={freshnessHeading} tabIndex={-1} className="text-base font-semibold">
          Summary freshness
        </h2>
        {!summary && !summaryReadFailed ? <p role="status">Loading summary…</p> : null}
        {summary?.status === "pending" ? (
          <p role="status">
            The first summary is not ready.
            {refreshDisabled ? null : " Request a refresh or wait for the next scheduled run."}
          </p>
        ) : null}
        {summary?.generatedAt != null ? (
          <p>
            Report completed: <SummaryTime value={summary.generatedAt} />
          </p>
        ) : null}
        {summary?.windowStartAt != null && summary.windowEndAt != null ? (
          <div className="text-sm text-muted-foreground">
            <p>
              Window start (included): <SummaryTime value={summary.windowStartAt} />
            </p>
            <p>
              Window end (excluded): <SummaryTime value={summary.windowEndAt} />
            </p>
          </div>
        ) : null}
        {stale ? (
          <p role="status">
            The reporting window ended at least 30 minutes ago.
            {refreshDisabled ? null : " Request a refresh to update it."}
          </p>
        ) : null}
        {refreshInProgress ? (
          <p role="status">
            Refresh in progress. Background processing may take a few minutes; this page checks for
            updates automatically.
          </p>
        ) : null}
        <p className="text-sm text-muted-foreground">
          Summaries update about every 15 minutes. Reads use a stored summary, not a live recount.
        </p>
      </Card>
      <InstallSourcesSection reloadKey={installSourcesReload} />
      <section className="text-sm text-muted-foreground">
        <h2 className="text-base font-semibold">What these numbers mean</h2>
        <p>
          Downloads are not installs or unique people. Repeated downloads by the same identity for
          the same Template on the same UTC day count once.
        </p>
        <p>
          Template totals include only public, undeleted Templates, not plugins or skills. Lifetime
          totals reflect recorded history, not a historical backfill. Counting pauses can leave
          permanent gaps.
        </p>
        {summary?.counterLagNote ? <p>{summary.counterLagNote}</p> : null}
        {summary?.consistencyNote ? <p>{summary.consistencyNote}</p> : null}
        <p>
          Install sources count a signed-in user or a signed-out IP address once per source per UTC
          day. Downloading three different plugins from the welcome chat on one day counts as one
          downloader and three plugin downloads. The report shows only totals; downloads made with
          telemetry disabled are not included.
        </p>
      </section>
    </div>
  );
}
