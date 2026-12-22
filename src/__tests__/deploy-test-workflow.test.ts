import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

type WorkflowStep = {
  env?: Record<string, string>;
  id?: string;
  if?: string;
  name?: string;
  run?: string;
  uses?: string;
  with?: Record<string, string>;
};

type WorkflowJob = {
  environment?: { name?: string; url?: string };
  if?: string;
  needs?: string;
  permissions?: Record<string, string>;
  steps?: WorkflowStep[];
};

async function readWorkflow() {
  return parseYaml(await readFile(".github/workflows/deploy-test.yml", "utf8")) as {
    concurrency?: {
      group?: string;
      "cancel-in-progress"?: boolean;
    };
    jobs?: Record<string, WorkflowJob>;
    on?: {
      push?: {
        branches?: string[];
      };
      workflow_dispatch?: {
        inputs?: Record<string, { required?: boolean }>;
      };
    };
    permissions?: Record<string, string>;
  };
}

describe("Test deploy workflow", () => {
  it("deploys only the exact current next head from a push or dispatch", async () => {
    const workflow = await readWorkflow();
    const job = workflow.jobs?.["deploy-test"];
    const steps = job?.steps ?? [];
    const revisionStep = steps.find((step) => step.name === "Resolve deployment revision");
    const revision = revisionStep?.run ?? "";

    expect(Object.keys(workflow.on ?? {}).sort()).toEqual(["push", "workflow_dispatch"]);
    expect(workflow.on?.push).toEqual({ branches: ["next"] });
    expect(workflow.on?.workflow_dispatch?.inputs?.expected_sha?.required).toBe(true);
    expect(workflow.concurrency).toEqual({
      group: "deploy-test",
      "cancel-in-progress": false,
    });
    expect(job?.if).toBe(
      "github.ref == 'refs/heads/next' && (github.event_name == 'push' || " +
        "(github.event_name == 'workflow_dispatch' && inputs.expected_sha != ''))",
    );
    expect(steps[0]?.with?.ref).toBe("${{ github.sha }}");
    expect(revisionStep?.env?.EXPECTED_SHA).toBe(
      "${{ github.event_name == 'push' && github.sha || inputs.expected_sha }}",
    );
    expect(revision).not.toContain("${{");
    expect(revision).toContain('"$GITHUB_REF" != refs/heads/next');
    expect(revision).toContain("+refs/heads/next:refs/remotes/origin/next");
    expect(revision).toContain(
      '"$EXPECTED_SHA" != "$deploy_sha" || "$deploy_sha" != "$current_sha"',
    );
    expect(revision).not.toContain("main");
    expect(revision).not.toContain("pe/claw-");
  });

  it("refuses a superseded or mismatched revision before any deployment step", async () => {
    const workflow = await readWorkflow();
    const steps = workflow.jobs?.["deploy-test"]?.steps ?? [];
    const revision = steps.find((step) => step.name === "Resolve deployment revision");
    const root = await mkdtemp(join(tmpdir(), "deploy-test-revision-"));
    const head = "a".repeat(40);
    const other = "b".repeat(40);
    try {
      // Stub git so the guard runs without a repository or network.
      const git = join(root, "git");
      await writeFile(
        git,
        [
          "#!/usr/bin/env bash",
          'case "$1 $2" in',
          '  "rev-parse HEAD") echo "$TEST_HEAD_SHA" ;;',
          '  "rev-parse origin/next") echo "$TEST_NEXT_SHA" ;;',
          '  "hash-object "*) echo fixture ;;',
          "esac",
          "",
        ].join("\n"),
      );
      await chmod(git, 0o755);
      // macOS has no sha256sum by default; the fixture digest is not under test here.
      const sha256sum = join(root, "sha256sum");
      await writeFile(sha256sum, "#!/usr/bin/env bash\ncat\n");
      await chmod(sha256sum, 0o755);
      const run = (env: Record<string, string>) => {
        const output = join(root, `output-${Math.random().toString(36).slice(2)}`);
        const result = spawnSync("bash", ["-c", revision?.run ?? "exit 97"], {
          env: {
            ...process.env,
            PATH: `${root}:${process.env.PATH}`,
            GITHUB_EVENT_NAME: "push",
            GITHUB_OUTPUT: output,
            GITHUB_REF: "refs/heads/next",
            EXPECTED_SHA: head,
            TEST_HEAD_SHA: head,
            TEST_NEXT_SHA: head,
            ...env,
          },
        });
        return { output, status: result.status };
      };

      const accepted = run({});
      expect(accepted.status).toBe(0);
      expect(await readFile(accepted.output, "utf8")).toContain(`deploy_sha=${head}`);
      expect(run({ GITHUB_EVENT_NAME: "workflow_dispatch" }).status).toBe(0);

      expect(run({ GITHUB_REF: "refs/heads/main" }).status).toBe(1);
      expect(run({ GITHUB_REF: "refs/heads/pe/claw-590-trending-snapshot" }).status).toBe(1);
      expect(run({ GITHUB_EVENT_NAME: "pull_request" }).status).toBe(1);
      expect(run({ GITHUB_EVENT_NAME: "workflow_run" }).status).toBe(1);
      expect(run({ EXPECTED_SHA: "" }).status).toBe(1);
      expect(run({ EXPECTED_SHA: head.slice(0, 12) }).status).toBe(1);
      expect(run({ EXPECTED_SHA: other }).status).toBe(1);
      expect(run({ TEST_NEXT_SHA: other }).status).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("waits for exact-SHA next CI on pushes before changing Test", async () => {
    const workflow = await readWorkflow();
    const job = workflow.jobs?.["deploy-test"];
    const steps = job?.steps ?? [];
    const indexOf = (name: string) => steps.findIndex((step) => step.name === name);
    const wait = steps.find((step) => step.name === "Wait for successful next CI");
    const recheck = steps.find((step) => step.name === "Recheck next head after CI");
    const ci = parseYaml(await readFile(".github/workflows/ci.yml", "utf8")) as {
      on?: { push?: { branches?: string[] } };
    };

    expect(ci.on?.push?.branches).toContain("next");
    expect(job?.permissions).toEqual({ actions: "read", contents: "read" });
    expect(wait?.if).toBe("github.event_name == 'push'");
    expect(recheck?.if).toBe("github.event_name == 'push'");
    expect(wait?.env).toEqual({
      DEPLOY_SHA: "${{ steps.revision.outputs.deploy_sha }}",
      GH_TOKEN: "${{ github.token }}",
    });
    expect(wait?.run).toContain("actions/workflows/ci.yml/runs");
    expect(wait?.run).toContain("-f branch=next -f event=push");
    expect(indexOf("Wait for successful next CI")).toBeGreaterThan(
      indexOf("Resolve deployment revision"),
    );
    expect(indexOf("Recheck next head after CI")).toBeGreaterThan(
      indexOf("Wait for successful next CI"),
    );
    // Both gates precede the first step that receives a deployment credential.
    expect(indexOf("Check Test configuration")).toBeGreaterThan(
      indexOf("Recheck next head after CI"),
    );
    expect(steps.findIndex((step) => step.env?.CONVEX_DEPLOY_KEY || step.env?.VERCEL_TOKEN)).toBe(
      indexOf("Check Test configuration"),
    );
  });

  it("admits only a successful push CI run for the deployed next commit", async () => {
    const workflow = await readWorkflow();
    const steps = workflow.jobs?.["deploy-test"]?.steps ?? [];
    const wait = steps.find((step) => step.name === "Wait for successful next CI");
    const root = await mkdtemp(join(tmpdir(), "deploy-test-ci-gate-"));
    const sha = "a".repeat(40);
    try {
      // Stub the API read and the delay, and shorten the 30-minute retry budget.
      expect(wait?.run).toContain("for attempt in {1..180}; do");
      const script = wait?.run?.replace("{1..180}", "{1..3}") ?? "exit 97";
      const gh = join(root, "gh");
      await writeFile(
        gh,
        '#!/usr/bin/env bash\n[[ -n "${TEST_GH_FAIL:-}" ]] && exit 1\nprintf "%s" "$TEST_CI_RUNS"\n',
      );
      await writeFile(join(root, "sleep"), "#!/usr/bin/env bash\nexit 0\n");
      await chmod(gh, 0o755);
      await chmod(join(root, "sleep"), 0o755);
      const ciRun = (overrides: Record<string, unknown>) => ({
        conclusion: "success",
        event: "push",
        head_branch: "next",
        head_sha: sha,
        html_url: "https://example.invalid/run",
        run_number: 1,
        status: "completed",
        ...overrides,
      });
      const run = (runs: unknown[], env: Record<string, string> = {}) =>
        spawnSync("bash", ["-c", script], {
          env: {
            ...process.env,
            PATH: `${root}:${process.env.PATH}`,
            DEPLOY_SHA: sha,
            GITHUB_REPOSITORY: "openclaw/clawhub",
            TEST_CI_RUNS: JSON.stringify({ workflow_runs: runs }),
            ...env,
          },
        }).status;

      expect(run([ciRun({})])).toBe(0);
      // The newest run for the commit decides, so a passing rerun supersedes a failure.
      expect(run([ciRun({ conclusion: "failure" }), ciRun({ run_number: 2 })])).toBe(0);
      expect(run([ciRun({}), ciRun({ conclusion: "failure", run_number: 2 })])).toBe(1);
      expect(run([ciRun({ conclusion: "failure" })])).toBe(1);
      expect(run([ciRun({ conclusion: "cancelled" })])).toBe(1);
      expect(run([ciRun({ conclusion: null, status: "in_progress" })])).toBe(1);
      expect(run([])).toBe(1);
      expect(run([ciRun({ head_branch: "main" })])).toBe(1);
      expect(run([ciRun({ event: "pull_request" })])).toBe(1);
      expect(run([ciRun({ head_sha: "b".repeat(40) })])).toBe(1);
      expect(run([ciRun({})], { TEST_GH_FAIL: "1" })).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("uses only the Test environment and narrowly scoped secrets", async () => {
    const workflow = await readWorkflow();
    const job = workflow.jobs?.["deploy-test"];
    const steps = job?.steps ?? [];

    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(job?.environment).toEqual({
      name: "Test",
      url: "${{ vars.SITE_URL }}",
    });
    expect(steps.filter((step) => step.env?.CONVEX_DEPLOY_KEY).map((step) => step.name)).toEqual([
      "Check Test configuration",
      "Enable Test rollout modes",
      "Deploy Convex Test",
      "Stamp Convex build SHA",
      "Stamp Convex deploy time",
      "Verify Convex contract",
      "Verify Test rollout capabilities",
      "Apply additive Test fixtures",
    ]);
    expect(steps.filter((step) => step.env?.VERCEL_TOKEN).map((step) => step.name)).toEqual([
      "Check Test configuration",
      "Deploy unpromoted Vercel Test candidate",
      "Assign stable Test alias",
    ]);
    expect(steps.find((step) => step.name === "Check Test configuration")?.run).toContain(
      "prod:academic-chihuahua-392\\|*",
    );
  });

  it("keeps the previous build marker when the Convex deployment fails", async () => {
    const workflow = await readWorkflow();
    const steps = workflow.jobs?.["deploy-test"]?.steps ?? [];
    const root = await mkdtemp(join(tmpdir(), "endor-test-deploy-"));
    try {
      const marker = join(root, "marker");
      const bun = join(root, "bun");
      const bunx = join(root, "bunx");
      await writeFile(bun, '#!/usr/bin/env bash\nexit "${TEST_DEPLOY_EXIT:-0}"\n');
      await writeFile(bunx, '#!/usr/bin/env bash\nprintf "%s" "$5" > "$TEST_BUILD_MARKER"\n');
      await chmod(bun, 0o755);
      await chmod(bunx, 0o755);
      for (const failure of ["1", "0"]) {
        await writeFile(marker, "previous-sha");
        for (const step of steps.filter(
          (s) => s.name === "Deploy Convex Test" || s.name === "Stamp Convex build SHA",
        )) {
          const script =
            step.run?.replace("${{ steps.revision.outputs.deploy_sha }}", "selected-sha") ?? "";
          const result = spawnSync("bash", ["-c", script], {
            env: {
              ...process.env,
              PATH: `${root}:${process.env.PATH}`,
              TEST_DEPLOY_EXIT: failure,
              TEST_BUILD_MARKER: marker,
            },
          });
          if (result.status !== 0) break;
        }
        expect(await readFile(marker, "utf8")).toBe(
          failure === "1" ? "previous-sha" : "selected-sha",
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("smokes the candidate before assigning the stable alias and verifies it afterward", async () => {
    const workflow = await readWorkflow();
    const steps = workflow.jobs?.["deploy-test"]?.steps ?? [];
    const indexOf = (name: string) => steps.findIndex((step) => step.name === name);
    const deployStep = steps.find(
      (step) => step.name === "Deploy unpromoted Vercel Test candidate",
    );
    const aliasStep = steps.find((step) => step.name === "Assign stable Test alias");

    expect(indexOf("Deploy Convex Test")).toBeGreaterThanOrEqual(0);
    expect(indexOf("Apply additive Test fixtures")).toBeGreaterThan(indexOf("Deploy Convex Test"));
    expect(indexOf("Deploy unpromoted Vercel Test candidate")).toBeGreaterThan(
      indexOf("Apply additive Test fixtures"),
    );
    expect(indexOf("Smoke Test candidate HTTP")).toBeGreaterThan(
      indexOf("Deploy unpromoted Vercel Test candidate"),
    );
    expect(indexOf("Smoke Test candidate UI")).toBeGreaterThan(
      indexOf("Smoke Test candidate HTTP"),
    );
    expect(indexOf("Assign stable Test alias")).toBeGreaterThan(indexOf("Smoke Test candidate UI"));
    expect(indexOf("Verify stable Test URL")).toBeGreaterThan(indexOf("Assign stable Test alias"));
    expect(deployStep?.run).toContain("--target=preview");
    expect(deployStep?.run).toContain('--scope "$VERCEL_SCOPE"');
    expect(deployStep?.run).toContain("--build-env CONVEX_DEPLOY_KEY=");
    expect(deployStep?.run).not.toContain("--build-env VERCEL_ENV=");
    expect(deployStep?.run).toContain("--build-env VERCEL_TARGET_ENV=test");
    expect(deployStep?.run).toContain("--env VERCEL_TARGET_ENV=test");
    expect(deployStep?.run).toContain("--build-env CLAWHUB_SKILLS_SH_ROLLOUT_MODE=test");
    expect(deployStep?.run).toContain("--build-env CLAWHUB_GITHUB_SKILL_SYNC_ROLLOUT_MODE=test");
    expect(deployStep?.run).toContain("--env CLAWHUB_SKILLS_SH_ROLLOUT_MODE=test");
    expect(deployStep?.run).toContain("--env CLAWHUB_GITHUB_SKILL_SYNC_ROLLOUT_MODE=test");
    expect(aliasStep?.run).toContain("vercel@50.44.0 alias set");
    expect(aliasStep?.run).toContain('"$DEPLOYMENT_URL"');
    expect(aliasStep?.run).not.toContain("${{ steps.vercel.outputs.deployment_url }}");
    expect(aliasStep?.run).toContain('--scope "$VERCEL_SCOPE"');
  });

  it("activates and reads back both rollout modes only in permanent Test", async () => {
    const workflow = await readWorkflow();
    const steps = workflow.jobs?.["deploy-test"]?.steps ?? [];
    const enable = steps.find((step) => step.name === "Enable Test rollout modes");
    const verify = steps.find((step) => step.name === "Verify Test rollout capabilities");

    expect(enable?.run).toContain("CLAWHUB_SKILLS_SH_ROLLOUT_MODE test");
    expect(enable?.run).toContain("CLAWHUB_GITHUB_SKILL_SYNC_ROLLOUT_MODE test");
    expect(verify?.run).toContain("rolloutCapabilities:getPublicCapabilities");
    expect(verify?.run).toContain('.environment == "test"');
    expect(verify?.run).toContain(".skillsSh.runtimeEnabled == true");
    expect(verify?.run).toContain(".githubSkillSync.selfServiceEnabled == true");
  });

  it("proves both immutable controlled mirror entries before cleanup", async () => {
    const workflow = await readWorkflow();
    const step = workflow.jobs?.["claw563-mirror-load"]?.steps?.find(
      (candidate) =>
        candidate.name === "Load and prove the authenticated leaderboard mirror foundation",
    );
    const run = step?.run ?? "";

    expect(run).toContain('"externalId":"patrick-erichsen/skills/html"');
    expect(run).toContain('"externalId":"steipete/clawdis/discrawl"');
    expect(run).toContain("050daba89f6b6636470add5cb300aac46a412cf8");
    expect(run).toContain("690ed564419291ca6e832dc69b53061300075b62");
    expect(run).toContain("claw563-discrawl-entry.json");
  });

  it("runs the CLAW-589 proof only for its exact branch and label", async () => {
    const workflow = await readWorkflow();
    const job = workflow.jobs?.["claw589-trending-load"];
    const step = job?.steps?.find(
      (candidate) =>
        candidate.name === "Observe and prove the authenticated skills.sh Trending overlay",
    );
    const run = step?.run ?? "";

    expect(job?.if).toContain(
      "github.event.pull_request.head.ref == 'pe/claw-589-trending-rank-overlay'",
    );
    expect(job?.if).toContain("test-trending-load");
    expect(job?.environment?.name).toBe("Test");
    expect(run).toContain("bun run skills-sh:prove-trending");
    expect(run).toContain("appMeta:getDeploymentInfo");
    expect(run).toContain("CLAW-589 fail-closed cleanup");
    expect(run).toContain("proof/claw-589/active-run.json");
    expect(run).toContain(".runId == $ownedRun");
    expect(run).toContain("trending24hInstalls == null");
    expect(run).toContain("revokedStatus");
  });

  it("runs the CLAW-577 search proof only for its exact guarded branch", async () => {
    const workflow = await readWorkflow();
    const job = workflow.jobs?.["claw577-search-proof"];
    const proofStep = job?.steps?.find(
      (candidate) => candidate.name === "Prove canonical search order and cost in permanent Test",
    );
    const upload = job?.steps?.find(
      (candidate) => candidate.name === "Upload permanent Test canonical search proof",
    );
    const run = proofStep?.run ?? "";

    expect(job?.needs).toBe("deploy-test");
    expect(job?.if).toContain(
      "github.event.pull_request.head.ref == 'pe/claw-577-canonical-mixed-search'",
    );
    expect(job?.if).toContain("test-search-load");
    expect(job?.if).toContain("inputs.branch_test_confirm == 'deploy-claw-577-to-permanent-test'");
    expect(job?.environment?.name).toBe("Test");
    expect(job?.steps?.[0]?.with?.ref).toContain("github.event.pull_request.head.sha");
    expect(proofStep?.env?.DEPLOY_SHA).toBe("${{ needs.deploy-test.outputs.deploy_sha }}");
    expect(run).toContain("appMeta:getDeploymentInfo");
    expect(run).toContain("searchTestFixtures:seedCanonicalSearchTestFixture");
    expect(run).toContain("bun run search:prove-test");
    expect(run).toContain("trap cleanup EXIT");
    expect(run).toContain("searchTestFixtures:cleanupCanonicalSearchTestFixture");
    expect(run).toContain("searchTestFixtures:readCanonicalSearchTestFixture");
    expect(run).toContain("claw577-cleanup-recovery.json");
    expect(upload?.uses).toBe("actions/upload-artifact@v7");
    expect(upload?.with?.name).toBe("claw577-search-proof");
    expect(upload?.with?.["if-no-files-found"]).toBe("error");
    expect(upload?.with?.path).toContain("proof/claw-577/canonical-search-test-proof.json");
    expect(upload?.with?.path).toContain("claw577-cleanup.json");
  });

  it("runs the CLAW-583 external catalog proof only for its exact guarded branch", async () => {
    const workflow = await readWorkflow();
    const job = workflow.jobs?.["claw583-external-catalog-proof"];
    const proofStep = job?.steps?.find(
      (candidate) =>
        candidate.name ===
        "Prove external search, detail, install, verify, and cleanup in permanent Test",
    );
    const upload = job?.steps?.find(
      (candidate) => candidate.name === "Upload permanent Test external catalog proof",
    );
    const run = proofStep?.run ?? "";

    expect(job?.needs).toBe("deploy-test");
    expect(job?.if).toContain(
      "github.event.pull_request.head.ref == 'pe/claw-583-mirrored-search-journey'",
    );
    expect(job?.if).toContain("test-external-catalog");
    expect(job?.if).toContain("inputs.branch_test_confirm == 'deploy-claw-583-to-permanent-test'");
    expect(job?.environment?.name).toBe("Test");
    expect(job?.steps?.[0]?.with?.ref).toContain("github.event.pull_request.head.sha");
    expect(proofStep?.env?.DEPLOY_SHA).toBe("${{ needs.deploy-test.outputs.deploy_sha }}");
    expect(run).toContain("skillsShPublicTestFixtures:activateControlledExternalSkill");
    expect(run).toContain("skillsShPublicTestFixtures:deactivateControlledExternalSkill");
    expect(run).toContain("search:searchSkills");
    expect(run).toContain("skills-sh%3Apatrick-erichsen%2Fskills%2Fhtml");
    expect(run).toContain('[[ "$status" == "404" ]]');
    expect(run).toContain("trap cleanup EXIT");
    expect(run).toContain("e2e/skills-sh-external.pw.test.ts");
    expect(upload?.uses).toBe("actions/upload-artifact@v7");
    expect(upload?.with?.name).toBe("claw583-external-catalog-proof");
    expect(upload?.with?.["if-no-files-found"]).toBe("error");
    expect(upload?.with?.path).toContain("proof/claw-583/external-flow.webm");
    expect(upload?.with?.path).toContain("proof/claw-583/external-detail.png");
    expect(upload?.with?.path).toContain("claw583-cleanup-readback.json");
  });

  it("runs the CLAW-590 materialization proof only for its exact guarded branch", async () => {
    const workflow = await readWorkflow();
    const job = workflow.jobs?.["claw590-canonical-trending-proof"];
    const proofStep = job?.steps?.find(
      (candidate) =>
        candidate.name === "Prove canonical Trending materialization and API in permanent Test",
    );
    const upload = job?.steps?.find(
      (candidate) => candidate.name === "Upload permanent Test canonical Trending proof",
    );
    const run = proofStep?.run ?? "";

    expect(job?.needs).toBe("deploy-test");
    expect(job?.if).toContain("github.ref == 'refs/heads/pe/claw-590-trending-snapshot'");
    expect(job?.if).toContain("inputs.branch_test_confirm == 'deploy-claw-590-to-permanent-test'");
    expect(job?.if).toContain("inputs.expected_sha == needs.deploy-test.outputs.deploy_sha");
    expect(job?.environment?.name).toBe("Test");
    expect(job?.steps?.[0]?.with?.ref).toBe("${{ inputs.expected_sha }}");
    expect(proofStep?.env?.DEPLOY_SHA).toBe("${{ needs.deploy-test.outputs.deploy_sha }}");
    expect(run).toContain("appMeta:getDeploymentInfo");
    expect(run).toContain("bun run trending:prove-test");
    expect(run).toContain("trap cleanup EXIT");
    expect(run).toContain("canonicalTrendingTestFixtures:cleanupCanonicalTrendingProof");
    expect(run).toContain("canonicalTrendingTestFixtures:readCanonicalTrendingProof");
    expect(run).toContain("canonicalTrendingTestFixtures:seedCanonicalTrendingSourceFixture");
    expect(run).toContain("canonicalTrendingTestFixtures:cleanupCanonicalTrendingSourceFixture");
    expect(run).toContain("canonicalTrendingTestFixtures:readCanonicalTrendingSourceFixture");
    expect(run).toContain("claw590-recovery-readback.json");
    expect(run).toContain("claw590-source-cleanup-readback.json");
    expect(run).toContain("snapshot cleanup incomplete; source retained");
    expect(run).toContain("documentsRead > 0");
    expect(run).toContain('laneCounts["skills-sh-trending"] == 0');
    expect(upload?.uses).toBe("actions/upload-artifact@v7");
    expect(upload?.with?.name).toBe("claw590-canonical-trending-proof");
    expect(upload?.with?.["if-no-files-found"]).toBe("error");
    expect(upload?.with?.path).toContain("proof/claw-590/canonical-trending-test-proof.json");
    expect(upload?.with?.path).toContain("claw590-cleanup-readback.json");
    expect(upload?.with?.path).toContain("claw590-source-cleanup-readback.json");
  });
});
