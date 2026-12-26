# Endor in the plugin scan pipeline

## Intent

Endor adds dependency and function-reachability analysis to code-plugin release
scans. It runs inside the existing ClawHub security worker, on the same queue,
lease and completion as every other release scan. Publish and rescan requests
return without waiting for it.

Endor is **report-only**. Its result is saved on the release and shown on the
plugin's security audit page. It is never passed to the ClawScan judge, so it
cannot change publication, quarantine, download policy or moderation. The judge
verdict alone controls moderation.

## Eligibility

A claimed job runs Endor when:

- `CODEX_SECURITY_SCAN_ENDOR_ENABLED=1`, and
- the job is a package release whose family is `code-plugin`.

That covers official and community code plugins. Skills and bundle plugins never
run Endor. The `package-scan-backfill` cron enqueues Endor report-only jobs for
releases whose Endor result is missing or `failed` (see
`specs/plugin-single-scan-routing.md`); any other scan also refreshes it.

## Result contract

- Keep only findings tagged `FINDING_TAGS_REACHABLE_FUNCTION`. Reachable
  dependencies and potentially reachable functions are dropped.
- Store a bounded summary on the release: at most 50 findings with 2,000-character
  summaries, plus the total reachable-function count.
- An artifact without `package.json` at its root or under `package/` (including
  legacy ZIP layouts) is saved as `skipped`, never as a clean scan. So is a
  package with a root `pnpm-lock.yaml`: `endorctl` needs pnpm for it, and the
  scanner image only runs npm and Yarn through credential-stripping shims.
- A scanner failure or timeout is saved as `failed` with a generic reason. It
  does not fail or immediately retry the job; the backfill cron re-enqueues it
  later, and owners or admins can request a rescan.
- Proven resource exhaustion is the exception: when cap-specific OOM
  evidence tied to the scan exists — the wrapper's reserved exit code 75,
  emitted only when endorctl is SIGKILLed while this container's own
  cgroup v2 cap counter (`memory.events` `oom`) and `oom_kill` both move
  during the scan — the result is
  saved as `skipped` with a reason naming the limit, while the scanner-stage
  failure count still records that Endor died. A bare SIGKILL (exit 137,
  e.g. an operator stop below the cap) proves nothing and stays `failed`.
  Backfill only re-enqueues missing or `failed` reports, so an unchanged
  artifact is not retried under the same cap on every pass. A manual rescan
  still re-runs Endor, e.g. after the cap changes. An `oom_kill`-only delta
  proves nothing: a host-wide OOM can kill a process in the container while
  it is below the cap, so that failure stays `failed` and retryable. Docker
  `State.OOMKilled` proves no more (on cgroup v2 it is published from
  `oom_kill` alone), so a direct container kill that never lets the wrapper
  record cap evidence also stays `failed`. Cgroup v1 is not evidence
  either: `memory.failcnt` increments on limit hits that recover through
  reclaim, so it cannot attribute a later kill to this container's cap
  (and a container-rooted controller mount makes the membership path
  unreliable to resolve), so v1 kills stay `failed` and retryable. The
  wrapper's stderr cap line is an operator diagnostic only and carries no
  terminal authority: scanner/plugin text shares stderr and could spoof
  the line, so classification reads the wrapper-owned exit code, never
  stderr. Every other scanner status flattens to exit 1 in the wrapper,
  including a scanner exit of 75 without counter proof, so the reserved
  code cannot self-certify.
- A later scan replaces the stored result; this is not a report archive. The
  previous result stays visible while replacement work is queued or running.

## Execution

After the artifact is materialized, the worker prepares Endor and bundled
SkillSpector concurrently and waits for both before starting the single ClawScan
judge. Endor has its own 20-minute budget (`CODEX_SECURITY_SCAN_ENDOR_TIMEOUT_MS`).
Bundled SkillSpector roots run sequentially, each with the ClawScan timeout,
under a shared 20-minute preparation ceiling.

The worker copies the artifact into a disposable directory and normalizes it for
npm: it renames `npm-shrinkwrap.json` to `package-lock.json` and drops
`workspace:` dev dependencies, which published packages cannot resolve. It also
removes a `packageManager` value naming pnpm and any `pnpm-workspace.yaml` beside a `package.json`.
Either one makes `endorctl` demand the pnpm binary at host-check, even when an
npm lockfile is present, though neither changes what npm resolves. Without a
pnpm lockfile, these packages scan like any other npm package. Runtime
dependencies are unchanged. The uploaded artifact remains the source of truth.

Endor runs with `docker run --rm` (Docker auto-removes the exited container on success, so a successful scan cannot leak a stopped container if the worker is interrupted; failure paths, including a proven OOM, still run the fallback removal below) from a digest-pinned image built by the manual
`Endor Scanner Image` workflow (`scripts/security/endor/`). The worker does
not load `scan.sh` from the checkout: a wrapper change only takes effect
after that workflow rebuilds the image from `main` and
`CODEX_SECURITY_SCAN_ENDOR_IMAGE` is updated to the new digest in every
environment that enables Endor (see Hosted configuration). Until the pin
moves, the old wrapper's behavior stands — an old wrapper never emits the
reserved exit code 75 (it flattens kills to exit 1, whatever diagnostic
line it prints), so an endorctl-only kill under the old image stays
`failed`/retryable, never a false terminal skip. The container:

