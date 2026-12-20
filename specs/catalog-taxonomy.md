# Catalog Taxonomy Contract

## Categories

- Skills, plugins, and Templates use separate controlled slug registries from `clawhub-schema`.
- The Template category set, its one-category rule, and how removed Template slugs are still
  read are specified in [`template-categories.md`](./template-categories.md).
- Template package categories remain authoritative through search-digest construction. The shared
  package digest preserves their assigned Template slugs (or Other for an unassigned historical
  package); only code and bundle plugins use plugin-category normalization and plugin category
  facet rows. Publication-to-discovery tests must build the real digest through package triggers,
  not supply a pre-categorized index fixture. Existing stale projections require an explicit resync
  after the corrected index builder is deployed; landing code alone does not repair stored rows.
- Category slugs name one concept. Plugin categories combine seven core configuration surfaces
  (Channels, Models, Agent runtimes, Memory, Context, Voice, Web) with product uses and capabilities.
- The remaining active plugin categories are Computer use, Media, Security, Integrations, Developer tools,
  Infrastructure, Documents & files, Inbox & collaboration, Productivity, Scheduling,
  Finance & payments, Sales & marketing, Data & analytics, Agent orchestration, Research, and Other.
- Tools, Runtime, and Gateway remain accepted for published metadata and old links, but are absent
  from the active browse registry. Compatibility never maps all Tools plugins to Integrations.
- Skills store up to three category slugs. Unknown slugs are rejected, and `other` is removed when
  a specific skill category is present.
- New plugin releases may declare `categories` in `openclaw.plugin.json`. When present, the array
  contains exactly one controlled slug describing the primary reason to install the plugin.
  Generated assignments and bundled manifests also contain exactly one active category. Readers
  retain historical declarations, while the reviewed refresh reclassifies retired or multiple
  categories from static source evidence. Current single-purpose declarations remain authoritative.
- The active registry has 23 categories. `agent-runtimes` uses the `bot` icon after Models. It covers
  execution engines and backends that run the agent loop and manage native sessions. Context
  covers active-context assembly and compaction; Agent orchestration covers coordination and
  delegation. Session mirroring or locks alone do not make a plugin an execution engine.
  Legacy `runtime` remains readable and is not automatically mapped to Agent runtimes.
- Channels requires supplying a messaging transport; reply notifications, message triage, and
  communication personas over an existing channel belong in Inbox & collaboration. Models
  requires providing inference or selecting which model/provider handles it as the main service; incidental budget
  guards or fallback suggestions are categorized by their own workflow. Adapting tool selection
  and presentation for an existing model belongs in Context. Classification distinguishes
  the primary supplied capability from capabilities merely consumed or offered secondarily.
- Category definitions are illustrative, not exhaustive specialty lists. Choose the best-supported
  broad workflow category before Other. Reusable clients for user-chosen service/API/MCP targets
  belong in Integrations; a dedicated connector follows its known service workflow. Sparse metadata that
  establishes neither purpose remains Other with a missing-evidence explanation.
- Plugin publication precedence is package declaration, then ClawHub model classification,
  then `other`. Omission is accepted. Invalid declarations reject publication instead of falling
  through to inference. Staff may correct a generated or failed latest-release assignment through
  the reviewed refresh journal. Authored current single categories and pinned bundled assignments
  remain authoritative; this is not a general category editor.
- Each plugin release stores the effective categories for that exact package version. A promoted
  latest release also updates the package-level categories used by browse, search, and filters.
- Plugin categories are package-owned and are not editable in ClawHub publish or settings UI.
  Publishers change them by publishing a new package version.
- Backports and non-latest plugin releases do not replace current categories. When administrative
  cleanup repoints latest to a surviving release, package categories follow that exact release’s
  stored summary; missing historical evidence does not retain the removed release’s category.
  Restore and malicious-release quarantine follow the same rule. The package trigger owns both
  search projections, so lifecycle callers must not overwrite them with an earlier package snapshot.
  Package writes synchronously refresh these projections from the persisted package and latest
  release. Maintenance that repairs a projection without writing the package must call the same
  canonical synchronizer explicitly.
- Capability tags are not taxonomy inputs.
- A reviewed one-time refresh covers only each plugin's latest published release and package
  projection. Older releases are unchanged; exact-version lookup remains null for historical
  releases without stored category metadata.
- Package-level `categories` is the canonical latest-version source for detail, profile, API, and
  discovery reads. Release-level manifest summaries are the canonical exact-version source.

## Topics

- Authors may supply up to five topics through CLI or UI publish and edit surfaces.
- UI topic inputs commit new values as normalized lowercase hyphenated slugs so saved metadata
  matches browse URLs. Existing stored labels remain unchanged until an author replaces them.
  Lookup always uses normalized topic slugs.
