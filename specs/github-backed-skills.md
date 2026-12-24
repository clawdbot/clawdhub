# GitHub-backed skills

GitHub-backed skills are source-backed ClawHub catalog entries. ClawHub indexes
metadata, security state, and display content, but the install artifact remains
the upstream GitHub repository at a specific commit.

This exists for trusted upstream catalogs such as `NVIDIA/skills`, where the
publisher wants one canonical source of truth and does not want ClawHub to
republish byte copies as if they were ClawHub-owned artifacts.

## Model

There are two ClawHub skill models:

- Hosted upload: ClawHub stores versioned skill artifacts and installs from
  ClawHub bytes.
- GitHub-backed: ClawHub stores catalog metadata and cached Markdown for display,
  then install/update resolves to GitHub source bytes at a commit.

For GitHub-backed skills, `skills.latestVersionId` is normally absent. The real
install identity is the GitHub commit and skill-folder content hash:

- `githubCurrentCommit`: upstream repo commit currently known by ClawHub
- `githubCurrentContentHash`: hash of the skill folder content at that commit
- `githubScanStatus`: ClawHub security result for that exact content hash

If an upstream manifest includes a version-like field for a skill, ClawHub may
display it, but it is not the install identity. The commit is the install
version.

## Source Tables

`githubSkillSources` represents a synced GitHub skills repository:

- `repo`: GitHub `owner/repo`, for example `NVIDIA/skills`
- `ownerPublisherId`: ClawHub publisher that owns the synced catalog
- `defaultBranch`: optional branch value discovered from GitHub
- `displayManifestKind`: currently only `skills.sh`
- `displayManifestCommit`, `displayManifestHash`, `displayManifestFetchedAt`
- `displayManifestStatus` and `displayManifest`
- sync status and invalid-skill diagnostics

`githubSkillContents` stores display-only content for individual source-backed
skills:

- `skillMarkdown` and source path for `SKILL.md`
- optional `skillCardMarkdown` and source path for `skill-card.md`
- `githubCommit` and `githubContentHash` that the cached content came from

This table is not an install artifact store. OpenClaw must not install from
`githubSkillContents`.

`githubSkillCandidates` stores immutable exact replacement history for a
canonical skill while its currently allowed source remains active:

- canonical `skillId`
- immutable source repository, path, commit, and folder content hash
- bounded display Markdown fetched from that exact commit
- the ClawHub scan state and durable verdict-source scan identity for that
  exact content
- lifecycle state for pending, promoted, superseded, rejected, failed,
  canceled, and rolled-back observations

Candidates do not create `skillVersions`. A clean or suspicious exact verdict
promotes only the active candidate bound to that verdict onto the existing skill
row. Candidate rows are retained for audit and rollback. Failed, malicious,
stale, removed, or disconnected candidates never replace the active source.

## Dark skills.sh discovery metadata

The skills.sh discovery pipeline has a separate hidden metadata table and does
not create or mutate `skills` rows during its planning gates.

- A discovery row keeps the immutable GitHub owner ID plus exact repository,
  path, commit, folder content hash, source URL, and source snapshot.
- Native reconciliation is advisory metadata only. It classifies an observation
  as new, an exact native GitHub-source match, or a slug/route collision.
- Exact matches may record the native download count for readback, but discovery
  must not patch that count or any other native field.
- A verified GitHub owner may create a claim opportunity marker. That marker is
  not publisher attachment, ownership, profile content, or claim execution.
- Hidden discovery rows are never installable and cannot become public through
  the discovery control plane.
- The permanent Test canary uses one committed skills.sh observation fixture,
  while GitHub owner, repository, commit, path, and content verification remain
  live and authenticated.
- Canary rollback may delete only the controlled hidden fixture row. It must
  leave native skills, download history, scan jobs, publishers, and aliases
  unchanged.

## Claiming mirrored skills.sh listings

Claim is a preselected entry into GitHub Skill Sync, not a separate adoption or
scan state machine. The handoff carries the mirror's external identity plus its
canonical GitHub repository, exact skill path, commit, and content hash.
GitHub Skill Sync re-fetches the repository, revalidates immutable repository
and owner IDs, and rejects the request before writes unless the selected skill
still matches every frozen source field.

After that check, the normal GitHub Skill Sync lifecycle owns creation,
controlled replacement, scanning, and promotion. New destinations remain
hidden while pending. Existing allowed Hosted or GitHub content remains active
while its candidate is pending or rejected. Promotion reuses the existing
`skills` row, so routes, metrics, bookmarks, official state, prior versions,
and audit history stay attached to the canonical identity.