- mounts the normalized package read-only and works on a fresh Git snapshot,
  discarding submitted `.git` and `node_modules`;
- rejects packages containing `.npmrc`;
- installs firewall rules blocking private, link-local and special-use IPv4/IPv6
  destinations, then drops all capabilities and runs as the unprivileged `node`
  user (it uses public DNS resolvers because the firewall blocks private ones);
- is capped at 3 GiB of memory with no swap, so a shard's default 4 concurrent
  scans leave headroom on the 16 GB hosted runner. The `/tmp` tmpfs, which
  holds the npm tree, npm cache and call graph, counts against the cap. An
  oversized scan is killed inside its own container and only its report is
  skipped (see the result contract); backfill does not re-enqueue it, so a
  package that never fits is not rescanned on every pass. Without
  the cap, from 2026-11-07 concurrent scans of large packages exhausted the
  runner: the kernel killed the worker, or GitHub lost contact with the runner;
- runs npm and Yarn through shims that strip Endor credentials and disable
  dependency scripts. The image pins an npm version that also suppresses Git
  dependency `prepare` scripts; the isolation proof below checks this.

The wrapper accepts Endor's exit 128 (policy findings), treats empty output from
a successful scan as no findings, and fails when Endor logs analysis or
call-graph errors even if it exits zero.

`--rm` auto-removes the container when it exits, so after a successful
scan no follow-up removal runs. Every non-success path goes through the
worker's catch block — a failed scan, a timeout, and a direct
proven-OOM wrapper exit 75 alike — and there the worker still runs the
fallback `docker rm --force`, because killing the Docker CLI does not
stop a still-running container; already-gone (including auto-removal
already in progress) is harmless. Removal is best effort: a failed
removal is added to the recorded error. The one exception is a proven
OOM skip: a fallback removal failure there is recorded in the
diagnostic (error and stderr, warning budgeted first within the
diagnostic limit) but does not demote the terminal `skipped` result
back to a retryable `failed`, which would re-enqueue the same
over-limit artifact.

Auto-removal can itself fail in the daemon (writable-layer release or
container-filesystem removal), in which case `docker run --rm` returns
125 and masks the wrapper's exit status — including a proven-OOM 75,
which would otherwise be saved `failed` and re-enqueued by backfill. In
that failure the daemon may also mark the container `dead`, or
`removing` while the removal unwinds, before the CLI reports the wait
failure. On a non-timeout 125 the worker therefore inspects the named
container before fallback cleanup and recovers the terminal skip only
when the daemon recorded `State.Status` `exited`, `dead`, or `removing`
with `State.ExitCode` 75, the wrapper's reserved code (scanner text
cannot forge it; see the result contract). Dead/removing only occur
after the process has exited, so they carry the same recorded exit as
`exited` and widening the accepted states adds no spoof surface.
`State.OOMKilled` is not read. Inspect failure, any other recorded
state (`running`/`created`/`paused`/`restarting`), or any other
recorded exit leaves the original 125 a retryable `failed`; timeouts
never recover, and a direct exit 75 never inspects. A recovered skip
records the daemon-recorded state and exit (e.g. `dead 75`) and both
cleanup errors in the diagnostic — the masking auto-removal failure
and any fallback removal failure — warning budgeted first within the
diagnostic limit, and keeps the scanner-stage failure count. If the timeout lands while Docker is still
creating the container, the daemon can finish creating it after the removal.
That container is never started, so it runs nothing; the disposable runner
discards it at job end.

`scripts/security/endor/fixtures/run.sh` is the manual isolation proof. It runs
inside the real image, behind the real entrypoint and with the worker's
container flags, and fails if the scan runs as root, if a private-network
listener accepts a connection, or if the real npm or Yarn sends a synthetic
secret to a registry or runs a dependency script. Run it before changing the
image, npm, Yarn, `scan.sh` or the egress guard. The script header has the
command.

Endor credentials reach only the Docker CLI and the container. The ClawScan
judge and other scanners never receive them.

## Saved Endor projects

Each release creates a persistent Endor project. Its Git origin is
`https://clawhub.ai/api/v1/packages/<package>/versions/<version>/artifact/download`
with every path segment encoded, including the scope's `@`. Both `--project-tags`
and `--tags` are `plugin:<name>,version:<version>`, with literal commas and
percent signs in the version percent-encoded. The identity comes only from the
claimed job, never from the submitted manifest or signed download URLs.

## Hosted configuration

The `Security Scan Codex Worker` workflow reads, per GitHub environment:

- `CODEX_SECURITY_SCAN_ENDOR_ENABLED`: master switch.
- `CODEX_SECURITY_SCAN_ENDOR_IMAGE`: the scanner image pinned by `@sha256:`
  digest. Copy it from the image workflow's job summary.
- `ENDOR_NAMESPACE`, optional `ENDOR_API`, and the `ENDOR_API_CREDENTIALS_KEY` /
  `ENDOR_API_CREDENTIALS_SECRET` secrets.

The worker logs in to GHCR with its read-only package token, pulls the pinned
image, and removes that login before claiming work.

## Rollback

Set `CODEX_SECURITY_SCAN_ENDOR_ENABLED=0` and let active jobs finish. Keep the
backend schema and result handlers deployed: stored results remain readable.

Do not redeploy a backend schema without the optional `endorAnalysis` field
after results exist; Convex rejects those documents. Do not delete stored results
to make an old schema deployable.
