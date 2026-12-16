import type {
  PackageSkillSpectorIssue as SkillSpectorIssue,
  PackageSkillSpectorAnalysis as SkillSpectorAnalysis,
  PackageAigFinding as AigFinding,
  PackageAigAnalysis as AigAnalysis,
} from "clawhub-schema";

export type { SkillSpectorAnalysis, AigFinding, AigAnalysis };

import { mkdirSync, readFileSync } from "node:fs";
import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { findPluginBundleManifest, PLUGIN_BUNDLE_MANIFESTS } from "clawhub-schema";
import { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { EndorAnalysis } from "../../convex/lib/endorAnalysis";
import { parseLlmEvalResponse, type LlmEvalDimension } from "../../convex/lib/securityPrompt";
import {
  canAdmitSecurityScan,
  pluginScanBudget,
  securityWorkerDeadline,
} from "../../convex/lib/securityWorkerBudgets";
import { readWorkerAssignment } from "../../packages/clawhub-admin/src/scanAssignments";
import { assertCodexWorkerExecutionAllowed, resolveCodexWorkerHome } from "../codex-worker-guard";
import { materializeVerifiedArtifactFiles } from "../lib/artifactMaterialization";
import {
  CommandFailure,
  runWorkerCommand,
  type WorkerCommandTermination,
} from "../lib/runWorkerCommand";
import { numberFrom, optionalNumberFrom, requireEnv } from "../lib/scriptConfig";
import { createWorkerLogger } from "../lib/workerLogger";
import {
  maskGitHubActionsSecret,
  maskKnownWorkerSecrets,
  redactWorkerPublicErrorMessage,
  redactWorkerPublicText,
  safeWorkerArtifactPathLabel,
} from "../lib/workerRedaction";
import {
  bundledSkillSpectorTerminalContext,
  type BundledSkillSpectorFailureContext,
} from "./bundled-skillspector-diagnostic";
import {
  isTypedScannerJudgeRun,
  isEvidenceOnlyCodexRun,
  type ClawHubProfile,
  validateDecisionsRun,
  validateAigMcpReport,
} from "./clawscan-decisions";
import {
  withClawScanDockerCleanup,
  clawScanDockerEnvironment,
  ClawScanContainerCleanupError,
  hasKnownClawScanChildFinality,
} from "./clawscan-docker-cleanup";
import {
  clawScanExposure,
  type ClawScanExposure,
  noClawScanExposure,
  unknownClawScanExposure,
} from "./clawscan-exposure";
import { assertQualifiedNativeArtifact } from "./clawscan-native-runtime";
import {
  usesWholePluginScanForTarget,
  qualifiedPluginCommand,
  QUALIFIED_PLUGIN_IMAGE,
  assertQualifiedPluginArtifact,
} from "./clawscan-plugin-runtime";
import {
  createClawScanProgressCollector,
  parseClawScanProgress,
  type SafeClawScanProgress,
} from "./clawscan-progress";
import { resolveTemplateScanForTarget } from "./clawscan-template-runtime";
import {
  isEndorPluginScanEnabled,
  runEndorPluginScan,
  type EndorCommandDiagnostic,
} from "./run-endor-plugin-scan";
import {
  calculateSecurityScanWorkerHealthSummary,
  renderSecurityScanWorkerSummaryMarkdown,
  type SecurityScanJobHealth,
  type SecurityScanQueueHealth,
} from "./security-scan-worker-summary";
import {
  configuredClawScanJudgeModel,
  securityScannerEnvironment,
  workerScannerEnvironment,
} from "./securityModelPolicy";
import {
  isAdjudicableSkillSpectorResult,
  isUsableSkillSpectorCompleteBundleChild,
  isUsableSkillSpectorPartial,
  isUsableSkillSpectorReport,
  parseSkillSpectorReport,
} from "./skillSpectorReportPolicy";

export type ClaimedJob = {
  scannerReportsUploadUrl?: string | null;
  job: {
    _id: string;
    leaseToken: string;
    targetKind: "skillVersion" | "packageRelease" | "skillScanRequest";
    source: string;
    hasMaliciousSignal: boolean;
    scanMode?: "endor-report-only";
    attempts?: number;
  };
  target: Record<string, unknown> & {
    files?: Array<{
      path: string;
      url: string;
      size: number;
      sha256: string;
      contentType?: string;
    }>;
    clawpackUrl?: string | null;
    release?: Record<string, unknown> & {
      artifactKind?: "legacy-zip" | "npm-pack";
    };
  };
};

type ClaimedJobLease = ClaimedJob["job"];

export type StoredLlmAnalysis = {
  status: string;
  verdict?: string;
  confidence?: string;
  summary?: string;
  dimensions?: LlmEvalDimension[];
  guidance?: string;
  findings?: string;
  // Legacy configured identity; Decisions uses its validated provider-returned model.
  model?: string;
  checkedAt: number;
};

type SkillSpectorScannerResult = {
  applicable: boolean;
  bundled_reports?: Array<{ rootPath: string; report: unknown }>;
  execution_successful?: true;
  analysis_completeness?: { execution_successful: true; is_complete: false; status: "partial" };
  error?: string;
  filtered_findings: SkillSpectorIssue[];
  issue_count: number;
  metadata?: {
    skillspector_version: string;
  };
  risk_assessment: {
    recommendation?: string;
    score?: number;
    severity?: string;
  };
  status: string;
  summary?: string;
};

type BundledSkillSpectorScanInput = {
  rootPath: string;
  scanPath: string;
};

export type ClawScanCommandDiagnostic = {
  bundledSkillSpector?: {
    failed: true;
    timedOut: boolean;
    exitCode: number | null;
    termination?: WorkerCommandTermination;
    context?: BundledSkillSpectorFailureContext;
  };
  progress?: SafeClawScanProgress[];
  progressCounts?: { retained: number; rejected: number; limited: number };
  termination?: WorkerCommandTermination;
  exposure?: ClawScanExposure;
  args?: string[];
  artifactPath?: string;
  exitCode?: number | null;
  rawArtifact?: string;
  stderr?: string;
  stdout?: string;
  timedOut?: boolean;
  mapping?: {
    skillSpectorReportPolicy?: string;
    judge?: {
      configuredModel?: string;
      outputSchemaSha256?: string;
      promptSha256?: string;
      status?: string;
      verdict?: string;
    };
    scanners?: {
      aigStatus?: string;
      skillspectorStatus?: string;
      staticStatus?: string;
    };
  };
};

type JobDiagnosticInput = {
  clawscan?: ClawScanCommandDiagnostic;
  completedAt: number;
  diagnosticsRoot?: string;
  endor?: EndorCommandDiagnostic;
  error?: string;
  job: ClaimedJob;
  llmAnalysis?: unknown;
  aigAnalysis?: unknown;
  runId?: string;
  skillSpectorAnalysis?: unknown;
  startedAt: number;
  status: "completed" | "failed";
};

type CodexScanWorkerClient = Pick<ConvexHttpClient, "action">;

type ProcessJobResult = {
  completed: boolean;
  hardFailed: boolean;
  retryableFailed: boolean;
  workerMustStop?: boolean;
};

const DEFAULT_BATCH_LIMIT = 4;
const DEFAULT_MAX_RUNTIME_MS = 40 * 60 * 1000;
const DEFAULT_CLAWSCAN_TIMEOUT_MS = 20 * 60 * 1000;
// Share Endor's preparation envelope, not one ClawScan budget across every root.
const MAX_BUNDLED_SKILLSPECTOR_TOTAL_MS = 20 * 60 * 1000;
const REQUIRED_CLAWHUB_SCANNERS = ["clawscan-static", "skillspector", "aig"];
const REQUIRED_CLAWHUB_PACKAGE_SCANNERS = ["clawscan-static", "skillspector"];
const CHILD_RUNTIME_ENV_KEYS = [
  "PATH",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "SYSTEMROOT",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
] as const;

const MAX_DIAGNOSTIC_TEXT_CHARS = 20_000;
const MAX_STORED_SKILLSPECTOR_ISSUES = 25;
const MAX_STORED_SKILLSPECTOR_TEXT_CHARS = 2_000;
const MAX_STORED_SKILLSPECTOR_SHORT_TEXT_CHARS = 512;
const MAX_STORED_AIG_FINDINGS = 25;
const AIG_UNSAFE_BYTECODE_EXTENSIONS = new Set([".pyc", ".pyd", ".pyo"]);
const DEFAULT_LEASE_MS = 60 * 60 * 1000;
const ENDOR_SCAN_FAILED_REASON = "Endor analysis failed. Request a rescan to try again.";
const logger = createWorkerLogger({ name: "security-scan-worker" });

const root = resolve(new URL("../..", import.meta.url).pathname);
const schemaPath = join(root, "scripts/security/codex-scan-output.schema.json");
const DEFAULT_DIAGNOSTICS_ROOT = join(
  root,
  ".artifacts/codex-security-scan",
  process.env.GITHUB_RUN_ID ?? `local-${process.pid}`,
);
const LOCAL_CODEX_HOME = join(root, ".codex/runtime/codex-workers/security-scan");

type ClawHubOutputSchemaContract = {
  allowedConfidence: Set<string>;
  allowedDimensionStatus: Set<string>;
  allowedVerdict: Set<string>;
  requiredDimensionFieldKeys: string[];
  requiredDimensionKeys: string[];
  requiredFindingKeys: string[];
  requiredResultKeys: string[];
};

function readSchemaStringArray(value: unknown, context: string) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${context} was missing`);
  }
  const values = value
    .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
    .filter(Boolean);
  if (values.length !== value.length) {
    throw new Error(`${context} must be a string array`);
  }
  return values;
}

function loadClawHubOutputSchemaContract(path: string): ClawHubOutputSchemaContract {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`Failed to parse output schema at ${path}`, { cause: error });
  }
  const schema = asRecord(parsed);
  const properties = asRecord(schema?.properties);
  const dimensions = asRecord(properties?.dimensions);
  const dimensionProperties = asRecord(dimensions?.properties);
  const requiredDimensionKeys = readSchemaStringArray(
    dimensions?.required,
    "Output schema dimensions.required",
  );
  const firstDimension = asRecord(dimensionProperties?.[requiredDimensionKeys[0] ?? ""]);
  const firstDimensionProperties = asRecord(firstDimension?.properties);
  const dimensionStatus = asRecord(firstDimensionProperties?.status);
  const findings = asRecord(properties?.scan_findings_in_context);
  const findingItems = asRecord(findings?.items);
  const verdictSchema = asRecord(properties?.verdict);
  const confidenceSchema = asRecord(properties?.confidence);

  return {
    allowedConfidence: new Set(
      readSchemaStringArray(confidenceSchema?.enum, "Output schema confidence enum"),
    ),
    allowedDimensionStatus: new Set(
      readSchemaStringArray(dimensionStatus?.enum, "Output schema dimension status enum"),
    ),
    allowedVerdict: new Set(
      readSchemaStringArray(verdictSchema?.enum, "Output schema verdict enum"),
    ),
    requiredDimensionFieldKeys: readSchemaStringArray(
      firstDimension?.required,
      "Output schema dimension required fields",
    ),
    requiredDimensionKeys,
    requiredFindingKeys: readSchemaStringArray(
      findingItems?.required,
      "Output schema finding required fields",
    ),
    requiredResultKeys: readSchemaStringArray(schema?.required, "Output schema required fields"),
  };
}

const CLAWHUB_OUTPUT_SCHEMA_CONTRACT = loadClawHubOutputSchemaContract(schemaPath);

function parseArgs() {
  const args = process.argv.slice(2);
  const get = (name: string) => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
  };
  const laneValue = get("--lane") ?? process.env.CODEX_SECURITY_SCAN_LANE;
  const lane: "priority" | "shared" | "catalog" =
    laneValue === "priority" || laneValue === "catalog" ? laneValue : "shared";
  return {
    batchLimit: numberFrom(
      get("--batch-limit") ?? get("--limit") ?? process.env.CODEX_SECURITY_SCAN_LIMIT,
      DEFAULT_BATCH_LIMIT,
    ),
    maxJobs: optionalNumberFrom(get("--max-jobs") ?? process.env.CODEX_SECURITY_SCAN_MAX_JOBS),
    maxRuntimeMs:
      numberFrom(
        get("--max-runtime-minutes") ?? process.env.CODEX_SECURITY_SCAN_MAX_RUNTIME_MINUTES,
        DEFAULT_MAX_RUNTIME_MS / 60_000,
      ) * 60_000,
    leaseMs:
      numberFrom(
        get("--lease-minutes") ?? process.env.CODEX_SECURITY_SCAN_LEASE_MINUTES,
        DEFAULT_LEASE_MS / 60_000,
      ) * 60_000,
    lane,
    diagnosticsRoot:
      get("--diagnostics-dir") ??
      process.env.CODEX_SECURITY_SCAN_DIAGNOSTICS_DIR ??
      DEFAULT_DIAGNOSTICS_ROOT,
  };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeDiagnosticPathSegment(value: string) {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 160) || "job";
}

function redactDiagnosticText(value: string, maxChars = MAX_DIAGNOSTIC_TEXT_CHARS) {
  return redactWorkerPublicText(value, maxChars);
}

function redactDiagnosticTextUncapped(value: string) {
  return redactDiagnosticText(value, Number.POSITIVE_INFINITY);
}

function redactDiagnosticError(value: string) {
  return redactDiagnosticText(value).replace(
    /(Codex result did not match ClawScan schema)(?::[\s\S]*)?/i,
    "$1: [redacted result body]",
  );
}

function sanitizeWorkerErrorMessage(value: string) {
  return redactWorkerPublicErrorMessage(redactDiagnosticError(value));
}

function redactEvidenceJsonValue(value: unknown, path: string[] = []): unknown {
  if (isDiagnosticSecretPath(path)) return "[redacted-secret]";
  if (typeof value === "string") return redactDiagnosticTextUncapped(value);
  if (Array.isArray(value)) {
    return value.map((entry) => redactEvidenceJsonValue(entry, [...path, "*"]));
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([entryKey, entryValue]) => [
      entryKey,
      redactEvidenceJsonValue(entryValue, [...path, entryKey]),
    ]),
  );
}

function redactEvidenceText(value: string, rootPath: string[]) {
  try {
    return JSON.stringify(redactEvidenceJsonValue(JSON.parse(value), rootPath), null, 2);
  } catch {
    return redactDiagnosticTextUncapped(value);
  }
}

const DIAGNOSTIC_CONTENT_TEXT_KEYS = new Set([
  "codesnippet",
  "content",
  "detail",
  "evidence",
  "explanation",
  "finding",
  "findings",
  "guidance",
  "match",
  "message",
  "note",
  "notes",
  "output",
  "rawresult",
  "recommendation",
  "result",
  "snippet",
  "stderr",
  "stdout",
  "summary",
  "text",
  "userimpact",
]);
const DIAGNOSTIC_PUBLIC_TEXT_PATHS = new Set([
  "clawscanartifact.profile",
  "clawscanartifact.schemaversion",
  "clawscanartifact.judge.status",
  "clawscanartifact.judge.promptpath",
  "clawscanartifact.judge.outputschemapath",
  "clawscanartifact.judge.promptsha",
  "clawscanartifact.judge.outputschemasha",
  "clawscanartifact.judge.result.verdict",
  "clawscanartifact.judge.result.confidence",
  "clawscanartifact.judge.result.summary",
  "clawscanartifact.scanners.*.status",
  "clawscanartifact.scanners.*.outputpath",
  "clawscanmapping.judge.configuredmodel",
  "clawscanmapping.judge.status",
  "clawscanmapping.judge.verdict",
  "clawscanmapping.judge.promptsha256",
  "clawscanmapping.judge.outputschemasha256",
  "clawscanmapping.scanners.aigstatus",
  "clawscanmapping.scanners.skillspectorstatus",
  "clawscanmapping.scanners.staticstatus",
  "llmanalysis.model",
  "llmanalysis.confidence",
  "llmanalysis.status",
  "llmanalysis.verdict",
  "aiganalysis.findings.*.level",
  "aiganalysis.findings.*.ruleid",
  "aiganalysis.scannerversion",
  "aiganalysis.status",
  "skillspectoranalysis.issues.*.issueid",
  "skillspectoranalysis.issues.*.severity",
  "skillspectoranalysis.recommendation",
  "skillspectoranalysis.scannerversion",
  "skillspectoranalysis.severity",
  "skillspectoranalysis.status",
]);
const DIAGNOSTIC_PUBLIC_TEXT_VALUE_PATTERN = /^[A-Za-z0-9_.:@/-]{1,160}$/;

function normalizeDiagnosticKey(key: string) {
  return key.replace(/[_-]/g, "").toLowerCase();
}

function diagnosticPathKey(path: string[]) {
  return path.map((part) => (part === "*" ? part : normalizeDiagnosticKey(part))).join(".");
}

function isDiagnosticContentTextPath(path: string[]) {
  const key = path.at(-1) ?? "";
  return DIAGNOSTIC_CONTENT_TEXT_KEYS.has(normalizeDiagnosticKey(key));
}

function isDiagnosticSecretPath(path: string[]) {
  const key = normalizeDiagnosticKey(path.at(-1) ?? "");
  return /(apikey|authorization|credential|password|secret|token|webhook)/i.test(key);
}

function shouldPreserveDiagnosticText(path: string[], original: string, redacted: string) {
  const key = diagnosticPathKey(path);
  return (
    original === redacted &&
    (DIAGNOSTIC_PUBLIC_TEXT_PATHS.has(key) || key.startsWith("clawscanartifact.env.")) &&
    DIAGNOSTIC_PUBLIC_TEXT_VALUE_PATTERN.test(redacted)
  );
}

function redactDiagnosticValue(value: unknown, path: string[] = []): unknown {
  if (isDiagnosticSecretPath(path)) return "[redacted-secret]";
  if (typeof value === "string") {
    const redacted = redactDiagnosticText(value, 2_000);
    if (shouldPreserveDiagnosticText(path, value, redacted)) return redacted;
    return `[redacted ${redacted.length} chars]`;
  }
  if (Array.isArray(value)) {
    if (isDiagnosticContentTextPath(path)) return `[redacted ${value.length} item(s)]`;
    return value.map((item) => redactDiagnosticValue(item, [...path, "*"]));
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([entryKey, entryValue]) => [
      entryKey,
      redactDiagnosticValue(entryValue, [...path, entryKey]),
    ]),
  );
}

function redactCompleteDiagnosticText(value: string, rootKey: string) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    return JSON.stringify(redactDiagnosticValue(JSON.parse(trimmed), [rootKey]), null, 2);
  } catch {
    // Codex --json writes JSONL. Preserve every line while applying the same secret redaction.
    const lines = value.split("\n");
    if (lines.some((line) => line.trim().startsWith("{"))) {
      return lines
        .map((line) => {
          if (!line.trim()) return line;
          try {
            return JSON.stringify(redactDiagnosticValue(JSON.parse(line), [rootKey]));
          } catch {
            return redactDiagnosticTextUncapped(line);
          }
        })
        .join("\n");
    }
    return redactDiagnosticTextUncapped(value);
  }
}

function normalizedScannerOutputPath(value: string) {
  const normalized = value
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/\/+$/, "");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.split("/").some((segment) => segment === "..") ||
    !/^[A-Za-z0-9._/-]+$/.test(normalized)
  ) {
    return undefined;
  }
  return normalized;
}

type ClawScanScannerOutputReference = {
  scanner: string;
  outputPath: string;
};

function clawScanScannerOutputReferences(rawArtifact: string): ClawScanScannerOutputReference[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawArtifact);
  } catch {
    return [];
  }
  const artifact = asRecord(parsed);
  const scanners = asRecord(artifact?.scanners);
  if (!scanners) return [];
  const references: ClawScanScannerOutputReference[] = [];
  for (const [scanner, value] of Object.entries(scanners)) {
    const scannerRecord = asRecord(value);
    const outputPath =
      readString(scannerRecord ?? {}, ["outputPath", "output_path", "outputpath"]) ?? undefined;
    if (outputPath) {
      references.push({ scanner, outputPath });
    }
  }
  return references;
}

function safeScannerOutputSourcePath(artifactPath: string, relativeOutputPath: string) {
  const artifactDir = resolve(dirname(artifactPath));
  const source = resolve(artifactDir, relativeOutputPath);
  if (!source.startsWith(`${artifactDir}/`) && source !== artifactDir) {
    throw new Error(
      `Unsafe scanner output path: ${safeWorkerArtifactPathLabel(relativeOutputPath)}`,
    );
  }
  return source;
}

type CopiedScannerOutputDiagnostic = {
  scanner: string;
  outputPath: string;
  diagnosticPath?: string;
  status: "copied" | "missing" | "skipped";
};

async function copyClawScanScannerOutputs(input: {
  artifactPath: string;
  rawArtifact: string;
  jobDir: string;
}): Promise<CopiedScannerOutputDiagnostic[]> {
  const references = clawScanScannerOutputReferences(input.rawArtifact);
  const copied: CopiedScannerOutputDiagnostic[] = [];
  for (const reference of references) {
    const normalizedOutputPath = normalizedScannerOutputPath(reference.outputPath);
    if (!normalizedOutputPath) {
      copied.push({
        scanner: reference.scanner,
        outputPath: safeWorkerArtifactPathLabel(reference.outputPath),
        status: "skipped",
      });
      continue;
    }
    const sourcePath = safeScannerOutputSourcePath(input.artifactPath, normalizedOutputPath);
    if (!(await fileExists(sourcePath))) {
      copied.push({
        scanner: reference.scanner,
        outputPath: normalizedOutputPath,
        status: "missing",
      });
      continue;
    }
    const diagnosticPath = join("clawscan-scanner-outputs", normalizedOutputPath);
    const destinationPath = join(input.jobDir, diagnosticPath);
    await mkdir(dirname(destinationPath), { recursive: true });
    const scannerOutput = await readFile(sourcePath, "utf8");
    const redactedOutput = redactEvidenceText(scannerOutput, [
      "clawscanScannerOutput",
      reference.scanner,
    ]);
    await writeFile(
      destinationPath,
      redactedOutput.endsWith("\n") ? redactedOutput : `${redactedOutput}\n`,
    );
    copied.push({
      diagnosticPath,
      outputPath: normalizedOutputPath,
      scanner: reference.scanner,
      status: "copied",
    });
  }
  return copied;
}

function pickIdentity(record: unknown, fields: string[]) {
  if (!record || typeof record !== "object") return undefined;
  const source = record as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  for (const field of fields) {
    if (source[field] !== undefined) picked[field] = source[field];
  }
  return Object.keys(picked).length > 0 ? picked : undefined;
}

function sanitizedTargetForDiagnostic(target: ClaimedJob["target"]) {
  return {
    skill: pickIdentity(target.skill, ["_id", "slug", "displayName", "name"]),
    version: pickIdentity(target.version, ["_id", "version", "sha256hash"]),
    package: pickIdentity(target.package, ["_id", "name", "normalizedName"]),
    release: pickIdentity(target.release, ["_id", "version", "integritySha256"]),
    files: target.files?.map(({ url: _url, ...file }) => ({
      ...file,
      path: safeWorkerArtifactPathLabel(file.path),
    })),
    clawpackUrl: Boolean(target.clawpackUrl),
    trustedOpenClawPlugin: target.trustedOpenClawPlugin,
  };
}

function sanitizedJobForArtifactContext(job: ClaimedJob["job"]) {
  const { leaseToken: _leaseToken, ...safeJob } = job;
  return safeJob;
}

function sanitizedTargetForArtifactContext(target: ClaimedJob["target"]) {
  const { clawpackUrl, files, job: _job, release, ...safeTarget } = target;
  // Endor is report-only; keep earlier results out of the judge's metadata.
  const { endorAnalysis: _storedEndorAnalysis, ...currentRelease } = release ?? {};
  return {
    ...safeTarget,
    ...(release ? { release: currentRelease } : {}),
    files: files?.map(({ url: _url, ...file }) => file),
    clawpackUrl: Boolean(clawpackUrl),
  };
}

function artifactMetadata(job: ClaimedJob) {
  return {
    job: sanitizedJobForArtifactContext(job.job),
    target: sanitizedTargetForArtifactContext(job.target),
    policy: {
      maliciousSignalHold:
        "if malicious signals held the artifact, Codex decides whether to release or hide",
      openclawPluginTrust:
        "plugins under @openclaw owned by the OpenClaw publisher are trusted unless artifact evidence proves malicious behavior",
    },
  };
}

async function writeDiagnosticText(
  jobDir: string,
  fileName: string,
  value: string | undefined,
  rootKey: string,
  options?: {
    maxChars?: number;
    preRedacted?: boolean;
    structured?: boolean;
  },
) {
  if (value === undefined) return undefined;
  const redacted =
    options?.preRedacted === true
      ? value
      : options?.structured === false
        ? redactDiagnosticText(value, options.maxChars)
        : redactCompleteDiagnosticText(value, rootKey);
  const bounded =
    options?.structured !== false && options?.maxChars !== undefined
      ? redactDiagnosticText(redacted, options.maxChars)
      : redacted;
  await writeFile(join(jobDir, fileName), bounded.endsWith("\n") ? bounded : `${bounded}\n`);
  return fileName;
}

export async function writeJobDiagnostic(input: JobDiagnosticInput) {
  if (!input.diagnosticsRoot) return;
  const jobDir = join(input.diagnosticsRoot, safeDiagnosticPathSegment(input.job.job._id));
  await mkdir(jobDir, { recursive: true });

  const clawscanStdoutPath = await writeDiagnosticText(
    jobDir,
    "clawscan.stdout.redacted.log",
    input.clawscan?.stdout,
    "clawscanStdout",
    { maxChars: MAX_DIAGNOSTIC_TEXT_CHARS },
  );
  const clawscanStderrPath = await writeDiagnosticText(
    jobDir,
    "clawscan.stderr.redacted.log",
    input.clawscan?.stderr,
    "clawscanStderr",
    { maxChars: MAX_DIAGNOSTIC_TEXT_CHARS },
  );
  const clawscanArtifactPath = await writeDiagnosticText(
    jobDir,
    "clawscan-artifact.redacted.json",
    input.clawscan?.rawArtifact
      ? redactEvidenceText(input.clawscan.rawArtifact, ["clawscanArtifact"])
      : undefined,
    "clawscanArtifact",
    {
      maxChars: Number.POSITIVE_INFINITY,
      preRedacted: true,
      structured: false,
    },
  );
  const clawscanProgressPath = input.clawscan?.progress ? "clawscan.progress.jsonl" : undefined;
  if (clawscanProgressPath) {
    await writeFile(
      join(jobDir, clawscanProgressPath),
      input.clawscan!.progress!.map((event) => JSON.stringify(event)).join("\n") + "\n",
    );
  }
  const clawscanScannerOutputs =
    input.clawscan?.rawArtifact && input.clawscan?.artifactPath
      ? await copyClawScanScannerOutputs({
          artifactPath: input.clawscan.artifactPath,
          jobDir,
          rawArtifact: input.clawscan.rawArtifact,
        })
      : [];
  const endorStdoutPath = await writeDiagnosticText(
    jobDir,
    "endor.stdout.redacted.log",
    input.endor?.stdout,
    "endorStdout",
    { maxChars: MAX_DIAGNOSTIC_TEXT_CHARS },
  );
  const endorStderrPath = await writeDiagnosticText(
    jobDir,
    "endor.stderr.redacted.log",
    input.endor?.stderr,
    "endorStderr",
    { maxChars: MAX_DIAGNOSTIC_TEXT_CHARS },
  );

  const diagnostic = {
    completedAt: input.completedAt,
    durationMs: input.completedAt - input.startedAt,
    error: input.error ? redactDiagnosticError(input.error) : undefined,
    job: {
      attempts: input.job.job.attempts,
      hasMaliciousSignal: input.job.job.hasMaliciousSignal,
      id: input.job.job._id,
      source: input.job.job.source,
      targetKind: input.job.job.targetKind,
    },
    llmAnalysis: redactDiagnosticValue(input.llmAnalysis, ["llmAnalysis"]),
    aigAnalysis: redactDiagnosticValue(input.aigAnalysis, ["aigAnalysis"]),
    runId: input.runId,
    clawscan: input.clawscan
      ? {
          ...(asRecord(redactDiagnosticValue(input.clawscan, ["clawscan"])) ?? {}),
          mapping: input.clawscan.mapping
            ? redactDiagnosticValue(input.clawscan.mapping, ["clawscanMapping"])
            : undefined,
        }
      : undefined,
    skillSpectorAnalysis: redactDiagnosticValue(input.skillSpectorAnalysis, [
      "skillSpectorAnalysis",
    ]),
    startedAt: input.startedAt,
    status: input.status,
    target: sanitizedTargetForDiagnostic(input.job.target),
    clawscanResult: {
      bundledSkillSpector: input.clawscan?.bundledSkillSpector,
      progressPath: clawscanProgressPath,
      progressCounts: input.clawscan?.progressCounts,
      termination: input.clawscan?.termination,
      exposure: input.clawscan?.exposure ?? unknownClawScanExposure(),
      args: input.clawscan?.args,
      exitCode: input.clawscan?.exitCode,
      mapping: input.clawscan?.mapping
        ? redactDiagnosticValue(input.clawscan.mapping, ["clawscanMapping"])
        : undefined,
      rawArtifactPath: clawscanArtifactPath,
      scannerOutputFiles: clawscanScannerOutputs,
      stderrPath: clawscanStderrPath,
      stdoutPath: clawscanStdoutPath,
    },
    endorResult: input.endor
      ? {
          args: input.endor.args,
          error: input.endor.error ? redactDiagnosticText(input.endor.error) : undefined,
          exitCode: input.endor.exitCode,
          stderrPath: endorStderrPath,
          stdoutPath: endorStdoutPath,
          timedOut: input.endor.timedOut,
        }
      : undefined,
  };

  await writeFile(join(jobDir, "diagnostic.json"), `${JSON.stringify(diagnostic, null, 2)}\n`);
}

function artifactDownloadDescription(kind: "file" | "clawpack", artifactPath: string) {
  const safePath = safeWorkerArtifactPathLabel(artifactPath);
  return kind === "file" ? `artifact file ${safePath}` : `artifact tarball ${safePath}`;
}

async function download(url: string, artifact: { kind: "file" | "clawpack"; path: string }) {
  maskGitHubActionsSecret(url);
  const description = artifactDownloadDescription(artifact.kind, artifact.path);
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    throw new Error(`Download failed for ${description}: network error`, {
      cause: new Error("network error"),
    });
  }
  if (!response.ok) throw new Error(`Download failed ${response.status} for ${description}`);
  return Buffer.from(await response.arrayBuffer());
}

export async function writeArtifactWorkspace(job: ClaimedJob, workspace: string) {
  await mkdir(join(workspace, "artifact"), { recursive: true });
  await writeFile(
    join(workspace, "metadata.json"),
    `${JSON.stringify(artifactMetadata(job), null, 2)}\n`,
  );

  await materializeVerifiedArtifactFiles({
    artifactRoot: join(workspace, "artifact"),
    files: job.target.files ?? [],
    download: async (file) => await download(file.url, { kind: "file", path: file.path }),
  });

  // Legacy ZIP releases are already materialized above as individually verified files.
  // Their archival copy is not an npm tarball and makes GNU tar fail before scanning.
  const clawpackUrl =
    job.target.release?.artifactKind === "legacy-zip" ? null : job.target.clawpackUrl;
  if (clawpackUrl) {
    const tarballPath = join(workspace, "artifact.tgz");
    await writeFile(
      tarballPath,
      await download(clawpackUrl, { kind: "clawpack", path: "artifact.tgz" }),
    );
    const listing = await runCommand("tar", ["-tzf", tarballPath], {
      cwd: workspace,
      timeoutMs: 60_000,
    });
    for (const entry of listing.stdout.split("\n").filter(Boolean)) {
      if (entry.startsWith("/") || entry.split("/").includes("..")) {
        throw new Error(`Unsafe tarball entry: ${entry}`);
      }
      // Upload validation admits directory entries anywhere, but only package/
      // content is installable. A stray top-level entry (for example a mode-000
      // .git) would land beside the scan root and is never what users install.
      if (entry !== "package" && !entry.startsWith("package/")) {
        throw new Error(`Tarball entry outside package/: ${entry}`);
      }
    }
    const verboseListing = await runCommand("tar", ["-tvzf", tarballPath], {
      cwd: workspace,
      timeoutMs: 60_000,
    });
    if (verboseListing.stdout.split("\n").some((line) => /^[lh]/.test(line))) {
      throw new Error("Refusing to extract tarball containing links");
    }
    await runCommand("tar", ["-xzf", tarballPath, "-C", join(workspace, "artifact")], {
      cwd: workspace,
      timeoutMs: 60_000,
    });
    // tar restores archive modes. A mode-000 package/ hides package.json, which
    // silently moved the scan root to artifact/ and made scanners fail on
    // unreadable entries; scanners must read every file this private copy holds.
    await grantOwnerAccess(join(workspace, "artifact", "package"));
  }
}

async function grantOwnerAccess(path: string) {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info || info.isSymbolicLink()) return;
  if (info.isDirectory()) {
    // Fix the directory before listing it: a mode-000 directory cannot be read.
    await chmod(path, (info.mode & 0o7777) | 0o700);
    for (const name of await readdir(path)) await grantOwnerAccess(join(path, name));
    return;
  }
  if (info.isFile()) await chmod(path, (info.mode & 0o7777) | 0o600);
}

async function fileExists(path: string) {
  try {
    await readFile(path);
    return true;
  } catch {
    return false;
  }
}

function codexEnv(workspace: string) {
  const env: NodeJS.ProcessEnv = {
    CLAWSCAN_PROGRESS: "1",
    CLAWSCAN_CHILD_PROGRESS: "1",
    NO_COLOR: "1",
    SKILLSPECTOR_PROVIDER: process.env.SKILLSPECTOR_PROVIDER || "openai",
    TEMP: workspace,
    TMP: workspace,
    TMPDIR: workspace,
  };
  for (const key of CHILD_RUNTIME_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  Object.assign(env, workerScannerEnvironment(process.env));
  const codexHome = resolveCodexWorkerHome(process.env, LOCAL_CODEX_HOME);
  if (codexHome) {
    mkdirSync(codexHome, { recursive: true });
    env.CODEX_HOME = codexHome;
  }
  return env;
}

async function runCommand(
  command: string,
  args: string[],
  options: {
    cwd: string;
    input?: string;
    omitEnv?: string[];
    discardStderr?: boolean;
    timeoutMs: number;
    onStderrChunk?: (chunk: Buffer) => void;
    onTermination?: (termination: WorkerCommandTermination) => void;
    cleanupProcessGroup?: boolean;
    signal?: AbortSignal;
    skillspectorMaxLlmConcurrency?: number;
  },
) {
  const env = codexEnv(options.cwd);
  for (const name of options.omitEnv ?? []) delete env[name];
  if (options.skillspectorMaxLlmConcurrency !== undefined) {
    env.SKILLSPECTOR_MAX_LLM_CONCURRENCY = String(options.skillspectorMaxLlmConcurrency);
  }
  return await runWorkerCommand(command, args, {
    cwd: options.cwd,
    env,
    input: options.input,
    discardStderr: options.discardStderr,
    timeoutMs: options.timeoutMs,
    onStderrChunk: options.onStderrChunk,
    onTermination: options.onTermination,
    cleanupProcessGroup: options.cleanupProcessGroup,
    signal: options.signal,
  });
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readField(record: Record<string, unknown>, names: string[]) {
  for (const name of names) {
    if (record[name] !== undefined && record[name] !== null) return record[name];
  }
  return undefined;
}

function readString(record: Record<string, unknown>, names: string[]) {
  const value = readField(record, names);
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function readNumber(record: Record<string, unknown>, names: string[]) {
  const value = readField(record, names);
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value.replace(/%$/, "").trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function readNestedRecord(record: Record<string, unknown>, names: string[]) {
  const value = readField(record, names);
  return asRecord(value);
}

function readStringFromNested(
  record: Record<string, unknown>,
  nestedNames: string[],
  fieldNames: string[],
) {
  const nested = readNestedRecord(record, nestedNames);
  return nested ? readString(nested, fieldNames) : undefined;
}

function readNumberFromNested(
  record: Record<string, unknown>,
  nestedNames: string[],
  fieldNames: string[],
) {
  const nested = readNestedRecord(record, nestedNames);
  return nested ? readNumber(nested, fieldNames) : undefined;
}

function normalizeConfidence(value: number | undefined) {
  if (value === undefined) return undefined;
  if (value > 1) return Math.max(0, Math.min(1, value / 100));
  return Math.max(0, Math.min(1, value));
}

function normalizeSkillSpectorIssue(input: unknown, index: number): SkillSpectorIssue | null {
  const record = asRecord(input);
  if (!record) return null;
  const issueId =
    readString(record, ["rule_id", "ruleId", "issue_id", "issueId", "id", "pattern_id"]) ??
    `skillspector-${index + 1}`;
  const pattern = readString(record, [
    "pattern",
    "rule_name",
    "ruleName",
    "name",
    "title",
    "message",
  ]);
  const severity = (
    readString(record, ["severity", "risk_severity", "level"]) ?? "UNKNOWN"
  ).toUpperCase();
  const explanation =
    readString(record, ["explanation", "message", "description", "reason", "details"]) ??
    pattern ??
    issueId;
  const confidence = normalizeConfidence(readNumber(record, ["confidence", "score"]));
  const file =
    readString(record, ["file", "file_path", "filePath", "path"]) ??
    readStringFromNested(record, ["location"], ["file", "path"]);
  const startLine =
    readNumber(record, ["line", "line_number", "lineNumber", "start_line", "startLine"]) ??
    readNumberFromNested(record, ["location"], ["line", "start_line", "startLine"]);
  const endLine =
    readNumber(record, ["end_line", "endLine"]) ??
    readNumberFromNested(record, ["location"], ["end_line", "endLine"]);
  return {
    issueId,
    category: readString(record, ["category", "analyzer", "type"]),
    pattern,
    severity,
    confidence,
    file,
    startLine,
    endLine,
    explanation,
    remediation: readString(record, ["remediation", "recommendation", "fix", "mitigation"]),
    finding: readString(record, ["finding", "match", "evidence"]),
    codeSnippet: readString(record, ["code_snippet", "codeSnippet", "snippet"]),
  };
}

function truncateStoredSkillSpectorText(
  value: string | undefined,
  maxChars = MAX_STORED_SKILLSPECTOR_TEXT_CHARS,
) {
  if (value === undefined) return undefined;
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n...[truncated ${value.length - maxChars} chars]`;
}

