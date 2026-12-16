/* @vitest-environment node */
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestTempDirectories } from "../lib/testTempDirectories";
import * as dockerCleanup from "./clawscan-docker-cleanup";
import * as pluginRuntime from "./clawscan-plugin-runtime";
import completeReport from "./fixtures/skillspector-completed.json";
import partialReport from "./fixtures/skillspector-usable-partial.json";
import type { ClaimedJob, ClawScanCommandDiagnostic } from "./run-codex-scan-worker";
import {
  aggregateSkillSpectorAnalyses,
  clawScanTimeoutMs,
  normalizeAigAnalysis,
  processJob,
  resolveClawScanTarget,
  resolveBundledSkillSpectorScanInputs,
  runClawScan,
  runBundledSkillSpector,
  writeJobDiagnostic,
} from "./run-codex-scan-worker";
import {
  calculateSecurityScanWorkerHealthSummary,
  renderSecurityScanWorkerSummaryMarkdown,
  type SecurityScanJobHealth,
} from "./security-scan-worker-summary";

const tempDirs = createTestTempDirectories("clawhub-codex-worker-test-");
const execFileAsync = promisify(execFile);
const sha256 = (content: string) => createHash("sha256").update(content).digest("hex");

it("selects the claimed bundle manifest without narrowing the artifact", async () => {
  const workspace = await tempDirs.create();
  await mkdir(join(workspace, "artifact/.claude-plugin"), { recursive: true });
  await writeFile(join(workspace, "artifact/.claude-plugin/plugin.json"), '{"name":"bundle"}');
  await writeFile(join(workspace, "artifact/openclaw.plugin.json"), "{}");
  await writeFile(join(workspace, "artifact/SKILL.md"), "# Inert companion skill");
  const job = {
    job: { targetKind: "packageRelease" },
    target: { package: { family: "bundle-plugin" } },
  } as unknown as ClaimedJob;
  await expect(resolveClawScanTarget(workspace, job)).resolves.toBe(
    "./artifact/.claude-plugin/plugin.json",
  );
});

it("does not let a nested package.json relocate a legacy bundle root", async () => {
  const workspace = await tempDirs.create();
  await mkdir(join(workspace, "artifact/.claude-plugin"), { recursive: true });
  await mkdir(join(workspace, "artifact/package"), { recursive: true });
  await writeFile(join(workspace, "artifact/.claude-plugin/plugin.json"), '{"name":"bundle"}');
  await writeFile(join(workspace, "artifact/package/package.json"), "{}");
  const job = {
    job: { targetKind: "packageRelease" },
    target: { package: { family: "bundle-plugin" }, release: { artifactKind: "legacy-zip" } },
  } as unknown as ClaimedJob;
  await expect(resolveClawScanTarget(workspace, job)).resolves.toBe(
    "./artifact/.claude-plugin/plugin.json",
  );
});

it.each([
  { family: "code-plugin", paths: [".claude-plugin/plugin.json"] },
  { family: "unknown", paths: ["openclaw.plugin.json"] },
  { family: "bundle-plugin", paths: ["SKILL.md"] },
])("fails closed for mismatched or ambiguous family $family", async ({ family, paths }) => {
  const workspace = await tempDirs.create();
  for (const path of paths) {
    await mkdir(dirname(join(workspace, "artifact", path)), { recursive: true });
    await writeFile(join(workspace, "artifact", path), "{}");
  }
  const job = {
    job: { targetKind: "packageRelease" },
    target: { package: { family } },
  } as unknown as ClaimedJob;
  await expect(resolveClawScanTarget(workspace, job)).rejects.toThrow();
});

it.each([
  {
    family: "code-plugin",
    paths: ["openclaw.plugin.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json"],
    selected: "openclaw.plugin.json",
  },
  { family: "bundle-plugin", paths: ["openclaw.plugin.json"], selected: "openclaw.plugin.json" },
  {
    family: "bundle-plugin",
    paths: [".claude-plugin/plugin.json", ".cursor-plugin/plugin.json"],
    selected: ".claude-plugin/plugin.json",
  },
  {
    family: "bundle-plugin",
    paths: [
      "openclaw.plugin.json",
      ".claude-plugin/plugin.json",
      ".codex-plugin/plugin.json",
      ".cursor-plugin/plugin.json",
    ],
    selected: ".codex-plugin/plugin.json",
  },
])("preserves already-admitted legacy $family selection", async ({ family, paths, selected }) => {
  const workspace = await tempDirs.create();
  for (const path of paths) {
    await mkdir(dirname(join(workspace, "artifact", path)), { recursive: true });
    await writeFile(join(workspace, "artifact", path), '{"name":"legacy","id":"legacy"}');
  }
  const job = {
    job: { targetKind: "packageRelease" },
    target: { package: { family } },
  } as unknown as ClaimedJob;
  await expect(resolveClawScanTarget(workspace, job)).resolves.toBe(`./artifact/${selected}`);
});

it("recognizes only a standalone Agent Plugins 1.0.0 manifest for an agent release", async () => {
  const root = await tempDirs.create();
  const dir = join(root, "artifact");
  await mkdir(dir);
  const job = {
    job: { targetKind: "packageRelease" },
    target: { package: { family: "bundle-plugin" }, release: { bundleManifestFormat: "agent" } },
  } as unknown as ClaimedJob;
  const path = join(dir, "plugin.json");
  const $schema = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
  for (const invalid of [{ name: "other" }, { $schema, name: " " }]) {
    await writeFile(path, JSON.stringify(invalid));
    await expect(resolveClawScanTarget(root, job)).rejects.toThrow("does not match");
  }
  await writeFile(path, JSON.stringify({ $schema, name: "trip-planner" }));
  await expect(resolveClawScanTarget(root, job)).resolves.toBe("./artifact/plugin.json");
  await writeFile(join(dir, "openclaw.plugin.json"), "{}");
  await expect(resolveClawScanTarget(root, job)).rejects.toThrow("does not match");
});

it("scans the admitted host manifest for new multi-host bundles", async () => {
  const workspace = await tempDirs.create();
  for (const format of ["claude", "cursor"]) {
    const directory = join(workspace, "artifact", `.${format}-plugin`);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "plugin.json"), '{"name":"demo"}');
  }
  const job = (format: string) =>
    ({
      job: { targetKind: "packageRelease" },
      target: { package: { family: "bundle-plugin" }, release: { bundleManifestFormat: format } },
    }) as unknown as ClaimedJob;
  await expect(resolveClawScanTarget(workspace, job("cursor"))).resolves.toBe(
    "./artifact/.cursor-plugin/plugin.json",
  );
  await expect(resolveClawScanTarget(workspace, job("claude"))).rejects.toThrow("does not match");
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await tempDirs.cleanup();
});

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

function skillVersionJob(jobId: string): ClaimedJob {
  const leaseField = `lease${"Token"}`;
  const baseJob = {
    _id: jobId,
    hasMaliciousSignal: false,
    source: "publish",
    targetKind: "skillVersion" as const,
    [leaseField]: "lease-fixture",
  } as ClaimedJob["job"];

  return {
    job: baseJob,
    target: {
      version: {
        vtAnalysis: {
          status: "completed",
          source: "cached-skill-version",
        },
      },
      files: [
        {
          path: "SKILL.md",
          sha256: sha256("# Skill"),
          size: 42,
          url: "data:text/plain,%23%20Skill",
        },
      ],
    },
  };
}

function claimedJob(input: {
  jobId: string;
  source: string;
  target: ClaimedJob["target"];
  targetKind: ClaimedJob["job"]["targetKind"];
  vtAnalysis?: unknown;
}): ClaimedJob {
  const leaseField = `lease${"Token"}`;
  const job = {
    _id: input.jobId,
    hasMaliciousSignal: false,
    source: input.source,
    targetKind: input.targetKind,
    [leaseField]: "lease-fixture",
  } as ClaimedJob["job"];
  return {
    job,
    target: {
      ...input.target,
      ...(input.targetKind === "packageRelease"
        ? {
            package: { family: "code-plugin", ...(input.target.package as object) },
            release: {
              ...(input.target.release ?? {}),
              vtAnalysis: input.vtAnalysis ?? null,
            },
          }
        : { version: { vtAnalysis: input.vtAnalysis ?? null } }),
    },
  };
}

function fileTarget(path: string, content: string): ClaimedJob["target"] {
  const manifest = '{"id":"fixture-plugin"}\n';
  return {
    files: [
      {
        path,
        sha256: sha256(content),
        size: Buffer.byteLength(content),
        url: `data:text/plain,${encodeURIComponent(content)}`,
      },
      ...(path === "package.json"
        ? [
            {
              path: "openclaw.plugin.json",
              sha256: sha256(manifest),
              size: Buffer.byteLength(manifest),
              url: `data:application/json,${encodeURIComponent(manifest)}`,
            },
          ]
        : []),
    ],
  };
}

async function clawPackTarget(): Promise<ClaimedJob["target"]> {
  const sourceDir = await tempDirs.create();
  const packageDir = join(sourceDir, "package");
  const archivePath = join(sourceDir, "artifact.tgz");
  await mkdir(packageDir, { recursive: true });
  await writeFile(join(packageDir, "package.json"), '{"name":"matrix-plugin","version":"1.0.0"}\n');
  await writeFile(join(packageDir, "openclaw.plugin.json"), '{"id":"matrix-plugin"}\n');
  await execFileAsync("tar", ["-czf", archivePath, "-C", sourceDir, "package"]);
  const archive = await readFile(archivePath);
  return {
    clawpackUrl: `data:application/gzip;base64,${archive.toString("base64")}`,
  };
}

async function writeFakeClawScanCommand(path: string, body: string) {
  await writeFile(path, `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`);
  await chmod(path, 0o755);
}

function writeFakeClawScanArtifact(path: string, artifactJson: string) {
  return writeFakeClawScanCommand(
    path,
    `out=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --output)
      out="$2"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done
mkdir -p "$(dirname "$out")"
cat > "$out" <<'JSON'
${artifactJson}
JSON`,
  );
}

type ClawScanVerdict = "benign" | "suspicious" | "malicious";

function completeJudgeDimensions() {
  return {
    purpose_capability: {
      status: "ok",
      detail: "purpose capability is proportional",
    },
    instruction_scope: {
      status: "ok",
      detail: "instruction scope is bounded",
    },
    install_mechanism: {
      status: "ok",
      detail: "install mechanism is expected for this artifact",
    },
    environment_proportionality: {
      status: "ok",
      detail: "environment permissions are proportional",
    },
    persistence_privilege: {
      status: "ok",
      detail: "persistence/privilege behavior is expected",
    },
  };
}

function completeJudgeResult(verdict: ClawScanVerdict) {
  return {
    verdict,
    confidence: "high",
    summary: "summary",
    dimensions: completeJudgeDimensions(),
    scan_findings_in_context: [],
    user_guidance: "guidance",
    artifact_inspection: {
      status: "completed",
      challenge: "inspection-challenge",
      required_file_sha256: "a".repeat(64),
      files_inspected: ["artifact/SKILL.md"],
    },
  };
}

function clawScanArtifactJson(options?: {
  aigRaw?: unknown;
  completedAt?: string;
  includeCompletedAt?: boolean;
  judgeResult?: Record<string, unknown>;
  configuredJudgeModel?: string;
  omitAigRaw?: boolean;
  scannerStatuses?: Partial<Record<"aig" | "clawscan-static" | "skillspector", string>>;
  verdict?: ClawScanVerdict;
}) {
  const verdict = options?.verdict ?? "benign";
  const scannerStatuses = {
    aig: "completed",
    "clawscan-static": "completed",
    skillspector: "completed",
    ...options?.scannerStatuses,
  };
  const artifact: Record<string, unknown> = {
    schemaVersion: "clawscan-run-v1",
    profile: "clawhub",
    scanners: {
      aig: {
        status: scannerStatuses.aig,
        ...(options?.omitAigRaw
          ? {}
          : {
              raw: options?.aigRaw ?? {
                $schema: "https://json.schemastore.org/sarif-2.1.0.json",
                version: "2.1.0",
                runs: [
                  {
                    tool: { driver: { name: "aig-skill-scan", version: "0.2.1" } },
                    results: [
                      {
                        ruleId: "T04",
                        level: "error",
                        message: { text: "Embedded payload" },
                        properties: { remediation: "Remove the payload." },
                      },
                    ],
                  },
                ],
              },
            }),
      },
      skillspector: {
        status: scannerStatuses.skillspector,
        raw: {
          risk_assessment: {
            score: 55,
            severity: "HIGH",
            recommendation: "DO_NOT_INSTALL",
          },
          issues: [{ id: "SDI-1", severity: "HIGH", explanation: "test finding" }],
          analysis_completeness: {
            coverage_percent: 99.1,
            futureField: [1, null, { evidence: "full" }],
          },
        },
      },
      "clawscan-static": {
        status: scannerStatuses["clawscan-static"],
        raw: {
          status: scannerStatuses["clawscan-static"] === "completed" ? "clean" : "failed",
        },
      },
    },
    judge: {
      status: "completed",
      ...(options?.configuredJudgeModel ? { configuredModel: options.configuredJudgeModel } : {}),
      promptSha256: "prompt-sha-1",
      outputSchemaSha256: "schema-sha-1",
      result: options?.judgeResult ?? completeJudgeResult(verdict),
    },
  };
  if (options?.includeCompletedAt === false) {
    return JSON.stringify(artifact);
  }
  artifact.completedAt = options?.completedAt ?? "2026-07-15T00:00:00Z";
  return JSON.stringify(artifact);
}