The skills.sh route and `skills-sh:` install reference resolve their canonical
GitHub repository from the stored redirect target. They remain external until
the matching GitHub-backed skill has a clean ClawHub verdict for its current
pinned source, then resolve dynamically by canonical repository plus exact path.
An incident hold blocks both external and promoted alias reads. Alias resolution
requires one completed clean `githubSkillScans` row for the native skill and
current folder hash, with a linked worker request ID. It preserves the native
content-hash scan lifecycle across commit-only refreshes. A changed source or
path must be bound to that same scan by the current promoted candidate, or be
a path move within the legacy NVIDIA source, which updates the current native
pointer directly. The deterministic claim fixture can use its labeled synthetic evidence
only under the existing local/permanent-Test fixture policy. It checks the current source
repository and returns only the public canonical route and reference on redirects.
No hosted archive or duplicated alias/adoption row is created for GitHub-backed content.

The LeaderboardCoup source hold also applies to native GitHub import, Repo Sync,
and current or historical native GitHub installation and download handoffs.
Both the requested repository and GitHub's canonical repository are checked
before source content is imported. A scan or `--force-install` cannot override
the source hold. Native discovery digests carry the current repository. Reads of
older GitHub digests resolve the native skill and, when needed, its source before
returning or counting it. Public native listings, detail, and content reads also
resolve a repository inherited from a legacy source. Hosted digests and GitHub
digests with a projected repository continue to use the digest-only visibility check.

`skills` stores the public catalog row and install state:

- `installKind: "github"`
- `githubSourceId`
- `githubCurrentRepo`
- `githubPath`
- `githubHasSkillCard`
- `githubCurrentCommit`
- `githubCurrentContentHash`
- `githubCurrentStatus`: `present`, `missing`, or `unknown`
- `githubCurrentCheckedAt`
- `githubScanStatus`: `pending`, `clean`, `suspicious`, `malicious`, or `failed`
- `githubRemovedAt`

## Permanent external skills.sh mirror

The full authenticated skills.sh mirror is separate from both native `skills`
and the controlled scan-admission catalog. It stores source observations in
`skillsShMirrorDigests` and bounded detail content in `skillsShMirrorDetails`;
controls, durable run cursors, and conflicts remain in their own mirror tables.

- GitHub identities are exact `owner/repo/slug` values. Well-known identities
  are exact `sourceHost/slug` values and must not invent a repository owner.
- A fresh observation stays hidden unless the digest retains a completed clean
  ClawScan receipt for that exact canonical GitHub repository, folder, commit,
  upstream observation hash, and GitHub folder digest. Public reads recheck that
  receipt, version cooldown, freshness, active state, claim state, incident
  holds, both row flags, and the catalog-wide release gate. Existing rows with only legacy flags stay
  hidden. Reconciliation materializes these flags and sticky incident holds.
  Import and activation never admit scans, create native skills, attach
  publishers, or start claims.
- The operator-only `githubSkillSyncNode:admitSkillsShMirrorScanInternal` action
  accepts `externalId`, an active admin's `actorUserId`, and optional `force`
  and `background` flags.
  It verifies the public canonical repository and owner IDs around a pinned
  archive fetch, computes the installed GitHub folder digest, validates portable
  paths, and queues the same exact files through the ordinary ClawScan worker.
  Manifest preflight enforces worker hydration bounds before storing blobs.
  Each bounded chunk attaches to a durable request during upload. Finalization
  recomputes the folder hash and verifies the displayed Markdown file before
  it admits the worker job. Failed preparations expire through request pruning.
  A repeated request reuses the active or completed clean scan. Background
  admission also reuses completed adverse results and terminal worker failures
  unless an operator explicitly sets `force`. Background jobs join the existing
  backfill queue behind native publishes. The reserved priority worker never
  claims these jobs. Keep operator batches bounded so new backfill work can
  continue to progress. Ordinary single-item admissions retain manual priority
  and promote an existing queued background job in place. A running worker keeps
  its lease and queue source. Finalization uses the request's stored priority.
  Pre-upgrade requests without queue settings finalize at manual priority 100.
  `force` refreshes a completed scan or supersedes an interrupted preparation.
  Beginning a new scan hides the previous result. Mirror sync and the controlled
  Test-only scanner admission controls remain independent.
- The worker authenticates with its existing token and lease. Completion checks
  linked request, job, digest, newest scan, and source identity in a single
  mutation. A missing, incomplete, failed, suspicious, malicious, canceled, or
  superseded result cannot release a row. The synthesized ClawScan verdict and
  its mapped status, AIG, and SkillSpector must all be clean. SkillSpector must
  have completed its inspection. The digest stores each check and inspection
  coverage, with the most severe adverse result determining the overall status.
  Legacy receipts without these checks stay hidden. The bounded publication
  refresh or a repeat scan request can recover them from the exact successful
  request whose result was written back, while its reports are retained.
  Deploy this policy behind a closed public catalog gate. Before cutover,
  inventory both stored publication flags across active and inactive rows.
  If any previously published rows need continuity, stage the receipt upgrade
  first, recover their retained reports and rescan pins with expired evidence.
  The initial production preflight found no rows with either flag set.
  Scanner request retention can remove stored file payloads and job
  records after seven days. A queued mirror job extends the request expiry only
  while its exact catalog receipt is current and eligible for scanning. A
  running job retains its files through its lease even if the source changes.
  A terminal worker failure
  marks the current receipt failed. Cleanup also preserves failed results from
  older workers, and background admission treats a missing job on a pre-upgrade
  pending receipt as failed. Explicit failed-job recovery returns only its own
  current receipt to pending. The digest receipt retains its exact identity,
  source hashes, completed time, component checks, and request/job IDs.
