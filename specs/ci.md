# CI

Pull requests are validated by `.github/workflows/ci.yml`.

## PR Checks

The `CI` workflow runs the non-browser gates as independent jobs so their wall
times overlap and each required check reports its own failure:

- `static` runs peer dependency validation, dependency audit, formatting, lint,
  and dead-code checks. It uses a single-commit checkout because these checks
  inspect the current tree and installed packages, not Git history.
- `unit` runs the Vitest coverage suite. This replaces a separate `test` run
  because coverage already executes the test suite.
  It also records the complete initial test inventory, final file outcomes and
  native Vitest dependency records for adaptive-CI experiments. The seven-day
  artifact contains repository-relative paths, counts, hashes and timings; it
  excludes assertion text, logs and test names. Missing or incomplete evidence
  stays unknown. Recording never changes test selection or coverage thresholds.
  Script suites explicitly use the Node environment used by the commands they
  exercise, avoiding a jsdom startup for filesystem and data-processing tests.
  Backend helper suites without browser dependencies also use Node. Keep the
  environment explicit per file so browser and Convex runtime suites retain
  their own environment requirements.
  Suites exercising Convex through `convex-test` use `edge-runtime`, matching
  the generated Convex testing guidelines instead of inheriting jsdom.
- `packages` builds `packages/schema` and verifies both CLI packages, including
  their native TypeScript checks.
- CLI source and artifact tests belong to `ci:packages`. Root unit coverage
  excludes both CLI workspaces so their source tests run once, using each
  package's Node environment instead of also running under root jsdom.
- `types-build` typechecks and builds the app. Package typechecks belong to
  `packages` so CI runs them once.
- `e2e-http` runs the secretless HTTP and CLI end-to-end subset.
  GitHub-backed package publish fixtures use bounded retries for network errors,
  HTTP 408/5xx responses, and server-declared 403/429 rate limits whose retry
  window fits the five-second CI budget. Longer rate limits and deterministic
  client errors such as a missing repository fail immediately.

The `unit`, `templates-openclaw-contract`, and `playwright-smoke` jobs use
GitHub-hosted Ubuntu 24.04 runners to avoid unavailable Blacksmith registrations.
The CPU-heavy `unit` job records the runner's actual CPU, memory, and cgroup
allocation before coverage and has a ten-minute timeout to accommodate hosted
runner capacity. The short `static`, `packages`, `types-build`, and `e2e-http`
jobs also run on GitHub-hosted Ubuntu runners. Other non-browser gates retain
their five-minute timeout.

The pinned OpenClaw contract job caches only the pnpm package store, keyed by
OS, architecture, actual Node/pnpm versions, the pinned source commit and its
lockfile/package manifest. It always performs the frozen install and full
contract proof. Pull requests only restore; successful main pushes may save an
exact-key miss. There are no fallback keys or cached installed workspaces.

- `playwright-smoke` builds the app and runs a chromium browser smoke against the
  public read backend.
- `playwright-local-auth` uses `test:pw:local-auth` to start a local anonymous
  Convex backend with dev auth, then runs the chromium specs under
  `e2e/local-auth/`. Related low-risk specs are grouped so the matrix spends
  fewer runner starts while keeping publish lifecycle checks
  isolated for easier failure triage. Every shard uses the
  `ubuntu-24.04` runner image and records actual CPU count,
  load, cgroup CPU statistics, memory pressure, and free memory before and after
  the test. The matrix runs at most eight shards concurrently.
  The runner seeds the existing local skills.sh mirror fixture for the
  profile-context shard's metadata layout checks, so those assertions do not
  depend on the availability of a live public skill.

Every local-auth spec must appear in the PR matrix. When several shards split a
spec with `grep`, their combined patterns must cover every test title, including
the pre-publication security checks. The selection guard uses Playwright discovery
to compare unfiltered tests with the combined filters, including parameterized
titles and describe groups, without starting a backend. Keep the exact-artifact
and official-feed boundary cases in the isolated template shard.

Browser jobs cache downloads by the installed `playwright-core` version, runner
OS, and architecture. Unrelated Bun lockfile updates reuse those downloads.
There is no fallback across Playwright versions; `playwright install chromium`
still runs on every job to validate and install the requested browser revision.

