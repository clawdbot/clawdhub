/* @vitest-environment node */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestTempDirectories } from "../lib/testTempDirectories";
import {
  assertQualifiedPluginArtifact,
  qualifiedPluginCommand,
  QUALIFIED_PLUGIN_IMAGE,
  QUALIFIED_PLUGIN_SOURCE,
  usesWholePluginScanForTarget,
} from "./clawscan-plugin-runtime";
import {
  resolvePrepublicationScannerRuntime,
  verifyInstalledClawScanSource,
} from "./prepublicationScannerSource";
vi.mock("./prepublicationScannerSource", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./prepublicationScannerSource")>()),
  verifyInstalledClawScanSource: vi.fn(async () => ({ command: "/qualified/clawscan" })),
}));
const dirs = createTestTempDirectories("plugin-runtime-");
afterEach(async () => {
  vi.clearAllMocks();
  await dirs.cleanup();
});
async function source(profile: string) {
  const root = await dirs.create();
  await mkdir(join(root, "internal/profiles/clawhub"), { recursive: true });
  await writeFile(join(root, "internal/profiles/clawhub/clawscan.yml"), profile);
  return { CLAWSCAN_SOURCE_DIR: root };
}
describe("qualified immutable plugin runtime policy", () => {
  it("keeps old source, skills and Templates out of the plugin-only override", async () => {
    const old = await source(
      "profiles:\n  clawhub:\n    scanners: [skillspector, clawscan-static, aig]\n",
    );
    expect(
      await usesWholePluginScanForTarget("packageRelease", { family: "code-plugin" }, old),
    ).toBe(false);
    const current = await source(
      "profiles:\n  clawhub:\n    pluginScanners: [aig-mcp]\n    judge:\n      command: clawscan-decisions-judge\n",
    );
    expect(
      await usesWholePluginScanForTarget("packageRelease", { family: "code-plugin" }, current),
    ).toBe(true);
    expect(
      await usesWholePluginScanForTarget("packageRelease", { family: "bundle-plugin" }, current),
    ).toBe(true);
    expect(await usesWholePluginScanForTarget("packageRelease", { family: "claw" }, current)).toBe(
      false,
    );
    expect(await usesWholePluginScanForTarget("skillVersion", undefined, current)).toBe(false);
  });
  it("recognizes only the scanner-only Codex profile and rejects a receipt-free artifact-reading judge", async () => {
    const current = await source(
      "profiles:\n  clawhub:\n    scanners: [skillspector, aig]\n    pluginScanners: [aig-mcp]\n    judge:\n      evidenceOnly: true\n      command: codex exec --output-schema evidence-judge.schema.json\n",
    );
    expect(
      await usesWholePluginScanForTarget("packageRelease", { family: "code-plugin" }, current),
    ).toBe(true);
    const unconfined = await source(
      "profiles:\n  clawhub:\n    scanners: [skillspector, aig]\n    pluginScanners: [aig-mcp]\n    judge:\n      command: codex exec --output-schema evidence-judge.schema.json\n",
    );
    await expect(
      usesWholePluginScanForTarget("packageRelease", { family: "code-plugin" }, unconfined),
    ).rejects.toThrow();
  });
  it.each(["PREPUBLICATION", "CODEX_SECURITY_SCAN"] as const)(
    "binds %s to the exact source/binary and ignores no dirty/ignored files",
    async (lane) => {
      const env = {
        CLAWSCAN_SOURCE_DIR: "/source",
        RUNNER_TEMP: "/runner",
        [lane + "_CLAWSCAN_COMMAND"]: "/qualified/clawscan",
      };
      expect(await qualifiedPluginCommand(lane, env)).toBe("/qualified/clawscan");
      expect(verifyInstalledClawScanSource).toHaveBeenCalledWith(
        env,
        QUALIFIED_PLUGIN_SOURCE,
        "/qualified/clawscan",
        true,
      );
    },
  );
  it("uses plugin-only Docker configuration without changing skill host configuration", async () => {
    const env = {
      PREPUBLICATION_CLAWSCAN_SANDBOX: "off",
      PREPUBLICATION_CLAWSCAN_PLUGIN_SANDBOX: "docker",
    };
    expect(await qualifiedPluginCommand("PREPUBLICATION", env)).toBe("/qualified/clawscan");
    expect(env.PREPUBLICATION_CLAWSCAN_SANDBOX).toBe("off");
  });
  it("reports the qualified host source before claiming either plugin or Template work", async () => {
    const env = {
      ...(await source(
        "profiles:\n  clawhub:\n    scanners: [skillspector, aig]\n    pluginScanners: [aig-mcp]\n    judge:\n      evidenceOnly: true\n      command: codex exec --output-schema evidence-judge.schema.json\n",
      )),
      PREPUBLICATION_REPORT_SCANNER_SOURCE: "true",
      PREPUBLICATION_CLAWSCAN_SANDBOX: "off",
      PREPUBLICATION_CLAWSCAN_PLUGIN_SANDBOX: "docker",
      CLAWSCAN_SOURCE: "f".repeat(40),
    };
    expect(await resolvePrepublicationScannerRuntime(env, "/must-not-read-a-second-pin")).toEqual({
      source: QUALIFIED_PLUGIN_SOURCE,
      command: "/qualified/clawscan",
    });
    expect(verifyInstalledClawScanSource).toHaveBeenCalledWith(
      env,
      QUALIFIED_PLUGIN_SOURCE,
      undefined,
      true,
    );
  });
  it.each(["off", "auto"])("rejects unqualified sandbox %s", async (sandbox) => {
    await expect(
      qualifiedPluginCommand("PREPUBLICATION", { PREPUBLICATION_CLAWSCAN_SANDBOX: sandbox }),
    ).rejects.toThrow("host execution");
    expect(verifyInstalledClawScanSource).not.toHaveBeenCalled();
  });
  it("rejects mutable or alternate image references before command execution", async () => {
    await expect(
      qualifiedPluginCommand("PREPUBLICATION", {
        PREPUBLICATION_CLAWSCAN_SANDBOX_IMAGE: "ghcr.io/openclaw/clawscan-runtime:latest",
      }),
    ).rejects.toThrow("immutable Docker");
    expect(() =>
      assertQualifiedPluginArtifact({ sandbox: { mode: "off", image: QUALIFIED_PLUGIN_IMAGE } }),
    ).toThrow();
    expect(() =>
      assertQualifiedPluginArtifact({ sandbox: { mode: "docker", image: QUALIFIED_PLUGIN_IMAGE } }),
    ).not.toThrow();
  });
  it("keeps shell installer qualification constants identical to the worker policy", async () => {
    const shell = await readFile("scripts/security/clawscan-install-source.sh", "utf8");
    expect(shell).toContain("qualified_source_commit=" + QUALIFIED_PLUGIN_SOURCE);
    expect(shell).toContain("qualified_runtime_image=" + QUALIFIED_PLUGIN_IMAGE);
    expect((await readFile("scripts/security/clawscan-source-commit.txt", "utf8")).trim()).toBe(
      QUALIFIED_PLUGIN_SOURCE,
    );
    expect(shell).toContain("qualified_source_tree=b002ec55030b15c0781aa92c6ec2d97a2f2e26e9");
    expect(shell).toContain("qualified_runtime_tree=b2a30606b8e045254a197690a453efaf676e2b1b");
  });
});
