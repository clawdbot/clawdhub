import { useAction } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api } from "../../../convex/_generated/api";
import { Button } from "../ui/button";
import "./dashboardDailyReport.css";

const reader = api.publisherStats.getDaily;
type Args = FunctionArgs<typeof reader>;
type Report = FunctionReturnType<typeof reader>;
type Item = Report["items"][number];
type Source = NonNullable<Item["days"][number]["labeledDownloads"]>[number]["source"];
const sources: Record<Source, string> = {
  "openclaw-chat": "OpenClaw Chat",
  "openclaw-cli": "OpenClaw CLI",
  "openclaw-control-ui": "OpenClaw Control UI",
  "openclaw-welcome": "OpenClaw Welcome",
};
const kinds = { skill: "Skill", plugin: "Plugin", template: "Template" } as const;
const DAY = 86_400_000;
const dayString = (time: number) => new Date(time).toISOString().slice(0, 10);
function lastWeek() {
  const today = Math.floor(Date.now() / DAY) * DAY;
  return { from: dayString(today - 7 * DAY), to: dayString(today - DAY) };
}

// Mounted only for a selected membership, keyed by viewer and publisher in the route.
export function DashboardDailyReport({ handle }: { handle: string }) {
  const [initial] = useState(lastWeek);
  const [filters, setFilters] = useState<Pick<Args, "kind" | "artifact"> & typeof initial>(initial);
  const [kind, setKind] = useState<"all" | Item["kind"]>("all");
  const [source, setSource] = useState("all");
  const [error, setError] = useState("");
  // Each click requests one bounded page. Keep positions, never retained private rows.
  const [history, setHistory] = useState<string[]>([]);
  const cursor = history.at(-1);
  const readDaily = useAction(reader);
  const args = useMemo(
    () => ({ handle, ...filters, limit: 5, ...(cursor ? { cursor } : {}) }),
    [handle, filters, cursor],
  );
  const [settled, setSettled] = useState<{ args: Args; page: Report | null }>();
  useEffect(() => {
    let current = true;
    void readDaily(args).then(
      (page) => {
        if (current)
          setSettled({
            args,
            page:
              page.handle === handle && page.from === args.from && page.to === args.to
                ? page
                : null,
          });
      },
      () => {
        if (current) setSettled({ args, page: null });
      },
    );
    return () => {
      current = false;
    };
  }, [args, handle, readDaily]);
  // A previous page must disappear in the render that selects a new scope, before effects run.
  const report = settled?.args === args ? settled.page : undefined;

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (name: string) => {
      const value = data.get(name);
      return typeof value === "string" ? value.trim() : "";
    };
    const from = field("from");
    const to = field("to");
    const duration = Date.parse(to) - Date.parse(from);
    if (!Number.isFinite(duration) || duration < 0 || duration >= 30 * DAY || to > lastWeek().to) {
      setError("Choose 1–30 complete UTC days, ending no later than yesterday.");
      return;
    }
    const artifact = field("artifact");
    setError("");
    setFilters({
      from,
      to,
      ...(kind !== "all" ? { kind } : {}),
      ...(artifact ? { artifact } : {}),
    });
    setSource(field("source") || "all");
    setHistory([]);
  }
  return (
    <section className="dashboard-daily" aria-label="Daily download report">
      <header className="dashboard-daily-header">
        <h2 className="dashboard-section-title">Daily download report</h2>
        <p>Recorded downloads by artifact and UTC day. Choose up to 30 complete days.</p>
      </header>
      <form className="dashboard-daily-filters" onSubmit={apply}>
        <label>
          Artifact kind
          <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="all">All kinds</option>
            {Object.entries(kinds).map(([value, label]) => (
              <option key={value} value={value}>
                {label}s
              </option>
            ))}
          </select>
        </label>
        <label>
          Exact artifact
          <input
            key={kind}
            name="artifact"
            maxLength={512}
            disabled={kind === "all"}
            placeholder={kind === "all" ? "Choose a kind first" : "All artifacts"}
            autoComplete="off"
          />
        </label>
        <label>
          From (UTC)
          <input type="date" required name="from" defaultValue={initial.from} max={lastWeek().to} />
        </label>
        <label>
          To (UTC)
          <input type="date" required name="to" defaultValue={initial.to} max={lastWeek().to} />
        </label>
        <label>
          Plugin source
          <select
            name="source"
            key={kind}
            disabled={kind !== "all" && kind !== "plugin"}
            defaultValue="all"
          >
            <option value="all">All sources</option>
            {Object.entries(sources).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Button size="sm" type="submit" variant="outline">
          Apply filters
        </Button>
      </form>
      {error ? <p role="alert">{error}</p> : null}
      {report === null ? (
        <p role="alert">
          This report is unavailable. Check the artifact name and your publisher access.
        </p>
      ) : !report ? (
        <p role="status">Loading daily report…</p>
      ) : (
        <>
          {report.items.some((item) => item.kind === "plugin") ? (
            <p className="dashboard-daily-note">
              Labeled starts show where a plugin download began, not completed installs. Each source
              is counted separately; its counts do not add up to recorded downloads.
            </p>
          ) : null}
          {report.items.map((item) => (
            <DailyItem key={item.kind + ":" + item.artifact} item={item} source={source} />
          ))}
          {!report.items.length ? (
            <p role="status">
              {report.nextCursor || history.length
                ? "No matching artifacts on this page."
                : "No matching artifacts for this publisher."}
            </p>
          ) : null}
        </>
      )}
      {history.length > 0 || report?.nextCursor ? (
        <nav className="dashboard-daily-pages" aria-label="Report pages">
          <span>Page {history.length + 1}</span>
          <Button
            variant="outline"
            size="sm"
            disabled={!history.length}
            onClick={() => setHistory(history.slice(0, -1))}
          >
            Previous page
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!report?.nextCursor}
            onClick={() => {
              if (report?.nextCursor) setHistory([...history, report.nextCursor]);
            }}
          >
            Next page
          </Button>
        </nav>
      ) : null}
    </section>
  );
}

function DailyItem({ item, source }: { item: Item; source: string }) {
  const plugin = item.kind === "plugin";
  return (
    <article className="dashboard-daily-item" aria-label={item.artifact}>
      <header>
        <span>{kinds[item.kind]}</span>
        <h3>{item.artifact}</h3>
      </header>
      <table aria-label={item.artifact + " daily downloads"}>
        <thead>
          <tr>
            <th scope="col">Date (UTC)</th>
            <th scope="col">Recorded downloads</th>
            {plugin ? <th scope="col">Labeled starts</th> : null}
          </tr>
        </thead>
        <tbody>
          {item.days.map((day) => {
            const labels = day.labeledDownloads?.filter(
              (entry) => source === "all" || entry.source === source,
            );
            return (
              <tr key={day.date}>
                <th scope="row">
                  <time dateTime={day.date}>{day.date}</time>
                </th>
                <td>
                  {day.downloads ?? <span className="dashboard-daily-muted">Not recorded</span>}
                </td>
                {plugin ? (
                  <td>
                    {labels?.length ? (
                      labels.map((entry) => (
                        <div key={entry.source}>
                          {sources[entry.source]}: {entry.downloads}
                        </div>
                      ))
                    ) : (
                      <span className="dashboard-daily-muted">None observed</span>
                    )}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </article>
  );
}