function endorArtifactJson() {
  return JSON.stringify({
    all_findings: [
      {
        uuid: "reachable-finding",
        spec: {
          extra_key: "GHSA-reachable",
          finding_tags: ["FINDING_TAGS_REACHABLE_FUNCTION"],
          level: "FINDING_LEVEL_HIGH",
        },
      },
    ],
  });
}

// A ClawScan stand-in that runs only after Endor finishes and proves the judge
// never receives Endor credentials or Endor evidence.
async function writeFakeClawScanAfterEndor(input: {
  artifactJson: string;
  callLog: string;
  endorDoneMarker: string;
  metadataLog?: string;
  path: string;
  skillReadyMarker?: string;
}) {
  const baseArtifactPath = `${input.path}.json`;
  await writeFile(baseArtifactPath, input.artifactJson);
  await writeFakeClawScanCommand(
    input.path,
    `test -f ${JSON.stringify(input.endorDoneMarker)}
${input.skillReadyMarker ? `test -f ${JSON.stringify(input.skillReadyMarker)}` : ""}
${input.metadataLog ? `cp metadata.json ${JSON.stringify(input.metadataLog)}` : ""}
test -z "\${ENDOR_TOKEN:-}"
test -z "\${ENDOR_API_CREDENTIALS_KEY:-}"
test -z "\${ENDOR_API_CREDENTIALS_SECRET:-}"
printf 'called\\n' >> ${JSON.stringify(input.callLog)}
out=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --config) exit 98 ;;
    --context) grep -q '"trustedOpenClawPlugin":' "$2" || exit 98; [[ "$(cat "$2")" != *endor* ]] || exit 99; shift 2 ;;
    --scanner-result) [[ "$2" != endor=* ]] || exit 99; shift 2 ;;
    --output) out="$2"; shift 2 ;;
    *) shift ;;
  esac
done
cp ${JSON.stringify(baseArtifactPath)} "$out"`,
  );
}

function pluginPackageJob(jobId: string): ClaimedJob {
  const packageJson = '{"name":"fixture-plugin","version":"1.0.0"}\n';
  const manifest = '{"id":"fixture-plugin"}\n';
  return claimedJob({
    jobId,
    source: "publish",
    targetKind: "packageRelease",
    target: {
      package: { name: "@openclaw/fixture-plugin", family: "code-plugin" },
      release: { version: "1.0.0" },
      files: [
        {
          path: "package/openclaw.plugin.json",
          sha256: sha256(manifest),
          size: Buffer.byteLength(manifest),
          url: `data:application/json,${encodeURIComponent(manifest)}`,
        },
        {
          path: "package/package.json",
          sha256: sha256(packageJson),
          size: Buffer.byteLength(packageJson),
          url: `data:application/json,${encodeURIComponent(packageJson)}`,
        },
      ],
    },
  });
}

function pluginPackageJobWithBundledSkill(jobId: string): ClaimedJob {
  const job = pluginPackageJob(jobId);
  const skill = "# Bundled skill\n";
  return {
    ...job,
    target: {
      ...job.target,
      files: [
        ...(job.target.files ?? []),
        {
          path: "package/skills/example/SKILL.md",
          sha256: sha256(skill),
          size: Buffer.byteLength(skill),
          url: `data:text/plain,${encodeURIComponent(skill)}`,
        },
      ],
      release: {
        ...job.target.release,
        pluginManifestSummary: { bundledSkills: [{ rootPath: "skills/example" }] },
      },
    },
  };
}

// Fake `docker run` for the Endor container. The done marker appears once the
// scan exits or a failed container is force-removed.
function fakeEndorDockerBody(input: {
  endorDoneMarker: string;
  exitCode: number;
  onRun?: string;
  stdout: string;
}) {
  return `case "$1" in
  run)
    printf '%s\\n' "$@" > ${JSON.stringify(join(dirname(input.endorDoneMarker), "endor-run-args"))}
    ${input.onRun ?? ""}
    cat <<'JSON'
${input.stdout}
JSON
    touch ${JSON.stringify(input.endorDoneMarker)}
    exit ${input.exitCode}
    ;;
  rm) touch ${JSON.stringify(input.endorDoneMarker)} ;;
  *) exit 99 ;;
esac`;
}

async function configureEndorFakeCommands(input: {
  clawScan: string;
  dockerBody: string;
  skillSpectorBody?: string;
  workspace: string;
}) {
  vi.stubEnv("CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND", input.clawScan);
  vi.stubEnv("CODEX_SECURITY_SCAN_ENDOR_ENABLED", "1");
  vi.stubEnv("CODEX_SECURITY_SCAN_ENDOR_IMAGE", "clawscan-endor:test");
  vi.stubEnv("ENDOR_NAMESPACE", "fixture-namespace");
  vi.stubEnv("ENDOR_TOKEN", "fixture-token");
  const binDirectory = join(input.workspace, "fake-docker-bin");
  await mkdir(binDirectory, { recursive: true });
  await writeFakeClawScanCommand(join(binDirectory, "docker"), input.dockerBody);
  if (input.skillSpectorBody) {
    await writeFakeClawScanCommand(join(binDirectory, "skillspector"), input.skillSpectorBody);
  }
  vi.stubEnv("PATH", `${binDirectory}:${process.env.PATH}`);
}

