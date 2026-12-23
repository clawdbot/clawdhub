---
summary: "HTTP API reference (public + CLI endpoints + auth)."
read_when:
  - Adding/changing endpoints
  - Debugging CLI ↔ registry requests
---

# HTTP API

Base URL: `https://clawhub.ai` (default).

All v1 paths are under `/api/v1/...`.
Legacy `/api/...` and `/api/cli/...` remain for compatibility (see `DEPRECATIONS.md`).
OpenAPI: `/api/v1/openapi.json`.

## Public catalog reuse

Third-party directories may use the public read endpoints to list or search ClawHub skills. Please cache results, honor `429`/`Retry-After`, link users back to the canonical ClawHub listing (`https://clawhub.ai/<owner>/skills/<slug>`), and avoid implying ClawHub endorsement of the third-party site. Do not attempt to mirror hidden, private, or moderation-blocked content outside the public API surface.

Web slug shortcuts resolve across registry families, but API clients should use
the canonical URLs returned by read endpoints instead of reconstructing route
precedence.

### AI Catalog

Fetch `GET /.well-known/ai-catalog.json` for the directory or `GET /{handle}/ai-catalog.json` for one
publisher. Both support anonymous GET and HEAD and return
`application/ai-catalog+json` ([AI Catalog 0.9](https://ai-catalog.io/specification/)).
The homepage and publisher profiles advertise their catalog with an HTTP
`Link` header using `rel="ai-catalog"`. Revalidate saved responses with
`If-None-Match`. An unknown or inactive publisher returns 404.

Follow nested `application/ai-catalog+json` URLs: root directory, publisher-directory
shards, per-publisher directories, and artifact shards. All shard links are siblings,
not a chain of continuation pages. Treat generation IDs as opaque. Cold directories
return 503 with `Retry-After` while their membership snapshot is built. Membership
refreshes on demand after five minutes; metadata and access checks remain live. Clients should deduplicate
by identifier and version while crawling a changing registry.

- Skills use `application/agent-skills+zip`, pinned to a hosted version or a GitHub commit and content hash.
- Agent Plugins use `application/agent-plugins+zip`. A root `plugin.json` must validate against a supported
  [Agent Plugins](https://agent-plugins.org/specification) manifest schema (1.0.0 or 1.1.0).
  The package download option `format=agent-plugin` puts the manifest at the archive root;
  other package ZIP downloads retain the `package/` wrapper.
- Other entries use `application/vnd.clawhub.{kind}+zip` or `+gzip` for tarballs.
  Kinds include `openclaw-plugin`, `codex-plugin`, `claude-plugin`, `cursor-plugin`,
  and `bundle-plugin` (legacy unknown format). Templates are not included in AI Catalog.

A release can have multiple formats. Check the entry's `type` before fetching its
`url`. Discovery is not a trust or installation decision. Downloads still enforce
current access and moderation policy.

### Hosted plugin feed

`GET /v1/feeds/plugins` returns an anonymous, cacheable snapshot of official plugins.
Two optional fields on each plugin entry support filtering and ranking locally:

- `categories` is the same ordered array of canonical category slugs as in `GET /api/v1/plugins` (for example, `["documents-files", "productivity"]`).
- `downloads` is the non-negative integer from the list API’s `stats.downloads`, sampled when the feed is built. Sort it numerically in descending order for popularity; the feed itself remains ordered by entry ID. Zero is a measured count; a missing count is unknown.

Older snapshots can omit both fields. The feed normally refreshes every six hours, not on each download. Check `generatedAt` for the snapshot’s age: missed publications, cached copies, or unprocessed download events can make a count older.

## Category browse positions

Starting with CLI 0.28.3, use `--publisher <handle>` and a registry login. Older clients that send neither the publisher nor credentials receive `401` with upgrade instructions, not a request to log in again.

`GET /api/v1/packages/-/category-positions?kind=skill&category=automation&publisher=fixture-studio` returns only the selected publisher’s listings, with their one-based positions in the category’s default public browse order. Send a ClawHub API bearer token with the same publisher access required for [publisher stats](#publisher-stats). Responses use `Cache-Control: private, no-store` and `Vary: Authorization`.

All three parameters are required: `kind` (`skill`, `plugin`, or `template`), a supported `category` slug for that kind, and a `publisher` handle. Invalid parameters return `400`. Missing or invalid credentials return `401`; a caller without access to the requested publisher receives `403`.

The response contains `publisher` (the canonical lowercase handle without `@`), `kind`, `category`, `asOf` (Unix milliseconds), `complete`, and ordered `items` with `ref` and `position`. Skill refs use `@handle/slug`; plugin and template refs are canonical package names. Positions are browse ordinals, not download ranks: filtering out other publishers leaves gaps and never renumbers the remaining items. The bounded report covers at most the first 20 skills or templates, or 25 plugins. `complete: true` means the full category browse order was exhausted and verified before filtering. Even then, `items.length` is not a category total. An empty partial result means no position for this publisher was verified in the prefix examined. Clients must check that `publisher` exactly matches the requested canonical handle before displaying or forwarding results. A missing field may indicate an older registry returning global results.

## Publisher stats

`GET /api/v1/publishers/{handle}/stats` returns one page of the selected publisher’s currently owned artifacts and their recorded daily downloads. Send a ClawHub API bearer token. A personal publisher is readable only by its linked account; an organization is readable by its current publisher, admin, or owner members. Platform staff do not get access by role alone. Responses are private and must not be cached.

| Parameter         | Meaning                                                                                                                                                                                                                                                         |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `from`, `to`      | Inclusive UTC dates (`YYYY-MM-DD`), at most 30 closed days. Defaults to the last seven complete UTC days.                                                                                                                                                       |
| `kind`            | Optional: `skill`, `plugin`, or `template`.                                                                                                                                                                                                                     |
| `artifact`        | One skill slug or package name. Requires `kind`.                                                                                                                                                                                                                |
| `limit`, `cursor` | Maximum items per page (default 5, max 10) and an opaque continuation. Keep the same filters. The cursor retains both dates across UTC midnight; if supplied, dates must match. Continue until `nextCursor` is null; a short or empty page need not be the end. |

The response contains `{handle, from, to, items, nextCursor}`. Each item contains `{kind, artifact, days}`. Each day contains a UTC `date` and `downloads`: an existing daily row can record zero; null means no daily row was found, not zero demand. For plugins only, `labeledDownloads` lists recorded `{source, downloads}` counts. An empty list means no labeled downloads were observed. Labels describe where a plugin download started, not installation success. Sources are deduplicated independently: do not add them to, or subtract them from, the total downloads to infer other traffic. The report does not include searches, people, versions, or conversion rates.

## Rate limits

Enforcement model:

- Anonymous requests: enforced per IP.
- Authenticated requests (valid Bearer token): enforced per user bucket.
- If token is missing/invalid, behavior falls back to IP enforcement.
- Authenticated write endpoints should not return a bare `Unauthorized` when
  the server knows the reason. Missing tokens, invalid/revoked tokens, and
  deleted/banned/disabled accounts should each get actionable text so CLI
  clients can tell users what blocked them.

- Read: 3000/min per IP, 12000/min per key
- Write: 300/min per IP, 3000/min per key
- Download: 1200/min per IP, 6000/min per key (download endpoints)

Headers are sent only on a `429` the limiter actually denied. Admitted requests,
including ones that later fail for another reason, carry no rate-limit headers:

- Legacy compatibility: `X-RateLimit-Limit`, `X-RateLimit-Reset`, `X-RateLimit-Remaining: 0`
- Standardized: `RateLimit-Limit`, `RateLimit-Reset`, `RateLimit-Remaining: 0`
- `Retry-After`

Header semantics:

- `X-RateLimit-Reset`: absolute Unix epoch seconds
- `RateLimit-Reset`: seconds until reset (delay)
- `X-RateLimit-Remaining` / `RateLimit-Remaining`: `0` on a denied request
- `Retry-After`: seconds to wait before retry (delay)

Example `429` response:

```http
HTTP/2 429
content-type: text/plain; charset=utf-8
x-ratelimit-limit: 20
x-ratelimit-remaining: 0
x-ratelimit-reset: 1771404540
ratelimit-limit: 20
ratelimit-remaining: 0
ratelimit-reset: 34
retry-after: 34

Rate limit exceeded
```

Client guidance:

- If `Retry-After` exists, wait that many seconds before retry.
- Use jittered backoff to avoid synchronized retries.
- If `Retry-After` is missing, fallback to `RateLimit-Reset` (or compute from `X-RateLimit-Reset`).

IP source:

- Uses trusted client IP headers, including `cf-connecting-ip`, only when the
  deployment explicitly enables trusted forwarded headers.
- ClawHub uses trusted forwarding headers to identify client IPs at the edge.
- If no trusted client IP is available, anonymous requests use fallback buckets
  scoped only by rate-limit kind. These fallback buckets do not include
  caller-supplied paths, slugs, package names, versions, query strings, or other
  artifact parameters.

## Error responses

Public v1 error responses are plain text with `content-type: text/plain; charset=utf-8`.
This includes validation failures (`400`), missing public resources (`404`), auth and
permission failures (`401`/`403`), rate limits (`429`), temporary backend failures
(`503`), and blocked downloads. Clients should read the response body as a
human-readable string. A `503` with `Retry-After` is a transient backend failure
(overload, internal error, or write contention), not a validation or rate-limit
failure: retry after the hinted delay with jitter. Unknown query parameters are
ignored for compatibility, but recognized query parameters with invalid values return
`400`.

## Public endpoints (no auth)

### Plugin SDK usage

These endpoints report static SDK references in the latest eligible public release
of each code or bundle plugin. Private, deleted, unpublished, and moderation-blocked
releases are excluded. An import or call site is evidence of a dependency, not proof
that the code executed. Type dependencies also matter when changing the SDK.

All three endpoints accept `limit` (integer 1–100, default 50) and an opaque `cursor`.
Follow `nextCursor` until it is `null`, including after an empty page. Counts describe
only their page, never the whole catalog. Pages are live reads, not a frozen snapshot;
deduplicate by package and release and retry if releases change during traversal.

Usage lookup and coverage also accept `releasedSince`: an inclusive Unix timestamp
in milliseconds. This selects plugins whose **latest eligible public release** was
uploaded at or after that instant, using its immutable `createdAt` timestamp.
Public approval may happen later. Listing edits and rescan times do not change
release age.
Use the same cutoff on both endpoints so consumer counts and coverage describe the
same population. Responses echo `releasedSince` (`null` when unfiltered), and the
returned `coverageUrl` preserves it. Keep the cutoff unchanged while paging.
For a calendar-month window, calculate the UTC cutoff once before querying and
state that exact instant in the answer.

#### `GET /api/v1/sdk-usage?key=api-member%3Aapi.registerTool`

`key` is required and uses one of these canonical forms:

| Kind              | Example                                                        |
| ----------------- | -------------------------------------------------------------- |
| SDK module        | `sdk-module:openclaw/plugin-sdk/core`                          |
| SDK export        | `sdk-export:openclaw/plugin-sdk/core#definePluginEntry`        |
| Plugin API member | `api-member:api.registerTool`                                  |
| Runtime member    | `runtime-member:runtime.channel.reply.dispatchReplyFromConfig` |
| Hook              | `hook:hook.before_agent_start`                                 |
| Manifest contract | `manifest-contract:manifest.contracts.tools:example_tool`      |

Returns `{ key, items, nextCursor, counts, coverage, coverageUrl }`. Each item identifies
the package, version, release, and `releaseCreatedAt` (Unix milliseconds), followed
by the usage entry and scan metadata.
`counts` contains `{ scope: "page", distinctPlugins }`. `coverage` is the first coverage
page (up to 100 packages); follow its cursor at `coverageUrl`.

Usage entries contain `key`, `kind`, `identity`, `classification` (`runtime`, `type`,
`mixed`, or `declarative`), `referenceKinds`, `deprecationCodes`, and source `evidence`.
Each evidence item has `path`, `line`, `snippet`, and optionally `note`. ClawHub retains
up to three examples per identity; `evidenceCount` records the supplied total.
Filter on a nonempty `deprecationCodes` array for deprecated usages. Existing author
warnings and remediation remain available through the existing validation UI.

#### `GET /api/v1/sdk-usage/coverage`

Returns `{ scope: "page", counts, unresolvedReferences, items, nextCursor }`.
`counts` includes `eligible`, `complete`, `partial`, `failed`, `missing`, and `incompatible`.
Each roster item contains `packageName`, `version`, `releaseId`, `releaseCreatedAt`,
`status`, and `unknownCount`.
This lets clients reconcile which plugins were actually inspected, including plugins
with no observed SDK usage.
Coverage examines each package's current release, so historical releases do not add
pages. If a deployment invalidates a cursor, restart from the first page.

#### `GET /api/v1/sdk-usage/plugin?package=example-plugin`

`package` is required. Returns `{ packageName, version, releaseId, releaseCreatedAt, scan, items, nextCursor }`.
Missing or ineligible public plugins return `404`. A plugin without a current usable
inventory returns empty `items` and an explicit `missing`, `failed`, or `incompatible`
scan status. Inventories come from the daily Package Inspector scan, not from
publication, so a newly published release reports `missing` until that scan inspects
it. A successfully inspected plugin with no references returns `complete` and empty
`items`.

Scan metadata includes `inputKind` (`artifact` for eligible inventories), the inventory schema/analysis versions, Inspector version,
target OpenClaw version, artifact hash, completion time, coverage counters, entry and
unknown counts, and bounded unknown examples. Partial inventories expose the references
that were resolved and preserve unresolved cases. Older or failed scans cannot make a
new release appear covered.

**Interpreting zero results:** check the canonical key and finish both usage and coverage
traversals. Missing, failed, partial, incompatible, or unresolved analysis makes the
answer incomplete. Even complete coverage means only “no observed references in this
public latest-release corpus”; it does not authorize removal or establish that private,
unpublished, or dynamically selected uses do not exist.

### `GET /api/v1/search`

Query params:

- `q` (required): query string
- `limit` (optional): integer
- `category` (optional): restrict results to a skill category slug from `GET /api/v1/skills/-/categories`; works with default and exact search.
- `mode` (optional): `exact` for deterministic exact-slug matches
- `highlightedOnly` (optional): `true` to filter to highlighted skills
- `nonSuspiciousOnly` (optional): `true` to hide suspicious (`flagged.suspicious`) skills
- `nonSuspicious` (optional): legacy alias for `nonSuspiciousOnly`

Skill results may include `categories: string[]` (canonical browse slugs). An external row without a recognized stored category omits the field.

Search modes:

- Omit `mode` for the default relevance-ranked skill search.
- `mode=exact` treats `q` as an exact skill slug and bypasses native semantic/vector recall.
- Invalid `mode` values return `400 Invalid search mode`.

Response:

```json
{
  "results": [
    {
      "score": 0.123,
      "slug": "gifgrep",
      "displayName": "GifGrep",
      "summary": "…",
      "version": "1.2.3",
      "updatedAt": 1730000000000,
      "ownerHandle": "openclaw",
      "owner": {
        "handle": "openclaw",
        "displayName": "OpenClaw",
        "image": "https://example.com/avatar.png"
      }
    }
  ]
}
```

Notes:

- Results are returned in relevance order (embedding similarity + exact slug/name token boosts + a small popularity prior).
- Relevance is stronger than popularity. A precise slug or display-name token match can outrank a looser match with much stronger engagement.
- ASCII text is tokenized on word and punctuation boundaries. For example, `personal-map` contains a standalone `map` token, while `amap-jsapi-skill` contains `amap`, `jsapi`, and `skill`; searching for `map` therefore gives `personal-map` a stronger lexical match than `amap-jsapi-skill`.
- Popularity is log-scaled and capped. High-engagement skills can rank lower when the query text is a weaker match.
- Suspicious or hidden moderation state can remove a skill from public search depending on caller filters and current moderation status.

Publisher discoverability guidance:

- Put the terms users will literally search for in the display name, summary, and tags. Use a standalone slug token only when it is also a stable identity you want to keep.
- Do not rename a slug just to chase one query unless the new slug is a better long-term canonical name. Old slugs become redirect aliases, but the canonical URL, displayed slug, and future search digests use the new slug.
- Rename aliases preserve resolution for old URLs and installs that resolve through the registry, but search ranking is based on the canonical skill metadata after the rename has indexed. Existing stats stay with the skill.
- If a skill is unexpectedly invisible, check moderation state first with `clawhub inspect @owner/slug` while logged in before changing ranking-related metadata.

### `GET /api/v1/trending?kind=skills`

Use this mixed-source, ranked feed for the skill discovery overview. Each `items[]` row may include `categories: string[]` using the browse slugs below. This adds no client-side detail requests: group the current page using those slugs and leave unclassified external rows ungrouped. Keep the feed order, cursor, `source`, `install`, and trust metadata unchanged. Use the category-filtered skills list for full category browsing, not a filter over one Trending page.

### `GET /api/v1/skills/-/categories`

Returns `{ "categories": [...] }` in the same display order as the Skills directory, including Other. Each entry has `slug`, `label`, `description`, and a Lucide `icon` key. This is the public taxonomy, not a count of available skills. Use the returned slug with list or search, for example `GET /api/v1/skills?category=research&limit=10` or `GET /api/v1/search?q=notes&category=research`.

### `GET /api/v1/skills`

Query params:

- `limit` (optional): integer (1–200)
- `cursor` (optional): pagination cursor for any non-`trending` sort
- `sort` (optional): `updated` (default), `recommended` (alias: `default`), `createdAt` (alias: `newest`), `downloads`, `stars` (alias: `rating`), `name`, legacy install aliases `installsCurrent`/`installs`/`installsAllTime` map to `downloads`, `trending`
- `category` (optional): filter by a canonical skill category; invalid slugs or combining `category` with `prefix` return `400`. Keep the category and sort fixed when following `nextCursor`. Bounded category reads may return a short or empty page with a continuation.
- `owner` (optional; alias: `ownerHandle`): list one publisher’s public profile skills, most recently updated first. Handles are case-insensitive and may start with `@`. Supports `limit`, `cursor`, and `sort=updated`; other sorts, `category`, `prefix`, or `nonSuspiciousOnly=true` return `400`. Keep the same owner when continuing.
- `prefix` (optional): literal skill-slug prefix; results use ascending slug order and require `sort=name` when `sort` is supplied
- `nonSuspiciousOnly` (optional): `true` to hide suspicious (`flagged.suspicious`) skills
- `nonSuspicious` (optional): legacy alias for `nonSuspiciousOnly`

Invalid `sort` values return `400`.

Notes:

- Example: `GET /api/v1/skills?owner=openclaw&limit=10`. The response includes the normalized `owner` alongside `items` and `nextCursor`. An unknown, unavailable, or public-skill-less publisher gets the same empty result for the requested handle. Authentication does not expand visibility. Older servers ignore this filter: clients must check the response’s `owner` before treating it as a publisher inventory.
- `recommended` uses engagement and recency signals.
- `trending` ranks by installs in the last 7 days (telemetry-based).
- `createdAt` is stable for new-skill crawls; `updated` changes when existing skills are republished.
- Each item includes canonical browse `categories` (string slugs); older deployments may omit the field.
- Each item is identified by the owner-qualified pair `ownerHandle/slug`; slugs are not globally unique across publishers.
- `latestVersion` is always present. It is `null` when the skill has no public version.
- Prefix listing is complete across pages: keep following `nextCursor` until it is `null`.
- When `nonSuspiciousOnly=true`, cursor-based sorts may return fewer than `limit` items on a page because suspicious skills are filtered after page retrieval.
- Use `nextCursor` to continue pagination when present. A short page does not by itself mean end-of-results.

Response:

```json
{
  "items": [
    {
      "ownerHandle": "steipete",
      "slug": "gifgrep",
      "displayName": "GifGrep",
      "summary": "…",
      "topics": ["Productivity"],
      "tags": { "latest": "1.2.3" },
      "stats": {},
      "createdAt": 0,
      "updatedAt": 0,
      "latestVersion": { "version": "1.2.3", "createdAt": 0, "changelog": "…" },
      "metadata": { "os": ["macos"], "systems": ["aarch64-darwin"] }
    }
  ],
  "nextCursor": null
}
```

### `GET /api/v1/skills/{slug}`

Response:

```json
{
  "skill": {
    "slug": "gifgrep",
    "displayName": "GifGrep",
    "summary": "…",
    "topics": ["Productivity"],
    "tags": { "latest": "1.2.3" },
    "stats": {},
    "createdAt": 0,
    "updatedAt": 0
  },
  "latestVersion": { "version": "1.2.3", "createdAt": 0, "changelog": "…" },
  "metadata": { "os": ["macos"], "systems": ["aarch64-darwin"] },
  "owner": { "handle": "steipete", "displayName": "Peter", "image": null },
  "moderation": {
    "isSuspicious": false,
    "isMalwareBlocked": false,
    "verdict": "clean",
    "reasonCodes": [],
    "summary": null,
    "engineVersion": "v2.0.0",
    "updatedAt": 0
  }
}
```

Notes:

- Old slugs created by owner rename/merge flows resolve to the canonical skill.
- `metadata.os`: OS restrictions declared in skill frontmatter (e.g. `["macos"]`, `["linux"]`). `null` if not declared.
- `metadata.systems`: Nix system targets (e.g. `["aarch64-darwin", "x86_64-linux"]`). `null` if not declared.
- `metadata` is `null` if the skill has no platform metadata.
- `moderation` is included only when the skill is flagged or the owner is viewing it.

### `GET /api/v1/skills/{slug}/moderation`

Returns structured moderation state.

Response:

```json
{
  "moderation": {
    "isSuspicious": true,
    "isMalwareBlocked": false,
    "verdict": "suspicious",
    "reasonCodes": ["suspicious.dynamic_code_execution"],
    "summary": "Detected: suspicious.dynamic_code_execution",
    "engineVersion": "v2.0.0",
    "updatedAt": 0,
    "legacyReason": null,
    "evidence": [
      {
        "code": "suspicious.dynamic_code_execution",
        "severity": "critical",
        "file": "index.ts",
        "line": 3,
        "message": "Dynamic code execution detected.",
        "evidence": ""
      }
    ]
  }
}
```

Notes:

- Owners and moderators can access moderation details for hidden skills.
- Public callers only get `200` for already-flagged visible skills.
- Evidence is redacted for public callers and only includes raw snippets for owners/moderators.

### `POST /api/v1/skills/{slug}/report`

Report a skill for moderator review. Reports are skill-level, optionally linked
to a version, and feed the skill report queue.

Auth:

- Requires an API token.

Request:

```json
{ "reason": "Suspicious install step", "version": "1.2.3" }
```

Response:

```json
{
  "ok": true,
  "reported": true,
  "alreadyReported": false,
  "reportId": "skillReports:...",
  "skillId": "skills:...",
  "reportCount": 1
}
```

### `GET /api/v1/skills/-/reports`

Moderator/admin endpoint for skill report intake.

Query params:

- `status` (optional): `open` (default), `confirmed`, `dismissed`, or `all`
- `limit` (optional): integer (1-200)
- `cursor` (optional): pagination cursor

Response:

```json
{
  "items": [
    {
      "reportId": "skillReports:...",
      "skillId": "skills:...",
      "skillVersionId": "skillVersions:...",
      "slug": "gifgrep",
      "displayName": "GifGrep",
      "version": "1.2.3",
      "reason": "Suspicious install step",
      "status": "open",
      "createdAt": 1730000000000,
      "reporter": {
        "userId": "users:...",
        "handle": "reporter",
        "displayName": "Reporter"
      },
      "triagedAt": null,
      "triagedBy": null,
      "triageNote": null
    }
  ],
  "nextCursor": null,
  "done": true
}
```

### `POST /api/v1/skills/-/reports/{reportId}/triage`

Moderator/admin endpoint for resolving or reopening skill reports.

Request:

```json
{ "status": "confirmed", "note": "Reviewed and hid affected version.", "finalAction": "hide" }
```

`note` is required for `confirmed` and `dismissed`; it may be omitted when
setting `status` back to `open`. Pass `finalAction: "hide"` with a triaged
report to hide the skill in the same auditable workflow.

### `GET /api/v1/skills/{slug}/versions`

Query params:

- `limit` (optional): integer
- `cursor` (optional): pagination cursor

### `GET /api/v1/skills/{slug}/versions/{version}`

Returns version metadata + files list.

- `version.security` includes normalized scan verification status and scanner details
  (SkillSpector + ClawScan), when available.

### `GET /api/v1/skills/{slug}/versions/{version}/publication`

Returns the exact version's publication status to an authenticated skill owner,
current organization owner/admin/publisher, or moderator. Use an API bearer token
and `ownerHandle=<publisher>` to select the publisher explicitly. Anonymous or
invalid/revoked credentials return `401`; unauthorized callers, missing versions
and deleted versions return `404`. Responses use `Cache-Control: private, no-store`.

```json
{
  "skill": { "slug": "example", "displayName": "Example" },
  "publication": {
    "version": "2.0.0",
    "stage": "checks_failed",
    "retrying": true,
    "updatedAt": 1700000000000,
    "checks": { "trufflehog": "clean", "clawscan": "failed" }
  }
}
```

Stages are `pending_checks`, `checks_failed`, `checks_incomplete`,
`ready_to_finalize`, `finalizing`, `failed`, `blocked`, `expired`, `unavailable`
and `published`. `checks_failed` means a required check could not complete;
`checks_incomplete` means required supporting evidence is missing. `retrying`
means the retained upload is awaiting another attempt, so another version is not
needed. `unavailable` means no trustworthy matching attempt was found. Completed
or legacy published versions return `published` without old attempt checks.

Only safe stage/check values are returned. Worker errors, findings, attempt IDs,
artifact fingerprints and storage IDs remain private. Publication status does not
grant file, download or installation access; ordinary version reads keep their
existing public visibility rules. Retrieve any stored report with
`clawhub scan download @owner/slug --version <version>`, and contact
[support](https://github.com/openclaw/clawhub/issues/new) with the exact version
for recovery or an appeal. This read does not start a rescan or release a version.

### `GET /api/v1/skills/{slug}/scan`

Returns security scan verification details for a skill version.

Query params:

- `version` (optional): specific version string.
- `tag` (optional): resolve a tagged version (for example `latest`).

Notes:

- If neither `version` nor `tag` is provided, uses the latest version.
- Includes normalized verification status plus scanner-specific details.
- `security.hasScanResult` is `true` only when a scanner produced a definitive verdict (`clean`, `suspicious`, or `malicious`).
- `moderation` is a current skill-level moderation snapshot derived from the latest version.
- When querying a historical version, check `moderation.matchesRequestedVersion` and `moderation.sourceVersion` before treating `moderation` and `security` as the same version context.

### `POST /api/v1/skills/-/scan`

Authenticated submit endpoint for new ClawScan jobs.

Local upload scans are no longer supported. Requests using
`multipart/form-data` or `{ "source": { "kind": "upload" } }` return `410`.

Published scans use JSON:

```json
{
  "source": { "kind": "published", "slug": "gifgrep", "version": "1.2.3" },
  "update": false
}
```

Notes:

- Scan request payloads and downloadable reports expire from the scan-request store after the retention window.
- Published scans require owner/publisher management access, or platform moderator/admin authority.
- Published scans write back only when `update: true` and the scan completes successfully.
- Response is `202` with `{ "ok": true, "scanId": "...", "jobId": "...", "status": "queued", "sourceKind": "published", "update": false, "queue": { "queuedAhead": 0, "queuedAheadIsEstimate": false, "position": 1, "running": 0, "runningIsEstimate": false, "note": "Scans are asynchronous and may take time to complete." } }`.
- Scan jobs are asynchronous. Manual scan requests are prioritized ahead of normal publish/backfill work, but completion still depends on worker availability.

### `GET /api/v1/skills/-/scan/{scanId}`

Authenticated poll endpoint for a submitted scan.

- Returns queued/running/succeeded/failed status.
- Returns `queue.queuedAhead` and `queue.position` while queued so clients can show how many prioritized manual scans are ahead of the request. Very large queues are bounded and reported with `queuedAheadIsEstimate: true`.
- When available, `report` contains `aig`, `clawscan`, and `skillspector` sections.
- Failed scan jobs return `status: "failed"` with `lastError`.

### `GET /api/v1/skills/-/scan/{scanId}/download`

Authenticated report archive endpoint.

- Requires a succeeded scan; non-terminal scans return `409`.
- Returns a ZIP with `manifest.json`, `clawscan.json`, `endor.json`, `skillspector.json`, and `README.md`.

### `GET /api/v1/skills/-/scan/download/{name}?version=<version>&kind=skill|plugin`

Authenticated stored report archive endpoint for submitted versions.

- Requires owner/publisher management access to the skill or plugin, or platform moderator/admin authority.
- Returns stored scan results for the exact submitted version, including blocked or hidden versions.
- `kind` defaults to `skill`; use `kind=plugin` for plugin/package scans.
- Returns the same ZIP shape as scan-request downloads.

### `POST /api/v1/packages/-/scan/batch`

Admin-only bulk ClawScan rescan for active code/bundle plugins' latest releases.
Accepts `{ "mode": "all-active-latest", "cursor": null, "batchSize": 10, "dryRun": true }`.
The backend caps pages at 10 package rows. Deleted/non-plugin packages and
missing/deleted/revoked latest releases are skipped. Existing active jobs are
preserved; other eligible releases receive a lowest-priority `bulk-rescan` job.

Returns `ok`, `mode`, `queued`, `alreadyQueued`, `skipped`, `jobIds`, `nextCursor`,
`done`, and `sampleNames`. Dry runs return would-queue counts with empty `jobIds`
and create no jobs or batch audit entries. Resume with `nextCursor`; catalog
pagination uses stable creation order. Wait for the batch before submitting the
next page. Existing successful scans are eligible, regardless of AIG coverage.

### `POST /api/v1/packages/-/scan/batch/status`

Admin-only job status aggregate. Accepts `{ "jobIds": ["..."] }` (at most 200).
Returns `ok`, `total`, `queued`, `running`, `succeeded`, `failed`, `missing`,
`terminal`, `done`, and `failedJobIds`. `done` means no jobs remain queued/running;
check `failed` and `missing` before reporting success. Duplicate IDs count once.

### `POST /api/v1/skills/-/scan/batch`

Admin-only canonical batch rescan route. It accepts the same payload shape as legacy `POST /api/v1/skills/-/rescan-batch`.

For recoverable campaigns, save a unique `requestId` before sending each batch.
It accepts 1–128 letters, digits, dots, underscores, colons or hyphens and is
scoped to the authenticated administrator. Repeating the same request returns
the original receipt and job IDs, including after those jobs become terminal.
Reusing the ID with a different cursor, normalized batch size, mode or expected
version list fails. Dry runs do not reserve request IDs.

Optional `expectedVersionIds` (at most 100) is the ordered list of eligible
version IDs in the captured page. If the current page differs, the whole enqueue
rolls back. A saved receipt is replayed before checking current page contents.
Keep the original request parameters when recovering a lost response.

### `POST /api/v1/skills/-/scan/batch/jobs`

Admin-only, read-only job history for an exact skill version. Accepts
`{ "versionId": "...", "cursor": null }`. Returns `ok`, `jobs`, `nextCursor`
and `done`. Each job has `jobId`, `versionId`, `source`, `status`, `createdAt`,
`updatedAt` and nullable `completedAt`. Follow `nextCursor` until `done` before
concluding that a legacy enqueue created no jobs. This endpoint does not retry
or replace jobs and does not expose worker lease credentials.

### `POST /api/v1/skills/-/scan/batch/status`

Admin-only canonical batch status route. It accepts `{ "jobIds": ["..."] }` and returns the same aggregate counters as legacy `POST /api/v1/skills/-/rescan-batch/status`.

### `GET /api/v1/skills/{slug}/verify`

Returns the Skill Card verification envelope used by `clawhub skill verify` and
`openclaw skills verify`.

If card regeneration fails, the previously attached card remains available. Existing bundle fingerprints continue to resolve after successful regeneration.

Query params:

- `ownerHandle` (optional): publisher handle for owner-qualified resolution. Use this when multiple publishers share the slug.
- `version` (optional): specific version string.
- `tag` (optional): resolve a tagged version (for example `latest`).

Notes:

- `ownerHandle` is normalized by trimming whitespace, removing leading `@` characters, and lowercasing.
- `ok` is `true` when the selected version is not malware-blocked by moderation and ClawScan verification is clean.
- A missing Skill Card does not affect `ok`, `decision`, or `reasons`. Automatic card generation is retired, so most releases have no card. `card.available` still reports whether a generated card matching this release exists, and `card.url` serves it when it does. Servers before this change reported `card.missing` as a failing reason; clients can ignore that reason.
- Skill identity, publisher identity, and selected version metadata are top-level envelope fields (`slug`, `displayName`, `publisherHandle`, `version`, `resolvedFrom`, `tag`, `createdAt`) so shell automation can read them without unpacking nested wrappers.
- `security` is the top-level ClawScan/security verdict. Automation should key off `ok`, `decision`, `reasons`, and `security.status`.
- `security.scannerReports.aig` contains the complete upstream A.I.G SARIF JSON, and `security.scannerReports.skillspector` contains the complete upstream SkillSpector JSON, including completeness, limitations, findings, and scanner-specific metadata. These reports are supporting evidence; they do not override the ClawScan verdict or verification exit codes.
- Verification returns scanner details only under `security.scannerReports`; it does not include duplicate `security.signals` summaries or a top-level `scannerReports` field.
- Each raw report is `null` when it was not retained for the selected scan. Older scans require a rescan to populate it. While a rescan is committing, reports are withheld if they no longer match the stored scanner summaries. No findings or strings are truncated in these raw reports.
- Raw reports are included by default and can make verification output substantially larger. CI can select only the existing verdict fields when needed (for example, `jq '{ok, decision, reasons}'`).
- `provenance` is `server-resolved-github-import` only when ClawHub resolved and stored a GitHub repo/ref/commit/path during publish or import; otherwise it is `unavailable`.

### `POST /api/v1/skills/-/security-verdicts`

Returns current compact security verdicts for exact skill versions. This
collection endpoint is intended for clients that already know which installed
ClawHub skill versions they need to display, such as OpenClaw Control UI.

Request:

```json
{
  "items": [
    { "slug": "gifgrep", "ownerHandle": "steipete", "version": "1.2.3" },
    { "slug": "gifgrep", "ownerHandle": "another-publisher", "version": "1.2.3" }
  ]
}
```

Notes:

- `ownerHandle` is optional. When present, it selects that publisher's skill before exact-version resolution; omitting it preserves legacy unqualified slug resolution.
- Owner handles are normalized by trimming whitespace, removing leading `@` characters, and lowercasing.
- `items` must contain 1-100 unique `{ ownerHandle?, slug, version }` combinations. The same slug and version may appear under different owners.
- Qualified success and failure items echo the normalized owner as `requestedOwnerHandle`; unqualified items omit that field.
- Results are per item; one missing skill, owner-qualified skill, or version does not fail the whole response.
- The response is security-only. It does not include Skill Card data, generated card status, artifact file lists, or detailed scanner payloads.
- Successful items include top-level `overview`, the canonical audit-page text composed from the ClawScan summary and guidance. Install clients may present this text without reconstructing it from scanner fields.
- `security.signals` contains status-level supporting evidence only; use `/scan` or the ClawHub security-audit page for full scanner details.
- Skill Card absence does not affect this endpoint's `ok`, `decision`, or `reasons`; clients should read installed `skill-card.md` locally when they need card content.
- Use `/verify` when you need the single-skill Skill Card verification envelope, `/card` when you need generated card markdown, and `/scan` when you need detailed scanner data.

Response:

```json
{
  "schema": "clawhub.skill.security-verdicts.v1",
  "items": [
    {
      "ok": true,
      "decision": "pass",
      "reasons": [],
      "requestedSlug": "gifgrep",
      "requestedOwnerHandle": "steipete",
      "slug": "gifgrep",
      "displayName": "GifGrep",
      "publisherHandle": "steipete",
      "publisherDisplayName": "Peter",
      "requestedVersion": "1.2.3",
      "version": "1.2.3",
      "createdAt": 0,
      "checkedAt": 0,
      "skillUrl": "https://clawhub.ai/steipete/skills/gifgrep",
      "securityAuditUrl": "https://clawhub.ai/steipete/skills/gifgrep/security-audit?version=1.2.3",
      "overview": "ClawScan found no material security concerns.\n\nUse least-privileged credentials when configuring this skill.",
      "security": {
        "status": "clean",
        "passed": true,
        "signals": {
          "skillSpector": null,
          "dependencyRegistry": null
        }
      }
    },
    {
      "ok": false,
      "decision": "fail",
      "reasons": ["version.not_found"],
      "requestedSlug": "missing-version",
      "requestedOwnerHandle": "another-publisher",
      "requestedVersion": "1.0.0",
      "error": { "code": "version_not_found", "message": "Version not found" },
      "security": null
    }
  ]
}
```

### `GET /api/v1/skills/{slug}/file`

Returns exact stored file bytes as a download. Add `preview=1` to request a bounded escaped-text
preview; any file with valid UTF-8 bytes can be previewed, regardless of its extension or MIME
metadata.

Query params:

- `path` (required)
- `version` (optional)
- `tag` (optional)
- `preview=1` (optional; returns `text/plain` or `415` when the bytes are not valid UTF-8)

Notes:

- Defaults to latest version.
- Raw download limit: 10MB.
- Text preview limit: 200KB.

### `GET /api/v1/packages`

Unified catalog endpoint for:

- skills
- code plugins
- bundle plugins
- experimental whole-agent Templates

Query params:

- `limit` (optional): integer (1–100)
- `cursor` (optional): pagination cursor
- `family` (optional): `skill`, `code-plugin`, `bundle-plugin`, or `template`
- `channel` (optional): `official`, `community`, or `private`
- `isOfficial` (optional): `true` or `false`
- `sort` (optional): `updated` (default), `recommended`, `trending`, `downloads`, legacy alias `installs`
- `category` (optional): plugin or Template category filter. For plugins, scope
  the request to plugin packages (`/api/v1/plugins`,
  `/api/v1/code-plugins`, `/api/v1/bundle-plugins`, or package endpoints with
  `family=code-plugin`/`family=bundle-plugin`). Controlled categories and
  legacy v1 filter aliases are documented under `GET /api/v1/plugins`. With
  `family=template`, use a [Template category](./templates.md), `other`, or a
  removed Template category (`personal`, `governance`, `finance`, `people`);
  unrecognized categories are rejected.

Notes:

- Invalid values for `family`, `channel`, `isOfficial`, `featured`,
  `highlightedOnly`, or `sort` return `400`. Unknown query parameters are ignored.
- `GET /api/v1/code-plugins` and `GET /api/v1/bundle-plugins` remain fixed-family aliases.
- Skill entries stay backed by the skill registry and can still be published only through `POST /api/v1/skills`.
- `POST /api/v1/packages` publishes code-plugin, bundle-plugin, and Template releases;
  Templates require an already-built exact `.tgz` artifact and its expected SHA-256.
- Anonymous callers only see public package channels.
- List/search defaults to public, published plugin packages, including for authenticated callers.
- Explicit `channel=private` returns published private packages the authenticated caller can read.
- Reservations, unpublished, deleted, and blocked plugin packages are excluded from list/search.
- Plugin catalog items expose `ownerOfficial` for the current publisher badge, separately
  from package `isOfficial` and `channel`. Publisher badges do not change official-only
  filtering or package endorsement.

### `GET /api/v1/packages/search`

Unified catalog search across skills, plugin packages, and Templates.

Query params:

- `q` (required): query string
- `limit` (optional): integer (1–100)
- `family` (optional): `skill`, `code-plugin`, `bundle-plugin`, or `template`
- `channel` (optional): `official`, `community`, or `private`
- `isOfficial` (optional): `true` or `false`
- `category` (optional): plugin or Template category filter. For plugins, scope
  the request to plugin packages. Controlled categories and legacy v1
  filter aliases are documented under `GET /api/v1/plugins`. With
  `family=template`, use a [Template category](./templates.md), `other`, or a
  removed Template category (`personal`, `governance`, `finance`, `people`);
  unrecognized categories are rejected.

Notes:

- Invalid values for `family`, `channel`, `isOfficial`, `featured`, or
  `highlightedOnly` return `400`. Unknown query parameters are ignored.
- Anonymous callers only see public package channels.
- Search defaults to public, published plugin packages, including for authenticated callers.
- Explicit `channel=private` returns published private packages the authenticated caller can read.
- Reservations, unpublished, deleted, and blocked plugin packages are excluded from search.

### `GET /api/v1/plugins`

Plugin-only catalog browse across code-plugin and bundle-plugin packages.

Query params:

- `limit` (optional): integer (1-100)
- `cursor` (optional): pagination cursor
- `isOfficial` (optional): `true` or `false`
- `sort` (optional): `recommended` (default), `trending`, `downloads`, `updated`, legacy alias `installs`
- `featured` (optional): `true` returns Featured plugins in newest-featured order,
  regardless of `sort`. Removing and re-featuring a plugin moves it to the front;
  retaining an existing selection preserves its position.
- `category` (optional): plugin category filter. The active browse values are
  returned by `GET /api/v1/plugins/categories`, including their descriptions and
  icons. The 23 categories cover core configuration surfaces and product uses,
  including Computer use after Web for interactive desktop/browser control.
  Retired values `tools`, `runtime`, and `gateway` remain readable for existing
  metadata and links, but do not appear in the active browse list.
- `capabilities` (optional): comma-separated manifest capability slugs. A plugin must
  declare **all** recognized capabilities on its selected release; unknown slugs
  are ignored. For example, `GET /api/v1/plugins?category=web&curated=true&sort=downloads&capabilities=web-fetch,web-search`.
  Keep the same filters on each request with `cursor=<nextCursor>`. The web browse
  page accepts the same slugs at `/plugins?category=web&capabilities=web-fetch`.
- `curated` (optional): `true` requires `category` and `sort=downloads`, and cannot
  be combined with `featured` or `officialFirst`. Eligible canonical package pins
  come first in configured order, then unpinned official plugins, then community
  plugins. Each unpinned tier sorts by downloads descending and canonical name
  ascending, consistently across pages and both plugin families, before the page
  limit. Official status uses the public catalog classification, including current
  official organization badges. Pins appear once even when official. Category browse
  started without an overview `previewCursor` retains all listing languages. The
  response includes category metadata with optional ordered `pinnedPackages`.
  Without a capability filter, follow a non-null `nextCursor` even if a bounded scan returns an empty page.

Every plugin in `items` includes `capabilities: string[]`, whether or not the request filters by capability.
This is the complete list of recognized slugs contributed by its selected published release (for example,
`["tools", "web-fetch", "web-search"]`), or `[]` if it contributes none. Older servers can omit the field.
With one recognized capability, the page fills `limit` or exhausts the matching results.
With multiple recognized capabilities (all-of), a page may contain fewer than `limit` items,
including zero, when the server reaches its per-request scan budget. This is HTTP 200: follow
any non-null `nextCursor` with the same filters to continue from the saved position. Only
`nextCursor: null` means the traversal is complete; do not stop based on the item count.

Legacy v1 filter aliases remain accepted on read endpoints:

- `mcp-tooling`, `data`, and `automation` resolve to `tools`.
- `observability` and `deployment` resolve to `gateway`.
- `dev-tools` resolves to `runtime`.

`trending` ranks activity in the latest 24 completed UTC hours, refreshed hourly.
Its score is downloads plus three times net installs, with negative net installs
clamped to zero. Trending items expose window metrics in the optional `trending24h`
object: downloads, net installs, and `windowStart`/`windowEnd` timestamps in
milliseconds (start inclusive, end exclusive). Regular `stats` fields are unchanged;
`stats.downloads` remains the lifetime download total. During upgrade, the existing leaderboard remains available
without window metrics until the first 24-hour snapshot is ready.
On the unified `/api/v1/packages` endpoint it is plugin-only; use
`/api/v1/skills?sort=trending` for the skill catalog.

Legacy aliases are not accepted as stored or author-declared category values.

### `GET /api/v1/plugins/overview`

Returns the bounded data needed to render the plugin marketplace home page in
one cacheable request: the canonical category metadata plus the union of the
top eight Featured, Trending, and curated plugins for each category. Category
shelves resolve eligible canonical pins in configured order, then unpinned official
plugins, then community plugins, before the eight-card limit. Each unpinned tier
sorts by downloads descending and canonical package name ascending. Models pin only
OpenAI, Anthropic, and Google. Other is omitted from homepage sections. Homepage
discovery applies English-listing eligibility before filling its limits; complete
category browse, search, and direct lookup retain all listing languages.
Each category shelf may use up to four bounded selection queries. A sparse shelf
can return fewer than eight cards at that limit. Its preview cursor, when requested,
continues the selection without delaying other shelves.
Items may include `featured` and `trending` markers.
Marked items also include their zero-based `featuredRank` or `trendingRank`, so
clients preserve each shelf's independent order after deduplicating metadata.
Featured ranks follow newest-featured order, matching `GET /api/v1/plugins?featured=true`.

Request `?previewCursors=true` to include an opaque `previewCursor` on each
category whose English shelf may have more results. Pass it as `cursor` to
`GET /api/v1/plugins?curated=true&category=<slug>&sort=downloads&limit=100`.
Follow any returned `nextCursor` to stay in the same public, English-only order;
a bounded scan can return an empty page before reaching further eligible packages.
Stop when `nextCursor` is null. Omit the
cursor to start a complete, multilingual category browse instead.

Featured, Trending, and search ordering are unchanged. Cursors issued before the
tiered ordering continue their original download/name tail without restarting.

The response is public and carries shared-cache headers.

### `GET /api/v1/plugins/capabilities`

Returns the public capability vocabulary as `{ "capabilities": [{ "contractKey": "webFetchProviders", "slug": "web-fetch" }, …] }`.
Slugs drop a trailing `Providers` and kebab-case the remaining manifest key.
Use this endpoint to discover supported filter values without embedding a copy of the registry vocabulary.

### `GET /api/v1/plugins/categories`

Returns the canonical plugin discovery taxonomy in display order. Each category
contains `slug`, `label`, `description`, a bare Lucide `icon` key, and numeric
`order`, plus optional ordered `pinnedPackages` for curated ordering. This full
taxonomy includes Other even though homepage discovery omits its shelf.

Use each category's description to choose the main reason someone installs the
plugin. New plugin releases may declare exactly one category in
`openclaw.plugin.json`, for example `"categories": ["developer-tools"]`. When the
declaration is absent, ClawHub generates one category from bounded manifest,
package, and documentation evidence using `gpt-6-luna` by default. Operators can
override this with `OPENAI_PLUGIN_CATEGORY_MODEL`; the skill-summary model setting
does not affect plugin classification.

Historical declarations remain readable. The reviewed metadata refresh reclassifies
retired or multiple categories from source evidence, preserving current single-purpose
declarations and archived artifact bytes. New generated assignments and bundled
manifests use one active category. A failed model request falls back to `other` during publication and is
not accepted by the reviewed backfill.

### `GET /api/v1/skills/export`

Bulk export of latest public skills for offline analysis.

Auth:

- API token required.

Query params:

- `startDate` (required): Unix milliseconds lower bound for skill `updatedAt`.
- `endDate` (required): Unix milliseconds upper bound for skill `updatedAt`.
- `limit` (optional): integer (1-250), default `250`.
- `cursor` (optional): pagination cursor from the previous response.

Response:

- Body: ZIP archive.
- Each exported skill is rooted at `{publisher}/{slug}/`.
- Hosted skills include the latest stored version files and are listed in
  `_manifest.json` with `sourceRef: "public-clawhub"`.
- Current GitHub-backed skills with a `clean` or `suspicious` scan include
  `_source_handoff.json` with `sourceRef: "public-github"`, repo, commit, path,
  content hash, and archive URL. They do not include ClawHub-hosted source files.
- Each skill includes `_export_skill_meta.json`.
- Archive entry paths are limited to 900 bytes in their signed JSON encoding;
  files beyond that limit are reported in `_errors.json`.
- `_manifest.json` is always included at the ZIP root.
- `_errors.json` is included when individual skills or files could not be
  exported before the archive manifest is sealed. `X-Export-Errors` reports
  those same pre-stream errors.
- Once streaming starts, every hosted file is bound to the signed archive
  manifest by path, size, and SHA-256. If a signed file disappears or fails an
  integrity check, the stream terminates and the client must discard the
  partial ZIP and retry; the proxy never emits a completed archive whose
  `_manifest.json` or `X-Export-Errors` misstates its contents.

Headers:

- `X-Next-Cursor`
- `X-Has-More`
- `X-Total-Returned`
- `X-Date-Range`
- `X-Export-Errors`

### `GET /api/v1/plugins/export`

Bulk export of latest public plugin releases for offline analysis.

Auth:

- API token required.

Query params:

- `startDate` (required): Unix milliseconds lower bound for plugin `updatedAt`.
- `endDate` (required): Unix milliseconds upper bound for plugin `updatedAt`.
- `limit` (optional): integer (1-250), default `250`.
- `cursor` (optional): pagination cursor from the previous response.
- `family` (optional): `code-plugin` or `bundle-plugin`. Omitted means both
  plugin families.

Response:

- Body: ZIP archive.
- Each exported plugin is rooted at `{family}/{packageName}/`.
- Each exported plugin includes the latest release's stored files.
- Per-plugin export metadata is stored at
  `__clawhub_export/{family}/{packageName}/plugin_meta.json`.
- `_manifest.json` is always included at the ZIP root.
- `_errors.json` is included when individual plugins or files could not be
  exported.

Headers:

- `X-Next-Cursor`
- `X-Has-More`
- `X-Total-Returned`
- `X-Date-Range`
- `X-Export-Errors`

### `GET /api/v1/plugins/search`

Plugin-only search across code-plugin and bundle-plugin packages.

Query params:

- `q` (optional): query string. Omitting it returns empty `results` and `connections`.
- `capabilities` (optional): same intersection as browse, applied before ranking and
  the result limit. Example: `GET /api/v1/plugins/search?q=reader&capabilities=web-fetch`.
- `limit` (optional): integer (1-100)
- `isOfficial` (optional): `true` or `false`
- `category` (optional): plugin category filter. Use the 22 active values from
  `GET /api/v1/plugins/categories`. Retired `tools`, `runtime`, and `gateway`
  values remain readable for existing metadata and links.

Notes:

- The legacy v1 filter aliases documented under `GET /api/v1/plugins` are also
  accepted.
- Category filtering is a real API filter backed by plugin category digest
  rows, not a search-query rewrite.
- `results` contains matching plugins in relevance order and does not paginate. Each
  `results[].package.capabilities` is the same complete slug array as a browse item, including `[]`.
- `connections` is separate from plugin results and their filters. An exact app name or
  reviewed alias (for example, `gmail` or `gcal`), ignoring request words like `install`
  and `plugin`, can return one app (`slug`, `name`, optional HTTPS `iconUrl`) and its
  official `connectors` (`id`, `name`, `packageName`, vendor-specific `appId`).
  An official plugin match does not hide the app connection.
- `connectionsIncomplete: true` means a catalog or connector package lookup failed or
  timed out; an empty `connections` array is then **not** evidence of no connection.
- Browser UI sort controls for plugin search reorder the loaded relevance results,
  matching the current `/skills` browse behavior.

### `GET /api/v1/feeds/templates` and `GET /v1/feeds/templates`

Returns the separate experimental Official Templates feed, not an extension of
stable plugin/skill feed v1. Its id is `clawhub-official-templates`; entries have
`type: "template"`, bounded `templateManifestSummary`, and exactly one
`public-clawhub` candidate with an exact version and `sha256:` artifact integrity.

Only eligible canonical `@openclaw/*` Templates owned by the active, currently
Official OpenClaw publisher are exported. This feed restriction does not remove
otherwise eligible community Templates from the package APIs.

Responses use `Cache-Control: no-store`, with ETag and Last-Modified validators
and conditional `304` support. Missing, uninitialized, or policy-invalid snapshots
return `503`; a nonempty snapshot also fails closed after publisher authority is
revoked. See [Template authoring and feed consumption](./templates.md).

### `GET /api/v1/packages/{name}`

Returns package detail metadata. The `owner.official` flag is the current publisher
badge, independent of the package’s `isOfficial` flag. Response readers allow this
field to be absent when querying registries that predate it.

Notes:

- `package.latestVersionPublication`, when present, identifies the trusted GitHub Actions workflow that published `package.latestVersion`. See `version.publication` below for its fields.
- Skills and Templates can also resolve through this route in the unified catalog.
- Package read routes also accept a Template's publisher-qualified reference:
  `@publisher/slug` resolves an unscoped Template `slug` owned by `publisher`
  when no package has that exact scoped name. The response keeps the stored
  `package.name`.
- For plugin metadata, a bare name selects a public official plugin by its
  manifest ID, not by package basename. A community plugin alone is not a match.
  An explicit `@publisher/package` selects that package, or an unscoped plugin
  belonging to that publisher when no live exact scoped package exists. Use
  the returned `package.name` for version, file, security and artifact requests.
  The install shortcut does not apply to writes or change package ownership.
  `package.barePluginIdAvailable: false` on a qualified listing means its ID
  is ambiguous or no longer official. Use its qualified name instead. Registry
  jobs with a stored name can request `?view=stored-package` for exact metadata.
- Template package metadata may include bounded `templateManifestSummary` and
  `templateProfilePolicyVersion: 1`. The summary exposes identity and resource
  counts, never the full manifest, prompt body, bootstrap, or profile contents.
- The website can request `?view=template-detail`. A matching published latest
  Template may add `templateRelease: { version, contents, llmAnalysis }` alongside
  the unchanged `package` and `owner`. `contents` is the bounded UTF-8 preview
  of the exact `CLAW.md` declared by that release’s validated `package.json`;
  `llmAnalysis` is the same analysis returned by its exact-version endpoint.
  Either may be null. Private or download-blocked content is not embedded.
  Older servers and releases without a validated entry point omit the expansion;
  clients can use the existing exact-version and file endpoints instead. Other
  files are fetched explicitly, never inlined by this view.
- Eligible community and official Templates are discoverable with `family=template`;
  their current publisher must be active and match the package scope. The separate
  Official feed has the narrower publisher policy described below.
- Private packages return `404` unless the caller can read the owning publisher.

### `GET /api/v1/packages/{name}/detail`

Returns a plugin detail snapshot in one request: `package`, `owner`, `versions`
(the first 10 published versions and `nextCursor`), the selected `version`,
`readme`, and `security`. Existing package, version, and security field shapes are
preserved. Code plugins and bundle plugins support this route.

- `version` (optional query parameter) selects an exact release; otherwise the
  current latest release is selected. A missing exact release returns `404`.
- Package visibility and publisher permissions match the package metadata route.
- Missing, moderation-blocked, or non-text README previews return `readme: null`.
  The existing 200 KiB preview limit applies; oversized previews return `413`.
- Security describes the selected release. Downloads still enforce their own
  current moderation checks. Responses are not cached.

### `DELETE /api/v1/packages/{name}`

Soft-deletes a package and all releases.

Notes:

- Requires an API token for the package owner, an org publisher owner/admin,
  platform moderator, or platform admin.

### `GET /api/v1/packages/{name}/versions`

Returns version history.

Query params:

- `limit` (optional): integer (1–100)
- `cursor` (optional): pagination cursor

Notes:

- Private packages return `404` unless the caller can read the owning publisher.

### `GET /api/v1/packages/{name}/versions/{version}`

Returns one package version, including file metadata, compatibility,
verification, artifact metadata, and scan data.

Notes:

- `version.publication`, when present, contains `kind: "github-actions"`, `repository`, `workflow` (filename), and `runId`. It identifies the workflow that authenticated this publish, not how the artifact was built. Manual publishes and releases with no recorded actor omit the field.
- Template versions may include bounded `version.templateManifestSummary`; full
  manifests remain only in the exact immutable artifact.
- For plugins, `version.pluginManifestSummary` can include `homepage`,
  `privacyPolicyUrl`, and `termsOfServiceUrl`. Each is a canonical HTTPS URL
  from the release's manifests and is omitted when no valid value is available.
  See [website and legal link precedence](./publishing.md#add-website-and-legal-links).
- For bundles, `version.pluginManifestSummary.presentation` can include
  `displayName`, `shortDescription`, and `longDescription`. Starter prompts
  remain in `version.pluginManifestSummary.recommendedPrompts`. These are
  optional display fields for the requested release, not runtime identifiers
  or permission grants. Older releases may omit them.
- `version.pluginManifestSummary` exposes optional declared `contracts` (capability
  family to name arrays), `providers`, and `channels`. For example, `contracts.tools`
  names plugin tools; `contracts.videoGenerationProviders` names providers, not tools.
  These declarations describe the published artifact, not current Gateway registrations.
  Older summaries may omit these fields. A loose `SKILL.md` is not a bundled skill
  unless the manifest or the selected bundle format defines its skill root.
- `version.artifact.kind` is `legacy-zip` for old-world package archives or
  `npm-pack` for ClawPack-backed releases.
- ClawPack releases include npm-compatible `npmIntegrity`, `npmShasum`, and
  `npmTarballName` fields.
- `version.sha256hash` is deprecated compatibility metadata for old clients. It
  hashes the exact ZIP bytes returned by `/api/v1/packages/{name}/download`.
  Modern clients should use `version.artifact.sha256`, which identifies the
  canonical release artifact.
- `version.llmAnalysis` (ClawScan) and the other supporting scanner analyses are
  included when scan data exists.
- Private packages return `404` unless the caller can read the owning publisher.

Template responses also expose `templateInventory`, an array of declared
`{kind, source: "clawhub", ref, version}` references or
`{kind, source: "bundled", path, name?}` directories for that exact release.
The package-level inventory describes its current release. Counts in
`templateManifestSummary.packages` are derived from the same inventory. These are
declarations, not evidence of local installation; artifact provenance remains in
`artifact.sha256` and the exact release version.

### `GET /api/v1/packages/{name}/versions/{version}/publication`

Returns publication state for an exact package version. This is a public read
endpoint in the `read` rate-limit bucket. An optional bearer token affects
package visibility exactly as on the version endpoint. Encode scoped names as
`%40openclaw%2Fdiscord`; the `/@openclaw/discord/versions/...` path form also works.

The response is a closed object with `name`, `version`, and one of these shapes:

```json
{ "name": "@openclaw/discord", "version": "2026.9.2", "state": "published" }
{ "name": "@openclaw/discord", "version": "2026.9.2", "state": "absent" }
{ "name": "@openclaw/discord", "version": "2026.9.2", "state": "pending", "stage": "staging" }
{ "name": "@openclaw/discord", "version": "2026.9.2", "state": "pending", "stage": "checks", "attemptId": "..." }
{ "name": "@openclaw/discord", "version": "2026.9.2", "state": "pending", "stage": "finalization", "attemptId": "..." }
{ "name": "@openclaw/discord", "version": "2026.9.2", "state": "failed", "attemptId": "...", "recoverable": true }
```

An unknown version returns `200` with `absent`. Pending releases without a bound
attempt return `staging`; checks and finalization include the bound attempt ID.
Blocked or expired attempts, and blocked releases, return `failed` with
`recoverable: false`. Failed responses omit `attemptId` only when no attempt row
is bound. `recoverable` is advisory static recovery eligibility: it checks
artifact/token bindings, package family, and moderation, but does not check the
caller's publisher membership, active claims, or stored bytes. Recovery revalidates
all of these and requires a current publisher's user API token.

Invisible or soft-deleted packages and skill names return `404 Package not found`.
Published releases follow the existing version endpoint's visibility: hidden
published versions return `404 Version not found`, while moderated releases whose
metadata remains readable return `published`. Publication state does not imply
download permission. Error text, scanner results, identities, token IDs, GitHub
run IDs, idempotency keys, artifact digests, and storage IDs are never returned.
Attempt IDs grant no access to attempt details or recovery.

Older servers may serve ordinary version JSON for this path. Clients should use
a recognized, valid `state` response; on `404`, or `200` without `state`, fall back
to `GET /api/v1/packages/{name}/versions/{version}` (`200` means published, `404`
means not published). A `200` with an unknown state or malformed recognized shape
must fail closed. Other non-2xx responses retain normal error handling and retries.

### `GET /api/v1/packages/{name}/versions/{version}/security`

Returns the exact package release security and trust summary for install
clients. This is the public OpenClaw consumption surface for deciding whether a
resolved release can be installed.

Auth:

- Public read endpoint. No owner, publisher, moderator, or admin token is
  required.

Response:

```json
{
  "overview": "ClawScan found no material security concerns.\n\nUse least-privileged credentials when configuring this plugin.",
  "securityAuditUrl": "https://clawhub.ai/openclaw/plugins/example-plugin/security-audit?version=1.2.3",
  "verdict": "malicious",
  "package": {
    "name": "@openclaw/example-plugin",
    "displayName": "Example Plugin",
    "family": "code-plugin"
  },
  "release": {
    "releaseId": "packageReleases:...",
    "version": "1.2.3",
    "artifactKind": "npm-pack",
    "artifactSha256": "0123456789abcdef...",
    "npmIntegrity": "sha512-...",
    "npmShasum": "0123456789abcdef0123456789abcdef01234567",
    "npmTarballName": "example-plugin-1.2.3.tgz",
    "createdAt": 1730000000000
  },
  "trust": {
    "scanStatus": "malicious",
    "moderationState": "quarantined",
    "blockedFromDownload": true,
    "reasons": ["manual:quarantined", "scan:malicious"],
    "pending": false,
    "stale": false
  }
}
```

Response fields:

- `overview` is the canonical summary-and-guidance text shown by the package
  security-audit page. Install clients may present it without reconstructing
  audit text from scanner fields.
- `verdict` is the display verdict used by the package security-audit page, derived from ClawScan including visible agentic-risk findings. It can differ from the download-policy `trust.scanStatus`. Older registries may omit it; clients should treat that as unavailable display metadata.
- `securityAuditUrl` links to the exact release's package security-audit page.
  A Template release links to `/<publisher>/templates/<name>/security-audit`;
  plugin releases link to their plugin security-audit page.
- `package.name`, `package.displayName`, and `package.family` identify the
  resolved registry package.
- `release.releaseId`, `release.version`, and `release.createdAt` identify the
  exact release that was evaluated.
- `release.artifactKind`, `release.artifactSha256`, `release.npmIntegrity`,
  `release.npmShasum`, and `release.npmTarballName` are present when known for
  the release artifact.
- `trust.scanStatus` is the effective trust status derived from scanner inputs
  and manual release moderation.
- `trust.moderationState` is nullable. It is `null` when no manual release
  moderation exists.
- `trust.blockedFromDownload` is the install block signal. OpenClaw and other
  install clients should block installation when this value is `true` instead of
  re-deriving blocking rules from scanner or moderation fields.
- `trust.reasons` is the user-facing and audit explanation list. Reason codes
  are stable, compact strings such as `manual:quarantined`, `scan:malicious`,
  and `package:malicious`.
- `trust.pending` means one or more trust inputs are still awaiting completion.
- `trust.stale` means the trust summary was computed from outdated inputs and
  should be treated as requiring refresh before a high-confidence allow decision.

Notes:

- This endpoint is version-exact. Clients should call it after resolving the
  package version they intend to install, not just after reading the latest
  package metadata.
- Private packages return `404` unless the caller can read the owning publisher.
- This endpoint is intentionally narrower than owner/moderator moderation
  endpoints. It exposes the install decision and public explanation, not
  reporter identities, report bodies, private evidence, or internal review
  timelines.

### `GET /api/v1/packages/{name}/versions/{version}/artifact`

Returns the explicit artifact resolver metadata for a package version.

Notes:

- Legacy package versions return a `legacy-zip` artifact and a legacy ZIP
  `downloadUrl`.
- ClawPack versions return an `npm-pack` artifact, npm integrity fields, a
  `tarballUrl`, and the legacy ZIP compatibility URL.
- This is the OpenClaw resolver surface; it avoids guessing archive format from
  a shared URL.

### `GET /api/v1/packages/{name}/versions/{version}/artifact/download`

Downloads the version artifact through the explicit resolver path.

Query params:

- `installSource` (optional): analytics attribution for where an OpenClaw plugin install started.
  Recognized values are `openclaw-control-ui`, `openclaw-chat`, `openclaw-cli`, and
  `openclaw-welcome`. A missing or unrecognized value is ignored and the download is served
  unchanged. Only plugin downloads on the two package download routes are attributed; Template
  downloads and npm mirror requests do not contribute. The value grants no access. See
  [Telemetry](./telemetry.md#install-source-labels).

Notes:

- ClawPack versions stream the exact uploaded npm-pack `.tgz` bytes.
- Legacy ZIP versions redirect to `/api/v1/packages/{name}/download?version=`, keeping a
  recognized `installSource`.
- Uses the download rate bucket.

### `GET /api/v1/packages/{name}/readiness`

Returns computed readiness for future OpenClaw consumption.

Readiness checks cover:

- official channel status
- latest version availability
- ClawPack npm-pack artifact availability
- artifact digest
- source repo and commit provenance
- OpenClaw compatibility metadata
- host targets
- scan state

Response:

```json
{
  "package": {
    "name": "@openclaw/example-plugin",
    "displayName": "Example Plugin",
    "family": "code-plugin",
    "isOfficial": true,
    "latestVersion": "1.2.3"
  },
  "ready": false,
  "checks": [
    {
      "id": "clawpack",
      "label": "ClawPack artifact",
      "status": "fail",
      "message": "Latest version is legacy ZIP-only."
    }
  ],
  "blockers": ["clawpack"]
}
```

### `GET /api/v1/packages/migrations`

Moderator endpoint for listing official OpenClaw plugin migration rows.

Auth:

- Requires an API token for a moderator or admin user.

Query params:

- `phase` (optional): `planned`, `published`, `clawpack-ready`,
  `legacy-zip-only`, `metadata-ready`, `blocked`, `ready-for-openclaw`, or
  `all` (default).
- `limit` (optional): integer (1-100)
- `cursor` (optional): pagination cursor

Response:

```json
{
  "items": [
    {
      "migrationId": "officialPluginMigrations:...",
      "bundledPluginId": "core.search",
      "packageName": "@openclaw/search-plugin",
      "packageId": "packages:...",
      "owner": "platform",
      "sourceRepo": "openclaw/openclaw",
      "sourcePath": "plugins/search",
      "sourceCommit": "abc123",
      "phase": "blocked",
      "blockers": ["missing ClawPack"],
      "hostTargetsComplete": true,
      "scanClean": false,
      "moderationApproved": false,
      "runtimeBundlesReady": false,
      "notes": null,
      "createdAt": 1760000000000,
      "updatedAt": 1760000000000
    }
  ],
  "nextCursor": null,
  "done": true
}
```

### `POST /api/v1/packages/migrations`

Admin endpoint for creating or updating an official plugin migration row.

Auth:

- Requires an API token for an admin user.

Request body:

```json
{
  "bundledPluginId": "core.search",
  "packageName": "@openclaw/search-plugin",
  "owner": "platform",
  "sourceRepo": "openclaw/openclaw",
  "sourcePath": "plugins/search",
  "sourceCommit": "abc123",
  "phase": "blocked",
  "blockers": ["missing ClawPack"],
  "hostTargetsComplete": true,
  "scanClean": false,
  "moderationApproved": false,
  "runtimeBundlesReady": false,
  "notes": "waiting on publisher upload"
}
```

Notes:

- `bundledPluginId` is normalized to lowercase and is the stable upsert key.
- `packageName` is npm-name normalized; the package can be missing for planned
  migrations.
- This tracks migration readiness only. It does not mutate OpenClaw or generate
  ClawPacks.

### `GET /api/v1/packages/moderation/queue`

Moderator/admin endpoint for package release review queues.

Auth:

- Requires an API token for a moderator or admin user.

Query params:

- `status` (optional): `open` (default), `blocked`, `manual`, or `all`
- `limit` (optional): integer (1-100)
- `cursor` (optional): pagination cursor

Status meanings:

- `open`: suspicious, malicious, pending, quarantined, revoked, or reported releases.
- `blocked`: quarantined, revoked, or malicious releases.
- `manual`: any release with a manual moderation override.
- `all`: any release with a manual override, non-clean scan state, or package report.

Response:

```json
{
  "items": [
    {
      "packageId": "packages:...",
      "releaseId": "packageReleases:...",
      "name": "@openclaw/example-plugin",
      "displayName": "Example Plugin",
      "family": "code-plugin",
      "channel": "community",
      "isOfficial": false,
      "version": "1.2.3",
      "createdAt": 1730000000000,
      "artifactKind": "npm-pack",
      "scanStatus": "malicious",
      "moderationState": "quarantined",
      "moderationReason": "manual review",
      "sourceRepo": "openclaw/example-plugin",
      "sourceCommit": "abc123",
      "reportCount": 2,
      "lastReportedAt": 1730000001000,
      "reasons": ["manual:quarantined", "scan:malicious", "reports:2"]
    }
  ],
  "nextCursor": null,
  "done": true
}
```

### `POST /api/v1/packages/{name}/report`

Report a package for moderator review. Reports are package-level, optionally
linked to a version. They feed the moderation queue but do not auto-hide or
block downloads by themselves; moderators should use release moderation to
approve, quarantine, or revoke artifacts.

Auth:

- Requires an API token.

Request:

```json
{ "reason": "Suspicious native binary", "version": "1.2.3" }
```

Response:

```json
{
  "ok": true,
  "reported": true,
  "alreadyReported": false,
  "packageId": "packages:...",
  "releaseId": "packageReleases:...",
  "reportCount": 1
}
```

### `GET /api/v1/packages/reports`

Moderator/admin endpoint for package report intake.

Auth:

- Requires an API token for a moderator or admin user.

Query params:

- `status` (optional): `open` (default), `confirmed`, `dismissed`, or `all`
- `limit` (optional): integer (1-100)
- `cursor` (optional): pagination cursor

Response:

```json
{
  "items": [
    {
      "reportId": "packageReports:...",
      "packageId": "packages:...",
      "releaseId": "packageReleases:...",
      "name": "@openclaw/example-plugin",
      "displayName": "Example Plugin",
      "family": "code-plugin",
      "version": "1.2.3",
      "reason": "Suspicious native binary",
      "status": "open",
      "createdAt": 1730000000000,
      "reporter": {
        "userId": "users:...",
        "handle": "reporter",
        "displayName": "Reporter"
      },
      "triagedAt": null,
      "triagedBy": null,
      "triageNote": null
    }
  ],
  "nextCursor": null,
  "done": true
}
```

### `GET /api/v1/packages/{name}/moderation`

Owner/moderator endpoint for package moderation visibility.

Auth:

- Requires an API token for the package owner, publisher member, moderator, or
  admin user.

Response:

```json
{
  "package": {
    "packageId": "packages:...",
    "name": "@openclaw/example-plugin",
    "displayName": "Example Plugin",
    "family": "code-plugin",
    "channel": "community",
    "isOfficial": false,
    "reportCount": 2,
    "lastReportedAt": 1730000001000,
    "scanStatus": "malicious"
  },
  "latestRelease": {
    "releaseId": "packageReleases:...",
    "version": "1.2.3",
    "artifactKind": "npm-pack",
    "scanStatus": "malicious",
    "moderationState": "quarantined",
    "moderationReason": "manual review",
    "blockedFromDownload": true,
    "reasons": ["manual:quarantined", "scan:malicious", "reports:2"],
    "createdAt": 1730000000000
  }
}
```

### `POST /api/v1/packages/reports/{reportId}/triage`

Moderator/admin endpoint for resolving or reopening package reports.

Request:

```json
{
  "status": "confirmed",
  "note": "Reviewed and quarantined affected release.",
  "finalAction": "quarantine"
}
```

`note` is required for `confirmed` and `dismissed`; it may be omitted when
setting `status` back to `open`. Pass `finalAction: "quarantine"` or
`finalAction: "revoke"` with a confirmed report to apply release moderation in the
same auditable workflow.

Response:

```json
{
  "ok": true,
  "reportId": "packageReports:...",
  "packageId": "packages:...",
  "status": "confirmed",
  "reportCount": 0
}
```

### `POST /api/v1/packages/{name}/versions/{version}/moderation`

Moderator/admin endpoint for package release review.

Request:

```json
{ "state": "quarantined", "reason": "Suspicious native payload." }
```

Supported states:

- `approved`: manually reviewed and allowed.
- `quarantined`: blocked pending follow-up.
- `revoked`: blocked after a release was previously trusted.

Quarantined and revoked releases return `403` from artifact download routes.
Every change writes an audit log entry.

### `GET /api/v1/packages/{name}/file`

Returns exact stored package file bytes as a download. Add `preview=1` to request the same bounded
UTF-8 text preview used for skill files.

Query params:

- `path` (required)
- `version` (optional)
- `tag` (optional)
- `preview=1` (optional; returns `text/plain` or `415` when the bytes are not valid UTF-8)

Notes:

- Defaults to the latest release.
- Uses the read rate bucket, not the download bucket.
- Raw download limit: 10MB.
- Text preview limit: 200KB; opaque files return `415` only for preview requests.
- Pending security scans do not block reads; malicious releases may still be withheld elsewhere.
- Private packages return `404` unless the caller can read the owning publisher.

### `GET /api/v1/packages/{name}/download`

Downloads the legacy deterministic ZIP archive for a package release.

Query params:

- `version` (optional)
- `tag` (optional)
- `installSource` (optional): the same attribution label as the artifact download route.

Notes:

- Defaults to the latest release.
- Skills redirect to `GET /api/v1/download`.
- Plugin/package archives are zip files with a `package/` root so old OpenClaw
  clients keep working.
- This route stays ZIP-only. It does not stream ClawPack `.tgz` files.
- Responses include `ETag`, `Digest`, `X-ClawHub-Artifact-Type`, and
  `X-ClawHub-Artifact-Sha256` headers for resolver integrity checks.
- Registry-only metadata is not injected into the downloaded archive.
- Pending security scans do not block downloads; malicious releases return `403`.
- Private packages return `404` unless the caller is the owner.

### `GET /api/npm/{package}`

Returns an npm-compatible packument for ClawPack-backed package versions.

Notes:

- Only versions with uploaded ClawPack npm-pack tarballs are listed.
- Legacy ZIP-only versions are intentionally omitted.
- `dist.tarball`, `dist.integrity`, and `dist.shasum` use npm-compatible
  fields so users can point npm at the mirror if they choose.
- Scoped package packuments support both `/api/npm/@scope/name` and npm's
  encoded `/api/npm/@scope%2Fname` request path.

### `GET /api/npm/{package}/-/{tarball}.tgz`

Streams the exact uploaded ClawPack tarball bytes for npm mirror clients.

Notes:

- Uses the download rate bucket.
- Download headers include ClawHub SHA-256 plus npm integrity/shasum metadata.
- Moderation and private package access checks still apply.

### `GET /api/v1/resolve`

Used by the CLI to map a local fingerprint to a known version.

Query params:

- `slug` (required)
- `hash` (required): 64-char hex sha256 of the bundle fingerprint

Response:

```json
{ "slug": "gifgrep", "match": { "version": "1.2.2" }, "latestVersion": { "version": "1.2.3" } }
```

### `GET /api/v1/download`

Downloads a hosted skill version ZIP, or returns a GitHub source handoff for a
current GitHub-backed skill with a `clean` or `suspicious` scan and no hosted
version.

Query params:

- `slug` (required)
- `version` (optional): semver string
- `tag` (optional): tag name (e.g. `latest`)

Notes:

- If neither `version` nor `tag` is provided, the latest version is used.
- Soft-deleted versions return `410`.
- Hosted skill versions return a streamed deterministic ZIP with
  `Content-Disposition: attachment; filename="<slug>-<version>.zip"`. ClawHub
  applies moderation, rate limiting, and download metering before streaming.
- GitHub-backed skill handoffs do not proxy or mirror bytes. The JSON response
  includes `sourceRef: "public-github"`, `repo`, `commit`, `path`, `contentHash`,
  and `archiveUrl`; scan/current state is a gate and is not included as success
  payload metadata.
- Download stats are counted as unique identities per UTC day (`userId` when API token is valid, otherwise IP).

## Auth endpoints (Bearer token)

All endpoints require:

```
Authorization: Bearer clh_...
```

### `GET /api/v1/whoami`

Validates token and returns the user handle.

### `POST /api/v1/skills`

Publishes a new version.

- Preferred: `multipart/form-data` with `payload` JSON + `files[]` blobs.
- JSON body with `files` (storageId-based) is also accepted.
- Optional payload field: `ownerHandle`. When present, the API resolves that
  publisher server-side and requires the actor to have publisher access.
- Optional payload field: `migrateOwner`. When `true` with `ownerHandle`, an
  existing skill may move to that owner if the actor is an admin/owner on both
  the current and target publishers. Without this opt-in, owner changes are
  rejected.

### `POST /api/v1/packages`

Publishes a code-plugin, bundle-plugin, or experimental Template release.

- Requires Bearer token auth.
- Requires `multipart/form-data`.
- Allowed form fields are `payload`, repeated `files` blobs, or one `clawpack`
  tarball reference. `clawpack` may be a `.tgz` blob or a storage id returned by
  the upload-url flow. Staged storage-id publishes must also include the
  `clawpackUploadTicket` returned with that upload URL.
- Use either `files` or `clawpack`, never both in the same request.
- JSON bodies and caller-supplied `payload.files` / `payload.artifact`
  metadata are rejected.
- Direct multipart publish requests are capped at 4MB because the public API is
  served through Vercel functions, which reject larger request bodies with
  `413` before ClawHub sees them. Larger ClawPack tarballs must use the
  upload-url flow, up to the 120MB tarball cap.
- Optional payload field: `ownerHandle`. The actor must have publish access to the selected publisher.

Validation highlights:

- `family` must be `code-plugin`, `bundle-plugin`, or `template`.
- Templates require a safe package-relative `package.json.openclaw.template`
  manifest pointer (normally `CLAW.md`), an already-built npm-pack `.tgz` in
  `clawpack`, and canonical lowercase `expectedArtifactSha256`. Missing or
  mismatched digests, source-folder/extracted-file payloads, and invalid manifests
  are rejected. Publication, retry, and download retain those exact artifact bytes.
  Template validation does not bypass ownership, moderation, or scanning. See
  [Template packages](./templates.md) for the full manifest contract.
- Code plugins require `openclaw.plugin.json` with their native `id`. ClawPack
  `.tgz` uploads must contain it at `package/openclaw.plugin.json`.
- Bundle plugins require at least one supported host manifest. When several are present,
  ClawHub selects `.codex-plugin/plugin.json`, then `.cursor-plugin/plugin.json`, then
  `.claude-plugin/plugin.json`, matching OpenClaw. Without those or a native
  `openclaw.plugin.json`, a root `plugin.json` with the exact `$schema`
  `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json` selects `agent`.
  The selected manifest must have a non-empty
  `name`. Its runtime identity is OpenClaw's lowercase, hyphen-normalized name,
  never a native envelope, upload hint, or temporary directory name. Path-like,
  control-character, or unidentifiable names are rejected. A supplied bundle
  `format` or `id` must match the selected manifest. Unknown formats are rejected. Native package entrypoints require `code-plugin`.
- Plugin metadata files are bounded to 256 KiB and must be UTF-8 JSON objects.
  Selecting a manifest does not remove any files from security inspection.
- Code plugins require `package.json`, source repo metadata, source commit
  metadata, config schema metadata, `openclaw.compat.pluginApi`, and
  `openclaw.build.openclawVersion`.
- `openclaw.hostTargets` and `openclaw.environment` are optional metadata.
- Only the `openclaw` org publisher and current `openclaw` org members'
  personal publishers may publish to the `official` channel.
- On-behalf publishes still validate official-channel eligibility against the target owner account.

### `POST /api/v1/publish/attempts/{id}/recover`

Recover a failed staged OpenClaw plugin release with a normal user Bearer token
and current package publish access. The only accepted JSON field is:

```json
{ "manualOverrideReason": "Retry the retained artifacts after workflow failure" }
```

The reason must contain 1–500 characters after trimming. A new successor returns
`202`; an exact authorized replay returns `200` and its existing outcome.
Responses contain `ok`, `attemptId`, `recoveredFromAttemptId`, `packageId`,
`releaseId`, `name`, `version`, `status`, `publicationStatus`, and `reused`.
Follow the successor with `GET /api/v1/publish/attempts/{id}` using the same user
token. Pending is not published; fresh security checks and current authorization
must pass before the retained release becomes public.

Invalid bodies return `400`, invalid credentials `401`, undisclosed or missing
attempts `404`, and conflicting or ineligible recovery state `409`. A `409` with
`Retry-After` means the sealed attempt is still active and may be retried after
the indicated delay; other `409` responses are terminal for that request.

### `DELETE /api/v1/skills/{slug}` / `POST /api/v1/skills/{slug}/undelete`

Soft-delete / restore a skill (owner, moderator, or admin).

Optional JSON body:

```json
{ "reason": "Held for moderation pending legal review." }
```

When present, `reason` is stored as the skill moderation note and copied into the audit log.
Owner-initiated soft deletes reserve the slug for 30 days, then the slug can be claimed by
another publisher. The delete response includes `slugReservedUntil` when this expiry applies.
Moderator/admin hides and security removals do not expire this way.

Delete response:

```json
{ "ok": true, "slugReservedUntil": 1730000000000 }
```

Status codes:

- `200`: ok
- `401`: unauthorized
- `403`: forbidden
- `404`: skill/user not found
- `500`: internal server error

### `POST /api/v1/users/publisher`

Admin-only. Ensures an org publisher exists for a handle. If the handle still points at a
legacy shared user/personal publisher, the endpoint migrates it into an org publisher first.
For a newly-created org, provide `memberHandle`; the acting admin is not added as a member.
`memberRole` defaults to `owner`.

- Body: `{ "handle": "openclaw", "displayName": "OpenClaw", "memberHandle": "alice", "memberRole": "owner", "trusted": true }`
- Response: `{ "ok": true, "publisherId": "...", "handle": "openclaw", "created": true, "migrated": false, "trusted": true, "member": { "userId": "...", "handle": "alice", "role": "owner" } }`

### `POST /api/v1/publishers`

Authenticated self-serve org publisher creation. Creates a new org publisher and adds the
caller as owner. This endpoint does not migrate existing user/personal handles and does
not mark the publisher trusted/official.

- Body: `{ "handle": "opik", "displayName": "Opik" }`
- Response: `{ "ok": true, "publisherId": "...", "handle": "opik", "created": true, "trusted": false }`
- Returns `409` when the handle is already used by a publisher, user, or personal publisher.

### `POST /api/v1/users/reserve`

Admin-only. Reserves root slugs and package names for a rightful owner without publishing a
release. Package names become private placeholder packages with no release rows, so the same
owner can later publish the real code-plugin or bundle-plugin release into that name.

- Body: `{ "handle": "openclaw", "slugs": ["diffs"], "packageNames": ["@openclaw/diffs"], "reason": "reserved for official OpenClaw plugin" }`
- Response: `{ "ok": true, "succeeded": 2, "failed": 0, "results": [{ "kind": "slug", "name": "diffs", "ok": true, "action": "reserved" }] }`

### `POST /api/v1/users/publisher-recovery`

Admin-only. Recovers a personal publisher for a verified replacement GitHub OAuth principal
without editing Convex Auth account rows. The request must name both immutable GitHub
provider account ids; mutable handles are only used as an operator-facing guard.

The endpoint defaults to dry-run. Applying recovery requires `dryRun: false` and
`confirmIdentityVerified: true` after staff independently verify continuity between both
GitHub principals. Recovery fails closed when the destination user's current personal
publisher has skills, packages, or GitHub skill sources.
Recovery also migrates legacy `ownerUserId` fields for the recovered publisher's skills,
skill slug aliases, packages, package inspector warnings, and derived search digest rows so
direct-owner paths agree with the new publisher authority. An active protected-handle
reservation for the recovered handle is also reassigned to the replacement user so later
profile synchronization cannot restore the former user's competing authority. Each primary table is bounded to
100 rows per apply transaction; larger recoveries must first use a resumable owner migration.
GitHub skill sources are publisher-scoped and reported as checked rather than rewritten.

- Body: `{ "handle": "gingiris", "nextUserHandle": "gingiris-1031", "previousGitHubProviderAccountId": "123", "nextGitHubProviderAccountId": "456", "reason": "Verified account continuity for issue #2555", "confirmIdentityVerified": true, "dryRun": false }`
- Response: `{ "ok": true, "dryRun": false, "recovered": true, "publisherId": "...", "handle": "gingiris", "previousUser": { "userId": "...", "handle": "gingiris", "nextHandle": "gingiris-recovered", "githubProviderAccountId": "123", "authAccountCount": 1 }, "nextUser": { "userId": "...", "handle": "gingiris-1031", "nextHandle": "gingiris", "githubProviderAccountId": "456", "authAccountCount": 1 }, "retiredPersonalPublisher": null, "resourceOwnerMigration": { "limitPerTable": 100, "skills": 1, "skillSlugAliases": 1, "packages": 0, "packageInspectorWarnings": 0, "githubSourcesChecked": 1, "handleReservations": 1 }, "identityVerified": true, "reason": "Verified account continuity for issue #2555" }`

### Owner slug management endpoints

- `POST /api/v1/skills/{slug}/rename`
  - Body: `{ "newSlug": "new-canonical-slug" }`
  - Response: `{ "ok": true, "slug": "new-canonical-slug", "previousSlug": "old-slug" }`
- `POST /api/v1/skills/{slug}/merge`
  - Body: `{ "targetSlug": "canonical-target-slug" }`
  - Response: `{ "ok": true, "sourceSlug": "old-slug", "targetSlug": "canonical-target-slug" }`

Notes:

- Both endpoints require API token auth and only work for the skill owner.
- `rename` preserves the previous slug as a redirect alias.
- `merge` hides the source listing and redirects the source slug to the target listing.

### Transfer ownership endpoints

- `POST /api/v1/skills/{slug}/transfer`
  - Body: `{ "toUserHandle": "target_handle", "message": "optional" }`
  - Response: `{ "ok": true, "transferId": "skillOwnershipTransfers:...", "toUserHandle": "target_handle", "expiresAt": 1730000000000 }`
- `POST /api/v1/skills/{slug}/transfer/accept`
- `POST /api/v1/skills/{slug}/transfer/reject`
- `POST /api/v1/skills/{slug}/transfer/cancel`
  - Response (accept/reject/cancel): `{ "ok": true, "skillSlug": "demo-skill?" }`
- `GET /api/v1/transfers/incoming`
- `GET /api/v1/transfers/outgoing`
  - Response shape: `{ "transfers": [{ "_id": "...", "skill": { "slug": "demo", "displayName": "Demo" }, "fromUser"|"toUser": { "handle": "..." }, "message": "...", "requestedAt": 0, "expiresAt": 0 }] }`

### `POST /api/v1/users/ban`

Ban a user and hard-delete owned skills (moderator/admin only).

Body:

```json
{ "handle": "user_handle", "reason": "optional ban reason" }
```

or

```json
{ "userId": "users_...", "reason": "optional ban reason" }
```

Response:

```json
{ "ok": true, "alreadyBanned": false, "deletedSkills": 3 }
```

### `POST /api/v1/users/unban`

Unban a user and restore eligible skills (admin only).

Body:

```json
{ "handle": "user_handle", "reason": "optional unban reason" }
```

or

```json
{ "userId": "users_...", "reason": "optional unban reason" }
```

Response:

```json
{ "ok": true, "alreadyUnbanned": false, "restoredSkills": 3 }
```

### `POST /api/v1/users/reclassify-ban`

Change the stored reason for an existing ban without unbanning or restoring
content (admin only). Defaults to dry-run unless `dryRun` is `false`.

Body:

```json
{ "handle": "user_handle", "reason": "bulk publishing spam", "dryRun": true }
```

or

```json
{ "userId": "users_...", "reason": "bulk publishing spam", "dryRun": false }
```

Response:

```json
{
  "ok": true,
  "dryRun": false,
  "userId": "users_...",
  "handle": "user_handle",
  "previousReason": "malware auto-ban",
  "nextReason": "bulk publishing spam",
  "changed": true
}
```

### `POST /api/v1/users/role`

Change a user role (admin only).

Body:

```json
{ "handle": "user_handle", "role": "moderator" }
```

or

```json
{ "userId": "users_...", "role": "admin" }
```

Response:

```json
{ "ok": true, "role": "moderator" }
```

### `GET /api/v1/users`

List or search users (admin only).

Query params:

- `q` (optional): search query
- `query` (optional): alias for `q`
- `limit` (optional): max results (default 20, max 200)

Response:

```json
{
  "items": [
    {
      "userId": "users_...",
      "handle": "user_handle",
      "displayName": "User",
      "name": "User",
      "role": "moderator"
    }
  ],
  "total": 1
}
```

### `POST /api/v1/stars/{slug}` / `DELETE /api/v1/stars/{slug}`

Add/remove a Bookmark. The legacy `stars` route and response field names remain
for compatibility. Both endpoints are idempotent.

Responses:

```json
{ "ok": true, "starred": true, "alreadyStarred": false }
```

```json
{ "ok": true, "unstarred": true, "alreadyUnstarred": false }
```

## Legacy CLI endpoints (deprecated)

Still supported for older CLI versions:

- `GET /api/cli/whoami`
- `POST /api/cli/upload-url`
- `POST /api/cli/publish`
- `POST /api/cli/telemetry/install` — also used by the current CLI for install events.
- `POST /api/cli/skill/delete`
- `POST /api/cli/skill/undelete`

See `DEPRECATIONS.md` for removal plan.

`POST /api/cli/upload-url` returns `uploadUrl` and `uploadTicket`. Package
publishes that stage a ClawPack tarball must send the resulting storage id as
`clawpack` and the returned ticket as `clawpackUploadTicket`. GitHub Actions
publishes use separate upload- and publish-scoped credentials; the server
accepts the ticket only when both credentials belong to the same authorization
transaction.

## Agent Skills discovery

`GET` and `HEAD /{owner}/skills/{slug}/.well-known/agent-skills/index.json` proxy the skill's Agent Skills index. Each upstream request has a ten-second deadline covering both response headers and the complete GET body. An upstream timeout fails discovery instead of returning a partial index. Completed responses preserve the upstream status, content type, and cache policy; HEAD returns no body.

## Registry discovery (`/.well-known/clawhub.json`)

The CLI can discover registry/auth settings from the site:

- `/.well-known/clawhub.json` (JSON, preferred)
- `/.well-known/clawdhub.json` (legacy)

Schema:

```json
{ "apiBase": "https://clawhub.ai", "authBase": "https://clawhub.ai", "minCliVersion": "0.0.5" }
```

If you self-host, serve this file (or set `CLAWHUB_REGISTRY` explicitly; legacy `CLAWDHUB_REGISTRY`).

## Staff Featured curation

These endpoints require an active moderator/admin API token and return private,
uncached results. Recommendations never publish themselves.

- `GET /api/v1/featured/{plugin|skill}` returns editorial revision, reservations
  (including pending reasons), and the last approved publication in its explicit order.
- `POST /api/v1/skills-sh/{owner}/{repo}/{slug}/featured` accepts `{ "featured": true }`
  (or `false`) for a public, installable mirrored entry. It shares the sixteen-slot
  skill limit, preserves timestamps on repeated adds, and records staff audit history.
  CLI: `clawhub-admin skills feature skills-sh:humanlayer/skills/show-me`.
- `POST /api/v1/featured/plugin/editorial` accepts `expectedRevision` and up to
  eight `{ id, name, displayName, reason }` entries. Identities use `plugin:<package>`.
  Missing catalog entries remain reserved; saving does not change public badges.
- `POST /api/v1/featured/{plugin|skill}/publish` accepts exactly sixteen distinct
  `items`, the reviewed recommendation `reportId`, `expectedEditorialRevision`, `expectedPublicationAt` (null initially),
  `periodStart`, `periodEnd`, and `dryRun`. Timestamps are Unix milliseconds;
  the evidence period is thirty completed UTC days, end exclusive.

Each publication item has `id`, `version`, `selectionBasis` (`editorial` or
`telemetry`) and `reason`. Automatic plugin entries include positive `downloads30d`
and nonnegative `downloads7d` from metered ClawHub downloads (`package-daily-downloads`);
skills keep `installs30d` and `installs7d` (`skill-daily-installs`). Both rank by the
30-day count, then the final seven days, then stable identity. Downloads measure
ClawHub activity, not unique users or successful installs, and exclude npm traffic.
Plugin order is all eight saved editorial reservations followed by eight telemetry
selections. Skills use sixteen native `clawhub:<skill-id>` identities, all telemetry
selections. Include the matching editorial counts when the report provides them.
Regenerate saved plugin recommendations based on installs before publishing.
Native-only skill reports
cannot publish while skills.sh selections are present; remove those selections first.

Create the recommendation report through `POST /api/v1/search-insights/reports`
with `view: "recommendations"`, the catalog and completed `endDay`, then read its
ready result. Publication must match that saved report's exact identities, order,
versions, reasons, counts and period. Expired reports or changed evidence require a
new report and review. The publication retains its report ID and evidence hash
after the private report expires.

Publication revalidates current public versions, security and installability before
changing any badges. Version/revision/publication conflicts return `409`; other
invalid selections return `400`. With `dryRun: true`, no badges, audit records or
notifications change. Applying the set atomically removes former members outside
it, preserves retained badge timestamps, records selection provenance/order in the
audit history, and sends no digest or Featured notification.

The staff CLI reads the same API and emits JSON:

```bash
clawhub-admin featured get plugin
clawhub-admin featured editorial editorial.json
clawhub-admin featured publish plugin approved-plugins.json
clawhub-admin featured publish plugin approved-plugins.json --apply
clawhub-admin featured publish skill approved-skills.json --apply
```

`publish` defaults to a dry run regardless of the file's `dryRun` value. Use
`--apply` only after the exact selection has been approved. Counts describe recorded
install events, not unique users or proven successful runtime installations.