function compactSkillSpectorIssue(issue: SkillSpectorIssue): SkillSpectorIssue {
  return {
    issueId:
      truncateStoredSkillSpectorText(issue.issueId, MAX_STORED_SKILLSPECTOR_SHORT_TEXT_CHARS) ??
      "skillspector-issue",
    category: truncateStoredSkillSpectorText(
      issue.category,
      MAX_STORED_SKILLSPECTOR_SHORT_TEXT_CHARS,
    ),
    pattern: truncateStoredSkillSpectorText(
      issue.pattern,
      MAX_STORED_SKILLSPECTOR_SHORT_TEXT_CHARS,
    ),
    severity:
      truncateStoredSkillSpectorText(issue.severity, MAX_STORED_SKILLSPECTOR_SHORT_TEXT_CHARS) ??
      "UNKNOWN",
    confidence: issue.confidence,
    file: truncateStoredSkillSpectorText(issue.file, MAX_STORED_SKILLSPECTOR_SHORT_TEXT_CHARS),
    startLine: issue.startLine,
    endLine: issue.endLine,
    explanation:
      truncateStoredSkillSpectorText(issue.explanation) ??
      "SkillSpector reported this issue without additional explanation.",
    remediation: truncateStoredSkillSpectorText(issue.remediation),
    finding: truncateStoredSkillSpectorText(issue.finding),
    codeSnippet: truncateStoredSkillSpectorText(issue.codeSnippet),
  };
}

