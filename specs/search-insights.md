# Staff search intelligence

ClawHub owns anonymous plugin and skill search observations, daily aggregates, and the canonical
staff report used by Management, HTTP, the admin CLI, and the weekly digest.

## Trust and meaning

- An official gap counts a completed visible response with `officialResultCount === 0`.
  Capture computes that field only from returned authoritative catalog metadata.
- Daily facts retain normalized query, UTC date, source, artifact kind, scope, category/topic
  dimensions, search count, zero-result count, and official-gap count. No identity,
  device, session, request, result snapshot, IP, or User-Agent data enters them.
- A query can have some official-gap searches and some official-result searches. The
  Official gaps filter includes it when its selected window has at least one gap.
- Weekly company intent is advisory, not provenance. Company opportunities require
  catalog scope, company_product confidence >= 0.8, and at least three official-gap
  searches. Shelf and legacy rows cannot establish a catalog-wide company opportunity.
- Current catalog enrichment uses at most three bounded public visible
  results per returned query. `metadataCheckedAt` labels its freshness. These are
  not the historical results underlying official-gap counts. Public results failing
  Featured eligibility may remain classifier context; private results are excluded.
  Featured candidates alone require clean/installable gates. Shared type-specific hydration
  owns eligibility for report results and recommendations: public installable plugin
  releases, clean public native skill versions, and an existing local Featured owner.
  External skill mirrors are explicit ineligible leads. Stable identities are
  `plugin:<package-name>`, `clawhub:<skill-id>`, and `skills-sh:<external-id>`.
  The advisory recommendation owner ranks native daily install aggregates. Search
  associations remain separate context and never change install selection. Public
  Trending keeps its own ranking contract. Nothing is automatically featured.

Management, HTTP, and CLI select `artifactKind: plugin | skill` (default plugin)
and optional `scope: catalog | shelf | legacy` (omitted means all scopes, kept
separate). Scope is part of every query row's identity. Existing rows without scope
remain legacy/unknown; no migration guesses that they searched the whole catalog.

## Featured selection

Each catalog has sixteen slots. Plugins reserve eight slots for editable editorial
choices and use eight distinct telemetry choices; skills use sixteen telemetry choices.
Editorial identities and reasons live in staff-managed data, never a source allowlist.
Unavailable or ineligible editorial entries stay pending with explicit reasons. Their
slots are never filled from telemetry and cannot publish broken cards.

Clearing an editorial choice changes only the draft. Focus moves to the Plugin name
of the choice that slides into that slot, or the preceding choice when clearing the
last slot. Clearing the only choice focuses Add editorial choice.

For the eight automatic plugin slots, rank the complete positive metered ClawHub
download population from `packageDailyStats.downloads` over the last thirty
completed UTC days. For skills, keep the native recorded install ranking. Both
break ties with the same metric in the final seven days, then stable
source-qualified identity. Search, official status and current Featured membership
contribute no bonus. Plugin installs and lifetime downloads are not inputs. The raw daily aggregate scan finishes before ranking;
only the subsequent current-metadata inspection is bounded, continuing through
ineligible leading entries until at least one hundred eligible review candidates are
found or the population ends. Reports disclose both scan and inspection coverage.

Every iteration proposes the complete set with keeps, additions, removals and the
independent membership/version/timestamp baseline. Current metadata and public
installability/security gates remain authoritative. Recent publication with positive
ranking evidence may be labeled emerging, without inventing a growth estimate. Missing
search evidence is unknown rather than zero demand.
In Management, each candidate’s evidence disclosure includes the candidate heading and slot
in its accessible name, so duplicate display names are distinguishable without changing the
visible disclosure label.

Daily facts retain their producer semantics and import provenance. Plugin downloads
measure broader metered ClawHub activity, not unique users or successful installs,
and exclude npm traffic. Successful ClawHub install reporting requires authentication
and is best-effort; recorded counts are events, not unique users or proof of a
running installation. Saved plugin recommendations using install evidence must be
regenerated; historical published lineups and weekly snapshots are not rewritten. The scan exposes its
actual collection start/end and imported dataset tags. It spans multiple query
snapshots, not one atomic database snapshot; no new metric revision store is implied.

