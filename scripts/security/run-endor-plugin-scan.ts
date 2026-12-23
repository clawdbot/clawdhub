import { randomUUID } from "node:crypto";
import { chmod, cp, lstat, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { z } from "zod";
import type { EndorAnalysis } from "../../convex/lib/endorAnalysis";
import { CommandFailure, runWorkerCommand } from "../lib/runWorkerCommand";
import { redactWorkerPublicText } from "../lib/workerRedaction";

const ENDOR_SECRET_ENV_KEYS = [
  "ENDOR_TOKEN",
  "ENDOR_API_CREDENTIALS_KEY",
  "ENDOR_API_CREDENTIALS_SECRET",
] as const;
const ENDOR_ENV_KEYS = ["ENDOR_API", "ENDOR_NAMESPACE", ...ENDOR_SECRET_ENV_KEYS] as const;
const CHILD_RUNTIME_ENV_KEYS = [
  "PATH",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  // The host Docker CLI needs its selected context. Container variables are
  // explicitly selected with --env.
  "HOME",
  "DOCKER_CONFIG",
] as const;
const DEFAULT_ENDOR_TIMEOUT_MS = 20 * 60 * 1000;
const DOCKER_REMOVE_TIMEOUT_MS = 10_000;
// Hosted ubuntu-22.04 runners have 16 GB, and a shard runs 4 scans at once by default.
const ENDOR_CONTAINER_MEMORY = "3g";
// Community packages with large dependency trees produce reports over 8 MiB.
// Only the bounded summary is kept; diagnostics are capped separately.
const MAX_ENDOR_REPORT_BYTES = 64 * 1024 * 1024;
const MAX_ENDOR_COMMAND_DIAGNOSTIC_BYTES = 128 * 1024;
const MAX_ENDOR_DIAGNOSTIC_CHARS = 20_000;
// Reserved wrapper exit code for a proven container-cap OOM kill. Only
// scripts/security/endor/scan.sh emits it, and only when endorctl exits
// 137 while this container's own cgroup v2 cap counter and oom_kill both
// move; every other scanner status is flattened to 1 by the wrapper, so
// scanner/plugin output can never self-certify a terminal skip.
const ENDOR_OOM_EXIT_CODE = 75;
// Docker CLI exit when the daemon errors while waiting to auto-remove a
// --rm container: it masks the container's own exit status, including a
// proven-OOM 75, behind a generic daemon error.
const DOCKER_AUTO_REMOVAL_EXIT_CODE = 125;
const MAX_SUMMARY_FINDINGS = 50;
const MAX_SUMMARY_TEXT_CHARS = 2_000;
const REACHABLE_FUNCTION_TAG = "FINDING_TAGS_REACHABLE_FUNCTION";

const unknownRecordSchema = z.record(z.string(), z.unknown());
const packageReleaseSchema = z.object({
  package: z.object({ name: z.string().min(1) }),
  release: z.object({ version: z.string().min(1) }),
});
const endorFindingSchema = z.object({
  meta: z
    .object({
      description: z.string().optional(),
      name: z.string().optional(),
    })
    .optional(),
  spec: z.object({
    extra_key: z.string().optional(),
    finding_tags: z.array(z.string()).optional(),
    level: z.string().optional(),
    summary: z.string().optional(),
    target_dependency_package_name: z.string().optional(),
    target_dependency_version: z.string().optional(),
  }),
});
const endorRawReportSchema = z.object({ all_findings: z.array(endorFindingSchema) });

export type EndorCommandDiagnostic = {
  args?: string[];
  // The worker records the thrown failure message; the runner never sets it.
  error?: string;
  exitCode?: number | null;
  stderr?: string;
  stdout?: string;
  timedOut?: boolean;
};

// Exit 137 is SIGKILL, which alone does not prove memory exhaustion: an
// operator stop or daemon restart below the cap also returns 137, and that
// artifact could succeed on retry. Terminal classification therefore needs
// cap-specific OOM evidence tied to this scan, carried on the wrapper's
// reserved exit code (ENDOR_OOM_EXIT_CODE): scan.sh emits it only when
// endorctl is SIGKILLed while this container's own cgroup v2 cap counter
// (memory.events "oom") and oom_kill both move during the scan. An
// oom_kill-only delta can be a host-wide OOM below the cap and proves
// nothing. The wrapper's stderr cap line is diagnostic only and carries
// no terminal authority: scanner/plugin text shares stderr and could
// spoof the line, so stderr is never classified. Docker's
// State.OOMKilled is NOT cap evidence either: on cgroup v2 the runtime
// publishes it from oom_kill alone, so a host-wide OOM below the cap sets
// it too. A direct container kill that never lets the wrapper record cap
// evidence therefore stays a retryable failure, as does a bare 137. The
// wrapper only records evidence on cgroup v2: v1 memory.failcnt
// increments on reclaimable limit hits, so it cannot attribute a later
// kill to this container's cap, and v1 kills stay retryable. An old
// pinned wrapper never emits the reserved code (it flattens kills to
// exit 1), so pre-rollout kills stay retryable, never false skips. The
// one recovery path is a Docker auto-removal error (exit 125) masking
// the wrapper status: the catch block then accepts only the named
// container's daemon-recorded exited/dead/removing + reserved-code
// state, inspected before fallback cleanup. Dead/removing only occur
// after the process has exited, while the daemon unwinds the failed
// auto-removal, so widening the accepted states adds no spoof surface.
export function isEndorResourceExhaustion(error: unknown): boolean {
  if (!(error instanceof CommandFailure) || error.timedOut) return false;
  return error.exitCode === ENDOR_OOM_EXIT_CODE;
}

export function isEndorPluginScanEnabled(family: string | undefined): boolean {
  // Endor resolves npm dependencies, so only code plugins are eligible.
  return process.env.CODEX_SECURITY_SCAN_ENDOR_ENABLED === "1" && family === "code-plugin";
}

async function isRegularFile(path: string) {
  return (await lstat(path).catch(() => null))?.isFile() === true;
}

async function normalizePackageRoot(scanRoot: string, manifestDirectory: string) {
  const packageRoot = relative(scanRoot, manifestDirectory).replaceAll("\\", "/") || ".";
  const manifestPath = join(manifestDirectory, "package.json");
  let parsedManifest: unknown;
  try {
    parsedManifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    throw new Error(`Endor scan package.json is invalid at ${packageRoot}`, { cause: error });
  }
  const manifest = unknownRecordSchema.parse(parsedManifest);
  let manifestChanged = false;
  const devDependenciesValue = manifest.devDependencies;
  if (devDependenciesValue !== undefined) {
    const devDependencies = unknownRecordSchema.safeParse(devDependenciesValue);
    if (!devDependencies.success) {
      throw new Error(`Endor scan devDependencies is invalid at ${packageRoot}`);
    }
    // Published packages keep monorepo dev links that npm cannot resolve.
    const workspaceDependencyNames = Object.entries(devDependencies.data)
      .filter(([, version]) => typeof version === "string" && version.startsWith("workspace:"))
      .map(([name]) => name);
    if (workspaceDependencyNames.length > 0) {
      for (const name of workspaceDependencyNames) delete devDependencies.data[name];
      manifest.devDependencies = devDependencies.data;
      manifestChanged = true;
    }
  }
  // endorctl requires the pnpm binary whenever packageManager names pnpm, even
  // next to an npm lockfile. A root pnpm-lock.yaml is skipped before this runs,
  // so these packages resolve with npm like any lockfile-less package.
  if (typeof manifest.packageManager === "string" && /^pnpm(@|$)/.test(manifest.packageManager)) {
    delete manifest.packageManager;
    manifestChanged = true;
  }
  if (manifestChanged) {
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  }
  // pnpm-workspace.yaml makes endorctl require pnpm too; npm never reads it.
  await rm(join(manifestDirectory, "pnpm-workspace.yaml"), { force: true, recursive: true });

  const shrinkwrapPath = join(manifestDirectory, "npm-shrinkwrap.json");
  const packageLockPath = join(manifestDirectory, "package-lock.json");
  if ((await isRegularFile(shrinkwrapPath)) && !(await isRegularFile(packageLockPath))) {
    await rename(shrinkwrapPath, packageLockPath);
  }
}

async function normalizePackageTree(scanRoot: string, directory = scanRoot): Promise<void> {
  if (await isRegularFile(join(directory, "package.json"))) {
    await normalizePackageRoot(scanRoot, directory);
  }
  // List after normalizing, which can remove entries.
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === ".git" || entry.name === "node_modules") continue;
    await normalizePackageTree(scanRoot, join(directory, entry.name));
  }
}