- Reserved platform trust labels such as `official`, `officials`, `featured`, `verified`,
  `trusted`, `curated`, and brand or channel slugs such as `openclaw`, `clawhub`, and `community`
  are rejected. The canonical list lives in `RESERVED_CATALOG_TOPIC_SLUGS` inside
  `clawhub-schema`.
- Topics are separate from release tags and remain available to search.
- Browse sidebars do not enumerate the global topic space because it is open-ended and
  author-facing labels may use different casing. Selecting a category reveals at most five
  normalized top-topic chips from a bounded sample of that category's highest-ranked public items.
  Exact normalized topic browse links remain supported.
- Authors can edit skill categories and topics from skill settings. Plugin settings expose topics
  only; plugin categories come from `openclaw.plugin.json`.
- Skill settings expose Generate as an explicit category action. Clearing skill categories saves
  `other`.
- Backports and non-latest plugin releases do not replace current topics.
- `topics` is the single canonical source for detail, settings, profile, API, and discovery reads.
- The one-time classifier backfill may seed `topics` only when a publisher has never supplied the
  field. Once seeded, publishers own the values and may edit or explicitly clear them.
- Saving catalog metadata clears the corresponding editable inference compatibility state so an old
  backfill cannot reappear after a publisher edit or explicit clear.
- Future generated topic suggestions must remain non-canonical until a publisher or operator
  explicitly accepts them.

## Browse

- Returning to a recent Skills browse history entry restores its completed pages and cursor
  before router scroll restoration. Snapshots are browser-memory-only, keyed by history entry
  and browse filters, limited to ten entries, and expire after five minutes. New catalog visits
  and reloads fetch fresh data; search results and incomplete requests are not retained.

- Skill and plugin browse paths remain separate. The public skill taxonomy uses the same display
  order, labels, and icons as the Skills directory. Category listing and search use the existing
  public skill discovery queries, not a keyword match or a client-side filter over one page.
- Ordinary updated-order Skills category browse uses the existing digest sort index and public
  visibility checks. If a first scan window yields a few visible cards, it may continue up to
  one more bounded window to reach eight (or the requested limit). Dense pages stop at the
  requested limit. Empty and moderation-heavy windows need not fill. The cursor names the last
  examined digest, not the lookahead: clients can continue short or empty pages, including
  across a rollout, without skipping a match or restarting an equal-timestamp group.
- Public v1 plugin read endpoints accept the retired documented filter slugs as aliases to their
  closest controlled categories. These compatibility aliases never become stored or author-facing
  taxonomy values.
- Trending and automatic Featured recommendations exclude plugins whose primary category is
  Channels, Models, or Agent runtimes. Staff can explicitly Feature a channel or model provider or
  reserve it for an editorial slot; neither a badge nor a reservation qualifies it for automatic
  recommendations or changes download ranking. Agent runtimes remain ineligible even for explicit
  selections. Only a single current
  category establishes primary purpose; historical capability-list order never does. Complete the
  reviewed category repair before generating the final production selection. Official and community
  workflow/tool plugins remain eligible. All, search, category browse, setup, search-demand and
  integration-gap reporting retain the complete public catalog.
- Trending keeps its existing adoption ordering, selects eligible plugins before its snapshot limit,
  and filters older snapshots on read. Featured skips excluded badges before its returned-entry limit.
- Plugin homepage shelves and `curated=true` category pages use the canonical ordered package
  pins in `convex/lib/pluginDiscovery.ts`, then unpinned official packages, then community packages.
  Each unpinned tier sorts by downloads descending and canonical package name ascending across
  both plugin families. Official classification matches the public catalog, including current
  official organization badges; channel and package namespace do not confer official status.
  Selection happens before the shelf/page limit, and pinned officials appear only once.
  Missing, private, blocked, and filter-ineligible pins are skipped; homepage shelves also skip
  language-ineligible pins. The API carries `pinnedPackages`
  with category metadata so OpenClaw can apply the same policy to trusted bundled packages.
- Curated pagination uses bounded category-index scans, with tier and download/name positions
  carried in filter- and language-bound cursors. Exhausting the official scan advances to the
  community tier; exhausting a request's scan budget returns a continuation, possibly with no
  visible rows. Pre-tier cursors finish their original mixed download/name tail without restarting
  or repeating rows. Featured, Trending, search, and ordinary catalog ordering are unchanged.
- Overview follows up to four bounded category queries per shelf to backfill sparse results.
  After that budget, return the ordered prefix and its optional preview cursor; a sparse
  shelf must not prevent the rest of the catalog from loading.
