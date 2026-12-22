# Download Metering

## Intent

Download metrics are collected without storing raw IP addresses and without
rewriting historical download counts.

New skill and package downloads use one shared metering path. The path records
one counted download per target, identity kind, identity hash, and UTC day.

The two dedupe tables use separate digest namespaces. At the mutation boundary,
derive the stored key from the existing input digest, its kind and UTC day plus
artifact kind and ID for downloads, or the fixed label for source counts. The
latter must group packages on that surface for that day. This reduces equality
across stored rows; it is not anonymization. The transient argument in existing
queue and archive handoff paths is unchanged. Do not publish keys or use them to
join journeys. Check the old indexed key on a miss so a same-day rollout does not
recount old rows. Old rows age out normally without a migration.

### Rolling back a bucket-key change

Keep the scoped writer and both key lookups when rolling back unrelated changes.
A direct revert to a legacy-only reader resumes writing keys reusable across days
and artifacts. It cannot see counts made with scoped keys. Replaying a request in
an overlapping UTC bucket can permanently inflate daily and lifetime counts, even
after the dedupe rows expire. Do not dual-write or reconstruct old keys.

If a legacy-only rollback is unavoidable:

1. Before switching binaries, set `CLAWHUB_DOWNLOAD_METRICS_PAUSED=1` and verify
   the pause. Downloads still work. Record the start of the gap: these requests
   will not be counted or backfilled.
2. Keep counting paused until a new UTC day after the last scoped write. Let
   outstanding signed handoffs expire and queued download jobs run as no-ops.
   Check the scheduled-function queue for pending, running, and retrying
   `downloadMetrics:recordDownloadMetricInternal` jobs from overlapping days;
   never replay them into the old writer. Check that no old worker is still
   accepting handoffs. If the drain cannot be verified, stay paused and restore
   the compatible reader and writer instead of resuming the legacy build.
3. Only then lift the pause. Verify the first fresh bucket and mark the full
   affected interval as incomplete. Never treat the gap as a zero-download day.

## Publisher daily reports

Publisher reports project existing artifact-level daily counters; they do not write events. The authenticated subject must have current access to the owning publisher on each page. Staff status does not substitute for membership. Only individually authorized owned artifacts may be selected: a matching skill slug or package name alone is not authority. The API must not read source dedupe records, identify a person, expose queries, or infer a successful install or conversion from a download. Label totals are independent counts and must not be presented as a partition of downloads.

The signed-in Convex action and authenticated HTTP action sample the current UTC day on the server. They pass it to the same ownership-enforcing read query; no client supplies the clock. A fresh request uses the most recent closed days. A continuation keeps its original inclusive dates even across UTC midnight, and supplying different dates fails rather than starting a different report.

The personal skill index `by_owner_user_publisher_active_slug` is staged so production
can backfill it without blocking deployment. Until the index is ready, paginate the
existing owner or owner-and-slug index with the same row and byte limits. Discard
publisher-owned records on that page before projecting active legacy skills; never
use a filtered first-row probe to scan through an owner's organization history.
Empty pages can carry a continuation. Verify backfill completion before enabling
the index and switching the reader in a follow-up; restart old owner-range cursors
rather than interpreting them against a different ordering.

## Committed Template download events

A newly counted package download for a public, undeleted Template schedules an
internal emitter in the same transaction as its existing `packageStatEvents`
insert. A rolled-back transaction therefore cannot emit a counted event. A
repeated download in the same target/identity/UTC-day bucket creates neither a
new stat nor a new scheduled emission. Counting paused before the stat mutation
runs leaves archive serving unchanged and creates neither; already committed
counts can still finish emitting after counting is paused.

The emitter reads the committed stat and rechecks that the package still exists,
is a Template, is not private, and is not soft-deleted. A queued event becomes a
no-op if those conditions no longer hold. Skill and non-Template package
downloads do not emit this event.

The log payload is an explicit eight-field allowlist: `event`
(`template_download_counted`), `schemaVersion` (`1`), `eventId` (the committed
package stat ID), `packageId`, `packageName`, `family` (`template`), `occurredAt`
(from the stat), and `dayStart` (the UTC dedupe bucket). Never include IPs, user
IDs, identity hashes, credentials, or other listing fields. This event is
recorded download telemetry, not an installation or unique-person count.

Delivery through the existing console log stream is best-effort, not exactly
once or guaranteed lossless. Retrying/replaying the emitter preserves
`eventId`; consumers must deduplicate that ID rather than count log lines.
Visibility suppression or missing logs can make observed events lower than
committed historical counters. Do not infer or backfill past events from those
counters. This adds no public telemetry endpoint, external scheduler, or new
counter pipeline.

## Install source counts

OpenClaw labels the package download of a plugin install with the surface where the install
started: `installSource=openclaw-control-ui | openclaw-chat | openclaw-cli | openclaw-welcome`.
The label is analytics attribution only. It is not authorization, grants no access, and changes
no response. A missing or unrecognized value is ignored, the same as an unrecognized
`searchSource`, so OpenClaw and ClawHub can ship in either order. Count only code and bundle
plugins downloaded through the package download routes, never Templates or npm mirror requests.