Plugins with a canonical single category of channels, models or agent-runtimes are
excluded from Featured/Trending discovery and Featured recommendations. Official and
community tools remain eligible; other adapters are not broadly excluded. All, search,
direct access and full search-demand/company-gap reports retain those plugins. Legacy
multi-category assignments require reviewed source repair before final recommendations.

New publications enforce the sixteen-member cap transactionally per catalog. Keeping a
member preserves timestamps, audit history and notifications. Badge-table backfill
restores already persisted legacy membership, even above sixteen, without applying new
admission rules. Existing over-cap membership stays visible for curator review; no
automatic removal occurs, and new additions wait until there is capacity. Publishing
the proposed set requires Patrick's approval. The homepage default changes only after
the deployed pipeline's initial selection has been reviewed.

Staff may also select an existing public/installable skills.sh mirror entry using its
source-qualified identity. These selections occupy the same sixteen skill slots and
retain their external provenance, source label, and install route. Every public read
rechecks the mirror visibility/install gate. Selection does not import, claim, or
change the source record. Membership timestamps and actor IDs live in the bounded
`featuredSelections.externalSkills` array; removal deletes that membership while the
existing audit-log retention policy preserves the action. Native-only recommendation
publication is rejected while external selections remain, so it cannot silently
replace or exceed the mixed selection.

Public Featured shelves and browse lists show the most recently added badge first,
for both plugins and skills. A saved publication remains approval/audit evidence and
does not override that chronology. Keeping a member preserves its position; removing
and featuring it again moves it to the front. Equal badge timestamps use the badge
index's descending creation order. ClawHub returns this order before limiting or
paginating; the plugin overview exports the same order as `featuredRank` for OpenClaw.
An explicitly requested `officialFirst` grouping still preserves recency within each group.

## Aggregation and retention

`searchInsights.aggregateInternal` runs hourly. The bounded 200-row ingestion batch
uses the existing convex-helpers index-key paginator. Bucket deltas and the last
index key commit together. Native pagination's terminal cursor must not be stored
as an ingestion cursor: it would miss subsequent arrivals after an empty stream.

Raw observations always expire after 30 days. A missed aggregation window older
than that becomes an explicit query-free coverage gap, not extended raw retention.
The singleton aggregation state stores only database position, revision, and
coverage bounds, including the first skill observation. The existing singleton key
and cursor remain unchanged across the additive skill upgrade. Skill coverage never
inherits the plugin collection start. Daily facts and weekly derived classifications expire after 13
calendar months (clamped at month-end), via indexed 500-row-per-table prune batches.
There is no historical-log backfill.

## Canonical boundary

`searchInsights.get` authenticates an active admin/moderator. The internal equivalent
is for trusted HTTP/digest callers only. `GET /api/v1/search-insights` authenticates
an API token and verifies the same staff role, returning private/no-store responses.
No client-supplied user ID is accepted. The existing GET keeps its final-report
response contract and delegates to the same evidence owner as background reports.
Management and the admin CLI use the asynchronous report flow below. Management
subscribes only to the small requested generation's status, not raw observations
or high-churn aggregates.

Report bounds are complete UTC days ending at exclusive `endDay` (default today's
UTC midnight): [endDay-7d,endDay), [endDay-14d,endDay-7d), and [endDay-30d,endDay).
The data-through and coverage bounds are separate from requested window bounds.
Seven days means seven complete UTC days, not a partial-day real-time window.

Sources can be combined or selected. Output order is selected-window searches then
query code-point order. Internal digest callers can select absolute seven-day change
or official-gap count ordering. Counts/source totals cover all filtered rows before
the 1–100 output limit; `truncated` explicitly marks a shortlist. The paginated action
reads at most 400,000 daily rows holding at most 120,000 distinct scoped queries, and
fails explicitly rather than silently truncating facts. An aggregation revision change
during the read requires a refresh.

