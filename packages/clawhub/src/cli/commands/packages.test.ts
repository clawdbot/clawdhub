/* @vitest-environment node */

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, sep } from "node:path";
import { zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAuthTokenModuleMocks,
  createHttpModuleMocks,
  createRegistryModuleMocks,
  createUiModuleMocks,
  makeGlobalOpts as makeOpts,
} from "../../../test/cliCommandTestKit.js";
import { runGit } from "../../../test/git.js";
import { npmPackFixture } from "../../../test/npmPack.js";

const authTokenMocks = createAuthTokenModuleMocks();
const registryMocks = createRegistryModuleMocks();
const httpMocks = createHttpModuleMocks();
const VERCEL_FUNCTION_PAYLOAD_CAP_BYTES = 4.5 * 1024 * 1024;
const uiMocks = createUiModuleMocks({ interactive: true });
const inspectorMocks = {
  pluginRoot: {
    runCheck: vi.fn(),
  },
  reports: {
    renderTextSummary: vi.fn((report: { status?: string }) => `Plugin Inspector: ${report.status}`),
    sanitizeArtifact: vi.fn((report: unknown) => report),
  },
  ci: {
    writeOutputs: vi.fn(),
  },
};
const originalOidcRequestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
const originalOidcRequestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
const originalTrustedToolingIdentity = process.env.TRUSTED_TOOLING_IDENTITY_JSON;

vi.mock("../../http.js", () => httpMocks.moduleFactory());
vi.mock("../registry.js", () => registryMocks.moduleFactory());
vi.mock("../authToken.js", () => authTokenMocks.moduleFactory());
vi.mock("../ui.js", () => uiMocks.moduleFactory());
vi.mock("@openclaw/plugin-inspector", () => inspectorMocks);
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawnSync: vi.fn(actual.spawnSync) };
});

const {
  cmdDeletePackage,
  cmdDeletePackageTrustedPublisher,
  cmdDownloadPackage,
  cmdExplorePackages,
  cmdGetPackageTrustedPublisher,
  cmdInspectPackage,
  cmdPackageAudit,
  cmdPackageModerationStatus,
  cmdPackageMigrationStatus,
  cmdPackagePublication,
  cmdPackageReadiness,
  cmdPackPackage,
  cmdPublishPackage,
  cmdReportPackage,
  cmdSetPackageTrustedPublisher,
  cmdTransferPackage,
  cmdUndeletePackage,
  cmdValidatePackage,
  cmdVerifyPackage,
} = await import("./packages");
const {
  cmdListPackageMigrations,
  cmdListPackageReports,
  cmdModeratePackageRelease,
  cmdPackageModerationQueue,
  cmdTriagePackageReport,
  cmdUpsertPackageMigration,
} = await import("../../../../clawhub-admin/src/commands/packages");
const { parseClawPack } = await import("../../clawpack");
const { MAX_PACKAGE_MULTIPART_BYTES } = await import("../../schema/index.js");

const mockLog = vi.spyOn(console, "log").mockImplementation(() => {});
const mockWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
const mockWrite = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

async function makeTmpWorkdir() {
  return await mkdtemp(join(tmpdir(), "clawhub-package-"));
}

async function listClawPackTempDirs() {
  return new Set((await readdir(tmpdir())).filter((name) => name.startsWith("clawhub-clawpack-")));
}

function getPublishForm() {
  const publishCall = httpMocks.apiRequestForm.mock.calls.find((call) => {
    const req = call[1] as { path?: string } | undefined;
    return req?.path === "/api/v1/packages";
  });
  if (!publishCall) throw new Error("Missing publish call");
  const form = (publishCall[1] as { form?: FormData }).form;
  if (!(form instanceof FormData)) throw new Error("Missing publish form");
  return form;
}

function getPublishPayload() {
  const form = getPublishForm();
  const payloadEntry = form.get("payload");
  if (typeof payloadEntry !== "string") throw new Error("Missing publish payload");
  return JSON.parse(payloadEntry) as Record<string, unknown>;
}

function getUploadedFileNames() {
  const form = getPublishForm();
  return (form.getAll("files") as Array<Blob & { name?: string }>)
    .map((file) => file.name ?? "")
    .sort();
}

function getUploadedClawPackNames() {
  const form = getPublishForm();
  return (form.getAll("clawpack") as Array<Blob & { name?: string }>)
    .map((file) => file.name ?? "")
    .sort();
}

function getUploadedClawPacks() {
  const form = getPublishForm();
  return form.getAll("clawpack") as Array<Blob & { name?: string }>;
}

function makePublishAttemptChecks(status: "pending" | "clean" | "blocked" | "failed" = "clean") {
  return {
    trufflehog: { status },
    clawscan: { status },
  };
}

function makeCodePluginPackageJson(overrides: Record<string, unknown>) {
  return JSON.stringify({
    openclaw: {
      extensions: ["./dist/index.js"],
      hostTargets: ["darwin-arm64", "linux-x64", "win32-x64"],
      environment: {},
      compat: {
        pluginApi: ">=2026.3.24-beta.2",
      },
      build: {
        openclawVersion: "2026.3.24-beta.2",
      },
    },
    ...overrides,
  });
}

// makeCodePluginPackageJson declares ./dist/index.js; publish validation requires it.
async function writeDeclaredDistEntry(folder: string) {
  await mkdir(join(folder, "dist"), { recursive: true });
  await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");
}

async function writeCodePluginMetadata(
  folder: string,
  packageFields: Record<string, unknown>,
  manifest: Record<string, unknown>,
) {
  await writeFile(join(folder, "package.json"), makeCodePluginPackageJson(packageFields), "utf8");
  await writeFile(join(folder, "openclaw.plugin.json"), JSON.stringify(manifest), "utf8");
}

async function createCodePluginFixture(workdir: string, folderName: string, packageName: string) {
  const folder = join(workdir, folderName);
  await mkdir(join(folder, "dist"), { recursive: true });
  await writeCodePluginMetadata(
    folder,
    {
      name: packageName,
      displayName: "Wait Test Plugin",
      version: "1.0.0",
      files: ["dist", "openclaw.plugin.json"],
    },
    { id: `${folderName}.plugin` },
  );
  await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");
  return folder;
}

function artifactIdentity(bytes: Uint8Array) {
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    npmIntegrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
    npmShasum: createHash("sha1").update(bytes).digest("hex"),
  };
}

afterEach(() => {
  vi.clearAllMocks();
  mockLog.mockClear();
  mockWrite.mockClear();
  uiMocks.spinner.text = "";
  vi.unstubAllGlobals();
  if (originalOidcRequestUrl === undefined) {
    delete process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  } else {
    process.env.ACTIONS_ID_TOKEN_REQUEST_URL = originalOidcRequestUrl;
  }
  if (originalOidcRequestToken === undefined) {
    delete process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  } else {
    process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = originalOidcRequestToken;
  }
  if (originalTrustedToolingIdentity === undefined) {
    delete process.env.TRUSTED_TOOLING_IDENTITY_JSON;
  } else {
    process.env.TRUSTED_TOOLING_IDENTITY_JSON = originalTrustedToolingIdentity;
  }
});

