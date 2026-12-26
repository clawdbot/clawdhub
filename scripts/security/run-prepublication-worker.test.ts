/* @vitest-environment node */
import { execFileSync } from "node:child_process";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { skillScanBudget } from "../../convex/lib/securityWorkerBudgets";
import { createTestTempDirectories } from "../lib/testTempDirectories";
import {
  ClawScanContainerCleanupError,
  withClawScanDockerCleanup,
} from "./clawscan-docker-cleanup";
import { summarizeClawScanExposure } from "./clawscan-exposure";
import partialReport from "./fixtures/skillspector-usable-partial.json";
import {
  ClawScanLeaseExhaustedError,
  DEFAULT_PREPUBLICATION_CLAWSCAN_TIMEOUT_MS,
  clawScanTimeoutMs,
  skillClawScanTimeoutMs,
  claimBatchDrainedQueue,
  claimPrePublicationAttempt,
  claimPrePublicationBatch,
  parseArgs,
  processPrePublicationBatch,
  processPrePublicationAttempt,
  runNativeClawScan,
  resolveTruffleHogImage,
  runNativeTruffleHog,
} from "./run-prepublication-worker";
import { isAdjudicableSkillSpectorResult } from "./skillSpectorReportPolicy";

const diagnosticLogs = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("../lib/workerLogger", () => ({ createWorkerLogger: () => diagnosticLogs }));

const tempDirs = createTestTempDirectories("clawhub-prepublication-worker-test-");
const noNewExposure = {
  scanExecution: "not_started",
  eligibleScanAttempt: false,
  judgeInvocations: 0,
  judgeOperationalFailures: 0,
  recoveredReceiptRetries: 0,
};

function legacyJudgeResult(verdict = "benign", summary = "Native ClawScan passed.") {
  return {
    verdict,
    confidence: "high",
    summary,
    dimensions: Object.fromEntries(
      [
        "purpose_capability",
        "instruction_scope",
        "install_mechanism",
        "environment_proportionality",
        "persistence_privilege",
      ].map((name) => [name, { status: "ok", detail: "Controlled test evidence." }]),
    ),
    scan_findings_in_context: [],
    user_guidance: "Controlled test.",
    artifact_inspection: {
      status: "completed",
      challenge: "legacy",
      required_file_sha256: "c".repeat(64),
      files_inspected: ["artifact/SKILL.md"],
    },
  };
}

function legacyArtifact(
  aigRaw: unknown = {
    version: "2.1.0",
    runs: [{ tool: { driver: { name: "aig-skill-scan", version: "0.2.1" } }, results: [] }],
  },
  aigStatus = "completed",
) {
  return {
    schemaVersion: "clawscan-run-v1",
    profile: "clawhub",
    completedAt: "2026-10-23T08:00:00Z",
    scanners: {
      aig: { status: aigStatus, raw: aigRaw },
      "clawscan-static": { status: "completed" },
      skillspector: { status: "completed", raw: { issues: [] } },
    },
    judge: { configuredModel: "gpt-6.1-sol", status: "completed", result: legacyJudgeResult() },
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await tempDirs.cleanup();
});

async function nativeDiagnosticCase(artifactText: string | null, exitCode = 1) {
  const workspace = await tempDirs.create();
  await mkdir(join(workspace, "artifact"));
  await writeFile(join(workspace, "artifact", "SKILL.md"), "# Synthetic diagnostic control\n");
  const fakeClawScan = join(workspace, "fake-clawscan");
  await writeFile(
    fakeClawScan,
    `#!/usr/bin/env node
const fs = require('node:fs');
const text = ${JSON.stringify(artifactText)};
if (text !== null) fs.writeFileSync(process.argv[process.argv.indexOf('--output') + 1], text);
if (${exitCode} !== 0) process.stderr.write('judge not started: scanner aig failed\\nscan incomplete: failed\\n');
process.exit(${exitCode});
`,
  );
  await chmod(fakeClawScan, 0o755);
  vi.stubEnv("PREPUBLICATION_CLAWSCAN_COMMAND", fakeClawScan);
  diagnosticLogs.info.mockClear();
  const exposures: unknown[] = [];
  const result = await runNativeClawScan(
    {
      job: {
        _id: String(attempt.attemptId),
        attempts: 1,
        hasMaliciousSignal: false,
        leaseToken: attempt.claimId,
        source: "pre-publication",
        targetKind: "skillVersion",
      },
      target: {},
    },
    workspace,
    (exposure) => exposures.push(exposure),
  );
  const event = diagnosticLogs.info.mock.calls.find(
    ([row]) => row.event === "prepublication_clawscan_failure_diagnostic",
  )?.[0];
  return { result, event, exposures };
}

async function readStartedPid(path: string) {
  while (true) {
    const contents = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    if (contents) return Number(contents);
    await new Promise<void>((resolvePromise) => setImmediate(resolvePromise));
  }
}

const attempt = {
  attemptId: "publishAttempts:test" as Id<"publishAttempts">,
  claimId: "claim-test",
  kind: "skill" as const,
  slug: "demo-skill",
  displayName: "Demo Skill",
  version: "1.2.3",
  artifactFingerprint: "f".repeat(64),
  checkClaimExpiresAt: Date.now() + 60 * 60_000,
  createdAt: Date.now(),
  files: [
    {
      path: "SKILL.md",
      size: 12,
      sha256: "a".repeat(64),
      url: "https://signed.example.invalid/skill-md?token=secret",
      contentType: "text/markdown",
    },
  ],
};