- A source-review hold survives later imports and suppresses every public
  mirror surface, including native compatibility redirects. An admin can hold
  the exact source before a scan exists or while it is pending. Held sources
  can still be scanned, including inactive failed, retrying, and promoted
  claims. An admin can approve only an exact current receipt with three clean
  checks. A native alias must serve that approved commit and folder
  hash. A different receipt, folder, or source identity requires another review.
  When a native alias advances, its external reference stays unavailable until
  the mirror observes that revision and the admin approves its matching scan.
  Approval lets a corrected failed claim retry. Failed, retrying, and promoted
  mirrors stay out of external listings throughout this process.
  Campaign holds always take precedence and cannot be approved
  through this operation. The bounded refresh records the actor, reason, and
  reviewed pin, and requires paused ingestion and a closed public gate.
- The local/preview-only seed marks its synthetic receipt `local-fixture`.
  Detail, install, and verification responses label that simulated evidence.
  Search and Trending withhold the ClawHub verdict for synthetic receipts.
  Permanent Test, staging, and production reject it regardless of row flags.
- Production requires seven elapsed days from verifiable public publication of
  the pinned GitHub folder (`convex/lib/skillsShMirrorCooldown.ts`). This keeps
  newly published content, including updates to established sources, away from
  search and install resolution for a week. Preserve these rules:
  - GitHub public events provide publication evidence. A public push identifies
    its branch and commit directly. Other public events can identify the
    branch state when the API's ref history connects the current head through
    the event time. Ambiguous same-second ref changes are excluded. The
    evidence records the stable repository ID, event ID, ref, commit,
    timestamp and exact folder identity. The source adapter checks public
    repository visibility and uses the numeric repository ID for further
    repository requests. Commit dates, repository creation dates and fork
    dates alone do not establish public publication of the folder.
  - If bounded GitHub event or history lookups cannot establish a date,
    ClawHub's first observation of the exact version starts the interval.
    This fallback requires a matching observation on or after the seventh
    UTC date. A timer or scan completion cannot confirm that a listing
    is still present upstream. GitHub evidence can establish publication
    independently on a first import or when refreshing an existing scan.
    A later GitHub date can establish its own age, while credit for an
    earlier ClawHub observation still requires the qualifying repeat.
    Age is measured in elapsed hours.
    All required GitHub pins finish before optional publication lookups start.
    Their shared 15-second deadline starts when the first eligible pin is
    resolved. If pinning uses that time, optional lookups are skipped.
    The deadline covers streamed response bodies. Optional lookups also
    stop when GitHub reports 2,500 or fewer
    requests remaining or responds with HTTP 403 or 429. If optional lease
    renewal fails, the importer keeps resolved pins and submits them under
    the current lease. Further required source requests can retry renewal
    immediately. Convex checks the lease before accepting the batch.
    Source pin lookup keeps the remaining quota and continues after the deadline.
  - The GitHub tree object ID covers the full folder, including nested and
    hidden files. When the tree ID is unavailable, the cooldown uses the
    pinned commit. An unchanged tree can retain its cooldown across commits.
    The scan receipt still has to match the new commit.
  - A first sighting can pass the cooldown with older publication evidence.
    A changed folder must establish its own age. An exact clean scan remains
    necessary for every public version.
  - Once a version has cooled, newer upstream content is held. The digest,
    detail, and facets keep the prior version while the pending observation
    ages. Publication still requires the prior version's own clean receipt,
    and any new incident hold applies immediately. The pending upstream hash,
    GitHub identity, and first observation track the waiting version. The
    importer stores the new version for scanning once it ages or the weekly
    observation reaches the seventh UTC date after the first sighting.
    The calendar rule preserves the weekly import cadence despite scheduler
    jitter. Public access still requires seven full elapsed days.
  - Ingestion, completion of a clean scan, a bounded operator refresh and
    eligibility reconciliation may record `versionCooldownSatisfiedAt` and
    `versionGithubIdentity`. When a clean and otherwise eligible receipt has
    verified GitHub publication or a qualifying repeat and is still too
    young, the backend schedules one check for its exact due time.
    The check reads the current pin, receipt, holds and eligibility again.
    Superseded checks cannot publish a changed row. Read paths use only the
    stored decision. The operator refresh requires paused ingestion, a closed
    public gate and the existing exact clean receipt. Its dry run and
    idempotent batches use an operator-held manifest of digest IDs. This is a
    targeted repair with per-row GitHub evidence, so a table-wide migration
    is unnecessary.
  - Publication evidence is excluded from the observation fingerprint. It
    can be unavailable on a retry without altering the observed source bytes.
  - Rows written before the cooldown carry no version state. Those already
    public retain their cooldown exception while their clean receipt and
    other publication evidence qualify. Hidden rows and rows with older
    upstream-only cooldown state can use the last observation of their exact
    stored pin to start the wait.
  - A row without a content hash has no version and is never held.
  - Test and local use a zero-day cooldown so fixture and proof flows can
    qualify in one run. Activation audit reports `cooldownPending` (source-eligible
    rows still waiting) and `cooldownHeld` (published rows with newer content
    waiting).