describe("run-codex-scan-worker clawscan authority", () => {
  it.each([false, true])(
    "stops and preserves the MCP workspace after cleanup failure (backend unavailable: %s)",
    async (backendUnavailable) => {
      vi.stubEnv("CODEX_SECURITY_SCAN_ENDOR_ENABLED", "0");
      vi.spyOn(pluginRuntime, "usesWholePluginScanForTarget").mockResolvedValue(true);
      vi.spyOn(pluginRuntime, "qualifiedPluginCommand").mockResolvedValue("/qualified/clawscan");
      let preserved: string | undefined;
      vi.spyOn(dockerCleanup, "withClawScanDockerCleanup").mockImplementation(async (input) => {
        preserved = input.workspace;
        throw new dockerCleanup.ClawScanContainerCleanupError(
          "ClawScan Docker cleanup unconfirmed",
        );
      });
      const client = {
        action: vi.fn(async (..._args: unknown[]) => {
          if (backendUnavailable) throw new Error("backend transport unavailable");
          return { retry: true };
        }),
      };
      await expect(
        processJob(client, "fixture", pluginPackageJob("securityScanJobs:owned-mcp"), undefined),
      ).resolves.toMatchObject({
        completed: false,
        workerMustStop: true,
        hardFailed: true,
        retryableFailed: false,
      });
      expect(preserved).toBeTruthy();
      tempDirs.track(preserved!);
      expect(
        await readFile(join(preserved!, "artifact/package/openclaw.plugin.json"), "utf8"),
      ).toContain("fixture-plugin");
      expect(client.action).toHaveBeenCalledTimes(1);
      expect(client.action.mock.calls[0]?.[1]).toHaveProperty("error");
    },
  );

  it("completes automatic Endor-only work without launching ClawScan or bundled scanners", async () => {
    vi.stubEnv("CODEX_SECURITY_SCAN_ENDOR_ENABLED", "0");
    vi.stubEnv("CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND", "/missing/must-not-launch-clawscan");
    const job: ClaimedJob = {
      job: {
        _id: "securityScanJobs:report-only",
        targetKind: "packageRelease",
        source: "publish",
        leaseToken: "fixture-lease",
        hasMaliciousSignal: false,
        scanMode: "endor-report-only",
      },
      target: {
        ...fileTarget("package.json", '{"name":"fixture","version":"1.0.0"}'),
        package: { name: "fixture", family: "code-plugin" },
        release: { artifactKind: "legacy-zip" },
      },
    };
    const client = { action: vi.fn(async (..._args: unknown[]) => ({})) };
    const health = vi.fn();
    await expect(
      processJob(client, "fixture-token", job, undefined, health),
    ).resolves.toMatchObject({ completed: true });
    expect(client.action).toHaveBeenCalledTimes(1);
    expect(client.action.mock.calls[0]?.[1]).toMatchObject({
      endorAnalysis: { status: "skipped" },
    });
    expect(client.action.mock.calls[0]?.[1]).not.toHaveProperty("llmAnalysis");
    expect(client.action.mock.calls[0]?.[1]).not.toHaveProperty("aigAnalysis");
    expect(client.action.mock.calls[0]?.[1]).not.toHaveProperty("skillSpectorAnalysis");
    expect(health).toHaveBeenCalledWith(
      expect.objectContaining({
        exposure: expect.objectContaining({ scanExecution: "not_started", judgeInvocations: 0 }),
      }),
    );
  });

  it("saves a failed Endor-only scan on the release instead of failing the job", async () => {
    const workspace = await tempDirs.create();
    await configureEndorFakeCommands({
      clawScan: "/missing/must-not-launch-clawscan",
      dockerBody: fakeEndorDockerBody({
        endorDoneMarker: join(workspace, "endor-done"),
        exitCode: 1,
        stdout: "",
      }),
      workspace,
    });
    const job = pluginPackageJob("securityScanJobs:report-only-failed");
    job.job.scanMode = "endor-report-only";
    job.target.package = { name: "@community/fixture-plugin", family: "code-plugin" };
    const client = { action: vi.fn(async (..._args: unknown[]) => ({})) };

    await expect(processJob(client, "worker-auth", job, undefined)).resolves.toEqual({
      completed: true,
      hardFailed: false,
      retryableFailed: false,
    });
    expect(client.action).toHaveBeenCalledTimes(1);
    expect(client.action.mock.calls[0]?.[1]).toMatchObject({
      endorAnalysis: {
        status: "failed",
        reason: "Endor analysis failed. Request a rescan to try again.",
      },
    });
    expect(client.action.mock.calls[0]?.[1]).not.toHaveProperty("error");
  });

  it("keeps scan eligibility unknown when artifact preparation fails before any judge call", async () => {
    const job = skillVersionJob("securityScanJobs:input-unproven");
    job.target.files![0]!.sha256 = "0".repeat(64);
    const client = { action: vi.fn(async (..._args: unknown[]) => ({ retry: false })) };
    const onHealth = vi.fn();
    await expect(
      processJob(client, "worker-auth", job, undefined, onHealth),
    ).resolves.toMatchObject({ completed: false });
    expect(onHealth).toHaveBeenCalledWith(
      expect.objectContaining({
        exposure: {
          scanExecution: "not_started",
          eligibleScanAttempt: null,
          judgeInvocations: 0,
          judgeOperationalFailures: 0,
          recoveredReceiptRetries: 0,
        },
      }),
    );
  });

  it.each([
    ["repeated failure", 2, 2, false],
    ["single failure", 1, 1, false],
    ["legacy metadata", null, null, true],
    ["malformed attempts", null, null, true],
    ["unknown attempt status", null, null, true],
    ["invalid duration", null, null, true],
    ["inconsistent result", null, null, true],
    ["retry never started", null, null, false],
    ["nonreceipt retry", null, null, true],
    ["invalid verdict", 1, 0, false],
    ["missing artifact", null, null, false],
    ["progress artifact", null, null, false],
  ] as const)(
    "reports %s without inventing exposure or a verdict",
    async (scenario, invocations, failures, accepted) => {
      const workspace = await tempDirs.create();
      const artifact = JSON.parse(clawScanArtifactJson());
      const receiptError = "Judge did not provide the required artifact inspection receipt.";
      const first = {
        status: "failed",
        error: receiptError,
        result: null,
        durationMs: 100,
        challenge: "a".repeat(64),
        requiredFile: "artifact/SKILL.md",
        requiredFileSha256: "c".repeat(64),
      };
      const last = {
        ...first,
        status: "completed",
        error: "",
        challenge: "b".repeat(64),
        result: artifact.judge.result,
      };
      artifact.judge.error = "";
      artifact.judge.attempts = [first, last];
      if (
        scenario === "repeated failure" ||
        scenario === "single failure" ||
        scenario === "retry never started"
      ) {
        artifact.judge.status = "failed";
        artifact.judge.error = receiptError;
        artifact.judge.result = null;
        artifact.judge.attempts =
          scenario === "single failure"
            ? [first]
            : [first, { ...last, status: "failed", error: receiptError, result: null }];
      }
      if (scenario === "legacy metadata") {
        delete artifact.judge.attempts;
        artifact.judge.invocations = 0;
      }
      if (scenario === "malformed attempts") artifact.judge.attempts = { count: 0 };
      if (scenario === "unknown attempt status") last.status = "green";
      if (scenario === "invalid duration") last.durationMs = -1;
      if (scenario === "inconsistent result") last.result = { verdict: "suspicious" };
      if (scenario === "retry never started")
        artifact.judge.attempts[1] = {
          status: "failed",
          error: "Judge retry could not start: private-error-body",
          durationMs: 0,
          result: null,
        };
      if (scenario === "nonreceipt retry")
        first.error = "Judge command produced invalid JSON: private-error-body";
      if (scenario === "invalid verdict") {
        artifact.judge.result = { verdict: "benign" };
        artifact.judge.attempts = [{ ...last, result: artifact.judge.result }];
      }
      const command = join(workspace, "fake-clawscan");
      const raw =
        scenario === "progress artifact"
          ? '{"schemaVersion":"clawscan-progress-v1","event":"phase_end","phase":"judge"}'
          : JSON.stringify(artifact);
      await writeFakeClawScanCommand(
        command,
        scenario === "missing artifact"
          ? 'echo "[clawscan-progress] judge completed" >&2'
          : `while [[ "$1" != --output ]]; do shift; done\ncat > "$2" <<'JSON'\n${raw}\nJSON\nexit ${scenario === "repeated failure" ? 1 : 0}`,
      );
      vi.stubEnv("CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND", command);
      const diagnostic: ClawScanCommandDiagnostic = {};
      const verdictAccepted = await runClawScan(
        skillVersionJob("securityScanJobs:exposure"),
        workspace,
        (next) => Object.assign(diagnostic, next),
      ).then(
        () => true,
        () => false,
      );
      expect(verdictAccepted).toBe(accepted);
      expect(diagnostic.exposure).toEqual({
        scanExecution: "started",
        eligibleScanAttempt:
          scenario === "missing artifact" || scenario === "progress artifact" ? null : true,
        judgeInvocations: invocations,
        judgeOperationalFailures: failures,
        recoveredReceiptRetries: invocations === null ? null : 0,
      });
      expect(JSON.stringify(diagnostic.exposure)).not.toContain("private-error-body");
      const summary = calculateSecurityScanWorkerHealthSummary({
        durationMs: 1000,
        outcomes: [
          {
            completed: verdictAccepted,
            durationMs: 100,
            judgeStageFailed: !accepted,
            scannerStageFailed: false,
            timedOut: false,
            exposure: diagnostic.exposure,
          },
        ],
        pool: {
          totalClaimed: 1,
          totalClaimFailures: 0,
          totalCompleted: Number(accepted),
          totalFailed: Number(!accepted),
          totalRetryableFailed: 0,
        },
        workerId: "fixture",
      });
      expect(summary.clawscan.exposure.unknownJudgeRuns).toBe(invocations === null ? 1 : 0);
      expect(summary.clawscan.exposure.judgeOperationalFailures).toBe(failures ?? 0);
    },
  );

  it("retains a failed receipt invocation after a successful second receipt through worker summaries", async () => {
    const workspace = await tempDirs.create();
    const diagnostics = await tempDirs.create();
    const artifact = JSON.parse(clawScanArtifactJson({ verdict: "malicious" }));
    artifact.judge.result.artifact_inspection.challenge = "b".repeat(64);
    artifact.judge.result.artifact_inspection.required_file_sha256 = "c".repeat(64);
    const receiptAttempt = (status: string, challenge: string, error: string, result: unknown) => ({
      status,
      challenge: challenge.repeat(64),
      requiredFile: "artifact/SKILL.md",
      requiredFileSha256: "c".repeat(64),
      durationMs: 100,
      error,
      result,
    });
    artifact.judge.error = "";
    artifact.judge.attempts = [
      receiptAttempt(
        "failed",
        "a",
        "Judge did not provide the required artifact inspection receipt.",
        { private: "unpublished-body" },
      ),
      receiptAttempt("completed", "b", "", artifact.judge.result),
    ];
    const command = join(workspace, "fake-clawscan");
    await writeFakeClawScanCommand(
      command,
      `while [[ "$1" != --output ]]; do shift; done\ncat > "$2" <<'JSON'\n${JSON.stringify(artifact)}\nJSON`,
    );
    vi.stubEnv("CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND", command);
    const outcomes: SecurityScanJobHealth[] = [];
    const client = { action: vi.fn(async (..._args: unknown[]) => ({})) };
    await expect(
      processJob(
        client,
        "worker-auth",
        skillVersionJob("securityScanJobs:receipt-retry"),
        diagnostics,
        (health) => outcomes.push(health),
      ),
    ).resolves.toMatchObject({ completed: true });
    const expectedExposure = {
      eligibleScanAttempt: true,
      scanExecution: "started",
      judgeInvocations: 2,
      judgeOperationalFailures: 1,
      recoveredReceiptRetries: 1,
    };
    expect(outcomes[0]).toMatchObject({
      exposure: expectedExposure,
      verdict: "malicious",
      judgeStageFailed: false,
    });
    const diagnostic = JSON.parse(
      await readFile(
        join(diagnostics, "securityScanJobs_receipt-retry", "diagnostic.json"),
        "utf8",
      ),
    );
    expect(diagnostic.clawscanResult.exposure).toEqual(expectedExposure);
    const summary = calculateSecurityScanWorkerHealthSummary({
      durationMs: 1000,
      outcomes,
      pool: {
        totalClaimed: 1,
        totalClaimFailures: 0,
        totalCompleted: 1,
        totalFailed: 0,
        totalRetryableFailed: 0,
      },
      workerId: "fixture",
    });
    expect(summary.clawscan).toMatchObject({
      completed: 1,
      judgeStageFailures: 0,
      exposure: {
        judgeInvocations: 2,
        judgeOperationalFailures: 1,
        recoveredReceiptRetries: 1,
        unknownJudgeRuns: 0,
      },
    });
    expect(renderSecurityScanWorkerSummaryMarkdown(summary)).toContain(
      "| Judge operationally failed invocations (known) | 1 |",
    );
    expect(JSON.stringify(summary)).not.toContain("unpublished-body");
    expect(client.action.mock.calls[0]?.[1]).not.toHaveProperty("exposure");
  });
  it("drops non-finite and invalid A.I.G SARIF line numbers", () => {
    const analysis = normalizeAigAnalysis(
      '{"version":"2.1.0","runs":[{"tool":{"driver":{"name":"aig-skill-scan","version":"0.2.1"}},"results":[{"ruleId":"T04","message":{"text":"Finding"},"locations":[{"physicalLocation":{"region":{"startLine":1e400,"endLine":-1}}}]}]}]}',
      123,
    );

    expect(analysis.findings).toEqual([
      expect.not.objectContaining({ startLine: expect.anything(), endLine: expect.anything() }),
    ]);
  });

  it("rejects malformed A.I.G SARIF results explicitly", () => {
    expect(
      normalizeAigAnalysis(
        '{"version":"2.1.0","runs":[{"tool":{"driver":{"name":"aig-skill-scan","version":"0.2.1"}},"results":[null]}]}',
        123,
      ),
    ).toEqual({
      status: "error",
      issueCount: 0,
      findings: [],
      error: "A.I.G SARIF output contained a malformed result.",
      checkedAt: 123,
    });
  });

  it.each([false, true])(
    "passes default/overridden scanner settings to the real subprocess (override=%s)",
    async (overrides) => {
      const workspace = await tempDirs.create();
      await mkdir(join(workspace, "artifact"), { recursive: true });
      await writeFile(join(workspace, "artifact", "SKILL.md"), "# Safe skill\n");
      const fakeClawScan = join(workspace, "fake-clawscan");
      const environmentLog = join(workspace, "clawscan-environment.log");
      await writeFakeClawScanCommand(
        fakeClawScan,
        `test "$SKILLSPECTOR_TP4_MAX_BATCHES/$SKILLSPECTOR_TP4_BOUNDED_APPLICABILITY/$SKILLSPECTOR_MAX_WORKFLOW_SECONDS" = "64/1/600" || exit 73
printf '%s\\n' "\${DEFAULT_BASE_URL-}" "\${OPENAI_BASE_URL-}" "\${OPENAI_API_KEY-}" "\${SECURITY_SCAN_WORKER_TOKEN-}" "\${DEFAULT_MODEL-}" "\${REASONING_EFFORT-}" "\${SKILLSPECTOR_MODEL-}" "\${SKILLSPECTOR_REASONING_EFFORT-}" "\${AIG_SERVICE_TIER-}" "\${SKILLSPECTOR_SERVICE_TIER-}" "\${ENDOR_TOKEN-}" "\${ENDOR_API_CREDENTIALS_KEY-}" "\${ENDOR_API_CREDENTIALS_SECRET-}" > ${JSON.stringify(environmentLog)}
out=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --output)
      out="$2"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done
cat > "$out" <<'JSON'
${clawScanArtifactJson({ verdict: "benign" })}
JSON`,
      );

      vi.stubEnv("CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND", fakeClawScan);
      vi.stubEnv("CODEX_SECURITY_SCAN_CLAWSCAN_SANDBOX", "off");
      vi.stubEnv("DEFAULT_BASE_URL", "https://api.openai.com/v1");
      vi.stubEnv("OPENAI_BASE_URL", "https://unapproved.example.invalid/v1");
      vi.stubEnv("OPENAI_API_KEY", "mock-provider-key");
      vi.stubEnv("SECURITY_SCAN_WORKER_TOKEN", "mock-worker-token");
      vi.stubEnv("DEFAULT_MODEL", overrides ? "aig-override" : undefined);
      vi.stubEnv("REASONING_EFFORT", overrides ? "high" : undefined);
      vi.stubEnv("SKILLSPECTOR_MODEL", overrides ? "skillspector-override" : undefined);
      vi.stubEnv("SKILLSPECTOR_REASONING_EFFORT", overrides ? "low" : undefined);
      vi.stubEnv("AIG_SERVICE_TIER", overrides ? "flex" : undefined);
      vi.stubEnv("SKILLSPECTOR_SERVICE_TIER", overrides ? "priority" : undefined);
      vi.stubEnv("ENDOR_TOKEN", "mock-endor-token");
      vi.stubEnv("ENDOR_API_CREDENTIALS_KEY", "mock-endor-key");
      vi.stubEnv("ENDOR_API_CREDENTIALS_SECRET", "mock-endor-secret");

      const onDiagnostic = vi.fn();
      await runClawScan(
        skillVersionJob("securityScanJobs:restricted-environment"),
        workspace,
        onDiagnostic,
      );

      expect(onDiagnostic).toHaveBeenCalledWith(
        expect.objectContaining({
          args: expect.arrayContaining(["--sandbox", "off"]),
        }),
      );

      expect((await readFile(environmentLog, "utf8")).split("\n")).toEqual([
        "https://api.openai.com/v1",
        "",
        "mock-provider-key",
        "",
        overrides ? "aig-override" : "gpt-6.1-sol",
        overrides ? "high" : "medium",
        overrides ? "skillspector-override" : "gpt-6.1-sol",
        overrides ? "low" : "medium",
        overrides ? "flex" : "",
        overrides ? "priority" : "",
        "",
        "",
        "",
        "",
      ]);
    },
  );

  it.each([
    {
      name: "zero roots",
      roots: [],
      expected: [],
    },
    {
      name: "one root",
      roots: ["skills/alpha"],
      expected: [{ rootPath: "skills/alpha", scanPath: "artifact/package/skills/alpha" }],
    },
    {
      name: "multiple roots in deterministic order",
      roots: ["skills/zeta/", "./skills/alpha", "skills/zeta"],
      expected: [
        { rootPath: "skills/alpha", scanPath: "artifact/package/skills/alpha" },
        { rootPath: "skills/zeta", scanPath: "artifact/package/skills/zeta" },
      ],
    },
    {
      name: "traversal roots rejected",
      roots: ["../outside", "skills/../../outside", "/absolute", ".", "skills/safe"],
      expected: [{ rootPath: "skills/safe", scanPath: "artifact/package/skills/safe" }],
    },
  ])("selects $name only from the package manifest", async ({ name, roots, expected }) => {
    const workspace = await tempDirs.create();
    await mkdir(join(workspace, "artifact", "package"), { recursive: true });
    await writeFile(join(workspace, "artifact", "package", "package.json"), "{}\n");
    const job = claimedJob({
      jobId: `securityScanJobs:${name.replaceAll(" ", "-")}`,
      source: "publish",
      targetKind: "packageRelease",
      target: {
        release: {
          pluginManifestSummary: {
            bundledSkills: roots.map((rootPath) => ({ rootPath })),
          },
        },
      },
    });

    await expect(resolveBundledSkillSpectorScanInputs(workspace, job)).resolves.toEqual(expected);
  });

  it("produces an explicit result when a package has no bundled skills", () => {
    expect(aggregateSkillSpectorAnalyses([])).toEqual({
      applicable: false,
      status: "clean",
      risk_assessment: {
        score: 0,
        severity: "NONE",
        recommendation: "NOT_APPLICABLE",
      },
      issue_count: 0,
      filtered_findings: [],
      metadata: { skillspector_version: "skillspector" },
      summary: "Package declares no bundled skills; SkillSpector was not applicable.",
    });
  });

  it("aggregates bundled SkillSpector reports deterministically", () => {
    const analyses = [
      {
        status: "clean",
        score: 5,
        severity: "LOW",
        recommendation: "ALLOW",
        issueCount: 0,
        issues: [],
        scannerVersion: "2.0.0",
        summary: "alpha clean",
        checkedAt: 20,
      },
      {
        status: "suspicious",
        score: 80,
        severity: "HIGH",
        recommendation: "REVIEW",
        issueCount: 1,
        issues: [
          {
            issueId: "SDI-2",
            severity: "HIGH",
            explanation: "review beta",
          },
        ],
        scannerVersion: "1.0.0",
        summary: "beta suspicious",
        checkedAt: 10,
      },
    ];

    expect(aggregateSkillSpectorAnalyses(analyses)).toEqual(
      aggregateSkillSpectorAnalyses([...analyses].reverse()),
    );
    expect(aggregateSkillSpectorAnalyses(analyses)).toMatchObject({
      applicable: true,
      status: "suspicious",
      risk_assessment: {
        score: 80,
        severity: "HIGH",
        recommendation: "ALLOW; REVIEW",
      },
      issue_count: 1,
      metadata: { skillspector_version: "1.0.0, 2.0.0" },
      summary: "Scanned 2 bundled skills. alpha clean beta suspicious",
    });
  });

  it.each([0, 1])(
    "retains original partial bundled reports for adjudication on exit %s without findings",
    async (exitCode) => {
      const workspace = await tempDirs.create();
      const partial = { ...structuredClone(partialReport), issues: [] };
      const complete = structuredClone(completeReport);
      const command = join(workspace, "skillspector");
      await writeFakeClawScanCommand(
        command,
        `target="$2"
while [[ "$1" != --output ]]; do shift; done
case "$target" in
  *alpha) printf '%s' '${JSON.stringify(partial)}' > "$2"; exit ${exitCode} ;;
  *) printf '%s' '${JSON.stringify(complete)}' > "$2" ;;
esac`,
      );
      vi.stubEnv("PATH", `${workspace}:${process.env.PATH ?? ""}`);
      const onDiagnostic = vi.fn();
      const result = await runBundledSkillSpector(
        workspace,
        [
          { rootPath: "skills/alpha", scanPath: "artifact/skills/alpha" },
          { rootPath: "skills/beta", scanPath: "artifact/skills/beta" },
        ],
        onDiagnostic,
      );
      expect(result).toMatchObject({
        status: "suspicious",
        analysis_completeness: { status: "partial", is_complete: false },
        bundled_reports: [
          { rootPath: "skills/alpha", report: partial },
          { rootPath: "skills/beta", report: complete },
        ],
      });
      expect(onDiagnostic).not.toHaveBeenCalled();
    },
  );

  it("retains partial bundled reports in declared-root order when roots finish out of order", async () => {
    const workspace = await tempDirs.create();
    const partial = { ...structuredClone(partialReport), issues: [] };
    const complete = structuredClone(completeReport);
    // Two roots run together; the first declared root cannot finish until the
    // second has, so completion order is the reverse of declared order.
    await writeFakeClawScanCommand(
      join(workspace, "skillspector"),
      `target="$2"
while [[ "$1" != --output ]]; do shift; done
case "$target" in
  *alpha)
    while [[ ! -e beta-completed ]]; do sleep 0.02; done
    printf '%s' '${JSON.stringify(partial)}' > "$2" ;;
  *)
    printf '%s' '${JSON.stringify(complete)}' > "$2"
    touch beta-completed ;;
esac`,
    );
    vi.stubEnv("PATH", `${workspace}:${process.env.PATH ?? ""}`);
    vi.stubEnv("CODEX_SECURITY_SCAN_CLAWSCAN_TIMEOUT_MS", "5000");
    const result = await runBundledSkillSpector(
      workspace,
      [
        { rootPath: "skills/alpha", scanPath: "artifact/skills/alpha" },
        { rootPath: "skills/beta", scanPath: "artifact/skills/beta" },
      ],
      vi.fn(),
    );
    expect(result.bundled_reports).toEqual([
      { rootPath: "skills/alpha", report: partial },
      { rootPath: "skills/beta", report: complete },
    ]);
  });

  it.each(["no-partial", "partial"])(
    "requires explicit complete-child controls only in a partial bundle (%s)",
    async (mode) => {
      const workspace = await tempDirs.create();
      const command = join(workspace, "skillspector");
      const alpha = mode === "partial" ? partialReport : { status: "clean", issues: [] };
      await writeFakeClawScanCommand(
        command,
        `target="$2"
while [[ "$1" != --output ]]; do shift; done
case "$target" in
  *alpha) printf '%s' '${JSON.stringify(alpha)}' > "$2" ;;
  *) printf '%s' '{"status":"clean","issues":[]}' > "$2" ;;
esac`,
      );
      vi.stubEnv("PATH", `${workspace}:${process.env.PATH ?? ""}`);
      const result = runBundledSkillSpector(
        workspace,
        [
          { rootPath: "skills/alpha", scanPath: "artifact/skills/alpha" },
          { rootPath: "skills/beta", scanPath: "artifact/skills/beta" },
        ],
        vi.fn(),
      );
      if (mode === "partial") await expect(result).rejects.toThrow();
      else await expect(result).resolves.toMatchObject({ status: "clean" });
    },
  );

  it.each(["crashed", "malformed", "duplicate-keys", "unsuccessful"])(
    "rejects %s bundled evidence before the judge",
    async (mode) => {
      const workspace = await tempDirs.create();
      let raw = JSON.stringify(partialReport);
      if (mode === "malformed") raw = "[]";
      if (mode === "duplicate-keys")
        raw = raw.replace(
          '"execution_successful":true',
          '"execution_successful":false,"execution_successful":true',
        );
      if (mode === "unsuccessful")
        raw = JSON.stringify({ ...partialReport, execution_successful: false });
      await writeFakeClawScanCommand(
        join(workspace, "skillspector"),
        `while [[ "$1" != --output ]]; do shift; done
printf '%s' '${raw}' > "$2"
exit ${mode === "crashed" ? 2 : 0}`,
      );
      vi.stubEnv("PATH", `${workspace}:${process.env.PATH ?? ""}`);
      await expect(
        runBundledSkillSpector(
          workspace,
          [{ rootPath: "skills/alpha", scanPath: "artifact/skills/alpha" }],
          vi.fn(),
        ),
      ).rejects.toThrow();
    },
  );

  it.each([0, 1])(
    "never passes a package root to SkillSpector (findings exit %s)",
    async (exitCode) => {
      const workspace = await tempDirs.create();
      const packageRoot = join(workspace, "artifact", "package");
      await mkdir(join(packageRoot, "skills", "alpha"), { recursive: true });
      await mkdir(join(packageRoot, "skills", "beta"), { recursive: true });
      await writeFile(join(packageRoot, "package.json"), "{}\n");
      await writeFile(join(packageRoot, "openclaw.plugin.json"), '{"id":"demo-plugin"}\n');
      await writeFile(join(packageRoot, "SKILL.md"), "# Bundled skill\n");
      await writeFile(join(packageRoot, "skills", "alpha", "SKILL.md"), "# alpha\n");
      await writeFile(join(packageRoot, "skills", "beta", "SKILL.md"), "# beta\n");

      const fakeSkillSpector = join(workspace, "skillspector");
      const skillSpectorTargets = join(workspace, "skillspector-targets.log");
      await writeFakeClawScanCommand(
        fakeSkillSpector,
        `target="$2"
test "\${SKILLSPECTOR_MODEL-}" = "gpt-6-luna"
test "\${SKILLSPECTOR_REASONING_EFFORT-}" = "high"
printf '%s\\n' "$target" >> ${JSON.stringify(skillSpectorTargets)}
out=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --output)
      out="$2"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done
cat > "$out" <<JSON
{"status":"suspicious","risk_score":25,"risk_severity":"MEDIUM","risk_recommendation":"REVIEW","issue_count":1,"issues":[{"id":"same-name","severity":"MEDIUM","file":"SKILL.md","explanation":"review"}],"scanner_version":"test","summary":"$(basename "$target") suspicious"}
JSON
exit ${exitCode}`,
      );

      const fakeClawScan = join(workspace, "fake-clawscan");
      const copiedFixture = join(workspace, "skillspector-fixture.json");
      await writeFakeClawScanCommand(
        fakeClawScan,
        `test "$1" = "./artifact/package/openclaw.plugin.json"
out=""
fixture=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --output)
      out="$2"
      shift 2
      ;;
    --scanner-result)
      fixture="\${2#skillspector=}"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done
cp "$fixture" ${JSON.stringify(copiedFixture)}
cat > "$out" <<'JSON'
${clawScanArtifactJson()}
JSON`,
      );

      const previousClawScan = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
      const previousPath = process.env.PATH;
      process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = fakeClawScan;
      process.env.PATH = `${workspace}:${previousPath ?? ""}`;
      vi.stubEnv("SKILLSPECTOR_MODEL", "gpt-6-luna");
      vi.stubEnv("SKILLSPECTOR_REASONING_EFFORT", "high");
      try {
        const job = claimedJob({
          jobId: "securityScanJobs:bundled-roots-only",
          source: "publish",
          targetKind: "packageRelease",
          target: {
            release: {
              pluginManifestSummary: {
                bundledSkills: [{ rootPath: "skills/beta" }, { rootPath: "skills/alpha" }],
              },
            },
          },
        });

        const onDiagnostic = vi.fn<(next: Partial<ClawScanCommandDiagnostic>) => void>();
        await runClawScan(job, workspace, onDiagnostic);
        expect(onDiagnostic.mock.calls.some(([next]) => next.bundledSkillSpector?.failed)).toBe(
          false,
        );

        expect((await readFile(skillSpectorTargets, "utf8")).trim().split("\n").sort()).toEqual([
          "artifact/package/skills/alpha",
          "artifact/package/skills/beta",
        ]);
        expect(JSON.parse(await readFile(copiedFixture, "utf8"))).toMatchObject({
          applicable: true,
          status: "suspicious",
          issue_count: 2,
          filtered_findings: [{ file: "skills/alpha/SKILL.md" }, { file: "skills/beta/SKILL.md" }],
          summary: "Scanned 2 bundled skills. alpha suspicious beta suspicious",
        });
      } finally {
        if (previousClawScan === undefined) delete process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
        else process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = previousClawScan;
        if (previousPath === undefined) {
          delete process.env.PATH;
        } else {
          process.env.PATH = previousPath;
        }
      }
    },
  );

  it("uses ClawScan as the only skillVersion scan implementation", async () => {
    const workspace = await tempDirs.create();
    const fakeClawScan = join(workspace, "fake-clawscan");
    const clawscanMarker = join(workspace, "clawscan-called.log");
    await writeFakeClawScanCommand(
      fakeClawScan,
      `echo "called" > ${JSON.stringify(clawscanMarker)}
out=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --output)
      out="$2"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done
mkdir -p "$(dirname "$out")"
cat > "$out" <<'JSON'
${clawScanArtifactJson({ verdict: "benign" })}
JSON`,
    );

    const previousCommand = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
    process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = fakeClawScan;
    try {
      const client = {
        action: vi.fn(async (..._args: unknown[]) => ({})),
      };
      const result = await processJob(
        client,
        "worker-auth",
        skillVersionJob("securityScanJobs:clawscan-only"),
        undefined,
      );

      expect(result).toEqual({
        completed: true,
        hardFailed: false,
        retryableFailed: false,
      });
      expect(await readFile(clawscanMarker, "utf8")).toContain("called");
      expect(client.action.mock.calls[0]?.[1]).toMatchObject({
        llmAnalysis: { status: "clean", verdict: "benign" },
      });
    } finally {
      if (previousCommand === undefined) delete process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
      else process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = previousCommand;
    }
  });

  it.each([
    { verdict: "benign", expectedStatus: "clean", reportsSupported: true },
    { verdict: "suspicious", expectedStatus: "suspicious", reportsSupported: true },
    { verdict: "malicious", expectedStatus: "malicious", reportsSupported: true },
    { verdict: "benign", expectedStatus: "clean", reportsSupported: false },
  ] satisfies Array<{
    expectedStatus: string;
    verdict: ClawScanVerdict;
    reportsSupported: boolean;
  }>)(
    "persists %s ClawScan verdicts through the existing completion shape",
    async ({ verdict, expectedStatus, reportsSupported }) => {
      const workspace = await tempDirs.create();
      const fakeClawScan = join(workspace, "fake-clawscan");
      const argsLog = join(workspace, "clawscan-args.log");
      const artifactJson = clawScanArtifactJson({
        verdict,
        configuredJudgeModel: "gpt-6.1-sol",
      });
      await writeFakeClawScanCommand(
        fakeClawScan,
        `if [[ -n "\${VIRUSTOTAL_API_KEY:-}" ]]; then
  echo "VirusTotal key leaked into ClawScan" >&2
  exit 86
fi
printf '%s\n' "$@" > ${JSON.stringify(argsLog)}
out=""
	while [[ $# -gt 0 ]]; do
	  case "$1" in
	    --output)
      out="$2"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done
mkdir -p "$(dirname "$out")"
cat > "$out" <<'JSON'
${artifactJson}
JSON`,
      );

      const previousCommand = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
      const previousVirusTotalKey = process.env.VIRUSTOTAL_API_KEY;
      process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = fakeClawScan;
      process.env.VIRUSTOTAL_API_KEY = "vt-fixture-that-must-not-reach-clawscan";
      const uploads: unknown[] = [];
      const fetchOriginal = globalThis.fetch;
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
        if (url !== "https://storage.example/report-upload") return fetchOriginal(url, init);
        expect(init?.method).toBe("POST");
        uploads.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ storageId: "storage:scanner-report" }));
      });
      try {
        const client = {
          action: vi.fn(async (..._args: unknown[]) => ({})),
        };
        const result = await processJob(
          client,
          "worker-auth",
          {
            ...skillVersionJob(`securityScanJobs:${verdict}`),
            ...(reportsSupported
              ? { scannerReportsUploadUrl: "https://storage.example/report-upload" }
              : {}),
          },
          undefined,
        );

        expect(result).toEqual({
          completed: true,
          hardFailed: false,
          retryableFailed: false,
        });
        expect(client.action).toHaveBeenCalledTimes(1);
        expect(client.action.mock.calls[0]?.[1]).toMatchObject({
          llmAnalysis: {
            status: expectedStatus,
            verdict,
          },
          aigAnalysis: {
            issueCount: 1,
            scannerVersion: "0.2.1",
            status: "suspicious",
          },
          skillSpectorAnalysis: {
            issueCount: 1,
            status: "suspicious",
          },
        });
        const payload = client.action.mock.calls[0]?.[1] as
          | { llmAnalysis?: { model?: string }; scannerReportsStorageId?: string }
          | undefined;
        expect(payload?.llmAnalysis?.model).toBe("gpt-6.1-sol");
        if (reportsSupported) {
          expect(payload?.scannerReportsStorageId).toBe("storage:scanner-report");
          const original = JSON.parse(artifactJson);
          expect(uploads).toEqual([
            {
              checkedAt: Date.parse(JSON.parse(artifactJson).completedAt),
              aig: original.scanners.aig.raw,
              skillspector: original.scanners.skillspector.raw,
            },
          ]);
        } else {
          // The older deployed action rejects unknown arguments before running.
          expect(payload).not.toHaveProperty("scannerReportsStorageId");
          expect(uploads).toEqual([]);
        }

        const invocationArgs = await readFile(argsLog, "utf8");
        expect(invocationArgs).toContain("--profile");
        expect(invocationArgs).toContain("clawhub");
        expect(invocationArgs).not.toContain("--context");
        expect(invocationArgs).not.toContain("--scanner-result");
      } finally {
        if (previousCommand === undefined) delete process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
        else process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = previousCommand;
        if (previousVirusTotalKey === undefined) delete process.env.VIRUSTOTAL_API_KEY;
        else process.env.VIRUSTOTAL_API_KEY = previousVirusTotalKey;
      }
    },
  );

  it.each([
    {
      name: "skill-version publish",
      source: "publish",
      targetKind: "skillVersion" as const,
      expectedTarget: "./artifact",
      expectedFile: "./artifact/SKILL.md",
      target: async () => fileTarget("SKILL.md", "# Published skill\n"),
    },
    {
      name: "package-release publish",
      source: "publish",
      targetKind: "packageRelease" as const,
      expectedTarget: "./artifact/package/openclaw.plugin.json",
      expectedFile: "./artifact/package/package.json",
      target: clawPackTarget,
    },
    {
      name: "skill-scan-request manual",
      source: "manual",
      targetKind: "skillScanRequest" as const,
      expectedTarget: "./artifact",
      expectedFile: "./artifact/SKILL.md",
      target: async () => fileTarget("SKILL.md", "# Uploaded skill\n"),
    },
    {
      name: "skill-version VirusTotal update",
      source: "vt-update",
      targetKind: "skillVersion" as const,
      expectedTarget: "./artifact",
      expectedFile: "./artifact/SKILL.md",
      target: async () => fileTarget("SKILL.md", "# VT update\n"),
    },
    {
      name: "package-release backfill",
      source: "backfill",
      targetKind: "packageRelease" as const,
      expectedTarget: "./artifact/openclaw.plugin.json",
      expectedFile: "./artifact/package.json",
      target: async () => fileTarget("package.json", '{"name":"backfill-plugin"}\n'),
    },
    {
      name: "skill-version bulk rescan",
      source: "bulk-rescan",
      targetKind: "skillVersion" as const,
      expectedTarget: "./artifact",
      expectedFile: "./artifact/SKILL.md",
      target: async () => fileTarget("SKILL.md", "# Bulk rescan\n"),
    },
  ])(
    "routes $name through the same artifact-only ClawScan persistence adapter",
    async ({ source, targetKind, expectedTarget, expectedFile, target }) => {
      const workspace = await tempDirs.create();
      const fakeClawScan = join(workspace, "fake-clawscan");
      const argsLog = join(workspace, "clawscan-args.log");
      const filesLog = join(workspace, "clawscan-files.log");
      const isPackageRelease = targetKind === "packageRelease";
      await writeFakeClawScanCommand(
        fakeClawScan,
        `target="$1"
if [[ -f "$target" ]]; then target="$(dirname "$target")"; fi
printf '%s\n' "$@" > ${JSON.stringify(argsLog)}
find "$target" -type f -print | sort > ${JSON.stringify(filesLog)}
out=""
	while [[ $# -gt 0 ]]; do
	  case "$1" in
	    --output)
      out="$2"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done
mkdir -p "$(dirname "$out")"
cat > "$out" <<'JSON'
${clawScanArtifactJson({
  omitAigRaw: isPackageRelease,
  scannerStatuses: isPackageRelease ? { aig: "skipped" } : undefined,
})}
JSON`,
      );

      const previousCommand = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
      process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = fakeClawScan;
      try {
        const client = {
          action: vi.fn(async (..._args: unknown[]) => ({})),
        };
        const result = await processJob(
          client,
          "worker-auth",
          claimedJob({
            jobId: `securityScanJobs:${targetKind}-${source}`,
            source,
            target: await target(),
            targetKind,
            vtAnalysis: {
              status: "completed",
              source: `${targetKind}-${source}`,
            },
          }),
          undefined,
        );

        expect(result).toEqual({
          completed: true,
          hardFailed: false,
          retryableFailed: false,
        });
        expect(client.action).toHaveBeenCalledTimes(1);
        expect(client.action.mock.calls[0]?.[1]).toMatchObject({
          llmAnalysis: {
            status: "clean",
            verdict: "benign",
          },
          skillSpectorAnalysis: {
            issueCount: 1,
            status: "suspicious",
          },
          ...(isPackageRelease
            ? { aigAnalysis: undefined }
            : {
                aigAnalysis: {
                  issueCount: 1,
                  status: "suspicious",
                },
              }),
        });

        const invocationArgs = (await readFile(argsLog, "utf8")).trim().split("\n");
        expect(invocationArgs[0]).toBe(expectedTarget);
        expect(invocationArgs).toEqual(
          expect.arrayContaining(["--profile", "clawhub", "--output"]),
        );
        expect(invocationArgs.includes("--context")).toBe(targetKind === "packageRelease");
        if (targetKind === "packageRelease") {
          expect(invocationArgs).toContain("--scanner-result");
          expect(invocationArgs.some((arg) => arg.startsWith("skillspector="))).toBe(true);
        } else {
          expect(invocationArgs).not.toContain("--scanner-result");
        }
        expect((await readFile(filesLog, "utf8")).trim().split("\n")).toContain(expectedFile);
      } finally {
        if (previousCommand === undefined) delete process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
        else process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = previousCommand;
      }
    },
  );

  it.each([
    {
      source: "bulk-rescan",
      targetKind: "skillVersion" as const,
      target: async () => fileTarget("SKILL.md", "# Failed skill\n"),
    },
    {
      source: "vt-update",
      targetKind: "packageRelease" as const,
      target: async () => fileTarget("package.json", '{"name":"failed-plugin"}\n'),
    },
    {
      source: "manual",
      targetKind: "skillScanRequest" as const,
      target: async () => fileTarget("SKILL.md", "# Failed upload\n"),
    },
  ])(
    "uses the existing retry lifecycle when $targetKind/$source ClawScan execution fails",
    async ({ source, targetKind, target }) => {
      const workspace = await tempDirs.create();
      const fakeClawScan = join(workspace, "fake-clawscan");
      await writeFakeClawScanCommand(fakeClawScan, 'echo "matrix failure" >&2\nexit 17');

      const previousCommand = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
      process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = fakeClawScan;
      try {
        const client = {
          action: vi.fn(async (...args: unknown[]) => {
            const payload = args[1] as { error?: string } | undefined;
            return payload?.error ? { retry: true } : {};
          }),
        };
        const result = await processJob(
          client,
          "worker-auth",
          claimedJob({
            jobId: `securityScanJobs:failed-${targetKind}-${source}`,
            source,
            target: await target(),
            targetKind,
          }),
          undefined,
        );

        expect(result).toEqual({
          completed: false,
          hardFailed: false,
          retryableFailed: true,
        });
        expect(client.action).toHaveBeenCalledTimes(1);
        expect(client.action.mock.calls[0]?.[1]).toMatchObject({
          error: expect.stringContaining("exited 17"),
        });
      } finally {
        if (previousCommand === undefined) delete process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
        else process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = previousCommand;
      }
    },
  );

  it.each([
    { status: "completed", exitCode: 0, output: endorArtifactJson() },
    { status: "failed", exitCode: 17, output: "{}" },
  ])(
    "saves $status community code-plugin Endor analysis without passing it to the judge",
    async (scan) => {
      const workspace = await tempDirs.create();
      const fakeClawScan = join(workspace, "fake-clawscan");
      const endorDoneMarker = join(workspace, "endor-done");
      const metadataLog = join(workspace, "judge-metadata.json");
      await writeFakeClawScanAfterEndor({
        artifactJson: clawScanArtifactJson({ verdict: "benign" }),
        callLog: join(workspace, "clawscan-calls.log"),
        endorDoneMarker,
        metadataLog,
        path: fakeClawScan,
      });
      await configureEndorFakeCommands({
        clawScan: fakeClawScan,
        dockerBody: fakeEndorDockerBody({
          endorDoneMarker,
          exitCode: scan.exitCode,
          stdout: scan.output,
        }),
        workspace,
      });
      const job = pluginPackageJob(`securityScanJobs:endor-report-only-${scan.status}`);
      job.target.trustedOpenClawPlugin = false;
      job.target.package = { name: "@community/fixture-plugin", family: "code-plugin" };
      job.target.release = {
        ...job.target.release,
        endorAnalysis: { status: "completed", reachableFunctionCount: 99 },
      };
      const client = { action: vi.fn(async (..._args: unknown[]) => ({})) };

      await expect(processJob(client, "worker-auth", job, undefined)).resolves.toEqual({
        completed: true,
        hardFailed: false,
        retryableFailed: false,
      });
      expect(client.action).toHaveBeenCalledTimes(1);
      expect(client.action.mock.calls[0]?.[1]).toMatchObject({
        endorAnalysis:
          scan.status === "completed"
            ? {
                status: "completed",
                reachableFunctionCount: 1,
                findings: [{ severity: "high", summary: "GHSA-reachable" }],
              }
            : { status: "failed", reason: "Endor analysis failed. Request a rescan to try again." },
        llmAnalysis: { status: "clean", verdict: "benign" },
      });
      const metadata = JSON.parse(await readFile(metadataLog, "utf8"));
      expect(metadata.target.release).not.toHaveProperty("endorAnalysis");
      const runArgs = (await readFile(join(workspace, "endor-run-args"), "utf8"))
        .trim()
        .split("\n");
      expect(runArgs.slice(-4)).toEqual([
        "clawhub-endor-scan",
        "/workspace",
        "https://clawhub.ai/api/v1/packages/%40community/fixture-plugin/versions/1.0.0/artifact/download",
        "plugin:@community/fixture-plugin,version:1.0.0",
      ]);
    },
  );

  it.each([
    { excluded: "a bundle plugin", enabled: "1", family: "bundle-plugin" },
    {
      excluded: "a code plugin while the master switch is off",
      enabled: "0",
      family: "code-plugin",
    },
  ])("does not launch Endor for $excluded", async (cohort) => {
    const workspace = await tempDirs.create();
    const fakeClawScan = join(workspace, "fake-clawscan");
    const dockerLog = join(workspace, "unexpected-docker-call");
    await writeFakeClawScanCommand(
      fakeClawScan,
      `while [[ $# -gt 0 ]]; do
  if [[ "$1" == "--output" ]]; then out="$2"; shift 2; else shift; fi
done
cat > "$out" <<'JSON'
${clawScanArtifactJson({ verdict: "benign" })}
JSON`,
    );
    await configureEndorFakeCommands({
      clawScan: fakeClawScan,
      dockerBody: `touch ${JSON.stringify(dockerLog)}; exit 99`,
      workspace,
    });
    vi.stubEnv("CODEX_SECURITY_SCAN_ENDOR_ENABLED", cohort.enabled);
    const job = pluginPackageJob("securityScanJobs:outside-cohort");
    job.target.package = { name: "@openclaw/fixture-plugin", family: cohort.family };
    const client = { action: vi.fn(async (..._args: unknown[]) => ({})) };
    await expect(processJob(client, "worker-auth", job, undefined)).resolves.toEqual({
      completed: true,
      hardFailed: false,
      retryableFailed: false,
    });
    expect(client.action).toHaveBeenCalledTimes(1);
    expect(client.action.mock.calls[0]?.[1]).toMatchObject({
      llmAnalysis: { status: "clean", verdict: "benign" },
    });
    expect(client.action.mock.calls[0]?.[1]).not.toHaveProperty("endorAnalysis");
    await expect(readFile(dockerLog)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("prepares bundled SkillSpector while Endor is active, then judges after both finish", async () => {
    const workspace = await tempDirs.create();
    const fakeClawScan = join(workspace, "fake-clawscan");
    const callLog = join(workspace, "clawscan-calls.log");
    const endorStarted = join(workspace, "endor-started");
    const skillReady = join(workspace, "skill-ready");
    const endorDoneMarker = join(workspace, "endor-done");
    await writeFakeClawScanAfterEndor({
      artifactJson: clawScanArtifactJson({ verdict: "benign" }),
      callLog,
      endorDoneMarker,
      path: fakeClawScan,
      skillReadyMarker: skillReady,
    });
    await configureEndorFakeCommands({
      clawScan: fakeClawScan,
      dockerBody: fakeEndorDockerBody({
        endorDoneMarker,
        exitCode: 0,
        onRun: `touch ${JSON.stringify(endorStarted)}
for attempt in {1..100}; do
  [[ -f ${JSON.stringify(skillReady)} ]] && break
  sleep 0.05
done
test -f ${JSON.stringify(skillReady)}`,
        stdout: endorArtifactJson(),
      }),
      skillSpectorBody: `for attempt in {1..100}; do
  [[ -f ${JSON.stringify(endorStarted)} ]] && break
  sleep 0.05
done
test -f ${JSON.stringify(endorStarted)}
test ! -f ${JSON.stringify(endorDoneMarker)}
printf '%s\\n' '{"status":"clean","issues":[]}' > "\${@: -1}"
touch ${JSON.stringify(skillReady)}`,
      workspace,
    });

    const client = { action: vi.fn(async (..._args: unknown[]) => ({})) };
    const result = await processJob(
      client,
      "worker-auth",
      pluginPackageJobWithBundledSkill("securityScanJobs:parallel-preparation"),
      undefined,
    );

    expect(result).toEqual({ completed: true, hardFailed: false, retryableFailed: false });
    expect((await readFile(callLog, "utf8")).trim().split("\n")).toEqual(["called"]);
    expect(await readFile(skillReady, "utf8")).toBe("");
    expect(await readFile(endorDoneMarker, "utf8")).toBe("");
    expect(client.action.mock.calls[0]?.[1]).toMatchObject({
      endorAnalysis: { status: "completed" },
      llmAnalysis: { status: "clean" },
    });
  });

  it("waits for Endor cleanup when bundled SkillSpector preparation fails early", async () => {
    const workspace = await tempDirs.create();
    const diagnosticsRoot = await tempDirs.create();
    const fakeClawScan = join(workspace, "fake-clawscan");
    const callLog = join(workspace, "clawscan-calls.log");
    const skillFailed = join(workspace, "skill-failed");
    const releaseEndor = join(workspace, "release-endor");
    const endorDoneMarker = join(workspace, "endor-done");
    await writeFakeClawScanCommand(
      fakeClawScan,
      `touch ${JSON.stringify(callLog)}
exit 99`,
    );
    await configureEndorFakeCommands({
      clawScan: fakeClawScan,
      dockerBody: fakeEndorDockerBody({
        endorDoneMarker,
        exitCode: 0,
        onRun: `for attempt in {1..100}; do
  [[ -f ${JSON.stringify(releaseEndor)} ]] && break
  sleep 0.05
done
test -f ${JSON.stringify(releaseEndor)}`,
        stdout: endorArtifactJson(),
      }),
      skillSpectorBody: `touch ${JSON.stringify(skillFailed)}
echo "SkillSpector fixture failure" >&2
exit 7`,
      workspace,
    });

    const client = { action: vi.fn(async (..._args: unknown[]) => ({ retry: true })) };
    const onHealth = vi.fn();
    let settled = false;
    const jobPromise = processJob(
      client,
      "worker-auth",
      pluginPackageJobWithBundledSkill("securityScanJobs:early-primary-failure"),
      diagnosticsRoot,
      onHealth,
    ).finally(() => {
      settled = true;
    });
    try {
      await vi.waitFor(
        async () => {
          expect(await readFile(skillFailed, "utf8")).toBe("");
        },
        { timeout: 10_000 },
      );
      expect(settled).toBe(false);
      await expect(readFile(endorDoneMarker, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await writeFile(releaseEndor, "");
    }
    expect(await jobPromise).toEqual({
      completed: false,
      hardFailed: false,
      retryableFailed: true,
    });
    expect(await readFile(endorDoneMarker, "utf8")).toBe("");
    await expect(readFile(callLog, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(client.action).toHaveBeenCalledTimes(1);
    expect(client.action.mock.calls[0]?.[1]).toMatchObject({
      error: expect.stringContaining("skillspector exited 7"),
    });
    expect(onHealth).toHaveBeenCalledWith(
      expect.objectContaining({
        completed: false,
        scannerStageFailed: true,
        failureStage: "scanner",
        timedOut: false,
        exposure: expect.objectContaining({ scanExecution: "not_started", judgeInvocations: 0 }),
      }),
    );
    const diagnostic = JSON.parse(
      await readFile(
        join(diagnosticsRoot, "securityScanJobs_early-primary-failure", "diagnostic.json"),
        "utf8",
      ),
    );
    expect(diagnostic.clawscanResult.bundledSkillSpector).toMatchObject({
      failed: true,
      timedOut: false,
      exitCode: 7,
      termination: { exitCode: 7, timedOut: false, elapsedMs: expect.any(Number) },
    });
  });

  it.each(["child failure", "shared deadline"])(
    "retains bounded context after an earlier bundled root succeeds: %s",
    async (failure) => {
      const workspace = await tempDirs.create();
      const diagnosticsRoot = await tempDirs.create();
      const fakeClawScan = join(workspace, "fake-clawscan");
      const callLog = join(workspace, "clawscan-called");
      const firstRootCompleted = join(workspace, "first-root-completed");
      // Keep these exact serial-provider budget and redaction contracts;
      // parallel out-of-order accounting is covered separately.
      vi.stubEnv("SKILLSPECTOR_PROVIDER", "anthropic");
      if (failure === "shared deadline") {
        const now = Date.now.bind(Date);
        vi.spyOn(Date, "now").mockImplementation(
          () => now() + (existsSync(firstRootCompleted) ? 30 * 60 * 1000 : 0),
        );
      }
      const contentCanary = "synthetic-private-terminal-content";
      const credentialCanary = "synthetic-private-terminal-token";
      const failedReport = {
        execution_successful: false,
        issues: [{ finding: contentCanary }],
        metadata: { error: credentialCanary },
        analysis_completeness: {
          status: "failed",
          ledger_exceptions: [
            { reason_code: "llm_connection_retries_exhausted", path: contentCanary },
            { reason_code: credentialCanary },
          ],
          analyzer_statuses: [
            {
              analyzer_id: "semantic_security_discovery",
              status: "failed",
              planned_work: 1,
              completed: 0,
              partial: 0,
              skipped: 0,
              failed: 1,
              unaccounted: 0,
            },
            { analyzer_id: contentCanary, status: credentialCanary },
          ],
        },
      };
      await writeFakeClawScanCommand(fakeClawScan, `touch ${JSON.stringify(callLog)}\nexit 99`);
      await writeFakeClawScanCommand(
        join(workspace, "skillspector"),
        `root="$2"
while [[ "$1" != --output ]]; do shift; done
if [[ "$root" == */example ]]; then
  printf '%s' '{"risk_assessment":{"score":0},"issues":[]}' > "$2"
  touch ${JSON.stringify(firstRootCompleted)}
  exit 0
fi
cat > "$2" <<'JSON'
${JSON.stringify(failedReport)}
JSON
echo '${credentialCanary}' >&2
echo '${contentCanary}'
exit 2`,
      );
      vi.stubEnv("PATH", `${workspace}:${process.env.PATH}`);
      vi.stubEnv("CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND", fakeClawScan);
      vi.stubEnv("CODEX_SECURITY_SCAN_ENDOR_ENABLED", "0");
      const job = pluginPackageJobWithBundledSkill("securityScanJobs:bounded-bundled-context");
      const secondSkill = "# Second bundled skill\n";
      job.target.files!.push({
        path: "package/skills/second/SKILL.md",
        sha256: sha256(secondSkill),
        size: Buffer.byteLength(secondSkill),
        url: `data:text/plain,${encodeURIComponent(secondSkill)}`,
      });
      job.target.release!.pluginManifestSummary = {
        bundledSkills: [
          { rootPath: "skills/second" },
          { rootPath: "skills/example" },
          { rootPath: "skills/example" },
        ],
      };
      const client = { action: vi.fn(async (..._args: unknown[]) => ({ retry: false })) };
      await expect(processJob(client, "worker-auth", job, diagnosticsRoot)).resolves.toEqual({
        completed: false,
        hardFailed: true,
        retryableFailed: false,
      });
      const diagnosticText = await readFile(
        join(diagnosticsRoot, "securityScanJobs_bounded-bundled-context", "diagnostic.json"),
        "utf8",
      );
      const diagnostic = JSON.parse(diagnosticText);
      expect(diagnostic.clawscanResult.bundledSkillSpector).toMatchObject({
        failed: true,
        timedOut: failure === "shared deadline",
        exitCode: failure === "shared deadline" ? null : 2,
      });
      expect(diagnostic.clawscanResult.bundledSkillSpector.context).toEqual(
        failure === "shared deadline"
          ? {
              rootIndex: 1,
              rootCount: 2,
              completedRoots: 1,
              childBudgetMs: 0,
              remainingStageBudgetMs: 0,
            }
          : {
              rootIndex: 1,
              rootCount: 2,
              completedRoots: 1,
              childBudgetMs: expect.any(Number),
              remainingStageBudgetMs: expect.any(Number),
              terminal: {
                presence: "present",
                executionSuccessful: false,
                completenessStatus: "failed",
                reasonCounts: { llm_connection_retries_exhausted: 1 },
                unknownReasons: 1,
                unknownAnalyzers: 1,
                incompleteAnalyzers: [
                  {
                    id: "semantic_security_discovery",
                    status: "failed",
                    planned_work: 1,
                    completed: 0,
                    partial: 0,
                    skipped: 0,
                    failed: 1,
                    unaccounted: 0,
                  },
                ],
              },
            },
      );
      await expect(readFile(callLog, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      for (const canary of [contentCanary, credentialCanary, workspace]) {
        expect(diagnosticText).not.toContain(canary);
        expect(JSON.stringify(client.action.mock.calls)).not.toContain(canary);
      }
    },
  );

  it.each([true, false])(
    "classifies bundled SkillSpector timeouts without changing retry=%s",
    async (retry) => {
      const workspace = await tempDirs.create();
      const diagnosticsRoot = await tempDirs.create();
      const callLog = join(workspace, "clawscan-called");
      const started = join(workspace, "skillspector-started");
      const timeoutMs = 2_000;
      const fakeClawScan = join(workspace, "fake-clawscan");
      const contentCanary = "synthetic-private-scan-content";
      const credentialCanary = "synthetic-private-scanner-token";
      await writeFakeClawScanCommand(fakeClawScan, `touch ${JSON.stringify(callLog)}\nexit 99`);
      await writeFakeClawScanCommand(
        join(workspace, "skillspector"),
        `echo ${contentCanary}
echo ${credentialCanary} >&2
: > ${JSON.stringify(started)}
exec sleep 10`,
      );
      vi.stubEnv("PATH", `${workspace}:${process.env.PATH}`);
      vi.stubEnv("CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND", fakeClawScan);
      // Allow the instrumented child to launch before testing its ten-second hang.
      vi.stubEnv("CODEX_SECURITY_SCAN_CLAWSCAN_TIMEOUT_MS", String(timeoutMs));
      vi.stubEnv("CODEX_SECURITY_SCAN_ENDOR_ENABLED", "0");
      const client = { action: vi.fn(async (..._args: unknown[]) => ({ retry })) };
      const onHealth = vi.fn();
      const result = await processJob(
        client,
        "worker-auth",
        pluginPackageJobWithBundledSkill("securityScanJobs:bundled-timeout"),
        diagnosticsRoot,
        onHealth,
      );
      expect(result).toEqual({ completed: false, hardFailed: !retry, retryableFailed: retry });
      expect(await readFile(started, "utf8")).toBe("");
      await expect(readFile(callLog, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      expect(onHealth).toHaveBeenCalledWith(
        expect.objectContaining({
          scannerStageFailed: true,
          failureStage: "scanner",
          timedOut: true,
          exposure: expect.objectContaining({ scanExecution: "not_started", judgeInvocations: 0 }),
        }),
      );
      const diagnosticText = await readFile(
        join(diagnosticsRoot, "securityScanJobs_bundled-timeout", "diagnostic.json"),
        "utf8",
      );
      const diagnostic = JSON.parse(diagnosticText);
      expect(diagnostic.clawscanResult.bundledSkillSpector).toMatchObject({
        failed: true,
        timedOut: true,
        termination: { timedOut: true, elapsedMs: expect.any(Number) },
        context: {
          rootIndex: 0,
          rootCount: 1,
          completedRoots: 0,
          childBudgetMs: timeoutMs,
          remainingStageBudgetMs: expect.any(Number),
          terminal: { presence: "invalid", executionSuccessful: null },
        },
      });
      expect(client.action).toHaveBeenCalledTimes(1);
      for (const canary of [contentCanary, credentialCanary, workspace]) {
        expect(diagnosticText).not.toContain(canary);
        expect(JSON.stringify(client.action.mock.calls)).not.toContain(canary);
      }
    },
  );

  it("retries a primary ClawScan failure while retaining bounded diagnostics for both failures", async () => {
    const workspace = await tempDirs.create();
    const diagnosticsRoot = await tempDirs.create();
    const fakeClawScan = join(workspace, "fake-clawscan");
    const endorDoneMarker = join(workspace, "endor-done");
    await writeFakeClawScanCommand(
      fakeClawScan,
      `test -f ${JSON.stringify(endorDoneMarker)}
printf '%25000s' '' | tr ' ' x >&2
printf '%s\\n' 'primary fixture-token failure' >&2
exit 19`,
    );
    await configureEndorFakeCommands({
      clawScan: fakeClawScan,
      dockerBody: fakeEndorDockerBody({
        endorDoneMarker,
        exitCode: 17,
        onRun: "echo 'Endor fixture-token failure' >&2",
        stdout: "{}",
      }),
      workspace,
    });

    const client = { action: vi.fn(async (..._args: unknown[]) => ({ retry: true })) };
    const result = await processJob(
      client,
      "worker-auth",
      pluginPackageJob("securityScanJobs:both-scanners-failed"),
      diagnosticsRoot,
    );

    expect(result).toEqual({ completed: false, hardFailed: false, retryableFailed: true });
    expect(client.action).toHaveBeenCalledTimes(1);
    expect(client.action.mock.calls[0]?.[1]).toMatchObject({
      error: expect.stringContaining("exited 19"),
    });
    const jobDir = join(diagnosticsRoot, "securityScanJobs_both-scanners-failed");
    const diagnostic = JSON.parse(await readFile(join(jobDir, "diagnostic.json"), "utf8"));
    expect(diagnostic).toMatchObject({
      status: "failed",
      clawscanResult: { exitCode: 19, stderrPath: "clawscan.stderr.redacted.log" },
      endorResult: {
        exitCode: 17,
        stderrPath: "endor.stderr.redacted.log",
        timedOut: false,
      },
    });
    const clawscanStderr = await readFile(
      join(jobDir, diagnostic.clawscanResult.stderrPath),
      "utf8",
    );
    const endorStderr = await readFile(join(jobDir, diagnostic.endorResult.stderrPath), "utf8");
    expect(clawscanStderr.length).toBeLessThan(20_100);
    expect(clawscanStderr).toContain("[truncated");
    expect(endorStderr.length).toBeLessThan(20_100);
    expect(`${JSON.stringify(diagnostic)}${clawscanStderr}${endorStderr}`).not.toContain(
      "fixture-token",
    );
    expect(await readFile(endorDoneMarker, "utf8")).toBe("");
  });

  it("records an Endor timeout as scanner health while completing moderation", async () => {
    const workspace = await tempDirs.create();
    const diagnosticsRoot = await tempDirs.create();
    const fakeClawScan = join(workspace, "fake-clawscan");
    const callLog = join(workspace, "clawscan-calls.log");
    const endorDoneMarker = join(workspace, "endor-done");
    await writeFakeClawScanAfterEndor({
      artifactJson: clawScanArtifactJson({ verdict: "benign" }),
      callLog,
      endorDoneMarker,
      path: fakeClawScan,
    });
    await configureEndorFakeCommands({
      clawScan: fakeClawScan,
      dockerBody: fakeEndorDockerBody({
        endorDoneMarker,
        exitCode: 0,
        onRun: "sleep 1",
        stdout: endorArtifactJson(),
      }),
      workspace,
    });
    vi.stubEnv("CODEX_SECURITY_SCAN_ENDOR_TIMEOUT_MS", "150");

    const client = { action: vi.fn(async (..._args: unknown[]) => ({})) };
    const onHealth = vi.fn();
    const result = await processJob(
      client,
      "worker-auth",
      pluginPackageJob("securityScanJobs:endor-timeout-health"),
      diagnosticsRoot,
      onHealth,
    );

    expect(result).toEqual({ completed: true, hardFailed: false, retryableFailed: false });
    expect(client.action).toHaveBeenCalledTimes(1);
    expect(client.action.mock.calls[0]?.[1]).toMatchObject({
      endorAnalysis: { status: "failed" },
      llmAnalysis: { status: "clean" },
    });
    expect(onHealth).toHaveBeenCalledWith(
      expect.objectContaining({ completed: true, timedOut: true, scannerStageFailed: true }),
    );
    expect((await readFile(callLog, "utf8")).trim().split("\n")).toEqual(["called"]);
    const diagnostic = JSON.parse(
      await readFile(
        join(diagnosticsRoot, "securityScanJobs_endor-timeout-health", "diagnostic.json"),
        "utf8",
      ),
    );
    expect(diagnostic.endorResult).toMatchObject({ timedOut: true });
    expect(await readFile(endorDoneMarker, "utf8")).toBe("");
  });

  it("fails the job when SkillSpector scanner status is skipped", async () => {
    const workspace = await tempDirs.create();
    const fakeClawScan = join(workspace, "fake-clawscan");
    const artifactJson = clawScanArtifactJson({
      scannerStatuses: { skillspector: "skipped" },
    });
    await writeFakeClawScanArtifact(fakeClawScan, artifactJson);

    const previousCommand = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
    process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = fakeClawScan;
    try {
      const client = {
        action: vi.fn(async (...args: unknown[]) => {
          const payload = args[1] as { error?: string } | undefined;
          return payload?.error ? { retry: false } : {};
        }),
      };
      const result = await processJob(
        client,
        "worker-auth",
        skillVersionJob("securityScanJobs:skillspector-skipped"),
        undefined,
      );

      expect(result).toEqual({
        completed: false,
        hardFailed: true,
        retryableFailed: false,
      });
      expect(client.action).toHaveBeenCalledTimes(1);
      expect(client.action.mock.calls[0]?.[1]).toMatchObject({
        error: "ClawScan scanner skillspector status was skipped",
      });
    } finally {
      if (previousCommand === undefined) delete process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
      else process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = previousCommand;
    }
  });

  it("fails the job when the ClawScan artifact is malformed", async () => {
    const workspace = await tempDirs.create();
    const fakeClawScan = join(workspace, "fake-clawscan");
    await writeFakeClawScanCommand(
      fakeClawScan,
      `out=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --output)
      out="$2"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done
mkdir -p "$(dirname "$out")"
echo "not json" > "$out"`,
    );

    const previousCommand = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
    process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = fakeClawScan;
    try {
      const client = {
        action: vi.fn(async (...args: unknown[]) => {
          const payload = args[1] as { error?: string } | undefined;
          return payload?.error ? { retry: false } : {};
        }),
      };
      const onHealth = vi.fn();

      const result = await processJob(
        client,
        "worker-auth",
        skillVersionJob("securityScanJobs:malformed"),
        undefined,
        onHealth,
      );

      expect(result).toEqual({
        completed: false,
        hardFailed: true,
        retryableFailed: false,
      });
      expect(client.action).toHaveBeenCalledTimes(1);
      expect(client.action.mock.calls[0]?.[1]).toMatchObject({
        error: "ClawScan did not emit a valid JSON artifact",
      });
    } finally {
      if (previousCommand === undefined) delete process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
      else process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = previousCommand;
    }
  });

  it("fails the job when completed A.I.G output has no SARIF run", async () => {
    const workspace = await tempDirs.create();
    const fakeClawScan = join(workspace, "fake-clawscan");
    const artifactJson = clawScanArtifactJson({
      aigRaw: { version: "2.1.0", runs: [] },
    });
    await writeFakeClawScanArtifact(fakeClawScan, artifactJson);

    const previousCommand = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
    process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = fakeClawScan;
    try {
      const client = {
        action: vi.fn(async (...args: unknown[]) => {
          const payload = args[1] as { error?: string } | undefined;
          return payload?.error ? { retry: false } : {};
        }),
      };

      await expect(
        processJob(
          client,
          "worker-auth",
          skillVersionJob("securityScanJobs:aig-empty-runs"),
          undefined,
        ),
      ).resolves.toEqual({
        completed: false,
        hardFailed: true,
        retryableFailed: false,
      });
      expect(client.action.mock.calls[0]?.[1]).toMatchObject({
        error: "A.I.G SARIF output did not contain a run.",
      });
    } finally {
      if (previousCommand === undefined) delete process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
      else process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = previousCommand;
    }
  });

  it("fails the job when the ClawScan judge omits artifact inspection proof", async () => {
    const workspace = await tempDirs.create();
    const fakeClawScan = join(workspace, "fake-clawscan");
    const { artifact_inspection: _inspection, ...judgeResult } = completeJudgeResult("benign");
    const artifactJson = clawScanArtifactJson({ judgeResult });
    await writeFakeClawScanArtifact(fakeClawScan, artifactJson);

    const previousCommand = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
    process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = fakeClawScan;
    try {
      const client = {
        action: vi.fn(async (...args: unknown[]) => {
          const payload = args[1] as { error?: string } | undefined;
          return payload?.error ? { retry: false } : {};
        }),
      };
      const result = await processJob(
        client,
        "worker-auth",
        skillVersionJob("securityScanJobs:judge-no-inspection"),
        undefined,
      );

      expect(result).toEqual({
        completed: false,
        hardFailed: true,
        retryableFailed: false,
      });
      expect(client.action).toHaveBeenCalledTimes(1);
      expect(client.action.mock.calls[0]?.[1]).toMatchObject({
        error: "ClawScan judge result missing required field(s): artifact_inspection",
      });
    } finally {
      if (previousCommand === undefined) delete process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
      else process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = previousCommand;
    }
  });

  it("fails the job when the ClawScan judge result is missing required dimensions", async () => {
    const workspace = await tempDirs.create();
    const fakeClawScan = join(workspace, "fake-clawscan");
    const artifactJson = clawScanArtifactJson({
      judgeResult: {
        verdict: "benign",
        confidence: "high",
        summary: "summary",
        dimensions: {
          purpose_capability: {
            status: "ok",
            detail: "only one dimension",
          },
        },
        scan_findings_in_context: [],
        user_guidance: "guidance",
        artifact_inspection: {
          status: "completed",
          challenge: "inspection-challenge",
          required_file_sha256: "a".repeat(64),
          files_inspected: ["artifact/SKILL.md"],
        },
      },
    });
    await writeFakeClawScanArtifact(fakeClawScan, artifactJson);

    const previousCommand = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
    process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = fakeClawScan;
    try {
      const client = {
        action: vi.fn(async (...args: unknown[]) => {
          const payload = args[1] as { error?: string } | undefined;
          return payload?.error ? { retry: false } : {};
        }),
      };
      const onHealth = vi.fn();

      const result = await processJob(
        client,
        "worker-auth",
        skillVersionJob("securityScanJobs:judge-incomplete"),
        undefined,
        onHealth,
      );

      expect(result).toEqual({
        completed: false,
        hardFailed: true,
        retryableFailed: false,
      });
      expect(client.action).toHaveBeenCalledTimes(1);
      const payload = client.action.mock.calls[0]?.[1] as { error?: string } | undefined;
      expect(payload?.error).toContain("ClawScan judge dimensions missing required field(s)");
      expect(onHealth).toHaveBeenCalledWith(
        expect.objectContaining({
          completed: false,
          failureStage: "judge",
          judgeStageFailed: true,
        }),
      );
    } finally {
      if (previousCommand === undefined) delete process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
      else process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = previousCommand;
    }
  });

  it.each([
    {
      artifactJson: clawScanArtifactJson({ includeCompletedAt: false }),
      expectedError: "ClawScan artifact completedAt was missing",
      name: "missing",
    },
    {
      artifactJson: clawScanArtifactJson({ completedAt: "not-a-date" }),
      expectedError: "ClawScan artifact completedAt was not-a-date",
      name: "invalid",
    },
  ])(
    "fails the job when ClawScan artifact completedAt is $name",
    async ({ artifactJson, expectedError, name }) => {
      const workspace = await tempDirs.create();
      const fakeClawScan = join(workspace, "fake-clawscan");
      await writeFakeClawScanArtifact(fakeClawScan, artifactJson);

      const previousCommand = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
      process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = fakeClawScan;
      try {
        const client = {
          action: vi.fn(async (...args: unknown[]) => {
            const payload = args[1] as { error?: string } | undefined;
            return payload?.error ? { retry: false } : {};
          }),
        };

        const result = await processJob(
          client,
          "worker-auth",
          skillVersionJob(`securityScanJobs:completed-at-${name}`),
          undefined,
        );

        expect(result).toEqual({
          completed: false,
          hardFailed: true,
          retryableFailed: false,
        });
        expect(client.action).toHaveBeenCalledTimes(1);
        expect(client.action.mock.calls[0]?.[1]).toMatchObject({
          error: expectedError,
        });
      } finally {
        if (previousCommand === undefined) delete process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
        else process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = previousCommand;
      }
    },
  );

  it("fails the job when a required ClawScan scanner reports failed", async () => {
    const workspace = await tempDirs.create();
    const fakeClawScan = join(workspace, "fake-clawscan");
    const artifactJson = clawScanArtifactJson({
      scannerStatuses: { skillspector: "failed" },
    });
    await writeFakeClawScanArtifact(fakeClawScan, artifactJson);

    const previousCommand = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
    process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = fakeClawScan;
    try {
      const client = {
        action: vi.fn(async (...args: unknown[]) => {
          const payload = args[1] as { error?: string } | undefined;
          return payload?.error ? { retry: false } : {};
        }),
      };
      const onHealth = vi.fn();

      const result = await processJob(
        client,
        "worker-auth",
        skillVersionJob("securityScanJobs:scanner-failed"),
        undefined,
        onHealth,
      );

      expect(result).toEqual({
        completed: false,
        hardFailed: true,
        retryableFailed: false,
      });
      expect(client.action).toHaveBeenCalledTimes(1);
      expect(client.action.mock.calls[0]?.[1]).toMatchObject({
        error: "ClawScan scanner skillspector status was failed",
      });
      expect(onHealth).toHaveBeenCalledWith(
        expect.objectContaining({
          completed: false,
          failureStage: "scanner",
          scannerStageFailed: true,
        }),
      );
    } finally {
      if (previousCommand === undefined) delete process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
      else process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = previousCommand;
    }
  });

  it("uses the existing timeout/failure retry path for ClawScan timeouts", async () => {
    const workspace = await tempDirs.create();
    const fakeClawScan = join(workspace, "fake-clawscan");
    await writeFakeClawScanCommand(
      fakeClawScan,
      `sleep 2
echo "this should never complete"`,
    );

    const previousCommand = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
    const previousTimeout = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_TIMEOUT_MS;
    process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = fakeClawScan;
    process.env.CODEX_SECURITY_SCAN_CLAWSCAN_TIMEOUT_MS = "25";
    try {
      const client = {
        action: vi.fn(async (...args: unknown[]) => {
          const payload = args[1] as { error?: string } | undefined;
          return payload?.error ? { retry: true } : {};
        }),
      };
      const onHealth = vi.fn();

      const result = await processJob(
        client,
        "worker-auth",
        skillVersionJob("securityScanJobs:timeout"),
        undefined,
        onHealth,
      );

      expect(result).toEqual({
        completed: false,
        hardFailed: false,
        retryableFailed: true,
      });
      expect(client.action).toHaveBeenCalledTimes(1);
      const payload = client.action.mock.calls[0]?.[1] as { error?: string } | undefined;
      expect(payload?.error).toContain("timed out");
      expect(onHealth).toHaveBeenCalledWith(
        expect.objectContaining({
          completed: false,
          failureStage: "unclassified",
          timedOut: true,
        }),
      );
    } finally {
      if (previousCommand === undefined) delete process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
      else process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = previousCommand;
      if (previousTimeout === undefined) delete process.env.CODEX_SECURITY_SCAN_CLAWSCAN_TIMEOUT_MS;
      else process.env.CODEX_SECURITY_SCAN_CLAWSCAN_TIMEOUT_MS = previousTimeout;
    }
  });

  it("retains opt-in phase evidence through the outer timeout diagnostic path", async () => {
    const workspace = await tempDirs.create();
    const diagnosticsRoot = await tempDirs.create();
    await mkdir(join(workspace, "artifact"), { recursive: true });
    const fakeClawScan = join(workspace, "fake-clawscan");
    const event =
      '[clawscan-progress] {"schemaVersion":"clawscan-progress-v1","event":"command_start","phase":"scanner:skillspector","elapsedMs":1,"pid":42}';
    const childEvent =
      '[clawscan-progress] {"schemaVersion":"clawscan-progress-v1","event":"child_event","phase":"judge","elapsedMs":2,"pid":42,"sequence":1,"childEvent":"item.started","childItem":"command_execution","childState":"in_progress","command":"PRIVATE-HOSTILE-FIELD","prompt":"PRIVATE-HOSTILE-FIELD","stderr":"PRIVATE-HOSTILE-FIELD"}';
    await writeFakeClawScanCommand(
      fakeClawScan,
      `if [ "\${CLAWSCAN_PROGRESS-}" = "1" ]; then
  printf '%s\\n' '${event}' >&2
fi
if [ "\${CLAWSCAN_CHILD_PROGRESS-}" = "1" ]; then
  printf '%s\\n' '${childEvent}' >&2
fi
exec sleep 10`,
    );
    vi.stubEnv("CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND", fakeClawScan);
    vi.stubEnv("CODEX_SECURITY_SCAN_CLAWSCAN_TIMEOUT_MS", "1000");
    const diagnostic: ClawScanCommandDiagnostic = {};
    const job = skillVersionJob("securityScanJobs:phase-timeout");
    const startedAt = Date.now();
    const pending = runClawScan(job, workspace, (update) => Object.assign(diagnostic, update));
    await expect
      .poll(() => diagnostic.progress?.some((record) => record.childItem === "command_execution"))
      .toBe(true);
    await expect(pending).rejects.toThrow("timed out");
    expect(diagnostic.timedOut).toBe(true);
    expect(diagnostic.rawArtifact).toBeUndefined();
    expect(diagnostic.stderr).toContain(event);
    expect(diagnostic.stderr).not.toContain("PRIVATE-HOSTILE-FIELD");
    expect(diagnostic.exposure?.judgeInvocations).toBeNull();
    expect(diagnostic.termination?.timedOut).toBe(true);
    await writeJobDiagnostic({
      clawscan: diagnostic,
      completedAt: Date.now(),
      diagnosticsRoot,
      job,
      startedAt,
      status: "failed",
    });
    const retained = await readFile(
      join(diagnosticsRoot, "securityScanJobs_phase-timeout", "clawscan.stderr.redacted.log"),
      "utf8",
    );
    expect(retained).toContain(event);
    const safeProgress = await readFile(
      join(diagnosticsRoot, "securityScanJobs_phase-timeout", "clawscan.progress.jsonl"),
      "utf8",
    );
    expect(safeProgress).toContain('"childState":"in_progress"');
    expect(safeProgress).not.toContain("PRIVATE-HOSTILE-FIELD");
    expect(JSON.stringify(diagnostic)).not.toContain("PRIVATE-HOSTILE-FIELD");
  });

  it("never accepts a progress checkpoint as a completed scan artifact", async () => {
    const workspace = await tempDirs.create();
    await mkdir(join(workspace, "artifact"), { recursive: true });
    const fakeClawScan = join(workspace, "fake-clawscan");
    await writeFakeClawScanCommand(
      fakeClawScan,
      `while [[ $# -gt 0 ]]; do
  if [[ "$1" == "--output" ]]; then
    printf '%s\\n' '{"schemaVersion":"clawscan-progress-v1","event":"phase_end","phase":"judge","elapsedMs":3}' > "$2"
    break
  fi
  shift
done`,
    );
    vi.stubEnv("CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND", fakeClawScan);
    await expect(
      runClawScan(skillVersionJob("securityScanJobs:checkpoint-only"), workspace, () => {}),
    ).rejects.toThrow();
  });

  it("terminates the full ClawScan process tree on timeout", async () => {
    const workspace = await tempDirs.create();
    await mkdir(join(workspace, "artifact"), { recursive: true });
    const fakeClawScan = join(workspace, "fake-clawscan");
    await writeFakeClawScanCommand(
      fakeClawScan,
      `(
  trap '' TERM
  exec >/dev/null 2>&1
  while true; do sleep 1; done
) &
child_pid=$!
printf '%s' "$child_pid" > "${workspace}/descendant.pid"
wait "$child_pid"`,
    );
    const descendantPidPath = join(workspace, "descendant.pid");
    const previousCommand = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
    const previousTimeout = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_TIMEOUT_MS;
    process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = fakeClawScan;
    process.env.CODEX_SECURITY_SCAN_CLAWSCAN_TIMEOUT_MS = "500";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    let descendantPid: number | undefined;
    let scanSettled = false;

    try {
      const scanPromise = runClawScan(
        skillVersionJob("securityScanJobs:process-tree-timeout"),
        workspace,
        () => {},
      );
      void scanPromise
        .finally(() => {
          scanSettled = true;
        })
        .catch(() => undefined);
      descendantPid = await readStartedPid(descendantPidPath);
      await vi.advanceTimersByTimeAsync(10_500);
      await vi.waitFor(() => expect(scanSettled).toBe(true), { timeout: 60_000, interval: 25 });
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
      if (descendantPid) {
        try {
          process.kill(descendantPid, "SIGKILL");
        } catch {
          // The fixed worker has already terminated the descendant.
        }
      }
      if (previousCommand === undefined) delete process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND;
      else process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND = previousCommand;
      if (previousTimeout === undefined) {
        delete process.env.CODEX_SECURITY_SCAN_CLAWSCAN_TIMEOUT_MS;
      } else {
        process.env.CODEX_SECURITY_SCAN_CLAWSCAN_TIMEOUT_MS = previousTimeout;
      }
    }
  });
});

it("preserves skill subprocess settings independently of the qualified plugin deadline", () => {
  vi.stubEnv("CODEX_SECURITY_SCAN_CLAWSCAN_TIMEOUT_MS", "900000");
  expect(clawScanTimeoutMs()).toBe(900000);
  expect(clawScanTimeoutMs(true)).toBe(3600000);
  vi.stubEnv("CODEX_SECURITY_SCAN_CLAWSCAN_TIMEOUT_MS", "123456");
  expect(clawScanTimeoutMs()).toBe(123456);
  expect(clawScanTimeoutMs(true)).toBe(3600000);
});