function normalizeSkillSpectorStatus(params: {
  rawStatus?: string;
  recommendation?: string;
  score?: number;
  issueCount: number;
}) {
  const rawStatus = params.rawStatus?.trim().toLowerCase();
  if (rawStatus) {
    if (rawStatus === "benign" || rawStatus === "safe") return "clean";
    if (["clean", "suspicious", "malicious", "error", "failed"].includes(rawStatus)) {
      return rawStatus;
    }
  }
  const recommendation = params.recommendation?.trim().toLowerCase() ?? "";
  if (recommendation.includes("safe")) return "clean";
  if (params.issueCount > 0) return "suspicious";
  if (typeof params.score === "number" && params.score > 20) return "suspicious";
  return "clean";
}

export function normalizeSkillSpectorAnalysis(
  raw: string,
  checkedAt = Date.now(),
): SkillSpectorAnalysis {
  const parsed = JSON.parse(raw) as unknown;
  const record = asRecord(parsed);
  if (!record) {
    return {
      status: "error",
      issueCount: 0,
      issues: [],
      error: "SkillSpector returned a non-object JSON report.",
      checkedAt,
    };
  }
  const rawIssues = readField(record, [
    "filtered_findings",
    "filteredFindings",
    "findings",
    "issues",
    "vulnerabilities",
  ]);
  const rawIssueList = Array.isArray(rawIssues) ? rawIssues : [];
  const issues = rawIssueList
    .slice(0, MAX_STORED_SKILLSPECTOR_ISSUES)
    .map((issue, index) => normalizeSkillSpectorIssue(issue, index))
    .filter((issue): issue is SkillSpectorIssue => Boolean(issue))
    .map(compactSkillSpectorIssue);
  const score =
    readNumber(record, ["risk_score", "riskScore", "score"]) ??
    readNumberFromNested(record, ["risk_assessment", "riskAssessment"], ["score"]);
  const severity =
    readString(record, ["risk_severity", "riskSeverity", "severity"]) ??
    readStringFromNested(record, ["risk_assessment", "riskAssessment"], ["severity"]);
  const recommendation =
    readString(record, ["risk_recommendation", "riskRecommendation", "recommendation"]) ??
    readStringFromNested(
      record,
      ["risk_assessment", "riskAssessment"],
      ["recommendation", "risk_recommendation", "riskRecommendation"],
    );
  const issueCount =
    readNumber(record, ["issue_count", "issueCount", "finding_count", "findingCount"]) ??
    rawIssueList.length;
  const completeness = asRecord(record.analysis_completeness ?? record.analysisCompleteness);
  const completenessStatus = readString(completeness ?? {}, ["status"]);
  // Inspection completeness is provenance, independent of the existing risk status.
  const inspectionStatus =
    completeness?.is_complete === false ||
    completeness?.isComplete === false ||
    completenessStatus === "partial" ||
    completenessStatus === "incomplete"
      ? "partial"
      : completeness?.is_complete === true ||
          completeness?.isComplete === true ||
          completenessStatus === "completed" ||
          completenessStatus === "complete"
        ? "completed"
        : undefined;
  const incomplete =
    completeness?.is_complete === false ||
    completeness?.isComplete === false ||
    ["partial", "incomplete", "failed"].includes(readString(completeness ?? {}, ["status"]) ?? "");
  const normalizedStatus = normalizeSkillSpectorStatus({
    rawStatus: readString(record, ["status"]),
    recommendation,
    score,
    issueCount,
  });
  return {
    status: normalizedStatus === "clean" && incomplete ? "suspicious" : normalizedStatus,
    ...(inspectionStatus ? { inspectionStatus } : {}),
    score,
    severity,
    recommendation,
    issueCount,
    issues,
    scannerVersion: truncateStoredSkillSpectorText(
      readString(record, ["scanner_version", "scannerVersion", "version"]) ??
        readStringFromNested(
          record,
          ["metadata"],
          ["skillspector_version", "skillspectorVersion", "version"],
        ),
      MAX_STORED_SKILLSPECTOR_SHORT_TEXT_CHARS,
    ),
    summary: truncateStoredSkillSpectorText(readString(record, ["summary", "analysis"])),
    checkedAt,
  };
}

