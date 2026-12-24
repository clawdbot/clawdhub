import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { reusableAigAnalysis } from "./aigAnalysis";
import { normalizeSecurityScanStatus } from "./securityScanPolicy";

type Scan = NonNullable<Doc<"skillsShMirrorDigests">["scan"]>;
type Checks = NonNullable<Scan["checks"]>;
type CheckStatus = Checks["clawscan"];
type Reports = Pick<
  Doc<"skillScanRequests">,
  "llmAnalysis" | "aigAnalysis" | "skillSpectorAnalysis"
>;

function checkStatus(value: string | undefined): CheckStatus {
  const status = normalizeSecurityScanStatus(value);
  return status === "clean" || status === "suspicious" || status === "malicious"
    ? status
    : "failed";
}

function worstStatus(statuses: CheckStatus[]): CheckStatus {
  if (statuses.includes("malicious")) return "malicious";
  if (statuses.includes("suspicious")) return "suspicious";
  return statuses.every((status) => status === "clean") ? "clean" : "failed";
}

export function skillsShMirrorScanStatus(checks: Checks): CheckStatus {
  return worstStatus([
    checks.clawscan,
    checks.aig,
    checks.skillSpector,
    checks.skillSpectorInspection === "completed" ? "clean" : "failed",
  ]);
}

export function assessSkillsShMirrorScan(reports: Reports) {
  const llm = reports.llmAnalysis;
  const aig = reusableAigAnalysis(reports.aigAnalysis);
  const spector = reports.skillSpectorAnalysis;
  const checks: Checks = {
    clawscan: worstStatus([
      checkStatus(llm?.status),
      checkStatus(llm?.verdict ?? llm?.status),
      Number.isFinite(llm?.checkedAt) ? "clean" : "failed",
    ]),
    aig: worstStatus([
      checkStatus(reports.aigAnalysis?.status),
      aig && !aig.error?.trim() ? "clean" : "failed",
    ]),
    skillSpector: worstStatus([
      checkStatus(spector?.status),
      spector &&
      !spector.error?.trim() &&
      Number.isFinite(spector.checkedAt) &&
      Number.isInteger(spector.issueCount) &&
      spector.issueCount >= 0
        ? "clean"
        : "failed",
    ]),
    skillSpectorInspection: spector?.inspectionStatus ?? "missing",
  };
  return { checks, status: skillsShMirrorScanStatus(checks) };
}

// Detailed scanner reports expire. Upgrade legacy receipts only from the exact
// completed request whose result was written back to this digest.
export async function readSkillsShMirrorScanAssessment(
  ctx: Pick<QueryCtx, "db">,
  digest: Doc<"skillsShMirrorDigests">,
) {
  const scan = digest.scan;
  if (scan?.kind !== "clawscan" || !scan.jobId || scan.status === "pending") return null;
  if (scan.checks) {
    return {
      checks: scan.checks,
      status: worstStatus([checkStatus(scan.status), skillsShMirrorScanStatus(scan.checks)]),
    };
  }
  const [request, job] = await Promise.all([ctx.db.get(scan.requestId), ctx.db.get(scan.jobId)]);
  if (
    request?.sourceKind !== "upload" ||
    request.skillsShMirrorDigestId !== digest._id ||
    request.securityScanJobId !== scan.jobId ||
    request.sha256hash !== scan.githubContentHash ||
    request.status !== "succeeded" ||
    request.writtenBack !== true ||
    (job &&
      (job.targetKind !== "skillScanRequest" ||
        job.skillScanRequestId !== request._id ||
        job.status !== "succeeded"))
  )
    return null;
  return assessSkillsShMirrorScan(request);
}