- The digest stores normalized slug/display-name fields, a bounded content
  summary, and lean `searchText`. Exact, prefix, first-token, freshness, and
  full-text indexes feed canonical relevance-first search. Upstream popularity
  is presentation metadata only and has zero search-ranking weight.
- Gen Agent Trust Hub, Socket, and Snyk observations are stored independently
  with a bounded status plus optional source timestamp and source link. These
  are upstream claims only and must never be serialized as a ClawHub verdict.
- Upstream observations retain at most one preferred `SKILL.md` or `README.md`
  capped at 64 KiB. Public Markdown comes exclusively from the selected pinned
  `SKILL.md`, which is bound to the matching receipt by path, SHA-256, and request
  ID. Its displayed preview is capped at 64 KiB. Public display name and summary
  come from the same Git tree. Search and Featured use those approved fields.
  Trending rehydrates the public card from the current approved digest so an
  older ranking snapshot cannot expose a superseded tree's content.
- `sourceContentHash` identifies the upstream skills.sh observation. It is
  independent of `scan.githubContentHash`, the hash of all installed folder
  files (including nested and hidden files), and must never substitute for the
  latter in install, verification, or claim responses.
- The mirror source is a bounded top window, not the whole upstream feed. Each
  sync captures at most the top 4,000 rows of the all-time view (ranked
  by installs) and of `view=trending`. skills.sh serves up to a 100k-row
  all-time window, and a mirrored leaderboard row costs about 0.4s of detail and
  audit work, so mirroring the full feed would take about ten hours per run.
  When the upstream total exceeds the window, measurement stops at the window,
  records the upstream total, and treats the window as the complete source.
  Rows below it are deliberately absent. Raise the window only with a matching
  run-time budget. The 50,000-row source capacity remains a hard guard on
  measurement, proof snapshots, and Convex run totals.
- Malformed source identities remain at their original captured page/offset for
  quarantine; they must not abort source measurement or shift later rows/ranks.
  Capture keeps the existing string-typed row shape, using a per-position
  `missing:<page>:<offset>` value for missing IDs and empty identity fields for
  non-string values. These placeholders cannot form accepted skill identities.
  Duplicate-ID checks count real nonempty string IDs; metadata sampling skips
  rows that cannot supply the required string fields and exact skills.sh URL.
- Snapshot ingestion uses bounded page/offset cursors. Pause is checked before
  another source batch is fetched; resume continues at the exact stored cursor.
  A local timeout or HTTP 504 on a mirror step does not tell us whether the batch
  committed. Read the exact run and source view, wait for any live lease on the
  unchanged cursor, and continue from the stored cursor with bounded retries.
  Reconciliation tombstones disappeared rows and reactivates later
  observations without deleting or changing native skills.
- The authenticated `view=trending` feed is an ordering overlay on these same
  digest identities. It records `trendingRank`, the separately labeled lifetime
  install count observed in that response, and `trendingObservedAt`; it never
  creates a second mirror row or tombstones identities absent from one Trending
  batch.
- skills.sh does not expose an exact rolling-24-hour count in this response.
  `trending24hInstalls` therefore remains unavailable; lifetime totals,
  snapshot deltas, and weekly sparklines must not be relabeled as that metric.
- Trending pages within the mirror window are captured immutably before application.
  Older observations cannot overwrite newer fields, identical replays are
  idempotent, and a same-timestamp payload drift is rejected. Trending rows
  absent from the mirrored leaderboard window are expected (the views rank
  differently) and are counted as `trendingMissing`. At most one batch (50) of
  them may hydrate through the existing mirror normalizer per run; the rest are
  skipped, and the next leaderboard run tombstones hydrated rows outside its
  window.
- `.github/workflows/skills-sh-sync.yml` schedules the production sync on Sundays at
  03:00 `America/Los_Angeles`. Canonical Trending still admits skills.sh rows
  only from a completed Trending run younger than 50 hours. Without another
  successful sync, those rows age out before the following Sunday.