function normalizeAigPrediction(value: unknown) {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (["clean", "benign", "safe", "pass", "passed"].includes(normalized)) return "clean";
  if (["malicious", "unsafe", "block", "blocked"].includes(normalized)) return "malicious";
  if (["suspicious", "review", "warning", "warn"].includes(normalized)) return "suspicious";
  return undefined;
}

function aigPredictionFromProperties(value: unknown) {
  const properties = asRecord(value);
  if (!properties) return undefined;
  for (const key of ["prediction", "verdict", "judgment", "status"]) {
    const prediction = normalizeAigPrediction(properties[key]);
    if (prediction) return prediction;
  }
  return undefined;
}

function sarifMessageText(value: unknown) {
  if (typeof value === "string") return value.trim() || undefined;
  return readString(asRecord(value) ?? {}, ["text", "markdown"]);
}

function aigResultMessage(result: Record<string, unknown>, ruleName?: string) {
  const message = asRecord(result.message);
  const title =
    readString(message ?? {}, ["text", "markdown"]) ??
    readString(result, ["message"]) ??
    ruleName ??
    readString(result, ["ruleId", "rule_id"]) ??
    "A.I.G reported a security finding.";
  const description =
    readString(asRecord(result.properties) ?? {}, ["description"]) ??
    readString(result, ["description"]);
  if (!description || description === title) return title;
  return /[.!?]$/.test(title) ? `${title} ${description}` : `${title}: ${description}`;
}

function aigResultTitle(result: Record<string, unknown>, ruleName?: string) {
  const message = asRecord(result.message);
  return (
    readString(message ?? {}, ["text", "markdown"]) ??
    readString(result, ["message"]) ??
    ruleName ??
    readString(result, ["ruleId", "rule_id"]) ??
    "A.I.G reported a security finding."
  );
}

function aigResultDescription(result: Record<string, unknown>) {
  return (
    readString(asRecord(result.properties) ?? {}, ["description"]) ??
    readString(result, ["description"])
  );
}

function readSarifLineNumber(region: Record<string, unknown>, keys: string[]) {
  const value = readNumber(region, keys);
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function normalizeAigFinding(
  input: unknown,
  index: number,
  ruleNames: ReadonlyMap<string, string>,
): AigFinding | null {
  const result = asRecord(input);
  if (!result) return null;
  const ruleId = readString(result, ["ruleId", "rule_id"]) ?? `AIG-${index + 1}`;
  const location = Array.isArray(result.locations) ? asRecord(result.locations[0]) : undefined;
  const physicalLocation = asRecord(location?.physicalLocation);
  const artifactLocation = asRecord(physicalLocation?.artifactLocation);
  const region = asRecord(physicalLocation?.region);
  const properties = asRecord(result.properties);
  const firstFix = Array.isArray(result.fixes) ? asRecord(result.fixes[0]) : undefined;
  const remediation =
    readString(properties ?? {}, ["remediation", "recommendation", "mitigation", "fix"]) ??
    sarifMessageText(firstFix?.description) ??
    sarifMessageText(firstFix?.message);
  const title = truncateStoredSkillSpectorText(aigResultTitle(result, ruleNames.get(ruleId)));
  const description = truncateStoredSkillSpectorText(aigResultDescription(result));
  return {
    ruleId:
      truncateStoredSkillSpectorText(ruleId, MAX_STORED_SKILLSPECTOR_SHORT_TEXT_CHARS) ??
      `AIG-${index + 1}`,
    level:
      truncateStoredSkillSpectorText(
        readString(result, ["level"]) ?? readString(properties ?? {}, ["severity"]),
        MAX_STORED_SKILLSPECTOR_SHORT_TEXT_CHARS,
      ) ?? "warning",
    message:
      truncateStoredSkillSpectorText(aigResultMessage(result, ruleNames.get(ruleId))) ??
      "A.I.G reported a security finding.",
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    file: truncateStoredSkillSpectorText(
      readString(artifactLocation ?? {}, ["uri", "path"]),
      MAX_STORED_SKILLSPECTOR_SHORT_TEXT_CHARS,
    ),
    startLine: readSarifLineNumber(region ?? {}, ["startLine", "start_line"]),
    endLine: readSarifLineNumber(region ?? {}, ["endLine", "end_line"]),
    remediation: truncateStoredSkillSpectorText(remediation),
  };
}

export function normalizeAigAnalysis(raw: string, checkedAt = Date.now()): AigAnalysis {
  const parsed = JSON.parse(raw) as unknown;
  const document = asRecord(parsed);
  if (!document || readString(document, ["version"]) !== "2.1.0" || !Array.isArray(document.runs)) {
    return {
      status: "error",
      issueCount: 0,
      findings: [],
      error: "A.I.G returned invalid SARIF 2.1.0 output.",
      checkedAt,
    };
  }

  if (document.runs.length === 0) {
    return {
      status: "error",
      issueCount: 0,
      findings: [],
      error: "A.I.G SARIF output did not contain a run.",
      checkedAt,
    };
  }
  const runs: Record<string, unknown>[] = [];
  for (const rawRun of document.runs) {
    const run = asRecord(rawRun);
    const driver = asRecord(asRecord(run?.tool)?.driver);
    if (!run || readString(driver ?? {}, ["name"]) !== "aig-skill-scan") continue;
    if (!Array.isArray(run.results)) {
      return {
        status: "error",
        issueCount: 0,
        findings: [],
        error: "A.I.G SARIF output did not contain a valid aig-skill-scan run.",
        checkedAt,
      };
    }
    if (
      Array.isArray(run.invocations) &&
      run.invocations.some((invocation) => asRecord(invocation)?.executionSuccessful === false)
    ) {
      return {
        status: "error",
        issueCount: 0,
        findings: [],
        error: "A.I.G SARIF output reported an unsuccessful invocation.",
        checkedAt,
      };
    }
    runs.push(run);
  }
  if (runs.length === 0) {
    return {
      status: "error",
      issueCount: 0,
      findings: [],
      error: "A.I.G SARIF output did not contain a valid aig-skill-scan run.",
      checkedAt,
    };
  }
  const ruleNames = new Map<string, string>();
  let scannerVersion: string | undefined;
  const rawResults: unknown[] = [];
  let prediction = aigPredictionFromProperties(document.properties);

  for (const run of runs) {
    const driver = asRecord(asRecord(run.tool)?.driver);
    scannerVersion ??= readString(driver ?? {}, ["version", "semanticVersion"]);
    const rules = Array.isArray(driver?.rules) ? driver.rules : [];
    for (const rawRule of rules) {
      const rule = asRecord(rawRule);
      if (!rule) continue;
      const id = readString(rule, ["id"]);
      const name = readString(rule, ["name", "shortDescription"]);
      if (id && name) ruleNames.set(id, name);
    }
    prediction ??= aigPredictionFromProperties(run.properties);
    if (Array.isArray(run.results)) rawResults.push(...run.results);
  }

  for (const rawResult of rawResults) {
    prediction ??= aigPredictionFromProperties(asRecord(rawResult)?.properties);
  }
  if (!prediction) {
    prediction = rawResults.length > 0 ? "suspicious" : "clean";
  }

  if (rawResults.some((result) => !asRecord(result))) {
    return {
      status: "error",
      issueCount: 0,
      findings: [],
      error: "A.I.G SARIF output contained a malformed result.",
      checkedAt,
    };
  }

  const findings = rawResults
    .slice(0, MAX_STORED_AIG_FINDINGS)
    .map((result, index) => normalizeAigFinding(result, index, ruleNames))
    .filter((finding): finding is AigFinding => Boolean(finding));
  const issueCount = rawResults.length;
  return {
    status: prediction,
    issueCount,
    findings,
    scannerVersion: truncateStoredSkillSpectorText(
      scannerVersion,
      MAX_STORED_SKILLSPECTOR_SHORT_TEXT_CHARS,
    ),
    summary: `A.I.G reported ${issueCount} ${issueCount === 1 ? "finding" : "findings"}.`,
    checkedAt,
  };
}

export function assertAigFilePathsHaveNoCompiledPython(filePaths: readonly string[]) {
  for (const filePath of filePaths) {
    if (AIG_UNSAFE_BYTECODE_EXTENSIONS.has(extname(filePath).toLowerCase())) {
      throw new Error(
        "A.I.G 0.2.1 cannot safely inspect packaged Python bytecode; remove .pyc, .pyo, and .pyd files before publishing (CVE-2026-84809).",
      );
    }
  }
}

function verdictToStatus(verdict: string) {
  return verdict === "benign" ? "clean" : verdict;
}

function toStoredLlmAnalysis(
  parsed: NonNullable<ReturnType<typeof parseLlmEvalResponse>>,
  checkedAt = Date.now(),
  model?: string,
) {
  return {
    ...(model ? { model } : {}),
    status: verdictToStatus(parsed.verdict),
    verdict: parsed.verdict,
    confidence: parsed.confidence,
    summary: parsed.summary,
    dimensions: parsed.dimensions,
    guidance: parsed.guidance,
    findings: parsed.findings || undefined,
    checkedAt,
  };
}

export function clawScanTimeoutMs(wholePlugin = false) {
  if (wholePlugin) return pluginScanBudget.subprocessMs;
  const parsed = Number(process.env.CODEX_SECURITY_SCAN_CLAWSCAN_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_CLAWSCAN_TIMEOUT_MS;
}

function normalizedBundledSkillRoot(value: unknown) {
  if (typeof value !== "string") return null;
  const normalized = value
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/\/+$/, "");
  if (
    !normalized ||
    normalized === "." ||
    normalized.startsWith("/") ||
    normalized.split("/").some((segment) => segment === "..")
  ) {
    return null;
  }
  return normalized;
}

function bundledSkillRootsForJob(job: ClaimedJob) {
  if (job.job.targetKind !== "packageRelease") return [];
  const release = asRecord(job.target.release);
  const pluginManifestSummary = asRecord(release?.pluginManifestSummary);
  const bundledSkills = pluginManifestSummary?.bundledSkills;
  if (!Array.isArray(bundledSkills)) return [];
  return [
    ...new Set(
      bundledSkills
        .map((skill) => normalizedBundledSkillRoot(asRecord(skill)?.rootPath))
        .filter((rootPath): rootPath is string => Boolean(rootPath)),
    ),
  ].sort();
}

export async function resolveBundledSkillSpectorScanInputs(workspace: string, job: ClaimedJob) {
  if (job.job.targetKind !== "packageRelease") return [];
  const packageRoot = await resolveScanArtifactRoot(workspace, job);
  const artifactRoot = resolve(workspace, packageRoot);
  return bundledSkillRootsForJob(job)
    .map((rootPath) => {
      const skillRoot = resolve(artifactRoot, rootPath);
      return skillRoot.startsWith(`${artifactRoot}${sep}`)
        ? { rootPath, scanPath: join(packageRoot, rootPath) }
        : null;
    })
    .filter((input): input is BundledSkillSpectorScanInput => Boolean(input));
}

function packageRelativeSkillSpectorIssueFile(rootPath: string, file: string) {
  const normalized = file
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "");
  if (normalized === rootPath || normalized.startsWith(`${rootPath}/`)) return normalized;
  const rootedSuffix = `/${rootPath}/`;
  const rootedIndex = normalized.lastIndexOf(rootedSuffix);
  if (rootedIndex >= 0) return normalized.slice(rootedIndex + 1);
  const relative = normalized
    .split("/")
    .filter((segment) => segment && segment !== "." && segment !== "..")
    .join("/");
  return relative ? `${rootPath}/${relative}` : rootPath;
}

function prefixSkillSpectorFindingPaths(
  analysis: SkillSpectorAnalysis,
  rootPath: string,
): SkillSpectorAnalysis {
  return {
    ...analysis,
    issues: analysis.issues.map((issue) =>
      issue.file
        ? {
            ...issue,
            file: packageRelativeSkillSpectorIssueFile(rootPath, issue.file),
          }
        : issue,
    ),
  };
}

function compareSkillSpectorIssues(left: SkillSpectorIssue, right: SkillSpectorIssue) {
  return JSON.stringify(left).localeCompare(JSON.stringify(right));
}

export function aggregateSkillSpectorAnalyses(
  analyses: SkillSpectorAnalysis[],
): SkillSpectorScannerResult {
  if (analyses.length === 0) {
    return {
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
    };
  }
  if (analyses.length === 1) {
    const [analysis] = analyses;
    return {
      applicable: true,
      status: analysis.status,
      risk_assessment: {
        score: analysis.score,
        severity: analysis.severity,
        recommendation: analysis.recommendation,
      },
      issue_count: analysis.issueCount,
      filtered_findings: analysis.issues,
      metadata: analysis.scannerVersion
        ? { skillspector_version: analysis.scannerVersion }
        : undefined,
      summary: analysis.summary,
      error: analysis.error,
    };
  }

  const statuses = analyses.map((analysis) => analysis.status);
  const status = statuses.some((value) => value === "error" || value === "failed")
    ? "error"
    : statuses.includes("malicious")
      ? "malicious"
      : statuses.includes("suspicious")
        ? "suspicious"
        : "clean";
  const severityRank = ["NONE", "UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"];
  const severity = analyses
    .map((analysis) => analysis.severity?.toUpperCase())
    .filter((value): value is string => Boolean(value))
    .sort(
      (left, right) =>
        severityRank.indexOf(right) - severityRank.indexOf(left) || left.localeCompare(right),
    )[0];
  const recommendations = [
    ...new Set(analyses.map((analysis) => analysis.recommendation).filter(Boolean)),
  ].sort();
  const scannerVersions = [
    ...new Set(analyses.map((analysis) => analysis.scannerVersion).filter(Boolean)),
  ].sort();
  const summaries = analyses
    .map((analysis) => analysis.summary)
    .filter((summary): summary is string => Boolean(summary))
    .sort();
  const errors = analyses
    .map((analysis) => analysis.error)
    .filter((error): error is string => Boolean(error))
    .sort();
  return {
    applicable: true,
    status,
    risk_assessment: {
      score: Math.max(...analyses.map((analysis) => analysis.score ?? 0)),
      severity,
      recommendation: recommendations.length > 0 ? recommendations.join("; ") : undefined,
    },
    issue_count: analyses.reduce((total, analysis) => total + analysis.issueCount, 0),
    filtered_findings: analyses
      .flatMap((analysis) => analysis.issues)
      .sort(compareSkillSpectorIssues)
      .slice(0, MAX_STORED_SKILLSPECTOR_ISSUES),
    metadata:
      scannerVersions.length > 0 ? { skillspector_version: scannerVersions.join(", ") } : undefined,
    summary:
      summaries.length > 0
        ? `Scanned ${analyses.length} bundled skills. ${summaries.join(" ")}`
        : `Scanned ${analyses.length} bundled skills.`,
    error: errors.length > 0 ? errors.join("; ") : undefined,
  };
}

