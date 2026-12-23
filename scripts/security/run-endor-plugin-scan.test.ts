/* @vitest-environment node */
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTestTempDirectories } from "../lib/testTempDirectories";
import { CommandFailure } from "../lib/runWorkerCommand";
import {
  isEndorResourceExhaustion,
  runEndorPluginScan,
  type EndorCommandDiagnostic,
} from "./run-endor-plugin-scan";

const tempDirs = createTestTempDirectories("clawhub-endor-plugin-test-");
const claimedRelease = {
  package: { name: "@openclaw/fixture-plugin" },
  release: { version: "1.0.0" },
};

afterEach(tempDirs.cleanup);

async function tempDir() {
  const workspace = await tempDirs.create();
  const bin = join(workspace, "bin");
  await mkdir(bin);
  const docker = join(bin, "docker");
  await writeFile(
    docker,
    `#!/usr/bin/env bash
set -eo pipefail
root=$PWD
case "$1" in
  run)
    printf '%s\\n' "$@" > "$root/docker-run-args"
    printf '%s|%s|%s|%s|%s|%s|%s\\n' "$ENDOR_NAMESPACE" "$ENDOR_TOKEN" "$OPENAI_API_KEY" "$SECURITY_SCAN_WORKER_TOKEN" "$HOME" "$DOCKER_CONFIG" "$DOCKER_HOST" > "$root/docker-run-env"
    if [[ -f "$root/docker-run-sleep" ]]; then sleep 2; fi
    if [[ -f "$root/docker-run-stdout" ]]; then cat "$root/docker-run-stdout"; fi
    if [[ -f "$root/docker-run-stderr" ]]; then cat "$root/docker-run-stderr" >&2; fi
    if [[ -f "$root/docker-run-exit" ]]; then exit "$(cat "$root/docker-run-exit")"; fi
    ;;
  inspect)
    printf '%s\\n' "$@" > "$root/docker-inspect-args"
    if [[ -f "$root/docker-inspect-stdout" ]]; then cat "$root/docker-inspect-stdout"; fi
    if [[ -f "$root/docker-inspect-stderr" ]]; then cat "$root/docker-inspect-stderr" >&2; fi
    if [[ -f "$root/docker-inspect-exit" ]]; then exit "$(cat "$root/docker-inspect-exit")"; fi
    ;;
  rm)
    printf '%s\\n' "$@" > "$root/docker-rm-args"
    if [[ -f "$root/docker-rm-stderr" ]]; then cat "$root/docker-rm-stderr" >&2; exit 1; fi
    ;;
  *) echo "unexpected docker command: $*" >&2; exit 99 ;;
esac
`,
  );
  await chmod(docker, 0o755);
  return workspace;
}

function env(workspace: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    CODEX_SECURITY_SCAN_ENDOR_IMAGE: "clawscan-endor:test",
    PATH: `${join(workspace, "bin")}:${process.env.PATH ?? ""}`,
    ...extra,
  };
}

async function packageRoot(workspace: string) {
  const root = join(workspace, "artifact", "package");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "package.json"), '{"name":"fixture"}\n');
  return root;
}

function report(allFindings: unknown[] = []) {
  return JSON.stringify({ all_findings: allFindings });
}

function runScan(
  workspace: string,
  extraEnv: NodeJS.ProcessEnv = {},
  onDiagnostic?: (diagnostic: Partial<EndorCommandDiagnostic>) => void,
  packageRelease: Parameters<typeof runEndorPluginScan>[0]["packageRelease"] = claimedRelease,
) {
  return runEndorPluginScan({
    workspace,
    env: env(workspace, extraEnv),
    onDiagnostic,
    packageRelease,
  });
}

async function dockerRunArgs(workspace: string) {
  return (await readFile(join(workspace, "docker-run-args"), "utf8")).trim().split("\n");
}

// Read the name from the reported command: a timed-out fake may not have run yet.
async function expectContainerForceRemoved(
  workspace: string,
  diagnostics: Array<Partial<EndorCommandDiagnostic>>,
) {
  const runArgs = diagnostics[0]?.args ?? [];
  const containerName = runArgs[runArgs.indexOf("--name") + 1];
  expect(containerName).toMatch(/^clawhub-endor-/);
  expect((await readFile(join(workspace, "docker-rm-args"), "utf8")).trim().split("\n")).toEqual([
    "rm",
    "--force",
    containerName,
  ]);
}