For local reproduction, run the matching `ci:*` package scripts. `bun run ci:pr`
covers the non-browser PR gates. Linux CI uses pinned tsrs for the root typecheck;
local `ci:types-build` keeps native TypeScript for cross-platform support. The local
aggregate also uses `ci:types:packages` for native package checks; CI delegates
those checks to the required `packages` job. To reproduce the Linux root
check, run `bunx --no-install tsrs --noEmit` on a supported Linux host.
`bun run ci:playwright-smoke` assumes the chromium Playwright browser has already
been installed.

Vercel preview builds retry the full Convex deploy-and-seed pipeline up to three
times, waiting 20 seconds and then 40 seconds. Retries use fresh suffixed preview
names because duplicate names can resolve to an earlier, incomplete deployment.
All Vercel-created preview names carry a `-vercel` suffix: `--preview-create`
replaces (deletes) any same-name deployment, so a second deploy-key consumer
using raw branch names would otherwise delete Vercel's deployment mid-push
(observed 2026-07-17 as get_config_hashes/wait_for_schema 404s on every PR).

Preview cleanup runs only trusted main-branch code with a dedicated preview-only
key, pinned to ClawHub project 1479485. Raw branch identifiers can overlap another
branch's Vercel/retry namespace (for example, closing `feature/demo-vercel` must
not delete the preview of an open `feature/demo` PR). Every open PR head claims its
raw, `-vercel` and numeric `-vercel-retry-N` identifiers; ambiguous/fork head names
are preserved conservatively. Cleanup reads all open-PR pages for selection and
again after the deployment identity check, immediately before **each** deletion.
A reopened branch revokes authorization; failed/malformed GitHub reads abort
without that deletion. This is a fresh-read guard, not an atomic transaction
between GitHub and Convex. Deployment project/type/nondefault/ID/name/stable-reference
guards remain separate from branch authorization; the single-deployment endpoint
omits previewIdentifier, so it must not be required there. Manual workflow runs
are branch-scoped and dry-run by default; the script's explicit all-preview scope
also preserves open-branch claims and is not an ongoing purge policy.

To reproduce the local-auth browser gate locally, install the chromium
Playwright browser once and run:

```bash
bunx playwright install chromium
bun run test:pw:local-auth
```

To run one authenticated local browser spec through the same infra:

```bash
bun run test:pw:local-auth -- --project=chromium e2e/local-auth/<spec>.pw.test.ts
```

The local-auth runner supports Linux and macOS and uses dev auth and a local Convex deployment; it does not
need production credentials or a ClawHub auth token. It starts its own isolated
local Convex process and temporarily moves aside `.env.local` plus
`.convex/local/default`, then restores them afterward. Stop any already-running
local Convex process before running it.

Long or cross-filesystem scratch paths use a short writable ancestor on the workspace filesystem. Short `TMPDIR` overrides on that filesystem are preserved. This keeps module renames on one device and leaves room for Convex's Unix socket paths on macOS.

The runner starts the backend without publishing functions, configures the
backend environment, and then publishes once. Cron definitions read deployment
environment variables during publication, so `CLAWHUB_DISABLE_CRONS=1` must be
set before the first push. Application readiness checks never republish code,
and no development watcher can push again while the app builds. The CLI stops
its backend after the no-push bootstrap. The runner starts the provisioned
binary on the same loopback ports, verifies its deployment identity, and owns
its process group through a supervisor that also handles abrupt runner exit.

CI pins the local-auth backend with `PLAYWRIGHT_LOCAL_AUTH_BACKEND_VERSION`.
Before bootstrap, it restores the versioned binary cache or downloads the Linux
x64 release asset through GitHub's asset API with bounded retries. The archive's
SHA-256 must match before extraction and installation. Update the version,
asset ID, digest, and cache key together. This avoids the release web URL's
intermittent HTTP failures and keeps all shards on the same backend. Local runs
without the variable retain Convex's default backend selection.

The disposable backend defaults `FUNRUN_ISOLATE_ACTIVE_THREADS` to `2` before
bootstrap, limiting simultaneous V8 execution on small runners. Convex pauses
the user watchdog while a request waits for an execution permit; the one-second
UDF limit and existing system and admission limits remain unchanged. This reduces
CPU contention without serializing whole requests or changing production
configuration. An explicit process-environment override,
including `0` for the upstream unlimited default, is preserved for diagnosis.