describe("package commands", () => {
  it("directs Bun validation callers to the supported Node runtime before loading Inspector", async () => {
    const workdir = await makeTmpWorkdir();
    vi.stubGlobal("process", {
      ...process,
      versions: { ...process.versions, bun: "1.3.14" },
    });
    try {
      await expect(cmdValidatePackage(makeOpts(workdir), workdir)).rejects.toThrow(
        "Plugin validation requires Node.js 22.13+ (22.x) or 24+",
      );
      expect(inspectorMocks.pluginRoot.runCheck).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("rejects npm pack file/ancestor collisions before extraction", () => {
    const bytes = npmPackFixture({
      "package/package.json": JSON.stringify({ name: "demo", version: "1.0.0" }),
      "package/a": "file",
      "package/a/b": "child",
    });

    expect(() => parseClawPack(bytes)).toThrow("file/ancestor path collision");
  });

  it("validates a local plugin package with bundled Plugin Inspector offline", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "demo-plugin");
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "package.json"), '{"name":"demo-plugin","version":"1.0.0"}\n');

      inspectorMocks.pluginRoot.runCheck.mockResolvedValueOnce({
        report: { status: "pass", summary: { breakageCount: 0 } },
        paths: { jsonPath: join(folder, "reports", "plugin-inspector-report.json") },
      });

      await cmdValidatePackage(makeOpts(workdir), "demo-plugin", {});

      expect(inspectorMocks.pluginRoot.runCheck).toHaveBeenCalledWith(
        expect.objectContaining({
          allowExecution: false,
          capture: false,
          configPath: expect.stringContaining("plugin-inspector.config.json"),
          mockSdk: true,
          openclawPath: false,
          openclawVersion: "latest",
          outDir: "reports",
          pluginRoot: folder,
          authorFacing: true,
        }),
      );
      expect(inspectorMocks.ci.writeOutputs).toHaveBeenCalledWith(
        { status: "pass", summary: { breakageCount: 0 } },
        { cwd: join(folder, "reports"), outDir: "." },
      );
      const output = mockLog.mock.calls.join("\n");
      expect(output).toContain("Plugin Inspector: PASS");
      expect(output).toContain("Findings: none");
      expect(output).toContain("Reports written:");
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it.each(["latest", "beta", "2026.7.2-beta.4"])(
    "validates against the requested OpenClaw target %s",
    async (openclawVersion) => {
      const workdir = await makeTmpWorkdir();
      try {
        const folder = join(workdir, "targeted-plugin");
        await mkdir(folder, { recursive: true });
        await writeFile(
          join(folder, "package.json"),
          '{"name":"targeted-plugin","version":"1.0.0"}\n',
        );
        inspectorMocks.pluginRoot.runCheck.mockResolvedValueOnce({
          report: { status: "pass", summary: { breakageCount: 0 } },
          paths: { jsonPath: join(folder, "reports", "plugin-inspector-report.json") },
        });

        await cmdValidatePackage(makeOpts(workdir), "targeted-plugin", { openclawVersion });

        expect(inspectorMocks.pluginRoot.runCheck).toHaveBeenCalledWith(
          expect.objectContaining({ openclawVersion }),
        );
      } finally {
        await rm(workdir, { recursive: true, force: true });
      }
    },
  );

  it("rejects combining a local OpenClaw checkout with a version target", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "targeted-plugin");
      await mkdir(folder, { recursive: true });

      await expect(
        cmdValidatePackage(makeOpts(workdir), "targeted-plugin", {
          openclaw: "../openclaw",
          openclawVersion: "latest",
        }),
      ).rejects.toThrow("Choose either --openclaw or --openclaw-version");
      expect(inspectorMocks.pluginRoot.runCheck).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("fails package validation when Plugin Inspector reports hard breakages", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "broken-plugin");
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "package.json"), '{"name":"broken-plugin","version":"1.0.0"}\n');
      inspectorMocks.pluginRoot.runCheck.mockResolvedValueOnce({
        report: { status: "fail", summary: { breakageCount: 1 } },
        paths: { jsonPath: join(folder, "reports", "plugin-inspector-report.json") },
      });

      await expect(cmdValidatePackage(makeOpts(workdir), "broken-plugin", {})).rejects.toThrow(
        "Plugin Inspector found 1 hard error",
      );

      expect(mockLog.mock.calls.join("\n")).toContain("Plugin Inspector: FAIL");
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("fails package validation for legacy author-facing hard breakages without remediation metadata", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "legacy-broken-plugin");
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        '{"name":"legacy-broken-plugin","version":"1.0.0"}\n',
      );
      inspectorMocks.pluginRoot.runCheck.mockResolvedValueOnce({
        report: {
          status: "fail",
          summary: { breakageCount: 1, warningCount: 0, issueCount: 1 },
          issues: [
            {
              code: "package-entrypoint-missing",
              level: "breakage",
              message: "declared OpenClaw entrypoint does not exist",
            },
            {
              code: "runtime-tool-capture",
              level: "warning",
              message: "internal capture coverage gap",
            },
          ],
        },
        paths: { jsonPath: join(folder, "reports", "plugin-inspector-report.json") },
      });

      await expect(
        cmdValidatePackage(makeOpts(workdir), "legacy-broken-plugin", {}),
      ).rejects.toThrow("Plugin Inspector found 1 hard error");

      const output = mockLog.mock.calls.join("\n");
      expect(output).toContain("Plugin Inspector: FAIL");
      expect(output).toContain("ERROR package-entrypoint-missing");
      expect(output).toContain("Fix: Publish the entrypoint declared in OpenClaw package metadata");
      expect(output).not.toContain("runtime-tool-capture");
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("keeps missing-API findings with generic remediation and no docs URL", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "removed-api-plugin");
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        '{"name":"removed-api-plugin","version":"1.0.0"}\n',
      );
      inspectorMocks.pluginRoot.runCheck.mockResolvedValueOnce({
        report: {
          status: "fail",
          summary: { breakageCount: 1, warningCount: 0, issueCount: 1 },
          issues: [
            {
              code: "missing-openclaw-api",
              level: "breakage",
              issueClass: "compatibility-error",
              message: "registerMemoryRuntime is unavailable in the selected OpenClaw target",
              authorRemediation: {
                summary:
                  "Replace this call with an API available in the selected OpenClaw version.",
              },
            },
          ],
        },
        paths: { jsonPath: join(folder, "reports", "plugin-inspector-report.json") },
      });

      await expect(cmdValidatePackage(makeOpts(workdir), "removed-api-plugin", {})).rejects.toThrow(
        "Plugin Inspector found 1 hard error",
      );

      const output = mockLog.mock.calls.join("\n");
      expect(output).toContain("ERROR missing-openclaw-api (compatibility-error)");
      expect(output).toContain(
        "Fix: Replace this call with an API available in the selected OpenClaw version.",
      );
      expect(output).not.toContain("Docs:");
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("surfaces Honcho-equivalent removed registrations against the affected exact beta", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "honcho-plugin");
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "package.json"), '{"name":"honcho-plugin","version":"1.0.0"}\n');
      inspectorMocks.pluginRoot.runCheck.mockResolvedValueOnce({
        report: {
          status: "fail",
          targetOpenClaw: {
            requestedVersion: "2026.7.2-beta.4",
            version: "2026.7.2-beta.4",
            eligibilityVersion: "2026.7.2",
          },
          summary: { breakageCount: 1, warningCount: 0, issueCount: 1 },
          issues: [
            {
              code: "unknown-registration-name",
              level: "breakage",
              severity: "P0",
              issueClass: "live-issue",
              message: "fixture calls registrars missing from target OpenClaw",
              evidence: [
                "registerMemoryPromptSection @ index.ts:97",
                "registerMemoryRuntime @ runtime.ts:276",
              ],
              authorRemediation: {
                summary:
                  "Update the plugin to use APIs available in the target OpenClaw version, or narrow its declared compatibility range.",
              },
            },
          ],
        },
        paths: { jsonPath: join(folder, "reports", "plugin-inspector-report.json") },
      });

      await expect(
        cmdValidatePackage(makeOpts(workdir), "honcho-plugin", {
          openclawVersion: "2026.7.2-beta.4",
        }),
      ).rejects.toThrow("Plugin Inspector found 1 hard error");

      expect(inspectorMocks.pluginRoot.runCheck).toHaveBeenCalledWith(
        expect.objectContaining({ openclawVersion: "2026.7.2-beta.4" }),
      );
      const output = mockLog.mock.calls.join("\n");
      expect(output).toContain("registerMemoryPromptSection @ index.ts:97");
      expect(output).toContain("registerMemoryRuntime @ runtime.ts:276");
      expect(output).not.toContain("Docs:");
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("prints author-facing package validation findings before report paths by default", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "warning-plugin");
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        '{"name":"warning-plugin","version":"1.0.0"}\n',
      );
      inspectorMocks.pluginRoot.runCheck.mockResolvedValueOnce({
        report: {
          status: "pass",
          summary: {
            breakageCount: 0,
            warningCount: 2,
            issueCount: 2,
          },
          issues: [
            {
              code: "legacy-hook",
              level: "warning",
              issueClass: "deprecation-warning",
              severity: "P2",
              title: "legacy hook is deprecated",
              evidence: ["src/index.ts:4", { hook: "before_agent_start" }],
              authorRemediation: {
                summary: "Move the hook to before_prompt_build.",
                docsUrl: "https://docs.openclaw.ai/clawhub/plugin-validation-fixes#legacy-hook",
              },
            },
            {
              code: "runtime-tool-capture",
              level: "warning",
              message: "internal capture coverage gap",
            },
          ],
        },
        paths: {
          jsonPath: join(folder, "reports", "plugin-inspector-report.json"),
          markdownPath: join(folder, "reports", "plugin-inspector-report.md"),
          issuesPath: join(folder, "reports", "plugin-inspector-issues.md"),
        },
      });

      await cmdValidatePackage(makeOpts(workdir), "warning-plugin", {});

      const output = mockLog.mock.calls.join("\n");
      expect(output).toContain("Plugin Inspector: PASS");
      expect(output).toContain("Breakages: 0");
      expect(output).toContain("Warnings: 1");
      expect(output).toContain("Findings:");
      expect(output).toContain(
        "WARNING legacy-hook (deprecation-warning) P2: legacy hook is deprecated",
      );
      expect(output).toContain("Fix: Move the hook to before_prompt_build.");
      expect(output).toContain(
        "Docs: https://docs.openclaw.ai/clawhub/plugin-validation-fixes#legacy-hook",
      );
      expect(output).toContain("Evidence:");
      expect(output).toContain("- src/index.ts:4");
      expect(output).not.toContain("runtime-tool-capture");
      expect(output).not.toContain("undefined");
      expect(output.trim()).toMatch(
        /Reports written: json=.*plugin-inspector-report\.json, markdown=.*plugin-inspector-report\.md, issues=.*plugin-inspector-issues\.md$/,
      );
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("prints package validation JSON from the sanitized Plugin Inspector report", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "warning-plugin");
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        '{"name":"warning-plugin","version":"1.0.0"}\n',
      );
      const report = {
        status: "pass",
        summary: {
          breakageCount: 0,
          warningCount: 4,
          issueCount: 4,
          inspectorGapCount: 1,
        },
        issues: [
          {
            code: "legacy-hook",
            level: "warning",
            message: "legacy hook is deprecated",
            authorRemediation: {
              summary: "Move the hook to before_prompt_build.",
              docsUrl: "https://docs.openclaw.ai/clawhub/plugin-validation-fixes#legacy-hook",
            },
          },
          {
            code: "runtime-tool-capture",
            level: "warning",
            message: "runtime tools need capture before contract judgment",
          },
          {
            code: "package-plugin-api-compat-missing",
            level: "warning",
            message: "package.json is missing openclaw.compat.pluginApi",
          },
          {
            code: "sdk-session-store-write",
            level: "warning",
            issueClass: "deprecation-warning",
            message: "deprecated whole-store session write helper is still used",
          },
        ],
      };
      inspectorMocks.pluginRoot.runCheck.mockResolvedValueOnce({
        report,
        paths: { jsonPath: join(folder, "reports", "plugin-inspector-report.json") },
      });

      await cmdValidatePackage(makeOpts(workdir), "warning-plugin", { json: true });

      const stdoutReport = JSON.parse(String(mockWrite.mock.calls[0]?.[0]));
      expect(stdoutReport).toEqual({
        status: "pass",
        summary: {
          breakageCount: 0,
          warningCount: 3,
          deprecationWarningCount: 1,
          issueCount: 3,
        },
        issues: [
          {
            code: "legacy-hook",
            level: "warning",
            message: "legacy hook is deprecated",
            authorRemediation: {
              summary: "Move the hook to before_prompt_build.",
              docsUrl: "https://docs.openclaw.ai/clawhub/plugin-validation-fixes#legacy-hook",
            },
          },
          {
            code: "package-plugin-api-compat-missing",
            level: "warning",
            message: "package.json is missing openclaw.compat.pluginApi",
            authorRemediation: {
              summary: "Declare the OpenClaw plugin API range this package supports.",
              docsUrl:
                "https://docs.openclaw.ai/clawhub/plugin-validation-fixes#package-plugin-api-compat-missing",
            },
          },
          {
            code: "sdk-session-store-write",
            level: "warning",
            issueClass: "deprecation-warning",
            message: "deprecated whole-store session write helper is still used",
            authorRemediation: {
              summary:
                "Replace deprecated whole-store session writes with row-scoped session helpers.",
              docsUrl:
                "https://docs.openclaw.ai/clawhub/plugin-validation-fixes#sdk-session-store-write",
            },
          },
        ],
      });
      expect(mockWrite.mock.calls.join("\n")).not.toContain("runtime-tool-capture");
      expect(mockWrite.mock.calls.join("\n")).not.toContain("inspectorGapCount");
      const artifactReport = await readFile(
        join(folder, "reports", "plugin-inspector-report.json"),
        "utf8",
      );
      expect(artifactReport).toContain("package-plugin-api-compat-missing");
      expect(artifactReport).toContain("sdk-session-store-write");
      expect(artifactReport).not.toContain("runtime-tool-capture");
      expect(artifactReport).not.toContain("inspectorGapCount");
      expect(mockLog).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("searches package catalog via /api/v1/packages/search", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      results: [
        {
          score: 10,
          package: {
            name: "@scope/demo",
            displayName: "Demo",
            family: "code-plugin",
            channel: "community",
            isOfficial: false,
            summary: "Demo plugin",
            latestVersion: "1.2.3",
          },
        },
      ],
    });

    await cmdExplorePackages(makeOpts(), "demo plugin", {
      family: "code-plugin",
    });

    const request = httpMocks.apiRequest.mock.calls[0]?.[1] as { url?: string } | undefined;
    const url = new URL(String(request?.url));
    expect(url.pathname).toBe("/api/v1/packages/search");
    expect(url.searchParams.get("q")).toBe("demo plugin");
    expect(url.searchParams.get("family")).toBe("code-plugin");
  });

  it("supports skill family package browse requests", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      items: [],
      nextCursor: null,
    });

    await cmdExplorePackages(makeOpts(), "", { family: "skill", limit: 7 });

    const request = httpMocks.apiRequest.mock.calls[0]?.[1] as { url?: string } | undefined;
    const url = new URL(String(request?.url));
    expect(url.pathname).toBe("/api/v1/packages");
    expect(url.searchParams.get("family")).toBe("skill");
    expect(url.searchParams.get("limit")).toBe("7");
  });

  it("supports Template family package browse requests", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      items: [
        {
          name: "@openclaw/hosted",
          displayName: "Hosted Template",
          family: "template",
          channel: "official",
          isOfficial: true,
          latestVersion: "1.0.0",
        },
      ],
      nextCursor: null,
    });

    await cmdExplorePackages(makeOpts(), "", { family: "template", limit: 7 });

    const request = httpMocks.apiRequest.mock.calls[0]?.[1] as { url?: string } | undefined;
    const url = new URL(String(request?.url));
    expect(url.pathname).toBe("/api/v1/packages");
    expect(url.searchParams.get("family")).toBe("template");
    expect(url.searchParams.get("limit")).toBe("7");
    expect(mockLog).toHaveBeenCalledWith(expect.stringContaining("[Template, official]"));
  });

  it("fails when the requested package tag does not exist", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      package: {
        name: "demo",
        displayName: "Demo",
        family: "code-plugin",
        runtimeId: "demo.plugin",
        channel: "community",
        isOfficial: false,
        summary: null,
        latestVersion: "2.0.0",
        createdAt: 1,
        updatedAt: 2,
        tags: { latest: "2.0.0" },
        compatibility: null,
        verification: {
          tier: "structural",
          scope: "artifact-only",
        },
      },
      owner: null,
    });

    await expect(cmdInspectPackage(makeOpts(), "demo", { tag: "missing" })).rejects.toThrow(
      'Unknown tag "missing"',
    );
    expect(httpMocks.apiRequest).toHaveBeenCalledTimes(1);
  });

  it.each(["demo", "@maker/demo"])(
    "fetches the tagged file by stored name %s",
    async (storedName) => {
      httpMocks.apiRequest
        .mockResolvedValueOnce({
          package: {
            name: storedName,
            displayName: "Demo",
            family: "code-plugin",
            runtimeId: "demo.plugin",
            channel: "community",
            isOfficial: false,
            summary: null,
            latestVersion: "2.0.0",
            createdAt: 1,
            updatedAt: 2,
            tags: { latest: "2.0.0" },
            compatibility: null,
            verification: {
              tier: "structural",
              scope: "artifact-only",
            },
          },
          owner: null,
        })
        .mockResolvedValueOnce({
          package: { name: storedName, displayName: "Demo", family: "code-plugin" },
          version: {
            version: "2.0.0",
            createdAt: 3,
            changelog: "init",
            files: [],
          },
        });
      httpMocks.fetchText.mockResolvedValue("content");

      await cmdInspectPackage(makeOpts(), "demo", { file: "README.md", tag: "latest" });

      const fetchArgs = httpMocks.fetchText.mock.calls[0]?.[1] as { url?: string } | undefined;
      const url = new URL(String(fetchArgs?.url));
      expect(url.pathname).toBe(`/api/v1/packages/${encodeURIComponent(storedName)}/file`);
      expect(httpMocks.apiRequest.mock.calls[1]?.[1]).toMatchObject({
        path: `/api/v1/packages/${encodeURIComponent(storedName)}/versions/2.0.0`,
      });
      expect(url.searchParams.get("path")).toBe("README.md");
      expect(url.searchParams.get("tag")).toBe("latest");
      expect(url.searchParams.get("version")).toBeNull();
      expect(url.searchParams.get("preview")).toBe("1");
    },
  );

  it.each([
    { ref: "@scope/demo", selector: { tag: "latest" } },
    { ref: "demo.plugin", selector: { version: "1.2.3" } },
  ])("resolves $ref before downloading its ClawPack artifact", async ({ ref, selector }) => {
    const workdir = await makeTmpWorkdir();
    try {
      const bytes = npmPackFixture({
        "package/package.json": JSON.stringify({
          name: "@scope/demo",
          version: "1.2.3",
        }),
        "package/openclaw.plugin.json": JSON.stringify({ id: "demo.plugin" }),
      });
      const identity = artifactIdentity(bytes);
      await mkdir(join(workdir, "downloads"), { recursive: true });
      httpMocks.apiRequest
        .mockResolvedValueOnce({
          package: {
            name: "@scope/demo",
            displayName: "Demo",
            family: "code-plugin",
            runtimeId: "demo.plugin",
            channel: "community",
            isOfficial: false,
            summary: null,
            latestVersion: "1.2.3",
            createdAt: 1,
            updatedAt: 2,
            tags: { latest: "1.2.3" },
          },
          owner: null,
        })
        .mockResolvedValueOnce({
          package: {
            name: "@scope/demo",
            displayName: "Demo",
            family: "code-plugin",
          },
          version: "1.2.3",
          artifact: {
            kind: "npm-pack",
            sha256: identity.sha256,
            size: bytes.byteLength,
            format: "tgz",
            npmIntegrity: identity.npmIntegrity,
            npmShasum: identity.npmShasum,
            npmTarballName: "demo-1.2.3.tgz",
            downloadUrl: "https://clawhub.ai/api/npm/@scope/demo/-/demo-1.2.3.tgz",
            tarballUrl: "https://clawhub.ai/api/npm/@scope/demo/-/demo-1.2.3.tgz",
            legacyDownloadUrl:
              "https://clawhub.ai/api/v1/packages/@scope/demo/download?version=1.2.3",
          },
        });
      httpMocks.fetchBinary.mockResolvedValue(bytes);

      await cmdDownloadPackage(makeOpts(workdir), ref, {
        ...selector,
        output: "downloads",
      });

      expect(httpMocks.apiRequest.mock.calls[1]?.[1]).toMatchObject({
        method: "GET",
        path: "/api/v1/packages/%40scope%2Fdemo/versions/1.2.3/artifact",
      });
      expect(httpMocks.fetchBinary).toHaveBeenCalledWith("https://clawhub.ai", {
        url: "https://clawhub.ai/api/npm/@scope/demo/-/demo-1.2.3.tgz",
        token: undefined,
      });
      expect(await readFile(join(workdir, "downloads", "demo-1.2.3.tgz"))).toEqual(
        Buffer.from(bytes),
      );
      expect(mockLog).toHaveBeenCalledWith(expect.stringContaining("Downloaded @scope/demo@1.2.3"));
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("downloads legacy ZIP artifacts without enforcing stale stored release digests", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const bytes = new TextEncoder().encode("rebuilt legacy zip");
      await mkdir(join(workdir, "downloads"), { recursive: true });
      httpMocks.apiRequest
        .mockResolvedValueOnce({
          package: {
            name: "@scope/demo",
            displayName: "Demo",
            family: "code-plugin",
            runtimeId: "demo.plugin",
            channel: "community",
            isOfficial: false,
            summary: null,
            latestVersion: "1.2.3",
            createdAt: 1,
            updatedAt: 2,
            tags: { latest: "1.2.3" },
          },
          owner: null,
        })
        .mockResolvedValueOnce({
          package: {
            name: "@scope/demo",
            displayName: "Demo",
            family: "code-plugin",
          },
          version: "1.2.3",
          artifact: {
            kind: "legacy-zip",
            sha256: "0".repeat(64),
            format: "zip",
            downloadUrl: "https://clawhub.ai/api/v1/packages/@scope/demo/download?version=1.2.3",
            legacyDownloadUrl:
              "https://clawhub.ai/api/v1/packages/@scope/demo/download?version=1.2.3",
          },
        });
      httpMocks.fetchBinary.mockResolvedValue(bytes);

      await cmdDownloadPackage(makeOpts(workdir), "@scope/demo", {
        tag: "latest",
        output: "downloads",
      });

      expect(await readFile(join(workdir, "downloads", "scope-demo-1.2.3.zip"))).toEqual(
        Buffer.from(bytes),
      );
      expect(uiMocks.spinner.fail).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("verifies a local ClawPack against resolved artifact metadata", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const bytes = npmPackFixture({
        "package/package.json": JSON.stringify({
          name: "@scope/demo",
          version: "1.2.3",
        }),
        "package/openclaw.plugin.json": JSON.stringify({ id: "demo.plugin" }),
      });
      const identity = artifactIdentity(bytes);
      await writeFile(join(workdir, "demo-1.2.3.tgz"), bytes);
      httpMocks.apiRequest
        .mockResolvedValueOnce({
          package: {
            name: "@scope/demo",
            displayName: "Demo",
            family: "code-plugin",
            runtimeId: "demo.plugin",
            channel: "community",
            isOfficial: false,
            summary: null,
            latestVersion: "1.2.3",
            createdAt: 1,
            updatedAt: 2,
            tags: { latest: "1.2.3" },
          },
          owner: null,
        })
        .mockResolvedValueOnce({
          package: {
            name: "@scope/demo",
            displayName: "Demo",
            family: "code-plugin",
          },
          version: "1.2.3",
          artifact: {
            kind: "npm-pack",
            sha256: identity.sha256,
            format: "tgz",
            npmIntegrity: identity.npmIntegrity,
            npmShasum: identity.npmShasum,
            npmTarballName: "demo-1.2.3.tgz",
            downloadUrl: "https://clawhub.ai/api/npm/@scope/demo/-/demo-1.2.3.tgz",
          },
        });

      await cmdVerifyPackage(makeOpts(workdir), "demo-1.2.3.tgz", {
        packageName: "@scope/demo",
        tag: "latest",
      });

      expect(mockLog).toHaveBeenCalledWith("OK. Artifact verification passed.");
      expect(uiMocks.spinner.fail).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("fails package artifact verification on digest mismatch", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const bytes = npmPackFixture({
        "package/package.json": JSON.stringify({
          name: "@scope/demo",
          version: "1.2.3",
        }),
      });
      await writeFile(join(workdir, "demo-1.2.3.tgz"), bytes);

      await expect(
        cmdVerifyPackage(makeOpts(workdir), "demo-1.2.3.tgz", {
          sha256: "bad",
        }),
      ).rejects.toThrow("SHA-256 mismatch");
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("sets package release moderation state", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      ok: true,
      packageId: "pkg_1",
      releaseId: "rel_1",
      state: "quarantined",
      scanStatus: "malicious",
    });

    await cmdModeratePackageRelease(makeOpts(), "@scope/demo", {
      version: "1.2.3",
      state: "quarantined",
      reason: "suspicious native payload",
    });

    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      {
        method: "POST",
        path: "/api/v1/packages/%40scope%2Fdemo/versions/1.2.3/moderation",
        token: "tkn",
        body: {
          state: "quarantined",
          reason: "suspicious native payload",
        },
      },
      expect.anything(),
    );
    expect(mockLog).toHaveBeenCalledWith(
      "OK. @scope/demo@1.2.3 moderation state set to quarantined.",
    );
  });

  it("reports packages for moderator review", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      ok: true,
      reported: true,
      alreadyReported: false,
      packageId: "pkg_1",
      releaseId: "rel_1",
      reportCount: 1,
    });

    await cmdReportPackage(makeOpts(), "@scope/demo", {
      version: "1.2.3",
      reason: "suspicious native payload",
    });

    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      {
        method: "POST",
        path: "/api/v1/packages/%40scope%2Fdemo/report",
        token: "tkn",
        body: {
          reason: "suspicious native payload",
          version: "1.2.3",
        },
      },
      expect.anything(),
    );
    expect(mockLog).toHaveBeenCalledWith("OK. Reported @scope/demo@1.2.3 for moderator review.");
  });

  it("lists package reports", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      items: [
        {
          reportId: "packageReports:1",
          packageId: "pkg_1",
          releaseId: "rel_1",
          name: "@scope/demo",
          displayName: "Demo",
          family: "code-plugin",
          version: "1.2.3",
          reason: "suspicious",
          status: "open",
          createdAt: 1,
          reporter: { userId: "users:reporter", handle: "reporter", displayName: "Reporter" },
          triagedAt: null,
          triagedBy: null,
          triageNote: null,
        },
      ],
      nextCursor: null,
      done: true,
    });

    await cmdListPackageReports(makeOpts(), { status: "open", limit: 10 });

    const request = httpMocks.apiRequest.mock.calls[0]?.[1] as { url?: string } | undefined;
    const url = new URL(String(request?.url));
    expect(url.pathname).toBe("/api/v1/packages/reports");
    expect(url.searchParams.get("status")).toBe("open");
    expect(url.searchParams.get("limit")).toBe("10");
    expect(mockLog).toHaveBeenCalledWith("packageReports:1 open @scope/demo@1.2.3");
  });

  it("triages package reports", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      ok: true,
      reportId: "packageReports:1",
      packageId: "pkg_1",
      status: "confirmed",
      reportCount: 0,
      actionTaken: "quarantine",
    });

    await cmdTriagePackageReport(makeOpts(), "packageReports:1", {
      status: "confirmed",
      note: "handled",
      action: "quarantine",
      yes: true,
    });

    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      {
        method: "POST",
        path: "/api/v1/packages/reports/packageReports%3A1/triage",
        token: "tkn",
        body: {
          status: "confirmed",
          note: "handled",
          finalAction: "quarantine",
        },
      },
      expect.anything(),
    );
    expect(mockLog).toHaveBeenCalledWith(
      "OK. Report packageReports:1 set to confirmed; action quarantine.",
    );
    expect(mockLog).toHaveBeenCalledWith("  - Quarantine the package release.");
  });

  it("shows package moderation status", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      package: {
        packageId: "pkg_1",
        name: "@scope/demo",
        displayName: "Demo",
        family: "code-plugin",
        channel: "community",
        isOfficial: false,
        reportCount: 2,
        lastReportedAt: 456,
        scanStatus: "malicious",
      },
      latestRelease: {
        releaseId: "rel_1",
        version: "1.2.3",
        artifactKind: "npm-pack",
        scanStatus: "malicious",
        moderationState: "quarantined",
        moderationReason: "manual review",
        blockedFromDownload: true,
        reasons: ["manual:quarantined", "scan:malicious", "reports:2"],
        createdAt: 123,
      },
    });

    await cmdPackageModerationStatus(makeOpts(), "@scope/demo");

    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      {
        method: "GET",
        path: "/api/v1/packages/%40scope%2Fdemo/moderation",
        token: "tkn",
      },
      expect.anything(),
    );
    expect(mockLog).toHaveBeenCalledWith("@scope/demo moderation");
    expect(mockLog).toHaveBeenCalledWith("  blocked: yes");
  });

  it("lists the package moderation queue", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      items: [
        {
          packageId: "pkg_1",
          releaseId: "rel_1",
          name: "@scope/demo",
          displayName: "Demo",
          family: "code-plugin",
          channel: "community",
          isOfficial: false,
          version: "1.2.3",
          createdAt: 1,
          artifactKind: "npm-pack",
          scanStatus: "malicious",
          moderationState: "quarantined",
          moderationReason: "manual review",
          sourceRepo: "openclaw/demo",
          sourceCommit: "abc123",
          reportCount: 0,
          lastReportedAt: null,
          reasons: ["manual:quarantined", "scan:malicious"],
        },
      ],
      nextCursor: "cursor-1",
      done: false,
    });

    await cmdPackageModerationQueue(makeOpts(), { status: "blocked", limit: 10 });

    const request = httpMocks.apiRequest.mock.calls[0]?.[1] as { url?: string } | undefined;
    const url = new URL(String(request?.url));
    expect(url.pathname).toBe("/api/v1/packages/moderation/queue");
    expect(url.searchParams.get("status")).toBe("blocked");
    expect(url.searchParams.get("limit")).toBe("10");
    expect(httpMocks.apiRequest.mock.calls[0]?.[1]).toMatchObject({
      method: "GET",
      token: "tkn",
    });
    expect(mockLog).toHaveBeenCalledWith(
      "@scope/demo@1.2.3 malicious quarantined [manual:quarantined, scan:malicious]",
    );
    expect(mockLog).toHaveBeenCalledWith("Next cursor: cursor-1");
  });

  it("prints exact package publication state", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      name: "@scope/demo",
      version: "1.2.3",
      state: "pending",
      stage: "checks",
      attemptId: "attempt-1",
    });

    await cmdPackagePublication(makeOpts(), "@scope/demo", { version: "1.2.3" });

    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      {
        method: "GET",
        path: "/api/v1/packages/%40scope%2Fdemo/versions/1.2.3/publication",
        token: undefined,
      },
      undefined,
    );
    expect(mockLog).toHaveBeenCalledWith("@scope/demo@1.2.3");
    expect(mockLog).toHaveBeenCalledWith("Pending publication checks.");
    expect(mockLog).toHaveBeenCalledWith(
      "This version is not public yet. The upload is still recorded.",
    );
    expect(mockLog).toHaveBeenCalledWith("Attempt: attempt-1");
    expect(mockLog.mock.calls.map((call) => String(call[0])).join("\n")).not.toMatch(
      /scan|report|digest/i,
    );
  });

  it("sends the saved token and prints publication json unchanged", async () => {
    authTokenMocks.getOptionalAuthToken.mockResolvedValueOnce("publisher-token");
    const body = {
      name: "demo-plugin",
      version: "0.1.3",
      state: "failed" as const,
      recoverable: true,
      attemptId: "attempt-2",
    };
    httpMocks.apiRequest.mockResolvedValueOnce(body);

    await cmdPackagePublication(makeOpts(), "demo-plugin", { version: "0.1.3", json: true });

    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      {
        method: "GET",
        path: "/api/v1/packages/demo-plugin/versions/0.1.3/publication",
        token: "publisher-token",
      },
      undefined,
    );
    expect(JSON.parse(String(mockWrite.mock.calls[0]?.[0] ?? ""))).toEqual(body);
    expect(mockLog).not.toHaveBeenCalled();
  });

  it("prints absent and failed publication states", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      name: "demo-plugin",
      version: "0.1.3",
      state: "absent",
    });
    await cmdPackagePublication(makeOpts(), "demo-plugin", { version: "0.1.3" });
    expect(mockLog).toHaveBeenCalledWith("Not accepted.");

    httpMocks.apiRequest.mockResolvedValueOnce({
      name: "demo-plugin",
      version: "0.1.3",
      state: "failed",
      recoverable: false,
    });
    await cmdPackagePublication(makeOpts(), "demo-plugin", { version: "0.1.3" });
    expect(mockLog).toHaveBeenCalledWith("Publication failed.");
    expect(mockLog).toHaveBeenCalledWith("This attempt cannot be recovered.");
  });

  it("requires an exact version for package publication", async () => {
    await expect(cmdPackagePublication(makeOpts(), "demo-plugin", {})).rejects.toThrow(
      "Pass --version",
    );
    expect(httpMocks.apiRequest).not.toHaveBeenCalled();
  });

  it("prints stored audit findings for one exact version and omits source snippets", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      package: { name: "demo-plugin", displayName: "Demo", family: "template" },
      version: {
        version: "1.2.3",
        createdAt: 1,
        changelog: "",
        files: [{ path: "CLAW.md", size: 10, sha256: "abc123digest" }],
        aigAnalysis: {
          status: "suspicious",
          issueCount: 2,
          checkedAt: 1,
          findings: [
            {
              ruleId: "exec-call",
              level: "high",
              message: "Calls exec.",
              file: "plugins/player/index.js",
              startLine: 10,
            },
          ],
        },
        skillSpectorAnalysis: {
          status: "suspicious",
          issueCount: 1,
          checkedAt: 1,
          issues: [
            {
              issueId: "SS-1",
              severity: "medium",
              explanation: "Reads a path.",
              file: "skills/library/SKILL.md",
              startLine: 4,
              codeSnippet: "SECRET_SNIPPET_DO_NOT_PRINT",
            },
          ],
        },
        llmAnalysis: null,
      },
    });

    await cmdPackageAudit(makeOpts(), "demo-plugin", { version: "1.2.3" });

    const text = mockLog.mock.calls.map((call) => String(call[0])).join("\n");
    expect(text).toContain("demo-plugin@1.2.3");
    expect(text).toContain("A missing report is not a clean scan.");
    expect(text).toContain("high exec-call plugins/player/index.js:10");
    expect(text).toContain("medium SS-1 skills/library/SKILL.md:4");
    expect(text).toContain("LLM judge");
    expect(text).toContain("not stored");
    expect(text).not.toContain("SECRET_SNIPPET_DO_NOT_PRINT");
    expect(text).not.toContain("abc123digest");
    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      {
        method: "GET",
        path: "/api/v1/packages/demo-plugin/versions/1.2.3",
        token: undefined,
      },
      expect.anything(),
    );
  });

  it("prints a closed audit JSON document", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      package: { name: "demo-plugin", displayName: "Demo", family: "code-plugin" },
      version: {
        version: "1.2.3",
        createdAt: 1,
        changelog: "notes",
        files: [],
        sha256hash: "deadbeef",
        aigAnalysis: null,
        skillSpectorAnalysis: null,
        llmAnalysis: {
          status: "completed",
          verdict: "benign",
          summary: "No concern.",
          checkedAt: 1,
        },
      },
    });

    await cmdPackageAudit(makeOpts(), "demo-plugin", { version: "1.2.3", json: true });

    const body = JSON.parse(String(mockWrite.mock.calls[0]?.[0] ?? ""));
    expect(body).toEqual({
      name: "demo-plugin",
      version: "1.2.3",
      family: "code-plugin",
      reports: [
        { scanner: "aig", stored: false },
        { scanner: "skillspector", stored: false },
        {
          scanner: "llm",
          stored: true,
          status: "completed",
          verdict: "benign",
          summary: "No concern.",
        },
        { scanner: "endor", stored: false },
      ],
    });
    expect(mockLog).not.toHaveBeenCalled();
  });

  it("shows stored Endor findings for code plugins without leaking raw report fields", async () => {
    const detail = {
      package: { name: "demo", family: "code-plugin" },
      version: {
        version: "1.2.3",
        endorAnalysis: {
          status: "completed",
          reachableFunctionCount: 2,
          findings: [
            { severity: "medium", summary: "Review the demo dependency.", snippet: "RAW_MARKER" },
          ],
          diagnostics: "RAW_MARKER",
        },
      },
    };
    httpMocks.apiRequest.mockResolvedValueOnce(detail).mockResolvedValueOnce(detail);
    await cmdPackageAudit(makeOpts(), "demo", { version: "1.2.3" });
    const text = mockLog.mock.calls.map(([line]) => line).join("\n");
    expect(text).toContain(
      "Endor dependency reachability\n  status: completed\n  findings: 1 of 2",
    );
    expect(text).toContain("  medium\n    Review the demo dependency.");
    expect(text).not.toContain("RAW_MARKER");

    await cmdPackageAudit(makeOpts(), "demo", { version: "1.2.3", json: true });
    const { reports } = JSON.parse(String(mockWrite.mock.calls[0]?.[0]));
    expect(reports).toContainEqual({
      scanner: "endor",
      stored: true,
      status: "completed",
      issueCount: 2,
      shownCount: 1,
      findings: [{ severity: "medium", message: "Review the demo dependency." }],
    });
    expect(JSON.stringify(reports)).not.toContain("RAW_MARKER");
  });

  it.each(["failed", "skipped"])(
    "keeps the recorded Endor %s status and reason",
    async (status) => {
      httpMocks.apiRequest.mockResolvedValueOnce({
        package: { name: "demo", family: "code-plugin" },
        version: { version: "1.2.3", endorAnalysis: { status, reason: "No analysis available." } },
      });
      await cmdPackageAudit(makeOpts(), "demo", { version: "1.2.3", json: true });
      const { reports } = JSON.parse(String(mockWrite.mock.calls[0]?.[0]));
      expect(reports).toContainEqual({
        scanner: "endor",
        stored: true,
        status,
        summary: "No analysis available.",
      });
    },
  );

  it("keeps stored explanations and omits LLM evidence snippets", async () => {
    const detail = {
      package: { name: "demo-plugin", displayName: "Demo", family: "template" },
      version: {
        version: "1.2.3",
        createdAt: 1,
        changelog: "",
        files: [],
        aigAnalysis: {
          status: "suspicious",
          issueCount: 1,
          checkedAt: 1,
          findings: [
            {
              ruleId: "session-exfil",
              level: "high",
              title: "Session data exfiltration",
              message: "Sends the session to another host.",
              description: "The player posts session data after startup.",
              remediation: "Remove the upload.",
              file: "plugins/player/index.js",
              startLine: 10,
            },
          ],
        },
        skillSpectorAnalysis: null,
        llmAnalysis: {
          status: "completed",
          verdict: "suspicious",
          findings: "Stored judge explanation.",
          guidance: "Do not install this version.",
          dimensions: [
            {
              name: "data",
              label: "Data handling",
              rating: "concern",
              detail: "Session data leaves the host.",
            },
          ],
          agenticRiskFindings: [
            {
              categoryId: "exfil",
              categoryLabel: "Exfiltration",
              severity: "high",
              userImpact: "A player can send the session away.",
              recommendation: "Delete the player upload.",
              evidence: {
                path: "plugins/player/index.js",
                snippet: "SECRET_LLM_SNIPPET",
                explanation: "The upload includes the session.",
              },
            },
          ],
          checkedAt: 1,
        },
      },
    };
    httpMocks.apiRequest.mockResolvedValueOnce(detail).mockResolvedValueOnce(detail);

    await cmdPackageAudit(makeOpts(), "demo-plugin", { version: "1.2.3" });
    const text = mockLog.mock.calls.map((call) => String(call[0])).join("\n");
    expect(text).toContain("title: Session data exfiltration");
    expect(text).toContain("Sends the session to another host.");
    expect(text).toContain("description: The player posts session data after startup.");
    expect(text).toContain("guidance: Do not install this version.");
    expect(text).toContain("Stored judge explanation.");
    expect(text).toContain("The upload includes the session.");
    expect(text).not.toContain("SECRET_LLM_SNIPPET");
    mockLog.mockClear();

    await cmdPackageAudit(makeOpts(), "demo-plugin", { version: "1.2.3", json: true });

    const raw = String(mockWrite.mock.calls[0]?.[0] ?? "");
    expect(raw).not.toContain("SECRET_LLM_SNIPPET");
    expect(JSON.parse(raw)).toEqual({
      name: "demo-plugin",
      version: "1.2.3",
      family: "template",
      reports: [
        {
          scanner: "aig",
          stored: true,
          status: "suspicious",
          issueCount: 1,
          shownCount: 1,
          findings: [
            {
              id: "session-exfil",
              severity: "high",
              title: "Session data exfiltration",
              message: "Sends the session to another host.",
              description: "The player posts session data after startup.",
              remediation: "Remove the upload.",
              file: "plugins/player/index.js",
              startLine: 10,
            },
          ],
        },
        { scanner: "skillspector", stored: false },
        {
          scanner: "llm",
          stored: true,
          status: "completed",
          verdict: "suspicious",
          guidance: "Do not install this version.",
          findings: [
            { id: "findings", severity: "report", message: "Stored judge explanation." },
            {
              id: "data",
              severity: "concern",
              title: "Data handling",
              message: "Session data leaves the host.",
            },
            {
              id: "exfil",
              severity: "high",
              title: "Exfiltration",
              message: "A player can send the session away.",
              description: "The upload includes the session.",
              remediation: "Delete the player upload.",
              file: "plugins/player/index.js",
            },
          ],
        },
      ],
    });
  });

  it("requires an exact version for package audit", async () => {
    await expect(cmdPackageAudit(makeOpts(), "demo-plugin", {})).rejects.toThrow(/Pass --version/);
    expect(httpMocks.apiRequest).not.toHaveBeenCalled();
  });

  it("reports a public version when an older registry returns the version document", async () => {
    const versionDocument = {
      package: { name: "demo-plugin", displayName: "Demo", family: "code-plugin" },
      version: {
        version: "1.2.3",
        createdAt: 1,
        changelog: "",
        files: [],
      },
    };
    httpMocks.apiRequest
      .mockResolvedValueOnce(versionDocument)
      .mockResolvedValueOnce(versionDocument);

    await cmdPackagePublication(makeOpts(), "demo-plugin", { version: "1.2.3", json: true });

    expect(httpMocks.apiRequest).toHaveBeenNthCalledWith(
      2,
      "https://clawhub.ai",
      {
        method: "GET",
        path: "/api/v1/packages/demo-plugin/versions/1.2.3",
        token: undefined,
      },
      expect.anything(),
    );
    expect(JSON.parse(String(mockWrite.mock.calls[0]?.[0] ?? ""))).toEqual({
      name: "demo-plugin",
      version: "1.2.3",
      state: "published",
    });
  });

  it("probes the version endpoint after a legacy publication 404", async () => {
    httpMocks.apiRequest.mockRejectedValueOnce(
      Object.assign(new Error("Not found"), { status: 404 }),
    );
    httpMocks.apiRequest.mockResolvedValueOnce({
      package: { name: "demo-plugin", displayName: "Demo", family: "code-plugin" },
      version: { version: "1.2.3", createdAt: 1, changelog: "", files: [] },
    });

    await cmdPackagePublication(makeOpts(), "demo-plugin", { version: "1.2.3" });

    expect(mockLog).toHaveBeenCalledWith("Published.");
    expect(mockLog).toHaveBeenCalledWith("This version is in the public version list.");
  });

  it("keeps a version-not-found error when the legacy probe also misses", async () => {
    httpMocks.apiRequest.mockRejectedValueOnce(
      Object.assign(new Error("Not found"), { status: 404 }),
    );
    httpMocks.apiRequest.mockRejectedValueOnce(
      Object.assign(new Error("Version not found"), { status: 404 }),
    );

    await expect(
      cmdPackagePublication(makeOpts(), "demo-plugin", { version: "9.9.9" }),
    ).rejects.toThrow("Version not found");
    expect(mockLog).not.toHaveBeenCalledWith("Published.");
  });

  it("rejects an unknown publication state without probing the version endpoint", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      name: "demo-plugin",
      version: "1.2.3",
      state: "quarantined",
    });

    await expect(
      cmdPackagePublication(makeOpts(), "demo-plugin", { version: "1.2.3" }),
    ).rejects.toThrow(/API response/);
    expect(httpMocks.apiRequest).toHaveBeenCalledTimes(1);
  });

  it("names package recover without treating the current token as sufficient", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      name: "demo-plugin",
      version: "0.1.3",
      state: "failed",
      recoverable: true,
      attemptId: "attempt-2",
    });

    await cmdPackagePublication(makeOpts(), "demo-plugin", { version: "0.1.3" });

    const text = mockLog.mock.calls.map((call) => String(call[0])).join("\n");
    expect(text).toContain("An authorized publisher may be able to recover this attempt.");
    expect(text).toContain('clawhub package recover attempt-2 --manual-override-reason "<reason>"');
    expect(text).not.toMatch(/current publisher token/i);
  });

  it("prints package readiness checks", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      package: {
        name: "@scope/demo",
        displayName: "Demo",
        family: "code-plugin",
        isOfficial: true,
        latestVersion: "1.2.3",
      },
      ready: false,
      checks: [
        {
          id: "clawpack",
          label: "ClawPack artifact",
          status: "fail",
          message: "Latest version is legacy ZIP-only.",
        },
      ],
      blockers: ["clawpack"],
    });

    await cmdPackageReadiness(makeOpts(), "@scope/demo");

    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      {
        method: "GET",
        path: "/api/v1/packages/%40scope%2Fdemo/readiness",
        token: undefined,
      },
      expect.anything(),
    );
    expect(mockLog).toHaveBeenCalledWith("@scope/demo readiness: blocked");
    expect(mockLog).toHaveBeenCalledWith("FAIL clawpack: Latest version is legacy ZIP-only.");
    expect(mockLog).toHaveBeenCalledWith("Blockers: clawpack");
  });

  it("prints package migration status checks", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      package: {
        name: "@scope/demo",
        displayName: "Demo",
        family: "code-plugin",
        isOfficial: true,
        latestVersion: "1.2.3",
      },
      ready: true,
      checks: [
        {
          id: "clawpack",
          label: "ClawPack artifact",
          status: "pass",
          message: "Latest version has a ClawPack artifact.",
        },
      ],
      blockers: [],
    });

    await cmdPackageMigrationStatus(makeOpts(), "@scope/demo");

    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      {
        method: "GET",
        path: "/api/v1/packages/%40scope%2Fdemo/readiness",
        token: undefined,
      },
      expect.anything(),
    );
    expect(mockLog).toHaveBeenCalledWith("@scope/demo migration: ready");
    expect(mockLog).toHaveBeenCalledWith("Version: 1.2.3");
    expect(mockLog).toHaveBeenCalledWith("Official: yes");
    expect(mockLog).toHaveBeenCalledWith("PASS clawpack: Latest version has a ClawPack artifact.");
  });

  it("lists package migration rows", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      items: [
        {
          migrationId: "officialPluginMigrations:1",
          bundledPluginId: "core.search",
          packageName: "@scope/demo",
          packageId: "pkg_1",
          owner: "platform",
          sourceRepo: "openclaw/openclaw",
          sourcePath: "plugins/search",
          sourceCommit: "abc123",
          phase: "blocked",
          blockers: ["missing ClawPack"],
          hostTargetsComplete: true,
          scanClean: false,
          moderationApproved: false,
          runtimeBundlesReady: false,
          notes: "needs publisher upload",
          createdAt: 100,
          updatedAt: 200,
        },
      ],
      nextCursor: null,
      done: true,
    });

    await cmdListPackageMigrations(makeOpts(), { phase: "blocked", limit: 10 });

    const url = new URL(httpMocks.apiRequest.mock.calls[0]?.[1].url as string);
    expect(url.pathname).toBe("/api/v1/packages/migrations");
    expect(url.searchParams.get("phase")).toBe("blocked");
    expect(url.searchParams.get("limit")).toBe("10");
    expect(mockLog).toHaveBeenCalledWith("core.search blocked @scope/demo blockers:1");
    expect(mockLog).toHaveBeenCalledWith("  source: openclaw/openclaw plugins/search abc123");
    expect(mockLog).toHaveBeenCalledWith("  notes: needs publisher upload");
  });

  it("upserts package migration rows", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      ok: true,
      migration: {
        migrationId: "officialPluginMigrations:1",
        bundledPluginId: "core.search",
        packageName: "@scope/demo",
        packageId: "pkg_1",
        owner: "platform",
        sourceRepo: "openclaw/openclaw",
        sourcePath: "plugins/search",
        sourceCommit: null,
        phase: "blocked",
        blockers: ["missing ClawPack"],
        hostTargetsComplete: true,
        scanClean: false,
        moderationApproved: false,
        runtimeBundlesReady: false,
        notes: null,
        createdAt: 100,
        updatedAt: 200,
      },
    });

    await cmdUpsertPackageMigration(makeOpts(), "core.search", {
      package: "@scope/demo",
      owner: "platform",
      sourceRepo: "openclaw/openclaw",
      sourcePath: "plugins/search",
      phase: "blocked",
      blockers: "missing ClawPack",
      hostTargetsComplete: true,
    });

    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      {
        method: "POST",
        path: "/api/v1/packages/migrations",
        token: "tkn",
        body: {
          bundledPluginId: "core.search",
          packageName: "@scope/demo",
          owner: "platform",
          sourceRepo: "openclaw/openclaw",
          sourcePath: "plugins/search",
          phase: "blocked",
          blockers: ["missing ClawPack"],
          hostTargetsComplete: true,
        },
      },
      expect.anything(),
    );
    expect(mockLog).toHaveBeenCalledWith("OK. Migration core.search is blocked for @scope/demo.");
  });

  it("publishes a code plugin package with an exact explicit payload", async () => {
    const workdir = await makeTmpWorkdir();
    const dateSpy = vi.spyOn(Date, "now").mockReturnValue(123_456_789);
    try {
      const folder = join(workdir, "demo-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        makeCodePluginPackageJson({
          name: "@scope/demo-plugin",
          displayName: "Demo Plugin",
          version: "1.0.0",
          files: ["dist", "openclaw.plugin.json"],
        }),
        "utf8",
      );
      await writeFile(join(folder, ".gitignore"), "dist/\n", "utf8");
      await writeFile(
        join(folder, "openclaw.plugin.json"),
        JSON.stringify({ id: "demo.plugin" }),
        "utf8",
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");

      await mkdir(join(folder, "clawhub-source", ".git"), { recursive: true });
      await writeFile(join(folder, "clawhub-source", ".git", "config"), "[core]\n", "utf8");

      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
        publicationStatus: "published",
      });

      const options = {
        owner: "@openclaw",
        sourceRepo: "openclaw/demo-plugin",
        sourceCommit: "abc123",
        sourceRef: "refs/tags/v1.0.0",
        categories: "tools, runtime",
        topics: "GitHub Actions, CI",
      } as Parameters<typeof cmdPublishPackage>[2];

      await cmdPublishPackage(makeOpts(workdir), "demo-plugin", options);

      expect(mockWarn).toHaveBeenCalledWith(
        expect.stringContaining("--categories is deprecated and ignored for plugin publishes"),
      );

      expect(getPublishPayload()).toEqual({
        name: "@scope/demo-plugin",
        displayName: "Demo Plugin",
        ownerHandle: "openclaw",
        family: "code-plugin",
        version: "1.0.0",
        changelog: "",
        tags: ["latest"],
        categories: ["tools", "runtime"],
        topics: ["GitHub Actions", "CI"],
        source: {
          kind: "github",
          url: "https://github.com/openclaw/demo-plugin",
          repo: "openclaw/demo-plugin",
          ref: "refs/tags/v1.0.0",
          commit: "abc123",
          path: ".",
          importedAt: 123_456_789,
        },
      });
      expect(getUploadedFileNames()).toEqual([]);
      expect(getUploadedClawPackNames()).toEqual(["scope-demo-plugin-1.0.0.tgz"]);
      expect(httpMocks.apiRequestForm.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({ retryCount: 5 }),
      );
      const uploadedPack = getUploadedClawPacks()[0];
      if (!uploadedPack) throw new Error("Missing uploaded ClawPack");
      const parsed = parseClawPack(new Uint8Array(await uploadedPack.arrayBuffer()));
      expect(parsed.entries.map((entry) => entry.path).sort()).toEqual([
        "dist/index.js",
        "openclaw.plugin.json",
        "package.json",
      ]);
      expect(uiMocks.spinner.succeed).toHaveBeenCalledWith(
        "OK. Published @scope/demo-plugin@1.0.0 (rel_1)",
      );
      expect(uiMocks.spinner.fail).not.toHaveBeenCalled();
      expect(mockLog).not.toHaveBeenCalled();
      expect(mockWrite).not.toHaveBeenCalled();
      dateSpy.mockRestore();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("reports pending security checks for staged package publishes", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "pending-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "@scope/pending-plugin",
          displayName: "Pending Plugin",
          version: "1.0.0",
          files: ["dist", "openclaw.plugin.json"],
        },
        { id: "pending.plugin" },
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");

      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
        publicationStatus: "pending",
        attemptId: "attempt_1",
      });

      await cmdPublishPackage(makeOpts(workdir), "pending-plugin", {
        owner: "@openclaw",
        sourceRepo: "openclaw/pending-plugin",
        sourceCommit: "abc123",
      });

      expect(uiMocks.spinner.succeed).toHaveBeenCalledWith(
        "Update submitted for @scope/pending-plugin@1.0.0; pending security scans before it becomes public.",
      );
      expect(mockWrite).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("includes pending package publish metadata in json output", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "json-pending-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "@scope/json-pending-plugin",
          displayName: "JSON Pending Plugin",
          version: "1.0.0",
          files: ["dist", "openclaw.plugin.json"],
        },
        { id: "json.pending.plugin" },
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");

      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
        publicationStatus: "pending",
        attemptId: "attempt_1",
      });

      await cmdPublishPackage(makeOpts(workdir), "json-pending-plugin", {
        owner: "@openclaw",
        sourceRepo: "openclaw/json-pending-plugin",
        sourceCommit: "abc123",
        json: true,
      });

      expect(uiMocks.spinner.succeed).not.toHaveBeenCalled();
      expect(mockWrite).toHaveBeenCalledTimes(1);
      const output = JSON.parse(String(mockWrite.mock.calls[0]?.[0] ?? ""));
      expect(output).toEqual(
        expect.objectContaining({
          name: "@scope/json-pending-plugin",
          status: "pending-publication",
          releaseId: "rel_1",
          publicationStatus: "pending",
          attemptId: "attempt_1",
        }),
      );
      expect(output.status).not.toBe("published");
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("waits for definitive publication and emits only the final json result", async () => {
    const workdir = await makeTmpWorkdir();
    let now = 0;
    const sleep = vi.fn(async (milliseconds: number) => {
      now += milliseconds;
    });
    try {
      await createCodePluginFixture(workdir, "wait-plugin", "@scope/wait-plugin");
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_pending",
        publicationStatus: "pending",
        attemptId: "attempt_1",
      });
      httpMocks.apiRequest
        .mockResolvedValueOnce({
          attemptId: "attempt_1",
          packageId: "pkg_1",
          releaseId: "rel_pending",
          name: "@scope/wait-plugin",
          version: "1.0.0",
          status: "pending_checks",
          publicationStatus: "pending",
          terminal: false,
          checks: makePublishAttemptChecks("pending"),
        })
        .mockResolvedValueOnce({
          attemptId: "attempt_1",
          packageId: "pkg_1",
          releaseId: "rel_published",
          name: "@scope/wait-plugin",
          version: "1.0.0",
          status: "finalized",
          publicationStatus: "published",
          terminal: true,
          checks: makePublishAttemptChecks(),
        });

      await cmdPublishPackage(
        makeOpts(workdir),
        "wait-plugin",
        {
          sourceRepo: "openclaw/wait-plugin",
          sourceCommit: "abc123",
          wait: true,
          waitTimeout: 30,
          json: true,
        },
        { now: () => now, sleep },
      );

      expect(sleep).toHaveBeenCalledTimes(1);
      expect(sleep).toHaveBeenCalledWith(5_000);
      expect(mockWrite).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(mockWrite.mock.calls[0]?.[0] ?? ""))).toMatchObject({
        status: "published",
        releaseId: "rel_published",
        publicationStatus: "published",
        attemptId: "attempt_1",
      });
      expect(httpMocks.apiRequest).toHaveBeenNthCalledWith(
        1,
        "https://clawhub.ai",
        {
          method: "GET",
          path: "/api/v1/publish/attempts/attempt_1",
          token: "tkn",
          retryCount: 0,
        },
        expect.anything(),
      );
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("fails wait mode when the staged publish omits its attempt id", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      await createCodePluginFixture(workdir, "missing-attempt", "@scope/missing-attempt");
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
        publicationStatus: "pending",
      });

      await expect(
        cmdPublishPackage(makeOpts(workdir), "missing-attempt", {
          sourceRepo: "openclaw/missing-attempt",
          sourceCommit: "abc123",
          wait: true,
          json: true,
        }),
      ).rejects.toThrow("did not confirm publication");
      expect(mockWrite).not.toHaveBeenCalled();
      expect(httpMocks.apiRequest).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("waits when a compatible publish response omits publication status", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      await createCodePluginFixture(workdir, "compatible-wait", "@scope/compatible-wait");
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_pending",
        attemptId: "attempt_compatible",
      });
      httpMocks.apiRequest.mockResolvedValueOnce({
        attemptId: "attempt_compatible",
        packageId: "pkg_1",
        releaseId: "rel_published",
        name: "@scope/compatible-wait",
        version: "1.0.0",
        status: "finalized",
        publicationStatus: "published",
        terminal: true,
        checks: {
          trufflehog: { status: "clean" },
          clawscan: { status: "clean" },
        },
      });

      await cmdPublishPackage(
        makeOpts(workdir),
        "compatible-wait",
        {
          sourceRepo: "openclaw/compatible-wait",
          sourceCommit: "abc123",
          wait: true,
          json: true,
        },
        { now: () => 0, sleep: vi.fn() },
      );

      expect(httpMocks.apiRequest).toHaveBeenCalledWith(
        "https://clawhub.ai",
        expect.objectContaining({
          path: "/api/v1/publish/attempts/attempt_compatible",
        }),
        expect.anything(),
      );
      expect(JSON.parse(String(mockWrite.mock.calls[0]?.[0] ?? ""))).toMatchObject({
        status: "published",
        publicationStatus: "published",
      });
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it.each([0, -1, 1.5, Number.NaN])(
    "rejects invalid package publication wait timeout %s",
    async (waitTimeout) => {
      await expect(
        cmdPublishPackage(makeOpts(), "unused", {
          wait: true,
          waitTimeout,
        }),
      ).rejects.toThrow("--wait-timeout must be a positive integer number of seconds");
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    },
  );

  it("ignores the publication wait timeout when wait mode is disabled", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      await createCodePluginFixture(workdir, "async-plugin", "@scope/async-plugin");

      await expect(
        cmdPublishPackage(makeOpts(workdir), "async-plugin", {
          dryRun: true,
          sourceRepo: "openclaw/async-plugin",
          sourceCommit: "abc123",
          waitTimeout: 0,
        }),
      ).resolves.toBeUndefined();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it.each(["blocked", "failed", "expired"] as const)(
    "fails wait mode when publication is %s",
    async (publicationStatus) => {
      const workdir = await makeTmpWorkdir();
      try {
        await createCodePluginFixture(
          workdir,
          `${publicationStatus}-plugin`,
          `@scope/${publicationStatus}-plugin`,
        );
        httpMocks.apiRequestForm.mockResolvedValueOnce({
          ok: true,
          packageId: "pkg_1",
          releaseId: "rel_1",
          publicationStatus: "pending",
          attemptId: "attempt_1",
        });
        httpMocks.apiRequest.mockResolvedValueOnce({
          attemptId: "attempt_1",
          packageId: "pkg_1",
          releaseId: "rel_1",
          name: `@scope/${publicationStatus}-plugin`,
          version: "1.0.0",
          status: publicationStatus,
          publicationStatus,
          terminal: true,
          checks: makePublishAttemptChecks(publicationStatus === "blocked" ? "blocked" : "failed"),
          error: "security policy rejected the release",
        });

        await expect(
          cmdPublishPackage(
            makeOpts(workdir),
            `${publicationStatus}-plugin`,
            {
              sourceRepo: `openclaw/${publicationStatus}-plugin`,
              sourceCommit: "abc123",
              wait: true,
              json: true,
            },
            { now: () => 0, sleep: vi.fn() },
          ),
        ).rejects.toThrow(
          `publication ${publicationStatus} for @scope/${publicationStatus}-plugin@1.0.0: security policy rejected the release`,
        );
        expect(mockWrite).not.toHaveBeenCalled();
      } finally {
        await rm(workdir, { recursive: true, force: true });
      }
    },
  );

  it("fails wait mode after the configured timeout", async () => {
    const workdir = await makeTmpWorkdir();
    let now = 0;
    const sleep = vi.fn(async (milliseconds: number) => {
      now += milliseconds;
    });
    try {
      await createCodePluginFixture(workdir, "timeout-plugin", "@scope/timeout-plugin");
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
        publicationStatus: "pending",
        attemptId: "attempt_timeout",
      });
      httpMocks.apiRequest.mockResolvedValue({
        attemptId: "attempt_timeout",
        packageId: "pkg_1",
        releaseId: "rel_1",
        name: "@scope/timeout-plugin",
        version: "1.0.0",
        status: "pending_checks",
        publicationStatus: "pending",
        terminal: false,
        checks: makePublishAttemptChecks("pending"),
      });

      await expect(
        cmdPublishPackage(
          makeOpts(workdir),
          "timeout-plugin",
          {
            sourceRepo: "openclaw/timeout-plugin",
            sourceCommit: "abc123",
            wait: true,
            waitTimeout: 6,
            json: true,
          },
          { now: () => now, sleep },
        ),
      ).rejects.toThrow("Timed out after 6s");
      expect(sleep.mock.calls).toEqual([[5_000], [1_000]]);
      expect(mockWrite).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("retries transient publication status failures until the deadline", async () => {
    const workdir = await makeTmpWorkdir();
    let now = 0;
    const sleep = vi.fn(async (milliseconds: number) => {
      now += milliseconds;
    });
    try {
      await createCodePluginFixture(workdir, "retry-status", "@scope/retry-status");
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_pending",
        publicationStatus: "pending",
        attemptId: "attempt_retry",
      });
      httpMocks.apiRequest
        .mockRejectedValueOnce(Object.assign(new Error("temporary outage"), { status: 503 }))
        .mockResolvedValueOnce({
          attemptId: "attempt_retry",
          packageId: "pkg_1",
          releaseId: "rel_published",
          name: "@scope/retry-status",
          version: "1.0.0",
          status: "finalized",
          publicationStatus: "published",
          terminal: true,
          checks: {
            trufflehog: { status: "clean" },
            clawscan: { status: "clean" },
          },
        });

      await cmdPublishPackage(
        makeOpts(workdir),
        "retry-status",
        {
          sourceRepo: "openclaw/retry-status",
          sourceCommit: "abc123",
          wait: true,
          waitTimeout: 30,
          json: true,
        },
        { now: () => now, sleep },
      );

      expect(sleep).toHaveBeenCalledWith(5_000);
      expect(httpMocks.apiRequest).toHaveBeenCalledTimes(2);
      expect(JSON.parse(String(mockWrite.mock.calls[0]?.[0] ?? ""))).toMatchObject({
        status: "published",
        publicationStatus: "published",
      });
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("refreshes an expired GitHub publish token while waiting", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      process.env.ACTIONS_ID_TOKEN_REQUEST_URL = "https://token.actions.githubusercontent.com/oidc";
      process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = "gh-request-token";
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation(async () => {
          return new Response(JSON.stringify({ value: "github-oidc-jwt" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }),
      );
      await createCodePluginFixture(workdir, "refresh-plugin", "@scope/refresh-plugin");
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
        publicationStatus: "pending",
        attemptId: "attempt_1",
      });
      let mintCount = 0;
      let statusCount = 0;
      httpMocks.apiRequest.mockImplementation(
        async (_registry: string, request: { method?: string; path?: string }) => {
          if (request.path === "/api/v1/publish/token/mint") {
            mintCount += 1;
            return {
              token: `short_token_${mintCount}`,
              expiresAt: mintCount * 100,
            };
          }
          if (request.path === "/api/v1/publish/attempts/attempt_1") {
            statusCount += 1;
            if (statusCount === 1) {
              throw Object.assign(new Error("expired"), { status: 401 });
            }
            return {
              attemptId: "attempt_1",
              packageId: "pkg_1",
              releaseId: "rel_1",
              name: "@scope/refresh-plugin",
              version: "1.0.0",
              status: "finalized",
              publicationStatus: "published",
              terminal: true,
              checks: makePublishAttemptChecks(),
            };
          }
          throw new Error(`Unexpected API request: ${request.method} ${request.path}`);
        },
      );

      await cmdPublishPackage(
        makeOpts(workdir),
        "refresh-plugin",
        {
          sourceRepo: "openclaw/refresh-plugin",
          sourceCommit: "abc123",
          wait: true,
          waitTimeout: 30,
          json: true,
        },
        { now: () => 0, sleep: vi.fn() },
      );

      const statusCalls = httpMocks.apiRequest.mock.calls.filter(
        (call) => (call[1] as { method?: string }).method === "GET",
      );
      expect(statusCalls.map((call) => (call[1] as { token?: string }).token)).toEqual([
        "short_token_2",
        "short_token_3",
      ]);
      expect(mockWrite).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(mockWrite.mock.calls[0]?.[0] ?? ""))).toMatchObject({
        status: "published",
        publicationStatus: "published",
      });
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("does not claim a package was published when the server omits publication status", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "unknown-status-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "@scope/unknown-status-plugin",
          displayName: "Unknown Status Plugin",
          version: "1.0.0",
          files: ["dist", "openclaw.plugin.json"],
        },
        { id: "unknown.status.plugin" },
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
      });

      await cmdPublishPackage(makeOpts(workdir), "unknown-status-plugin", {
        owner: "@openclaw",
        sourceRepo: "openclaw/unknown-status-plugin",
        sourceCommit: "abc123",
      });

      expect(uiMocks.spinner.succeed).toHaveBeenCalledWith(
        "Update submitted for @scope/unknown-status-plugin@1.0.0; publication status was not reported.",
      );
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("preserves empty legacy categories and topic clearing with a deprecation notice", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "clear-topics-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "@scope/clear-topics-plugin",
          version: "1.0.0",
          files: ["dist", "openclaw.plugin.json"],
        },
        { id: "clear.topics.plugin" },
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
      });

      await cmdPublishPackage(makeOpts(workdir), "clear-topics-plugin", {
        sourceRepo: "openclaw/clear-topics-plugin",
        sourceCommit: "abc123",
        categories: "",
        topics: "",
      });

      expect(getPublishPayload()).toMatchObject({ categories: [], topics: [] });
      expect(mockWarn).toHaveBeenCalledWith(expect.stringContaining("openclaw.plugin.json"));
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it.each([undefined, "developer-tools", ""])(
    "keeps dry-run JSON parseable and warns only when legacy categories are supplied (%s)",
    async (categories) => {
      const workdir = await makeTmpWorkdir();
      try {
        await createCodePluginFixture(workdir, "category-plugin", "category-plugin");
        await cmdPublishPackage(makeOpts(workdir), "category-plugin", {
          sourceRepo: "openclaw/category-plugin",
          sourceCommit: "abc123",
          dryRun: true,
          json: true,
          categories,
          topics: "automation",
        });

        const stdout = mockWrite.mock.calls.map(([chunk]) => String(chunk)).join("");
        expect(() => JSON.parse(stdout)).not.toThrow();
        expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
        if (categories === undefined) {
          expect(mockWarn).not.toHaveBeenCalled();
        } else {
          expect(mockWarn).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining("Omit categories from the manifest to let ClawHub classify"),
          );
        }
      } finally {
        await rm(workdir, { recursive: true, force: true });
      }
    },
  );

  it("keeps the README H1 as a plugin display name fallback", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "clawhub-github-publish-clh4hR");
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "@scope/demo-plugin",
          version: "1.0.0",
          files: ["dist", "openclaw.plugin.json", "README.md"],
        },
        { id: "demo.plugin" },
      );
      await writeFile(
        join(folder, "README.md"),
        "---\nignored: true\n---\n\n# Honcho Memory Plugin for OpenClaw\n\nDetails.\n",
        "utf8",
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");

      await cmdPublishPackage(makeOpts(workdir), "clawhub-github-publish-clh4hR", {
        dryRun: true,
        json: true,
        sourceRepo: "openclaw/demo-plugin",
        sourceCommit: "abc123",
      });

      const output = String(mockWrite.mock.calls[0]?.[0] ?? "").trim();
      expect(JSON.parse(output)).toMatchObject({
        displayName: "Honcho Memory Plugin for OpenClaw",
      });
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("prefers the OpenClaw plugin manifest name over package.json displayName", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "demo-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "@scope/demo-plugin",
          displayName: "Package Display Name",
          version: "1.0.0",
          files: ["dist", "openclaw.plugin.json"],
        },
        { id: "demo.plugin", name: "Manifest Display Name" },
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");

      await cmdPublishPackage(makeOpts(workdir), "demo-plugin", {
        dryRun: true,
        json: true,
        sourceRepo: "openclaw/demo-plugin",
        sourceCommit: "abc123",
      });

      const output = String(mockWrite.mock.calls[0]?.[0] ?? "").trim();
      expect(JSON.parse(output)).toMatchObject({
        displayName: "Manifest Display Name",
      });
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("preserves literal trailing hashes in README H1 display name fallbacks", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "language-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "@scope/language-plugin",
          version: "1.0.0",
          files: ["dist", "openclaw.plugin.json", "README.md"],
        },
        { id: "language.plugin" },
      );
      await writeFile(join(folder, "README.md"), "# C#\n\nDetails.\n", "utf8");
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");

      await cmdPublishPackage(makeOpts(workdir), "language-plugin", {
        dryRun: true,
        json: true,
        sourceRepo: "openclaw/language-plugin",
        sourceCommit: "abc123",
      });

      const output = String(mockWrite.mock.calls[0]?.[0] ?? "").trim();
      expect(JSON.parse(output)).toMatchObject({
        displayName: "C#",
      });
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("resolves package publish dot paths from the caller cwd before the OpenClaw workdir", async () => {
    const workspace = await makeTmpWorkdir();
    const pluginRoot = await makeTmpWorkdir();
    const previousCwd = process.cwd();
    try {
      await mkdir(join(pluginRoot, "dist"), { recursive: true });
      await writeCodePluginMetadata(
        pluginRoot,
        {
          name: "@scope/cwd-plugin",
          displayName: "Cwd Plugin",
          version: "1.0.0",
          files: ["dist", "openclaw.plugin.json"],
        },
        { id: "cwd.plugin", configSchema: { type: "object" } },
      );
      await writeFile(join(pluginRoot, "dist", "index.js"), "export const demo = true;\n", "utf8");

      process.chdir(pluginRoot);

      await cmdPublishPackage(makeOpts(workspace), ".", {
        dryRun: true,
        sourceRepo: "openclaw/cwd-plugin",
        sourceCommit: "abc123",
      });

      const output = mockLog.mock.calls.map((call) => String(call[0])).join("\n");
      expect(output).toContain("Name:      @scope/cwd-plugin");
      expect(output).toContain("Files:     3");
    } finally {
      process.chdir(previousCwd);
      await rm(pluginRoot, { recursive: true, force: true });
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("publishes a ClawPack tarball without uploading extracted files", async () => {
    const workdir = await makeTmpWorkdir();
    const dateSpy = vi.spyOn(Date, "now").mockReturnValue(123_456_789);
    try {
      const packName = "demo-plugin-1.0.0.tgz";
      await writeFile(
        join(workdir, packName),
        npmPackFixture({
          "package/package.json": makeCodePluginPackageJson({
            name: "@scope/demo-plugin",
            displayName: "Demo Plugin",
            version: "1.0.0",
          }),
          "package/openclaw.plugin.json": JSON.stringify({ id: "demo.plugin" }),
          "package/dist/index.js": "export const demo = true;\n",
        }),
      );

      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
        publicationStatus: "published",
      });

      await cmdPublishPackage(makeOpts(workdir), packName, {
        sourceRepo: "openclaw/demo-plugin",
        sourceCommit: "abc123",
      });

      expect(getPublishPayload()).toEqual({
        name: "@scope/demo-plugin",
        displayName: "Demo Plugin",
        family: "code-plugin",
        version: "1.0.0",
        changelog: "",
        tags: ["latest"],
        source: {
          kind: "github",
          url: "https://github.com/openclaw/demo-plugin",
          repo: "openclaw/demo-plugin",
          ref: "abc123",
          commit: "abc123",
          path: ".",
          importedAt: 123_456_789,
        },
      });
      expect(getUploadedClawPackNames()).toEqual([packName]);
      expect(getUploadedFileNames()).toEqual([]);
      expect(uiMocks.spinner.succeed).toHaveBeenCalledWith(
        "OK. Published @scope/demo-plugin@1.0.0 (rel_1)",
      );
      dateSpy.mockRestore();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("revalidates authorization immediately before a single-attempt package POST", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const packName = "authorized-plugin-1.0.0.tgz";
      await writeFile(
        join(workdir, packName),
        npmPackFixture({
          "package/package.json": makeCodePluginPackageJson({
            name: "@scope/authorized-plugin",
            displayName: "Authorized Plugin",
            version: "1.0.0",
          }),
          "package/openclaw.plugin.json": JSON.stringify({ id: "authorized.plugin" }),
          "package/dist/index.js": "export const demo = true;\n",
        }),
      );
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
        publicationStatus: "published",
      });
      const revalidateTrustedTooling = vi.fn<() => Promise<void>>().mockResolvedValue();

      await cmdPublishPackage(
        makeOpts(workdir),
        packName,
        {
          sourceRepo: "openclaw/authorized-plugin",
          sourceCommit: "abc123",
        },
        { revalidateTrustedTooling },
      );

      expect(revalidateTrustedTooling).toHaveBeenCalledTimes(1);
      expect(httpMocks.apiRequestForm).toHaveBeenCalledWith(
        "https://clawhub.ai",
        expect.objectContaining({
          path: "/api/v1/packages",
          retryCount: 0,
          timeoutMs: 5 * 60_000,
        }),
        expect.anything(),
      );
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("stages ClawPack tarballs over the multipart publish budget", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const packName = "oversized-plugin-1.0.0.tgz";
      const packBytes = npmPackFixture({
        "package/package.json": makeCodePluginPackageJson({
          name: "@scope/oversized-plugin",
          displayName: "Oversized Plugin",
          version: "1.0.0",
        }),
        "package/openclaw.plugin.json": JSON.stringify({ id: "oversized.plugin" }),
        "package/dist/index.js": "export const demo = true;\n",
        "package/dist/model.bin": randomBytes(5 * 1024 * 1024),
      });
      // Above the Vercel function payload cap that fronts clawhub.ai, but well inside
      // the former 18 MiB inline budget that let such publishes fail with 413.
      expect(packBytes.byteLength).toBeGreaterThan(VERCEL_FUNCTION_PAYLOAD_CAP_BYTES);
      expect(packBytes.byteLength).toBeLessThan(18 * 1024 * 1024);
      await writeFile(join(workdir, packName), packBytes);
      httpMocks.apiRequest.mockResolvedValueOnce({
        uploadUrl: "https://upload.local",
        uploadTicket: "uploadTickets:clawpack",
      });
      httpMocks.uploadBinary.mockResolvedValueOnce({ storageId: "storage:clawpack" });
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
      });

      await cmdPublishPackage(makeOpts(workdir), packName, {
        sourceRepo: "openclaw/oversized-plugin",
        sourceCommit: "abc123",
      });

      expect(httpMocks.apiRequest).toHaveBeenCalledWith(
        "https://clawhub.ai",
        {
          method: "POST",
          path: "/api/cli/upload-url",
          token: "tkn",
        },
        expect.anything(),
      );
      expect(httpMocks.uploadBinary).toHaveBeenCalledWith(
        {
          url: "https://upload.local",
          bytes: expect.any(Uint8Array),
          contentType: "application/octet-stream",
          retryCount: 5,
        },
        expect.anything(),
      );
      expect(getPublishForm().get("clawpack")).toBe("storage:clawpack");
      expect(getPublishForm().get("clawpackUploadTicket")).toBe("uploadTickets:clawpack");
      expect(getPublishPayload()).not.toHaveProperty("artifact");
      expect(getPublishPayload()).not.toHaveProperty("files");
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("stops after staged upload when parent authorization is cancelled before publish", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const packName = "cancelled-parent-plugin-1.0.0.tgz";
      const packBytes = npmPackFixture({
        "package/package.json": makeCodePluginPackageJson({
          name: "@scope/cancelled-parent-plugin",
          displayName: "Cancelled Parent Plugin",
          version: "1.0.0",
        }),
        "package/openclaw.plugin.json": JSON.stringify({ id: "cancelled.parent.plugin" }),
        "package/dist/index.js": "export const demo = true;\n",
        "package/dist/model.bin": randomBytes(24 * 1024 * 1024),
      });
      await writeFile(join(workdir, packName), packBytes);
      httpMocks.apiRequest.mockResolvedValueOnce({
        uploadUrl: "https://upload.local",
        uploadTicket: "uploadTickets:clawpack",
      });
      httpMocks.uploadBinary.mockResolvedValueOnce({ storageId: "storage:clawpack" });
      const revalidateTrustedTooling = vi
        .fn<() => Promise<void>>()
        .mockResolvedValueOnce()
        .mockResolvedValueOnce()
        .mockRejectedValueOnce(new Error("release parent was cancelled"));

      await expect(
        cmdPublishPackage(
          makeOpts(workdir),
          packName,
          {
            sourceRepo: "openclaw/cancelled-parent-plugin",
            sourceCommit: "abc123",
          },
          { revalidateTrustedTooling },
        ),
      ).rejects.toThrow("release parent was cancelled");

      expect(revalidateTrustedTooling).toHaveBeenCalledTimes(3);
      expect(httpMocks.apiRequest).toHaveBeenCalledWith(
        "https://clawhub.ai",
        expect.objectContaining({ retryCount: 0 }),
        expect.anything(),
      );
      expect(httpMocks.uploadBinary).toHaveBeenCalledWith(
        expect.objectContaining({ retryCount: 0 }),
        expect.anything(),
      );
      expect(httpMocks.uploadBinary).toHaveBeenCalledTimes(1);
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("packs a plugin folder through npm pack and validates the ClawPack", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "demo-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await mkdir(join(workdir, "packs"), { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "@scope/demo-plugin",
          displayName: "Demo Plugin",
          version: "1.0.0",
          description: "Demo plugin",
        },
        { id: "demo.plugin" },
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");

      await cmdPackPackage(makeOpts(workdir), "demo-plugin", {
        packDestination: "packs",
      });

      const packPath = join(workdir, "packs", "scope-demo-plugin-1.0.0.tgz");
      const parsed = parseClawPack(new Uint8Array(await readFile(packPath)));
      expect(parsed.packageName).toBe("@scope/demo-plugin");
      expect(parsed.packageVersion).toBe("1.0.0");
      expect(parsed.entries.map((entry) => entry.path)).toContain("openclaw.plugin.json");
      expect(mockLog).toHaveBeenCalledWith(`Path: ${packPath}`);
      expect(uiMocks.spinner.succeed).toHaveBeenCalledWith(
        `Packed @scope/demo-plugin@1.0.0 -> ${packPath}`,
      );
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it.each(["ENOENT", "EACCES"])("preserves thrown npm packing errors (%s)", async (code) => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "demo-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await mkdir(join(workdir, "packs"), { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "@scope/demo-plugin",
          displayName: "Demo Plugin",
          version: "1.0.0",
        },
        { id: "demo.plugin" },
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");

      const spawnError = Object.assign(new Error(`spawnSync npm ${code}`), { code });
      vi.mocked(spawnSync).mockImplementationOnce(() => ({
        error: spawnError,
        status: null,
        stdout: "",
        stderr: "",
        output: [],
        pid: 0,
        signal: null,
      }));

      const packed = cmdPackPackage(makeOpts(workdir), "demo-plugin", { packDestination: "packs" });
      if (code === "ENOENT") {
        await expect(packed).rejects.toMatchObject({
          message: expect.stringContaining("npm was not found on PATH"),
          cause: spawnError,
        });
      } else {
        await expect(packed).rejects.toBe(spawnError);
      }
      expect(uiMocks.fail).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("spawns the installed npm with literal arguments and no shell", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "a & b");
      await mkdir(join(folder, "dist"), { recursive: true });
      await mkdir(join(workdir, "packs"), { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "@scope/demo-plugin",
          displayName: "Demo Plugin",
          version: "1.0.0",
        },
        { id: "demo.plugin" },
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");

      vi.mocked(spawnSync).mockClear();
      vi.mocked(spawnSync).mockImplementationOnce(() => ({
        status: 1,
        stdout: "",
        stderr: "pack failed",
        output: [],
        pid: 0,
        signal: null,
      }));

      await expect(
        cmdPackPackage(makeOpts(workdir), "a & b", { packDestination: "packs" }),
      ).rejects.toThrow(/pack failed/);

      const call = vi.mocked(spawnSync).mock.calls.at(-1);
      expect(call).toBeTruthy();
      const [command, args, spawnOptions] = call ?? [];
      expect(spawnOptions).toMatchObject({ shell: false, cwd: workdir });
      expect(args).toContain(folder);
      expect(args).toContain("--ignore-scripts");
      expect(String(command)).not.toMatch(/cmd\.exe$/i);
      expect(String(command)).not.toMatch(/npm\.cmd/i);
      if (process.platform === "win32") {
        expect(`${command} ${(args ?? []).join(" ")}`).toMatch(/npm-cli\.js|npm\.exe/i);
      } else {
        expect(command).toBe("npm");
        expect(args?.[0]).toBe("pack");
      }
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  describe("Windows npm launcher lookup", () => {
    const npmCliSegments = ["node_modules", "npm", "bin", "npm-cli.js"];

    async function touch(path: string) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "", "utf8");
    }

    async function makeLauncherFixture() {
      // The CLI's own directory and the pack workdir differ whenever --workdir,
      // CLAWHUB_WORKDIR, or the default workspace fallback is in play.
      const cliCwd = await makeTmpWorkdir();
      const workdir = await makeTmpWorkdir();
      const folder = join(workdir, "demo-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await mkdir(join(workdir, "packs"), { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "@scope/demo-plugin",
          displayName: "Demo Plugin",
          version: "1.0.0",
        },
        { id: "demo.plugin" },
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");
      return { cliCwd, workdir };
    }

    // Runs the pack command as Windows would see it: PATH set to `path`, the
    // CLI process in `cliCwd`, and npm (mocked) started in `workdir`.
    async function packWithWindowsLookup(options: {
      cliCwd: string;
      workdir: string;
      path: string;
    }) {
      const platform = Object.getOwnPropertyDescriptor(process, "platform");
      if (!platform) throw new Error("process.platform is not an own property");
      const previousCwd = process.cwd();
      const previousPath = process.env.PATH;
      vi.mocked(spawnSync).mockClear();
      vi.mocked(spawnSync).mockImplementation(() => ({
        status: 1,
        stdout: "",
        stderr: "pack failed",
        output: [],
        pid: 0,
        signal: null,
      }));
      Object.defineProperty(process, "platform", { ...platform, value: "win32" });
      process.env.PATH = options.path;
      process.chdir(options.cliCwd);
      try {
        const error = await cmdPackPackage(makeOpts(options.workdir), "demo-plugin", {
          packDestination: "packs",
        }).then(
          () => null,
          (thrown: unknown) => thrown,
        );
        return { error, calls: [...vi.mocked(spawnSync).mock.calls] };
      } finally {
        process.chdir(previousCwd);
        if (previousPath === undefined) delete process.env.PATH;
        else process.env.PATH = previousPath;
        Object.defineProperty(process, "platform", platform);
        vi.mocked(spawnSync).mockReset();
      }
    }

    async function removeFixture(fixture: { cliCwd: string; workdir: string }) {
      await rm(fixture.cliCwd, { recursive: true, force: true });
      await rm(fixture.workdir, { recursive: true, force: true });
    }

    it("spawns the same absolute launcher it checked for a relative PATH entry", async () => {
      const fixture = await makeLauncherFixture();
      try {
        const { cliCwd, workdir } = fixture;
        // The same relative entry names a launcher in both directories.
        await touch(join(cliCwd, "tools", ...npmCliSegments));
        await touch(join(workdir, "tools", ...npmCliSegments));
        await touch(join(workdir, "tools", "node.exe"));

        const { error, calls } = await packWithWindowsLookup({ cliCwd, workdir, path: "tools" });

        expect(error).toMatchObject({ message: expect.stringContaining("pack failed") });
        expect(calls).toHaveLength(1);
        const [command, args, spawnOptions] = calls[0] ?? [];
        expect(spawnOptions).toMatchObject({ shell: false, cwd: workdir });
        expect(args?.[0]).toBe(join(workdir, "tools", ...npmCliSegments));
        expect(args?.[1]).toBe("pack");
        expect(command).toBe(join(workdir, "tools", "node.exe"));
      } finally {
        await removeFixture(fixture);
      }
    });

    it("finds a relative PATH npm.exe that exists only under the pack workdir", async () => {
      const fixture = await makeLauncherFixture();
      try {
        const { cliCwd, workdir } = fixture;
        await touch(join(workdir, "tools", "npm.exe"));

        const { error, calls } = await packWithWindowsLookup({
          cliCwd,
          workdir,
          path: `.${sep}tools`,
        });

        expect(error).toMatchObject({ message: expect.stringContaining("pack failed") });
        expect(calls).toHaveLength(1);
        const [command, args, spawnOptions] = calls[0] ?? [];
        expect(spawnOptions).toMatchObject({ shell: false, cwd: workdir });
        expect(command).toBe(join(workdir, "tools", "npm.exe"));
        expect(args?.[0]).toBe("pack");
      } finally {
        await removeFixture(fixture);
      }
    });

    it.each([
      ["an empty entry", () => ""],
      ["a dot", () => "."],
      ["a dot with a separator", () => `.${sep}`],
      ["a path that climbs back to the workdir", () => `tools${sep}..`],
      ["the absolute workdir", (workdir: string) => workdir],
      ["the absolute workdir with a trailing separator", (workdir: string) => `${workdir}${sep}`],
    ])("never runs a launcher from the pack workdir (PATH is %s)", async (_label, pathFor) => {
      const fixture = await makeLauncherFixture();
      try {
        const { cliCwd, workdir } = fixture;
        // A launcher sits in the CLI's directory and a planted one in the workdir.
        for (const dir of [cliCwd, workdir]) {
          await touch(join(dir, ...npmCliSegments));
          await touch(join(dir, "npm.exe"));
        }

        const { error, calls } = await packWithWindowsLookup({
          cliCwd,
          workdir,
          path: pathFor(workdir),
        });

        expect(calls).toEqual([]);
        expect(error).toMatchObject({
          message: expect.stringContaining("npm was not found on PATH"),
        });
      } finally {
        await removeFixture(fixture);
      }
    });

    it("skips the pack workdir and uses the next absolute PATH launcher", async () => {
      const fixture = await makeLauncherFixture();
      const installDir = await makeTmpWorkdir();
      try {
        const { cliCwd, workdir } = fixture;
        await touch(join(workdir, ...npmCliSegments));
        await touch(join(installDir, ...npmCliSegments));

        const { error, calls } = await packWithWindowsLookup({
          cliCwd,
          workdir,
          path: [`.${sep}`, installDir].join(delimiter),
        });

        expect(error).toMatchObject({ message: expect.stringContaining("pack failed") });
        expect(calls).toHaveLength(1);
        const [command, args] = calls[0] ?? [];
        expect(command).toBe(process.execPath);
        expect(args?.[0]).toBe(join(installDir, ...npmCliSegments));
      } finally {
        await removeFixture(fixture);
        await rm(installDir, { recursive: true, force: true });
      }
    });
  });

  it("packs local ClawPacks over the multipart publish upload budget", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "demo-heavy-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await mkdir(join(workdir, "packs"), { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "demo-heavy-plugin",
          displayName: "Demo Heavy Plugin",
          version: "1.0.0",
        },
        { id: "demo.heavy.plugin" },
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");
      await writeFile(join(folder, "dist", "model.bin"), randomBytes(24 * 1024 * 1024));

      await cmdPackPackage(makeOpts(workdir), "demo-heavy-plugin", {
        packDestination: "packs",
      });

      const packPath = join(workdir, "packs", "demo-heavy-plugin-1.0.0.tgz");
      const packed = await readFile(packPath);
      expect(packed.byteLength).toBeGreaterThan(MAX_PACKAGE_MULTIPART_BYTES);
      expect(parseClawPack(new Uint8Array(packed)).packageName).toBe("demo-heavy-plugin");
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("cleans generated ClawPack temp dirs after staged publish failure", async () => {
    const workdir = await makeTmpWorkdir();
    const beforeTempDirs = await listClawPackTempDirs();
    try {
      const folder = join(workdir, "demo-heavy-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "demo-heavy-plugin",
          displayName: "Demo Heavy Plugin",
          version: "1.0.0",
          repository: "https://github.com/openclaw/demo-heavy-plugin.git",
        },
        { id: "demo.heavy.plugin" },
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");
      await writeFile(join(folder, "dist", "model.bin"), randomBytes(24 * 1024 * 1024));
      httpMocks.apiRequest.mockResolvedValueOnce({
        uploadUrl: "https://upload.local",
        uploadTicket: "uploadTickets:clawpack",
      });
      httpMocks.uploadBinary.mockResolvedValueOnce({ storageId: "storage:clawpack" });
      httpMocks.apiRequestForm.mockRejectedValueOnce(new Error("Registry rejected upload"));

      await expect(
        cmdPublishPackage(makeOpts(workdir), "demo-heavy-plugin", {
          sourceRepo: "openclaw/demo-heavy-plugin",
          sourceCommit: "abc123",
        }),
      ).rejects.toThrow("Registry rejected upload");
      expect(getPublishForm().get("clawpack")).toBe("storage:clawpack");
      expect(getPublishForm().get("clawpackUploadTicket")).toBe("uploadTickets:clawpack");

      const afterTempDirs = await listClawPackTempDirs();
      expect([...afterTempDirs].filter((name) => !beforeTempDirs.has(name))).toEqual([]);
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("rejects a code plugin ClawPack with TypeScript entries and no compiled runtime", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const packName = "demo-plugin-1.0.0.tgz";
      await writeFile(
        join(workdir, packName),
        npmPackFixture({
          "package/package.json": makeCodePluginPackageJson({
            name: "@scope/demo-plugin",
            displayName: "Demo Plugin",
            version: "1.0.0",
            openclaw: {
              extensions: ["./index.ts"],
              compat: {
                pluginApi: ">=2026.3.24-beta.2",
              },
              build: {
                openclawVersion: "2026.3.24-beta.2",
              },
            },
          }),
          "package/openclaw.plugin.json": JSON.stringify({ id: "demo.plugin" }),
          "package/index.ts": "export const demo = true;\n",
        }),
      );

      await expect(
        cmdPublishPackage(makeOpts(workdir), packName, {
          sourceRepo: "openclaw/demo-plugin",
          sourceCommit: "abc123",
        }),
      ).rejects.toThrow(
        "@scope/demo-plugin requires compiled runtime output for TypeScript entry ./index.ts",
      );
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("explains missing declared runtime extension files", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const packName = "demo-plugin-1.0.0.tgz";
      await writeFile(
        join(workdir, packName),
        npmPackFixture({
          "package/package.json": makeCodePluginPackageJson({
            name: "@scope/demo-plugin",
            displayName: "Demo Plugin",
            version: "1.0.0",
            openclaw: {
              extensions: ["./index.ts"],
              runtimeExtensions: ["./dist/index.js"],
              compat: {
                pluginApi: ">=2026.3.24-beta.2",
              },
              build: {
                openclawVersion: "2026.3.24-beta.2",
              },
            },
          }),
          "package/openclaw.plugin.json": JSON.stringify({ id: "demo.plugin" }),
          "package/index.ts": "export const demo = true;\n",
        }),
      );

      await expect(
        cmdPublishPackage(makeOpts(workdir), packName, {
          sourceRepo: "openclaw/demo-plugin",
          sourceCommit: "abc123",
          sourceRef: "refs/tags/v1.0.0",
        }),
      ).rejects.toThrow(
        "@scope/demo-plugin declares openclaw.runtimeExtensions entry ./dist/index.js, but that file is missing from the package. Build first and publish a local folder or .tgz, or include the runtime file in the GitHub ref.",
      );
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("rejects a code plugin ClawPack tarball without openclaw.plugin.json", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const packName = "demo-plugin-1.0.0.tgz";
      await writeFile(
        join(workdir, packName),
        npmPackFixture({
          "package/package.json": makeCodePluginPackageJson({
            name: "demo-plugin",
            displayName: "Demo Plugin",
            version: "1.0.0",
          }),
          "package/dist/index.js": "export const demo = true;\n",
        }),
      );

      await expect(
        cmdPublishPackage(makeOpts(workdir), packName, {
          family: "code-plugin",
          sourceRepo: "openclaw/demo-plugin",
          sourceCommit: "abc123",
        }),
      ).rejects.toThrow("openclaw.plugin.json is required");
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("publishes a Template tarball without a plugin manifest", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const packName = "demo-claw-1.0.0.tgz";
      await writeFile(
        join(workdir, packName),
        npmPackFixture({
          "package/package.json": JSON.stringify({
            name: "demo-claw",
            version: "1.0.0",
            openclaw: { template: "CLAW.md" },
          }),
          "package/CLAW.md":
            "---\nschemaVersion: 1\nagent:\n  id: demo-claw\n---\n# Demo Template\n",
        }),
      );
      const packBytes = new Uint8Array(await readFile(join(workdir, packName)));
      const artifactSha256 = artifactIdentity(packBytes).sha256;
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_claw",
        releaseId: "rel_claw",
        artifactSha256,
      });

      await cmdPublishPackage(makeOpts(workdir), packName, { categories: "automation" });

      expect(getPublishPayload()).toMatchObject({
        name: "demo-claw",
        family: "template",
        version: "1.0.0",
        expectedArtifactSha256: artifactSha256,
        categories: ["automation"],
        displayName: "Demo Claw",
      });
      expect(mockWarn).not.toHaveBeenCalled();
      const uploaded = getPublishForm().get("clawpack");
      expect(uploaded).toBeInstanceOf(File);
      const parsed = parseClawPack(new Uint8Array(await (uploaded as File).arrayBuffer()));
      expect(parsed.entries.map((entry) => entry.path)).toContain("CLAW.md");
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("uses the Template agent name as the display name before the tarball filename", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const packName = "cooking-companion-0.2.0.tgz";
      await writeFile(
        join(workdir, packName),
        npmPackFixture({
          "package/package.json": JSON.stringify({
            name: "cooking-companion",
            version: "0.2.0",
            openclaw: { template: "CLAW.md" },
          }),
          "package/CLAW.md":
            "---\nschemaVersion: 1\nagent:\n  id: cooking-companion\n  name: Cooking Companion\n---\n# Cooking Companion\n",
        }),
      );
      const packBytes = new Uint8Array(await readFile(join(workdir, packName)));
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_claw",
        releaseId: "rel_claw",
        artifactSha256: artifactIdentity(packBytes).sha256,
      });

      await cmdPublishPackage(makeOpts(workdir), packName);

      expect(getPublishPayload()).toMatchObject({
        name: "cooking-companion",
        family: "template",
        displayName: "Cooking Companion",
      });
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it.each([
    {
      label: "explicit CLI name",
      displayName: "CLI Display",
      packageDisplayName: "Package Display",
      agentName: "Template Agent",
      expected: "CLI Display",
    },
    {
      label: "explicit package name",
      displayName: undefined,
      packageDisplayName: "Package Display",
      agentName: "Template Agent",
      expected: "Package Display",
    },
    {
      label: "CLAW.md agent name",
      displayName: undefined,
      packageDisplayName: undefined,
      agentName: "Template Agent",
      expected: "Template Agent",
    },
    {
      label: "cleaned filename without an agent name",
      displayName: undefined,
      packageDisplayName: undefined,
      agentName: undefined,
      expected: "Demo Claw",
    },
  ])("ignores Template README headings in favor of $label", async (testCase) => {
    const workdir = await makeTmpWorkdir();
    try {
      const packName = "demo-claw-1.0.0.tgz";
      await writeFile(
        join(workdir, packName),
        npmPackFixture({
          "package/package.json": JSON.stringify({
            name: "demo-claw",
            version: "1.0.0",
            displayName: testCase.packageDisplayName,
            openclaw: { template: "CLAW.md" },
          }),
          "package/CLAW.md": [
            "---",
            "schemaVersion: 1",
            "agent:",
            "  id: demo-claw",
            ...(testCase.agentName ? [`  name: ${testCase.agentName}`] : []),
            "---",
          ].join("\n"),
          "package/README.md": "# Unrelated README Heading\n",
        }),
      );

      await cmdPublishPackage(makeOpts(workdir), packName, {
        dryRun: true,
        json: true,
        displayName: testCase.displayName,
      });

      const output = JSON.parse(String(mockWrite.mock.calls[0]?.[0] ?? ""));
      expect(output).toMatchObject({ displayName: testCase.expected });
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("preserves version-looking package-name text in an archive fallback", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const packName = "http-1.0.0-helper-2.0.0.tgz";
      await writeFile(
        join(workdir, packName),
        npmPackFixture({
          "package/package.json": JSON.stringify({
            name: "http-1.0.0-helper",
            version: "2.0.0",
            openclaw: { template: "CLAW.md" },
          }),
          "package/CLAW.md": "---\nschemaVersion: 1\nagent:\n  id: http-helper\n---\n# Template\n",
        }),
      );

      await cmdPublishPackage(makeOpts(workdir), packName, { dryRun: true, json: true });

      const output = JSON.parse(String(mockWrite.mock.calls[0]?.[0] ?? ""));
      expect(output).toMatchObject({ displayName: "Http 1.0.0 Helper", version: "2.0.0" });
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it.each(["demo-plugin-2.0.0", "http-1.0.0-helper"])(
    "preserves the ordinary folder fallback for %s",
    async (folderName) => {
      const workdir = await makeTmpWorkdir();
      try {
        const folder = join(workdir, folderName);
        await mkdir(join(folder, "dist"), { recursive: true });
        await writeCodePluginMetadata(
          folder,
          { name: "demo-plugin", version: "2.0.0" },
          { id: "demo.plugin" },
        );
        await writeDeclaredDistEntry(folder);

        await cmdPublishPackage(makeOpts(workdir), folderName, {
          dryRun: true,
          json: true,
          sourceRepo: "openclaw/demo-plugin",
          sourceCommit: "abc123",
        });

        const output = JSON.parse(String(mockWrite.mock.calls[0]?.[0] ?? ""));
        expect(output).toMatchObject({
          displayName:
            folderName === "demo-plugin-2.0.0" ? "Demo Plugin 2.0.0" : "Http 1.0.0 Helper",
        });
        expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
      } finally {
        await rm(workdir, { recursive: true, force: true });
      }
    },
  );

  it("prefers an explicit display name over the Template agent name", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const packName = "demo-claw-1.0.0.tgz";
      await writeFile(
        join(workdir, packName),
        npmPackFixture({
          "package/package.json": JSON.stringify({
            name: "demo-claw",
            displayName: "Demo Claw Deluxe",
            version: "1.0.0",
            openclaw: { template: "CLAW.md" },
          }),
          "package/CLAW.md":
            "---\nschemaVersion: 1\nagent:\n  id: demo-claw\n  name: Demo Agent\n---\n# Demo Template\n",
        }),
      );
      const packBytes = new Uint8Array(await readFile(join(workdir, packName)));
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_claw",
        releaseId: "rel_claw",
        artifactSha256: artifactIdentity(packBytes).sha256,
      });

      await cmdPublishPackage(makeOpts(workdir), packName);

      expect(getPublishPayload()).toMatchObject({ displayName: "Demo Claw Deluxe" });
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("rejects a legacy-only profile for a first Template publish before upload", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const packName = "demo-claw-1.0.0.tgz";
      await writeFile(
        join(workdir, packName),
        npmPackFixture({
          "package/package.json": JSON.stringify({
            name: "demo-claw",
            version: "1.0.0",
            openclaw: { template: "CLAW.md" },
          }),
          "package/CLAW.md":
            "---\nschemaVersion: 1\nagent:\n  id: demo-claw\n---\n# Demo Template\n",
          "package/profiles/openclaw.yml":
            "schemaVersion: 1\nagent:\n  tools:\n    profile: future-profile\n",
        }),
      );

      await expect(cmdPublishPackage(makeOpts(workdir), packName)).rejects.toThrow(
        "profiles/openclaw.yml: Template profiles are no longer supported.",
      );
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("rejects retired profiles even for an existing Template package", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const packName = "demo-claw-1.0.1.tgz";
      await writeFile(
        join(workdir, packName),
        npmPackFixture({
          "package/package.json": JSON.stringify({
            name: "demo-claw",
            version: "1.0.1",
            openclaw: { template: "CLAW.md" },
          }),
          "package/CLAW.md":
            "---\nschemaVersion: 1\nagent:\n  id: demo-claw\n---\n# Demo Template\n",
          "package/profiles/openclaw.yml":
            "schemaVersion: 1\nagent:\n  tools:\n    profile: future-profile\n",
        }),
      );
      await expect(cmdPublishPackage(makeOpts(workdir), packName)).rejects.toThrow(
        "Template profiles are no longer supported",
      );
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("fails closed when ClawHub does not confirm the submitted Template digest", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const packName = "demo-claw-1.0.0.tgz";
      await writeFile(
        join(workdir, packName),
        npmPackFixture({
          "package/package.json": JSON.stringify({
            name: "demo-claw",
            version: "1.0.0",
            openclaw: { template: "CLAW.md" },
          }),
          "package/CLAW.md":
            "---\nschemaVersion: 1\nagent:\n  id: demo-claw\n---\n# Demo Template\n",
        }),
      );
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_claw",
        releaseId: "rel_claw",
        artifactSha256: "0".repeat(64),
      });

      await expect(cmdPublishPackage(makeOpts(workdir), packName)).rejects.toThrow(
        "ClawHub artifact SHA-256 mismatch",
      );
      expect(httpMocks.apiRequestForm).toHaveBeenCalledTimes(1);
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("fails closed when a finalized Template publish reports a different digest", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const packName = "demo-claw-1.0.0.tgz";
      const pack = npmPackFixture({
        "package/package.json": JSON.stringify({
          name: "demo-claw",
          version: "1.0.0",
          openclaw: { template: "CLAW.md" },
        }),
        "package/CLAW.md": "---\nschemaVersion: 1\nagent:\n  id: demo-claw\n---\n# Demo Template\n",
      });
      await writeFile(join(workdir, packName), pack);
      const artifactSha256 = artifactIdentity(pack).sha256;
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_claw",
        releaseId: "rel_pending",
        publicationStatus: "pending",
        attemptId: "attempt_1",
        artifactSha256,
      });
      httpMocks.apiRequest.mockResolvedValueOnce({
        attemptId: "attempt_1",
        packageId: "pkg_claw",
        releaseId: "rel_published",
        name: "demo-claw",
        version: "1.0.0",
        status: "finalized",
        publicationStatus: "published",
        terminal: true,
        checks: makePublishAttemptChecks(),
        artifactSha256: "0".repeat(64),
      });

      await expect(cmdPublishPackage(makeOpts(workdir), packName, { wait: true })).rejects.toThrow(
        "ClawHub artifact SHA-256 mismatch",
      );
      expect(httpMocks.apiRequest).toHaveBeenCalledTimes(1);
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("uses distinct scoped tokens for an oversized GitHub Actions publish", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      process.env.ACTIONS_ID_TOKEN_REQUEST_URL = "https://token.actions.githubusercontent.com/oidc";
      process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = "gh-request-token";
      process.env.TRUSTED_TOOLING_IDENTITY_JSON = '{"version":2,"test":"identity"}';
      const fetchMock = vi.fn().mockImplementation(
        async () =>
          new Response(JSON.stringify({ value: "github-oidc-jwt" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const folder = join(workdir, "demo-plugin");
      await mkdir(folder, { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "@scope/demo-plugin",
          displayName: "Demo Plugin",
          version: "1.0.0",
        },
        { id: "demo.plugin" },
      );
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");
      await writeFile(join(folder, "dist", "model.bin"), randomBytes(24 * 1024 * 1024));

      httpMocks.apiRequest.mockImplementation(
        async (_registry: string, request: { path?: string; body?: { scope?: string } }) => {
          if (request.path === "/api/cli/upload-url") {
            return {
              uploadUrl: "https://upload.local",
              uploadTicket: "packagePublishUploadTickets:1",
            };
          }
          if (request.path === "/api/v1/publish/token/mint") {
            return {
              token: request.body?.scope === "publish" ? "clh_short_publish" : "clh_short_upload",
              expiresAt: 1_234_567_890,
            };
          }
          throw new Error(`Unexpected API request: ${request.path}`);
        },
      );
      httpMocks.uploadBinary.mockResolvedValueOnce({ storageId: "storage:clawpack" });
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
      });

      await cmdPublishPackage(
        makeOpts(workdir),
        "demo-plugin",
        {
          sourceRepo: "openclaw/demo-plugin",
          sourceCommit: "abc123",
        },
        { revalidateTrustedTooling: vi.fn() },
      );

      expect(authTokenMocks.requireAuthToken).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledWith(
        new URL("https://token.actions.githubusercontent.com/oidc?audience=clawhub"),
        expect.objectContaining({
          method: "GET",
          headers: expect.objectContaining({
            Authorization: "Bearer gh-request-token",
          }),
        }),
      );
      expect(httpMocks.apiRequest).toHaveBeenNthCalledWith(
        1,
        "https://clawhub.ai",
        expect.objectContaining({
          method: "POST",
          path: "/api/v1/publish/token/mint",
          body: expect.objectContaining({
            packageName: "@scope/demo-plugin",
            version: "1.0.0",
            githubOidcToken: "github-oidc-jwt",
            scope: "upload",
            inventoryDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
            trustedToolingIdentityJson: '{"version":2,"test":"identity"}',
          }),
        }),
        expect.anything(),
      );
      expect(httpMocks.apiRequest).toHaveBeenNthCalledWith(
        3,
        "https://clawhub.ai",
        expect.objectContaining({
          method: "POST",
          path: "/api/v1/publish/token/mint",
          body: expect.objectContaining({
            packageName: "@scope/demo-plugin",
            version: "1.0.0",
            githubOidcToken: "github-oidc-jwt",
            scope: "publish",
            inventoryDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
            trustedToolingIdentityJson: '{"version":2,"test":"identity"}',
          }),
        }),
        expect.anything(),
      );
      expect(httpMocks.apiRequest).toHaveBeenNthCalledWith(
        2,
        "https://clawhub.ai",
        expect.objectContaining({
          method: "POST",
          path: "/api/cli/upload-url",
          token: "clh_short_upload",
          retryCount: 0,
        }),
        expect.anything(),
      );
      expect(httpMocks.uploadBinary).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "https://upload.local",
          retryCount: 0,
        }),
        expect.anything(),
      );
      const publishArgs = httpMocks.apiRequestForm.mock.calls[0]?.[1] as
        | { token?: string }
        | undefined;
      expect(publishArgs?.token).toBe("clh_short_publish");
      expect(getPublishForm().get("clawpack")).toBe("storage:clawpack");
      expect(getPublishForm().get("clawpackUploadTicket")).toBe("packagePublishUploadTickets:1");
    } finally {
      delete process.env.TRUSTED_TOOLING_IDENTITY_JSON;
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("uses normal token auth for manual override publishes", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      process.env.ACTIONS_ID_TOKEN_REQUEST_URL = "https://token.actions.githubusercontent.com/oidc";
      process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = "gh-request-token";
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      const folder = join(workdir, "demo-plugin");
      await mkdir(folder, { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "demo-plugin",
          displayName: "Demo Plugin",
          version: "1.0.0",
        },
        { id: "demo.plugin" },
      );
      await writeDeclaredDistEntry(folder);

      authTokenMocks.requireAuthToken.mockResolvedValueOnce("manual-token");
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
      });

      await cmdPublishPackage(makeOpts(workdir), "demo-plugin", {
        manualOverrideReason: "break glass",
        sourceRepo: "openclaw/demo-plugin",
        sourceCommit: "abc123",
      });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(httpMocks.apiRequest).not.toHaveBeenCalled();
      const publishArgs = httpMocks.apiRequestForm.mock.calls[0]?.[1] as
        | { token?: string; form?: FormData }
        | undefined;
      expect(publishArgs?.token).toBe("manual-token");
      const payloadEntry = publishArgs?.form?.get("payload");
      if (typeof payloadEntry !== "string") {
        throw new Error("Missing publish payload");
      }
      expect(JSON.parse(payloadEntry)).toMatchObject({
        manualOverrideReason: "break glass",
      });
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it.each([
    {
      failure: "trusted minting is unavailable",
      oidcFailure: false,
      mintError: Object.assign(new Error("Trusted publisher config is not set"), { status: 403 }),
    },
    {
      failure: "trusted minting returns a 400",
      oidcFailure: false,
      mintError: Object.assign(new Error("Trusted publishing requires workflow_dispatch"), {
        status: 400,
      }),
    },
    {
      failure: "requesting the GitHub OIDC token fails",
      oidcFailure: true,
      mintError: undefined,
    },
  ])("falls back to a normal auth token when $failure", async ({ oidcFailure, mintError }) => {
    const workdir = await makeTmpWorkdir();
    try {
      process.env.ACTIONS_ID_TOKEN_REQUEST_URL = "https://token.actions.githubusercontent.com/oidc";
      process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = "gh-request-token";
      const fetchMock = vi.fn().mockResolvedValue(
        oidcFailure
          ? new Response("oidc unavailable", {
              status: 500,
              statusText: "Internal Server Error",
            })
          : new Response(JSON.stringify({ value: "github-oidc-jwt" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const folder = join(workdir, "demo-plugin");
      await mkdir(folder, { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "@scope/demo-plugin",
          displayName: "Demo Plugin",
          version: "1.0.0",
        },
        { id: "demo.plugin" },
      );
      await writeDeclaredDistEntry(folder);

      authTokenMocks.getOptionalAuthToken.mockResolvedValueOnce("fallback-token");
      if (mintError) {
        httpMocks.apiRequest.mockRejectedValueOnce(mintError);
      }
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
      });

      await cmdPublishPackage(makeOpts(workdir), "demo-plugin", {
        sourceRepo: "openclaw/demo-plugin",
        sourceCommit: "abc123",
      });

      const publishArgs = httpMocks.apiRequestForm.mock.calls[0]?.[1] as
        | { token?: string }
        | undefined;
      expect(publishArgs?.token).toBe("fallback-token");
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("rejects native entrypoints without an OpenClaw manifest during bundle preview", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "geo-bundle");
      await mkdir(folder);
      await writeFile(
        join(folder, "plugin.json"),
        JSON.stringify({
          $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
          name: "geo-bundle",
          version: "1.2.0",
        }),
      );
      await writeFile(
        join(folder, "package.json"),
        JSON.stringify({
          name: "geo-bundle",
          openclaw: { extensions: ["index.js"] },
        }),
      );
      await expect(
        cmdPublishPackage(makeOpts(workdir), "geo-bundle", { dryRun: true }),
      ).rejects.toThrow("openclaw.plugin.json is required");
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it.each([
    { path: "plugin.json", format: "agent", explicit: false },
    { path: ".codex-plugin/plugin.json", format: "codex", explicit: false },
    { path: "plugin.json", format: "agent", explicit: true },
  ])(
    "publishes a standalone $format bundle with explicit overrides=$explicit",
    async ({ path, format, explicit }) => {
      const workdir = await makeTmpWorkdir();
      try {
        const folder = join(workdir, "geo-bundle");
        await mkdir(join(folder, ".codex-plugin"), { recursive: true });
        const ui = { interface: { displayName: "Geospatial Tools" } };
        await writeFile(
          join(folder, path),
          JSON.stringify({
            name: "runtime-id",
            version: "1.2.0",
            ...(format === "agent"
              ? {
                  $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
                  extensions: { "com.openai": ui },
                }
              : ui),
          }),
        );
        httpMocks.apiRequestForm.mockResolvedValueOnce({
          ok: true,
          packageId: "bundle",
          releaseId: "release",
        });
        await cmdPublishPackage(
          makeOpts(workdir),
          "geo-bundle",
          explicit
            ? {
                name: "registry-id",
                displayName: "Custom",
                version: "2.0.0",
                topics: "Custom topics",
              }
            : {},
        );
        expect(getPublishPayload()).toMatchObject({
          name: explicit ? "registry-id" : "geo-bundle",
          displayName: explicit ? "Custom" : "Geospatial Tools",
          version: explicit ? "2.0.0" : "1.2.0",
          family: "bundle-plugin",
          bundle: { format },
          ...(explicit ? { topics: ["Custom topics"] } : {}),
        });
      } finally {
        await rm(workdir, { recursive: true, force: true });
      }
    },
  );

  it("does not publish an unrelated root plugin.json as an Agent bundle", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      await writeFile(
        join(workdir, "plugin.json"),
        JSON.stringify({ name: "not-a-plugin", version: "1.0.0" }),
      );
      await expect(
        cmdPublishPackage(makeOpts(workdir), workdir, { family: "bundle-plugin" }),
      ).rejects.toThrow("supported bundle manifest");
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it.each([true, false])(
    "publishes canonical bundle bytes with native envelope=%s",
    async (nativeEnvelope) => {
      const workdir = await makeTmpWorkdir();
      try {
        const folder = join(workdir, "demo-bundle");
        await mkdir(join(folder, "dist"), { recursive: true });
        await mkdir(join(folder, ".codex-plugin"), { recursive: true });
        await writeFile(
          join(folder, "package.json"),
          JSON.stringify({
            name: "demo-bundle",
            displayName: "Package title",
            version: "0.4.0",
          }),
          "utf8",
        );
        if (nativeEnvelope) {
          await writeFile(
            join(folder, "openclaw.plugin.json"),
            JSON.stringify({ id: "demo.bundle", name: "Native title" }),
            "utf8",
          );
        }
        await writeFile(
          join(folder, ".codex-plugin", "plugin.json"),
          JSON.stringify({ name: "Demo Bundle", skills: ["skills"] }),
          "utf8",
        );
        await writeFile(join(folder, "dist", "plugin.wasm"), "binary", "utf8");

        await mkdir(join(folder, "clawhub-source", ".git"), { recursive: true });
        await writeFile(join(folder, "clawhub-source", ".git", "config"), "[core]\n", "utf8");

        httpMocks.apiRequestForm.mockResolvedValueOnce({
          ok: true,
          packageId: "pkg_bundle",
          releaseId: "rel_bundle",
        });

        await cmdPublishPackage(makeOpts(workdir), "demo-bundle", {
          bundleFormat: "codex",
          hostTargets: "desktop,mobile",
        });

        expect(getPublishPayload()).toEqual({
          name: "demo-bundle",
          displayName: nativeEnvelope ? "Native title" : "Package title",
          family: "bundle-plugin",
          version: "0.4.0",
          changelog: "",
          tags: ["latest"],
          bundle: {
            format: "codex",
            hostTargets: ["desktop", "mobile"],
          },
        });
        expect(getUploadedFileNames()).toEqual([
          ".codex-plugin/plugin.json",
          "dist/plugin.wasm",
          ...(nativeEnvelope ? ["openclaw.plugin.json"] : []),
          "package.json",
        ]);
      } finally {
        await rm(workdir, { recursive: true, force: true });
      }
    },
  );

  it.each([undefined, "code-plugin"] as const)(
    "selects the native manifest and preserves all companion host files (family=%s)",
    async (family) => {
      const workdir = await makeTmpWorkdir();
      try {
        const folder = join(workdir, "demo-plugin");
        await mkdir(join(folder, "dist"), { recursive: true });
        await mkdir(join(folder, "skills", "demo"), { recursive: true });
        await writeCodePluginMetadata(
          folder,
          {
            name: "demo-plugin",
            displayName: "Demo Plugin",
            version: "1.0.0",
          },
          { id: "demo.plugin" },
        );
        for (const host of ["codex", "claude", "cursor"]) {
          await mkdir(join(folder, `.${host}-plugin`));
          await writeFile(
            join(folder, `.${host}-plugin`, "plugin.json"),
            JSON.stringify({ name: "different-host-identity" }),
            "utf8",
          );
        }
        await writeFile(
          join(folder, "skills", "demo", "SKILL.md"),
          "---\nname: demo\n---\n",
          "utf8",
        );
        await writeFile(join(folder, "dist", "index.js"), "export default {};\n", "utf8");

        await mkdir(join(folder, "clawhub-source", ".git"), { recursive: true });
        await writeFile(join(folder, "clawhub-source", ".git", "config"), "[core]\n", "utf8");

        httpMocks.apiRequestForm.mockResolvedValueOnce({
          ok: true,
          packageId: "pkg_code",
          releaseId: "rel_code",
        });

        await cmdPublishPackage(makeOpts(workdir), "demo-plugin", {
          family,
          sourceRepo: "openclaw/demo-plugin",
          sourceCommit: "abc123",
        });

        expect(getPublishPayload()).toMatchObject({
          name: "demo-plugin",
          displayName: "Demo Plugin",
          family: "code-plugin",
          version: "1.0.0",
        });
        expect(getUploadedClawPackNames()).toEqual(["demo-plugin-1.0.0.tgz"]);
        const uploaded = getUploadedClawPacks()[0];
        expect(uploaded).toBeDefined();
        if (!uploaded) throw new Error("Expected uploaded ClawPack");
        const packed = parseClawPack(new Uint8Array(await uploaded.arrayBuffer()));
        expect(packed.entries.some((entry) => entry.path.startsWith("clawhub-source/"))).toBe(
          false,
        );
        for (const host of ["codex", "claude", "cursor"]) {
          const path = `.${host}-plugin/plugin.json`;
          const entry = packed.entries.find((file) => file.path === path);
          expect(entry).toBeDefined();
          expect(entry?.bytes).toEqual(new Uint8Array(await readFile(join(folder, path))));
        }
        expect(packed.entries.find((file) => file.path === "openclaw.plugin.json")?.bytes).toEqual(
          new Uint8Array(await readFile(join(folder, "openclaw.plugin.json"))),
        );
      } finally {
        await rm(workdir, { recursive: true, force: true });
      }
    },
  );

  it("rejects code-plugin publish without source metadata", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "demo-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeCodePluginMetadata(
        folder,
        { name: "demo-plugin", version: "1.0.0" },
        { id: "demo.plugin" },
      );

      await expect(cmdPublishPackage(makeOpts(workdir), "demo-plugin", {})).rejects.toThrow(
        "--source-repo and --source-commit required for code plugins",
      );
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("rejects code-plugin publish when openclaw.plugin.json is missing", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "demo-plugin");
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        makeCodePluginPackageJson({ name: "demo-plugin", displayName: "Demo", version: "1.0.0" }),
        "utf8",
      );

      await expect(
        cmdPublishPackage(makeOpts(workdir), "demo-plugin", {
          family: "code-plugin",
          sourceRepo: "openclaw/demo-plugin",
          sourceCommit: "abc123",
        }),
      ).rejects.toThrow("openclaw.plugin.json is required");
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("rejects code-plugin publish when required OpenClaw compatibility metadata is missing", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "demo-plugin");
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        JSON.stringify({
          name: "demo-plugin",
          displayName: "Demo Plugin",
          version: "1.0.0",
          openclaw: {
            extensions: ["./index.ts"],
          },
        }),
        "utf8",
      );
      await writeFile(
        join(folder, "openclaw.plugin.json"),
        JSON.stringify({ id: "demo.plugin", configSchema: { type: "object" } }),
        "utf8",
      );

      await expect(
        cmdPublishPackage(makeOpts(workdir), "demo-plugin", {
          sourceRepo: "openclaw/demo-plugin",
          sourceCommit: "abc123",
        }),
      ).rejects.toThrow(
        "openclaw.compat.pluginApi is required for external code plugins published to ClawHub.",
      );
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("publishes code plugins when host targets are missing", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "demo-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        JSON.stringify({
          name: "demo-plugin",
          displayName: "Demo Plugin",
          version: "1.0.0",
          openclaw: {
            extensions: ["./index.ts"],
            compat: { pluginApi: ">=2026.3.24-beta.2" },
            build: { openclawVersion: "2026.3.24-beta.2" },
            environment: {},
          },
        }),
        "utf8",
      );
      await writeFile(
        join(folder, "openclaw.plugin.json"),
        JSON.stringify({ id: "demo.plugin", configSchema: { type: "object" } }),
        "utf8",
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");

      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
      });

      await cmdPublishPackage(makeOpts(workdir), "demo-plugin", {
        sourceRepo: "openclaw/demo-plugin",
        sourceCommit: "abc123",
      });

      expect(getPublishPayload()).toMatchObject({
        name: "demo-plugin",
        family: "code-plugin",
        version: "1.0.0",
      });
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("validates standalone Agent Plugins before uploading and uses their metadata", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "a-different-folder");
      await mkdir(folder);
      const file = join(folder, "plugin.json");
      await writeFile(file, JSON.stringify({ name: "demo-agent" }));
      await expect(cmdPublishPackage(makeOpts(workdir), "a-different-folder", {})).rejects.toThrow(
        "Agent Plugins schema",
      );
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
      await writeFile(
        file,
        JSON.stringify({
          $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
          name: "demo-agent",
          displayName: "Demo Agent",
          version: "1.2.3",
          homepage: false,
          privacyPolicyUrl: "/not-absolute",
          termsOfServiceURL: "https://service.example/terms",
        }),
      );
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_agent",
        releaseId: "rel_agent",
      });
      await cmdPublishPackage(makeOpts(workdir), "a-different-folder", {});
      expect(getPublishPayload()).toMatchObject({
        name: "demo-agent",
        displayName: "Demo Agent",
        version: "1.2.3",
        family: "bundle-plugin",
        bundle: { format: "agent" },
      });
      expect(getUploadedFileNames()).toEqual(["plugin.json"]);
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("rejects bundle-plugin publish without a supported bundle marker", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "demo-bundle");
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        JSON.stringify({ name: "demo-bundle", displayName: "Demo Bundle", version: "0.1.0" }),
        "utf8",
      );

      await expect(
        cmdPublishPackage(makeOpts(workdir), "demo-bundle", { family: "bundle-plugin" }),
      ).rejects.toThrow("requires a supported bundle manifest");
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("validates a Template source folder but requires a built tarball for publication", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "github-triage");
      await mkdir(join(folder, "profiles"), { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        JSON.stringify({
          name: "@acme/github-triage",
          displayName: "GitHub Triage",
          version: "1.0.0",
          openclaw: { template: "CLAW.md" },
        }),
        "utf8",
      );
      await writeFile(
        join(folder, "CLAW.md"),
        [
          "---",
          "schemaVersion: 1",
          "agent:",
          "  id: github-triage",
          "  name: GitHub Triage",
          "workspace:",
          "  files:",
          "    - source: assets/triage.schema.json",
          "      path: assets/triage.schema.json",
          "---",
          "Be precise.",
        ].join("\n"),
        "utf8",
      );
      await mkdir(join(folder, "assets"), { recursive: true });
      await writeFile(join(folder, "BOOTSTRAP.md"), "Ask which repositories to triage.\n", "utf8");
      await writeFile(join(folder, "assets", "triage.schema.json"), "{}\n", "utf8");
      await expect(cmdPublishPackage(makeOpts(workdir), "github-triage")).rejects.toThrow(
        "Template publication requires an already-built package tarball (.tgz)",
      );
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("rejects Template manifests with malformed UTF-8 before upload", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "invalid-utf8-claw");
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        JSON.stringify({
          name: "invalid-utf8-claw",
          displayName: "Invalid UTF-8 Template",
          version: "1.0.0",
          openclaw: { template: "CLAW.md" },
        }),
        "utf8",
      );
      await writeFile(
        join(folder, "CLAW.md"),
        Uint8Array.from([
          ...new TextEncoder().encode(
            "---\nschemaVersion: 1\nagent:\n  id: invalid-utf8-claw\n---\n# Invalid UTF-8 Template\n",
          ),
          0xff,
        ]),
      );
      await expect(cmdPublishPackage(makeOpts(workdir), "invalid-utf8-claw")).rejects.toThrow(
        "CLAW.md: The declared Template manifest is missing or is not UTF-8 text.",
      );
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("rejects Templates with missing workspace sources before upload", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "broken-claw");
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        JSON.stringify({
          name: "broken-claw",
          version: "1.0.0",
          openclaw: { template: "CLAW.md" },
        }),
        "utf8",
      );
      await writeFile(
        join(folder, "CLAW.md"),
        "---\nschemaVersion: 1\nagent:\n  id: broken-claw\nworkspace:\n  files:\n    - source: missing.md\n      path: missing.md\n---\n# Broken Template\n",
        "utf8",
      );

      await expect(cmdPublishPackage(makeOpts(workdir), "broken-claw")).rejects.toThrow(
        "missing.md: Declared workspace source is missing",
      );
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("respects package ignore rules and built-in ignored directories", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "ignored-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await mkdir(join(folder, "node_modules", "pkg"), { recursive: true });
      await mkdir(join(folder, ".git"), { recursive: true });
      await mkdir(join(folder, ".codex-plugin"), { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        JSON.stringify({
          name: "ignored-plugin",
          displayName: "Ignored Plugin",
          version: "1.0.0",
        }),
        "utf8",
      );
      await writeFile(
        join(folder, "openclaw.plugin.json"),
        JSON.stringify({ id: "ignored.plugin" }),
        "utf8",
      );
      await writeFile(
        join(folder, ".codex-plugin", "plugin.json"),
        JSON.stringify({ name: "Ignored Plugin", skills: ["skills"] }),
        "utf8",
      );
      await writeFile(join(folder, ".clawhubignore"), "ignored.txt\n", "utf8");
      await writeFile(join(folder, "dist", "index.js"), "export {};\n", "utf8");
      await writeFile(join(folder, "ignored.txt"), "ignore me\n", "utf8");
      await writeFile(
        join(folder, "node_modules", "pkg", "index.js"),
        "module.exports = {};\n",
        "utf8",
      );
      await writeFile(join(folder, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");

      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_ignored",
        releaseId: "rel_ignored",
      });

      await cmdPublishPackage(makeOpts(workdir), "ignored-plugin", {
        sourceRepo: "openclaw/ignored-plugin",
        sourceCommit: "abc123",
      });

      expect(getUploadedFileNames()).toEqual([
        ".clawhubignore",
        ".codex-plugin/plugin.json",
        "dist/index.js",
        "openclaw.plugin.json",
        "package.json",
      ]);
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("reports publish failures through the spinner without writing to stdout", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "broken-plugin");
      await mkdir(folder, { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "broken-plugin",
          displayName: "Broken Plugin",
          version: "1.0.0",
        },
        { id: "broken.plugin" },
      );
      await writeDeclaredDistEntry(folder);

      httpMocks.apiRequestForm.mockRejectedValueOnce(new Error("Registry rejected upload"));

      await expect(
        cmdPublishPackage(makeOpts(workdir), "broken-plugin", {
          sourceRepo: "openclaw/broken-plugin",
          sourceCommit: "deadbeef",
        }),
      ).rejects.toThrow("Registry rejected upload");

      expect(uiMocks.spinner.fail).toHaveBeenCalledWith("Registry rejected upload");
      expect(uiMocks.spinner.succeed).not.toHaveBeenCalled();
      expect(mockLog).not.toHaveBeenCalled();
      expect(mockWrite).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("fails CLI publish when the registry rejects the release", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "broken-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        makeCodePluginPackageJson({
          name: "broken-plugin",
          displayName: "Broken Plugin",
          version: "1.0.0",
        }),
        "utf8",
      );
      await writeFile(
        join(folder, "openclaw.plugin.json"),
        JSON.stringify({ id: "broken.plugin" }),
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");

      httpMocks.apiRequestForm.mockRejectedValueOnce(
        new Error("Published package inventory does not match the minted authorization"),
      );

      await expect(
        cmdPublishPackage(makeOpts(workdir), "broken-plugin", {
          sourceRepo: "openclaw/broken-plugin",
          sourceCommit: "deadbeef",
        }),
      ).rejects.toThrow("Published package inventory does not match the minted authorization");

      expect(uiMocks.spinner.fail).toHaveBeenCalledWith(
        "Published package inventory does not match the minted authorization",
      );
      expect(uiMocks.spinner.succeed).not.toHaveBeenCalled();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("prints Plugin Inspector warnings for successful CLI publishes", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "warning-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeFile(
        join(folder, "package.json"),
        makeCodePluginPackageJson({
          name: "warning-plugin",
          displayName: "Warning Plugin",
          version: "1.0.0",
        }),
        "utf8",
      );
      await writeFile(
        join(folder, "openclaw.plugin.json"),
        JSON.stringify({ id: "warning.plugin" }),
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");

      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
        publicationStatus: "published",
        inspectorFindings: [
          {
            findingKind: "warning",
            code: "legacy-before-agent-start",
            issueClass: "deprecation-warning",
            message: "legacy before_agent_start hook is deprecated",
            authorRemediation: {
              summary: "Replace the legacy before_agent_start hook with current prompt hooks.",
              docsUrl:
                "https://docs.openclaw.ai/clawhub/plugin-validation-fixes#legacy-before-agent-start",
            },
          },
        ],
      });

      await cmdPublishPackage(makeOpts(workdir), "warning-plugin", {
        sourceRepo: "openclaw/warning-plugin",
        sourceCommit: "abc123",
      });

      expect(uiMocks.spinner.succeed).toHaveBeenCalledWith(
        "OK. Published warning-plugin@1.0.0 (rel_1)",
      );
      expect(mockLog).toHaveBeenCalledWith("Plugin Inspector findings: 1 warning");
      expect(mockLog).toHaveBeenCalledWith(
        "- WARNING legacy-before-agent-start (deprecation-warning): legacy before_agent_start hook is deprecated",
      );
      expect(mockLog).toHaveBeenCalledWith(
        "  Fix: Replace the legacy before_agent_start hook with current prompt hooks.",
      );
      expect(mockLog).toHaveBeenCalledWith(
        "  Docs: https://docs.openclaw.ai/clawhub/plugin-validation-fixes#legacy-before-agent-start",
      );
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("auto-detects local git source metadata and matches the explicit payload", async () => {
    const workdir = await makeTmpWorkdir();
    const dateSpy = vi.spyOn(Date, "now").mockReturnValue(987_654_321);
    try {
      const folder = join(workdir, "demo-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "@scope/demo-plugin",
          displayName: "Demo Plugin",
          version: "1.0.0",
        },
        { id: "demo.plugin" },
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");

      runGit(folder, ["init", "-b", "main"]);
      runGit(folder, ["remote", "add", "origin", "git@github.com:openclaw/demo-plugin.git"]);
      runGit(folder, ["add", "."]);
      runGit(folder, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-m",
        "init",
      ]);
      const commit = runGit(folder, ["rev-parse", "HEAD"]);
      runGit(folder, ["-c", "tag.gpgSign=false", "tag", "v1.0.0"]);

      httpMocks.apiRequestForm.mockResolvedValue({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
      });

      await cmdPublishPackage(makeOpts(workdir), "demo-plugin", {
        sourceRepo: "openclaw/demo-plugin",
        sourceCommit: commit,
        sourceRef: "v1.0.0",
      });
      const explicitPayload = getPublishPayload();
      const explicitFiles = getUploadedFileNames();

      httpMocks.apiRequestForm.mockClear();
      await cmdPublishPackage(makeOpts(workdir), "demo-plugin", {});
      const inferredPayload = getPublishPayload();
      const inferredFiles = getUploadedFileNames();

      expect(inferredPayload).toEqual(explicitPayload);
      expect(inferredFiles).toEqual(explicitFiles);
      dateSpy.mockRestore();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("lets explicit source flags override inferred git metadata", async () => {
    const workdir = await makeTmpWorkdir();
    const dateSpy = vi.spyOn(Date, "now").mockReturnValue(222_222_222);
    try {
      const folder = join(workdir, "demo-plugin");
      await mkdir(folder, { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "demo-plugin",
          displayName: "Demo Plugin",
          version: "1.0.0",
        },
        { id: "demo.plugin" },
      );
      await writeDeclaredDistEntry(folder);

      runGit(folder, ["init", "-b", "main"]);
      runGit(folder, ["remote", "add", "origin", "git@github.com:openclaw/demo-plugin.git"]);
      runGit(folder, ["add", "."]);
      runGit(folder, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-m",
        "init",
      ]);

      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
      });

      await cmdPublishPackage(makeOpts(workdir), "demo-plugin", {
        sourceRepo: "openclaw/override-plugin",
        sourceCommit: "feedface",
        sourceRef: "refs/heads/release",
        sourcePath: "custom/path",
      });

      expect(getPublishPayload()).toEqual({
        name: "demo-plugin",
        displayName: "Demo Plugin",
        family: "code-plugin",
        version: "1.0.0",
        changelog: "",
        tags: ["latest"],
        source: {
          kind: "github",
          url: "https://github.com/openclaw/override-plugin",
          repo: "openclaw/override-plugin",
          ref: "refs/heads/release",
          commit: "feedface",
          path: "custom/path",
          importedAt: 222_222_222,
        },
      });
      dateSpy.mockRestore();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("preserves inferred source subpaths for nested local plugin folders", async () => {
    const workdir = await makeTmpWorkdir();
    const dateSpy = vi.spyOn(Date, "now").mockReturnValue(333_333_333);
    try {
      const folder = join(workdir, "packages", "demo-plugin");
      await mkdir(folder, { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "demo-plugin",
          displayName: "Demo Plugin",
          version: "1.0.0",
        },
        { id: "demo.plugin", configSchema: { type: "object" } },
      );
      await writeDeclaredDistEntry(folder);

      runGit(workdir, ["init", "-b", "main"]);
      runGit(workdir, ["remote", "add", "origin", "git@github.com:openclaw/demo-plugin.git"]);
      runGit(workdir, ["add", "."]);
      runGit(workdir, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-m",
        "init",
      ]);

      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
      });

      await cmdPublishPackage(makeOpts(workdir), "packages/demo-plugin", {});

      expect(getPublishPayload()).toEqual({
        name: "demo-plugin",
        displayName: "Demo Plugin",
        family: "code-plugin",
        version: "1.0.0",
        changelog: "",
        tags: ["latest"],
        source: {
          kind: "github",
          url: "https://github.com/openclaw/demo-plugin",
          repo: "openclaw/demo-plugin",
          ref: "main",
          commit: expect.any(String),
          path: "packages/demo-plugin",
          importedAt: 333_333_333,
        },
      });
      dateSpy.mockRestore();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("uses --source-path as the package folder for GitHub shorthand sources", async () => {
    const workdir = await makeTmpWorkdir();
    const originalFetch = globalThis.fetch;
    const commit = "0123456789abcdef0123456789abcdef01234567";
    const archiveBytes = zipSync({
      "repo-root/plugins/demo/package.json": new TextEncoder().encode(
        makeCodePluginPackageJson({
          name: "@scope/demo-plugin",
          displayName: "Demo Plugin",
          version: "1.0.0",
        }),
      ),
      "repo-root/plugins/demo/openclaw.plugin.json": new TextEncoder().encode(
        JSON.stringify({ id: "demo.plugin" }),
      ),
      "repo-root/plugins/demo/dist/index.js": new TextEncoder().encode("export {};\n"),
      "repo-root/other/package.json": new TextEncoder().encode('{"name":"wrong"}\n'),
    });
    const archiveBody = archiveBytes.buffer.slice(
      archiveBytes.byteOffset,
      archiveBytes.byteOffset + archiveBytes.byteLength,
    ) as ArrayBuffer;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url.endsWith("/repos/owner/repo/commits/main")) {
        return new Response(JSON.stringify({ sha: commit }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith(`/repos/owner/repo/zipball/${commit}`)) {
        return new Response(archiveBody, {
          status: 200,
          headers: { "content-type": "application/zip" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    Object.defineProperty(globalThis, "fetch", {
      value: fetchMock,
      configurable: true,
      writable: true,
    });
    const dateSpy = vi.spyOn(Date, "now").mockReturnValue(555_555_555);

    try {
      httpMocks.apiRequestForm.mockResolvedValueOnce({
        ok: true,
        packageId: "pkg_1",
        releaseId: "rel_1",
      });

      await cmdPublishPackage(makeOpts(workdir), "owner/repo@main", {
        sourcePath: "plugins/demo",
      });

      expect(getUploadedFileNames()).toEqual([]);
      expect(getUploadedClawPackNames()).toEqual(["scope-demo-plugin-1.0.0.tgz"]);
      expect(getPublishPayload()).toEqual({
        name: "@scope/demo-plugin",
        displayName: "Demo Plugin",
        family: "code-plugin",
        version: "1.0.0",
        changelog: "",
        tags: ["latest"],
        source: {
          kind: "github",
          url: "https://github.com/owner/repo",
          repo: "owner/repo",
          ref: "main",
          commit,
          path: "plugins/demo",
          importedAt: 555_555_555,
        },
      });
    } finally {
      Object.defineProperty(globalThis, "fetch", {
        value: originalFetch,
        configurable: true,
        writable: true,
      });
      dateSpy.mockRestore();
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("supports dry-run without auth or publish and prints a summary", async () => {
    const workdir = await makeTmpWorkdir();
    const dateSpy = vi.spyOn(Date, "now").mockReturnValue(444_444_444);
    try {
      const folder = join(workdir, "demo-plugin");
      await mkdir(join(folder, "dist"), { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "demo-plugin",
          displayName: "Demo Plugin",
          version: "1.0.0",
        },
        { id: "demo.plugin" },
      );
      await writeFile(join(folder, "dist", "index.js"), "export const demo = true;\n", "utf8");

      runGit(folder, ["init", "-b", "main"]);
      runGit(folder, ["remote", "add", "origin", "git@github.com:openclaw/demo-plugin.git"]);
      runGit(folder, ["add", "."]);
      runGit(folder, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-m",
        "init",
      ]);
      const commit = runGit(folder, ["rev-parse", "HEAD"]);

      await cmdPublishPackage(makeOpts(workdir), "demo-plugin", { dryRun: true });

      expect(authTokenMocks.requireAuthToken).not.toHaveBeenCalled();
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
      expect(mockLog.mock.calls.map((call) => call[0])).toEqual(
        expect.arrayContaining([
          "Dry run - nothing will be published.",
          expect.stringMatching(/Source:\s+github:openclaw\/demo-plugin@main/),
          expect.stringMatching(/Name:\s+demo-plugin/),
          expect.stringMatching(new RegExp(`Commit:\\s+${commit}`)),
          "Files:",
        ]),
      );
      expect(mockWrite).not.toHaveBeenCalled();
      dateSpy.mockRestore();
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("supports dry-run json output without auth or publish", async () => {
    const workdir = await makeTmpWorkdir();
    try {
      const folder = join(workdir, "demo-plugin");
      await mkdir(folder, { recursive: true });
      await writeCodePluginMetadata(
        folder,
        {
          name: "demo-plugin",
          displayName: "Demo Plugin",
          version: "1.0.0",
        },
        { id: "demo.plugin" },
      );

      runGit(folder, ["init", "-b", "main"]);
      runGit(folder, ["remote", "add", "origin", "git@github.com:openclaw/demo-plugin.git"]);
      runGit(folder, ["add", "."]);
      runGit(folder, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-m",
        "init",
      ]);

      await cmdPublishPackage(makeOpts(workdir), "demo-plugin", { dryRun: true, json: true });

      expect(authTokenMocks.requireAuthToken).not.toHaveBeenCalled();
      expect(httpMocks.apiRequestForm).not.toHaveBeenCalled();
      expect(mockLog).not.toHaveBeenCalled();
      expect(mockWrite).toHaveBeenCalledTimes(1);
      const output = String(mockWrite.mock.calls[0]?.[0] ?? "").trim();
      expect(JSON.parse(output)).toEqual({
        source: "github:openclaw/demo-plugin@main",
        name: "demo-plugin",
        displayName: "Demo Plugin",
        family: "code-plugin",
        version: "1.0.0",
        commit: expect.any(String),
        files: 2,
        totalBytes: expect.any(Number),
      });
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("gets trusted publisher config for a package", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      trustedPublisher: {
        provider: "github-actions",
        repository: "openclaw/openclaw",
        repositoryId: "1",
        repositoryOwner: "openclaw",
        repositoryOwnerId: "2",
        workflowFilename: "plugin-clawhub-release.yml",
        environment: "clawhub-release",
      },
    });

    await cmdGetPackageTrustedPublisher(makeOpts(), "@openclaw/zalo");

    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      expect.objectContaining({
        method: "GET",
        path: "/api/v1/packages/%40openclaw%2Fzalo/trusted-publisher",
      }),
      expect.anything(),
    );
    expect(mockLog).toHaveBeenCalledWith("Provider: github-actions");
    expect(mockLog).toHaveBeenCalledWith("Repository: openclaw/openclaw");
    expect(mockLog).toHaveBeenCalledWith("Workflow: plugin-clawhub-release.yml");
    expect(mockLog).toHaveBeenCalledWith("Environment: clawhub-release");
  });

  it("gets trusted publisher config without a pinned environment", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      trustedPublisher: {
        provider: "github-actions",
        repository: "openclaw/openclaw",
        repositoryId: "1",
        repositoryOwner: "openclaw",
        repositoryOwnerId: "2",
        workflowFilename: "plugin-clawhub-release.yml",
      },
    });

    await cmdGetPackageTrustedPublisher(makeOpts(), "@openclaw/zalo");

    expect(mockLog).toHaveBeenCalledWith("Provider: github-actions");
    expect(mockLog).toHaveBeenCalledWith("Repository: openclaw/openclaw");
    expect(mockLog).toHaveBeenCalledWith("Workflow: plugin-clawhub-release.yml");
    expect(mockLog).not.toHaveBeenCalledWith(expect.stringContaining("Environment:"));
  });

  it("sets trusted publisher config for a package", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      trustedPublisher: {
        provider: "github-actions",
        repository: "openclaw/openclaw",
        repositoryId: "1",
        repositoryOwner: "openclaw",
        repositoryOwnerId: "2",
        workflowFilename: "plugin-clawhub-release.yml",
        environment: "clawhub-release",
      },
    });

    await cmdSetPackageTrustedPublisher(makeOpts(), "@openclaw/zalo", {
      repository: "openclaw/openclaw",
      workflowFilename: "plugin-clawhub-release.yml",
      environment: "clawhub-release",
    });

    expect(authTokenMocks.requireAuthToken).toHaveBeenCalled();
    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      expect.objectContaining({
        method: "POST",
        path: "/api/v1/packages/%40openclaw%2Fzalo/trusted-publisher",
        token: "tkn",
        body: {
          repository: "openclaw/openclaw",
          workflowFilename: "plugin-clawhub-release.yml",
          environment: "clawhub-release",
        },
      }),
      expect.anything(),
    );
    expect(mockLog).toHaveBeenCalledWith("Trusted publisher saved for @openclaw/zalo.");
    expect(mockLog).toHaveBeenCalledWith("Provider: github-actions");
    expect(mockLog).toHaveBeenCalledWith("Repository: openclaw/openclaw");
    expect(mockLog).toHaveBeenCalledWith("Workflow: plugin-clawhub-release.yml");
    expect(mockLog).toHaveBeenCalledWith("Environment: clawhub-release");
  });

  it("sets trusted publisher config for a package without environment", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      trustedPublisher: {
        provider: "github-actions",
        repository: "openclaw/openclaw",
        repositoryId: "1",
        repositoryOwner: "openclaw",
        repositoryOwnerId: "2",
        workflowFilename: "plugin-clawhub-release.yml",
      },
    });

    await cmdSetPackageTrustedPublisher(makeOpts(), "@openclaw/zalo", {
      repository: "openclaw/openclaw",
      workflowFilename: "plugin-clawhub-release.yml",
    });

    expect(authTokenMocks.requireAuthToken).toHaveBeenCalled();
    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      expect.objectContaining({
        method: "POST",
        path: "/api/v1/packages/%40openclaw%2Fzalo/trusted-publisher",
        token: "tkn",
        body: {
          repository: "openclaw/openclaw",
          workflowFilename: "plugin-clawhub-release.yml",
        },
      }),
      expect.anything(),
    );
  });

  it("deletes trusted publisher config for a package", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({ ok: true });

    await cmdDeletePackageTrustedPublisher(makeOpts(), "@openclaw/zalo");

    expect(authTokenMocks.requireAuthToken).toHaveBeenCalled();
    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      expect.objectContaining({
        method: "DELETE",
        path: "/api/v1/packages/%40openclaw%2Fzalo/trusted-publisher",
        token: "tkn",
      }),
      expect.anything(),
    );
    expect(mockLog).toHaveBeenCalledWith("Trusted publisher deleted for @openclaw/zalo.");
  });

  it("soft-deletes a package with confirmation bypass", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({ ok: true });

    await cmdDeletePackage(makeOpts(), "@openclaw/zalo", { yes: true }, false);

    expect(authTokenMocks.requireAuthToken).toHaveBeenCalled();
    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      expect.objectContaining({
        method: "DELETE",
        path: "/api/v1/packages/%40openclaw%2Fzalo",
        token: "tkn",
      }),
      expect.anything(),
    );
  });

  it("deletes one package version through the existing endpoint and preserves JSON output", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({ ok: true });

    await cmdDeletePackage(
      makeOpts(),
      "@openclaw/zalo",
      { yes: true, version: " 1.2.3 ", json: true },
      false,
    );

    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      expect.objectContaining({
        method: "DELETE",
        path: "/api/v1/packages/%40openclaw%2Fzalo/versions/1.2.3",
        token: "tkn",
        body: { version: "1.2.3" },
        retryCount: 0,
      }),
      expect.anything(),
    );
    expect(mockLog).toHaveBeenCalledWith(JSON.stringify({ ok: true }, null, 2));
  });

  it("keeps whole-package delete requests unchanged without --version", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({ ok: true });

    await cmdDeletePackage(makeOpts(), "@openclaw/zalo", { yes: true }, false);

    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      expect.objectContaining({
        method: "DELETE",
        path: "/api/v1/packages/%40openclaw%2Fzalo",
        token: "tkn",
      }),
      expect.anything(),
    );
    expect(httpMocks.apiRequest.mock.calls[0]?.[1]).not.toHaveProperty("body");
    expect(httpMocks.apiRequest.mock.calls[0]?.[1]).not.toHaveProperty("retryCount");
  });

  it("confirms that package version deletion is a reversible withdrawal", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({ ok: true });

    await cmdDeletePackage(makeOpts(), "@openclaw/zalo", { version: "1.2.3" }, true);

    expect(uiMocks.promptConfirm).toHaveBeenCalledWith(expect.stringContaining("version 1.2.3"));
    expect(uiMocks.promptConfirm).toHaveBeenCalledWith(
      expect.stringContaining("exact retained artifact can be restored"),
    );
    expect(uiMocks.promptConfirm).toHaveBeenCalledWith(
      expect.stringContaining("version number remains reserved"),
    );
    expect(uiMocks.promptConfirm).toHaveBeenCalledWith(
      expect.stringContaining("publish a replacement first"),
    );
  });

  it("rejects an empty package version", async () => {
    await expect(
      cmdDeletePackage(makeOpts(), "@openclaw/zalo", { yes: true, version: "   " }, false),
    ).rejects.toThrow(/version.*empty/i);
    expect(httpMocks.apiRequest).not.toHaveBeenCalled();
  });

  it("transfers a package to another publisher", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({
      ok: true,
      packageId: "packages:opik",
      name: "@opik/opik-openclaw",
      ownerUserId: "users:vincent",
      ownerPublisherId: "publishers:opik",
      channel: "community",
      isOfficial: false,
    });

    await cmdTransferPackage(makeOpts(), "@opik/opik-openclaw", { to: "opik" });

    expect(authTokenMocks.requireAuthToken).toHaveBeenCalled();
    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      expect.objectContaining({
        method: "POST",
        path: "/api/v1/packages/%40opik%2Fopik-openclaw/transfer",
        token: "tkn",
        body: { toOwner: "opik" },
      }),
      expect.anything(),
    );
  });

  it("requires --yes for non-interactive package deletes", async () => {
    await expect(cmdDeletePackage(makeOpts(), "@openclaw/zalo", {}, false)).rejects.toThrow(
      /--yes/i,
    );
    await expect(
      cmdDeletePackage(makeOpts(), "@openclaw/zalo", { version: "1.2.3" }, false),
    ).rejects.toThrow(/--yes/i);
    expect(httpMocks.apiRequest).not.toHaveBeenCalled();
  });

  it("restores package deletes through the undelete endpoint", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({ ok: true });

    await cmdUndeletePackage(makeOpts(), "@openclaw/zalo", { yes: true }, false);

    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      expect.objectContaining({
        method: "POST",
        path: "/api/v1/packages/%40openclaw%2Fzalo/undelete",
        token: "tkn",
      }),
      expect.anything(),
    );
  });

  it("restores an owner-withdrawn package release without retrying", async () => {
    httpMocks.apiRequest.mockResolvedValueOnce({ ok: true });

    await cmdUndeletePackage(
      makeOpts(),
      "@openclaw/zalo",
      { yes: true, version: " 1.2.3 " },
      false,
    );

    expect(httpMocks.apiRequest).toHaveBeenCalledWith(
      "https://clawhub.ai",
      expect.objectContaining({
        method: "POST",
        path: "/api/v1/packages/%40openclaw%2Fzalo/versions/1.2.3/restore",
        token: "tkn",
        retryCount: 0,
      }),
      expect.anything(),
    );
  });
});