The row budget counts rows read, not pages, so it holds whatever the page size. The
query budget bounds memory, which rows alone cannot: every distinct scoped query in
the 30-day window is held until ranking. The reader therefore keeps only numeric
counters per query, a measured 210 bytes, and builds the full row for the returned
shortlist alone; 120,000 queries use about 25 MB of a 64 MB action. Holding full rows
cost about 440 bytes per query. The earlier 100,000-row budget was reached in
production in November 2026, when plugin demand across both sources passed about
173,000 daily rows and up to 86,000 distinct queries; every default plugin report then
failed. Only the artifact kind and source narrow the scan. Scope, official-gap and
intent filters apply after it. A background report that exceeds either budget ends
after one attempt with `report_scan_budget_exceeded`, because a retry reads the same
rows. Raising the query budget needs a measured memory margin; past that, the window
should be read from a per-query rollup instead of daily facts.

Weekly classification storage is an atomic <=100-query replacement per week and
artifact kind. Classification rows include scope; only catalog gaps enter the current
classifier, and a matching query in a shelf or legacy row cannot inherit that advice.
A query-free run record persists success/failure, expected/classified counts,
model/version, processing time, and capped-scope flag, including failed and empty runs.
A capped cohort is partial even when every query in that cohort was classified. The newest run
ending no later than the report window and within seven days owns classification;
failed or stale runs never fall back to older successful advice. The report still
serves deterministic counts when classification or current catalog enrichment fails.

## Background report generation

The first full production skill report took 31.6 seconds, exceeding the admin CLI's
15-second request deadline. Report generation therefore runs through the maintained
Convex Workpool component, with one whole report executing at a time. The canonical
search workers and ranking remain shared; report generation does not implement a
second search algorithm, reduce the 100-query recommendation cohort, or extend the
generic HTTP deadline.

Workpool 0.5.1 converts the 0.4.16 queue in place and preserves scheduled start
times. Large queues can briefly delay new work during conversion. The upgrade
regression verifies that a queued report stays visible, completes, and is
reused, while the existing quota window stays consumed.

