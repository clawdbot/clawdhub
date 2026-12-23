/* @vitest-environment node */

import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

describe("skills.sh production synchronization workflow", () => {
  it("coalesces recurring syncs separately from the single experiment and shares the production lock", async () => {
    const workflow = parseYaml(await readFile(".github/workflows/skills-sh-sync.yml", "utf8")) as {
      concurrency?: { group?: string; queue?: string; "cancel-in-progress"?: boolean };
      jobs: Record<
        string,
        {
          concurrency?: { group?: string; queue?: string; "cancel-in-progress"?: boolean };
          environment?: { name?: string } | string;
          permissions?: Record<string, string>;
          steps?: Array<{
            env?: Record<string, unknown>;
            name?: string;
            run?: string;
            uses?: string;
          }>;
        }
      >;
      on?: {
        schedule?: Array<{ cron?: string; timezone?: string }>;
        workflow_dispatch?: { inputs?: Record<string, unknown> };
      };
      permissions?: Record<string, string>;
    };

    expect(workflow.on?.schedule).toEqual([{ cron: "0 3 * * 0", timezone: "America/Los_Angeles" }]);
    expect(workflow.on?.workflow_dispatch?.inputs?.publication_mode).toEqual({
      description: expect.any(String),
      required: true,
      default: "refresh",
      type: "choice",
      options: ["refresh", "import-only", "verify-and-activate"],
    });
    const deploy = parseYaml(await readFile(".github/workflows/deploy.yml", "utf8")) as {
      concurrency?: { group?: string; queue?: string; "cancel-in-progress"?: boolean };
    };
    expect(workflow.concurrency).toEqual({
      group:
        "${{ inputs.deploy_experiment_sha != '' && format('skills-sh-deploy-experiment-{0}', github.ref) || format('skills-sh-sync-{0}', github.ref) }}",
      queue: "single",
      "cancel-in-progress": false,
    });
    expect(workflow.permissions).toEqual({ contents: "read", "id-token": "write" });

    const job = workflow.jobs.sync;
    expect(job?.concurrency).toEqual({
      group: "deploy-production",
      queue: "max",
      "cancel-in-progress": false,
    });
    expect(deploy.concurrency).toEqual(job?.concurrency);
    expect(job?.environment).toEqual({ name: "Production" });
    expect(job?.permissions).toEqual({ contents: "read", "id-token": "write" });
    const run = job?.steps?.map((step) => step.run ?? "").join("\n") ?? "";
    const serializedSteps = JSON.stringify(job?.steps ?? []);
    expect(run).toContain("refs/heads/main");
    expect(serializedSteps).toContain("https://clawhub.ai/ops/skills-sh/mirror");
    expect(run).toContain("bun scripts/skills-sh-catalog/sync.ts");
    expect(run).not.toContain("CLAWHUB_SKILLS_SH_SYNC_TOKEN");
    // Proof is written after the sync CLI finishes cleanup, even on failure.
    const syncIndex =
      job.steps?.findIndex((step) => step.run?.includes("bun scripts/skills-sh-catalog/sync.ts")) ??
      -1;
    const proofIndex =
      job.steps?.findIndex((step) => step.name === "Upload skills.sh synchronization proof") ?? -1;
    expect(syncIndex).toBeGreaterThanOrEqual(0);
    expect(job.steps?.[syncIndex]?.env?.CLAWHUB_SKILLS_SH_SYNC_PUBLICATION_MODE).toBe(
      "${{ inputs.publication_mode || 'refresh' }}",
    );
    expect(run).toContain('"$PUBLICATION_MODE" != "refresh"');
    expect(proofIndex).toBeGreaterThan(syncIndex);
    expect(job.steps?.[proofIndex]?.uses).toMatch(/^actions\/upload-artifact@/);
  });
});