- Scheduled and default manual runs use `refresh`. They require the public gate
  to be open at the start and recheck it before requesting verified publication.
  A manually selected `import-only` run requires a closed gate and disabled scan
  controls. It prepares native-only Trending, imports the leaderboard and Trending
  views, checks their accounting, and pauses ingestion. Its receipt records the
  closed gate, disabled scan controls, paused ingestion, and zero scan admissions.
  Successful import-only receipts include operational counts and run IDs while
  omitting sampled listings, conflicts, and source snapshots containing upstream
  metadata from the public workflow log and artifact.
  `verify-and-activate` explicitly permits the existing verified publication path
  to open a closed gate. An operator closing the gate during an active run must
  also pause ingestion to invalidate any concurrent activation.

## Publisher Gate

The legacy `NVIDIA/skills` source keeps its existing production behavior.
Generic GitHub Skill Sync remains dark unless the GitHub Skill Sync rollout
capability is enabled.

Automation must identify its runtime explicitly. The scheduled live canary runs
the generic sync path against an in-memory database with `CLAWHUB_ENV=test` and
the GitHub Skill Sync rollout in `test` mode. Production deploys stamp
`CLAWHUB_ENV=production` before deploying Convex. Ordinary production deploys
require GitHub Skill Sync to be unset or `off`. They preserve skills.sh and wait
for any running skills.sh sync. The explicit backend-only maintenance path
temporarily pauses active modes and restores and verifies their exact prior
values before production smoke.

When enabled, repository enrollment requires:

- publisher-admin access
- a public GitHub repository
- immutable GitHub repository and owner IDs
- the publisher's matching immutable GitHub user ID, or a verified GitHub
  organization ID plus fresh organization-admin membership

Repository names, redirects, display handles, and skills.sh owner strings do not
authorize enrollment. The repository identity is checked again after snapshot
fetch so a transfer cannot race source activation.

## Sync

ClawHub owns the sync loop. Upstream repositories do not push payloads into
ClawHub.

The production cron runs once per day:

```text
github-skill-source-sync -> githubSkillSyncNode.syncGitHubSkillSourcesInternal
```

That cron runs in Convex's Node runtime because fetching and expanding a source
archive can exceed the default action runtime's memory limit. It fetches the
current public GitHub repo, reads `skills.sh.json`, builds a source snapshot, and
applies it to ClawHub. Pagination must use a stable source cursor, not
`updatedAt`, because syncing a row updates the row. Cursor continuations must
remain on the Node runtime action. Per-skill verification also fetches and
expands the source archive, so verification actions must run in the Node runtime
as well.

Sync must not pass the full repo Markdown payload through one large Convex
mutation. The intended split is:

1. Apply source metadata and skill state.
2. Fetch small target rows for changed/current skills.
3. Persist `SKILL.md` / `skill-card.md` content per skill.

Source discovery treats the repo's `skills/` tree as the canonical catalog area.
If package directories also contain copied skill folders that normalize to the
same slug, and exactly one matching `SKILL.md` path lives under `skills/`, sync
uses that catalog path. If two or more catalog paths normalize to the same slug,
sync rejects the repo with a client-visible validation error.

## Manifest Rendering

The only supported display manifest today is `skills.sh.json`.

ClawHub parses it into the structured `displayManifest` shape used by publisher
profile rendering. The UI should not interpret arbitrary raw manifest JSON at
render time.

Unsupported, invalid, or missing manifest data should not block the source sync.
The catalog can still render skills in the normal fallback order.

Public `sourceRepos` names a repository only when the public catalog items
include at least one skill from that source. A valid `skills.sh.json` does
not put the repo on the list by itself. If every skill from that source is
hidden, deleted, or otherwise absent from the public items, the source
contributes no section and `sourceRepos` omits it. A public skill that does
not match a grouping still keeps its repo, because that skill is visible
under Other skills.

Repo labels such as `NVIDIA/skills` and "Source-backed" chrome are implementation
details and should not be required visible UI copy.

## Security Invariants

GitHub-backed security scanning follows the same core invariant as hosted
uploads:

> A normal install/update may only install content whose exact current content
> hash has a completed, non-blocked ClawHub scan result.

When a new source-backed skill appears:

- set `githubScanStatus: "pending"`
- keep the catalog entry visible with `moderationReason: "pending.scan"`, while
  blocking normal install/update until the full scan completes
- fetch the exact skill-folder bytes for the current commit and content hash
- store those bytes only in ephemeral Convex storage, referenced by the
  `skillScanRequests` row through a prepare, bounded chunk append, and finalize
  sequence so no action-to-mutation argument carries the full file manifest;
  create the request before storing blobs and persist ownership after each
  bounded chunk so a terminated action can orphan at most its current chunk
- cap the persisted file manifest at 4 MiB of descriptor metadata and hydrate
  one signed-URL-heavy worker job per claim response
- enqueue the normal full ClawScan worker with deterministic static findings as
  input context
