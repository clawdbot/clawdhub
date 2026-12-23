# Publisher package counts

Public publisher totals count a package only when it has a published release. A staged parent, with no latest release, no latest version summary, and a version count of zero, is not a published package.

## Stored counters

`publishedPackages` and the download, install, and star totals are denormalized. Complete stored counters normally move by the difference between the previous package and the next package.

Before this rule, every package that was not soft-deleted incremented `publishedPackages`. A deployment can therefore already store `publishedPackages: 1` for a parent that has no public release.

## First publication

When a package gains its published-package count, the package trigger does not add that difference to the stored counter. It recomputes the publisher from the current skill and package rows. Publishing the first release of a parent that was already counted replaces the stored total with one published package. It does not store two.

Download, install, and star changes on a package that stays published still use the difference. Removing a published package also uses the difference, which was already correct under the old rule and avoids a full catalog read on deletion. Those updates do not recompute the publisher.

## Rollout

Deploy this code before running the publisher stat backfill. The backfill uses the same contribution rule. Running it on the previous deployment would write the staged parent back into the total.

After deploy, either step corrects an idle publisher:

1. `maintenance.backfillPublisherStatsInternal` recomputes every publisher. Run it so a publisher that does not publish or delete a package still loses the extra staged count.
2. The next first publication that increases a publisher's published-package count recomputes that publisher immediately, including when the backfill has not reached it yet.

The first-publication path is safe before the backfill finishes. The backfill is still required for publishers that do not cross that boundary.

## Profile tabs

Templates are stored as packages, so `publishedPackages` counts plugins and templates together. That stored counter keeps its meaning for publisher lists, settings, and abuse scoring.

The public profile and its share image do not use those stored distribution totals. They read the publisher's active skill and package indexes and apply the ordinary profile listing rules (not category-standing eligibility). Only listed rows contribute downloads, installs and stars. The package count includes both plugins and templates; blocked, private, consolidated and staged parents contribute nothing. Pending hosted skills require the same public fallback as the paginated Skills tab.

A bounded read must finish before it can report an exact count. If the row, byte or version-lookup budget is exceeded, the API returns `null` for the affected counts and combined usage, not a partial sum or a synthetic zero. Unaffected counts remain available; tabs and pagination still work without badges.

`publishers.listPublishedPage` applies the same split. `kind: "plugin"` returns every package family except templates, and `kind: "template"` returns only templates, linked at `/<publisher>/templates/<slug>`.

When a publisher has at least one plugin, Plugins is the first tab and opens by default. Otherwise Skills stays first, and a template-only publisher still opens on Templates. An explicit tab link takes precedence over the default.

The website shows the Templates tab only when the profile response carries `templates`. A website build that is newer than the deployed backend therefore keeps the previous two tabs and never sends the `template` kind to a backend that would reject it.

Topic filters apply to loaded profile rows, not a complete catalog. Keep Load more available while the paginated query has more rows, including with a topic selected. Changing sort restarts pagination and resets the topic to All so a topic absent from the new first page cannot leave the catalog blank. Full display manifests remain separate from paginated lists.

## Membership-only UI reads

The dashboard, Add page, skill and plugin publishing, skill detail, skill security audit, and publisher profile request `publishers.listMine` with `includePublishedItems: false`. They need publisher identity, membership roles, and counters, not the published inventory. Their existing authentication guards and owner-selection rules stay unchanged.

Complete stored counters let these summary reads avoid loading skill and package rows. Publishers with incomplete legacy counters still use the existing catalog fallback. The API default continues to include the full inventory for callers that need it.

The profile's skill display manifest reads no packages, and no skill rows unless a source has a renderable manifest. A mixed-kind request stops at the first public, published package. A renderable manifest still needs the full public skill set: group entries can match by slug, name, or path, and every unclaimed skill belongs in Other skills. Do not cap either the source list or the skill list without a way to continue through all groups in order.

## Publisher-only category standings

Catalog listings and their browse order stay public. The standings report is private: only the active personal owner or a current organization publisher, admin, or owner may read it. Use the same publisher scope and live artifact-ownership check as the daily report. Never treat a historical uploader, a profile handle, a label from a digest, or a platform role as proof of access. Recheck on ownership and membership changes; discard the open view on access loss.

Assign positions in the bounded public browse order before filtering. This preserves the position a publisher can verify in the catalog without returning other publishers’ rows. Missing rows do not imply zero, and partial coverage does not establish a denominator. Private HTTP responses must not be shared or stored. The CLI must confirm the returned publisher before displaying any positions, including JSON. Release the compatible CLI before the server cutover; older clients must receive upgrade guidance and no standings.
