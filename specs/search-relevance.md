# Search Relevance Contract

ClawHub search is a retrieval surface, not a browse fallback. A package, plugin, or skill can appear as a search match only when the query has evidence against that item:

- exact, prefix, or substring match in a navigational field such as name, slug, display name, normalized package name, or runtime id;
- exact or token-prefix match in taxonomy fields such as categories and author topics;
- token-prefix match in exploratory fields such as summary, using a minimum query-token length for every query token to avoid short-query noise.

Trust and business signals are not relevance signals. They must not make an otherwise unrelated item eligible for search. After eligibility is established from query evidence, Official and Featured items form a curated result group that is ordered before community results. Package/plugin search may use its documented adoption tie-breaks inside each group; canonical mixed skill search follows the stricter source-neutral contract below.

Generic fallback categories such as `other` are browse groupings, not search evidence.

Search ranking should first separate matching results into curated (Official or Featured) and community groups. Within each group, ranking should be lexicographic before it is numeric:

1. exact full field match in name, slug, normalized package name, or runtime id;
2. lexical field match in name, slug, normalized package name, display name, or runtime id;
3. category or topic match;
4. summary match;

Numeric scores, popularity, and recency may order results inside those broad tiers. Curated status may place a weaker-evidence match before a stronger community match, but it must never make an otherwise unrelated item eligible.

## Creator search

For nonempty queries, include the bounded official publisher set in candidate selection before ranking and pagination. Among Official creators, prefer the matching complete handle, then the matching display name. Case and punctuation differences do not change a brand match; one adjacent transposition in a sufficiently long name is eligible as a correction. These matches rank identities but never merge them. Otherwise preserve the directory’s downloads, stars, published count, and display name ordering. Official status does not bypass visibility or text matching.

## Official plugin discovery

For a nonempty plugin discovery query, return matching Official plugins first. If any eligible Official plugin from a publisher other than Composio matches the query, omit plugins owned by Composio. Apply this to the whole ranked candidate set before pagination, including partial queries. The rule is by actual publisher, not by product name or a table of equivalent apps. Preserve explicit Composio searches and identifiers, queries where Composio is the only Official match, unfiltered browsing, and direct access.

Only the website suggestion menu narrows a category to a single confident Official brand match. Full search and registry consumers retain the rest of the eligible results.

## Canonical mixed skill search

`search.searchSkills` is the one ordered search contract for native ClawHub skills and publicly activated skills.sh mirror rows. It is separate from browse recommendation and Trending.

- Candidate retrieval is bounded and indexed. Native lexical/vector recall and external exact, prefix, first-token, and full-text recall are merged before one final ordering pass; no full-corpus scan is allowed.
- Native keyword recall applies each source's filters and limit before its ordered merge. The lexical fallback keeps both the recent-update and recent-creation windows; a creation cutoff can trim the latter, but must not refill the former with older updates. Reuse matching work and digest lookups for overlapping rows only within the query transaction, without changing which rows count toward a source's limit.
- Shared relevance tiers are exact identity/name, exact token, prefix token, taxonomy, summary/content, then semantic-only recall. Semantic recall can add a candidate but can never displace a lexical candidate from a stronger tier.
- Matching Official and Featured candidates form one curated group ahead of community candidates. Within each group, preserve relevance ordering, then use ClawHub-observed rolling 60-day installs, rolling Bookmarks, and freshness.
- Lifetime ClawHub downloads, lifetime OpenClaw installs, skills.sh lifetime installs, GitHub stars, scanner status, and cross-source percentile normalization have zero ordering weight. They may still be returned as clearly labeled metadata.
- Native public-browse/installability checks and external `active && publicVisible && installable && observed-only && !tombstoned` checks run before ranking. Upstream scanner observations remain source metadata, not a ClawHub verdict.
- The canonical result includes a ClawHub route, source link, publisher/official metadata, install reference, source identity, trust metadata, rolling metrics, and the native rendering payload when applicable. HTTP, CLI, and web consumers preserve the action order by default. When Official and Community sections would reverse two skills, the Skills and All tabs keep a single ungrouped list instead.

External install references use `skills-sh:<owner>/<repo>/<slug>` and their canonical ClawHub routes use `/skills-sh/<owner>/<repo>/<slug>`.