The first push builds the external dependencies for Convex `"use node"` functions
from their installed package versions. A slow cold npm install can exceed the
backend's default 300-second HTTP timeout: its 408 response prompts a CLI retry
while the executor keeps building, and overlapping builds corrupt the shared
`build_deps` directory. The isolated runner sets `HTTP_SERVER_TIMEOUT_SECONDS=900`,
above the executor's unchanged 605-second dependency-build cap, so that cap fails
the build before a transport retry can overlap it. Before starting the backend,
it warms npm's cache with a bounded, best-effort install. Warmup and backend
retain cached package tarballs while using npm's normal metadata staleness
checks, so npm can refresh stale version lists when dependencies change. Both use
`npm_config_fetch_timeout=60000` and `npm_config_fetch_retries=5`. CI restores
and saves `~/.npm` keyed by `bun.lock` and `convex.json`. Action execution limits
are not raised.

Anonymous write-method permission checks run against the candidate’s local HTTP
handlers in the unit gate, not production resources. The same 401/body assertions
remain mandatory; authenticated live lifecycle checks remain opt-in.

The full `bun run test:e2e` suite includes token-backed CLI flows. Keep that for
local or secret-backed validation; PR CI should not require a developer auth
token or a local global ClawHub config.

## Maintenance Jobs

`Security Dataset Snapshot` exports live production security-review data for the
sanitized Hugging Face dataset. Keep its default fanout small enough that a
nightly run cannot dominate the org-level GitHub runner-registration bucket:
12 created-at shards per source kind, at most 32 planned matrix jobs, and
`max-parallel: 12`. Manual dispatches are also capped before shard planning, so a
large input cannot allocate a huge matrix before the guard runs. This workflow
publishes a complete replacement snapshot, so do not run overlapping dispatches
as a backfill strategy; make any higher-fanout backfill a deliberate temporary
workflow change with its own capacity plan.

## Required Checks

GitHub rulesets should require these status checks on `main`:

- `CI / static`
- `CI / unit`
- `CI / packages`
- `CI / types-build`
- `CI / e2e-http`
- `CI / playwright-smoke`
- `CI / playwright-local-auth`
- `Security Gate: Secret Scanning / Scan for Verified Secrets`

`CodeQL Light` is path-filtered and skipped for draft pull requests, so it should
not be marked required unless an always-present aggregate job is added.

The full multi-browser Playwright suite is not a required PR check yet. It still
needs stable read fixtures or a dedicated backend fixture before it can be a hard
gate without coupling every PR to live data and mobile-browser variance.

The reusable package publish workflow treats publication as a release gate. A
real publish waits for ClawHub's exact staged attempt to become published and
fails on blocked, failed, expired, or timed-out attempts. ClawHub dispatches the
exact pre-publication worker immediately; the scheduled worker is a recovery
path rather than the normal release trigger.

Production-only checks stay in the manual deploy workflow:

- `bun run verify:convex-contract -- --prod`
- `bun run test:e2e:prod-http`
- production Playwright smoke tests

The `deploy-production` queue serializes production deploys with the entire skills.sh sync job.
Ordinary `full` and `backend` deploys preserve the skills.sh mode and public capabilities.
Active GitHub Skill Sync still requires backend-only maintenance. Maintainers can also request
maintenance for skills.sh with `active_rollout_deploy_confirm=pause-and-restore-active-rollouts`;
the workflow pauses active modes and restores and verifies them under `always()` before smoke.

Successful `full` and `frontend` production deploys create two annotated Git
tags:

- `deploy/prod/YYYYMMDD-HHMMSSZ-<sha7>`: immutable audit tag with exact deploy
  time and commit.
- `prod/vYYYY.MM.DD.N`: clean human rollback tag, incremented per UTC day.

Both tags point to the deployed commit and record the GitHub Actions run plus the
Vercel deployment URL when GitHub's Vercel status exposes it.

Use these tags as the audit map for rollback selection. Vercel traffic rollback
still happens through Vercel's deployment rollback/promote controls; the Git tag
is the stable source pointer for the deployed build.