- do not schedule another heavy verification action while that content hash
  already has an active queued/running scan job or a recently prepared request
- enqueue explicit owner/moderator rescans in the high-priority manual queue

When an already allowed GitHub-backed skill changes, or a Hosted Skill owned by
the same publisher occupies the destination, ClawHub creates an exact pending
candidate instead of overwriting the active source. The prior verified GitHub
commit or hosted version remains active until the candidate's own exact scan is
allowed. Promotion patches the existing canonical skill row in place, preserving
its slug, routes, ClawHub metrics, bookmarks, prior hosted versions, and audit
relationships.

Repository redirects, commit-only moves, and path-only moves use the same
candidate boundary even when the folder content hash is unchanged. The active
skill keeps its previously allowed repository/path/commit until the replacement
candidate can reuse or receive an allowed verdict. Source mutations carry the
source row version observed before fetching, so a slower stale observation
cannot overwrite a newer synchronized state. Before the first replacement is
created, an older allowed GitHub pointer is materialized into retained candidate
history so it remains available for audit, pinned archive resolution, and
rollback. Late content persistence also rechecks the active pointer before
writing, preventing same-content races from restoring an older commit.

When verification succeeds cleanly:

- persist the completed ClawScan, SkillSpector, and static findings on a durable
  `githubSkillScans` row keyed by skill and content hash
- set `githubScanStatus: "clean"`
- make the skill active/installable

When verification is suspicious:

- persist the final result on the same durable content-hash scan row
- set `githubScanStatus: "suspicious"`
- keep the skill active/installable with suspicious review metadata

When verification fails or is malicious:

- persist the final result on the same durable content-hash scan row
- keep/block the skill from normal install
- return a structured install block such as `github_scan_failed`

Completed clean, suspicious, and malicious verdicts may be reused for the same
skill and content hash. Failed worker runs are not reusable verdicts and may be
requeued for that same content hash after the underlying runtime problem is
fixed. Reusing a result must reassociate it with the skill's current source,
commit, and path before any old-source cleanup can run.

Legacy GitHub-backed rows that have a scan status but no durable
`githubSkillScans` result are not trusted as full ClawScan verdicts. The next
source sync must move them back to pending and enqueue the full pipeline.

GitHub-backed verification must not create a hosted `skillVersions` row or a
ClawHub-owned install artifact. Expired request rows and their temporary stored
files/chunks are pruned, while the small completed `githubSkillScans` result
remains available for the public Security audit page. Source-wide scan-history
cleanup runs in bounded asynchronous batches. Expired request cleanup deletes
the linked worker job before deleting any files, then deletes at most one bounded
GitHub file-metadata chunk per request and schedules an immediate continuation
while work remains. Static findings alone must never promote or block the skill;
the full ClawScan verdict controls `githubScanStatus`.

If the upstream path disappears:

- set `githubCurrentStatus: "missing"`
- set `githubRemovedAt`
- hide the skill with `moderationReason: "github.upstream.removed"`
- block install/update with `github_upstream_removed` or
  `github_upstream_missing`

The row may remain for audit/history, but users must not silently install an old
ClawHub-cached revision after upstream removed or changed it.

Disconnecting a selected repository cancels its pending candidates and revokes
the source, so an in-flight callback cannot promote disconnected content. The
source, candidates, and verdict rows remain as audit history while the publisher
ownership link is cleared. Active source-backed skills become missing and
hidden. Re-enrollment or upstream reappearance may revive the same canonical
skill row; unchanged previously allowed content can reactivate idempotently,
while changed content returns through the candidate gate before installation.

## Install Resolver

Normal install/update resolves through ClawHub:

```text
OpenClaw -> ClawHub install resolver -> pinned GitHub descriptor
```

For GitHub-backed skills with a completed non-blocked scan result, ClawHub
returns:

```json
{
  "ok": true,
  "installKind": "github",
  "github": {
    "repo": "NVIDIA/skills",
    "path": "skills/aiq-deploy",
    "commit": "<40-char sha>",
    "contentHash": "<skill-folder hash>",
    "sourceUrl": "https://github.com/NVIDIA/skills/tree/<sha>/skills/aiq-deploy"
  }
}
```

OpenClaw downloads the GitHub archive for that commit and extracts only the skill
path. The local lock/origin version is the commit SHA. Current descriptors and
detail links use the skill's promoted repository pointer, not a newer repository
name still waiting on candidate promotion. Pinned historical archives resolve
repository and path from retained promoted candidate history.

The ClawHub CLI stages every fresh install and replacement in a private
dot-prefixed directory on the target filesystem. OpenClaw excludes these
directories from discovery. Only a completed extraction and its origin
metadata can be renamed into the active location. If the lockfile write fails,
the CLI removes the new installation and restores the previous one when present.
The lockfile itself is replaced atomically. CLI commands that mutate installed
skills acquire filesystem locks for both the workspace and the skills directory
before reading local state, so concurrent commands cannot overwrite each
other's lockfile changes or interfere with a directory swap or rollback.