// Returns the cleanup failure a settled root must report when its process group
// was never confirmed absent, whatever kind its own error carried.
function bundledCleanupUnconfirmedFailure(
  error: unknown,
  termination: WorkerCommandTermination | undefined,
) {
  if (error instanceof CommandFailure) {
    if (error.failureKind === "cleanup") return error;
  } else if (
    // Node reports a failed spawn as an error whose syscall names the spawn.
    // No process group was created, though the command cannot claim absence.
    error instanceof Error &&
    (error as NodeJS.ErrnoException).syscall?.startsWith("spawn")
  ) {
    return undefined;
  }
  // Without a termination report the command was rejected before it spawned.
  if (!termination || termination.processGroup === "absent") return undefined;
  return new CommandFailure(
    "Worker cleanup could not be confirmed",
    error instanceof CommandFailure ? error.exitCode : null,
    "",
    "",
    error instanceof CommandFailure && error.timedOut,
    undefined,
    "cleanup",
  );
}

export async function runBundledSkillSpector(
  workspace: string,
  scanInputs: BundledSkillSpectorScanInput[],
  onDiagnostic: (diagnostic: Partial<ClawScanCommandDiagnostic>) => void,
) {
  // Index-addressed so concurrent completion cannot reorder the display
  // aggregate or the retained per-root reports.
  const results: Array<{ analysis: SkillSpectorAnalysis; report: unknown } | undefined> = new Array(
    scanInputs.length,
  );
  const readReport = (raw: string, scanInput: BundledSkillSpectorScanInput) => {
    const report = parseSkillSpectorReport(raw);
    if (!isUsableSkillSpectorReport(report))
      throw new Error("SkillSpector returned unusable bundled-skill evidence");
    return {
      report,
      analysis: prefixSkillSpectorFindingPaths(
        normalizeSkillSpectorAnalysis(raw, 0),
        scanInput.rootPath,
      ),
    };
  };
  const rootTimeoutMs = clawScanTimeoutMs();
  // The pinned HTTP scanner allows ten model calls. Share that ceiling between
  // two roots instead of multiplying it; retain serial execution for other providers.
  const parallel =
    scanInputs.length > 1 &&
    securityScannerEnvironment(process.env).SKILLSPECTOR_PROVIDER === "openai";
  const concurrency = parallel ? 2 : 1;
  const controller = new AbortController();
  const diagnostics = new Map<number, Partial<ClawScanCommandDiagnostic>>();
  const cleanupUnconfirmed = new Map<number, CommandFailure>();
  let completedRoots = 0;
  let nextIndex = 0;
  let firstFailure: { index: number; error: unknown } | undefined;
  // Preserve the aggregate ceiling and leave room for the judge in the job/lease.
  const deadlineMs = Date.now() + MAX_BUNDLED_SKILLSPECTOR_TOTAL_MS;
  const runRoot = async (index: number) => {
    const scanInput = scanInputs[index]!;
    const remainingMs = deadlineMs - Date.now();
    const context: BundledSkillSpectorFailureContext = {
      rootIndex: index,
      rootCount: scanInputs.length,
      completedRoots,
      childBudgetMs: Math.max(0, Math.min(rootTimeoutMs, remainingMs)),
      remainingStageBudgetMs: Math.max(0, remainingMs),
    };
    if (remainingMs <= 0) {
      diagnostics.set(index, {
        bundledSkillSpector: { failed: true, timedOut: true, exitCode: null, context },
      });
      throw new Error("SkillSpector bundled-skill scan deadline exceeded");
    }
    const resultPath = join(workspace, `skillspector-report-${index}.json`);
    const args = ["scan", scanInput.scanPath, "--format", "json", "--output", resultPath];
    let termination: WorkerCommandTermination | undefined;
    try {
      // A private precreated output keeps structured failure evidence readable
      // by the restricted projector without retaining scanner streams.
      await writeFile(resultPath, "", { flag: "wx", mode: 0o600 });
      await runCommand("skillspector", args, {
        cwd: workspace,
        // The --output JSON report is the evidence; drain noisy raw diagnostics
        // just as the ClawScan adapter and direct diagnostic probe do.
        discardStderr: true,
        timeoutMs: context.childBudgetMs,
        cleanupProcessGroup: true,
        signal: controller.signal,
        skillspectorMaxLlmConcurrency: parallel ? 5 : undefined,
        onTermination: (next) => {
          termination = next;
        },
      });
      return readReport(await readFile(resultPath, "utf8"), scanInput);
    } catch (error) {
      const cleanupFailure = bundledCleanupUnconfirmedFailure(error, termination);
      if (cleanupFailure) cleanupUnconfirmed.set(index, cleanupFailure);
      let acceptedFindings = false;
      try {
        if (error instanceof CommandFailure) {
          const rawResult = await readFile(resultPath, "utf8").catch(() => undefined);
          if (rawResult) {
            const { report, analysis } = readReport(rawResult, scanInput);
            const validFindingsExit =
              !controller.signal.aborted &&
              error.failureKind === "exit" &&
              termination?.processGroup === "absent" &&
              !error.timedOut &&
              error.exitCode === 1 &&
              (isUsableSkillSpectorPartial(report) ||
                ((analysis.status === "suspicious" || analysis.status === "malicious") &&
                  analysis.issueCount > 0 &&
                  analysis.issues.length > 0));
            if (validFindingsExit) {
              acceptedFindings = true;
              return { report, analysis };
            }
          }
        }
      } finally {
        if (!acceptedFindings) {
          diagnostics.set(index, {
            bundledSkillSpector: {
              failed: true,
              timedOut: error instanceof CommandFailure && error.timedOut,
              exitCode:
                error instanceof CommandFailure ? error.exitCode : (termination?.exitCode ?? null),
              termination,
              context: {
                ...context,
                remainingStageBudgetMs: Math.max(0, deadlineMs - Date.now()),
                terminal: await bundledSkillSpectorTerminalContext(resultPath),
              },
            },
          });
        }
      }
      throw error;
    }
  };
  const worker = async () => {
    while (!firstFailure) {
      const index = nextIndex++;
      if (index >= scanInputs.length) return;
      try {
        results[index] = await runRoot(index);
        completedRoots += 1;
      } catch (error) {
        if (!firstFailure) {
          firstFailure = { index, error };
          controller.abort();
        }
        return;
      }
    }
  };
  // Join every worker after cancellation so no sibling can outlive the scan.
  await Promise.all(Array.from({ length: concurrency }, worker));
  // A joined root can still settle without confirming that its process group is
  // gone. That outranks the failure that triggered cancellation, so an ordinary
  // error from one root can never stand in for a sibling that may still be running.
  const [unconfirmedIndex] = [...cleanupUnconfirmed.keys()].sort((left, right) => left - right);
  const failure =
    unconfirmedIndex === undefined
      ? firstFailure
      : { index: unconfirmedIndex, error: cleanupUnconfirmed.get(unconfirmedIndex) };
  if (failure) {
    const diagnostic = diagnostics.get(failure.index);
    const context = diagnostic?.bundledSkillSpector?.context;
    if (context) {
      context.completedRoots = completedRoots;
      context.remainingStageBudgetMs = Math.max(0, deadlineMs - Date.now());
    }
    onDiagnostic(
      diagnostic ?? {
        bundledSkillSpector: {
          failed: true,
          timedOut: failure.error instanceof CommandFailure && failure.error.timedOut,
          exitCode: failure.error instanceof CommandFailure ? failure.error.exitCode : null,
        },
      },
    );
    throw failure.error;
  }
  if (completedRoots !== scanInputs.length) {
    throw new Error("SkillSpector bundled-skill scans did not complete");
  }
  // Canonical declared-root order, independent of completion order.
  const completed = scanInputs.map((scanInput, index) => {
    const result = results[index];
    if (!result) throw new Error("SkillSpector bundled-skill scans did not complete");
    return { rootPath: scanInput.rootPath, ...result };
  });
  const aggregate = aggregateSkillSpectorAnalyses(completed.map(({ analysis }) => analysis));
  const reports = completed.map(({ rootPath, report }) => ({ rootPath, report }));
  if (reports.some(({ report }) => isUsableSkillSpectorPartial(report))) {
    if (
      reports.some(
        ({ report }) =>
          !isUsableSkillSpectorPartial(report) && !isUsableSkillSpectorCompleteBundleChild(report),
      )
    ) {
      throw new Error("SkillSpector bundled complete child lacked successful completion evidence");
    }
    // Keep every original root report alongside the display aggregate. Native
    // ClawScan validates these before it applies the judge-gaps policy.
    aggregate.bundled_reports = reports;
    aggregate.execution_successful = true;
    aggregate.analysis_completeness = {
      execution_successful: true,
      is_complete: false,
      status: "partial",
    };
  }
  return aggregate;
}