An npm mirror tarball fetch is a download, not a completed install. It uses the same
per-package download bucket as other package routes, never writes an install or a
source count, and does not change the handling of successful install reports. Older
install totals can include mirror fetches. Do not subtract estimates from historical
counts; legacy mirror dedupe rows expire under the existing retention policy.

Source counts are a separate measurement, not a breakdown of the existing counters.
The label never reaches `recordDownloadMetricInternal`: labelled and unlabelled requests
write identical download dedupe and stat rows. Both writes use the same request timestamp, even when the first write finishes on the
next UTC day. The source mutation runs afterwards
in its own transaction, so a failure or write conflict cannot roll back a download.

`packageInstallSourceMetricDedupes` holds one row per source, package, identity kind, identity
hash, and UTC day. It uses a distinct source/day key and is pruned by the same job on the same
14-day window; source counting must not retain an identity hash any longer than download counting
does. It is the only install source table that holds an identity.

A newly inserted dedupe row is one counted download. It adds one `downloads` for the package and
for the source. If it is the identity's first row for the source that day, it also adds one
`identities` for the source. That is the top-line number: a setup that installs three plugins
from the welcome chat in one day counts once for `openclaw-welcome` and three downloads.

The counts live in five aggregate tables that hold numbers only: no identity kind, hash, user or
IP. A test pins their complete field list.

| Table                            | Grain                    | Kept                  |
| -------------------------------- | ------------------------ | --------------------- |
| `installSourceHourlyStats`       | source, UTC hour         | 14 days, same pruning |
| `installSourceDailyStats`        | source, UTC day          | permanently           |
| `installSourceTotals`            | source                   | permanently           |
| `packageInstallSourceDailyStats` | source, UTC day, package | permanently           |
| `packageInstallSourceTotals`     | source, package          | permanently           |

Lifetime figures are read from the two totals tables, never reconstructed from dedupe rows, so
pruning cannot reduce them. They start at zero when counting is deployed; there is no backfill.
The hourly table exists only for the rolling 24-hour figure and may be pruned.
`packageInstallSourceTotals` stores the package name so that reports never hydrate package
documents, which can each be up to 1 MiB.

These tables are written only for labelled downloads, so the per-download counter write the
Template report avoids does not apply to ordinary skill or package traffic. The per-source rows
are written once per counted labelled download; that contention is accepted for plugin install
volume and is isolated from the download counters.

Accepted inaccuracy, from following the per-day pattern instead of remembering identities:

- An identity counts again on each UTC day it installs from a source. Summing days gives
  identity-days, not distinct identities, and "once ever" is not available.
- An install session that crosses UTC midnight counts on both days.
- Anonymous identity is the client IP. Setups sharing an IP count once per day; one setup whose IP
  changes, or that signs in to ClawHub part-way through, counts more than once.
- A download is counted when it is served, whether or not the install then succeeds.
- Nothing is counted while download metrics are paused or when no identity is available, and
  those gaps are not backfilled.

Staff read the counts through `downloadAnalytics.getInstallSourceSummary({ hourStart })`, a session
query gated like the Template summary: a current active admin, and no moderator, ordinary user or
anonymous caller. A query cannot read the clock, so the caller passes the start of its current UTC
hour. For each of the four sources it returns identities and downloads for the last 24 hours (that
hour and the 23 before it) and for all time, plus the 25 packages with the most lifetime downloads.
Every source is always present and an absent count is `0`. Each read is bounded: at most 24 hourly
rows, one totals row and 26 package rows per source. Per-package figures are lifetime only.

Operators can also read a per-day series with
`bunx convex run downloadMetrics:getInstallSourceReportInternal '{"startDay":<ms>,"endDay":<ms>}'`
for an inclusive window of at most 31 UTC days. There is no public or HTTP surface.

## Identity Hashing

The identity hash input includes the identity kind:

```text
user:<user id>
ip:<client ip>
```

This keeps a user id and IP with the same visible string in separate hash
domains for dedupe and local diagnostics.

## Source-Attributed Counters

The dedupe table does not store user-vs-IP counters. It only gates whether a
download should emit the existing skill or package stat event. Public counters
for native ClawHub downloads still use the canonical skill download field:

```text
statsDownloads
```

Skills mirrored from skills.sh store the upstream lifetime install count
separately in `statsSkillsShInstalls`. Public skill Downloads remain scoped to
ClawHub artifact downloads:

```text
public Downloads:   statsDownloads
skills.sh installs: statsSkillsShInstalls (lifetime)
```

These values are never combined into one Downloads counter. Existing historical
ClawHub downloads remain intact, and canonical search gives lifetime downloads
and skills.sh lifetime installs zero ranking weight.

OpenClaw install telemetry remains in `statsInstallsCurrent` and
`statsInstallsAllTime`; it is not added to public Downloads. GitHub popularity
is stored in `statsGithubStars`. Existing `stars` rows and `statsStars` count
ClawHub Bookmarks and retain those storage/API names for compatibility.