describe("pre-publication worker", () => {
  it("logs only bounded cleanup reasons while preserving the artifact and stopping the worker", async () => {
    let preserved: string | undefined;
    const client = { action: vi.fn(async (..._args: unknown[]) => ({})) };
    diagnosticLogs.error.mockClear();
    const confirmChildFinality = vi.fn();
    const result = await processPrePublicationAttempt(
      client,
      "fixture",
      { ...attempt, kind: "package" },
      {
        writeWorkspace: async (_job, workspace) => {
          preserved = workspace;
          await mkdir(join(workspace, "artifact"));
          await writeFile(join(workspace, "artifact/SKILL.md"), "retained mounted fixture");
        },
        runTruffleHog: async () => ({ status: "clean" }),
        runClawScan: async (_job, workspace) => {
          await writeFile(
            join(workspace, "docker"),
            "#!/bin/sh\necho private-daemon-stderr >&2\nexit 1\n",
            { mode: 0o700 },
          );
          return withClawScanDockerCleanup({
            workspace,
            env: { PATH: workspace },
            confirmChildFinality,
            run: async (_env, notify) => {
              notify({
                elapsedMs: 1,
                cleanupMs: 0,
                processGroup: "absent",
                exitCode: 3,
                timedOut: false,
                outputLimitExceeded: null,
              });
              throw new Error("private-host-stderr /private/workspace?token=fixture");
            },
          });
        },
      },
    );
    tempDirs.track(preserved!);
    expect(confirmChildFinality).not.toHaveBeenCalled();
    expect(diagnosticLogs.error.mock.calls).toEqual([
      [
        {
          attemptId: attempt.attemptId,
          event: "prepublication_container_cleanup_unconfirmed",
          cleanupFinality: "host_exit",
          cleanupSweep: "list",
        },
        "ClawScan container removal unconfirmed; preserving workspace and stopping worker",
      ],
    ]);
    expect(result).toEqual({ completed: false, result: undefined, workerMustStop: true });
    // Custody is kept locally, but the exact claim is released for another worker.
    expect(client.action).toHaveBeenCalledTimes(1);
    expect(client.action.mock.calls[0]?.[1]).toEqual({
      token: "fixture",
      attemptId: attempt.attemptId,
      claimId: attempt.claimId,
    });
    expect(await readFile(join(preserved!, "artifact/SKILL.md"), "utf8")).toBe(
      "retained mounted fixture",
    );
  });
  it("propagates cleanup stop across the completed batch instead of swallowing it as an ordinary attempt failure", async () => {
    const processAttempt = vi.fn(async () => {
      throw new ClawScanContainerCleanupError("unconfirmed");
    });
    expect(await processPrePublicationBatch([attempt], processAttempt)).toEqual([
      { completed: false, result: undefined, workerMustStop: true },
    ]);
  });

  it("allows skill ClawScan runs up to the 45-minute skill budget by default", () => {
    expect(DEFAULT_PREPUBLICATION_CLAWSCAN_TIMEOUT_MS).toBe(45 * 60_000);
    expect(DEFAULT_PREPUBLICATION_CLAWSCAN_TIMEOUT_MS).toBe(skillScanBudget.subprocessMs);
  });

  it("bounds a skill ClawScan run by the remaining check lease", () => {
    const now = () => 1_000_000;
    const minute = 60_000;
    // A fresh 55m lease leaves the full 45m budget.
    expect(skillClawScanTimeoutMs({ checkClaimExpiresAt: now() + 55 * minute, now })).toBe(
      45 * minute,
    );
    // An older backend's 30m lease, after 3m of TruffleHog, still completes in time.
    expect(skillClawScanTimeoutMs({ checkClaimExpiresAt: now() + 27 * minute, now })).toBe(
      24 * minute,
    );
    expect(() =>
      skillClawScanTimeoutMs({
        checkClaimExpiresAt: now() + skillScanBudget.completionHeadroomMs,
        now,
      }),
    ).toThrow(ClawScanLeaseExhaustedError);
    expect(skillClawScanTimeoutMs()).toBe(45 * minute);
  });

  it("treats empty scheduled recovery flags as absent", () => {
    expect(
      parseArgs(
        [
          "--batch-limit",
          "2",
          "--max-jobs",
          "--max-runtime-minutes",
          "8",
          "--attempt-id",
          "--kind",
          "--slug",
          "--version",
        ],
        {},
      ),
    ).toEqual({
      batchLimit: 2,
      maxJobs: undefined,
      maxRuntimeMs: 8 * 60 * 1000,
      claimFilters: {
        attemptId: undefined,
        kind: undefined,
        slug: undefined,
        version: undefined,
      },
    });
  });

  it("parses populated targeted recovery inputs", () => {
    expect(
      parseArgs(
        [
          "--batch-limit",
          "1",
          "--max-jobs",
          "1",
          "--max-runtime-minutes",
          "12",
          "--attempt-id",
          "publishAttempts:driver",
          "--kind",
          "skill",
          "--slug",
          "driver",
          "--version",
          "0.8.3",
        ],
        {},
      ),
    ).toEqual({
      batchLimit: 1,
      maxJobs: 1,
      maxRuntimeMs: 12 * 60 * 1000,
      claimFilters: {
        attemptId: "publishAttempts:driver",
        kind: "skill",
        slug: "driver",
        version: "0.8.3",
      },
    });
  });

  it("forwards targeted recovery filters when claiming an attempt", async () => {
    const client = {
      action: vi.fn().mockResolvedValue(attempt),
    };

    await expect(
      claimPrePublicationAttempt(client, "fixture", {
        kind: "skill",
        slug: "driver",
        version: "0.8.3",
      }),
    ).resolves.toEqual(attempt);

    expect(client.action).toHaveBeenCalledWith(expect.anything(), {
      token: "fixture",
      kind: "skill",
      slug: "driver",
      version: "0.8.3",
    });
  });

  it("keeps claiming after partial transient claim failures", () => {
    expect(claimBatchDrainedQueue(0, 0, 6)).toBe(true);
    expect(claimBatchDrainedQueue(0, 5, 6)).toBe(true);
    expect(claimBatchDrainedQueue(1, 5, 6)).toBe(false);
    expect(claimBatchDrainedQueue(0, 6, 6)).toBe(false);
  });

  it("forwards the optional source on every batch claim without changing targeting filters", async () => {
    const client = { action: vi.fn().mockResolvedValue(null) };
    const scannerSource = "b08e2907eb60b33bf712b07673aff565c13d9ad7";
    await claimPrePublicationBatch(client, "fixture", 2, {}, scannerSource);
    expect(client.action.mock.calls.map((call) => call[1])).toEqual([
      { token: "fixture", preferRetry: true, scannerSource },
      { token: "fixture", scannerSource },
    ]);
    client.action.mockClear();
    await claimPrePublicationBatch(client, "fixture", 2);
    expect(client.action.mock.calls.map((call) => call[1])).toEqual([
      { token: "fixture", preferRetry: true },
      { token: "fixture" },
    ]);
  });

  it("requires the TruffleHog image to be pinned by digest", () => {
    expect(resolveTruffleHogImage()).toContain("@sha256:");
    expect(() => resolveTruffleHogImage("ghcr.io/trufflesecurity/trufflehog:3.95.6")).toThrow(
      "must be pinned",
    );
  });

  it("completes clean staged publishes after TruffleHog and ClawScan pass", async () => {
    const client = {
      action: vi.fn().mockResolvedValue({ status: "finalized" }),
    };
    const runTruffleHog = vi.fn().mockResolvedValue({
      exitCode: 0,
      status: "clean",
      summary: "TruffleHog found no verified secrets.",
    });
    const skillSpectorAnalysis = {
      status: "suspicious",
      inspectionStatus: "partial" as const,
      issueCount: 1,
      issues: [{ issueId: "gap", severity: "high", explanation: "Partial evidence." }],
      checkedAt: 123,
    };
    const runClawScan = vi.fn().mockResolvedValue({
      skillSpectorAnalysis,
      aigAnalysis: {
        checkedAt: 123,
        findings: [],
        issueCount: 0,
        scannerVersion: "0.2.1",
        status: "clean",
        summary: "A.I.G reported 0 findings.",
      },
      analysis: {
        checkedAt: 123,
        confidence: "high",
        status: "clean",
        summary: "ClawScan passed.",
        verdict: "benign",
      },
      check: {
        status: "clean",
        summary: "ClawScan passed.",
      },
    });

    await expect(
      processPrePublicationAttempt(client, "worker-token", attempt, {
        runClawScan,
        runTruffleHog,
        writeWorkspace: vi.fn().mockResolvedValue(undefined),
      }),
    ).resolves.toMatchObject({ completed: true });

    expect(runTruffleHog).toHaveBeenCalledTimes(1);
    expect(runClawScan).toHaveBeenCalledTimes(1);
    expect(client.action).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        artifactFingerprint: attempt.artifactFingerprint,
        attemptId: attempt.attemptId,
        claimId: attempt.claimId,
        token: "worker-token",
        trufflehog: { status: "clean", summary: "TruffleHog found no verified secrets." },
        clawscan: expect.objectContaining({ status: "clean" }),
        aigAnalysis: expect.objectContaining({ status: "clean", issueCount: 0 }),
        skillSpectorAnalysis,
      }),
    );
    expect(client.action.mock.calls[0]?.[1].trufflehog).not.toHaveProperty("exitCode");
  });

  it.each(["recovered receipt", "repeated failure", "malformed metadata", "missing artifact"])(
    "reports native %s exposure without publishing metadata",
    async (scenario) => {
      const root = await tempDirs.create();
      const command = join(root, "fake-clawscan");
      const result = legacyJudgeResult("malicious", "Security block, not clean.");
      const first = {
        status: "failed",
        error: "Judge did not provide the required artifact inspection receipt.",
        result: { private: "unpublished-body" },
        durationMs: 100,
        challenge: "a".repeat(64),
        requiredFile: "artifact/package.json",
        requiredFileSha256: "c".repeat(64),
      };
      const last = { ...first, status: "completed", error: "", challenge: "b".repeat(64), result };
      const failed = scenario === "repeated failure";
      const artifact = {
        schemaVersion: "clawscan-run-v1",
        profile: "clawhub",
        completedAt: "2026-10-22T00:00:00Z",
        scanners: {
          "clawscan-static": { status: "completed" },
          skillspector: { status: "completed", raw: { issues: [] } },
        },
        judge: {
          status: failed ? "failed" : "completed",
          error: failed ? first.error : "",
          result: failed ? null : result,
          attempts:
            scenario === "malformed metadata"
              ? []
              : [
                  first,
                  failed ? { ...last, status: "failed", error: first.error, result: null } : last,
                ],
        },
      };
      await writeFile(
        command,
        `#!/bin/sh\nset -eu\ntest -z "\${CLAWSCAN_PROGRESS:-}"\ntest -z "\${CLAWSCAN_CHILD_PROGRESS:-}"\nwhile [ "$1" != --output ]; do shift; done\n${scenario === "missing artifact" ? ":" : `cat > "$2" <<'JSON'\n${JSON.stringify(artifact)}\nJSON`}\nprintf '%s\\n' '[clawscan-progress] {"private":"unpublished-progress"}' >&2\nexit ${failed ? 1 : 0}\n`,
      );
      await chmod(command, 0o755);
      vi.stubEnv("PREPUBLICATION_CLAWSCAN_COMMAND", command);
      vi.stubEnv("CLAWSCAN_PROGRESS", "1");
      vi.stubEnv("CLAWSCAN_CHILD_PROGRESS", "1");
      const onExposure = vi.fn();
      const client = {
        action: vi.fn().mockResolvedValue({
          status: failed || scenario === "missing artifact" ? "failed" : "blocked",
        }),
      };
      await processPrePublicationAttempt(
        client,
        "worker-token",
        { ...attempt, kind: "package", scanContext: { package: { family: "code-plugin" } } },
        {
          onExposure,
          writeWorkspace: async (_job, workspace) => {
            await mkdir(join(workspace, "artifact"), { recursive: true });
            await writeFile(
              join(workspace, "artifact/openclaw.plugin.json"),
              '{"id":"fixture-plugin"}',
            );
          },
          runTruffleHog: vi.fn().mockResolvedValue({ status: "clean" }),
        },
      );
      expect(onExposure).toHaveBeenCalledTimes(1);
      expect(onExposure).toHaveBeenCalledWith({
        scanExecution: "started",
        eligibleScanAttempt: scenario === "missing artifact" ? null : true,
        judgeInvocations:
          scenario === "malformed metadata" || scenario === "missing artifact" ? null : 2,
        judgeOperationalFailures:
          scenario === "malformed metadata" || scenario === "missing artifact"
            ? null
            : failed
              ? 2
              : 1,
        recoveredReceiptRetries:
          scenario === "malformed metadata" || scenario === "missing artifact"
            ? null
            : failed
              ? 0
              : 1,
      });
      const payload = client.action.mock.calls[0]?.[1];
      expect(payload.clawscan.status).toBe(
        failed || scenario === "missing artifact" ? "failed" : "blocked",
      );
      expect(payload).not.toHaveProperty("exposure");
      expect(payload.clawscan.summary).not.toContain("unpublished-progress");
      expect(
        JSON.stringify(
          summarizeClawScanExposure(onExposure.mock.calls.map(([exposure]) => exposure)),
        ),
      ).not.toContain("unpublished-body");
    },
  );

  it("reuses a completed ClawScan verdict from the exact staged artifact", async () => {
    const client = {
      action: vi.fn().mockResolvedValue({ status: "finalized" }),
    };
    const runTruffleHog = vi.fn().mockResolvedValue({
      exitCode: 0,
      status: "clean",
      summary: "TruffleHog found no verified secrets.",
    });
    const runClawScan = vi.fn();
    const onExposure = vi.fn();
    const existingClawscanAnalysis = {
      checkedAt: 123,
      confidence: "high",
      status: "suspicious",
      summary: "Exact-artifact ClawScan review.",
      verdict: "suspicious",
    };
    const existingAigAnalysis = {
      checkedAt: 123,
      findings: [],
      issueCount: 0,
      scannerVersion: "0.2.1",
      status: "clean",
      summary: "A.I.G reported 0 findings.",
    };

    await expect(
      processPrePublicationAttempt(
        client,
        "worker-token",
        { ...attempt, existingAigAnalysis, existingClawscanAnalysis },
        {
          onExposure,
          runClawScan,
          runTruffleHog,
          writeWorkspace: vi.fn().mockResolvedValue(undefined),
        },
      ),
    ).resolves.toMatchObject({ completed: true });

    expect(runTruffleHog).toHaveBeenCalledTimes(1);
    expect(runClawScan).not.toHaveBeenCalled();
    expect(onExposure).toHaveBeenCalledWith(noNewExposure);
    expect(client.action).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        clawscan: expect.objectContaining({ status: "clean" }),
        aigAnalysis: existingAigAnalysis,
        clawscanAnalysis: existingClawscanAnalysis,
      }),
    );
  });

  it("rescans exact artifacts when cached A.I.G and ClawScan runs differ", async () => {
    const client = {
      action: vi.fn().mockResolvedValue({ status: "finalized" }),
    };
    const runClawScan = vi.fn().mockResolvedValue({
      aigAnalysis: {
        checkedAt: 456,
        findings: [],
        issueCount: 0,
        scannerVersion: "0.2.1",
        status: "clean",
        summary: "A.I.G reported 0 findings.",
      },
      analysis: {
        checkedAt: 456,
        confidence: "high",
        status: "clean",
        summary: "Fresh ClawScan review.",
        verdict: "benign",
      },
      check: { status: "clean", summary: "Fresh ClawScan review." },
    });

    await expect(
      processPrePublicationAttempt(
        client,
        "worker-token",
        {
          ...attempt,
          existingAigAnalysis: {
            checkedAt: 122,
            findings: [],
            issueCount: 0,
            scannerVersion: "0.2.1",
            status: "clean",
            summary: "A.I.G reported 0 findings.",
          },
          existingClawscanAnalysis: {
            checkedAt: 123,
            confidence: "high",
            status: "clean",
            summary: "Legacy exact-artifact review.",
            verdict: "benign",
          },
        },
        {
          runClawScan,
          runTruffleHog: vi.fn().mockResolvedValue({
            status: "clean",
            summary: "TruffleHog found no verified secrets.",
          }),
          writeWorkspace: vi.fn().mockResolvedValue(undefined),
        },
      ),
    ).resolves.toMatchObject({ completed: true });

    expect(runClawScan).toHaveBeenCalledTimes(1);
    expect(client.action).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        aigAnalysis: expect.objectContaining({ checkedAt: 456, status: "clean" }),
        clawscanAnalysis: expect.objectContaining({ checkedAt: 456 }),
      }),
    );
  });

  it("rescans legacy skill artifacts that have no cached A.I.G evidence", async () => {
    const client = {
      action: vi.fn().mockResolvedValue({ status: "finalized" }),
    };
    const runClawScan = vi.fn().mockResolvedValue({
      aigAnalysis: {
        checkedAt: 456,
        findings: [],
        issueCount: 0,
        scannerVersion: "0.2.1",
        status: "clean",
        summary: "A.I.G reported 0 findings.",
      },
      analysis: {
        checkedAt: 456,
        confidence: "high",
        status: "clean",
        summary: "Fresh ClawScan review.",
        verdict: "benign",
      },
      check: { status: "clean", summary: "Fresh ClawScan review." },
    });

    await processPrePublicationAttempt(
      client,
      "worker-token",
      {
        ...attempt,
        existingClawscanAnalysis: {
          checkedAt: 123,
          confidence: "high",
          status: "clean",
          summary: "Legacy exact-artifact review.",
          verdict: "benign",
        },
      },
      {
        runClawScan,
        runTruffleHog: vi.fn().mockResolvedValue({
          status: "clean",
          summary: "TruffleHog found no verified secrets.",
        }),
        writeWorkspace: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(runClawScan).toHaveBeenCalledTimes(1);
    expect(client.action).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        aigAnalysis: expect.objectContaining({ checkedAt: 456, status: "clean" }),
        clawscanAnalysis: expect.objectContaining({ checkedAt: 456 }),
      }),
    );
  });

  it("publishes suspicious staged artifacts without treating them as malicious", async () => {
    const client = {
      action: vi.fn().mockResolvedValue({ status: "finalized" }),
    };

    await expect(
      processPrePublicationAttempt(client, "worker-token", attempt, {
        runClawScan: vi.fn().mockResolvedValue({
          analysis: {
            checkedAt: 123,
            confidence: "high",
            status: "suspicious",
            summary: "The artifact needs moderator review.",
            verdict: "suspicious",
          },
          check: {
            status: "clean",
            summary: "The artifact needs moderator review.",
            redactedFindings: ["status=suspicious; verdict=suspicious"],
          },
        }),
        runTruffleHog: vi.fn().mockResolvedValue({
          status: "clean",
          summary: "TruffleHog found no verified secrets.",
        }),
        writeWorkspace: vi.fn().mockResolvedValue(undefined),
      }),
    ).resolves.toMatchObject({ completed: true });

    expect(client.action).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        clawscan: {
          status: "clean",
          summary: "The artifact needs moderator review.",
          redactedFindings: ["status=suspicious; verdict=suspicious"],
        },
        clawscanAnalysis: expect.objectContaining({
          status: "suspicious",
          verdict: "suspicious",
        }),
      }),
    );
  });

  it("keeps malicious staged artifacts private", async () => {
    const client = {
      action: vi.fn().mockResolvedValue({ status: "blocked" }),
    };

    await expect(
      processPrePublicationAttempt(client, "worker-token", attempt, {
        runClawScan: vi.fn().mockResolvedValue({
          analysis: {
            checkedAt: 123,
            confidence: "high",
            status: "malicious",
            summary: "The artifact contains intentional credential exfiltration.",
            verdict: "malicious",
          },
          check: {
            status: "blocked",
            summary: "The artifact contains intentional credential exfiltration.",
            redactedFindings: ["status=malicious; verdict=malicious"],
          },
        }),
        runTruffleHog: vi.fn().mockResolvedValue({
          status: "clean",
          summary: "TruffleHog found no verified secrets.",
        }),
        writeWorkspace: vi.fn().mockResolvedValue(undefined),
      }),
    ).resolves.toMatchObject({ completed: true });

    expect(client.action).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        clawscan: expect.objectContaining({
          status: "blocked",
          redactedFindings: ["status=malicious; verdict=malicious"],
        }),
        clawscanAnalysis: expect.objectContaining({
          status: "malicious",
          verdict: "malicious",
        }),
      }),
    );
  });

  // Docker sandboxes leave root-owned files in the workspace. Their EACCES used
  // to replace a finished attempt's result, so the worker counted it as failed.
  it.skipIf(process.getuid?.() === 0)(
    "keeps a finished result when the workspace cannot be deleted",
    async () => {
      const client = { action: vi.fn().mockResolvedValue({ status: "finalized" }) };
      let lockedDir: string | undefined;
      diagnosticLogs.warn.mockClear();

      try {
        await expect(
          processPrePublicationBatch([attempt], (claimed) =>
            processPrePublicationAttempt(client, "worker-token", claimed, {
              writeWorkspace: async (_job, workspace) => {
                tempDirs.track(workspace);
                lockedDir = join(workspace, "sandbox-output");
                await mkdir(lockedDir);
                await writeFile(join(lockedDir, "log.txt"), "root-owned in production");
                await chmod(lockedDir, 0o500);
              },
              runTruffleHog: vi.fn().mockResolvedValue({ status: "clean" }),
              runClawScan: vi.fn().mockResolvedValue({ check: { status: "clean" } }),
            }),
          ),
        ).resolves.toEqual([{ completed: true, result: { status: "finalized" } }]);

        expect(diagnosticLogs.warn).toHaveBeenCalledTimes(1);
        // Fixed fields only: the error message would carry the workspace path.
        expect(diagnosticLogs.warn).toHaveBeenCalledWith(
          {
            attemptId: attempt.attemptId,
            code: "EACCES",
            event: "prepublication_workspace_cleanup_failed",
            kind: attempt.kind,
          },
          "pre-publication workspace cleanup failed; leaving it in place",
        );
      } finally {
        if (lockedDir) await chmod(lockedDir, 0o700);
      }
    },
  );

  it("continues later attempts when one attempt throws", async () => {
    const laterAttempt = {
      ...attempt,
      attemptId: "publishAttempts:later" as Id<"publishAttempts">,
    };
    const processAttempt = vi
      .fn()
      .mockRejectedValueOnce(new Error("finalization conflict"))
      .mockResolvedValueOnce({ completed: true });

    await expect(
      processPrePublicationBatch([attempt, laterAttempt], processAttempt),
    ).resolves.toEqual([{ completed: false, result: undefined }, { completed: true }]);
    expect(processAttempt).toHaveBeenCalledTimes(2);
  });

  it("continues with successful claims when a concurrent claim fails", async () => {
    const client = {
      action: vi
        .fn()
        .mockRejectedValueOnce(new Error("claim conflict"))
        .mockResolvedValueOnce(attempt),
    };

    await expect(claimPrePublicationBatch(client, "worker-token", 2)).resolves.toEqual({
      attempts: [attempt],
      claimFailures: 1,
    });
    expect(client.action).toHaveBeenCalledTimes(2);
  });

  it("reserves one batch claim for expired retries, including filtered batches", async () => {
    const client = {
      action: vi.fn().mockResolvedValue(null),
    };

    await expect(
      claimPrePublicationBatch(client, "worker-token", 4, { kind: "skill" }),
    ).resolves.toEqual({
      attempts: [],
      claimFailures: 0,
    });
    expect(client.action.mock.calls.map(([, args]) => args.preferRetry)).toEqual([
      true,
      undefined,
      undefined,
      undefined,
    ]);
    expect(client.action).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: "skill", preferRetry: true }),
    );
  });

  it("fails the worker batch when claims fail without claiming work", async () => {
    const client = {
      action: vi
        .fn()
        .mockRejectedValueOnce(new Error("claim conflict"))
        .mockResolvedValueOnce(null),
    };

    await expect(claimPrePublicationBatch(client, "worker-token", 2)).rejects.toThrow(
      "Pre-publication claims failed without claiming work.",
    );
  });

  it("blocks secret-positive attempts without running ClawScan", async () => {
    const onExposure = vi.fn();
    const client = {
      action: vi.fn().mockResolvedValue({ status: "blocked" }),
    };
    const runTruffleHog = vi.fn().mockResolvedValue({
      status: "blocked",
      summary: "TruffleHog found verified secret material.",
      redactedFindings: ["GitHub token in filesystem"],
    });
    const runClawScan = vi.fn();

    await expect(
      processPrePublicationAttempt(client, "worker-token", attempt, {
        onExposure,
        runClawScan,
        runTruffleHog,
        writeWorkspace: vi.fn().mockResolvedValue(undefined),
      }),
    ).resolves.toMatchObject({ completed: true });

    expect(runClawScan).not.toHaveBeenCalled();
    expect(onExposure).toHaveBeenCalledWith(noNewExposure);
    expect(client.action).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        trufflehog: expect.objectContaining({
          redactedFindings: ["GitHub token in filesystem"],
          status: "blocked",
        }),
        clawscan: expect.objectContaining({
          status: "failed",
          summary: expect.stringContaining("skipped"),
        }),
      }),
    );
  });

  it("does not downgrade TruffleHog-positive attempts when blocked cleanup completion fails", async () => {
    const client = {
      action: vi.fn().mockRejectedValue(new Error("storage unavailable")),
    };
    const runTruffleHog = vi.fn().mockResolvedValue({
      status: "blocked",
      summary: "TruffleHog found verified secret material.",
      redactedFindings: ["GitHub token in filesystem"],
    });

    await expect(
      processPrePublicationAttempt(client, "worker-token", attempt, {
        runClawScan: vi.fn(),
        runTruffleHog,
        writeWorkspace: vi.fn().mockResolvedValue(undefined),
      }),
    ).resolves.toMatchObject({ completed: false, result: undefined });

    expect(client.action).toHaveBeenCalledTimes(1);
    expect(client.action).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        trufflehog: expect.objectContaining({ status: "blocked" }),
        clawscan: expect.objectContaining({
          status: "failed",
          summary: expect.stringContaining("skipped"),
        }),
      }),
    );
  });

  it("retries ready-to-finalize attempts without rerunning scanners", async () => {
    const onExposure = vi.fn();
    const client = {
      action: vi.fn().mockResolvedValue({ status: "finalized" }),
    };
    const runClawScan = vi.fn();
    const runTruffleHog = vi.fn();
    const writeWorkspace = vi.fn();

    await expect(
      processPrePublicationAttempt(
        client,
        "worker-token",
        { ...attempt, status: "ready_to_finalize", files: [] },
        {
          onExposure,
          runClawScan,
          runTruffleHog,
          writeWorkspace,
        },
      ),
    ).resolves.toMatchObject({ completed: true });

    expect(writeWorkspace).not.toHaveBeenCalled();
    expect(onExposure).toHaveBeenCalledWith(noNewExposure);
    expect(runTruffleHog).not.toHaveBeenCalled();
    expect(runClawScan).not.toHaveBeenCalled();
    expect(client.action).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        attemptId: attempt.attemptId,
        trufflehog: expect.objectContaining({ status: "clean" }),
        clawscan: expect.objectContaining({ status: "clean" }),
      }),
    );
  });

  it("passes package ClawPack and manifest context into the ClawScan job", async () => {
    const packageAttempt = {
      ...attempt,
      kind: "package" as const,
      slug: "demo-plugin",
      displayName: "Demo Plugin",
      artifactFingerprint: "b".repeat(64),
      clawpackUrl: "https://signed.example.invalid/package.tgz?token=secret",
      scanContext: {
        trustedOpenClawPlugin: true,
        release: {
          artifactKind: "npm-pack",
          pluginManifestSummary: {
            bundledSkills: [{ rootPath: "skills/demo" }],
          },
          staticScan: { status: "clean" },
        },
      },
    };
    const client = {
      action: vi.fn().mockResolvedValue({ status: "finalized" }),
    };
    const writeWorkspace = vi.fn().mockResolvedValue(undefined);

    await expect(
      processPrePublicationAttempt(client, "worker-token", packageAttempt, {
        runClawScan: vi.fn().mockResolvedValue({
          analysis: {
            checkedAt: 123,
            confidence: "high",
            status: "clean",
            summary: "ClawScan passed.",
            verdict: "benign",
          },
          check: {
            status: "clean",
            summary: "ClawScan passed.",
          },
        }),
        runTruffleHog: vi.fn().mockResolvedValue({
          status: "clean",
          summary: "TruffleHog found no verified secrets.",
        }),
        writeWorkspace,
      }),
    ).resolves.toMatchObject({ completed: true });

    expect(writeWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        job: expect.objectContaining({ targetKind: "packageRelease" }),
        target: expect.objectContaining({
          clawpackUrl: packageAttempt.clawpackUrl,
          trustedOpenClawPlugin: true,
          release: expect.objectContaining({
            artifactKind: "npm-pack",
            integritySha256: packageAttempt.artifactFingerprint,
            pluginManifestSummary: packageAttempt.scanContext.release.pluginManifestSummary,
          }),
        }),
      }),
      expect.any(String),
    );
  });

  it("marks attempts failed when staged artifact URLs are unavailable", async () => {
    const client = {
      action: vi.fn().mockResolvedValue({ status: "failed" }),
    };

    await expect(
      processPrePublicationAttempt(
        client,
        "worker-token",
        {
          ...attempt,
          files: [{ ...attempt.files[0], url: null }],
        },
        {
          runClawScan: vi.fn(),
          runTruffleHog: vi.fn(),
          writeWorkspace: vi.fn().mockResolvedValue(undefined),
        },
      ),
    ).resolves.toMatchObject({ completed: false });

    expect(client.action).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        trufflehog: expect.objectContaining({
          status: "failed",
          summary: expect.stringContaining("Artifact file unavailable"),
        }),
        clawscan: expect.objectContaining({
          status: "failed",
          summary: expect.stringContaining("Artifact file unavailable"),
        }),
      }),
    );
  });

  it("records deterministic check failures for unsupported Python bytecode", async () => {
    const client = {
      action: vi.fn().mockResolvedValue({ status: "failed" }),
    };
    const runClawScan = vi.fn();
    const runTruffleHog = vi.fn();

    const result = await processPrePublicationAttempt(
      client,
      "worker-token",
      {
        ...attempt,
        files: [{ ...attempt.files[0], path: "payload.pyc" }],
      },
      {
        runClawScan,
        runTruffleHog,
        writeWorkspace: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(result.completed).toBe(false);
    expect(result.result).toEqual({ status: "failed" });

    expect(runTruffleHog).not.toHaveBeenCalled();
    expect(runClawScan).not.toHaveBeenCalled();
    const payload = client.action.mock.calls[0]?.[1] as {
      clawscan: { status: string; summary?: string };
      trufflehog: { status: string; summary?: string };
    };
    expect(payload.trufflehog.status).toBe("failed");
    expect(payload.trufflehog.summary).toContain("Python bytecode");
    expect(payload.clawscan.status).toBe("failed");
    expect(payload.clawscan.summary).toContain("Python bytecode");
  });

  it.each([false, true])(
    "runs the real native subprocess with independent defaults/overrides (override=%s)",
    async (overrides) => {
      const workspace = await tempDirs.create();
      await mkdir(join(workspace, "artifact"), { recursive: true });
      await writeFile(join(workspace, "artifact", "SKILL.md"), "# Demo\n");
      await writeFile(join(workspace, "artifact", "openclaw.plugin.json"), '{"id":"demo"}\n');
      const fakeClawScan = join(workspace, "fake-clawscan");
      await writeFile(
        fakeClawScan,
        `#!/usr/bin/env bash
set -euo pipefail
test "$SKILLSPECTOR_TP4_MAX_BATCHES/$SKILLSPECTOR_TP4_BOUNDED_APPLICABILITY/$SKILLSPECTOR_MAX_WORKFLOW_SECONDS" = "64/1/600" || exit 73
printf '%s\n' "$@" > "${workspace}/clawscan-args.txt"
printf '%s\n' "\${SECURITY_SCAN_WORKER_TOKEN-}" > "${workspace}/clawscan-worker-token.txt"
printf '%s\n' "\${DEFAULT_BASE_URL-}" > "${workspace}/clawscan-default-base-url.txt"
printf '%s\n' "\${OPENAI_BASE_URL-}" > "${workspace}/clawscan-openai-base-url.txt"
printf '%s\n' "\${OPENAI_API_KEY-}" > "${workspace}/clawscan-provider-key.txt"
printf '%s\n' "\${DEFAULT_MODEL-}" "\${REASONING_EFFORT-}" "\${SKILLSPECTOR_MODEL-}" "\${SKILLSPECTOR_REASONING_EFFORT-}" "\${AIG_SERVICE_TIER-}" "\${SKILLSPECTOR_SERVICE_TIER-}" > "${workspace}/clawscan-model-settings.txt"
output=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--output" ]; then
    output="$2"
    break
  fi
  shift
done
cat > "$output" <<'JSON'
${JSON.stringify(legacyArtifact())}
JSON
`,
      );
      await chmod(fakeClawScan, 0o755);
      const previousCommand = process.env.PREPUBLICATION_CLAWSCAN_COMMAND;
      const previousSandbox = process.env.PREPUBLICATION_CLAWSCAN_SANDBOX;
      const previousWorkerToken = process.env.SECURITY_SCAN_WORKER_TOKEN;
      const previousDefaultBaseUrl = process.env.DEFAULT_BASE_URL;
      const previousOpenAiBaseUrl = process.env.OPENAI_BASE_URL;
      const previousOpenAiApiKey = process.env.OPENAI_API_KEY;
      process.env.PREPUBLICATION_CLAWSCAN_COMMAND = fakeClawScan;
      process.env.PREPUBLICATION_CLAWSCAN_SANDBOX = "off";
      process.env.SECURITY_SCAN_WORKER_TOKEN = "mock-completion-token";
      process.env.DEFAULT_BASE_URL = "https://api.openai.com/v1";
      process.env.OPENAI_BASE_URL = "https://unapproved.example.invalid/v1";
      process.env.OPENAI_API_KEY = "mock-provider-key";
      vi.stubEnv("DEFAULT_MODEL", overrides ? "aig-override" : undefined);
      vi.stubEnv("REASONING_EFFORT", overrides ? "high" : undefined);
      vi.stubEnv("SKILLSPECTOR_MODEL", overrides ? "skillspector-override" : undefined);
      vi.stubEnv("SKILLSPECTOR_REASONING_EFFORT", overrides ? "low" : undefined);
      vi.stubEnv("AIG_SERVICE_TIER", overrides ? "flex" : undefined);
      vi.stubEnv("SKILLSPECTOR_SERVICE_TIER", overrides ? "priority" : undefined);

      try {
        await expect(
          runNativeClawScan(
            {
              job: {
                _id: String(attempt.attemptId),
                attempts: 1,
                hasMaliciousSignal: false,
                leaseToken: attempt.claimId,
                source: "pre-publication",
                targetKind: "skillVersion",
              },
              target: {},
            },
            workspace,
          ),
        ).resolves.toEqual(
          expect.objectContaining({
            analysis: expect.objectContaining({
              status: "clean",
              verdict: "benign",
              model: "gpt-6.1-sol",
            }),
            aigAnalysis: expect.objectContaining({
              issueCount: 0,
              scannerVersion: "0.2.1",
              status: "clean",
            }),
            check: {
              status: "clean",
              summary: "Native ClawScan passed.",
            },
          }),
        );

        const args = await readFile(join(workspace, "clawscan-args.txt"), "utf8");
        expect(args.split("\n")[0]).toBe("./artifact/SKILL.md");
        expect(args).toContain("--profile\nclawhub");
        expect(args).toContain("--output\n");
        expect(args).toContain("--sandbox\noff");
        expect(await readFile(join(workspace, "clawscan-worker-token.txt"), "utf8")).toBe("\n");
        expect(await readFile(join(workspace, "clawscan-default-base-url.txt"), "utf8")).toBe(
          "https://api.openai.com/v1\n",
        );
        expect(await readFile(join(workspace, "clawscan-openai-base-url.txt"), "utf8")).toBe("\n");
        expect(await readFile(join(workspace, "clawscan-provider-key.txt"), "utf8")).toBe(
          "mock-provider-key\n",
        );
        expect(process.env.SECURITY_SCAN_WORKER_TOKEN).toBe("mock-completion-token");
        expect(await readFile(join(workspace, "clawscan-model-settings.txt"), "utf8")).toBe(
          overrides
            ? "aig-override\nhigh\nskillspector-override\nlow\nflex\npriority\n"
            : "gpt-6.1-sol\nmedium\ngpt-6.1-sol\nmedium\n\n\n",
        );
      } finally {
        if (previousCommand === undefined) delete process.env.PREPUBLICATION_CLAWSCAN_COMMAND;
        else process.env.PREPUBLICATION_CLAWSCAN_COMMAND = previousCommand;
        if (previousSandbox === undefined) delete process.env.PREPUBLICATION_CLAWSCAN_SANDBOX;
        else process.env.PREPUBLICATION_CLAWSCAN_SANDBOX = previousSandbox;
        if (previousWorkerToken === undefined) delete process.env.SECURITY_SCAN_WORKER_TOKEN;
        else process.env.SECURITY_SCAN_WORKER_TOKEN = previousWorkerToken;
        if (previousDefaultBaseUrl === undefined) delete process.env.DEFAULT_BASE_URL;
        else process.env.DEFAULT_BASE_URL = previousDefaultBaseUrl;
        if (previousOpenAiBaseUrl === undefined) delete process.env.OPENAI_BASE_URL;
        else process.env.OPENAI_BASE_URL = previousOpenAiBaseUrl;
        if (previousOpenAiApiKey === undefined) delete process.env.OPENAI_API_KEY;
        else process.env.OPENAI_API_KEY = previousOpenAiApiKey;
      }
    },
  );

  it.each(["./artifact", "./artifact/package"])(
    "scans the plugin manifest in dual-layout package %s",
    async (packageRoot) => {
      const workspace = await tempDirs.create();
      await mkdir(join(workspace, packageRoot), { recursive: true });
      await writeFile(join(workspace, packageRoot, "package.json"), '{"name":"demo-plugin"}\n');
      await writeFile(
        join(workspace, packageRoot, "openclaw.plugin.json"),
        '{"id":"demo-plugin"}\n',
      );
      await writeFile(join(workspace, packageRoot, "SKILL.md"), "# Bundled skill\n");
      const fakeClawScan = join(workspace, "fake-clawscan");
      await writeFile(
        fakeClawScan,
        `#!/usr/bin/env bash
set -euo pipefail
test "$1" = "${packageRoot}/openclaw.plugin.json"
output=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--output" ]; then
    output="$2"
    break
  fi
  shift
done
cat > "$output" <<'JSON'
${JSON.stringify(legacyArtifact(undefined, "skipped"))}
JSON
`,
      );
      await chmod(fakeClawScan, 0o755);
      const previousCommand = process.env.PREPUBLICATION_CLAWSCAN_COMMAND;
      process.env.PREPUBLICATION_CLAWSCAN_COMMAND = fakeClawScan;

      try {
        await expect(
          runNativeClawScan(
            {
              job: {
                _id: String(attempt.attemptId),
                attempts: 1,
                hasMaliciousSignal: false,
                leaseToken: attempt.claimId,
                source: "pre-publication",
                targetKind: "packageRelease",
              },
              target: { package: { family: "code-plugin" } },
            },
            workspace,
          ),
        ).resolves.toEqual({
          analysis: expect.objectContaining({
            status: "clean",
            verdict: "benign",
          }),
          aigAnalysis: undefined,
          skillSpectorAnalysis: expect.objectContaining({
            status: "clean",
            issueCount: 0,
            issues: [],
          }),
          check: {
            status: "clean",
            summary: "Native ClawScan passed.",
          },
        });
      } finally {
        if (previousCommand === undefined) delete process.env.PREPUBLICATION_CLAWSCAN_COMMAND;
        else process.env.PREPUBLICATION_CLAWSCAN_COMMAND = previousCommand;
      }
    },
  );

  it("distinguishes native A.I.G failures without changing failed checks or completeness", async () => {
    const observations = [];
    for (const [error, errorClass] of [
      ["aig-skill-scan did not write SARIF output.", "missing_sarif"],
      ["aig-skill-scan returned invalid SARIF 2.1.0 JSON", "invalid_sarif"],
    ]) {
      const report = {
        ...legacyArtifact(),
        scanners: {
          ...legacyArtifact().scanners,
          aig: { status: "failed", error, exitCode: 2, durationMs: 42, raw: null },
          skillspector: {
            status: "completed",
            raw: {
              execution_successful: true,
              issues: [{ finding_id: "synthetic-finding", message: "Suspicious instruction" }],
              analysis_completeness: {
                status: "partial",
                total_components: 2,
                fully_inspected_files: 1,
                partially_inspected_files: 1,
                findings_before_filtering: 1,
                findings_after_filtering: 1,
                ledger_exceptions: [{ reason_code: "static_parse_limit", path: "reference.md" }],
                limitations: ["synthetic gap"],
              },
            },
          },
        },
        judge: { status: "not_started" },
      };
      const { result, event } = await nativeDiagnosticCase(JSON.stringify(report));
      expect(result).toEqual({
        check: {
          status: "failed",
          summary:
            "ClawScan failed before returning a verdict: judge not started: scanner aig failed\nscan incomplete: failed\n",
        },
      });
      expect(event).toMatchObject({
        exitCode: 1,
        artifact: {
          presence: "present",
          bytes: expect.any(Number),
          sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        scanners: {
          aig: {
            status: "failed",
            exitCode: 2,
            durationMs: 42,
            error: {
              class: errorClass,
              present: true,
              bytes: expect.any(Number),
              sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
            },
            raw: { present: false, bytes: null, sha256: null },
          },
        },
        skillSpector: {
          reasonCounts: { static_parse_limit: 1 },
          findings: { reported: 1, beforeFiltering: 1, afterFiltering: 1 },
          completeness: { counts: { fully_inspected_files: 1, partially_inspected_files: 1 } },
        },
      });
      expect(JSON.stringify(event)).not.toContain(error);
      observations.push({ result, event });
    }
    expect(observations[0].result).toEqual(observations[1].result);
    expect(observations[0].event.skillSpector).toEqual(observations[1].event.skillSpector);
    expect(observations[0].event.scanners.aig.error.sha256).not.toBe(
      observations[1].event.scanners.aig.error.sha256,
    );
  });

  it("preserves partial SkillSpector diagnostics when A.I.G fails without changing the failed result", async () => {
    const skillspector = {
      status: "partial",
      reportPolicy: "judge-gaps",
      exitCode: 1,
      raw: structuredClone(partialReport),
    };
    expect(isAdjudicableSkillSpectorResult(skillspector)).toBe(true);
    const report = {
      ...legacyArtifact(),
      scanners: {
        ...legacyArtifact().scanners,
        aig: { status: "failed", error: "aig-skill-scan did not write SARIF output.", raw: null },
        skillspector,
      },
      judge: { status: "not_started" },
    };
    const partial = await nativeDiagnosticCase(JSON.stringify(report));
    const completedStatus = await nativeDiagnosticCase(
      JSON.stringify({
        ...report,
        scanners: { ...report.scanners, skillspector: { ...skillspector, status: "completed" } },
      }),
    );
    expect(partial.event.scanners.skillspector.status).toBe("partial");
    expect(partial.result).toEqual({
      check: {
        status: "failed",
        summary:
          "ClawScan failed before returning a verdict: judge not started: scanner aig failed\nscan incomplete: failed\n",
      },
    });
    expect(partial.result).toEqual(completedStatus.result);
    expect(partial.exposures).toEqual(completedStatus.exposures);
    expect(partial.event.skillSpector).toEqual(completedStatus.event.skillSpector);
    expect(partial.event.skillSpector).toMatchObject({
      executionSuccessful: true,
      findings: { reported: 1 },
      reasonCounts: {},
      unknownReasons: 1,
      completeness: {
        status: "partial",
        counts: {
          total_components: 2,
          fully_inspected_files: 0,
          partially_inspected_files: 1,
          entirely_uninspected_files: 1,
        },
        ledgerExceptionCount: 1,
      },
    });
  });

  it.each([0, 7])(
    "diagnoses missing, malformed and invalid-schema artifacts at exit %s",
    async (code) => {
      for (const [text, presence] of [
        [null, "missing"],
        ["not JSON: PRIVATE-SOURCE-SECRET", "malformed"],
        ["null", "invalid_schema"],
        [
          JSON.stringify({
            schemaVersion: "private-schema",
            profile: "private-profile",
            scanners: {
              aig: { status: "PRIVATE-SOURCE-SECRET", error: "PRIVATE-SOURCE-SECRET" },
            },
          }),
          "invalid_schema",
        ],
      ]) {
        const { result, event } = await nativeDiagnosticCase(text, code);
        expect(result.check.status).toBe("failed");
        expect(result.analysis).toBeUndefined();
        expect(event).toMatchObject({
          exitCode: code,
          artifact: { presence, bytes: text === null ? null : Buffer.byteLength(text) },
          scanners: { aig: { status: "missing", error: { class: "none" } } },
        });
        expect(event.skillSpector).toBeUndefined();
        expect(JSON.stringify(event)).not.toMatch(
          /PRIVATE|not JSON|private-schema|private-profile/,
        );
      }
    },
  );

  it("bounds native diagnostics and excludes secrets, signed URLs, controls and arbitrary source text", async () => {
    const privateText =
      "PRIVATE-SOURCE-SECRET api_key=synthetic-credential Authorization: Bearer synthetic-bearer " +
      "https://private.invalid/path?X-Amz-Signature=synthetic-signature \u001b[31m\r\n::error::injected";
    const errors = [privateText, privateText + "x".repeat(100_000), { message: privateText }, ""];
    for (const error of errors) {
      const artifact = legacyArtifact();
      Object.assign(artifact.scanners.aig, {
        status: privateText,
        error,
        exitCode: privateText,
        durationMs: -1,
        command: [privateText],
        startedAt: privateText,
        completedAt: privateText,
        raw: { privateText },
      });
      const { event, result } = await nativeDiagnosticCase(JSON.stringify(artifact));
      expect(result.check.status).toBe("failed");
      expect(event.scanners.aig).toMatchObject({
        status: "unknown",
        exitCode: null,
        durationMs: null,
        error: { class: typeof error === "object" ? "invalid" : error === "" ? "none" : "other" },
        raw: {
          present: true,
          bytes: expect.any(Number),
          sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      });
      const serialized = JSON.stringify(event);
      expect(serialized.length).toBeLessThan(20_000);
      expect(serialized).not.toMatch(
        /PRIVATE|synthetic-credential|synthetic-bearer|synthetic-signature|private.invalid|injected|\\u001b|::error::/,
      );
      expect(serialized).not.toContain(privateText);
    }
  });

  it("emits failure diagnostics for unusable zero-exit output without changing successful verdicts", async () => {
    const failed = legacyArtifact({ version: "2.1.0", runs: [] });
    const { result, event } = await nativeDiagnosticCase(JSON.stringify(failed), 0);
    expect(result.check).toEqual({
      status: "failed",
      summary: "A.I.G SARIF output did not contain a run.",
    });
    expect(event).toMatchObject({
      exitCode: 0,
      artifact: { presence: "present" },
      scanners: {
        aig: { status: "completed", raw: { present: true } },
      },
    });
    for (const [verdict, status] of [
      ["benign", "clean"],
      ["suspicious", "clean"],
      ["malicious", "blocked"],
    ]) {
      const artifact = legacyArtifact();
      artifact.judge.result = legacyJudgeResult(verdict);
      const successful = await nativeDiagnosticCase(JSON.stringify(artifact), 0);
      expect(successful.event).toBeUndefined();
      expect(successful.result.check.status).toBe(status);
      expect(successful.result.analysis?.verdict).toBe(verdict);
      if (verdict !== "benign")
        expect(successful.result.check.redactedFindings).toEqual([
          `status=${verdict}; verdict=${verdict}`,
        ]);
    }
  });

  it("logs allowlisted completeness evidence for a failed scanner without artifact text", async () => {
    const workspace = await tempDirs.create();
    await mkdir(join(workspace, "artifact"), { recursive: true });
    await writeFile(join(workspace, "artifact", "SKILL.md"), "# Demo\n");
    const report = {
      schemaVersion: "clawscan-run-v1",
      profile: "clawhub",
      scanners: {
        skillspector: {
          status: "failed",
          error: "PRIVATE-SOURCE-SECRET",
          raw: {
            execution_successful: true,
            skill: { source: "/PRIVATE-SOURCE-SECRET" },
            analysis_completeness: {
              is_complete: false,
              status: "partial",
              execution_successful: true,
              total_components: 2,
              fully_inspected_files: 1,
              partially_inspected_files: 1,
              ledger_exceptions: [
                {
                  reason_code: "static_parse_limit",
                  path: "PRIVATE-SOURCE-SECRET",
                  message: "PRIVATE-SOURCE-SECRET",
                  phase: "static",
                  analyzers: ["static_patterns_tool_misuse"],
                },
              ],
              analyzer_statuses: [],
              limitations: ["PRIVATE-SOURCE-SECRET"],
            },
          },
        },
      },
    };
    const fakeClawScan = join(workspace, "fake-clawscan");
    await writeFile(
      fakeClawScan,
      `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(process.argv[process.argv.indexOf('--output') + 1], ${JSON.stringify(JSON.stringify(report))});
process.exit(1);
`,
    );
    await chmod(fakeClawScan, 0o755);
    const previousCommand = process.env.PREPUBLICATION_CLAWSCAN_COMMAND;
    process.env.PREPUBLICATION_CLAWSCAN_COMMAND = fakeClawScan;
    diagnosticLogs.info.mockClear();
    try {
      const result = await runNativeClawScan(
        {
          job: {
            _id: String(attempt.attemptId),
            attempts: 1,
            hasMaliciousSignal: false,
            leaseToken: attempt.claimId,
            source: "pre-publication",
            targetKind: "skillVersion",
          },
          target: {},
        },
        workspace,
      );
      expect(result.check.status).toBe("failed");
      const entry = diagnosticLogs.info.mock.calls.find(
        ([row]) => row.event === "prepublication_clawscan_failure_diagnostic",
      )?.[0];
      expect(entry).toMatchObject({
        attemptId: String(attempt.attemptId),
        skillSpector: {
          reasonCounts: { static_parse_limit: 1 },
          completeness: {
            counts: { total_components: 2, fully_inspected_files: 1, partially_inspected_files: 1 },
          },
        },
      });
      expect(JSON.stringify(entry)).not.toContain("PRIVATE-SOURCE-SECRET");
    } finally {
      if (previousCommand === undefined) delete process.env.PREPUBLICATION_CLAWSCAN_COMMAND;
      else process.env.PREPUBLICATION_CLAWSCAN_COMMAND = previousCommand;
    }
  });

  it.each([
    {
      name: "fails closed when a completed skill scan omits a required scanner",
      artifact: () =>
        `{"schemaVersion":"clawscan-run-v1","profile":"clawhub","scanners":{"aig":{"status":"completed","raw":{"version":"2.1.0","runs":[{"tool":{"driver":{"name":"aig-skill-scan","version":"0.2.1"}},"results":[]}]}},"clawscan-static":{"status":"completed"}},"judge":{"status":"completed","result":{"verdict":"benign","confidence":"high","summary":"Native ClawScan passed."}}}`,
      summary: "ClawScan scanner did not complete: skillspector=missing",
    },
    {
      name: "preserves a redacted scanner error when a required scanner fails",
      artifact: () =>
        `{"schemaVersion":"clawscan-run-v1","profile":"clawhub","scanners":{"aig":{"status":"failed","error":"provider rejected request with api_key=secret-value"},"clawscan-static":{"status":"completed"},"skillspector":{"status":"completed"}},"judge":{"status":"failed"}}`,
      summary:
        "ClawScan scanner did not complete: aig=failed (provider rejected request with api_key=[redacted-secret])",
    },
    {
      name: "fails closed when completed A.I.G output has no SARIF run",
      artifact: () => JSON.stringify(legacyArtifact({ version: "2.1.0", runs: [] })),
      summary: "A.I.G SARIF output did not contain a run.",
    },
    {
      name: "preserves the redacted ClawScan judge failure reason",
      artifact: () =>
        `{"schemaVersion":"clawscan-run-v1","profile":"clawhub","scanners":{"clawscan-static":{"status":"completed"},"skillspector":{"status":"completed"}},"judge":{"status":"failed","error":"Codex request was rate limited.","result":null}}`,
      summary: "ClawScan judge status was failed: Codex request was rate limited.",
    },
  ])("$name", async (fixture) => {
    const workspace = await tempDirs.create();
    await mkdir(join(workspace, "artifact"), { recursive: true });
    await writeFile(join(workspace, "artifact", "SKILL.md"), "# Demo\n");
    const fakeClawScan = join(workspace, "fake-clawscan");
    await writeFile(
      fakeClawScan,
      `#!/usr/bin/env bash
set -euo pipefail
output=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--output" ]; then
    output="$2"
    break
  fi
  shift
done
cat > "$output" <<'JSON'
${fixture.artifact()}
JSON
`,
    );
    await chmod(fakeClawScan, 0o755);
    const previousCommand = process.env.PREPUBLICATION_CLAWSCAN_COMMAND;
    process.env.PREPUBLICATION_CLAWSCAN_COMMAND = fakeClawScan;

    try {
      await expect(
        runNativeClawScan(
          {
            job: {
              _id: String(attempt.attemptId),
              attempts: 1,
              hasMaliciousSignal: false,
              leaseToken: attempt.claimId,
              source: "pre-publication",
              targetKind: "skillVersion",
            },
            target: {},
          },
          workspace,
        ),
      ).resolves.toEqual({
        check: {
          status: "failed",
          summary: fixture.summary,
        },
      });
    } finally {
      if (previousCommand === undefined) delete process.env.PREPUBLICATION_CLAWSCAN_COMMAND;
      else process.env.PREPUBLICATION_CLAWSCAN_COMMAND = previousCommand;
    }
  });

  it("terminates the full ClawScan process tree on timeout", async () => {
    const workspace = await tempDirs.create();
    await mkdir(join(workspace, "artifact"), { recursive: true });
    await writeFile(join(workspace, "artifact", "SKILL.md"), "# Demo\n");
    const fakeClawScan = join(workspace, "fake-clawscan");
    await writeFile(
      fakeClawScan,
      `#!/usr/bin/env bash
set -euo pipefail
(
  trap '' TERM
  exec >/dev/null 2>&1
  while true; do sleep 1; done
) &
child_pid=$!
printf '%s' "$child_pid" > "${workspace}/descendant.pid"
wait "$child_pid"
`,
    );
    await chmod(fakeClawScan, 0o755);
    const descendantPidPath = join(workspace, "descendant.pid");
    const previousCommand = process.env.PREPUBLICATION_CLAWSCAN_COMMAND;
    const previousTimeout = process.env.PREPUBLICATION_CLAWSCAN_TIMEOUT_MS;
    process.env.PREPUBLICATION_CLAWSCAN_COMMAND = fakeClawScan;
    process.env.PREPUBLICATION_CLAWSCAN_TIMEOUT_MS = "500";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });

    try {
      const scanPromise = runNativeClawScan(
        {
          job: {
            targetKind: "skillVersion",
          },
          target: {},
        } as Parameters<typeof runNativeClawScan>[0],
        workspace,
      );
      void scanPromise.catch(() => undefined);
      const descendantPid = await readStartedPid(descendantPidPath);
      // Include the shared runner's bounded process-group cleanup allowance.
      await vi.advanceTimersByTimeAsync(60_500);
      await expect(scanPromise).rejects.toMatchObject({ timedOut: true });
      vi.useRealTimers();

      let descendantRunning = true;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        try {
          // Signal 0 also succeeds for terminated zombies until their parent reaps them.
          const state = execFileSync("ps", ["-o", "state=", "-p", String(descendantPid)], {
            encoding: "utf8",
          }).trim();
          if (state.startsWith("Z")) {
            descendantRunning = false;
            break;
          }
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
        } catch {
          descendantRunning = false;
          break;
        }
      }
      expect(descendantRunning).toBe(false);
    } finally {
      vi.useRealTimers();
      if (previousCommand === undefined) delete process.env.PREPUBLICATION_CLAWSCAN_COMMAND;
      else process.env.PREPUBLICATION_CLAWSCAN_COMMAND = previousCommand;
      if (previousTimeout === undefined) delete process.env.PREPUBLICATION_CLAWSCAN_TIMEOUT_MS;
      else process.env.PREPUBLICATION_CLAWSCAN_TIMEOUT_MS = previousTimeout;
    }
  });

  it("stops a hung skill ClawScan before the check lease expires", async () => {
    const workspace = await tempDirs.create();
    await mkdir(join(workspace, "artifact"), { recursive: true });
    await writeFile(join(workspace, "artifact", "SKILL.md"), "# Demo\n");
    const fakeClawScan = join(workspace, "fake-clawscan");
    await writeFile(
      fakeClawScan,
      `#!/usr/bin/env bash
printf '%s' "$$" > "\${PWD}/started.pid"
while true; do sleep 1; done
`,
    );
    await chmod(fakeClawScan, 0o755);
    vi.stubEnv("PREPUBLICATION_CLAWSCAN_COMMAND", fakeClawScan);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const started = Date.now();
      const scanPromise = runNativeClawScan(
        { job: { targetKind: "skillVersion" }, target: {} } as Parameters<
          typeof runNativeClawScan
        >[0],
        workspace,
        undefined,
        undefined,
        // Only 10 minutes of usable lease remain: far less than the 45m budget.
        { checkClaimExpiresAt: started + skillScanBudget.completionHeadroomMs + 10 * 60_000 },
      );
      const outcome = scanPromise.then(
        () => "resolved",
        (error: { timedOut?: boolean }) => error,
      );
      await readStartedPid(join(workspace, "started.pid"));
      await vi.advanceTimersByTimeAsync(10 * 60_000 - 1_000);
      let settled = false;
      void outcome.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      // Past the lease bound plus the shared runner's bounded cleanup allowance.
      await vi.advanceTimersByTimeAsync(62_000);
      expect(await outcome).toMatchObject({ timedOut: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets a legitimately slow skill ClawScan run past the old 15-minute limit", async () => {
    const workspace = await tempDirs.create();
    await mkdir(join(workspace, "artifact"), { recursive: true });
    await writeFile(join(workspace, "artifact", "SKILL.md"), "# Demo\n");
    const fakeClawScan = join(workspace, "fake-clawscan");
    const release = join(workspace, "release");
    await writeFile(
      fakeClawScan,
      `#!/usr/bin/env bash
printf '%s' "$$" > "\${PWD}/started.pid"
while [ ! -e "${release}" ]; do sleep 0.05; done
exit 0
`,
    );
    await chmod(fakeClawScan, 0o755);
    vi.stubEnv("PREPUBLICATION_CLAWSCAN_COMMAND", fakeClawScan);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const scanPromise = runNativeClawScan(
        { job: { targetKind: "skillVersion" }, target: {} } as Parameters<
          typeof runNativeClawScan
        >[0],
        workspace,
        undefined,
        undefined,
        { checkClaimExpiresAt: Date.now() + skillScanBudget.publicationLeaseMs },
      );
      const outcome = scanPromise.then(
        () => "resolved",
        (error: { timedOut?: boolean }) => error,
      );
      await readStartedPid(join(workspace, "started.pid"));
      // 30 simulated minutes: twice the old limit, still inside the skill budget.
      await vi.advanceTimersByTimeAsync(30 * 60_000);
      vi.useRealTimers();
      await writeFile(release, "");
      const settled = await outcome;
      // The run is not timed out; it ends normally (here without a result file).
      expect(settled === "resolved" || !(settled as { timedOut?: boolean }).timedOut).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["stdout", 33 * 1024 * 1024],
    ["stderr", 2 * 1024 * 1024],
  ] as const)("bounds excessive %s from a native scanner", async (stream, bytes) => {
    const workspace = await tempDirs.create();
    const command = join(workspace, "noisy-scanner");
    await writeFile(
      command,
      `#!/usr/bin/env node
process.${stream}.write(Buffer.alloc(${bytes}, "x"));
`,
    );
    await chmod(command, 0o755);
    vi.stubEnv("PREPUBLICATION_TRUFFLEHOG_COMMAND", command);

    await expect(runNativeTruffleHog(workspace)).rejects.toMatchObject({
      failureKind: "output_limit",
      outputLimitExceeded: stream,
    });
  });

  it("maps TruffleHog verified-secret exit code to a blocked result", async () => {
    const workspace = await tempDirs.create();
    await mkdir(join(workspace, "artifact"), { recursive: true });
    const fakeTruffleHog = join(workspace, "fake-trufflehog");
    await writeFile(
      fakeTruffleHog,
      `#!/usr/bin/env bash
cat <<'JSON'
{"DetectorName":"GitHub","SourceName":"Filesystem"}
JSON
exit 183
`,
    );
    await chmod(fakeTruffleHog, 0o755);
    const previousCommand = process.env.PREPUBLICATION_TRUFFLEHOG_COMMAND;
    process.env.PREPUBLICATION_TRUFFLEHOG_COMMAND = fakeTruffleHog;

    await expect(runNativeTruffleHog(workspace)).resolves.toMatchObject({
      redactedFindings: ["GitHub in Filesystem"],
      status: "blocked",
    });

    if (previousCommand === undefined) delete process.env.PREPUBLICATION_TRUFFLEHOG_COMMAND;
    else process.env.PREPUBLICATION_TRUFFLEHOG_COMMAND = previousCommand;
  });
});

it("gives only the qualified plugin subprocess stage headroom beyond native 30m", () => {
  vi.stubEnv("PREPUBLICATION_CLAWSCAN_TIMEOUT_MS", "900000");
  expect(clawScanTimeoutMs()).toBe(900000);
  expect(clawScanTimeoutMs(true)).toBe(3600000);
  vi.stubEnv("PREPUBLICATION_CLAWSCAN_TIMEOUT_MS", "123456");
  expect(clawScanTimeoutMs()).toBe(123456);
  expect(clawScanTimeoutMs(true)).toBe(3600000);
  // An override can only shorten the skill budget the lease is sized for.
  vi.stubEnv("PREPUBLICATION_CLAWSCAN_TIMEOUT_MS", String(4 * 60 * 60_000));
  expect(clawScanTimeoutMs()).toBe(45 * 60_000);
});

describe("non-retryable ClawScan failures", () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each([
    ["false", false],
    ["true", true],
  ])("reports the failure code to the backend only when enabled (%s)", async (enabled, sent) => {
    vi.stubEnv("PREPUBLICATION_REPORT_NONRETRYABLE_FAILURES", enabled);
    const client = { action: vi.fn().mockResolvedValue({ status: "failed" }) };
    await processPrePublicationAttempt(client, "worker-token", attempt, {
      writeWorkspace: async (_job, workspace) => {
        await mkdir(join(workspace, "artifact"), { recursive: true });
        await writeFile(join(workspace, "artifact/SKILL.md"), "# Demo\n");
      },
      runTruffleHog: vi.fn().mockResolvedValue({ status: "clean" }),
      runClawScan: vi.fn().mockResolvedValue({
        nonRetryable: "input_too_large",
        check: { status: "failed", summary: "ClawScan judge evidence cannot be delivered" },
      }),
    });
    const completion = client.action.mock.calls.at(-1)?.[1] as Record<string, unknown>;
    expect(completion.clawscan).toEqual({
      status: "failed",
      summary: "ClawScan judge evidence cannot be delivered",
    });
    expect(completion.clawscanFailure).toEqual(
      sent ? { nonRetryable: true, code: "input_too_large" } : undefined,
    );
  });
});
