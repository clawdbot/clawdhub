import { useConvex } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";

type InstallSource = "openclaw-welcome" | "openclaw-chat" | "openclaw-control-ui" | "openclaw-cli";

type InstallSourceSummary = {
  windowStartAt: number;
  windowEndAt: number;
  countingPaused: boolean;
  sources: {
    source: InstallSource;
    identitiesLast24h: number;
    downloadsLast24h: number;
    identitiesAllTime: number;
    downloadsAllTime: number;
    lastCountedAt: number | null;
    packages: { packageId: string; packageName: string; downloadsAllTime: number }[];
    packagesTruncated: boolean;
  }[];
  accuracyNote: string;
};

type PluginRow = {
  packageId: string;
  name: string;
  total: number;
  bySource: Map<InstallSource, number>;
  // True when a truncated source might hold installs this row cannot see.
  partial: boolean;
};

const HOUR_MS = 3_600_000;
const COLLAPSED_PLUGINS = 5;
const numbers = new Intl.NumberFormat("en-US");
// The welcome chat is the top line; the rest follow in this order.
const SOURCE_ORDER: InstallSource[] = [
  "openclaw-welcome",
  "openclaw-chat",
  "openclaw-control-ui",
  "openclaw-cli",
];
const SOURCE_LABELS: Record<InstallSource, string> = {
  "openclaw-welcome": "Welcome chat",
  "openclaw-chat": "Chat",
  "openclaw-control-ui": "Control UI",
  "openclaw-cli": "CLI",
};

function utcHourStart(now: number) {
  return Math.floor(now / HOUR_MS) * HOUR_MS;
}

/**
 * Each source reports its own top plugins; merge them into one most-installed-first list.
 * A plugin missing from a truncated source's list has an unknown count there, so its total is
 * only a minimum and the ranking can miss plugins below every source's cutoff.
 */