- Successful anonymous curated category responses share the public discovery snapshot policy used
  by the plugin overview: browser freshness 60 seconds, shared freshness 300 seconds, and
  stale-while-revalidate 3600 seconds. These are public discovery metadata, not installation or
  publication authorization. Exact release/detail and installation checks retain their current
  visibility and security checks. Requests with a resolved viewer, Authorization/Cookie header,
  or private channel filter remain uncached; non-curated reads and errors retain `no-store`.
- Homepage plugin discovery uses English listing text, never publisher nationality. Complete
  category browse retains all listing languages while sharing the curated ordering. Discovery shares
  Trending's title-script and text classifier; reviewed short English false negatives match the
  exact package identity, title, and summary, and expire when the text changes. Filtering precedes
  homepage shelf limits. With `previewCursors=true`, a category's optional `previewCursor` and its subsequent
  `nextCursor` values continue that same public English shelf on the curated category endpoint.
  They reuse the bounded selection's own position, not a second query or a viewer's installed IDs.
  Starting a category browse without a cursor, search, and direct package reads remain multilingual.
- Other and Uncategorized do not form plugin homepage shelves. Other remains a valid stored
  category and an explicit catalog filter.
- Computer use follows Web and covers interactive desktop/browser navigation, clicks, typing,
  and screenshots. Search, fetching, crawling, and content extraction stay in Web; execution
  hosting stays in Infrastructure; meeting participants stay in Voice.
- Skill category browse paginates an indexed curated projection before community results; it does
  not cap the curated corpus or hydrate curated entries outside the requested page.
- Category and topic filters use per-value digest rows that preserve the selected browse sort.
- Publisher profiles do not group authored items by topic. Topics are free-text search keywords
  whose order carries no meaning, so a profile lists each catalog tab as one list. The only
  profile sections are the ones a publisher arranges for GitHub-backed skills in `skills.sh.json`
  (see `specs/github-backed-skills.md`).
- Existing plugin category digest rows are repaired through a dry-run-first, cursor-batched admin
  action. This intentionally uses the existing maintenance runner pattern instead of
  `@convex-dev/migrations` because it only rebuilds derived search rows from unchanged package
  sources; apply mode still requires explicit confirmation and reports resumable progress.

## Exact-version plugin category lookup

- `POST /api/v1/packages/categories:batch` accepts up to 200 `{ name, version }` identities.
- Results preserve request order and duplicates. Each result repeats the identity and returns the
  stored exact-version category array, or `null` when the package/version is unknown, private,
  unpublished, or predates release-level category storage.
- The endpoint does not derive or backfill metadata at request time.

## Follow-Up

The product-category refresh and publication use the same static-evidence classifier and
bounded documentation collector. Both select root README.md/README.mdx and declared bundled
SKILL.md files first, followed by other bounded README/SKILL documentation. Selection is
deterministic and preserves file-path provenance. The collector
shares its 16,000-character budget across at most eight files so a long README cannot consume
all evidence space before a declared skill is read; files above 512,000 bytes are excluded.
Static metadata uses Convex’s canonical recursive key ordering before model input and hashing,
so persistence cannot change classification evidence for the same artifact. Runtime source is
not a classification input.
It never executes plugin code, imports another marketplace, or filters by license. Explicit
current single-purpose manifest declarations win; canonical database categories alone do not
establish authorship. Legacy capability lists and retired categories are reclassified rather than
choosing a primary purpose by array order. Archived artifact bytes remain unchanged.
Failed model requests produce an observable Other fallback and do not reject valid publication.

`pluginCategoryRefreshes` retains separate review runs with before/after category state. The
preview action handles one bounded page and returns a resume cursor. Repeating a run never
replaces its original proposals. Accept only inspected row IDs. Failed classifications require a
fresh successful preview or an explicit source-supported staff correction. Corrections record one
current category, a bounded rationale, workflow actor/run provenance, and the exact source hash
on that same journal row; the report keeps the original model proposal visible. A SHA-256 review
hash binds the selected artifact snapshots and decisions before acceptance. Acceptance seals the
decision; apply and rollback cannot replace it.

Applied staff decisions survive subsequent previews for the same release only while package
identity, publisher, manifests, file hashes, and reviewed classification still match. The release
classification points directly to its applied journal row. A changed artifact needs fresh review;
a new release does not inherit the decision. Repointing latest to the reviewed release restores
that release's categories. Rollback restores its prior classification and category state.

The migrations component applies accepted rows, checking release identity, artifact
evidence, and both package/release category state again. Category indexes change in the same
transaction. Guarded rollback refuses to overwrite state changed after apply.

Bundled assignments are pinned to a reviewed OpenClaw inventory. Registry matching requires the
exact package name, manifest plugin ID, OpenClaw source repository, and the OpenClaw organization
publisher. Matching latest registry entries receive reviewed category metadata without modifying
archived source bytes. Missing package identity is not guessed. This is independent of the
registry's `bundle-plugin` package format.