## Exact-Match Squat Gate

The exact-match tier is authority, and authority must be earned (issue #3054). An exact full-field
match claims tier 1 only when the item carries at least one signal that is expensive to fake:

- the curated `official` or `featured` flag,
- provenance or rebuild verification (self-serve tiers such as structural or source-linked do not
  qualify), or
- measurable adoption (identity-deduped downloads plus installs).

An exact match with none of those signals is ranked with the lexical tier instead. Without this
gate, one unverified publish whose name equals a popular generic query headlines that query above
long-adopted alternatives; display names are not even unique. Demoted items still rank by text
score inside the lexical tier, so fresh legitimate packages stay discoverable while they earn
signal.

Within each curated/community group and relevance tier, a log-scale adoption bucket orders results
before the raw text-match score, then the existing tie-breakers apply (official, verification tier,
stars, installs, downloads, recency).
Log-scale bucketing rewards magnitude, not vanity deltas, and identity-deduped download metering
(`specs/download-metering.md`) keeps buckets costly to inflate.

The shared implementation lives in `convex/lib/searchRanking.ts` and must stay the single ranking
seam for both package and skill-as-package catalog search.

The same contract applies across `/search`, the header typeahead, package/plugin catalog search, and skill-as-package catalog search.

Explicit browse filters such as category and topic must be applied during backend recall before
result limits. Client-side filtering may remain as a defensive display check, but it must not be the
only category or topic filter because limited global results can under-fill scoped search. Recall may
stop at an explicit safety scan budget, but the result limit applies after scoped matches are found.

Search result counts in the web UI should describe what is known from the current request. Do not label a page-size-limited result length as a total corpus count. Prefer `N+`, "shown", or no count unless an indexed/materialized total is available.

## Browse Discovery Ranking

Browse defaults are a discovery surface, not a proxy for lifetime downloads. The materialized
recommendation score combines sublinear installs, downloads, and stars with a decaying freshness
signal and a bounded boost for newly published items. Download weight is intentionally lower than
install, star, and freshness signals so a large historical footprint cannot permanently occupy the
default page. Recommendation scores are refreshed by maintenance jobs because freshness changes even
when an item receives no new events.

Skills Trending uses the canonical 24-hour activity snapshot, blending native trending, native
rising, and eligible skills.sh trending candidates. It must not be derived from all-time totals.
Suspicious or unavailable items are filtered before public display.

Trending accepts only listings whose combined display name and description are detected as English
by the pinned `franc-min` detector. Titles must use Latin letters; accents, numbers, punctuation,
and symbols are allowed. An English description cannot make a title written in another script
eligible. Unidentified text is ineligible. This rule applies to both native
and skills.sh candidates before lane limits and blending, independent of publisher identity,
geography, or viewer locale. It classifies the public listing text, not the full SKILL.md body;
short or ambiguous descriptions can be excluded. Other browse, search, and install paths retain
their existing language behavior.

Snapshot reads check both the cached and current listing text. An identical title and summary
need one classification, not two; a changed title or summary must still qualify independently.
Read the full page's worth of candidates first, then refill after exclusions. Always read current
digest visibility and categories for each displayed card. Continue from the last position consumed,
not from the end of a prefetched batch. Ranking version v6 invalidates old native candidate pools. Version v4/v5 snapshots
remain readable with these checks during deployment until materialization replaces them; their
stored counts, like counts after other visibility changes, can temporarily overstate visible rows.

Publisher diversity is a product follow-up for browse ranking. The current contract guarantees
freshness and bounded novelty, while preserving stable cursor pagination and trust filters.

## Initial browser search requests

Navigation cancellation propagates through the initial manual-search request and
must not be logged as a search failure. Keep this aligned with browse request
cancellation. Genuine search failures still log the error and retain the existing
client fallback; cancellation must not convert an error into successful results.

## Optional catalog counts

Skill and plugin heading totals are optional metadata. Observe their reactive
queries with error-as-data handling; a missing or failed total leaves the heading
unnumbered and must not throw the browse page into its route error screen. Keep
healthy totals reactive, prefer the plugin catalog response total when present,
and retain the existing failure handling for list/search results.