function pluginRows(summary: InstallSourceSummary): PluginRow[] {
  const rows = new Map<string, PluginRow>();
  for (const entry of summary.sources) {
    for (const pkg of entry.packages) {
      const row = rows.get(pkg.packageId) ?? {
        packageId: pkg.packageId,
        name: pkg.packageName,
        total: 0,
        bySource: new Map<InstallSource, number>(),
        partial: false,
      };
      row.bySource.set(entry.source, pkg.downloadsAllTime);
      row.total += pkg.downloadsAllTime;
      rows.set(pkg.packageId, row);
    }
  }
  for (const row of rows.values()) {
    row.partial = summary.sources.some(
      (entry) => entry.packagesTruncated && !row.bySource.has(entry.source),
    );
  }
  return [...rows.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

function truncatedSource(summary: InstallSourceSummary | null, source: InstallSource) {
  return summary?.sources.find((entry) => entry.source === source)?.packagesTruncated ?? false;
}

/** One-shot reads on the same 30-second cadence as the Template summary, re-run on reloadKey. */
function useInstallSources(reloadKey: number) {
  const convex = useConvex();
  const [summary, setSummary] = useState<InstallSourceSummary | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const retryRead = useRef<(() => void) | null>(null);

  useEffect(() => {
    let stopRead: (() => void) | undefined;
    const finishRead = () => {
      stopRead?.();
      stopRead = undefined;
      setRetrying(false);
    };
    const read = (retry = false) => {
      if (retry) setRetrying(true);
      if (stopRead) return;
      // The query cannot read the clock, so the page names the current UTC hour.
      const watch = convex.watchQuery(api.downloadAnalytics.getInstallSourceSummary, {
        hourStart: utcHourStart(Date.now()),
      });
      stopRead = watch.onUpdate(() => {
        let value: InstallSourceSummary | undefined;
        try {
          value = watch.localQueryResult();
        } catch {
          finishRead();
          setReadFailed(true);
          return;
        }
        if (value === undefined) return;
        finishRead();
        setSummary(value);
        setReadFailed(false);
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
  }, [convex, reloadKey]);

  return { summary, readFailed, retrying, retry: () => retryRead.current?.() };
}

export function InstallSourcesSection({ reloadKey }: { reloadKey: number }) {
  const { summary, readFailed, retrying, retry } = useInstallSources(reloadKey);
  const [showAllPlugins, setShowAllPlugins] = useState(false);
  const count = (value: number | undefined) => (value != null ? numbers.format(value) : "—");
  const sourceCounts = (source: InstallSource) =>
    summary?.sources.find((entry) => entry.source === source);
  const welcome = sourceCounts("openclaw-welcome");
  const plugins = summary ? pluginRows(summary) : [];
  const packagesTruncated = summary?.sources.some((entry) => entry.packagesTruncated) ?? false;
  const visiblePlugins = showAllPlugins ? plugins : plugins.slice(0, COLLAPSED_PLUGINS);
  const loading = !summary && !readFailed;

  return (
    <section aria-labelledby="install-sources-heading" className="flex flex-col gap-4">
      <div>
        <h2 id="install-sources-heading" className="text-base font-semibold">
          Install sources
        </h2>
        <p className="text-muted-foreground">
          Plugin downloads by the OpenClaw surface where an install started. A download does not
          confirm that installation finished.
        </p>
      </div>
      {readFailed ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-destructive">
            Could not load install sources.
            {summary ? " Showing the last loaded counts." : null}
          </p>
          <Button
            type="button"
            variant="outline"
            aria-disabled={retrying || undefined}
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
            onClick={() => {
              if (!retrying) retry();
            }}
          >
            {retrying ? "Retrying install sources…" : "Retry loading install sources"}
          </Button>
        </div>
      ) : null}
      {summary?.countingPaused ? (
        <Card>
          <p>
            Install source counting is paused. New downloads may not be recorded; totals can contain
            gaps.
          </p>
        </Card>
      ) : null}
      {loading ? <p role="status">Loading install sources…</p> : null}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2" aria-busy={loading}>
        <Card>
          <h3 className="text-sm text-muted-foreground">Welcome chat · past 24 hours</h3>
          <p className="text-4xl font-semibold tabular-nums [overflow-wrap:anywhere]">
            {count(welcome?.identitiesLast24h)}
          </p>
          <p className="text-sm text-muted-foreground">
            Welcome-chat downloaders first counted for that UTC day in the current hour or the
            previous 23 hours.
          </p>
        </Card>
        <Card>
          <h3 className="text-sm text-muted-foreground">Welcome chat · lifetime</h3>
          <p className="text-4xl font-semibold tabular-nums [overflow-wrap:anywhere]">
            {count(welcome?.identitiesAllTime)}
          </p>
          <p className="text-sm text-muted-foreground">
            Sum of daily welcome-chat downloaders since counting began. A downloader can count again
            on another day.
          </p>
        </Card>
      </div>
      <Card>
        <h3 className="text-base font-semibold">All sources</h3>
        <p className="text-sm text-muted-foreground">
          Downloaders, counted once per source per UTC day.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[320px] border-collapse text-left text-sm">
            <thead className="text-muted-foreground">
              <tr className="border-b border-[color:var(--oc-border-subtle)]">
                <th scope="col" className="py-2 pr-4 font-medium">
                  Source
                </th>
                <th scope="col" className="py-2 pr-4 text-right font-medium">
                  Past 24 hours
                </th>
                <th scope="col" className="py-2 text-right font-medium">
                  Lifetime
                </th>
              </tr>
            </thead>
            <tbody>
              {SOURCE_ORDER.map((source) => (
                <tr
                  key={source}
                  className="border-b border-[color:var(--oc-border-subtle)] last:border-b-0"
                >
                  <th scope="row" className="py-2 pr-4 font-normal">
                    {SOURCE_LABELS[source]}
                    <span className="block text-xs text-muted-foreground">{source}</span>
                  </th>
                  <td className="py-2 pr-4 text-right tabular-nums">
                    {count(sourceCounts(source)?.identitiesLast24h)}
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {count(sourceCounts(source)?.identitiesAllTime)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Card>
        <h3 className="text-base font-semibold">Plugins by source</h3>
        <p className="text-sm text-muted-foreground">
          Lifetime attributed downloads per plugin, most downloaded first.
        </p>
        {summary && plugins.length === 0 ? (
          <p role="status">No plugin downloads with a source have been recorded yet.</p>
        ) : null}
        {plugins.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[480px] border-collapse text-left text-sm">
              <thead className="text-muted-foreground">
                <tr className="border-b border-[color:var(--oc-border-subtle)]">
                  <th scope="col" className="py-2 pr-4 font-medium">
                    Plugin
                  </th>
                  {SOURCE_ORDER.map((source) => (
                    <th key={source} scope="col" className="py-2 pr-4 text-right font-medium">
                      {SOURCE_LABELS[source]}
                    </th>
                  ))}
                  <th scope="col" className="py-2 text-right font-medium">
                    Total
                  </th>
                </tr>
              </thead>
              <tbody>
                {visiblePlugins.map((plugin) => (
                  <tr
                    key={plugin.packageId}
                    className="border-b border-[color:var(--oc-border-subtle)] last:border-b-0"
                  >
                    <th
                      scope="row"
                      className="max-w-40 py-2 pr-4 font-normal [overflow-wrap:anywhere] sm:max-w-none"
                    >
                      {plugin.name}
                    </th>
                    {SOURCE_ORDER.map((source) => {
                      const installs = plugin.bySource.get(source);
                      return (
                        <td key={source} className="py-2 pr-4 text-right tabular-nums">
                          {installs != null
                            ? numbers.format(installs)
                            : truncatedSource(summary, source)
                              ? "—"
                              : "0"}
                        </td>
                      );
                    })}
                    <td className="py-2 text-right font-semibold tabular-nums">
                      {numbers.format(plugin.total)}
                      {plugin.partial ? "+" : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {plugins.length > COLLAPSED_PLUGINS ? (
          <div>
            <Button
              type="button"
              variant="outline"
              aria-expanded={showAllPlugins}
              onClick={() => setShowAllPlugins((value) => !value)}
            >
              {showAllPlugins ? "Show fewer plugins" : `Show top ${plugins.length} plugins`}
            </Button>
          </div>
        ) : null}
        {packagesTruncated ? (
          <p className="text-sm text-muted-foreground">
            Some sources list only their most downloaded plugins. A plugin outside such a list shows
            — for that source and its total is a minimum, marked +. Plugins below every source’s
            list are not shown, so this ranking may be incomplete.
          </p>
        ) : null}
      </Card>
    </section>
  );
}