For every GitHub install, the CLI compares the resolver's content hash against
the complete extracted tree. This includes dotfiles, ignored files, and
`node_modules`. Publication ignore rules apply only to publication and the
legacy local fingerprint. The scanner and CLI omit the same macOS metadata
files. Repo-root skills contain top-level files only, as in Repo Sync. Unsafe,
duplicate and nonportable colliding paths fail closed. Update compares a
previously recorded GitHub tree hash against all installed files except the
CLI-generated origin metadata before treating the installation as current.

The permanent mirror's `skills-sh:<owner>/<repo>/<slug>` CLI reference requires
a scanned resolver response. An unclaimed scanned entry can resolve directly
to an exact GitHub descriptor. A hosted archive requires a canonical native
reference. An unscanned response fails before the CLI downloads any content.

The separate controlled catalog is permanent-Test-only scanner validation data.
It uses exact catalog identity, immutable GitHub owner ID, repository, path,
commit, folder and observation hashes, and scan-attempt identity. Its existing
Test publication rules may allow clean and suspicious outcomes for its isolated
canary. It cannot authorize the permanent mirror or the public `skills-sh:`
reference. The permanent mirror requires the clean receipt described above.

Permanent-Test proof workers may claim explicit security job IDs only when the
runtime is the permanent Test environment, GitHub Skill Sync is in `test` mode,
and every selected job carries the `github-skill-sync` rollout gate. Production
and broad queue claims must not accept this proof-only targeting path.

Pending verification keeps the skill visible in ClawHub search and detail UI,
but normal install/update returns a structured block:

```json
{
  "ok": false,
  "reason": "github_verification_pending",
  "status": 423,
  "message": "GitHub-backed skill security scan is in progress. Try again shortly, or rerun with --force-install to install the unverified upstream commit."
}
```

`--force-install` may bypass only pending GitHub-backed verification. It must not
bypass failed, malicious, missing, or removed upstream states.

## No Mirror Contract

ClawHub must not create hosted `skillVersions` or ClawHub download artifacts for
GitHub-backed skills.

`GET /api/v1/download` may still be used as a metered source handoff for current
GitHub-backed skills whose scan verdict is `clean` or `suspicious`. In that case
ClawHub returns only stored fetch coordinates (`sourceRef: "public-github"`,
repo, commit, path, content hash, and an archive URL) after checking current
upstream and scan state. It must not fetch GitHub, expand archives, proxy bytes,
create `skillVersions`, or include detailed scan metadata in the successful
payload.

`GET /api/v1/skills/export` follows the same no-mirror contract. Hosted skills
continue to export stored version files with `sourceRef: "public-clawhub"`.
Current GitHub-backed skills whose scan verdict is `clean` or `suspicious` are
included as `sourceRef: "public-github"` entries with `_source_handoff.json`
coordinates, not ClawHub-hosted source files.

This avoids two NVIDIA concerns:

- Signature drift: any byte-level transformation in a mirror can invalidate
  upstream detached signatures.
- Stale security chain: if a mirror lags after upstream update/removal, users
  might silently install old bytes.

Because installs use GitHub source at a specific commit, ClawHub does not claim
to preserve or verify upstream OMS signatures in v1. Signature verification can
be added later as an additional verification input, but it must not require
ClawHub to republish transformed skill bytes.

## NVIDIA Skill Evaluations

After a new `NVIDIA/skills` version reaches a completed `clean` or `suspicious`
security verdict, ClawHub may enqueue that exact commit, path, and content hash
for a pinned SkillEvaluator Tier 3 run. Evaluation is asynchronous and never
blocks promotion or installation. Unchanged syncs do not enqueue another run.
Legacy catalog skills inherit the repository from their GitHub source when no
per-skill repository is stored; verification must still enqueue those skills.

The worker pins SkillEvaluator v0.5.0 and its release commit. Its frozen Harbor
0.24.0 dependency receives a guarded compatibility fix that strips trailing dots
alongside underscores and hyphens from truncated trial names. Otherwise Compose
can generate invalid image references such as `doca-compress-explicit-positive-__…`.
The fix changes container naming only; datasets, scoring, and paired baselines
remain unchanged. Revalidate or remove it when upgrading Harbor.

