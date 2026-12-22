# AI Catalog publication

ClawHub is a producer, not a crawler. This rollout includes skills and plugins only; Templates are excluded. An AI Catalog client can start at the origin or
a publisher profile, then follow nested catalogs without knowing ClawHub's API.
This is a public projection, not the official hosted feed: do not assign official
trust, change the existing feed wire format, import external catalogs or infer
install permission. See [HTTP API](../docs/http-api.md#ai-catalog).

## Contract

- Enumerate publisher and owner indexes into bounded, immutable ID membership chunks.
  Root -> publisher-directory shard -> publisher directory -> artifact shard stays
  within the upstream CLI's four-level traversal budget. Every shard is a sibling;
  no leaf exposes a next-page catalog. Publish only complete directory generations.
- Membership snapshots never grant visibility. On every shard read check publisher
  identity/active status, current ownership, publication, and moderation. A changed
  handle cannot inherit a former publisher's chunks. Old generations are checked too.
  Never cache release documents, storage IDs, or private metadata in public output.
- Refresh membership on demand after five minutes and retain old generations for 24 hours for in-flight crawlers.
  Clean retired chunks in bounded batches. A cold snapshot returns 503/Retry-After;
  a directory over the client's 10 MiB ceiling fails explicitly, never truncates.
- Reuse public browse, publication and download policy. Return only pinned downloads.
  Query invalidation follows the underlying rows. Revalidate HTTP snapshots by ETag
  on each use instead of serving stale pages after moderation. A crawl is not a
  transaction across pages. Client-supplied hosts must not override artifact origins.
- Use stable publisher/name/kind identifiers independent of version. Declare media
  types for actual bytes, not listing pages. The Agent Plugins ZIP is a separate
  representation; do not reuse the stored archive digest or change existing bytes.
- Preserve the primary host format when a root Agent Plugins manifest coexists.
  Validate using pinned schemas, not publisher-supplied remote schema URLs. A
  malformed companion does not invalidate a native plugin. Standalone 1.1.0
  manifests must validate. Older 1.0.0 bundles keep their existing publication
  rules, but only a validated archive may claim the Agent Plugins media type.
  Prefer explicit representative queries, then public starter prompts.
  Expose only explicitly selected fields,
  never scan evidence, private notes, raw manifests or storage IDs.

## Rollout

Run the local-auth test in e2e/local-auth/ai-catalog.pw.test.ts with
AI_CATALOG_VALIDATE=1 and the upstream ai-catalog CLI on PATH. The SDK's network
client requires public HTTPS; the local runner fetches real HTTP and uses the SDK
parser and authoring validator instead.

After a full deployment verify the exact production SHA and both discovery paths.
Run migrations:runAgentPluginBackfillPage on the verified deployment first with
{"dryRun":true}. Continue with cursor set to continueCursor until isDone, summing
scanned, matched, invalid, and missingOrMismatched. This bounded action must read
manifest blobs from storage, which a migrations component mutation cannot do.
It verifies the stored file hash and rechecks eligibility in the write transaction.
Review the counts and public listing impact before applying. Restart from the first
page with {"dryRun":false,"confirm":"backfill-agent-plugins"}; save each cursor
and check patched counts. Repeat the dry run to verify no eligible matches remain.
No republishing is required. Remove temporary migration code separately after
verification and operator approval.

Validate the live nonempty root with the upstream CLI, follow a real publisher and
fetch a pinned artifact. Check for existing direct or nested entries before submitting
only the root to [Awesome AI Catalogs](https://github.com/Agent-Card/awesome-ai-catalogs/issues/new?template=add-catalog.yml).