Production sequence: deploy compatible readers, update bundled declarations and publication,
generate and inspect a new preview, then explicitly accept and apply the selected rows. Keep run
IDs and verification evidence; remove one-off apply tooling only after verified production
completion. The retained journal is the audit/rollback record.

Operator entry points (run only against the deliberately selected deployment):

- `pluginCategoryRefresh:preview {"runId":"plugin-single-category-v8-prod","batchSize":10}` returns
  a cursor and bounded skip/failure diagnostics. Pass each returned cursor to the next call;
  pause between calls. `pluginCategoryRefresh:list` lists that run with normal pagination.
- For a bounded repair, preview optionally accepts `packageNames` with 1–10 distinct, exact
  canonical names. It resolves only those plugin packages through the name index and returns one
  terminal page. Unknown names, non-plugin packages, and a simultaneous cursor fail before any
  preview rows are written. The workflow exposes this as the JSON `package_names` input and
  requires preview mode, `max_pages: 1`, and no cursor. Its empty default keeps normal pagination.
  Repeating the named preview under the same run ID retains its existing journal rows. Selection
  does not override authored or reviewed assignments, accept proposals, or change live categories.
- `pluginCategoryRefresh:accept` accepts at most 100 inspected row IDs with
  `confirm: "apply-plugin-category-refresh"`. The stock workflow's report/accept modes optionally
  take `corrections: [{"id":"<journal-id>","category":"<current-slug>","evidence":"<reviewed-source-reason>"}]`.
  Report the exact selected IDs and corrections, inspect the unchanged source and resulting review
  hash, then pass the same decisions and hash to accept. The workflow records execution provenance;
  this identifies the privileged operator run, not a ClawHub user authentication claim.
  Later modes omit corrections and consume the sealed decision. Accept a small pilot first, then small waves;
  verify browse results and pause between waves to limit reactive traffic.
- `migrations:applyAcceptedPluginCategoryRefreshes {"dryRun":true}` rehearses one batch
  without persisting changes. `migrations:run` with
  `fn: "migrations:applyAcceptedPluginCategoryRefreshes"` applies accepted rows in batches
  of ten. Use the component's reset option when starting a new wave after completion;
  do not reset an in-progress cursor when resuming that wave.
- `pluginCategoryRefresh:rollback` accepts one applied journal ID with
  `confirm: "rollback-plugin-category-refresh"`. Preserve the journal and verification output.

Classification uses `OPENAI_API_KEY` and defaults to `gpt-6-luna`, with a dedicated
`OPENAI_PLUGIN_CATEGORY_MODEL` override independent of skill-summary configuration. The current
classifier revision is `plugin-single-category-v8`; superseded generated previews cannot be
accepted or applied. The model receives all 22 purpose definitions and must return exactly one
category. Missing credentials, timeouts, and
invalid output are recorded as failed fallback classifications. They cannot be accepted unchanged.
Retry those packages under a new run ID after resolving the failure, or review the exact published
source and supply an explicit correction. Applied staff decisions are independent of model revision;
superseded unreviewed generated proposals still require a fresh preview.

Corpus classification was a one-time operator-run phase:

- `taxonomy-prototype-v9` classifies categories and `topic-prototype-v1` classifies zero to five
  topics from bounded static artifact evidence. The plugin lane covers code and bundle plugins only;
  runtime plugin code is never imported or executed.
- Classification writes bounded preview rows to `catalogClassificationResults`. Preview generation
  never changes skill/package taxonomy or search digests.
- During this completed rollout, explicit author categories/topics won over generated preview data.
  Current plugin category ownership is defined in the Categories section above.
- Applied inferred categories and topics were bootstrap data only. The catalog metadata
  canonicalization migration copies current valid `inferredCategories` and `inferredTopics` into
  canonical fields only when the corresponding publisher field is absent, clears all inference
  metadata, and refreshes affected search digests.
- The migration skips promotion when a skill or package has a catalog-metadata audit record. That
  preserves publisher metadata edits and explicit topic clears that were historically stored as an
  absent `topics` field.
- The preview runner is cursor-batched and resumable. It uses an action instead of
  `@convex-dev/migrations` because it must read immutable storage blobs; the source-changing apply
  phase uses the migrations component.
- High- and medium-confidence rollout apply was a one-time production migration. The temporary
  apply migrations and operator wrappers were removed after the verified rollout completed.
- The remaining classifier helper only bounds preview evidence; it does not select metadata
  application. The retired confidence-lane selector is outside the preview contract. Historical
  apply statuses and inferred-field compatibility remain until their separate cleanup is verified.
- Remove the temporary catalog metadata canonicalization migration and the remaining inferred
  category/topic read/schema compatibility only after its production apply and migration-component
  status are verified.