Source refresh, adoption, content replacement, rollback, and GitHub
synchronization may update source metadata or newer observations, but must not
reset or rewrite any metric source. Publisher dashboards receive the attributed
source breakdown; ordinary public skill shapes expose ClawHub artifact downloads
as Downloads without manufacturing a cross-source total.

## Daily Package Graphs

Package graphs render the available `packageDailyStats` rows for the visible
30-day window and fill missing days with zero. Historical all-time counts are
not redistributed into daily rows, so the all-time total can exceed the sum of
the visible daily graph.

## Hosted archive streaming

When the Convex proxy rebuilds a zip from a signed archive manifest, the
download metric POST is best-effort. It must not be awaited on the path that
emits the first zip byte. A hung metric origin cannot stall the download.

A hosted skill archive is counted only after every declared entry has streamed
successfully and the ZIP completes. Missing storage URLs fail before signing;
storage failures during streaming abort the archive and do not emit a metric.
Cancellation before ZIP assembly completes does not emit a metric. The bounded
metric POST is registered with the request lifecycle so hosted execution can
finish it after the streamed response closes, without awaiting it on the ZIP path.

The metric capability retains its original 30-second lifetime. A healthy archive
can finish after that lifetime, but its best-effort metric is then rejected as
expired. Download completion never depends on metric acceptance; do not extend
the capability or reuse expired tokens to compensate for slow downloads.

Dashboard metrics require current publisher ownership. A personal publisher without
`linkedUserId` is accessible only when the authenticated active user's stored
`personalPublisherId` matches the requested publisher. Supplying the caller's ID
is not evidence of legacy ownership. A current `linkedUserId` takes precedence
over that legacy link, and organization access follows current membership.

## Native admin Template analytics

The authenticated admin dashboard, the new admin CLI downloads command, and
GET/POST /api/v1/admin/download-analytics share one native Convex report.
Session queries/mutations require a current active admin; HTTP uses existing
API-token authentication and rechecks the current actor role internally. No
ordinary user, moderator, anonymous caller, or caller-supplied identity can read
or refresh the report through a public API.

The rolling figure counts only download-kind packageStatEvents in the exact
[startedAt - 24 hours, startedAt) interval, including unprocessed events. Daily
buckets and completed-hour leaderboards cannot represent those boundaries.
Install/install_clear events and non-Template, private, deleted or missing
packages are excluded. Metering dedupe and its download hot path are unchanged.
Lifetime sums packages.stats.downloads over every eligible package, with no
leaderboard limit. It is not reconstructed from the seven-day retained event
window and does not rewrite existing counters or invent historical events.

The management summary labels the report completion separately from the rolling
window’s included start and excluded end. All three times are shown in UTC; the
rolling window ends when the report starts, not when it completes.

A single replaceable downloadAnalyticsReports document holds the last completed
result and a bounded in-flight cursor. A 15-minute cron or authorized refresh
starts one build; concurrent refreshes coalesce, successful builds have a
one-minute manual-refresh cooldown, and revision/page checks make duplicate
scheduled delivery harmless. Each worker transaction scans one event page
(maximum ten events and at most ten distinct canonical package hydrations) or
one package page (100 rows, 1 MiB pagination read budget). Event hydration uses
canonical documents, avoiding reliance on digest backfill completeness. Package
pages have the same byte budget, so large documents can yield short pages.
There is no per-download report write, new aggregate component, migration,
unbounded in-memory package list, or on-demand table scan in an admin read.
The summary read is one indexed report lookup plus authentication.

Publish only after both scans complete; never expose partial sums as zeros or
completed totals. No report means pending with null numbers/timestamps. A
refresh failure/30-minute timeout preserves the previous completed report and
publishes a sanitized lastError; an absent baseline remains pending/null.
Consumers compare staleAfterAt (window end plus 30 minutes) and refreshExpiresAt
against their own clock; queries do not read wall time. countingPaused describes
the current emergency switch, not a claim that the historical window had no
pauses. Stored report/build state is overwritten, not retained as report history.

This is deliberately a **multi-page observation, not an atomic snapshot**.
Eligibility is current when each page hydrates a package; packages becoming
private/deleted after hydration can remain represented until a later refresh.
Late-arriving events and changes behind a cursor may only appear next time.
Lifetime counters are observed during the package scan, not frozen at the
event windowEndAt. Their existing 15-minute processing cadence/backlog plus
report cadence add lag, so the two figures need not reconcile at one timestamp.
Lifetime scope means all history of currently eligible listings; changes in
eligibility can reduce the scoped total. Counting pauses produce real gaps and
must not be backfilled from inferred traffic.

Completed reports expose eventsScanned, packagesScanned, eligiblePackages,
eligibilityReads and pages, and log those counters plus durationMs. Validate
these work counts and real Convex read bytes/latency before increasing page
sizes or introducing a heavier aggregation pipeline. Existing processed-event
cleanup keeps seven days after processing and does not delete unprocessed work.