For deployments still running a version earlier than 0.4.15, first deploy
0.4.15 and complete the upstream `migrations:backfillPendingStartIds` migration
on `searchReports` under a reviewed migration plan. That backfill adds queue
pointers to work enqueued before 0.4.15. See the
[Workpool 0.5 upgrade notes](https://github.com/convex/workpool/blob/v0.5.1/CHANGELOG.md#050).

Once conversion starts, keep Workpool 0.5 and its queue schema in any backend
recovery deployment. Older components cannot read the converted timestamps
and queue fields safely. If application changes need to be reverted, deploy
the application fix with the upgraded Workpool pin and verify that existing
report IDs progress to completion. Recover existing jobs by their IDs and
status before deciding whether to enqueue replacement work.

- Staff `POST /api/v1/search-insights/reports` returns a small status envelope and
  generation handle promptly, including when it reuses an already ready generation.
  `GET /api/v1/search-insights/reports/:reportId` returns its lifecycle status and,
  once ready, the existing final report shape. Every request checks current staff
  authorization and uses private/no-store responses.
- Normalized inputs identify matching requests. Concurrent starts and a retried
  start reuse their generation. Explicit refresh names `refreshOf`; retrying that
  refresh resolves to the same successor. Filter changes cannot replace the current
  view with an older request's result. Leaving a view stops waiting, not shared work.
- The CLI emits progress on stderr and one final report on stdout in JSON mode.
  `--report-id` resumes waiting, and `--refresh` creates a new generation with the
  saved filters. Each request retains the normal 15-second deadline; after five
  minutes the CLI stops waiting with a resume command, leaving shared work running.
  Pending, running, failed, expired and incomplete outcomes remain distinguishable.
  A completed Workpool item without a committed report never implies success.
- Workpool owns execution concurrency, retry and recovery. The report owner commits
  immutable evidence before returning a small completion reference. Workpool arguments,
  results and errors contain no report body, search query text, credentials or user identity.
- Private report chunks retain the full evidence ingredients, including all inspected
  search associations and adoption artifacts, rather than only the displayed candidate
  cards. Editorial choices and their revision are frozen in the same generation.
  Encoded evidence is capped at 2 MiB per report in at most eight 256 KiB chunks;
  oversize or incomplete content fails explicitly without truncating the cohort.
- On result retrieval, canonical hydration rechecks visibility, category/security
  eligibility and independent live Featured membership. The existing recommendation
  function recomputes the proposed set from those facts and the saved evidence. This
  does not rerun searches or silently add replacement search results. Saved editorial
  choices do not change on retrieval: a different current revision marks the report
  stale and requires regeneration and review before publication.
- Search association timestamps and adoption snapshot/source/ranking timestamps remain
  the original observed times. Current eligibility has its own check time. Monthly
  counts remain frozen for the report lifetime; expiration of a public Trending
  snapshot cannot invalidate independent daily install evidence. Report-v1 generations
  are explicitly unsupported after this shape upgrade and can be refreshed into v2;
  their old evidence is never reinterpreted as monthly counts.
- Report working state and chunks expire after 24 hours through indexed bounded cleanup.
  This is a deletion bound, not a freshness promise. Expired or removed generations
  cannot be revived by late result writes or callbacks.
  An open dashboard rechecks expiry and offers a fresh generation if cleanup has
  already removed its report.

Generating a report writes derived analysis working state only. It never records new
search observations, drains aggregation, changes catalog metadata or Featured badges,
stores weekly classifications, claims a digest, or contacts Hermit. The weekly producer
continues to use the shared evidence builder inside its own delivery lifecycle. Its
separate recommendation and official-gap cohorts keep their original independent bounds;
an interactive report is not a digest delivery attempt.

## Monthly digest contract

New weekly digests use v4 and preserve the entire sixteen-slot selection per catalog,
including pending plugin reservations, selection basis, reasons, baseline and removals.
Monthly period, scan and ranking metadata appear once per catalog; each card retains
its own install counts, rank and import provenance. This avoids repeating shared
metadata on all32 cards while retaining the existing30KB wire bound. Rare query text
remains suppressed and secondary query detail may be compacted; selected members are
never dropped to fit. The weekly Hermit v4 feed retains install-based rankings and evidence for both catalogs;
the staff plugin recommendation report uses downloads independently. Changing the weekly
metric requires a compatible Hermit receiver to deploy first. Already frozen weeks retain
their original payload shape and receipt hash.
Dry-run report generation never sends a digest.

## Verification and local fixtures

`convex/searchInsights.test.ts` exercises staff/public denial, HTTP parity, daily
idempotency/new arrivals, calendar-month expiry, outage coverage, classification
failure and high-confidence filtering, and public-visible metadata with separate Featured eligibility through
real Convex function boundaries. The admin CLI test launches the actual parser
against a local HTTP fixture in human and JSON modes.

`searchInsightsFixtures.seed` is internal and refuses non-loopback Convex origins.
It seeds empty, typical, or dense synthetic datasets, a local staff persona, and an
optional hashed API-token fixture for real local browser/API/CLI proof. It never
runs from production crons. These fixtures are not historical demand.

`searchInsightsFixtures.seedFeaturedLineup` creates a guarded local monthly fixture:
twenty plugins and twenty native skills, eighteen eligible entries per catalog,
category/security exclusion controls, daily install facts, and five ready plus three
pending editable editorial reservations. It returns exact generated identities and
uses the canonical editorial save owner. These are local test facts only.

At the default text size in a 320px desktop viewport, the staff page must fit
the space left by the scrollbar. The local-auth lineup test checks actual page movement: comparing
the document width with the window width alone can miss a clipped control.
The Management header keeps the full wordmark and wraps its action group when
enlarged text cannot fit beside it; the 200% text check guards that boundary.
Keyboard-focused sidebar links stay below the two-row header. This does not
change manual scrolling or reserve space for asynchronous queue counts.