async function prepareBundledSkillSpector(
  job: ClaimedJob,
  workspace: string,
  onDiagnostic: (diagnostic: Partial<ClawScanCommandDiagnostic>) => void,
) {
  const scanInputs = await resolveBundledSkillSpectorScanInputs(workspace, job);
  const resultPath = join(workspace, "skillspector-aggregate.json");
  const result = await runBundledSkillSpector(workspace, scanInputs, onDiagnostic);
  await writeFile(resultPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  return resultPath;
}

const REQUIRED_CLAWHUB_RESULT_KEYS = CLAWHUB_OUTPUT_SCHEMA_CONTRACT.requiredResultKeys;
const REQUIRED_CLAWHUB_DIMENSION_KEYS = CLAWHUB_OUTPUT_SCHEMA_CONTRACT.requiredDimensionKeys;
const REQUIRED_CLAWHUB_DIMENSION_FIELD_KEYS =
  CLAWHUB_OUTPUT_SCHEMA_CONTRACT.requiredDimensionFieldKeys;
const REQUIRED_CLAWHUB_FINDING_KEYS = CLAWHUB_OUTPUT_SCHEMA_CONTRACT.requiredFindingKeys;
const REQUIRED_CLAWHUB_ARTIFACT_INSPECTION_KEYS = [
  "status",
  "challenge",
  "required_file_sha256",
  "files_inspected",
];
const REQUIRED_CLAWHUB_V2_ARTIFACT_INSPECTION_KEYS = [
  "version",
  "status",
  "challenge",
  "required_file",
  "required_file_sha256",
  "additional_files_inspected",
];
const ALLOWED_CLAWHUB_DIMENSION_STATUSES = CLAWHUB_OUTPUT_SCHEMA_CONTRACT.allowedDimensionStatus;

function assertExactObjectKeys(
  record: Record<string, unknown>,
  expectedKeys: readonly string[],
  context: string,
) {
  const unexpected = Object.keys(record).filter((key) => !expectedKeys.includes(key));
  if (unexpected.length > 0) {
    throw new Error(`${context} included unexpected field(s): ${unexpected.join(", ")}`);
  }
  const missing = expectedKeys.filter((key) => record[key] === undefined);
  if (missing.length > 0) {
    throw new Error(`${context} missing required field(s): ${missing.join(", ")}`);
  }
}

function validInspectedArtifactPath(file: unknown): file is string {
  return (
    typeof file === "string" &&
    file.startsWith("artifact/") &&
    !file.split("/").some((part) => !part || part === "." || part === "..")
  );
}

function validateClawScanJudgeResultShape(result: Record<string, unknown>) {
  assertExactObjectKeys(result, REQUIRED_CLAWHUB_RESULT_KEYS, "ClawScan judge result");

  const verdict = readString(result, ["verdict"]);
  if (!verdict || !CLAWHUB_OUTPUT_SCHEMA_CONTRACT.allowedVerdict.has(verdict)) {
    throw new Error(`ClawScan judge result verdict was ${verdict ?? "missing"}`);
  }
  const confidence = readString(result, ["confidence"]);
  if (!confidence || !CLAWHUB_OUTPUT_SCHEMA_CONTRACT.allowedConfidence.has(confidence)) {
    throw new Error(`ClawScan judge result confidence was ${confidence ?? "missing"}`);
  }
  if (typeof result.summary !== "string") {
    throw new Error("ClawScan judge result summary was missing");
  }
  if (typeof result.user_guidance !== "string") {
    throw new Error("ClawScan judge result user_guidance was missing");
  }

  const artifactInspection = asRecord(result.artifact_inspection);
  if (!artifactInspection) {
    throw new Error("ClawScan judge result artifact_inspection was missing");
  }
  assertExactObjectKeys(
    artifactInspection,
    Object.hasOwn(artifactInspection, "version")
      ? REQUIRED_CLAWHUB_V2_ARTIFACT_INSPECTION_KEYS
      : REQUIRED_CLAWHUB_ARTIFACT_INSPECTION_KEYS,
    "ClawScan artifact inspection",
  );
  if (Object.hasOwn(artifactInspection, "version") && artifactInspection.version !== 2) {
    throw new Error("ClawScan artifact inspection receipt version was unsupported");
  }
  const inspectionStatus = readString(artifactInspection, ["status"]);
  if (inspectionStatus !== "completed") {
    throw new Error(`ClawScan artifact inspection status was ${inspectionStatus ?? "missing"}`);
  }
  const inspectionChallenge = readString(artifactInspection, ["challenge"]);
  if (!inspectionChallenge) {
    throw new Error("ClawScan artifact inspection challenge was missing");
  }
  const requiredFileSha256 = readString(artifactInspection, ["required_file_sha256"]);
  if (!requiredFileSha256 || !/^[a-f0-9]{64}$/.test(requiredFileSha256)) {
    throw new Error("ClawScan artifact inspection required_file_sha256 was invalid");
  }
  if (artifactInspection.version === 2) {
    if (!validInspectedArtifactPath(artifactInspection.required_file)) {
      throw new Error("ClawScan artifact inspection required_file was invalid");
    }
    const additional = artifactInspection.additional_files_inspected;
    if (
      !Array.isArray(additional) ||
      additional.some((file) => !validInspectedArtifactPath(file))
    ) {
      throw new Error("ClawScan artifact inspection additional_files_inspected was invalid");
    }
  } else {
    const inspectedFiles = artifactInspection.files_inspected;
    if (
      !Array.isArray(inspectedFiles) ||
      inspectedFiles.length === 0 ||
      inspectedFiles.some((file) => typeof file !== "string" || !file.startsWith("artifact/"))
    ) {
      throw new Error("ClawScan artifact inspection files_inspected was invalid");
    }
  }

  const dimensions = asRecord(result.dimensions);
  if (!dimensions) {
    throw new Error("ClawScan judge result dimensions was missing");
  }
  assertExactObjectKeys(dimensions, REQUIRED_CLAWHUB_DIMENSION_KEYS, "ClawScan judge dimensions");
  for (const dimensionKey of REQUIRED_CLAWHUB_DIMENSION_KEYS) {
    const dimension = asRecord(dimensions[dimensionKey]);
    if (!dimension) {
      throw new Error(`ClawScan judge dimension ${dimensionKey} was missing`);
    }
    assertExactObjectKeys(
      dimension,
      REQUIRED_CLAWHUB_DIMENSION_FIELD_KEYS,
      `ClawScan judge dimension ${dimensionKey}`,
    );
    const status = readString(dimension, ["status"]);
    if (!status || !ALLOWED_CLAWHUB_DIMENSION_STATUSES.has(status)) {
      throw new Error(`ClawScan judge dimension ${dimensionKey} status was ${status ?? "missing"}`);
    }
    if (typeof dimension.detail !== "string") {
      throw new Error(`ClawScan judge dimension ${dimensionKey} detail was missing`);
    }
  }

  if (!Array.isArray(result.scan_findings_in_context)) {
    throw new Error("ClawScan judge result scan_findings_in_context was missing");
  }
  for (const [index, findingValue] of result.scan_findings_in_context.entries()) {
    const finding = asRecord(findingValue);
    if (!finding) {
      throw new Error(`ClawScan finding ${index + 1} was not an object`);
    }
    assertExactObjectKeys(finding, REQUIRED_CLAWHUB_FINDING_KEYS, `ClawScan finding ${index + 1}`);
    if (typeof finding.ruleId !== "string") {
      throw new Error(`ClawScan finding ${index + 1} ruleId was missing`);
    }
    if (typeof finding.expected_for_purpose !== "boolean") {
      throw new Error(`ClawScan finding ${index + 1} expected_for_purpose was missing`);
    }
    if (typeof finding.note !== "string") {
      throw new Error(`ClawScan finding ${index + 1} note was missing`);
    }
  }
}

function artifactCompletedAtMs(artifact: Record<string, unknown>) {
  const completedAt = readString(artifact, ["completedAt"]);
  const parsed = completedAt ? Date.parse(completedAt) : Number.NaN;
  if (!Number.isFinite(parsed)) {
    throw new Error(`ClawScan artifact completedAt was ${completedAt ?? "missing"}`);
  }
  return parsed;
}

function readClawScanScannerStatuses(
  artifact: Record<string, unknown>,
  scannerSet = REQUIRED_CLAWHUB_SCANNERS,
) {
  const scanners = asRecord(artifact.scanners);
  const scannerStatuses: Record<string, string> = {};
  for (const scanner of scannerSet) {
    const scannerRecord = asRecord(scanners?.[scanner]);
    scannerStatuses[scanner] = readString(scannerRecord ?? {}, ["status"]) ?? "missing";
  }
  return scannerStatuses;
}

function requiredClawHubScanners(targetKind: ClaimedJob["job"]["targetKind"]) {
  return targetKind === "packageRelease"
    ? REQUIRED_CLAWHUB_PACKAGE_SCANNERS
    : REQUIRED_CLAWHUB_SCANNERS;
}

function clawScanDiagnosticMapping(
  artifact: Record<string, unknown>,
  scannerSet = REQUIRED_CLAWHUB_SCANNERS,
) {
  const judge = asRecord(artifact.judge);
  const result = asRecord(judge?.result);
  const scannerStatuses = readClawScanScannerStatuses(artifact, scannerSet);
  return {
    skillSpectorReportPolicy: isAdjudicableSkillSpectorResult(
      asRecord(artifact.scanners)?.skillspector,
    )
      ? "judge-gaps"
      : undefined,
    judge: {
      configuredModel: configuredClawScanJudgeModel(judge),
      outputSchemaSha256: readString(judge ?? {}, ["outputSchemaSha256", "outputSchemaSHA"]),
      promptSha256: readString(judge ?? {}, ["promptSha256", "promptSHA"]),
      status: readString(judge ?? {}, ["status"]),
      verdict: readString(result ?? {}, ["verdict"]),
    },
    scanners: {
      aigStatus: scannerStatuses.aig,
      skillspectorStatus: scannerStatuses.skillspector,
      staticStatus: scannerStatuses["clawscan-static"],
    },
  };
}

export function validateClawScanArtifactForClawHubProfile(
  artifact: Record<string, unknown>,
  scannerSet = REQUIRED_CLAWHUB_SCANNERS,
  expectedProfile: ClawHubProfile = "clawhub",
) {
  if (expectedProfile === "clawhub-template" && !isEvidenceOnlyCodexRun(artifact)) {
    throw new Error("ClawScan Template scan requires the evidence-only Codex judge");
  }
  if (isTypedScannerJudgeRun(artifact)) {
    // Requirements come from the claim, never from returned scanner IDs.
    const required = scannerSet.includes("aig-mcp")
      ? ["aig-mcp"]
      : scannerSet.filter((id) => id !== "clawscan-static");
    const llmAnalysis = validateDecisionsRun(
      artifact,
      scannerSet.includes("aig-mcp") ? scannerSet : required,
      expectedProfile,
    );
    const scanners = asRecord(artifact.scanners)!;
    const aig = asRecord(scanners[required.includes("aig-mcp") ? "aig-mcp" : "aig"]);
    const raw = required.includes("aig-mcp") ? validateAigMcpReport(aig?.raw) : asRecord(aig?.raw);
    // Reuse SARIF display projection without changing the retained raw report.
    const normalized =
      raw && required.includes("aig-mcp")
        ? {
            ...raw,
            runs: (raw.runs as unknown[]).map((value) => {
              const run = asRecord(value)!;
              const tool = asRecord(run.tool)!;
              return {
                ...run,
                tool: { ...tool, driver: { ...asRecord(tool.driver), name: "aig-skill-scan" } },
              };
            }),
          }
        : raw;
    const aigAnalysis = normalized
      ? normalizeAigAnalysis(JSON.stringify(normalized), llmAnalysis.checkedAt)
      : undefined;
    // The legacy Template lane still requires ordinary SkillSpector evidence.
    // Only project/require AIG when the claim actually requires that scanner.
    if (
      required.some((id) => id === "aig" || id === "aig-mcp") &&
      (!aigAnalysis || aigAnalysis.status === "error")
    )
      throw new Error("ClawScan AIG report was unusable");
    return {
      llmAnalysis,
      aigAnalysis,
      skillSpectorAnalysis: scanners.skillspector
        ? normalizeSkillSpectorAnalysis(
            JSON.stringify(asRecord(scanners.skillspector)?.raw),
            llmAnalysis.checkedAt,
          )
        : undefined,
      mapping: clawScanDiagnosticMapping(artifact, required),
      scannerReportsJson: JSON.stringify({
        checkedAt: llmAnalysis.checkedAt,
        aig: raw,
        skillspector: asRecord(scanners.skillspector)?.raw ?? null,
      }),
    };
  }

  const schemaVersion = readString(artifact, ["schemaVersion"]);
  if (schemaVersion !== "clawscan-run-v1") {
    throw new Error(`ClawScan artifact schemaVersion was ${schemaVersion ?? "missing"}`);
  }
  const profile = readString(artifact, ["profile"]);
  if (profile !== expectedProfile) {
    throw new Error(`ClawScan artifact profile was ${profile ?? "missing"}`);
  }

  const scannerStatuses = readClawScanScannerStatuses(artifact, scannerSet);
  const allowedScannerStatuses: Record<string, Set<string>> = {
    "clawscan-static": new Set(["completed"]),
    aig: new Set(["completed"]),
    skillspector: new Set(["completed"]),
  };
  for (const [scanner, status] of Object.entries(scannerStatuses)) {
    // Native ClawScan explicitly distinguishes usable gaps from failed execution.
    // Judge/schema/receipt validation below still applies to these artifacts.
    const scannerRecord = asRecord(asRecord(artifact.scanners)?.[scanner]);
    if (scanner === "skillspector" && isAdjudicableSkillSpectorResult(scannerRecord)) {
      continue;
    }
    const allowed = allowedScannerStatuses[scanner] ?? new Set(["completed"]);
    if (!allowed.has(status)) {
      throw new Error(`ClawScan scanner ${scanner} status was ${status}`);
    }
  }

  if (
    scannerStatuses.skillspector === "partial" &&
    (artifact.status !== "completed" || artifact.complete !== true)
  ) {
    throw new Error("ClawScan partial evidence requires a completed native run");
  }

  const judge = asRecord(artifact.judge);
  if (!judge) throw new Error("ClawScan artifact judge result was missing");
  const judgeStatus = readString(judge, ["status"]);
  if (judgeStatus !== "completed") {
    throw new Error(`ClawScan judge status was ${judgeStatus ?? "missing"}`);
  }
  const result = asRecord(judge.result);
  if (!result) {
    throw new Error("ClawScan judge did not include a JSON object result");
  }
  validateClawScanJudgeResultShape(result);
  const inspection = asRecord(result.artifact_inspection)!;
  if (scannerStatuses.skillspector === "partial" && inspection.version !== 2) {
    throw new Error("ClawScan partial evidence requires a v2 artifact inspection receipt");
  }
  if (inspection.version === 2) {
    const exposure = clawScanExposure(artifact, expectedProfile);
    const attempts = Array.isArray(judge.attempts) ? judge.attempts : [];
    const last = asRecord(attempts.at(-1));
    if (
      exposure.judgeInvocations === null ||
      !last ||
      inspection.status !== "completed" ||
      inspection.required_file !== last.requiredFile ||
      inspection.challenge !== last.challenge ||
      inspection.required_file_sha256 !== last.requiredFileSha256
    ) {
      throw new Error("ClawScan artifact inspection did not match final native attempt provenance");
    }
  }
  const parsed = parseLlmEvalResponse(JSON.stringify(result));
  if (!parsed) {
    throw new Error("ClawScan judge result did not match the ClawHub output schema");
  }

  const scanners = asRecord(artifact.scanners);
  const skillSpector = asRecord(scanners?.skillspector);
  if (!skillSpector || skillSpector.raw === undefined) {
    throw new Error("ClawScan skillspector scanner output was missing");
  }
  const rawSkillSpector =
    typeof skillSpector.raw === "string" ? skillSpector.raw : JSON.stringify(skillSpector.raw);

  const checkedAt = artifactCompletedAtMs(artifact);
  let aigAnalysis: AigAnalysis | undefined;
  let rawAig: string | undefined;
  if (scannerSet.includes("aig")) {
    const aig = asRecord(scanners?.aig);
    if (!aig || aig.raw === undefined) {
      throw new Error("ClawScan aig scanner output was missing");
    }
    rawAig = typeof aig.raw === "string" ? aig.raw : JSON.stringify(aig.raw);
    aigAnalysis = normalizeAigAnalysis(rawAig, checkedAt);
    if (aigAnalysis.status === "error") {
      throw new Error(aigAnalysis.error ?? "A.I.G returned unusable scanner output");
    }
  }

  return {
    aigAnalysis,
    llmAnalysis: toStoredLlmAnalysis(parsed, checkedAt, configuredClawScanJudgeModel(judge)),
    mapping: clawScanDiagnosticMapping(artifact, scannerSet),
    skillSpectorAnalysis: normalizeSkillSpectorAnalysis(rawSkillSpector, checkedAt),
    scannerReportsJson: JSON.stringify({
      checkedAt,
      aig: rawAig ? (JSON.parse(rawAig) as unknown) : null,
      skillspector: JSON.parse(rawSkillSpector) as unknown,
    }),
  };
}

export async function runClawScan(
  job: ClaimedJob,
  workspace: string,
  onDiagnostic: (diagnostic: Partial<ClawScanCommandDiagnostic>) => void,
  preparedSkillSpectorPath?: string,
) {
  let command = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_COMMAND ?? "clawscan";
  const artifactPath = join(workspace, "clawscan-artifact.json");
  const target = await resolveClawScanTarget(workspace, job);
  const templateScan = await resolveTemplateScanForTarget(
    job.job.targetKind,
    job.target.package,
    "CODEX_SECURITY_SCAN",
  );
  const wholePlugin = await usesWholePluginScanForTarget(job.job.targetKind, job.target.package);
  const nativeMcp = Boolean(templateScan) || wholePlugin;
  const expectedProfile = templateScan ? "clawhub-template" : "clawhub";
  if (templateScan) command = templateScan.command;
  else if (wholePlugin) command = await qualifiedPluginCommand("CODEX_SECURITY_SCAN");
  const scannerSet = nativeMcp ? ["aig-mcp"] : requiredClawHubScanners(job.job.targetKind);
  if (scannerSet.includes("aig")) {
    assertAigFilePathsHaveNoCompiledPython(job.target.files?.map((file) => file.path) ?? []);
  }
  const args = [target, "--profile", expectedProfile];
  if (
    job.job.targetKind === "packageRelease" &&
    asRecord(job.target.package)?.family !== "claw" &&
    !nativeMcp
  ) {
    // SkillSpector only understands skills. ClawHub owns the plugin manifest
    // boundary, so never let ClawScan fall back to scanning the whole package.
    const skillSpectorResultPath =
      preparedSkillSpectorPath ?? (await prepareBundledSkillSpector(job, workspace, onDiagnostic));
    args.push("--scanner-result", `skillspector=${skillSpectorResultPath}`);
  }
  args.push("--output", artifactPath);
  if (job.job.targetKind === "packageRelease" && !templateScan) {
    const contextPath = join(workspace, "clawscan-publisher-context.json");
    // Trust is already derived from persisted ownership (including forced-check
    // suppression); never infer it from an artifact name or pass stored reports.
    await writeFile(
      contextPath,
      JSON.stringify({ trustedOpenClawPlugin: job.target.trustedOpenClawPlugin === true }),
      { mode: 0o600 },
    );
    args.push("--context", contextPath);
  }
  const sandbox = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_SANDBOX?.trim();
  if (nativeMcp) {
    args.push(
      "--sandbox",
      "docker",
      "--sandbox-image",
      templateScan?.image ?? QUALIFIED_PLUGIN_IMAGE,
    );
  } else if (sandbox) {
    args.push("--sandbox", sandbox);
    const sandboxImage = process.env.CODEX_SECURITY_SCAN_CLAWSCAN_SANDBOX_IMAGE?.trim();
    if (sandbox === "docker" && sandboxImage) args.push("--sandbox-image", sandboxImage);
  }
  onDiagnostic({ args: [command, ...args], artifactPath });
  onDiagnostic({ exposure: clawScanExposure() });
  const events: SafeClawScanProgress[] = [];
  const progress = createClawScanProgressCollector((event) => events.push(event));
  onDiagnostic({ progress: events, progressCounts: progress.counts });
  const sanitizedProgressStderr = (stderr: string) =>
    stderr
      .split(/\r?\n/)
      .map((line) => {
        if (!line.includes("[clawscan-progress]")) return line;
        const safe = parseClawScanProgress(line);
        return safe
          ? `[clawscan-progress] ${JSON.stringify(safe)}`
          : "[clawscan-progress] [invalid record omitted]";
      })
      .join("\n");

  const captureArtifact = async () => {
    if (!(await fileExists(artifactPath))) return undefined;
    const rawArtifact = await readFile(artifactPath, "utf8");
    onDiagnostic({ rawArtifact });
    let parsedArtifact: unknown;
    try {
      parsedArtifact = JSON.parse(rawArtifact);
    } catch {
      return undefined;
    }
    const artifact = asRecord(parsedArtifact);
    if (artifact)
      onDiagnostic({
        mapping: clawScanDiagnosticMapping(artifact, scannerSet),
        exposure: clawScanExposure(artifact, expectedProfile),
      });
    return artifact;
  };

  try {
    const output = nativeMcp
      ? await withClawScanDockerCleanup({
          workspace,
          confirmChildFinality: async () =>
            hasKnownClawScanChildFinality(JSON.parse(await readFile(artifactPath, "utf8"))),
          env: {
            ...codexEnv(workspace),
            ...clawScanDockerEnvironment(process.env),
            VIRUSTOTAL_API_KEY: undefined,
          },
          run: (env, onTermination) =>
            runWorkerCommand(command, args, {
              cwd: workspace,
              env,
              timeoutMs: clawScanTimeoutMs(true),
              onStderrChunk: progress.write,
              cleanupProcessGroup: true,
              onTermination: (termination) => {
                onTermination(termination);
                onDiagnostic({ termination });
              },
            }),
        })
      : await runCommand(command, args, {
          cwd: workspace,
          // Defense in depth: ClawHub retired VirusTotal, so a stray runner key must
          // never let the OSS ClawScan VirusTotal scanner upload artifact bytes.
          omitEnv: ["VIRUSTOTAL_API_KEY"],
          timeoutMs: clawScanTimeoutMs(),
          onStderrChunk: progress.write,
          onTermination: (termination) => onDiagnostic({ termination }),
          cleanupProcessGroup: true,
        });
    onDiagnostic({
      exitCode: 0,
      stderr: sanitizedProgressStderr(output.stderr),
      stdout: output.stdout,
    });
  } catch (error) {
    if (error instanceof CommandFailure) {
      onDiagnostic({
        exitCode: error.exitCode,
        stderr: sanitizedProgressStderr(error.stderr),
        stdout: error.stdout,
        timedOut: error.timedOut,
      });
    }
    await captureArtifact();
    throw error;
  } finally {
    progress.end();
  }

  const artifact = await captureArtifact();
  if (!artifact) throw new Error("ClawScan did not emit a valid JSON artifact");

  if (templateScan) assertQualifiedNativeArtifact(artifact, templateScan);
  else if (wholePlugin) assertQualifiedPluginArtifact(artifact);
  else if (Object.hasOwn(asRecord(artifact.scanners) ?? {}, "aig-mcp")) {
    throw new Error(
      "A.I.G MCP evidence requires the qualified source and immutable Docker runtime",
    );
  }
  const mapped = validateClawScanArtifactForClawHubProfile(artifact, scannerSet, expectedProfile);
  onDiagnostic({ mapping: mapped.mapping });
  return mapped;
}

async function resolveScanArtifactRoot(workspace: string, job: ClaimedJob) {
  if (job.job.targetKind === "packageRelease") {
    const packageRoot = join(workspace, "artifact", "package");
    if (await fileExists(join(packageRoot, "package.json"))) return "./artifact/package";
  }
  return "./artifact";
}

export async function resolveClawScanTarget(workspace: string, job: ClaimedJob) {
  const root =
    job.job.targetKind === "packageRelease" && job.target.release?.artifactKind === "legacy-zip"
      ? "./artifact"
      : await resolveScanArtifactRoot(workspace, job);
  // Manifest selection disambiguates target kind; native ClawScan still
  // scans its entire parent artifact, including all embedded skills.
  const manifests = [
    "SKILL.md",
    "openclaw.plugin.json",
    ...PLUGIN_BUNDLE_MANIFESTS.map((marker) => marker.path),
  ];
  const present = await Promise.all(
    manifests.map(async (name) => {
      if (name.includes("/")) {
        const parent = await lstat(join(workspace, root, dirname(name))).catch(() => null);
        if (parent && !parent.isDirectory()) throw new Error("Unsafe bundle manifest directory");
      }
      return (await lstat(join(workspace, root, name)).catch(() => null))?.isFile();
    }),
  );
  if (job.job.targetKind === "packageRelease") {
    const pkg = job.target.package as Record<string, unknown> | undefined;
    if (pkg?.family === "template" || pkg?.family === "claw") return root;
    if (pkg?.family === "bundle-plugin") {
      const available = PLUGIN_BUNDLE_MANIFESTS.filter((_, index) => present[index + 2]);
      const admitted = job.target.release?.bundleManifestFormat;
      if (admitted !== undefined) {
        const paths = manifests.filter((_, index) => present[index]);
        let rootPluginJson: unknown;
        if (available[0]?.format === "agent" && !present[1]) {
          const path = join(workspace, root, "plugin.json");
          if ((await lstat(path)).size > 256 * 1024)
            throw new Error("Agent manifest exceeds 256 KiB");
          rootPluginJson = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path)),
          );
        }
        const selected = findPluginBundleManifest(paths, rootPluginJson);
        if (!selected || selected.format !== admitted) {
          throw new Error("Bundle scan manifest does not match its admitted format");
        }
        return `${root}/${selected.path}`;
      }
      // Unversioned historical jobs retain their original Codex/Claude/Cursor
      // selection and native-envelope fallback. All paths still scan the full root.
      const marker = (["codex", "claude", "cursor"] as const)
        .map((format) => available.find((entry) => entry.format === format))
        .find((entry) => entry !== undefined);
      if (marker) return `${root}/${marker.path}`;
      if (present[1]) return `${root}/openclaw.plugin.json`;
      throw new Error("Bundle scan requires a supported manifest or legacy native envelope");
    }
    if (pkg?.family === "code-plugin") {
      if (present[1]) return `${root}/openclaw.plugin.json`;
      throw new Error("openclaw.plugin.json is required for code-plugin scans");
    }
    throw new Error("Unsupported plugin input family");
  }
  return present[0] && present.slice(1).some(Boolean) ? `${root}/SKILL.md` : root;
}