// The container's node user must be able to read files the artifact stored as
// owner-only. The mount is read-only, so this only adds read and search bits.
async function makeTreeReadable(path: string): Promise<void> {
  const info = await lstat(path);
  if (info.isSymbolicLink()) return;
  await chmod(path, info.mode | (info.isDirectory() ? 0o555 : 0o444));
  if (!info.isDirectory()) return;
  for (const name of await readdir(path)) await makeTreeReadable(join(path, name));
}

function endorTimeoutMs(env: NodeJS.ProcessEnv) {
  const parsed = Number(env.CODEX_SECURITY_SCAN_ENDOR_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_ENDOR_TIMEOUT_MS;
}

function dockerEnv(workspace: string, source: NodeJS.ProcessEnv, extraKeys: readonly string[]) {
  const env: NodeJS.ProcessEnv = {
    NO_COLOR: "1",
    TEMP: workspace,
    TMP: workspace,
    TMPDIR: workspace,
  };
  for (const key of [...CHILD_RUNTIME_ENV_KEYS, ...extraKeys]) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function redactEndorDiagnosticText(
  value: string,
  env: NodeJS.ProcessEnv,
  maxChars = MAX_ENDOR_DIAGNOSTIC_CHARS,
) {
  let redacted = value;
  for (const key of ENDOR_SECRET_ENV_KEYS) {
    const secret = env[key];
    if (secret) redacted = redacted.replaceAll(secret, "[redacted-secret]");
  }
  return redactWorkerPublicText(redacted, maxChars);
}

// Redact a diagnostic whose trailing warning must survive truncation: the
// redacted warning is budgeted first and the scanner output gets whatever
// room remains (less the truncation marker), so a long stderr can never
// push the warning past the diagnostic limit.
function redactEndorDiagnosticWithWarning(
  value: string,
  warning: string,
  env: NodeJS.ProcessEnv,
) {
  if (!warning) return redactEndorDiagnosticText(value, env);
  const redactedWarning = redactEndorDiagnosticText(warning, env);
  const headBudget = Math.max(
    0,
    MAX_ENDOR_DIAGNOSTIC_CHARS - redactedWarning.length - 64,
  );
  return `${redactEndorDiagnosticText(value, env, headBudget)}${redactedWarning}`;
}

function normalizeSeverity(value: string | undefined) {
  return (
    value
      ?.replace(/^FINDING_LEVEL_/, "")
      .trim()
      .toLowerCase() || "unknown"
  ).slice(0, 64);
}

function normalizeFindingSummary(finding: z.infer<typeof endorFindingSchema>) {
  const advisory = finding.spec.extra_key?.trim();
  const dependency = finding.spec.target_dependency_package_name?.trim();
  const dependencyVersion = finding.spec.target_dependency_version?.trim();
  const dependencyLabel =
    dependency && dependencyVersion && !dependency.endsWith(`@${dependencyVersion}`)
      ? `${dependency} ${dependencyVersion}`
      : dependency || dependencyVersion;
  const reportedSummary =
    finding.spec.summary?.trim() || finding.meta?.description?.trim() || finding.meta?.name?.trim();
  return (
    reportedSummary ||
    [advisory, dependencyLabel].filter(Boolean).join(" in ") ||
    "Endor reported a reachable vulnerable function"
  ).slice(0, MAX_SUMMARY_TEXT_CHARS);
}

async function resolvePackageArtifactRoot(workspace: string) {
  for (const candidate of [join(workspace, "artifact", "package"), join(workspace, "artifact")]) {
    if (await isRegularFile(join(candidate, "package.json"))) return candidate;
  }
  return undefined;
}

export async function runEndorPluginScan(input: {
  env?: NodeJS.ProcessEnv;
  onDiagnostic?: (diagnostic: Partial<EndorCommandDiagnostic>) => void;
  packageRelease: { package?: unknown; release?: unknown };
  workspace: string;
}): Promise<EndorAnalysis> {
  const env = input.env ?? process.env;
  // Only claimed release metadata identifies the saved Endor project; artifact
  // manifests and signed download URLs are untrusted or contain credentials.
  const release = packageReleaseSchema.parse(input.packageRelease);
  const name = release.package.name;
  const version = release.release.version;
  const encodedName = name.split("/").map(encodeURIComponent).join("/");
  const sourceUrl = `https://clawhub.ai/api/v1/packages/${encodedName}/versions/${encodeURIComponent(version)}/artifact/download`;
  // Bundle versions can contain commas; escape tag delimiters without changing
  // ordinary package/version labels or colliding with a literal %.
  const tagVersion = version.replace(/[%,]/g, (character) => encodeURIComponent(character));
  const tags = `plugin:${name},version:${tagVersion}`;

  const sourceRoot = await resolvePackageArtifactRoot(input.workspace);
  if (!sourceRoot) {
    return {
      status: "skipped",
      checkedAt: Date.now(),
      reason: "Endor requires package.json at the package artifact root.",
    };
  }

  // endorctl needs pnpm for these, and the scanner image only isolates npm and Yarn.
  if (await isRegularFile(join(sourceRoot, "pnpm-lock.yaml"))) {
    return {
      status: "skipped",
      checkedAt: Date.now(),
      reason:
        "Endor cannot scan pnpm packages yet. No action is needed: this does not affect publication, and a rescan will also be skipped.",
    };
  }

  const image = env.CODEX_SECURITY_SCAN_ENDOR_IMAGE?.trim();
  if (!image) throw new Error("CODEX_SECURITY_SCAN_ENDOR_IMAGE is required when Endor is enabled");
  const scanRoot = join(input.workspace, "endor-artifact");
  await cp(sourceRoot, scanRoot, { recursive: true, errorOnExist: true, force: false });
  await normalizePackageTree(scanRoot);
  await makeTreeReadable(scanRoot);

  const containerName = `clawhub-endor-${randomUUID()}`;
  const args = [
    "run",
    // --rm: Docker auto-removes the exited container, so a successful
    // scan cannot leak a stopped container if this worker is interrupted
    // and needs no follow-up removal. The catch path (failure, timeout,
    // or a direct proven-OOM exit 75) still force-removes as a fallback
    // for a still-running container (killing the Docker CLI does not
    // stop it); already-gone is harmless, and a removal failure never
    // demotes a proven skip.
    "--rm",
    "--name",
    containerName,
    "--network",
    "bridge",
    // The egress guard blocks private host resolvers, including OrbStack's DNS.
    "--dns",
    "1.1.1.1",
    "--dns",
    "8.8.8.8",
    // NET_ADMIN installs the egress guard; the rest let the entrypoint drop to
    // the unprivileged node user before the scanner runs.
    "--cap-drop",
    "ALL",
    "--cap-add",
    "NET_ADMIN",
    "--cap-add",
    "SETUID",
    "--cap-add",
    "SETGID",
    "--cap-add",
    "SETPCAP",
    "--cap-add",
    "CHOWN",
    "--security-opt",
    "no-new-privileges:true",
    "--read-only",
    // A --memory-swap equal to --memory allows no swap. The /tmp tmpfs (npm
    // tree, npm cache, call graph) counts against the cap, so an oversized scan
    // is killed inside this container and fails only its own report, instead
    // of exhausting the runner.
    "--memory",
    ENDOR_CONTAINER_MEMORY,
    "--memory-swap",
    ENDOR_CONTAINER_MEMORY,
    "--entrypoint",
    "/usr/local/bin/clawhub-endor-entrypoint",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,exec",
    "--mount",
    `type=bind,source=${scanRoot},target=/workspace,readonly`,
    ...ENDOR_ENV_KEYS.filter((key) => env[key] !== undefined).flatMap((key) => ["--env", key]),
    image,
    "clawhub-endor-scan",
    "/workspace",
    sourceUrl,
    tags,
  ];
  input.onDiagnostic?.({ args: ["docker", ...args] });

  let output: { stdout: string; stderr: string };
  try {
    // docker run exits with the scanner's status, so a nonzero exit is a CommandFailure.
    output = await runWorkerCommand("docker", args, {
      commandLabel: "Endor scan",
      cwd: input.workspace,
      env: dockerEnv(input.workspace, env, ENDOR_ENV_KEYS),
      maxStdoutBytes: MAX_ENDOR_REPORT_BYTES,
      maxStderrBytes: MAX_ENDOR_COMMAND_DIAGNOSTIC_BYTES,
      timeoutMs: endorTimeoutMs(env),
    });
  } catch (error) {
    if (error instanceof CommandFailure) {
      input.onDiagnostic?.({
        exitCode: error.exitCode,
        stderr: redactEndorDiagnosticText(error.stderr, env),
        stdout: redactEndorDiagnosticText(error.stdout, env),
        timedOut: error.timedOut,
      });
    }
    // A daemon auto-removal failure makes `docker run --rm` return 125,
    // masking the wrapper's own exit status. Before fallback cleanup
    // destroys the evidence, recover a proven cap kill from the named
    // container's daemon-recorded state: only a container recorded as
    // exited, dead, or removing whose recorded exit is the wrapper's
    // reserved code counts. Dead/removing are post-exit states the
    // daemon sets while a failed writable-layer/filesystem removal
    // unwinds, so they carry the same recorded exit as exited. That
    // code can only come from the wrapper (scan.sh flattens every
    // scanner status, including a scanner 75, to 1), and inspect reads
    // daemon state, not scanner-controlled output, so this cannot be
    // spoofed. State.OOMKilled is deliberately not read (not
    // cap-specific). Inspect failure, any other recorded state
    // (running/created/paused/restarting), or any other recorded exit
    // is not proof: the original 125 stays a retryable failure.
    // Timed-out runs never recover (the container may still be running).
    // The matched state is kept so the diagnostic records exactly what
    // the daemon reported (e.g. "dead 75").
    const recoveredState =
      error instanceof CommandFailure &&
      !error.timedOut &&
      error.exitCode === DOCKER_AUTO_REMOVAL_EXIT_CODE
        ? await runWorkerCommand(
            "docker",
            ["inspect", "--format", "{{.State.Status}} {{.State.ExitCode}}", containerName],
            {
              commandLabel: "Endor container inspect",
              cwd: input.workspace,
              env: dockerEnv(input.workspace, env, []),
              maxStdoutBytes: 1024,
              maxStderrBytes: 8192,
              timeoutMs: DOCKER_REMOVE_TIMEOUT_MS,
            },
          ).then(
            (inspectOutput) => {
              const recorded = inspectOutput.stdout.trim();
              return new RegExp(`^(exited|dead|removing) ${ENDOR_OOM_EXIT_CODE}$`).test(recorded)
                ? recorded
                : undefined;
            },
            () => undefined,
          )
        : undefined;
    // Killing the Docker CLI leaves the container running, so remove it now.
    // Removal is best effort: the disposable runner covers a failure,
    // which is recorded with the scan error rather than failing the job.
    const removalError = await runWorkerCommand("docker", ["rm", "--force", containerName], {
      commandLabel: "Endor container removal",
      cwd: input.workspace,
      env: dockerEnv(input.workspace, env, []),
      timeoutMs: DOCKER_REMOVE_TIMEOUT_MS,
    }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    // The container may already be gone (daemon restart); that is not an error.
    const alreadyRemoved =
      removalError instanceof CommandFailure &&
      /no such container|removal of container .* is already in progress/i.test(
        removalError.stderr,
      );
    const removalMessage =
      removalError !== undefined && !alreadyRemoved
        ? removalError instanceof Error
          ? removalError.message
          : String(removalError)
        : undefined;
    // Resource exhaustion is saved as skipped, like the pnpm case above:
    // backfill only re-enqueues missing or failed reports, so an unchanged
    // artifact is not retried under the same cap every pass. A manual rescan
    // still re-runs Endor, e.g. after the cap changes. A removal failure
    // must not demote a proven skip back to a retryable failure (that would
    // re-enqueue the same over-limit artifact); record the cleanup failure
    // in the diagnostic instead, budgeted so long stderr cannot hide it.
    if (isEndorResourceExhaustion(error) || recoveredState !== undefined) {
      // Preserve the scanner-stage failure signal: Endor died and produced no
      // report, so the worker summary must still count it even though the
      // stored result is a terminal advisory skip, not a thrown failure.
      // A recovered skip also records the auto-removal failure that masked
      // the wrapper exit, even when fallback removal then succeeds; both
      // cleanup errors stay operator-visible, warning budgeted first.
      const autoRemovalMessage =
        recoveredState !== undefined
          ? error instanceof Error
            ? error.message
            : String(error)
          : undefined;
      const cleanupWarning = [
        ...(autoRemovalMessage
          ? [
              `Endor container auto-removal failed after a proven OOM skip (docker run exited ${DOCKER_AUTO_REMOVAL_EXIT_CODE}; recovered ${recoveredState} from the named container): ${autoRemovalMessage}`,
            ]
          : []),
        ...(removalMessage
          ? [`Endor container removal failed after a proven OOM skip: ${removalMessage}`]
          : []),
      ].join("\n");
      input.onDiagnostic?.({
        error:
          "Endor scan was OOM-killed at the 3 GiB container memory limit; stored as skipped (terminal for backfill)." +
          (autoRemovalMessage
            ? ` Docker auto-removal masked the wrapper exit (docker run exited ${DOCKER_AUTO_REMOVAL_EXIT_CODE}); recovered ${recoveredState} from the named container: ${autoRemovalMessage}`
            : "") +
          (removalMessage
            ? ` Endor container removal also failed: ${removalMessage}`
            : ""),
        ...(cleanupWarning && error instanceof CommandFailure
          ? {
              stderr: redactEndorDiagnosticWithWarning(
                error.stderr,
                `\n${cleanupWarning}`,
                env,
              ),
            }
          : {}),
      });
      return {
        status: "skipped",
        checkedAt: Date.now(),
        reason:
          "Endor dependency analysis was OOM-killed at the scanner's 3 GiB memory limit (container OOM evidence recorded), so no dependency report was produced. This does not affect publication. The unchanged artifact will not be retried automatically; publish a version with a smaller resolved dependency tree, or request a rescan after the limit changes.",
      };
    }
    if (removalMessage) {
      const scanMessage = error instanceof Error ? error.message : String(error);
      throw new Error(`${scanMessage}; Endor container removal also failed: ${removalMessage}`, {
        cause: error,
      });
    }
    throw error;
  }
  // --rm auto-removes the exited container; no follow-up removal runs on
  // the success path, so there is no removal failure to record and an
  // interrupted worker cannot leak the stopped container.
  input.onDiagnostic?.({
    exitCode: 0,
    stderr: redactEndorDiagnosticText(output.stderr, env),
    stdout: redactEndorDiagnosticText(output.stdout, env),
  });

  let report: z.infer<typeof endorRawReportSchema>;
  try {
    report = endorRawReportSchema.parse(JSON.parse(output.stdout));
  } catch {
    throw new Error("Endor scanner did not emit valid findings JSON");
  }
  const reachableFindings = report.all_findings.filter((finding) =>
    finding.spec.finding_tags?.includes(REACHABLE_FUNCTION_TAG),
  );
  return {
    status: "completed",
    checkedAt: Date.now(),
    reachableFunctionCount: reachableFindings.length,
    findings: reachableFindings.slice(0, MAX_SUMMARY_FINDINGS).map((finding) => ({
      severity: normalizeSeverity(finding.spec.level),
      summary: normalizeFindingSummary(finding),
    })),
  };
}
