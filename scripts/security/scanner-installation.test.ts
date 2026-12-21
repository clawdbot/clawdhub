/* @vitest-environment node */
import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

const run = promisify(execFile);
const scripts = resolve("scripts/security");

describe("reviewed ClawScan installation", () => {
  it("keeps source reporting disabled until the backend rollout is explicitly enabled", async () => {
    const workflow = parseYaml(
      await readFile(".github/workflows/prepublication-publish-checks.yml", "utf8"),
    );
    expect(
      workflow.jobs["prepublication-publish-checks"].env.PREPUBLICATION_REPORT_SCANNER_SOURCE,
    ).toBe("${{ vars.PREPUBLICATION_REPORT_SCANNER_SOURCE || 'false' }}");
  });
  it("ships a full immutable source lock for the workflow installers", async () => {
    expect(await readFile(join(scripts, "clawscan-source-commit.txt"), "utf8")).toBe(
      "ab1b3e4918f6006da25e73b32da2e880e3be0edf\n",
    );
  });

  it.each([
    "security-scan-codex",
    "prepublication-publish-checks",
    "test-template-canary-prepublication",
  ])("installs the matched binary and both Responses adapters in %s", async (name) => {
    const workflow = parseYaml(await readFile(".github/workflows/" + name + ".yml", "utf8"));
    const jobs = Object.values(workflow.jobs) as Array<{
      steps?: Array<{ name?: string; run?: string; uses?: string }>;
    }>;
    const steps = jobs.flatMap((job) => job.steps ?? []);
    const binary = steps.findIndex((step) => step.name === "Install ClawScan CLI");
    expect(binary).toBeGreaterThan(-1);
    expect(steps[binary].run).toContain("sh scripts/security/install-clawscan.sh");
    for (const [stepName, adapter] of [
      ["Install SkillSpector", "skillspector"],
      ["Install A.I.G scanner", "aig"],
    ]) {
      const index = steps.findIndex((step) => step.name === stepName);
      expect(index).toBeGreaterThan(binary);
      expect(steps[index].run).toContain(
        "sh scripts/security/install-clawscan-scanners.sh " + adapter,
      );
    }
    expect(steps.find((step) => step.name === "Install Codex CLI")?.uses).toBe(
      "./.github/actions/setup-codex",
    );
    expect(JSON.stringify(workflow)).not.toContain("@openclaw/clawscan@");
    expect(JSON.stringify(workflow)).not.toContain("69dcdfb74487d361ba4c811d088cfdea2ff3a9dc");
  });

  it.each([
    ["prepublication-publish-checks", "prepublication-publish-checks", "PREPUBLICATION", 100, 75],
    ["security-scan-codex", "codex-security-scan", "CODEX_SECURITY_SCAN", 125, 100],
  ] as const)(
    "reserves complete plugin drain coverage in %s",
    async (file, jobId, lane, hostedMinutes, workerMinutes) => {
      const workflow = parseYaml(await readFile(".github/workflows/" + file + ".yml", "utf8"));
      const job = workflow.jobs[jobId];
      expect(job["timeout-minutes"]).toBe(hostedMinutes);
      // Rescans keep their configurable 15m skill timeout; pre-publication skill
      // checks use the code-owned budget sized with their check lease.
      if (lane === "PREPUBLICATION")
        expect(job.env).not.toHaveProperty(lane + "_CLAWSCAN_TIMEOUT_MS");
      else expect(job.env[lane + "_CLAWSCAN_TIMEOUT_MS"]).toContain("900000");
      expect(job.env[lane + "_CLAWSCAN_SANDBOX"]).toBe("off");
      expect(job.env[lane + "_CLAWSCAN_PLUGIN_SANDBOX"]).toBe("docker");
      const deadline = job.steps[0];
      expect(deadline.name).toBe("Reserve hosted worker drain deadline");
      expect(deadline.run).toContain(hostedMinutes + " * 60000 - 120000");
      expect(deadline.run).toContain("SECURITY_SCAN_WORKER_HOST_DEADLINE_MS");
      const workers = job.steps.filter((step: { name?: string }) => step.name?.startsWith("Run "));
      expect(workers.length).toBeGreaterThan(0);
      for (const worker of workers) expect(worker["timeout-minutes"]).toBe(workerMinutes);
      expect(
        job.steps.find(
          (step: { name?: string }) => step.name === "Prepare qualified plugin Docker runtime",
        )?.run,
      ).toContain("sh scripts/security/install-clawscan-scanners.sh aig-mcp");
    },
  );

  it.each(["prepublication-publish-checks", "security-scan-codex"])(
    "does not prepare MCP for an unqualified default in %s",
    async (name) => {
      const workflow = parseYaml(await readFile(".github/workflows/" + name + ".yml", "utf8"));
      const steps = (
        Object.values(workflow.jobs) as Array<{ steps?: Array<{ name?: string; run?: string }> }>
      ).flatMap((job) => job.steps ?? []);
      const step = steps.find((step) => step.name === "Prepare qualified plugin Docker runtime");
      if (!step?.run) throw new Error("Missing qualified plugin preparation step");
      const root = await mkdtemp(join(tmpdir(), "legacy-workflow-mcp-"));
      try {
        const dir = join(root, "scripts/security");
        await mkdir(dir, { recursive: true });
        await writeFile(
          join(dir, "clawscan-install-source.sh"),
          "qualified_source_commit=" + "b".repeat(40) + "\n",
        );
        await writeFile(join(dir, "clawscan-source-commit.txt"), "a".repeat(40) + "\n");
        await writeFile(
          join(dir, "install-clawscan-scanners.sh"),
          '#!/bin/sh\necho "$*" >> calls\nexit 91\n',
        );
        await run("sh", ["-c", step.run!], { cwd: root, env: { PATH: process.env.PATH } });
        await expect(readFile(join(root, "calls"), "utf8")).rejects.toThrow();
        await writeFile(join(dir, "clawscan-source-commit.txt"), "b".repeat(40) + "\n");
        await expect(
          run("sh", ["-c", step.run!], { cwd: root, env: { PATH: process.env.PATH } }),
        ).rejects.toThrow();
        expect(await readFile(join(root, "calls"), "utf8")).toBe("aig-mcp\n");
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it("rejects mutable or missing source revisions before executing installation tools", async () => {
    const root = await mkdtemp(join(tmpdir(), "clawscan-install-reject-"));
    try {
      await copyFile(join(scripts, "install-clawscan.sh"), join(root, "install.sh"));
      await copyFile(
        join(scripts, "clawscan-install-source.sh"),
        join(root, "clawscan-install-source.sh"),
      );
      await expect(
        run("sh", [join(root, "install.sh")], { env: { PATH: process.env.PATH } }),
      ).rejects.toThrow();
      for (const pin of ["main", "latest", "abc123", "a".repeat(41), "a".repeat(40) + "\nmain"]) {
        await writeFile(join(root, "clawscan-source-commit.txt"), pin);
        await expect(
          run("sh", [join(root, "install.sh")], { env: { PATH: process.env.PATH } }),
        ).rejects.toThrow();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["aig", "skillspector", true],
    ["skillspector", "aig", true],
    ["aig", "skillspector", false],
    ["skillspector", "aig", false],
  ] as const)(
    "runs pinned %s then %s without shadowing Python (Bash parser: %s)",
    async (first, second, modern) => {
      const root = await mkdtemp(join(tmpdir(), "clawscan-install-contract-"));
      try {
        const pin = "a".repeat(40);
        const scannerPin = "b".repeat(40);
        const bin = join(root, "bin");
        const source = join(root, "clawscan");
        const runtime = join(source, "docker/clawscan-runtime");
        const scriptDir = join(root, "scripts");
        const log = join(root, "commands.log");
        for (const path of [bin, runtime, scriptDir]) await mkdir(path, { recursive: true });
        await copyFile(
          join(scripts, "install-clawscan-scanners.sh"),
          join(scriptDir, "install.sh"),
        );
        for (const file of [
          "clawscan-install-source.sh",
          "skillspector-pydantic-requirements.txt",
          "skillspector-test-requirements.txt",
          "aig-test-requirements.txt",
          "test_skillspector_serialization.py",
        ]) {
          await copyFile(join(scripts, file), join(scriptDir, file));
        }
        await writeFile(join(scriptDir, "clawscan-source-commit.txt"), pin);
        await writeFile(
          join(runtime, "Dockerfile"),
          (modern ? "ARG SHFMT_VERSION=v3.14.1\n" : "") +
            "ARG SKILLSPECTOR_REF=" +
            scannerPin +
            "\nARG AIG_SKILL_SCAN_REF=" +
            scannerPin +
            "\n",
        );
        if (modern) {
          await mkdir(join(runtime, "tests"), { recursive: true });
          await writeFile(join(runtime, "tests/test_skillspector_shell_source.py"), "");
          await writeFile(
            join(runtime, "tests/test_skillspector_destructive_quoted_operand_boundaries.py"),
            "",
          );
          await writeFile(join(runtime, "tests/test_skillspector_fragment_quote_ownership.py"), "");
          await writeFile(
            join(runtime, "tests/test_skillspector_javascript_parenthesized_capabilities.py"),
            "",
          );
        }
        const fake = [
          "#!/bin/sh",
          'case "$*" in *"-m pytest "*) [ "${PYTHONDONTWRITEBYTECODE:-}" = 1 ] && [ "${PYTEST_ADDOPTS:-}" = "-p no:cacheprovider" ] || exit 80;; esac',
          'echo "$(basename "$0") $*" >> "$COMMAND_LOG"',
          'case "$(basename "$0")" in',
          ' git) if [ "${3:-}" = rev-parse ]; then case "$2" in */clawscan) echo "$CLAWSCAN_PIN";; *) echo "$SCANNER_PIN";; esac; elif [ "${3:-}" = apply ] && [ "${4:-}" != --check ] && [ "$HAS_SHELL_PARSER" = 1 ]; then case "$2" in */skillspector-source.*) mkdir -p "$2/src/skillspector"; : > "$2/src/skillspector/shell_source.py";; esac; fi;;',
          ' python) if [ "${1:-}" = -c ]; then printf "%s\\n" "$SELECTED_PYTHON"; elif [ "${1:-}" = -m ] && [ "${2:-}" = venv ]; then mkdir -p "$3/bin"; cp "$0" "$3/bin/python"; cp "$0" "$3/bin/aig-skill-scan"; elif [ "${FAIL_QUOTE_TESTS:-0}" = 1 ]; then case "$*" in *test_skillspector_destructive_quoted_operand_boundaries.py*) exit 79;; esac; elif [ "${FAIL_NATIVE_CALLEE_TESTS:-0}" = 1 ]; then case "$*" in *test_skillspector_javascript_parenthesized_capabilities.py*) exit 78;; esac; fi;;',
          ' uv) if [ "${1:-}" = sync ]; then for last; do :; done; mkdir -p "$last/.venv/bin"; cp "$0" "$last/.venv/bin/python"; cp "$0" "$last/.venv/bin/skillspector"; fi;;',
          ' go) mkdir -p "$GOBIN"; cp "$0" "$GOBIN/shfmt";;',
          ' shfmt) printf "%s\\n" "${SHFMT_REPORTED_VERSION:-v3.14.1}";;',
          "esac",
        ].join("\n");
        for (const command of ["git", "python", "uv", "go"]) {
          await writeFile(join(bin, command), fake);
          await chmod(join(bin, command), 0o755);
        }
        let path = bin + ":" + process.env.PATH;
        for (const scanner of [first, second]) {
          await run("sh", [join(scriptDir, "install.sh"), scanner], {
            env: {
              PATH: path,
              COMMAND_LOG: log,
              SELECTED_PYTHON: join(bin, "python"),
              CLAWSCAN_PIN: pin,
              SCANNER_PIN: scannerPin,
              CLAWSCAN_SOURCE_DIR: source,
              RUNNER_TEMP: root,
              GITHUB_PATH: join(root, "github-path"),
              HAS_SHELL_PARSER: modern ? "1" : "0",
            },
          });
          const addedPaths = (await readFile(join(root, "github-path"), "utf8")).trim().split("\n");
          path = [...addedPaths.reverse(), bin, process.env.PATH].join(":");
          expect(
            (await run("sh", ["-c", "command -v python"], { env: { PATH: path } })).stdout.trim(),
          ).toBe(join(bin, "python"));
        }
        const commands = await readFile(log, "utf8");
        expect(commands).toContain("fetch --quiet --depth 1 origin " + scannerPin);
        if (modern) {
          expect(commands).toContain("go install mvdan.cc/sh/v3/cmd/shfmt@v3.14.1");
          expect(commands).toContain("shfmt --version");
          expect(commands).toContain(
            "-m pytest -q " + runtime + "/tests/test_skillspector_shell_source.py",
          );
        } else {
          expect(commands).not.toContain("go install");
          expect(commands).not.toContain("test_skillspector_shell_source.py");
        }
        const quoteTests =
          runtime + "/tests/test_skillspector_destructive_quoted_operand_boundaries.py";
        if (modern) {
          expect(commands).toContain("-m pytest -q " + quoteTests);
          expect(commands).toContain(
            runtime + "/tests/test_skillspector_fragment_quote_ownership.py",
          );
          expect(commands).toContain(
            "-m pytest -q " +
              runtime +
              "/tests/test_skillspector_javascript_parenthesized_capabilities.py",
          );
        } else {
          expect(commands).not.toContain(
            "test_skillspector_destructive_quoted_operand_boundaries.py",
          );
        }
        for (const scanner of [first, second]) {
          const testTools = commands.indexOf(
            "--require-hashes -r " + scriptDir + "/" + scanner + "-test-requirements.txt",
          );
          const adapterCheck = commands.indexOf(
            "-m pytest -q " + runtime + "/tests/test_" + scanner + "_responses.py",
          );
          expect(testTools).toBeGreaterThan(-1);
          expect(adapterCheck).toBeGreaterThan(testTools);
          expect(commands).toContain(
            "apply --check " + runtime + "/patches/" + scanner + "-responses.patch",
          );
          expect(commands).toContain(
            "-m pytest -q " + runtime + "/tests/test_" + scanner + "_responses.py",
          );
        }
        expect(commands).toContain(
          "--require-hashes -r " + scriptDir + "/aig-worker-requirements.txt",
        );
        expect(commands).toContain("--no-deps " + root + "/aig-source.");
        expect(commands).toContain(
          "uv sync --locked --no-dev --python " + join(bin, "python") + " --project",
        );
        const lockedInstall = commands.indexOf("uv sync --locked --no-dev");
        const compatibilityInstall = commands.indexOf(
          "--no-deps --require-hashes -r " + scriptDir + "/skillspector-pydantic-requirements.txt",
        );
        const serializationCheck = commands.indexOf(
          "-m pytest -q " + scriptDir + "/test_skillspector_serialization.py",
        );
        expect(compatibilityInstall).toBeGreaterThan(lockedInstall);
        expect(serializationCheck).toBeGreaterThan(compatibilityInstall);
        const paths = await readFile(join(root, "github-path"), "utf8");
        expect(paths).toBe((join(root, "clawscan-scanner-bin") + "\n").repeat(2));
        const retryEnv = {
          PATH: path,
          COMMAND_LOG: log,
          SELECTED_PYTHON: join(bin, "python"),
          CLAWSCAN_PIN: pin,
          SCANNER_PIN: scannerPin,
          CLAWSCAN_SOURCE_DIR: source,
          RUNNER_TEMP: root,
          GITHUB_PATH: join(root, "github-path"),
          HAS_SHELL_PARSER: modern ? "1" : "0",
        };
        if (!modern) {
          await writeFile(
            join(runtime, "Dockerfile"),
            "ARG SHFMT_VERSION=v3.14.1\nARG SKILLSPECTOR_REF=" + scannerPin + "\n",
          );
          await expect(
            run("sh", [join(scriptDir, "install.sh"), "skillspector"], { env: retryEnv }),
          ).rejects.toThrow(/no matching scanner module/);
          return;
        }
        await expect(
          run("sh", [join(scriptDir, "install.sh"), "skillspector"], {
            env: { ...retryEnv, FAIL_QUOTE_TESTS: "1" },
          }),
        ).rejects.toMatchObject({ code: 79 });
        expect(await readFile(join(root, "github-path"), "utf8")).toBe(paths);
        await expect(
          run("sh", [join(scriptDir, "install.sh"), "skillspector"], {
            env: { ...retryEnv, FAIL_NATIVE_CALLEE_TESTS: "1" },
          }),
        ).rejects.toMatchObject({ code: 78 });
        expect(await readFile(join(root, "github-path"), "utf8")).toBe(paths);
        for (const invalidPin of ["", "latest", "v3.14.1\nARG SHFMT_VERSION=v3.14.1"]) {
          await writeFile(
            join(runtime, "Dockerfile"),
            "ARG SHFMT_VERSION=" + invalidPin + "\nARG SKILLSPECTOR_REF=" + scannerPin + "\n",
          );
          await expect(
            run("sh", [join(scriptDir, "install.sh"), "skillspector"], { env: retryEnv }),
          ).rejects.toThrow();
        }
        expect((await readFile(log, "utf8")).match(/go install /g)).toHaveLength(3);
        await writeFile(
          join(runtime, "Dockerfile"),
          "ARG SHFMT_VERSION=v3.14.1\nARG SKILLSPECTOR_REF=" + scannerPin + "\n",
        );
        await expect(
          run("sh", [join(scriptDir, "install.sh"), "skillspector"], {
            env: { ...retryEnv, SHFMT_REPORTED_VERSION: "v3.13.0" },
          }),
        ).rejects.toThrow(/Bash parser version mismatch/);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});