export function scanHealthClassification(input: {
  clawscan: ClawScanCommandDiagnostic;
  endor?: EndorCommandDiagnostic;
  errorMessage?: string;
  status: "completed" | "failed";
}) {
  const timedOut = Boolean(
    input.clawscan.timedOut ||
    input.clawscan.bundledSkillSpector?.timedOut ||
    input.endor?.timedOut,
  );
  let scannerStageFailed = Object.entries(input.clawscan.mapping?.scanners ?? {}).some(
    ([scanner, status]) =>
      Boolean(status) &&
      status !== "completed" &&
      status !== "missing" &&
      !(
        scanner === "skillspectorStatus" &&
        status === "partial" &&
        input.clawscan.mapping?.skillSpectorReportPolicy === "judge-gaps"
      ),
  );
  // processJob records an Endor error for every failed run, including exits and timeouts.
  scannerStageFailed ||= Boolean(input.endor?.error);
  scannerStageFailed ||= Boolean(input.clawscan.bundledSkillSpector?.failed);
  const judgeStatus = input.clawscan.mapping?.judge?.status;
  let judgeStageFailed = Boolean(judgeStatus && judgeStatus !== "completed");
  scannerStageFailed ||= /ClawScan scanner/i.test(input.errorMessage ?? "");
  judgeStageFailed ||=
    /ClawScan (artifact )?judge|ClawScan artifact inspection|output schema/i.test(
      input.errorMessage ?? "",
    );

  const failureStage =
    input.status === "failed"
      ? scannerStageFailed
        ? "scanner"
        : judgeStageFailed
          ? "judge"
          : "unclassified"
      : undefined;
  return {
    exposure: input.clawscan?.exposure ?? unknownClawScanExposure(),
    failureStage,
    judgeStageFailed,
    scannerStageFailed,
    timedOut,
  } as const;
}

// Endor is report-only: a scanner failure is saved on the release as a failed
// analysis and never fails or retries the job.
async function runEndorReport(
  job: ClaimedJob,
  workspace: string,
  endor: EndorCommandDiagnostic,
): Promise<EndorAnalysis> {
  try {
    return await runEndorPluginScan({
      workspace,
      packageRelease: job.target,
      onDiagnostic: (next) => Object.assign(endor, next),
    });
  } catch (reason) {
    endor.error = sanitizeWorkerErrorMessage(
      reason instanceof Error ? reason.message : String(reason),
    );
    return { status: "failed", checkedAt: Date.now(), reason: ENDOR_SCAN_FAILED_REASON };
  }
}

export async function processJob(
  client: CodexScanWorkerClient,
  token: string,
  job: ClaimedJob,
  diagnosticsRoot: string | undefined,
  onHealth?: (health: SecurityScanJobHealth) => void,
): Promise<ProcessJobResult> {
  const workspace = await mkdtemp(join(tmpdir(), `clawhub-codex-scan-${basename(job.job._id)}-`));
  const startedAt = Date.now();
  const clawscan: ClawScanCommandDiagnostic = { exposure: noClawScanExposure() };
  const endor: EndorCommandDiagnostic = {};
  let errorMessage: string | undefined;
  let scanCompletedAt: number | undefined;
  let llmAnalysis: StoredLlmAnalysis | undefined;
  let aigAnalysis: AigAnalysis | undefined;
  let skillSpectorAnalysis: SkillSpectorAnalysis | undefined;
  let endorAnalysis: EndorAnalysis | undefined;
  let preserveWorkspaceForContainerCleanup = false;
  let status: JobDiagnosticInput["status"] = "failed";
  try {
    await writeArtifactWorkspace(job, workspace);
    if (job.job.scanMode === "endor-report-only") {
      if (job.job.targetKind !== "packageRelease")
        throw new Error("Endor report-only requires a package release");
      const enabled = isEndorPluginScanEnabled(
        readString(asRecord(job.target.package) ?? {}, ["family"]),
      );
      const report = enabled
        ? await runEndorReport(job, workspace, endor)
        : {
            status: "skipped" as const,
            checkedAt: Date.now(),
            reason: "Endor report-only scanning is not enabled for this plugin.",
          };
      await client.action(api.securityScan.completeCodexScanJob, {
        token,
        jobId: job.job._id as Id<"securityScanJobs">,
        leaseToken: job.job.leaseToken,
        endorAnalysis: report,
        runId: process.env.GITHUB_RUN_ID,
      });
      status = "completed";
      onHealth?.({
        completed: true,
        durationMs: Date.now() - startedAt,
        ...scanHealthClassification({ clawscan, endor, status: "completed" }),
      });
      return { completed: true, hardFailed: false, retryableFailed: false };
    }
    const templateScan = await resolveTemplateScanForTarget(
      job.job.targetKind,
      job.target.package,
      "CODEX_SECURITY_SCAN",
    );
    const shouldRunEndor =
      !templateScan &&
      job.job.targetKind === "packageRelease" &&
      isEndorPluginScanEnabled(readString(asRecord(job.target.package) ?? {}, ["family"]));
    // Endor is report-only: its result is saved on the release and never
    // passed to the ClawScan judge, so it cannot change moderation.
    const [endorResult, skillSpectorResult] = await Promise.allSettled([
      shouldRunEndor ? runEndorReport(job, workspace, endor) : Promise.resolve(undefined),
      job.job.targetKind === "packageRelease" &&
      asRecord(job.target.package)?.family !== "claw" &&
      !templateScan &&
      !(await usesWholePluginScanForTarget(job.job.targetKind, job.target.package))
        ? prepareBundledSkillSpector(job, workspace, (next) => {
            Object.assign(clawscan, next);
          })
        : Promise.resolve(undefined),
    ]);
    // runEndorReport never rejects.
    if (endorResult.status === "fulfilled") endorAnalysis = endorResult.value;
    if (skillSpectorResult.status === "rejected") throw skillSpectorResult.reason;
    const mapped = await runClawScan(
      job,
      workspace,
      (next) => {
        Object.assign(clawscan, next);
      },
      skillSpectorResult.value,
    );
    llmAnalysis = mapped.llmAnalysis;
    aigAnalysis = mapped.aigAnalysis;
    skillSpectorAnalysis = mapped.skillSpectorAnalysis;
    if (!llmAnalysis) throw new Error("Security scan did not produce llmAnalysis");
    // A signed upload URL advertises support after the separately deployed
    // backend updates. Upload directly to storage to avoid action argument limits.
    let scannerReportsStorageId: string | undefined;
    if (job.scannerReportsUploadUrl) {
      const uploaded = await fetch(job.scannerReportsUploadUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: mapped.scannerReportsJson,
      });
      if (!uploaded.ok) throw new Error(`Scanner report upload failed (${uploaded.status})`);
      const uploadResult = asRecord(await uploaded.json());
      if (typeof uploadResult?.storageId !== "string" || !uploadResult.storageId) {
        throw new Error("Scanner report upload did not return a storage ID");
      }
      scannerReportsStorageId = uploadResult.storageId;
    }
    await client.action(api.securityScan.completeCodexScanJob, {
      token,
      jobId: job.job._id as Id<"securityScanJobs">,
      leaseToken: job.job.leaseToken,
      llmAnalysis,
      aigAnalysis,
      skillSpectorAnalysis,
      ...(endorAnalysis ? { endorAnalysis } : {}),
      ...(scannerReportsStorageId
        ? { scannerReportsStorageId: scannerReportsStorageId as Id<"_storage"> }
        : {}),
      runId: process.env.GITHUB_RUN_ID,
    });
    scanCompletedAt = Date.now();
    status = "completed";
    logger.info(
      {
        durationMs: Date.now() - startedAt,
        event: "security_scan_job_completed",
        exposure: clawscan.exposure ?? noClawScanExposure(),
        implementation: "clawscan",
        jobId: job.job._id,
        scannerPhase: "complete",
        status: llmAnalysis.status,
        targetKind: job.job.targetKind,
      },
      "security scan job completed",
    );
    const health = scanHealthClassification({
      clawscan,
      endor,
      status: "completed",
    });
    onHealth?.({
      verdict: llmAnalysis.verdict,
      completed: true,
      durationMs: (scanCompletedAt ?? Date.now()) - startedAt,
      ...health,
    });
    return { completed: true, hardFailed: false, retryableFailed: false };
  } catch (error) {
    const workerMustStop = error instanceof ClawScanContainerCleanupError;
    if (workerMustStop) preserveWorkspaceForContainerCleanup = true;
    errorMessage = sanitizeWorkerErrorMessage(
      error instanceof Error ? error.message : String(error),
    );
    let failResult: { retry?: boolean } | undefined;
    try {
      failResult = (await client.action(api.securityScan.failCodexScanJob, {
        token,
        jobId: job.job._id as Id<"securityScanJobs">,
        leaseToken: job.job.leaseToken,
        error: errorMessage,
      })) as { retry?: boolean } | undefined;
    } catch (failureRecordError) {
      // Backend availability cannot turn an unconfirmed live container into a
      // retryable failure or allow another claim. Workspace custody is retained.
      if (!workerMustStop) throw failureRecordError;
    }
    logger.error(
      {
        durationMs: Date.now() - startedAt,
        event: "security_scan_job_failed",
        exposure: clawscan.exposure ?? noClawScanExposure(),
        jobId: job.job._id,
        publicReason: errorMessage,
        retry: Boolean(failResult?.retry),
        scannerPhase: "process",
        targetKind: job.job.targetKind,
      },
      "security scan job failed",
    );
    const completedAt = Date.now();
    const health = scanHealthClassification({
      clawscan,
      endor,
      errorMessage,
      status: "failed",
    });
    onHealth?.({
      completed: false,
      durationMs: completedAt - startedAt,
      ...health,
    });
    return {
      completed: false,
      hardFailed: workerMustStop || !failResult?.retry,
      retryableFailed: !workerMustStop && Boolean(failResult?.retry),
      ...(workerMustStop ? { workerMustStop: true } : {}),
    };
  } finally {
    try {
      await writeJobDiagnostic({
        completedAt: Date.now(),
        clawscan,
        diagnosticsRoot,
        endor: Object.keys(endor).length > 0 ? endor : undefined,
        error: errorMessage,
        job,
        llmAnalysis,
        aigAnalysis,
        runId: process.env.GITHUB_RUN_ID,
        skillSpectorAnalysis,
        startedAt,
        status,
      });
    } catch (diagnosticError) {
      const message =
        diagnosticError instanceof Error ? diagnosticError.message : String(diagnosticError);
      logger.error(
        {
          event: "security_scan_diagnostic_write_failed",
          jobId: job.job._id,
          publicReason: sanitizeWorkerErrorMessage(message),
        },
        "security scan diagnostic write failed",
      );
    }
    if (preserveWorkspaceForContainerCleanup) {
      logger.error(
        {
          event: "security_scan_workspace_preserved_after_container_cleanup_failure",
          jobId: job.job._id,
        },
        "preserving scan workspace because container removal was not confirmed",
      );
    } else {
      await removeScanWorkspace(workspace, job.job._id);
    }
  }
}