After changing the configuration, the admin backfill creates new configuration-specific jobs while
preserving prior outcomes. Its optional `sourcePaths` selection limits a canary
to 1–20 exact paths across every page; omitting it selects the full eligible
catalog. Repeating the backfill does not duplicate already-observed jobs.
Sixty-four GitHub worker lanes claim jobs independently, with one active job per
lane across workflow dispatches. Each evaluation uses four Harbor trial slots
across its paired arms and one model agent. Per-trial resource limits, attempts,
and baseline scoring remain unchanged. Workers claim the next skill after each
completed, skipped, or failed evaluation instead of exiting after one skill.
They stop when no work is claimable or after a 60-minute claim window. Retiring
between evaluations reduces late claims on aging runners after observed runner
disconnects at approximately 129 minutes. It does not interrupt the current
evaluation or guarantee a provider lifetime; each claim retains its full timeout,
three-hour lease, and short-lived model capability. The workflow timeout remains
six hours, so the last claim has time to finish within that limit;
workers never reserve waiting skills in advance. One failed lane does not
cancel the others. Initial startup is staggered by five seconds per lane to
avoid a burst of simultaneous claim actions against the shared backend.

Public evaluation maintenance mutations, including targeted prioritization and
backfill scheduling, require an active admin before reading or changing queues.
Anonymous callers and non-admin users cannot requeue evaluations or schedule
worker dispatch; the existing admin scheduling behavior remains available.
The retained internal `maintenance:prioritizeQueuedSkillEvaluationsInternal`
operator command can move 1–20 explicitly selected, already-due NVIDIA backfill
runs ahead of other backfill work so larger evaluations can start earlier. It
defaults to a dry run and validates the entire batch's current configuration,
content, queued state, and expected attempt counts before writing. It changes
only queue priority and update time, preserving retry backoff, attempt/error
history, active leases, terminal outcomes, and the priority of new sync work.

The worker discovers only SkillEvaluator's supported upstream `evals/` layout.
Missing, conflicting, or unsupported eval inputs produce a durable skipped
reason instead of a guessed mapping. A completed result is published only while
its content hash still matches the current visible skill; pending, skipped,
failed, stale, hidden, and deleted results do not add an Evals tab. The public
lookup selects the latest successful completion for that content across model
recipes, preserving the selected run's original evaluator and model labels.
Changing the current recipe does not hide an existing completed result.

The production credential boundary is capability-based. The trusted worker
parent removes GitHub, Convex, and worker control-plane credentials before any
source-processing command. Tier 3 validation receives no model credential.
During evaluation, a short-lived local broker keeps the long-lived OpenAI key
in the parent and gives SkillEvaluator only a random capability limited to the
pinned subject/judge models, required OpenAI endpoints, a bounded request count,
disabled provider-side background work, and the lifetime of that one run.
SkillEvaluator still runs the agent in its secure Docker mode; the capability
is closed when the evaluator exits.
The allowance is 8,192 forwarded requests for the entire paired evaluation,
including subject turns and judge calls. A 1,024-request allowance exhausted
partway through larger datasets, turning otherwise successful provider calls
into local 429 failures. Request reservations happen after body validation,
without yielding between checking and decrementing the allowance. Worker logs
record the forwarded count, local budget rejections, and upstream 429 responses;
failure summaries retain the latter two counts before native error details.
The `skill_evaluation_failed` log event includes the same bounded, redacted
`publicReason` stored with the failed run, so CI exposes actionable diagnostics
without logging raw errors or worker credentials.
SkillEvaluator uses its `openai-compatible` gateway adapter so Codex selects a
custom HTTP Responses provider instead of trying the native OpenAI WebSocket
transport against the HTTP broker.
For GPT-5 Chat Completions, the broker translates the legacy `max_tokens` field
emitted for proxy URLs into OpenAI's `max_completion_tokens`, preserving its
value. It normalizes upstream HTTP 520 to 502 so the pinned evaluator's existing
bounded retries and judge deadline cover this gateway failure. Response bodies,
retry headers, and the per-request capability allowance are preserved; the broker
does not add its own retry loop.
Native execution errors take precedence over rendered command output;
fallback diagnostics redact both streams before retaining their bounded tails.

## UI

Publisher profiles may group GitHub-backed skills by the parsed `skills.sh.json`
manifest. Skill detail pages read cached `SKILL.md` and optional `skill-card.md`
from `githubSkillContents`.

UI display state is advisory. Installability is controlled by the install
resolver and current scan/upstream state, not by stale cached UI metadata.

## Testing Expectations

Keep coverage for:

- immutable publisher/repository authorization and transfer-race rejection
- parsing `skills.sh.json`
- 15-minute cron registration
- new skill -> pending scan -> blocked install
- changed content hash -> pending candidate -> prior verified commit remains served
- Hosted Skill -> pending candidate -> in-place GitHub promotion with history preserved
- reusable exact verdict -> promotion only after exact display content is cached
- clean verification -> pinned GitHub install descriptor
- suspicious verification -> pinned GitHub install descriptor with suspicious review metadata
- failed/malicious scan -> blocked install
- removed upstream path -> hidden/blocked install -> scan-gated reappearance
- repository removal -> pending candidates canceled and active source blocked
- cached `SKILL.md` and `skill-card.md` display content
- no `skillVersions` for GitHub-backed skills
- OpenClaw installing the pinned GitHub commit/path rather than ClawHub bytes