describe("runEndorPluginScan", () => {
  it("scans a normalized disposable package and retains only exact reachable functions", async () => {
    const workspace = await tempDir();
    const root = await packageRoot(workspace);
    await writeFile(
      join(root, "package.json"),
      `${JSON.stringify({
        name: "fixture-plugin",
        dependencies: { "runtime-workspace": "workspace:*", lodash: "4.17.20" },
        devDependencies: { "dev-workspace": "workspace:^", typescript: "6.0.3" },
        packageManager: "pnpm@10.33.2",
      })}\n`,
    );
    await writeFile(join(root, "npm-shrinkwrap.json"), '{"lockfileVersion":3}\n');
    await writeFile(join(root, "pnpm-workspace.yaml"), "allowBuilds:\n  esbuild: true\n");
    await writeFile(
      join(workspace, "docker-run-stdout"),
      report([
        {
          spec: {
            finding_tags: ["FINDING_TAGS_REACHABLE_FUNCTION"],
            level: "FINDING_LEVEL_HIGH",
            summary: "Reachable lodash function is vulnerable",
          },
        },
        { spec: { finding_tags: ["FINDING_TAGS_POTENTIALLY_REACHABLE_FUNCTION"] } },
        { spec: { finding_tags: ["FINDING_TAGS_REACHABLE_DEPENDENCY"] } },
      ]),
    );
    const diagnostics: Array<Partial<EndorCommandDiagnostic>> = [];
    const before = Date.now();
    const result = await runScan(
      workspace,
      {
        DOCKER_CONFIG: "/tmp/fixture-docker-config",
        DOCKER_HOST: "must-not-reach-endor",
        ENDOR_NAMESPACE: "fixture-namespace",
        ENDOR_TOKEN: "fixture-token",
        HOME: "/tmp/fixture-home",
        OPENAI_API_KEY: "must-not-reach-endor",
        SECURITY_SCAN_WORKER_TOKEN: "must-not-reach-endor",
      },
      (next) => diagnostics.push(next),
      {
        package: { name: "@openclaw/claimed-bundle" },
        release: { version: "2026-10,stable" },
      },
    );

    expect(result).toMatchObject({
      status: "completed",
      reachableFunctionCount: 1,
      findings: [{ severity: "high", summary: "Reachable lodash function is vulnerable" }],
    });
    expect(result.checkedAt).toBeGreaterThanOrEqual(before);
    expect(
      JSON.parse(await readFile(join(workspace, "endor-artifact", "package.json"), "utf8")),
    ).toEqual({
      name: "fixture-plugin",
      dependencies: { "runtime-workspace": "workspace:*", lodash: "4.17.20" },
      devDependencies: { typescript: "6.0.3" },
    });
    await expect(
      readFile(join(workspace, "endor-artifact", "package-lock.json"), "utf8"),
    ).resolves.toContain('"lockfileVersion":3');
    // Either pnpm marker makes endorctl demand the pnpm binary.
    await expect(
      stat(join(workspace, "endor-artifact", "pnpm-workspace.yaml")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    // The uploaded artifact stays untouched.
    await expect(readFile(join(root, "npm-shrinkwrap.json"), "utf8")).resolves.toContain(
      '"lockfileVersion":3',
    );
    const runArgs = await dockerRunArgs(workspace);
    expect(runArgs).toContain("--rm"); // Docker auto-removes the exited container
    // Without a cap, concurrent large scans exhaust the hosted runner's memory;
    // a swap limit equal to the memory limit keeps the container off swap.
    expect(runArgs).toEqual(expect.arrayContaining(["--memory", "--memory-swap"]));
    const memory = runArgs[runArgs.indexOf("--memory") + 1];
    expect(memory).toMatch(/^\d+g$/);
    expect(runArgs[runArgs.indexOf("--memory-swap") + 1]).toBe(memory);
    expect(runArgs).toContain(
      `type=bind,source=${join(workspace, "endor-artifact")},target=/workspace,readonly`,
    );
    expect(runArgs.slice(-2)).toEqual([
      "https://clawhub.ai/api/v1/packages/%40openclaw/claimed-bundle/versions/2026-10%2Cstable/artifact/download",
      "plugin:@openclaw/claimed-bundle,version:2026-10%2Cstable",
    ]);
    // Only Endor credentials and the Docker CLI context reach Docker.
    expect(await readFile(join(workspace, "docker-run-env"), "utf8")).toBe(
      "fixture-namespace|fixture-token|||/tmp/fixture-home|/tmp/fixture-docker-config|\n",
    );
    // --rm auto-removes on success: no follow-up removal is attempted, so
    // an interrupted worker cannot leak the stopped container.
    await expect(readFile(join(workspace, "docker-rm-args"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(Object.assign({}, ...diagnostics)).toMatchObject({ exitCode: 0 });
    expect(JSON.stringify(diagnostics)).not.toContain("fixture-token");
  });

  it("bounds the summary without losing the total reachable-function count", async () => {
    const workspace = await tempDir();
    await packageRoot(workspace);
    await writeFile(
      join(workspace, "docker-run-stdout"),
      report(
        Array.from({ length: 52 }, (_, index) => ({
          spec: {
            finding_tags: ["FINDING_TAGS_REACHABLE_FUNCTION"],
            summary: `${index}-${"x".repeat(2_100)}`,
          },
        })),
      ),
    );
    const result = await runScan(workspace);
    expect(result).toMatchObject({ status: "completed", reachableFunctionCount: 52 });
    if (result.status !== "completed") throw new Error("expected completed Endor analysis");
    expect(result.findings).toHaveLength(50);
    expect(result.findings[0]?.summary).toHaveLength(2_000);
  });

  it("reports a nonzero scanner exit with redacted diagnostics and removes the container", async () => {
    const workspace = await tempDir();
    await packageRoot(workspace);
    await writeFile(join(workspace, "docker-run-stdout"), '{"detail":"fixture-token"}');
    await writeFile(join(workspace, "docker-run-stderr"), "ENDOR_TOKEN=fixture-token\n");
    await writeFile(join(workspace, "docker-run-exit"), "17");
    const diagnostics: Array<Partial<EndorCommandDiagnostic>> = [];
    await expect(
      runScan(workspace, { ENDOR_TOKEN: "fixture-token" }, (next) => diagnostics.push(next)),
    ).rejects.toThrow("Endor scan exited 17");
    expect(Object.assign({}, ...diagnostics)).toMatchObject({
      exitCode: 17,
      stderr: "ENDOR_TOKEN=[redacted-secret]\n",
      stdout: '{"detail":"[redacted-secret]"}',
      timedOut: false,
    });
    expect(JSON.stringify(diagnostics)).not.toContain("fixture-token");
    await expectContainerForceRemoved(workspace, diagnostics);
  });

  it.each([
    {
      name: "the wrapper reserved exit code with its diagnostic cap line",
      // scan.sh exits 75 only when endorctl is SIGKILLed while this
      // container's own cgroup v2 cap counter and oom_kill both move. The
      // stderr cap line is an operator diagnostic, not the evidence.
      stderr:
        "Killed\nEndor exited 137\nEndor OOM-killed at container memory cap (cgroup cap 0->1, oom_kill 0->1)\n",
      exit: "75",
      inspect: "false\n",
    },
    {
      name: "the wrapper reserved exit code alone, without any stderr line",
      // The exit code is the wrapper-owned outcome channel; classification
      // must not depend on stderr text being present or well-formed.
      stderr: "Killed\n",
      exit: "75",
      inspect: "false\n",
    },
  ])(
    "skips instead of failing when OOM is proven via $name",
    async (scenario) => {
      const workspace = await tempDir();
      await packageRoot(workspace);
      await writeFile(join(workspace, "docker-run-stderr"), scenario.stderr);
      await writeFile(join(workspace, "docker-run-exit"), scenario.exit);
      await writeFile(join(workspace, "docker-inspect-stdout"), scenario.inspect);
      const diagnostics: Array<Partial<EndorCommandDiagnostic>> = [];
      // Skipped is terminal for backfill (only missing/failed reports are
      // re-enqueued), so the unchanged artifact is not retried every pass.
      await expect(
        runScan(workspace, {}, (next) => diagnostics.push(next)),
      ).resolves.toMatchObject({
        status: "skipped",
        reason: expect.stringContaining("was OOM-killed at the scanner's 3 GiB memory limit"),
      });
      // The scanner-stage failure signal survives the terminal skip.
      expect(Object.assign({}, ...diagnostics)).toMatchObject({
        exitCode: Number(scenario.exit),
        timedOut: false,
        error: expect.stringContaining("OOM-killed"),
      });
      await expectContainerForceRemoved(workspace, diagnostics);
      // Direct wrapper exit 75 needs no recovery: inspect is 125-only.
      await expect(readFile(join(workspace, "docker-inspect-args"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it.each([
    { name: "a bare direct 137 (operator stop)", stderr: "Killed\n", exit: "137" },
    {
      name: "a wrapper 137 without cgroup evidence",
      stderr: "Killed\nEndor exited 137\n",
      exit: "1",
    },
    {
      // A host-wide OOM below the cap moves oom_kill alone; the old
      // oom_kill-only line (pre-cap-evidence wrapper) must stay retryable.
      name: "a wrapper 137 with an oom_kill-only delta",
      stderr: "Killed\nEndor exited 137\nEndor OOM-killed (cgroup oom_kill 0->1)\n",
      exit: "1",
    },
    {
      // Scanner/plugin text shares stderr and can spoof the wrapper's
      // diagnostic cap line verbatim; without the reserved exit code it
      // must not classify as a proven cap kill. This is also exactly what
      // an old pinned wrapper emits, so pre-rollout kills stay retryable.
      name: "a spoofed memory-cap stderr line without the reserved exit code",
      stderr:
        "Killed\nEndor exited 137\nEndor OOM-killed at container memory cap (cgroup cap 0->1, oom_kill 0->1)\n",
      exit: "1",
    },
    {
      // Docker State.OOMKilled is published from oom_kill alone on cgroup
      // v2, so a host-wide OOM below the cap sets it too: not cap evidence.
      name: "Docker State.OOMKilled on a direct container exit",
      stderr: "Killed\n",
      exit: "137",
      inspect: "true\n",
    },
  ])(
    "keeps $name retryable: SIGKILL alone does not prove OOM",
    async (scenario) => {
      const workspace = await tempDir();
      await packageRoot(workspace);
      await writeFile(join(workspace, "docker-run-stderr"), scenario.stderr);
      await writeFile(join(workspace, "docker-run-exit"), scenario.exit);
      await writeFile(
        join(workspace, "docker-inspect-stdout"),
        "inspect" in scenario ? scenario.inspect : "false\n",
      );
      const diagnostics: Array<Partial<EndorCommandDiagnostic>> = [];
      await expect(
        runScan(workspace, {}, (next) => diagnostics.push(next)),
      ).rejects.toThrow();
      expect(Object.assign({}, ...diagnostics).error).toBeUndefined();
      await expectContainerForceRemoved(workspace, diagnostics);
    },
  );

  it("removes the still-running container when the scan times out", async () => {
    const workspace = await tempDir();
    await packageRoot(workspace);
    await writeFile(join(workspace, "docker-run-sleep"), "");
    const diagnostics: Array<Partial<EndorCommandDiagnostic>> = [];
    await expect(
      runScan(workspace, { CODEX_SECURITY_SCAN_ENDOR_TIMEOUT_MS: "500" }, (next) =>
        diagnostics.push(next),
      ),
    ).rejects.toMatchObject({ timedOut: true });
    await expectContainerForceRemoved(workspace, diagnostics);
    // Timed-out runs never inspect-recover: the container may still run.
    await expect(readFile(join(workspace, "docker-inspect-args"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.each([
    {
      removal: "already removed by --rm",
      stderr: "Error response from daemon: No such container: x\n",
      recorded: false,
    },
    {
      removal: "failing",
      stderr: "Error response from daemon: cannot remove container: daemon busy\n",
      recorded: true,
    },
  ])("records only real removal failures when the container is $removal", async (scenario) => {
    const workspace = await tempDir();
    await packageRoot(workspace);
    await writeFile(join(workspace, "docker-run-exit"), "17");
    await writeFile(join(workspace, "docker-rm-stderr"), scenario.stderr);
    const error = await runScan(workspace).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain("Endor scan exited 17");
    expect(message.includes("Endor container removal also failed")).toBe(scenario.recorded);
  });

  it("keeps the report on success without a follow-up removal (--rm auto-removes)", async () => {
    const workspace = await tempDir();
    await packageRoot(workspace);
    await writeFile(join(workspace, "docker-run-stdout"), report());
    await writeFile(join(workspace, "docker-run-stderr"), "x".repeat(25_000));
    // Even if a removal would fail, none is attempted after success:
    // Docker's --rm owns cleanup of the exited container.
    await writeFile(
      join(workspace, "docker-rm-stderr"),
      "Error response from daemon: cannot remove container: daemon busy\n",
    );
    const diagnostics: Array<Partial<EndorCommandDiagnostic>> = [];
    await expect(
      runScan(workspace, {}, (next) => diagnostics.push(next)),
    ).resolves.toMatchObject({ status: "completed" });
    const merged = Object.assign({}, ...diagnostics);
    expect(merged.exitCode).toBe(0);
    expect(merged.error).toBeUndefined();
    expect(merged.stderr ?? "").not.toContain("Endor container removal failed");
    await expect(readFile(join(workspace, "docker-rm-args"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await dockerRunArgs(workspace)).toContain("--rm");
  });

  it("preserves a proven OOM skip when container removal fails", async () => {
    const workspace = await tempDir();
    await packageRoot(workspace);
    // Proven cap kill (wrapper reserved exit code) plus a real removal failure:
    // the skip is terminal for backfill and must survive the cleanup
    // failure, which stays operator-visible in the diagnostic instead of
    // demoting the result to a retryable failure.
    await writeFile(
      join(workspace, "docker-run-stderr"),
      "Killed\nEndor exited 137\nEndor OOM-killed at container memory cap (cgroup cap 0->1, oom_kill 0->1)\n" +
        "x".repeat(25_000),
    );
    await writeFile(join(workspace, "docker-run-exit"), "75");
    await writeFile(
      join(workspace, "docker-rm-stderr"),
      "Error response from daemon: cannot remove container: daemon busy\n",
    );
    const diagnostics: Array<Partial<EndorCommandDiagnostic>> = [];
    await expect(
      runScan(workspace, {}, (next) => diagnostics.push(next)),
    ).resolves.toMatchObject({
      status: "skipped",
      reason: expect.stringContaining("was OOM-killed at the scanner's 3 GiB memory limit"),
    });
    const merged = Object.assign({}, ...diagnostics);
    expect(merged.exitCode).toBe(75);
    expect(merged.error).toContain("OOM-killed");
    expect(merged.error).toContain("Endor container removal also failed");
    expect(merged.stderr).toContain(
      "Endor container removal failed after a proven OOM skip",
    );
    expect((merged.stderr ?? "").length).toBeLessThanOrEqual(20_064);
  });

  it("recovers a proven OOM skip when Docker auto-removal masks exit 75 as 125", async () => {
    const workspace = await tempDir();
    await packageRoot(workspace);
    // Daemon fails to auto-remove the --rm container: docker run returns
    // 125 instead of the wrapper's reserved 75. The named container still
    // exists with the daemon-recorded exited/75 state.
    await writeFile(
      join(workspace, "docker-run-stderr"),
      "Error response from daemon: cannot remove container: removal-wait failed\n",
    );
    await writeFile(join(workspace, "docker-run-exit"), "125");
    await writeFile(join(workspace, "docker-inspect-stdout"), "exited 75\n");
    const diagnostics: Array<Partial<EndorCommandDiagnostic>> = [];
    await expect(
      runScan(workspace, {}, (next) => diagnostics.push(next)),
    ).resolves.toMatchObject({
      status: "skipped",
      reason: expect.stringContaining("was OOM-killed at the scanner's 3 GiB memory limit"),
    });
    const merged = Object.assign({}, ...diagnostics);
    // docker run really returned 125; the diagnostic records the recovery
    // and keeps the scanner-stage failure signal.
    expect(merged.exitCode).toBe(125);
    expect(merged.error).toContain("OOM-killed");
    expect(merged.error).toContain("auto-removal masked the wrapper exit");
    expect(merged.error).toContain("recovered exited 75");
    expect(merged.stderr).toContain("auto-removal failed after a proven OOM skip");
    // Inspect targeted the worker-named container with the strict format,
    // and fallback removal still ran after it.
    const runArgs = diagnostics[0]?.args ?? [];
    const containerName = runArgs[runArgs.indexOf("--name") + 1];
    expect(
      (await readFile(join(workspace, "docker-inspect-args"), "utf8")).trim().split("\n"),
    ).toEqual(["inspect", "--format", "{{.State.Status}} {{.State.ExitCode}}", containerName]);
    await expectContainerForceRemoved(workspace, diagnostics);
  });

  it.each([{ state: "dead" }, { state: "removing" }])(
    "recovers a proven OOM skip when Docker records $state 75 behind a 125",
    async ({ state }) => {
      const workspace = await tempDir();
      await packageRoot(workspace);
      // Daemon failed to release the writable layer / remove the
      // filesystem after the wrapper exited 75: the container is marked
      // dead (or removing while removal unwinds) and docker run returns
      // 125. Dead/removing only occur after the process has exited, so
      // the recorded 75 is the same wrapper proof as exited 75.
      await writeFile(
        join(workspace, "docker-run-stderr"),
        "Error response from daemon: cannot remove container: removal-wait failed\n",
      );
      await writeFile(join(workspace, "docker-run-exit"), "125");
      await writeFile(join(workspace, "docker-inspect-stdout"), `${state} 75\n`);
      const diagnostics: Array<Partial<EndorCommandDiagnostic>> = [];
      await expect(
        runScan(workspace, {}, (next) => diagnostics.push(next)),
      ).resolves.toMatchObject({
        status: "skipped",
        reason: expect.stringContaining("was OOM-killed at the scanner's 3 GiB memory limit"),
      });
      const merged = Object.assign({}, ...diagnostics);
      expect(merged.exitCode).toBe(125);
      expect(merged.error).toContain("OOM-killed");
      expect(merged.error).toContain(`recovered ${state} 75`);
      expect(merged.stderr).toContain("auto-removal failed after a proven OOM skip");
      await expectContainerForceRemoved(workspace, diagnostics);
    },
  );

  it("keeps a recovered OOM skip when fallback removal also fails under long stderr", async () => {
    const workspace = await tempDir();
    await packageRoot(workspace);
    await writeFile(
      join(workspace, "docker-run-stderr"),
      "Error response from daemon: cannot remove container: removal-wait failed\n" +
        "x".repeat(25_000),
    );
    await writeFile(join(workspace, "docker-run-exit"), "125");
    // Real failure state: the daemon marks the container dead when it
    // cannot release the writable layer / remove the filesystem.
    await writeFile(join(workspace, "docker-inspect-stdout"), "dead 75\n");
    await writeFile(
      join(workspace, "docker-rm-stderr"),
      "Error response from daemon: cannot remove container: daemon busy\n",
    );
    const diagnostics: Array<Partial<EndorCommandDiagnostic>> = [];
    await expect(
      runScan(workspace, {}, (next) => diagnostics.push(next)),
    ).resolves.toMatchObject({
      status: "skipped",
      reason: expect.stringContaining("was OOM-killed at the scanner's 3 GiB memory limit"),
    });
    const merged = Object.assign({}, ...diagnostics);
    expect(merged.error).toContain("OOM-killed");
    // Both cleanup failures stay operator-visible, with the
    // daemon-recorded state that proved the skip.
    expect(merged.error).toContain("auto-removal masked the wrapper exit");
    expect(merged.error).toContain("recovered dead 75");
    expect(merged.error).toContain("Endor container removal also failed");
    expect(merged.stderr).toContain("auto-removal failed after a proven OOM skip");
    expect(merged.stderr).toContain("Endor container removal failed after a proven OOM skip");
    expect((merged.stderr ?? "").length).toBeLessThanOrEqual(20_064);
  });

  it.each([
    { name: "a recorded scanner failure", inspect: "exited 1\n" },
    { name: "a recorded bare SIGKILL", inspect: "exited 137\n" },
    { name: "a dead container with a scanner failure", inspect: "dead 1\n" },
    { name: "a removing container with a bare SIGKILL", inspect: "removing 137\n" },
    { name: "a still-running container", inspect: "running 0\n" },
    { name: "a paused container recording 75", inspect: "paused 75\n" },
    { name: "malformed inspect output", inspect: "exited 75 extra\n" },
    { name: "malformed dead inspect output", inspect: "dead 75 extra\n" },
  ])(
    "keeps a 125 masking $name retryable",
    async (scenario) => {
      const workspace = await tempDir();
      await packageRoot(workspace);
      await writeFile(
        join(workspace, "docker-run-stderr"),
        "Error response from daemon: cannot remove container: removal-wait failed\n",
      );
      await writeFile(join(workspace, "docker-run-exit"), "125");
      await writeFile(join(workspace, "docker-inspect-stdout"), scenario.inspect);
      const diagnostics: Array<Partial<EndorCommandDiagnostic>> = [];
      await expect(
        runScan(workspace, {}, (next) => diagnostics.push(next)),
      ).rejects.toThrow("Endor scan exited 125");
      expect(Object.assign({}, ...diagnostics).error).toBeUndefined();
      await expectContainerForceRemoved(workspace, diagnostics);
    },
  );

  it("keeps the original 125 retryable when inspect fails", async () => {
    const workspace = await tempDir();
    await packageRoot(workspace);
    await writeFile(
      join(workspace, "docker-run-stderr"),
      "Error response from daemon: cannot remove container: removal-wait failed\n",
    );
    await writeFile(join(workspace, "docker-run-exit"), "125");
    await writeFile(
      join(workspace, "docker-inspect-stderr"),
      "Error response from daemon: No such container: x\n",
    );
    await writeFile(join(workspace, "docker-inspect-exit"), "1");
    const diagnostics: Array<Partial<EndorCommandDiagnostic>> = [];
    const error = await runScan(workspace, {}, (next) => diagnostics.push(next)).catch(
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(Error);
    // Inspect failure never masks or replaces the original 125.
    expect((error as Error).message).toContain("Endor scan exited 125");
    expect((error as Error).message).not.toContain("removal also failed");
    expect(Object.assign({}, ...diagnostics).error).toBeUndefined();
    await expectContainerForceRemoved(workspace, diagnostics);
  });

  it("lets the container user read files the artifact stored as owner-only", async () => {
    const workspace = await tempDir();
    const root = await packageRoot(workspace);
    await mkdir(join(root, "private-dir"));
    await writeFile(join(root, "private-dir", "openclaw.plugin.json"), '{"id":"fixture"}\n');
    await chmod(join(root, "private-dir", "openclaw.plugin.json"), 0o600);
    await chmod(join(root, "private-dir"), 0o700);
    await writeFile(join(workspace, "docker-run-stdout"), report());

    await expect(runScan(workspace)).resolves.toMatchObject({ status: "completed" });
    const copied = join(workspace, "endor-artifact", "private-dir");
    expect((await stat(copied)).mode & 0o555).toBe(0o555);
    expect((await stat(join(copied, "openclaw.plugin.json"))).mode & 0o444).toBe(0o444);
  });

  it("skips pnpm packages, which the scanner image cannot resolve", async () => {
    const workspace = await tempDir();
    const root = await packageRoot(workspace);
    await writeFile(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    await expect(runScan(workspace)).resolves.toMatchObject({
      status: "skipped",
      reason:
        "Endor cannot scan pnpm packages yet. No action is needed: this does not affect publication, and a rescan will also be skipped.",
    });
    await expect(readFile(join(workspace, "docker-run-args"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("skips artifacts without a package manifest instead of reporting a clean scan", async () => {
    const workspace = await tempDir();
    await mkdir(join(workspace, "artifact"), { recursive: true });
    await expect(runScan(workspace)).resolves.toMatchObject({
      status: "skipped",
      reason: "Endor requires package.json at the package artifact root.",
    });
    await expect(readFile(join(workspace, "docker-run-args"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("classifies only the reserved wrapper exit code, never stderr or timeouts", () => {
    const failure = (exitCode: number | null, stderr: string, timedOut = false) =>
      new CommandFailure("Endor scan failed", exitCode, "", stderr, timedOut);
    expect(isEndorResourceExhaustion(failure(75, ""))).toBe(true);
    // Spoofed diagnostic line, bare SIGKILL, and a timed-out 75 all stay
    // retryable: stderr carries no terminal authority.
    expect(
      isEndorResourceExhaustion(
        failure(
          1,
          "Endor OOM-killed at container memory cap (cgroup cap 0->1, oom_kill 0->1)\n",
        ),
      ),
    ).toBe(false);
    expect(isEndorResourceExhaustion(failure(137, "Killed\n"))).toBe(false);
    expect(isEndorResourceExhaustion(failure(75, "", true))).toBe(false);
    expect(isEndorResourceExhaustion(new Error("boom"))).toBe(false);
  });
});
