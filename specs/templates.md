# Experimental Template packages

ClawHub's Template support implements the registry side of the merged
[OpenClaw RFC 0016](https://github.com/openclaw/rfcs/blob/main/rfcs/0016-templates.md),
the experimental portable-core addendum in
[RFC #48](https://github.com/openclaw/rfcs/pull/48), and the application-layer
follow-up in [RFC #52](https://github.com/openclaw/rfcs/pull/52). A
Template package describes one complete new agent using the grouped `CLAW.md`
schema. ClawHub owns publication, ownership, discovery, package detail APIs,
and hosted feed export. OpenClaw remains authoritative for local planning,
consent, new-agent addition, and provenance.

The YAML frontmatter is the portable manifest. A `CLAW.md` package envelope may
be frontmatter-only. When its body contains non-whitespace text, the exact body
text is the implicit managed `SOUL.md` workspace file; an empty or whitespace-only
body creates no implicit file. The manifest must not declare a workspace
destination that equals, contains, or is contained by that implicit `SOUL.md`
path. The exact `CLAW.md` bytes, including the body, remain in the immutable
artifact digest and provenance input. Grouped JSON has no body, creates no
implicit file, and may declare `SOUL.md` explicitly.

`CLAW.md` is the single configuration entry point, retaining `schemaVersion: 1`.
Its `agent` object carries identity and purpose plus supported native `groupChat`,
`sandbox`, `tools`, `memory`, `heartbeat`, and `humanDelay` settings. Native
`tools.profile` selects a bounded tool policy. The existing bounded tool, memory
consent, path and environment restrictions remain enforced.

`agent.model` is an optional preference naming one exact `provider/model`
reference of at most 200 characters, without aliases or auth-profile suffixes.
ClawHub validates only its shape. It does not make the provider a dependency,
carry credentials, or promise availability: OpenClaw applies the preference at
Add only when the Gateway reports that model as available and permitted, and
otherwise leaves the agent on the Gateway's default model.

Top-level `skills` and `plugins` contain exact `{ref, version}` ClawHub references
or strict `{path}` package-local directories. A single source-aware inventory
(`kind`, `source`, and either `ref`/`version` or `path`/optional metadata `name`) drives
validation output, bounded summary counts, release detail APIs and website lists.
Template version and artifact SHA-256 remain on the existing release envelope;
declared dependencies do not imply installed or connected state.

The Template detail page additionally projects `workspace` destinations that
OpenClaw loads natively into the matching tab: `skills/**/SKILL.md` and
`.agents/skills/**/SKILL.md` as skills, `.openclaw/extensions/<id>/openclaw.plugin.json`
as plugins, and `HEARTBEAT.md` as heartbeat work that Add converts into interval
automations. This projection is display-only and derived in the browser from the
pinned `CLAW.md`: it names entries from their destination path, labels them as
workspace files, and never changes the stored inventory, summary counts or
validation. Other workspace files, including guides that merely describe
optional automations, stay only under Workspace files.

Retired `packages`, `profiles`, `extensions`, `cronJobs`, `profiles/` files and
`metadata.openclaw.config` fail with migration guidance. There is no profile
compatibility mode or grandfathered publication exception. Existing archives and
ordinary agents remain unchanged. Bundled directories cannot overlap and retain
complete eligible membership, including binary support files, under the exact
Template artifact digest. Publication reads identity only from artifact-selected
SKILL.md or explicit native plugin metadata; it never invents registry provenance.

ClawHub and OpenClaw share the bundled selection limits: portable case-folded
`.git`/`node_modules` segments are excluded; eligible files are bounded to 1 MiB
each, 20 MiB aggregate and 4096 files total, with 4096 entries per tree and depth 16. Package extraction rejects links, nonregular entries and unsafe or portable
colliding paths. Registry validation preserves verified binary sizes rather than
coercing support files to text. OpenClaw's native skill/plugin installers own
local compatibility, policy checks, review and activation; registry contents do
not claim a dependency is installed or connected.

Scheduled work uses `automations`. Optional `enabled: false` preserves a paused
declaration for the native scheduler; omission retains enabled behavior. Summary
`cronJobCount` counts all declarations, including paused jobs.

The representative vectors in `fixtures/templates/conformance-v1/cases.json`
keep observable native agent/tool/heartbeat acceptance aligned with OpenClaw.

An optional package-root `BOOTSTRAP.md` carries reviewed first-run instructions.
It must be bounded, nonempty UTF-8 text and cannot also be targeted through the
portable workspace file map. Its presence is included in the bounded manifest
summary, while its contents remain only in the exact immutable artifact.
Schemas, templates, examples, fixtures, and static assets require no special
registry role: they remain ordinary declared `workspace.files` covered by the
artifact digest.

## Optional scripts

Script previews are a read operation. Publication accepts the same archive
contents as before and preserves the exact uploaded bytes. Script encoding,
location, executability and preview limits never decide publication.

Preview eligible scripts under `template-scripts/<workspace path>`.
This directory sits outside all installable folders and workspace mappings.
The strict version-one manifest stays readable by existing clients. The
release details can flag possible scripts even when the full inventory is too
large. The page requests verified paths separately for that exact public
version. The separate request uses the package reader in Node to verify
archive identity, file digests and executable bits under the existing package
limits. Ordinary detail reads keep their smaller display limits. Omit preview paths
that conflict with an installed file, including its parent or child paths.
Read code as text from the same published version. Only the recipient’s
OpenClaw installation can enable a script. Private copies keep their existing layout.

Remote MCP servers may declare a nonempty `headerInputs` array of HTTP
field names. Reject duplicates ignoring case and keep the object closed to
header values. This optional manifest field requires a supporting reader.

## Detail description disclosure

Template detail headers show at most two lines of the description by default so
long summaries do not push the publisher and installation surface down the page.
When the rendered text overflows two lines, a keyboard-accessible “Read more”
button reveals the complete, unchanged description; “Show less” collapses it
again. Short descriptions have no disclosure control. Overflow is measured from
the actual layout and rechecked on resize and font readiness, not inferred from
character count. Route metadata and registry descriptions remain untruncated.

The Personality card renders `SOUL.md` as Markdown on first paint. If the document
overflows the preview, “Show more” reveals the rest of the same document; “Show
less” restores the height limit without flattening its headings, lists, or links.

## Website catalog

The desktop header, mobile menu, and Browse footer link to `/templates` alongside Skills and Plugins. It uses
the Plugins browse layout and reads the public package list and search APIs anonymously,
with `family=template`. The URL keeps the search text (`q`) and category filter so a
filtered view can be shared. Results show download counts and link to the existing
publisher-scoped Template detail pages. Browse, category and text-search results load
more entries by cursor. Back/Forward restores the loaded page depth for that history
entry and its query/category before restoring scroll. Keep only the last 20 depth
records in browser memory; replay fresh pages and their returned cursors, never old
catalog records or cursors. New query/category combinations start at the first page.
If replay fails partway, retain the fetched rows and retry cursor, show the existing
paging error, and wait for an explicit retry rather than retrying automatically.

Global search also includes Templates. The header suggestions and `/search` list Templates as their own group, after
Skills and before Creators, and read the same ranked Template catalog query as
`/templates?q=`. Templates follow the conventions of the other result types: a row opens
the publisher-scoped detail page, the group footer and the Templates tab open
`/search?type=templates`, and an unavailable Template catalog is reported as an error
rather than as no matches while the other groups still render. Template rows show their
own artwork in color, like plugin artwork. Search analytics and manual catalog-search
attribution (`plugin-search-intelligence-web.md`) describe plugin and skill searches
only; a Templates-only search or a Template selection emits neither.

The directory and its filtered URLs share the same 1200×630 “OpenClaw Templates”
card. Its versioned PNG is bundled, not fetched from the registry, and uses the
official unadorned OpenClaw mascot instead of a specific Template or publisher.
Regenerate it with `bun scripts/generate-template-directory-og.ts` when the copy or
art changes, and bump the image path to invalidate cached unfurls.

Where a Template row shows an icon, it displays the package’s verified artwork in color,
uncropped and directly on the surface without a border, background tile, or shadow.
If the artwork is absent, untrusted or fails to load, the row uses the shared Blobster
glyph. A publisher profile picture is never a substitute for Template artwork.

## Publisher notifications

For a publisher with an email address, schedule the receipt in the same transaction
that makes the version publicly readable. A clean scan alone is too early: the
version can still be private. Waiting for the finalizer to finish is too late:
its follow-up work can fail after the version becomes public. Use the release
identity for the receipt, including when a retry first publishes the version.
Replaying a callback, resuming the finalizer, or rescanning an already-public
version must not schedule a second receipt. Link to the canonical public Template
page; claim a successful audit only when the recorded checks and report support it.

Before publication, a secret or malicious verdict notifies immediately. Reuse
the existing secret-block notice rather than sending two messages. An operational
scanner failure is not a rejection: notify only on the third consecutive failure
of the attempt, not the first two or a later failed recovery retry. These notices
identify the Template and version without exposing findings or linking to a
private submission. A missing email address does not affect publication.

## Catalog artwork

A valid `assets/icon.png` always wins. Otherwise publication resolves the parsed
`agent.identity.avatar` from its declared `workspace.files[].path` destination to its
packaged source, or decodes a bounded inline image. Only supported static artwork
is accepted; SVG is validated and rasterized, never served as SVG. Missing or
unusable artwork keeps the generic icon. Neither publication nor browsing fetches
a remote avatar, and Templates never use the bundled-plugin GitHub recovery path.

The catalog, release and Official Template feed project a verified,
content-addressed PNG through the existing `/api/v1/skill-icons/<sha256>` route. Artifact
and security gates are unchanged: metadata becomes public only after publication.

Public Template detail pages share a 1200×630 PNG with the agent name, publisher
handle, short description and hosted catalog artwork. When the artwork is absent
or unreadable the card uses the Template glyph, never the publisher's profile
image. The image route independently checks the anonymous package projection,
family and owner; query parameters cannot override the card's content. Both the
directory and detail cards place their artwork directly on the dark background,
without a tile or clipping mask.

## Launch contract

- Backend Template publication and exact-name reads are available by default.
- ClawHub exposes scoped detail pages at `/<owner>/templates/<slug>`. There are
  no dedicated browse, upload, or settings tabs for Templates. OpenClaw owns
  local Labs visibility, inspection, consent, and new-agent addition.
- Template publication still requires validation, moderation, ownership, and
  scanner checks.
- The install reference for a Template is `@publisher/slug`, matching skills.
  Templates published from OpenClaw's creator flow are stored under an unscoped
  slug, so package reads resolve `@publisher/slug` to the unscoped Template
  owned by that publisher when no exact scoped package exists. The exact name
  always wins, the owner is the current active publisher, and the rule applies
  only to Templates. Responses keep the stored package name because OpenClaw
  verifies the archive's `package.json` name against it.
- Detail pages present release security-audit status and details in the Security
  audit sidebar, not repeated as inline subtext beneath the install command. This is
  presentational only: the identity-only native Install CTA and command copy
  remain unavailable unless the package
  scan status is clean and a current release exists. Missing, pending, not-run,
  suspicious, and malicious scan states do not become ready to add.

The public catalog (package lists and search) includes eligible community and
official Templates. Every catalog read rechecks that the current publisher row is
active and its handle matches the package scope; cached search digest owner
fields are not sufficient after a publisher is deactivated, deleted, or renamed.
The existing publication, visibility, access, moderation, and scanner gates
still apply. Community entries carry creator attribution without an Official
badge. An Official designation is not required for community discovery.

The separate Official Template feed contains only canonical `@openclaw/*` Templates
owned by the active OpenClaw publisher organization with a current Official
designation. Other publishers may publish Templates under their own scope and
their published Templates remain reachable by exact-name metadata and artifact
downloads, subject to the existing ownership, scanner, moderation, and access
rules. If a Template has a publisher row, admission and finalization recheck that
it is active and matches the package scope. Legacy user-owned Templates without a
publisher row continue through the existing user-owner and scan path, but are
not admitted to the public Template catalog. Losing an Official designation does
not by itself withdraw a published artifact, remove an otherwise eligible
Template from community discovery, or prevent further publication.

The Template feed is a stored snapshot, so a pre-policy snapshot must fail closed
after deployment. A new snapshot records the restricted policy version, entry
count, and current publisher identity. The HTTP feed returns no stored bytes
until that snapshot is built; if its publisher later loses active authority, it
fails closed again until an empty or newly authorized snapshot replaces it.
Rollout must refresh the feed with the production catalog publication workflow
and verify eligible community discovery, exclusion of private, pending, blocked,
and scope-mismatched packages, direct package continuity, and revoked Official
publisher effects on the separate feed.

There is no Template feature flag to turn off for rollback. Revert or fix the
backend on `main` and run the production deploy workflow, retaining the
fail-closed Template-feed read guard in the rollback build. A code deploy does not
restore or clear the stored feed snapshot. Rebuild it under the current policy,
or replace it with an empty policy-stamped snapshot and prevent the scheduled
publisher from repopulating it until the incident is resolved. Verify that
`/v1/feeds/templates` returns no old payload bytes before restoring catalog traffic.

## Implementation history

The linked stages record earlier implementation work. Deployment feature flags
used in those stages are no longer present; the launch contract above describes
current publication and discovery behavior.

1. Add the shared grouped manifest contract, safe summary, and storage model
   ([PR #3089](https://github.com/openclaw/clawhub/pull/3089)).
2. Add feature-gated authenticated publication, package-content validation,
   CLI authoring support, and authoring docs
   ([PR #3090](https://github.com/openclaw/clawhub/pull/3090)).
3. Add feature-gated search, detail, and API surfaces
   ([PR #3091](https://github.com/openclaw/clawhub/pull/3091)).
4. Add a separately gated hosted Templates feed and a repeatable published-package
   proof through OpenClaw `templates add --dry-run`
   ([PR #3092](https://github.com/openclaw/clawhub/pull/3092)).
5. Validate the portable `CLAW.md` prompt body, project it as managed
   `SOUL.md` capability metadata, and prove the feed-to-OpenClaw mapping
   ([PR #3262](https://github.com/openclaw/clawhub/pull/3262), stacked after
   PR #3092).
6. Adopt conventional harness profiles, package-root bootstrap, native
   OpenClaw extensions, and ordinary application assets
   ([PR #3328](https://github.com/openclaw/clawhub/pull/3328)).

The hosted projection uses the separate
[experimental Template feed contract](experimental-template-feed.md), not an extension
of the stable plugin/skill catalog feed v1 schema.

The shared validator follows the RFC's strict v1 contract: strings are not
trimmed into validity, MCP package selectors must resolve exact versions,
process environment keys follow OpenClaw's host-wide safety policy, and tool
filters accept only exact names plus `*` wildcards. Registry validation must
not accept a declaration that the applying OpenClaw client rejects.

`OPENCLAW_TEMPLATE_HOST_ENV_POLICY_V1` is the versioned cross-repository
compatibility artifact for that environment policy. It records the exact
OpenClaw source path, consumer commit, and source-file SHA-256; ClawHub derives
its blocked-key lookups from the artifact and runs every key/prefix as a
conformance vector. A policy change requires a new reviewed artifact version or
an intentional update of the existing experimental v1 contract.

Manifest rejections expose stable `template_v1_*` diagnostic codes with phase
`schema`, plus the field path and human-readable message. Consumers may branch
on the code and phase; messages are explanatory text rather than identifiers.

The durable version document stores the bounded manifest summary and normalized
dependency inventory. Its
field structure is built from `createTemplateManifestSummarySchema` in both the
public ArkType contract and the Convex storage validator. Convex cannot express
the summary text-length caps, so publication must validate or derive summaries
through the shared schema before storage.
Templates use the existing package publication pipeline. `package.json` declares
the package identity, version, and package-relative `openclaw.template` manifest
path. Publication parses `CLAW.md` YAML frontmatter and validates the manifest, native
agent settings, exact dependency references, workspace files and optional bootstrap. A non-empty
Markdown body is the portable agent prompt and maps to managed `SOUL.md`;
publication rejects a body combined with any explicit `SOUL.md` workspace
declaration. The release retains the exact artifact and a bounded derived
summary, including implicit prompt and bootstrap presence, rather than
duplicating the full manifest, prompt body, profile, or bootstrap content into
Convex storage. There is no ClawHub deployment flag for Template publication.
The `family: template` path preserves ownership, moderation, scanning, and release
invariants. OpenClaw independently controls local discovery and addition through
Settings > Labs (`gateway.controlUi.experimental.templates`).

The CLI chooses a Template display name from explicit display metadata, then the
validated `CLAW.md` `agent.name`, then the archive filename with its extension and
known artifact-version suffix removed. README headings never supply Template
identity: README is optional documentation, while `CLAW.md` is the required
manifest. Non-Template package README and source-folder fallbacks stay unchanged.

Experimental Template publication is exact-artifact-only:

- The publisher must submit an already-built npm-pack `.tgz`; source folders,
  GitHub checkouts, extracted-file payloads, and the legacy public-action path
  cannot publish a Template release.
- The publisher supplies the canonical lowercase SHA-256 of that tarball.
  ClawHub recomputes the digest from the uploaded bytes before mutation and
  rejects a missing or mismatched digest.
- The verified tarball digest remains the artifact identity through staged
  scanning, finalization, publication status responses, and exact-byte
  download.
- Staged retry identity includes the actor, owner, package name, version, and
  verified artifact digest. Only an exact retry may reuse the same active
  pending attempt or active published release. A different actor, owner, or
  digest, a terminal attempt, or a deleted, blocked, quarantined, revoked, or
  malicious release remains a version conflict.
- Retry compatibility is scoped to Templates. Existing non-Template package behavior
  and historical attempt recovery remain unchanged unless they already carry
  the exact artifact metadata required by their own contract.

## Canonical format and independent persisted storage

Template authoring and registry import use package.json.openclaw.template pointing
to CLAW.md. The retired openclaw.claw selector is rejected, including packages
that also declare the canonical selector. There is no historical archive-reader
exception. All 150 first-party experimental Templates are owned and unused
externally; regeneration is an explicitly owned catalog task, not a reason to
retain obsolete format admission.

This format decision does not rename the database. Physical family: "claw",
clawProfilePolicyVersion, clawManifestSummary and the feed claw* marker columns
remain the persisted storage contract, including package digest indexes. New
public filters/DTOs remain canonical Template names; ordinary plugin and skill
rows and their authority rules are unchanged.

The dedicated feed keeps its physical row ID and sequence. Serving requires a
canonical Template wire payload, its exact stored checksum/count, and current
publisher/policy authority. Old-format snapshots fail closed rather than being
projected. The existing normal publication owner writes canonical payloads into
the same row; no new migration, backfill or runtime policy/configuration is added.

Published package/version/digest coordinates remain immutable. Regeneration must
produce new artifact identities/versions under the catalog owner's authority;
this source cleanup does not authorize rewriting existing bytes, republishing,
deploying or mutating production. Generic archive safety, ownership, scanning,
trust and installability checks remain mandatory and independent of this format.