// Cleanup must never replace processJob's result or error. Docker sandboxes
// leave root-owned files in the bind mount, so this can fail; hosted runners
// are discarded after the run, so the leftover is logged and accepted.
async function removeScanWorkspace(workspace: string, jobId: string) {
  try {
    await rm(workspace, { recursive: true, force: true });
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    logger.warn(
      {
        event: "security_scan_workspace_cleanup_failed",
        jobId,
        code: typeof code === "string" ? code : "unknown",
      },
      "security scan workspace cleanup failed; leaving it in place",
    );
  }
}

function isTransientClaimError(error: unknown) {
  if (!(error instanceof Error)) return false;
  // Convex hides internal failures behind this message. Authentication and
  // validation errors are deliberately not retried here.
  return (
    /(?:^|\] )Server Error$/.test(error.message.trim()) ||
    /socket connection was closed unexpectedly|network connection was lost/i.test(error.message) ||
    (error instanceof TypeError && /fetch failed/i.test(error.message))
  );
}

export async function runContinuouslyRefilledWorkerPool<TJob>(options: {
  concurrency: number;
  maxJobs: number | undefined;
  canClaim: (totalClaimed: number) => boolean;
  claimJobs: (limit: number) => Promise<{ claimedCount: number; jobs: TJob[] }>;
  processClaimedJob: (job: TJob) => Promise<ProcessJobResult>;
  idlePollMs?: number;
  sleep?: (ms: number) => Promise<unknown>;
}) {
  const active = new Set<Promise<ProcessJobResult>>();
  const sleepImpl = options.sleep ?? sleep;
  let queueDrained = false;
  let workerMustStop = false;
  let totalClaimed = 0;
  let totalCompleted = 0;
  let totalFailed = 0;
  let totalRetryableFailed = 0;
  let totalClaimFailures = 0;
  let consecutiveClaimFailures = 0;

  while (active.size > 0 || (!workerMustStop && !queueDrained && options.canClaim(totalClaimed))) {
    while (
      active.size < options.concurrency &&
      !workerMustStop &&
      !queueDrained &&
      options.canClaim(totalClaimed)
    ) {
      const remainingJobs =
        options.maxJobs === undefined
          ? options.concurrency - active.size
          : Math.min(
              options.concurrency - active.size,
              Math.max(0, options.maxJobs - totalClaimed),
            );
      if (remainingJobs === 0) {
        queueDrained = true;
        break;
      }

      let claimedCount: number;
      let jobs: TJob[];
      try {
        ({ claimedCount, jobs } = await options.claimJobs(remainingJobs));
      } catch (error) {
        totalClaimFailures += 1;
        consecutiveClaimFailures += 1;
        const retry =
          !workerMustStop &&
          isTransientClaimError(error) &&
          consecutiveClaimFailures <= 3 &&
          options.canClaim(totalClaimed);
        const retryDelayMs = retry
          ? 1000 * 2 ** (consecutiveClaimFailures - 1) + Math.floor(Math.random() * 500)
          : null;
        // Only a claim failure that ends claiming fails the worker. A transient
        // error recovered by retry stays visible in totalClaimFailures, but must
        // not set a non-zero exit code on a shard whose scans all completed.
        if (!retry) totalFailed += 1;
        queueDrained = !retry;
        const message = error instanceof Error ? error.message : String(error);
        logger.error(
          {
            event: "security_scan_claim_failed",
            publicReason: sanitizeWorkerErrorMessage(message),
            requested: remainingJobs,
            scannerPhase: "claim",
            retryDelayMs,
            consecutiveClaimFailures,
          },
          "failed to claim security scan jobs",
        );
        if (retryDelayMs !== null) {
          // Already leased jobs continue running. A new claim never replaces or
          // retries a terminal scan; an unobserved lease uses normal expiry.
          await sleepImpl(retryDelayMs);
          continue;
        }
        break;
      }

      consecutiveClaimFailures = 0;
      totalClaimed += claimedCount;
      if (claimedCount < remainingJobs) {
        queueDrained = true;
      }
      for (const job of jobs) {
        const task = options
          .processClaimedJob(job)
          .catch((error) => {
            const message = error instanceof Error ? error.message : String(error);
            logger.error(
              {
                event: "security_scan_unhandled_process_failure",
                publicReason: sanitizeWorkerErrorMessage(message),
                scannerPhase: "process",
              },
              "security scan job escaped worker error handling",
            );
            return {
              completed: false,
              hardFailed: true,
              retryableFailed: false,
              workerMustStop: true,
            };
          })
          .then((result) => {
            // Stop claims when any job settles fatally, before accounting picks a winner.
            if (result.workerMustStop) workerMustStop = true;
            return result;
          });
        active.add(task);
      }
      if (jobs.length === 0 && queueDrained) break;
    }

    if (active.size > 0) {
      const settled = await Promise.race(
        [...active].map(async (task) => ({ result: await task, task })),
      );
      active.delete(settled.task);
      if (settled.result.completed) totalCompleted += 1;
      if (settled.result.hardFailed) totalFailed += 1;
      if (settled.result.retryableFailed) totalRetryableFailed += 1;
      if (active.size > 0 || !queueDrained) continue;
    }

    if (workerMustStop) break;
    const maxJobsReached = options.maxJobs !== undefined && totalClaimed >= options.maxJobs;
    if (queueDrained && !maxJobsReached && options.idlePollMs && options.canClaim(totalClaimed)) {
      await sleepImpl(options.idlePollMs);
      queueDrained = false;
      continue;
    }
    break;
  }

  return {
    totalClaimed,
    totalClaimFailures,
    totalCompleted,
    totalFailed,
    totalRetryableFailed,
  };
}

export async function publishWorkerHealthSummary(
  diagnosticsRoot: string,
  summary: ReturnType<typeof calculateSecurityScanWorkerHealthSummary>,
) {
  await mkdir(diagnosticsRoot, { recursive: true });
  await writeFile(
    join(diagnosticsRoot, "worker-summary.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  const stepSummaryPath = process.env.GITHUB_STEP_SUMMARY?.trim();
  if (stepSummaryPath) {
    await appendFile(stepSummaryPath, renderSecurityScanWorkerSummaryMarkdown(summary));
  }
}

async function main() {
  const { batchLimit, maxJobs, maxRuntimeMs, leaseMs, lane, diagnosticsRoot } = parseArgs();
  assertCodexWorkerExecutionAllowed(process.env);
  maskKnownWorkerSecrets();
  const convexUrl = process.env.CONVEX_URL ?? process.env.VITE_CONVEX_URL;
  if (!convexUrl) throw new Error("CONVEX_URL or VITE_CONVEX_URL is required");
  const token = requireEnv("SECURITY_SCAN_WORKER_TOKEN");
  const client = new ConvexHttpClient(convexUrl);
  const workerId =
    process.env.CODEX_SECURITY_SCAN_WORKER_ID ??
    `github-actions:${process.env.GITHUB_RUN_ID ?? process.pid}:${
      process.env.GITHUB_RUN_ATTEMPT ?? "1"
    }:${process.env.CODEX_SECURITY_SCAN_SHARD ?? process.env.GITHUB_JOB ?? "0"}`;
  const startedAt = Date.now();
  const claimDeadline = startedAt + maxRuntimeMs;
  const workerDeadline = securityWorkerDeadline(
    startedAt,
    pluginScanBudget.manualWorkerMs,
    process.env.SECURITY_SCAN_WORKER_HOST_DEADLINE_MS,
  );
  const outcomes: SecurityScanJobHealth[] = [];

  logger.info(
    { diagnosticsRoot, event: "security_scan_diagnostics_directory", lane, workerId },
    "security scan diagnostics directory",
  );

  const sharedShardIndex = Number(
    process.env.CODEX_SECURITY_SCAN_SHARD?.match(/shared-(\d+)/)?.[1] ?? 0,
  );
  if (lane === "shared" && sharedShardIndex > 0) {
    await sleep(sharedShardIndex * 250);
  }

  let assignedJobIds = readWorkerAssignment(
    process.env.CODEX_SECURITY_SCAN_ASSIGNED_JOBS,
    lane,
    process.env.CODEX_SECURITY_SCAN_SHARD,
    Number(process.env.CODEX_SECURITY_SCAN_SHARED_WORKERS || "9"),
  );
  logger.info(
    {
      event: "security_scan_assignment",
      mode: assignedJobIds === undefined ? "queue" : "assigned",
      assignedJobs: assignedJobIds?.length,
      workerId,
    },
    "security scan job assignment",
  );
  const stats = await runContinuouslyRefilledWorkerPool({
    concurrency: batchLimit,
    maxJobs,
    canClaim: () =>
      canAdmitSecurityScan(Date.now(), claimDeadline, workerDeadline, pluginScanBudget.manualJobMs),
    claimJobs: async (limit) => {
      const leases = (await client.action(api.securityScan.claimCodexScanJobLeases, {
        token,
        workerId,
        lane,
        limit,
        leaseMs,
        assignedJobIds: assignedJobIds as Id<"securityScanJobs">[] | undefined,
      })) as ClaimedJobLease[];
      // Stop reading running/completed jobs during refills. Automatic retries remain
      // on the same backend IDs and are picked up by a later local dispatch.
      if (assignedJobIds !== undefined) {
        const claimed = new Set(leases.map((lease) => lease._id));
        assignedJobIds = assignedJobIds.filter((id) => !claimed.has(id));
      }
      const hydrated = await Promise.all(
        leases.map(async (lease) => {
          try {
            return {
              job: (await client.action(api.securityScan.hydrateCodexScanJob, {
                token,
                workerId,
                jobId: lease._id as Id<"securityScanJobs">,
                leaseToken: lease.leaseToken,
              })) as ClaimedJob | null,
              requeued: false,
            };
          } catch (error) {
            const message = sanitizeWorkerErrorMessage(
              error instanceof Error ? error.message : String(error),
            );
            await client.action(api.securityScan.requeueCodexScanJobLease, {
              token,
              workerId,
              jobId: lease._id as Id<"securityScanJobs">,
              leaseToken: lease.leaseToken,
            });
            logger.error(
              {
                event: "security_scan_hydration_failed",
                jobId: lease._id,
                publicReason: message,
                scannerPhase: "hydrate",
              },
              "failed to hydrate security scan job",
            );
            return { job: null, requeued: true };
          }
        }),
      );
      const jobs = hydrated
        .map((outcome) => outcome.job)
        .filter((job): job is ClaimedJob => job !== null);
      const requeued = hydrated.filter((outcome) => outcome.requeued).length;
      logger.info(
        {
          claimed: leases.length,
          event: "security_scan_jobs_claimed",
          hydrated: jobs.length,
          lane,
          leaseMs,
          requeued,
          requested: limit,
          workerId,
        },
        "claimed security scan jobs",
      );
      return { claimedCount: leases.length, jobs };
    },
    processClaimedJob: async (job) => {
      const processStartedAt = Date.now();
      let reported = false;
      try {
        const result = await processJob(client, token, job, diagnosticsRoot, (health) => {
          reported = true;
          outcomes.push(health);
        });
        if (!reported) {
          outcomes.push({
            completed: result.completed,
            durationMs: Date.now() - processStartedAt,
            failureStage: result.completed ? undefined : "unclassified",
            judgeStageFailed: false,
            scannerStageFailed: false,
            timedOut: false,
          });
        }
        return result;
      } catch (error) {
        if (!reported) {
          outcomes.push({
            completed: false,
            durationMs: Date.now() - processStartedAt,
            failureStage: "unclassified",
            judgeStageFailed: false,
            scannerStageFailed: false,
            timedOut: false,
          });
        }
        throw error;
      }
    },
    idlePollMs: lane === "priority" ? 15_000 : undefined,
  });

  let queueHealth: SecurityScanQueueHealth | undefined;
  let queueHealthError: string | undefined;
  try {
    queueHealth = (await client.action(api.securityScan.getCodexScanQueueHealth, {
      token,
    })) as SecurityScanQueueHealth;
  } catch (error) {
    queueHealthError = sanitizeWorkerErrorMessage(
      error instanceof Error ? error.message : String(error),
    );
    logger.error(
      {
        event: "security_scan_queue_health_failed",
        publicReason: queueHealthError,
        workerId,
      },
      "failed to read security scan queue health",
    );
  }

  const remainingRuntimeMs = claimDeadline - Date.now();
  if (remainingRuntimeMs <= 0) {
    logger.info(
      {
        event: "security_scan_claim_window_closed",
        remainingRuntimeMs,
        workerId,
      },
      "stopping before claiming another security scan job",
    );
  }

  logger.info(
    {
      elapsedMs: Date.now() - startedAt,
      event: "security_scan_worker_summary",
      lane,
      ...stats,
      workerId,
    },
    "security scan worker summary",
  );
  const summary = calculateSecurityScanWorkerHealthSummary({
    durationMs: Date.now() - startedAt,
    outcomes,
    pool: stats,
    queueHealth,
    queueHealthError,
    workerId,
  });
  await publishWorkerHealthSummary(diagnosticsRoot, summary);
  if (stats.totalFailed > 0) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
