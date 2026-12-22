/* @vitest-environment node */

import { describe, expect, it } from "vitest";
import { buildGitHubFolderContentHash } from "../../packages/clawhub/src/fileInventory";
import { tryNormalizePackageName } from "./packageReadName";
import {
  bundleMcpInventoryPath,
  derivePluginManifestSummary,
  ensurePluginNameMatchesPackage,
  extractBundlePluginArtifacts,
  extractCodePluginArtifacts,
  assertPackageVersion,
  normalizePackageName,
  normalizePublishFiles,
  summarizePackageForSearch,
  toConvexSafeJsonValue,
} from "./packageRegistry";
import { buildPackageInventoryDigest } from "./skills/skillMarkdown";

describe("packageRegistry", () => {
  it("still accepts a publisher-defined bundle version", () => {
    expect(assertPackageVersion("bundle-plugin", "2026.10 beta")).toBe("2026.10 beta");
    expect(assertPackageVersion("bundle-plugin", "1.2.3-beta.1")).toBe("1.2.3-beta.1");
    expect(assertPackageVersion("bundle-plugin", `1"; filename*=UTF-8''setup.jar; x="`)).toBe(
      `1"; filename*=UTF-8''setup.jar; x="`,
    );
    expect(assertPackageVersion("code-plugin", "1.2.3")).toBe("1.2.3");
    expect(assertPackageVersion("claw", "1.2.3+build.4")).toBe("1.2.3+build.4");
  });

  it("derives bundle identity from the canonical name, never a native envelope or upload hint", () => {
    expect(
      extractBundlePluginArtifacts({
        packageName: "upload-name",
        pluginManifest: { id: "native-id" },
        bundleManifest: { name: "Canonical Bundle" },
      }).runtimeId,
    ).toBe("canonical-bundle");
    expect(() =>
      extractBundlePluginArtifacts({
        packageName: "upload-name",
        pluginManifest: {},
        bundleManifest: {},
      }),
    ).toThrow("bundle manifest must declare a name");
  });
  it.each([
    "../escape",
    "scope/name",
    "@scope",
    "@/name",
    "@scope/..",
    "@scope//name",
    "@scope/name/extra",
    "demo\\plugin",
    "demo\u0000plugin",
    "demo\u001fplugin",
    "demo\u007fplugin",
  ])("rejects native code plugin identifiers the scan worker cannot accept: %j", (id) => {
    expect(() =>
      extractCodePluginArtifacts({
        packageName: "demo-plugin",
        packageJson: {
          openclaw: {
            extensions: ["./dist/index.js"],
            compat: { pluginApi: "^1.0.0" },
            build: { openclawVersion: "2026.3.14" },
          },
        },
        pluginManifest: { id, configSchema: { type: "object" } },
        source: {
          kind: "github",
          url: "https://github.com/example/demo-plugin",
          repo: "example/demo-plugin",
          commit: "abc123",
          ref: "refs/tags/v1.0.0",
          path: ".",
          importedAt: 1,
        },
      }),
    ).toThrow("invalid native plugin id");
  });

  it.each(["demo.plugin", "@scope/demo-plugin", "bare name", " trimmed.plugin "])(
    "preserves valid native code plugin identifiers: %j",
    (id) => {
      const result = extractCodePluginArtifacts({
        packageName: "demo-plugin",
        packageJson: {
          openclaw: {
            extensions: ["./dist/index.js"],
            compat: { pluginApi: "^1.0.0" },
            build: { openclawVersion: "2026.3.14" },
          },
        },
        pluginManifest: { id, configSchema: { type: "object" } },
        source: {
          kind: "github",
          url: "https://github.com/example/demo-plugin",
          repo: "example/demo-plugin",
          commit: "abc123",
          ref: "refs/tags/v1.0.0",
          path: ".",
          importedAt: 1,
        },
      });
      expect(result.runtimeId).toBe(id.trim());
    },
  );

  it("can validate package names without throwing", () => {
    expect(tryNormalizePackageName("@OpenClaw/Discord")).toBe("@openclaw/discord");
    expect(tryNormalizePackageName("openclaw/discord")).toBeNull();
    expect(tryNormalizePackageName("   ")).toBeNull();
  });

  it("reserves unscoped package names that collide with plugin routes", () => {
    expect(() => normalizePackageName("publish")).toThrow("reserved for ClawHub routes");
    expect(normalizePackageName("@demo/publish")).toBe("@demo/publish");
  });

  it("extracts code plugin compatibility and verification metadata", () => {
    const result = extractCodePluginArtifacts({
      packageName: "@scope/demo-plugin",
      packageJson: {
        name: "@scope/demo-plugin",
        openclaw: {
          extensions: ["./dist/index.js"],
          hostTargets: ["darwin-arm64", "linux-x64"],
          environment: {
            browser: true,
            desktop: { required: true },
            nativeDependencies: ["sharp"],
            externalServices: [{ name: "GitHub" }],
            osPermissions: ["screen-recording"],
            binaries: ["ffmpeg"],
          },
          compat: {
            pluginApi: "^1.2.0",
            minGatewayVersion: "2026.3.0",
          },
          build: {
            openclawVersion: "2026.3.14",
            pluginSdkVersion: "2026.3.14",
          },
          configSchema: { type: "object" },
        },
      },
      pluginManifest: {
        id: "demo.plugin",
        kind: "context-engine",
        channels: ["chat"],
        tools: [{ name: "demoTool" }],
      },
      source: {
        kind: "github",
        url: "https://github.com/openclaw/demo-plugin",
        repo: "openclaw/demo-plugin",
        ref: "refs/tags/v1.0.0",
        commit: "abc123",
        path: ".",
        importedAt: Date.now(),
      },
    });

    expect(result.runtimeId).toBe("demo.plugin");
    expect(result.compatibility?.pluginApiRange).toBe("^1.2.0");
    expect(result.compatibility?.minGatewayVersion).toBe("2026.3.0");
    expect(result).not.toHaveProperty("capabilities");
    expect(result.verification.tier).toBe("source-linked");
    expect(result.verification.scanStatus).toBe("not-run");
  });

  it("preserves declared capability families without inventing tools or activating loose skill files", () => {
    const summary = derivePluginManifestSummary({
      pluginManifest: {
        contracts: {
          tools: [" apify ", "apify", "", 42, { name: "not-a-tool" }],
          videoGenerationProviders: ["heygen"],
          futureFamily: ["future-provider"],
          empty: [],
          malformed: "not-an-array",
          $invalid: ["ignored"],
        },
        providers: [" model-provider ", "model-provider"],
        channels: ["chat"],
        tools: ["not-declared"],
      },
      files: [{ path: "SKILL.md", size: 20, sha256: "a".repeat(64), text: "# Loose skill" }],
    });
    expect(summary).toMatchObject({
      contracts: {
        tools: ["apify"],
        videoGenerationProviders: ["heygen"],
        futureFamily: ["future-provider"],
      },
      providers: ["model-provider"],
      channels: ["chat"],
      bundledSkills: [],
    });
    expect(Object.keys(summary.contracts ?? {})).toEqual([
      "futureFamily",
      "tools",
      "videoGenerationProviders",
    ]);
    expect(JSON.stringify(summary)).not.toContain("not-declared");
    const absent = derivePluginManifestSummary({ pluginManifest: {}, files: [] });
    expect(absent).not.toHaveProperty("contracts");
    expect(absent).not.toHaveProperty("providers");
    expect(absent).not.toHaveProperty("channels");
  });

  it("publishes valid recommended prompts with the same rules as OpenClaw", () => {
    const summary = derivePluginManifestSummary({
      pluginManifest: {
        recommendedPrompts: [
          "  List what's assigned\nto me  and update me on their status. ",
          "Summarize my open pull requests.",
          "😀".repeat(128),
        ],
      },
      files: [],
    });
    expect(summary.recommendedPrompts).toEqual([
      "List what's assigned to me and update me on their status.",
      "Summarize my open pull requests.",
      "😀".repeat(128),
    ]);
  });

  it.each([
    { recommendedPrompts: undefined },
    { recommendedPrompts: [] },
    { recommendedPrompts: null },
    { recommendedPrompts: "Plan my week." },
    { recommendedPrompts: ["one", "two", "three", "four"] },
    { recommendedPrompts: ["Valid", ""] },
    { recommendedPrompts: ["Valid", " \n "] },
    { recommendedPrompts: ["Valid", 1] },
    { recommendedPrompts: ["Valid", "x".repeat(129)] },
    { recommendedPrompts: ["Valid", "😀".repeat(129)] },
  ])("omits absent or invalid recommended prompts as a whole: $recommendedPrompts", (manifest) => {
    const summary = derivePluginManifestSummary({ pluginManifest: manifest, files: [] });
    expect(summary).not.toHaveProperty("recommendedPrompts");
  });

  it("derives a safe bundled plugin manifest summary from dummy plugin metadata", () => {
    const summary = derivePluginManifestSummary({
      compatibility: { pluginApiRange: "^1.2.0" },
      pluginManifest: {
        name: "example-ai-plugin",
        description: "Manifest description is diagnostic only",
        version: "9.9.9",
        family: "code-plugin",
        categories: ["tools", "runtime"],
        icon: "  https://cdn.example.test/icons/example-ai-plugin.svg  ",
        openclaw: {
          compat: {
            pluginApi: "^2.0.0",
          },
        },
        configSchema: {
          type: "object",
          required: ["EXAMPLE_PLUGIN_API_KEY"],
          properties: {
            EXAMPLE_PLUGIN_API_KEY: {
              type: "string",
              description: "API key used to connect to the example service.",
              sensitive: true,
            },
            EXAMPLE_PLUGIN_MODEL: {
              type: "string",
              description: "Optional model override.",
            },
          },
        },
        mcpServers: {
          exampleMcp: {
            command: "node",
            args: ["dist/mcp.js"],
            env: { EXAMPLE_PLUGIN_API_KEY: "${EXAMPLE_PLUGIN_API_KEY}" },
            transport: "stdio",
          },
        },
        skills: [
          "skills/research",
          { path: "skills/write-report" },
          "../outside",
          "skills/missing",
        ],
        shared_deps: ["ignored"],
        excluded_from_install: ["also-ignored"],
        contracts: [{ ignored: true }],
      },
      files: [
        {
          path: "skills/research/SKILL.md",
          size: 128,
          sha256: "a".repeat(64),
          text: "---\nname: research\n---\n# Research\n\nDeep research assistant.",
        },
        {
          path: "skills/write-report/SKILL.md",
          size: 256,
          sha256: "b".repeat(64),
          text: "---\nname: write-report\ndescription: Drafts a report.\n---\n# Write Report",
        },
        {
          path: "skills/missing/README.md",
          size: 12,
          sha256: "c".repeat(64),
          text: "not a skill",
        },
      ],
      categories: ["tools", "runtime"],
    });

    expect(summary).toEqual({
      schemaVersion: 1,
      categories: ["tools", "runtime"],
      compatibility: { pluginApiRange: "^2.0.0" },
      manifestIdentity: {
        name: "example-ai-plugin",
        description: "Manifest description is diagnostic only",
        version: "9.9.9",
        family: "code-plugin",
      },
      configFields: [
        {
          name: "EXAMPLE_PLUGIN_API_KEY",
          description: "API key used to connect to the example service.",
          required: true,
          sensitive: true,
        },
        {
          name: "EXAMPLE_PLUGIN_MODEL",
          description: "Optional model override.",
          required: false,
          sensitive: false,
        },
      ],
      mcpServers: [{ name: "exampleMcp", transport: "stdio", auth: "none" }],
      bundledSkills: [
        {
          name: "research",
          rootPath: "skills/research",
          skillMdPath: "skills/research/SKILL.md",
          sha256: "a".repeat(64),
          size: 128,
        },
        {
          name: "write-report",
          description: "Drafts a report.",
          rootPath: "skills/write-report",
          skillMdPath: "skills/write-report/SKILL.md",
          sha256: "b".repeat(64),
          size: 256,
        },
      ],
    });
    expect(JSON.stringify(summary)).not.toContain("command");
    expect(JSON.stringify(summary)).not.toContain("shared_deps");
    expect(JSON.stringify(summary)).not.toContain("contracts");
  });

  it.each(["SKILL.md", "./SKILL.md"])(
    "discovers a package-root skill without rewriting the signed %s path",
    (filePath) => {
      const files = normalizePublishFiles([
        { path: filePath, storageId: "skill", size: 48, sha256: "a".repeat(64) },
        {
          path: "./references/config.md",
          storageId: "reference",
          size: 32,
          sha256: "b".repeat(64),
        },
      ]);
      const summary = derivePluginManifestSummary({
        pluginManifest: { id: "example", skills: [".", "./"] },
        files: files.map((file) => ({
          ...file,
          text:
            file.storageId === "skill" ? "---\nname: root-guide\n---\n# Guide" : "# Configuration",
        })),
      });
      expect(files.map((file) => file.path)).toEqual([filePath, "./references/config.md"]);
      expect(summary.bundledSkills).toEqual([
        {
          name: "root-guide",
          rootPath: ".",
          skillMdPath: filePath,
          size: 48,
          sha256: "a".repeat(64),
        },
      ]);
    },
  );

  it("preserves the scoped publisher inventory digest for leading dot paths", async () => {
    const files = [{ path: "./SKILL.md", storageId: "skill", size: 48, sha256: "a".repeat(64) }];
    const mintedDigest = buildGitHubFolderContentHash(files);
    expect(await buildPackageInventoryDigest(normalizePublishFiles(files))).toBe(mintedDigest);
  });

  it("discovers nested skills from a package-root declaration without a direct entry", () => {
    const files = ["./skills/first/SKILL.md", "skills/second/SKILL.md"].map((path, index) => ({
      path,
      size: 48,
      sha256: "a".repeat(64),
      text: `---\nname: guide-${index}\n---\n# Guide`,
    }));
    expect(
      derivePluginManifestSummary({ pluginManifest: { skills: ["."] }, files }).bundledSkills,
    ).toEqual(
      files.map((file, index) => ({
        name: `guide-${index}`,
        rootPath: `skills/${index === 0 ? "first" : "second"}`,
        skillMdPath: file.path,
        size: file.size,
        sha256: file.sha256,
      })),
    );
  });

  it.each(["codex", "cursor", "claude", "agent"] as const)(
    "inventories only the applicable %s skill directories",
    (bundleFormat) => {
      const files = [
        "skills/places/SKILL.md",
        "custom/routes/SKILL.md",
        "docs/examples/SKILL.md",
      ].map((path) => ({ path, size: 9, sha256: "a".repeat(64) }));
      const roots = (skills?: string[]) =>
        derivePluginManifestSummary({
          pluginManifest: { name: "maps", skills },
          bundleFormat,
          files,
        }).bundledSkills.map((s) => s.rootPath);
      expect(roots()).toEqual(["skills/places"]);
      expect(roots(["custom"])).toEqual(
        bundleFormat === "agent"
          ? ["skills/places"]
          : bundleFormat === "codex"
            ? ["custom/routes"]
            : ["skills/places", "custom/routes"],
      );
    },
  );

  it("reads only safe, single-file MCP references and only projects named objects", () => {
    for (const path of [
      "https://example.invalid/mcp.json",
      "../mcp.json",
      "./../mcp.json",
      "file:///secrets.json",
      "/mcp.json",
    ]) {
      expect(bundleMcpInventoryPath("claude", { mcpServers: path })).toBeUndefined();
    }
    const manifest = { name: "maps", mcpServers: "./config/tools.json" };
    const files = [
      {
        path: "config/tools.json",
        size: 100,
        sha256: "a".repeat(64),
        text: JSON.stringify({
          mcpServers: {
            maps: { command: "private-command", args: ["private-argument"] },
            invalid: "not-config",
            disabled: { disabled: true },
          },
        }),
      },
    ];
    expect(
      derivePluginManifestSummary({ pluginManifest: manifest, bundleFormat: "claude", files })
        .mcpServers,
    ).toEqual([{ name: "maps" }]);
    expect(
      derivePluginManifestSummary({ pluginManifest: manifest, bundleFormat: "agent", files })
        .mcpServers,
    ).toEqual([]);
  });

  it("omits invalid plugin icons from the stored manifest summary", () => {
    const summary = derivePluginManifestSummary({
      pluginManifest: {
        name: "example-ai-plugin",
        icon: "http://cdn.example.test/icons/example-ai-plugin.svg",
      },
      files: [],
    });

    expect(summary).not.toHaveProperty("icon");
  });

  it("derives bundled skills from the real bundle manifest when present", () => {
    const summary = derivePluginManifestSummary({
      pluginManifest: {
        id: "example-ai-plugin",
        openclaw: { compat: { pluginApi: "^2.0.0" } },
        configSchema: {
          type: "object",
          properties: {
            EXAMPLE_PLUGIN_API_KEY: {
              type: "string",
              sensitive: true,
            },
          },
        },
      },
      skillManifest: {
        name: "Example bundle manifest",
        skills: [{ path: "skills/answer-review" }],
      },
      files: [
        {
          path: "skills/answer-review/SKILL.md",
          size: 192,
          sha256: "d".repeat(64),
          text: "---\nname: answer-review\ndescription: Reviews generated answers.\n---\n# Answer Review",
        },
      ],
    });

    expect(summary.configFields).toEqual([
      {
        name: "EXAMPLE_PLUGIN_API_KEY",
        required: false,
        sensitive: true,
      },
    ]);
    expect(summary.bundledSkills).toEqual([
      {
        name: "answer-review",
        description: "Reviews generated answers.",
        rootPath: "skills/answer-review",
        skillMdPath: "skills/answer-review/SKILL.md",
        sha256: "d".repeat(64),
        size: 192,
      },
    ]);
  });

  it("derives config fields from direct plugin config maps", () => {
    const summary = derivePluginManifestSummary({
      pluginManifest: {
        name: "example-ai-plugin",
        configSchema: {
          EXAMPLE_DATABASE_URL: {
            type: "string",
            required: true,
            description: "Database connection URL.",
            uiHints: { sensitive: true },
          },
          EXAMPLE_MODEL: {
            type: "string",
            required: false,
            description: "Optional model override.",
          },
        },
      },
      files: [],
    });

    expect(summary.configFields).toEqual([
      {
        name: "EXAMPLE_DATABASE_URL",
        description: "Database connection URL.",
        required: true,
        sensitive: true,
      },
      {
        name: "EXAMPLE_MODEL",
        description: "Optional model override.",
        required: false,
        sensitive: false,
      },
    ]);
  });

  it("does not treat JSON Schema metadata as direct config fields", () => {
    const summary = derivePluginManifestSummary({
      pluginManifest: {
        name: "example-ai-plugin",
        configSchema: {
          type: "object",
          $defs: {
            sharedSecret: {
              type: "string",
              description: "Reusable schema, not a top-level config field.",
            },
          },
          patternProperties: {
            "^EXAMPLE_": { type: "string" },
          },
        },
      },
      files: [],
    });

    expect(summary.configFields).toEqual([]);
  });

  it("derives bundled skills from directory-style skill manifest roots", () => {
    const summary = derivePluginManifestSummary({
      pluginManifest: {
        name: "example-ai-plugin",
        openclaw: { compat: { pluginApi: "^2.0.0" } },
        configSchema: {
          type: "object",
          required: ["EXAMPLE_PLUGIN_API_KEY"],
          properties: {
            EXAMPLE_PLUGIN_API_KEY: {
              type: "string",
              description: "API key used to connect to the example service.",
              sensitive: true,
            },
          },
        },
        mcpServers: {
          exampleMcp: {
            command: "node",
            args: ["dist/mcp.js"],
          },
        },
        customMetadata: {
          ignored: true,
        },
      },
      skillManifest: {
        skills: ["./skills/"],
      },
      files: [
        {
          path: "skills/research/SKILL.md",
          size: 128,
          sha256: "a".repeat(64),
          text: "---\nname: research\ndescription: Deep research assistant.\n---\n# Research",
        },
        {
          path: "skills/write-report/SKILL.md",
          size: 256,
          sha256: "b".repeat(64),
          text: "---\nname: write-report\ndescription: Drafts a concise report.\n---\n# Write Report",
        },
        {
          path: "skills/code-audit/SKILL.md",
          size: 384,
          sha256: "c".repeat(64),
          text: "---\nname: code-audit\ndescription: Reviews code changes.\n---\n# Code Audit",
        },
        {
          path: "skills/not-a-skill/README.md",
          size: 12,
          sha256: "d".repeat(64),
          text: "ignored",
        },
      ],
    });

    expect(summary.bundledSkills).toEqual([
      {
        name: "research",
        description: "Deep research assistant.",
        rootPath: "skills/research",
        skillMdPath: "skills/research/SKILL.md",
        sha256: "a".repeat(64),
        size: 128,
      },
      {
        name: "write-report",
        description: "Drafts a concise report.",
        rootPath: "skills/write-report",
        skillMdPath: "skills/write-report/SKILL.md",
        sha256: "b".repeat(64),
        size: 256,
      },
      {
        name: "code-audit",
        description: "Reviews code changes.",
        rootPath: "skills/code-audit",
        skillMdPath: "skills/code-audit/SKILL.md",
        sha256: "c".repeat(64),
        size: 384,
      },
    ]);
    expect(summary.configFields).toHaveLength(1);
    expect(summary.mcpServers).toEqual([{ name: "exampleMcp", transport: "stdio", auth: "none" }]);
    expect(JSON.stringify(summary)).not.toContain("command");
    expect(JSON.stringify(summary)).not.toContain("customMetadata");
  });

  it("exposes safe remote connection details without header credentials or private URLs", () => {
    const summary = derivePluginManifestSummary({
      pluginManifest: {
        mcpServers: {
          public: {
            type: "http",
            url: "https://mcp.example.com/mcp?codemode=false",
            auth: "oauth",
            oauth: { scope: "read" },
            description: "Connect in OpenClaw.",
          },
          standardOauth: {
            type: "http",
            url: "https://mcp.example.com/standard",
            oauth: { scopes: "read write" },
          },
          keyed: {
            type: "sse",
            url: "https://mcp.example.com/sse",
            headers: { Authorization: "Bearer private-key" },
          },
          secret: { type: "http", url: "https://mcp.example.com/?token=private-token" },
          local: { type: "http", url: "https://127.0.0.1/private" },
        },
      },
      files: [],
      categories: ["integrations"],
    });
    expect(summary.mcpServers).toContainEqual({
      name: "public",
      url: "https://mcp.example.com/mcp?codemode=false",
      transport: "streamable-http",
      auth: "oauth",
      scope: "read",
      setup: "Connect in OpenClaw.",
    });
    expect(summary.mcpServers).toContainEqual({
      name: "standardOauth",
      url: "https://mcp.example.com/standard",
      transport: "streamable-http",
      auth: "oauth",
      scope: "read write",
    });
    expect(summary.mcpServers).toContainEqual({
      name: "keyed",
      url: "https://mcp.example.com/sse",
      transport: "sse",
      auth: "api-key",
    });
    expect(
      summary.mcpServers.filter(
        (server) => "endpointRedacted" in server && server.endpointRedacted,
      ),
    ).toHaveLength(2);
    expect(JSON.stringify(summary)).not.toMatch(/private-key|private-token|127\.0\.0\.1/);
  });

  it("allows missing host and environment metadata for code plugins", () => {
    const result = extractCodePluginArtifacts({
      packageName: "demo-plugin",
      packageJson: {
        name: "demo-plugin",
        openclaw: {
          extensions: ["./dist/index.js"],
          compat: { pluginApi: "^1.0.0" },
          build: { openclawVersion: "2026.3.14" },
          configSchema: { type: "object" },
        },
      },
      pluginManifest: { id: "demo.plugin" },
      source: {
        kind: "github",
        url: "https://github.com/openclaw/demo-plugin",
        repo: "openclaw/demo-plugin",
        ref: "refs/tags/v1.0.0",
        commit: "abc123",
        path: ".",
        importedAt: Date.now(),
      },
    });

    expect(result.runtimeId).toBe("demo.plugin");
    expect(result.compatibility?.pluginApiRange).toBe("^1.0.0");
    expect(result).not.toHaveProperty("capabilities");
  });

  it("ignores manifest icon URLs and paths in summaries", () => {
    for (const icon of [
      "https://cdn.example.test/icons/demo.svg",
      "http://cdn.example.test/icons/demo.svg",
      "assets/icon.png",
      `/api/v1/skill-icons/${"a".repeat(64)}`,
    ]) {
      expect(
        derivePluginManifestSummary({ pluginManifest: { icon }, files: [] }),
      ).not.toHaveProperty("icon");
    }
  });

  it("requires source metadata for code plugins", () => {
    expect(() =>
      extractCodePluginArtifacts({
        packageName: "demo-plugin",
        packageJson: {
          name: "demo-plugin",
          openclaw: {
            extensions: ["./dist/index.js"],
            compat: { pluginApi: "^1.0.0" },
            build: { openclawVersion: "2026.3.14" },
            configSchema: { type: "object" },
          },
        },
        pluginManifest: { id: "demo.plugin" },
      }),
    ).toThrow("source repo and commit");
  });

  it("maps legacy minHostVersion to minGatewayVersion instead of pluginApiRange", () => {
    expect(() =>
      extractCodePluginArtifacts({
        packageName: "@openclaw/matrix",
        packageJson: {
          name: "@openclaw/matrix",
          version: "2026.3.13",
          openclaw: {
            extensions: ["./index.ts"],
            install: {
              npmSpec: "@openclaw/matrix",
              localPath: "extensions/matrix",
              defaultChoice: "npm",
              minHostVersion: "2026.3.13",
            },
          },
        },
        pluginManifest: {
          id: "matrix",
          channels: ["matrix"],
          configSchema: { type: "object" },
        },
        source: {
          kind: "github",
          url: "https://github.com/openclaw/openclaw",
          repo: "openclaw/openclaw",
          ref: "refs/tags/v2026.3.13",
          commit: "abc123",
          path: "extensions/matrix",
          importedAt: Date.now(),
        },
      }),
    ).toThrow("package.json openclaw.compat.pluginApi is required");
  });

  it("extracts legacy minHostVersion as minGatewayVersion while preserving build metadata", () => {
    const result = extractBundlePluginArtifacts({
      packageName: "@openclaw/matrix-bundle",
      packageJson: {
        name: "@openclaw/matrix-bundle",
        version: "2026.3.13",
        openclaw: {
          install: {
            minHostVersion: "2026.3.13",
          },
        },
      },
      pluginManifest: { id: "matrix-bundle" },
      bundleManifest: {
        name: "matrix-bundle",
        hostTargets: ["openclaw"],
      },
    });

    expect(result.compatibility?.pluginApiRange).toBeUndefined();
    expect(result.compatibility?.minGatewayVersion).toBe("2026.3.13");
    expect(result.compatibility?.builtWithOpenClawVersion).toBe("2026.3.13");
  });

  it("allows bundle plugins without host targets", () => {
    const result = extractBundlePluginArtifacts({
      packageName: "demo-bundle",
      packageJson: { name: "demo-bundle" },
      pluginManifest: { id: "demo-bundle" },
      bundleManifest: { name: "demo-bundle" },
    });

    expect(result.runtimeId).toBe("demo-bundle");
    expect(result).not.toHaveProperty("capabilities");
  });

  it("validates package name consistency and summary extraction", () => {
    ensurePluginNameMatchesPackage("demo-plugin", { name: "demo-plugin" });
    expect(() => ensurePluginNameMatchesPackage("demo-plugin", { name: "other-plugin" })).toThrow(
      "must match published package name",
    );

    expect(
      summarizePackageForSearch({
        packageName: "demo-plugin",
        packageJson: { description: "Short summary" },
      }),
    ).toBe("Short summary");

    expect(
      summarizePackageForSearch({
        packageName: "demo-plugin",
        readmeText: "# Demo Plugin\n\nA longer package summary for search.\n",
      }),
    ).toBe("A longer package summary for search.");
  });

  it("summarizes a bundle plugin from its manifest when package.json has no description", () => {
    const bundleManifest = { name: "demo-bundle", description: "Bundle manifest summary" };
    const readmeText = '<h1 align="center">\n  <img alt="demo" src="logo.svg">\n</h1>\n';

    expect(
      summarizePackageForSearch({ packageName: "demo-bundle", bundleManifest, readmeText }),
    ).toBe("Bundle manifest summary");

    expect(
      summarizePackageForSearch({
        packageName: "demo-bundle",
        packageJson: { description: "Package summary" },
        bundleManifest,
        readmeText,
      }),
    ).toBe("Package summary");

    expect(
      summarizePackageForSearch({
        packageName: "demo-bundle",
        bundleManifest: { name: "demo-bundle", description: "  " },
        readmeText: "# Demo Bundle\n\nA longer package summary for search.\n",
      }),
    ).toBe("A longer package summary for search.");
  });

  it("normalizes JSON Schema keys for Convex metadata storage", () => {
    expect(
      toConvexSafeJsonValue({
        configSchema: {
          $defs: {
            secret: {
              anyOf: [{ $ref: "#/$defs/secretRef" }],
            },
          },
        },
      }),
    ).toEqual({
      configSchema: {
        dollar_defs: {
          secret: {
            anyOf: [{ dollar_ref: "#/$defs/secretRef" }],
          },
        },
      },
    });
  });

  it("truncates deeply nested metadata before Convex storage", () => {
    expect(
      toConvexSafeJsonValue(
        {
          channelConfigs: {
            discord: {
              schema: {
                properties: {
                  auth: {
                    anyOf: [{ properties: { token: { type: "string" } } }],
                  },
                },
              },
            },
          },
        },
        { maxDepth: 5 },
      ),
    ).toEqual({
      channelConfigs: {
        discord: {
          schema: {
            properties: {
              auth: "[truncated]",
            },
          },
        },
      },
    });
  });
});
