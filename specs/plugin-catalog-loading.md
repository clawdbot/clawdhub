# Plugin catalog loading

Public plugin browse and search use the route loader's anonymous package API read.
In production, the first unfiltered recommended 25-card page and curated category
pages use a native fetch so they reach the public CDN. Nitro's internal proxy
dispatch bypasses that cache. Other reads retain the existing internal proxy.
Keep viewer credentials out of catalog SSR; request identity and private-package
access checks remain separate.

The anonymous default first page shares a 30-second CDN snapshot, with no browser
cache or stale-while-revalidate extension. Ranking, counts and discovery metadata
can lag changes by that bound. At origin, authenticated requests, cookies, filters,
cursors, other page sizes and errors cannot populate this default snapshot. A
cookie-only CDN request may receive the same viewer-independent public snapshot;
bearer-authenticated API reads bypass it. Detail,
artifact and install checks continue to enforce current visibility and trust.
Curated categories retain their existing separate freshness policy. Cache misses
still execute the existing origin quota and access checks.

The catalog request has a bounded ten-second deadline. Production verification of
the header-forwarding repair showed valid API responses near the former
five-second deadline and catalog SSR errors at about 5.2 seconds. A six-second
healthy response must render records rather than become an unavailable catalog.
This budget is not a performance claim or permission to wait indefinitely.

While a newer query edit is waiting for the search debounce, a completed older
navigation must not copy its query back into the input. This also preserves newly
committed IME text. Submitting or clearing cancels that pending edit normally.

Navigation cancellation still aborts immediately. Requests that exceed the full
budget still stop and render the existing API-error state; real API failures and
rate limits retain their existing behavior. Do not add retry traffic, weaken auth,
or convert failed requests into an empty successful catalog to hide latency.

Category digest installs and recommended sorts share the same indexed equality
prefixes, including explicit `isOfficial: false`. Keep channel filtering and
cursor continuation in their existing callers. Category and topic digest rows
share one field projection; only their facet keys differ. Preserve both projections
when package metadata changes.

Capability slugs describe contributions, not primary categories. Derive them from the
selected published release's manifest contracts; never infer them from a package name,
a category assignment, or a different release. The vocabulary and URL normalization
live in `clawhub-schema/pluginCapabilities`. Package writes reconcile one indexed
membership row per contributed capability. Apply all requested capabilities before
page limits, preserving category pins, sort, visibility and search ranking. Single-capability
browse fills the requested page or exhausts the candidates. For an all-of filter, a
bounded traversal may return fewer results (even none) with a continuation. Advance
the consumed candidate positions, not just the last returned item. Preserve unread
family heads so a sparse source cannot reorder the cross-family merge.

On rollout deploy the additive schema and triggers first. Before distributing filtered
links, dry-run and then run the resumable `migrations:backfillPluginCapabilities` via
`migrations:run`. Unfiltered reads remain available; filtered results may be incomplete
until the backfill finishes. No migration is scheduled by the deploy workflow. If a
historical release has neither a summary nor extracted contract data, check its stored
manifest using the existing `migrations:runPluginManifestSummaryBackfill` dry run.

Browser Back/Forward restores the number of pages previously loaded in that
history entry before scroll restoration. Keep at most 20 entry/page-count pairs
in browser memory, never plugin records or credentials. Refetch each page through
the same anonymous API and abort chain; category/sort navigations get their own
history entry state. Stop restoration on the first paging error, retaining loaded
rows and their retry cursor instead of automatically retrying failed requests.

The mobile category picker returns focus to its trigger after a selection or
Escape from inside the picker. Outside dismissal keeps focus at its destination,
so continuing with catalog search does not jump back to the category control.
