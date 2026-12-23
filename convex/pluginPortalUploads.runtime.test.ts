/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, expect, it, vi } from "vitest";
import { npmPackFixture } from "../packages/clawhub/test/npmPack";
import { api, internal } from "./_generated/api";
import { sha256Hex } from "./lib/hash";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const metadata = {
  name: "portal-demo",
  version: "1.0.0",
  family: "bundle-plugin",
  changelog: "Initial release",
};
const contents = {
  ".codex-plugin/plugin.json": strToU8(
    JSON.stringify({ name: metadata.name, version: metadata.version }),
  ),
  ".cursor-plugin/plugin.json": strToU8(JSON.stringify({ name: "cursor-demo" })),
  ".claude-plugin/plugin.json": strToU8(JSON.stringify({ name: "claude-demo" })),
  "README.md": strToU8("# Portal demo"),
  "payload.bin": new Uint8Array([0, 255, 3]),
};

async function fixture(archive = zipSync(contents), format: "zip" | "tgz" = "zip") {
  vi.useFakeTimers();
  vi.stubEnv("OPENAI_API_KEY", "");
  const t = convexTest(schema, modules);
  const [userId, otherId] = await t.run(async (ctx) => [
    await ctx.db.insert("users", { role: "admin", handle: "plugin-portal" }),
    await ctx.db.insert("users", { role: "user", handle: "other-portal" }),
  ]);
  const viewer = t.withIdentity({ subject: userId });
  const input = {
    format,
    size: archive.length,
    sha256: await sha256Hex(archive),
    reference: crypto.randomUUID(),
  };
  const { ticket, uploadUrl, contentType } = await viewer.mutation(
    api.pluginPortalUploads.begin,
    input,
  );
  const store = (type: string, bytes = archive) =>
    t.run((ctx) => ctx.storage.store(new Blob([Uint8Array.from(bytes)], { type })));
  const storageId = await store(contentType);
  const publish = (id = storageId, overrides = {}) =>
    viewer.action(api.pluginPortalUploads.publish, {
      ticket,
      storageId: id,
      metadata: { ...metadata, ...overrides },
    });
  return {
    t,
    input,
    ticket,
    uploadUrl,
    contentType,
    archive,
    userId,
    otherId,
    viewer,
    storageId,
    store,
    publish,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

// Drive the real release finalizer with synthetic clean scanner results, without external workers.
async function finalizeAndRead(
  f: Awaited<ReturnType<typeof fixture>>,
  receipt: Awaited<ReturnType<typeof f.publish>>,
) {
  const token = "portal-fixture-worker";
  vi.stubEnv("SECURITY_SCAN_WORKER_TOKEN", token);
  expect(receipt.attemptId).toBeDefined();
  const claim = (await f.t.action(api.publishAttempts.claimPrePublicationChecks, {
    token,
    attemptId: receipt.attemptId,
  })) as { claimId: string; artifactFingerprint: string };
  await f.t.action(api.publishAttempts.completePrePublicationChecks, {
    token,
    attemptId: receipt.attemptId!,
    claimId: claim.claimId,
    artifactFingerprint: claim.artifactFingerprint,
    trufflehog: { status: "clean" },
    clawscan: { status: "clean" },
    clawscanAnalysis: { status: "clean", verdict: "benign", checkedAt: Date.now() },
    aigAnalysis: { status: "clean", issueCount: 0, findings: [], checkedAt: Date.now() },
  });
  const published = await f.t.query(api.packages.getVersionByName, {
    name: receipt.packageName,
    version: receipt.version,
  });
  if (!published || !("pluginManifestSummary" in published.version))
    throw new Error("Expected public plugin release");
  return { ...published, version: published.version };
}

const agentSchema = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const bundleIdentity = {
  name: "atlas-tools",
  version: metadata.version,
  description: "Tools for building maps.",
  keywords: ["maps", "geospatial"],
};
const mapInterface = {
  displayName: "Atlas Studio",
  shortDescription: "Build interactive maps.",
  longDescription: "Use routing and geocoding to build location-aware applications.",
  defaultPrompt: ["Find places near me.", "Plan a route."],
};
const richPresentation = {
  displayName: "Atlas Studio",
  shortDescription: "Build interactive maps.",
  longDescription: "Use routing and geocoding to build location-aware applications.",
};
const jsonFile = (value: unknown) => strToU8(JSON.stringify(value));

it("exposes service links from companion manifests without changing the selected bundle format", async () => {
  const f = await fixture(
    zipSync({
      "openclaw.plugin.json": jsonFile({
        id: "native-companion",
        homepage: "https://native.example/",
        privacyPolicyUrl: "http://insecure.example/privacy",
      }),
      ".codex-plugin/plugin.json": jsonFile({
        ...bundleIdentity,
        interface: {
          websiteURL: "https://codex.example/",
          privacyPolicyURL: "https://codex.example/privacy",
        },
      }),
      ".claude-plugin/plugin.json": jsonFile({
        ...bundleIdentity,
        termsOfServiceURL: "https://claude.example/terms",
      }),
      "plugin.json": jsonFile({
        ...bundleIdentity,
        $schema: agentSchema,
        homepage: "https://agent.example/",
      }),
    }),
  );
  const published = await finalizeAndRead(f, await f.publish());
  expect(published.version.bundleManifestFormat).toBe("codex");
  const links = {
    homepage: "https://native.example/",
    privacyPolicyUrl: "https://codex.example/privacy",
    termsOfServiceUrl: "https://claude.example/terms",
  };
  expect(published.version.pluginManifestSummary).toMatchObject(links);
  registerRateLimiter(f.t, "rateLimiterV2");
  vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
  for (const path of ["detail", "versions/1.0.0"]) {
    const response = await f.t.fetch(`/api/v1/packages/${metadata.name}/${path}`);
    expect(response.status).toBe(200);
    expect((await response.json()).version.pluginManifestSummary).toMatchObject(links);
  }
});

it.each([
  {
    format: "agent",
    path: "plugin.json",
    manifest: {
      ...bundleIdentity,
      $schema: agentSchema,
      extensions: { "com.openai": { interface: mapInterface } },
    },
    presentation: richPresentation,
    prompts: mapInterface.defaultPrompt,
  },
  {
    format: "codex",
    path: ".codex-plugin/plugin.json",
    manifest: { ...bundleIdentity, interface: mapInterface },
    presentation: richPresentation,
    prompts: mapInterface.defaultPrompt,
  },
  {
    format: "claude",
    path: ".claude-plugin/plugin.json",
    manifest: { ...bundleIdentity, displayName: "Atlas for Claude" },
    presentation: { displayName: "Atlas for Claude", shortDescription: "Tools for building maps." },
    prompts: undefined,
  },
  {
    format: "cursor",
    path: ".cursor-plugin/plugin.json",
    manifest: bundleIdentity,
    presentation: { displayName: "atlas-tools", shortDescription: "Tools for building maps." },
    prompts: undefined,
  },
])(
  "publishes $format presentation without changing release identity or archive bytes",
  async ({ format, path, manifest, presentation, prompts }) => {
    const f = await fixture(
      zipSync({ [path]: jsonFile(manifest), "README.md": strToU8("# A different README title") }),
    );
    const receipt = await f.publish();
    const published = await finalizeAndRead(f, receipt);
    const archive = await f.t.run(async (ctx) => {
      const release = (await ctx.db.get(receipt.releaseId))!;
      const blob = (await ctx.storage.get(release.clawpackStorageId!))!;
      return blob.arrayBuffer();
    });
    expect(published?.package).toMatchObject({
      name: metadata.name,
      displayName: presentation.displayName,
      summary: presentation.shortDescription,
      topics: ["maps", "geospatial"],
      runtimeId: "atlas-tools",
    });
    expect(published.version).toMatchObject({
      bundleManifestFormat: format,
      summary: presentation.shortDescription,
      runtimeId: "atlas-tools",
      clawpackSha256: f.input.sha256,
    });
    expect(published?.version.pluginManifestSummary?.presentation).toEqual(presentation);
    expect(published?.version.pluginManifestSummary?.recommendedPrompts).toEqual(prompts);
    expect(new Uint8Array(archive)).toEqual(f.archive);
  },
);

it("keeps explicit listing fields and native recommended prompts ahead of bundle defaults", async () => {
  const f = await fixture(
    zipSync({
      ".codex-plugin/plugin.json": jsonFile({ ...bundleIdentity, interface: mapInterface }),
      "openclaw.plugin.json": jsonFile({
        id: "native-companion",
        recommendedPrompts: ["Check map coverage."],
      }),
    }),
  );
  const { packageId, releaseId } = await f.publish(f.storageId, {
    displayName: "Publisher's Atlas",
    topics: ["cartography"],
  });
  const [pkg, release] = await f.t.run(
    async (ctx) => [await ctx.db.get(packageId), await ctx.db.get(releaseId)] as const,
  );
  expect(pkg).toMatchObject({
    displayName: "Publisher's Atlas",
    topics: ["cartography"],
    runtimeId: "atlas-tools",
  });
  expect(release?.pluginManifestSummary?.presentation).toEqual({
    ...richPresentation,
    displayName: "Publisher's Atlas",
  });
  expect(release?.pluginManifestSummary?.recommendedPrompts).toEqual(["Check map coverage."]);
});

it("does not import bundled presentation into a native code-plugin release", async () => {
  const f = await fixture(
    zipSync({
      "package.json": jsonFile({
        name: metadata.name,
        version: metadata.version,
        description: "Native package description.",
        openclaw: {
          extensions: ["./index.js"],
          compat: { pluginApi: ">=2026.3.24" },
          build: { openclawVersion: "2026.3.24" },
        },
      }),
      "openclaw.plugin.json": jsonFile({
        id: "native-atlas",
        configSchema: { type: "object" },
        recommendedPrompts: ["Use the native map tool."],
      }),
      "index.js": strToU8("export default {}"),
      ".codex-plugin/plugin.json": jsonFile({ ...bundleIdentity, interface: mapInterface }),
    }),
  );
  const { packageId, releaseId } = await f.publish(f.storageId, {
    family: "code-plugin",
    displayName: "Native Atlas",
    source: {
      kind: "github",
      url: "https://github.com/example/atlas",
      repo: "example/atlas",
      ref: "refs/tags/v1.0.0",
      commit: "a".repeat(40),
      path: ".",
      importedAt: Date.now(),
    },
  });
  const [pkg, release] = await f.t.run(
    async (ctx) => [await ctx.db.get(packageId), await ctx.db.get(releaseId)] as const,
  );
  expect(pkg).toMatchObject({
    displayName: "Native Atlas",
    summary: "Native package description.",
    runtimeId: "native-atlas",
  });
  expect(pkg?.topics).toBeUndefined();
  expect(release?.pluginManifestSummary?.presentation).toBeUndefined();
  expect(release?.pluginManifestSummary?.recommendedPrompts).toEqual(["Use the native map tool."]);
});

it("inventories Agent's conventional skills and exposes only names from its root mcp.json", async () => {
  const skill = strToU8(
    "---\nname: route-planning\ndescription: Plan multi-stop routes.\n---\n# Route planning\n",
  );
  const f = await fixture(
    zipSync({
      "plugin.json": jsonFile({ $schema: agentSchema, ...bundleIdentity }),
      "skills/route-planning/SKILL.md": skill,
      "docs/example/SKILL.md": strToU8("# Not an installed skill"),
      "mcp.json": jsonFile({
        $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
        mcpServers: {
          routes: {
            type: "stdio",
            command: "node",
            args: ["private-script.mjs"],
            env: { TOKEN: "private-test-value" },
          },
          places: {
            type: "streamable-http",
            url: "https://maps.example.test/mcp",
            headers: { Authorization: "private-header-value" },
          },
        },
      }),
    }),
  );
  const published = await finalizeAndRead(f, await f.publish());
  const summary = published?.version.pluginManifestSummary;
  expect(summary?.bundledSkills).toEqual([
    {
      name: "route-planning",
      description: "Plan multi-stop routes.",
      rootPath: "skills/route-planning",
      skillMdPath: "skills/route-planning/SKILL.md",
      size: skill.length,
      sha256: await sha256Hex(skill),
    },
  ]);
  expect(summary?.mcpServers).toEqual([{ name: "places" }, { name: "routes" }]);
  expect(JSON.stringify(published)).not.toMatch(
    /private-(?:test|header)-value|private-script|maps\.example\.test/,
  );
});

it.each([
  { name: "atlas-tools" },
  { $schema: "https://example.test/plugin.schema.json", name: "atlas-tools" },
  { $schema: agentSchema, name: " " },
])("rejects a root plugin.json without a valid Agent schema and name: %j", async (manifest) => {
  const f = await fixture(zipSync({ "plugin.json": jsonFile(manifest) }));
  await expect(f.publish()).rejects.toThrow("requires a supported bundle manifest");
  expect(await f.t.run((ctx) => ctx.db.query("packageReleases").collect())).toEqual([]);
});

it("hosts a valid local PNG declared by a Codex interface without using a remote icon URL", async () => {
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected network call"));
  const png = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    ),
    (c) => c.charCodeAt(0),
  );
  const f = await fixture(
    zipSync({
      ".codex-plugin/plugin.json": jsonFile({
        ...bundleIdentity,
        interface: {
          ...mapInterface,
          composerIcon: "https://example.invalid/remote.png",
          logo: "./media/atlas.png",
        },
      }),
      "media/atlas.png": png,
    }),
  );
  const { packageId, releaseId } = await f.publish();
  const icon = "/api/v1/skill-icons/" + (await sha256Hex(png));
  const [pkg, release] = await f.t.run(
    async (ctx) => [await ctx.db.get(packageId), await ctx.db.get(releaseId)] as const,
  );
  expect(pkg?.icon).toBe(icon);
  expect(release?.icon).toBe(icon);
  expect(release?.pluginManifestSummary?.icon).toBe(icon);
  expect(fetcher).not.toHaveBeenCalled();
});

it("publishes a no-package.json bundle from a single tagged blob; retry returns the same pending receipt and inventory", async () => {
  const f = await fixture();
  const receipt = await f.publish();
  expect(receipt).toMatchObject({
    ok: true,
    status: "pending",
    packageName: metadata.name,
    version: metadata.version,
    attemptId: expect.any(String),
  });
  const read = () =>
    f.t.run(async (ctx) => ({
      releases: await ctx.db.query("packageReleases").collect(),
      attempts: await ctx.db.query("publishAttempts").collect(),
      blobs: await ctx.db.system.query("_storage").collect(),
    }));
  const initial = await read();
  expect(initial.releases).toHaveLength(1);
  expect(initial.attempts).toHaveLength(1);
  const release = initial.releases[0];
  expect(release.extractedPackageJson).toBeUndefined();
  expect(release.normalizedBundleManifest).toMatchObject({ name: metadata.name });
  expect(release.files.map((file) => file.path).sort()).toEqual(Object.keys(contents).sort());
  expect(initial.attempts[0].files?.map((file) => file.path).sort()).toEqual(
    Object.keys(contents).sort(),
  );
  for (const file of release.files) {
    const bytes = contents[file.path as keyof typeof contents];
    expect(file.sha256).toBe(await sha256Hex(bytes));
    expect(file.size).toBe(bytes.length);
  }
  expect(await f.publish()).toEqual(receipt);
  expect(await read()).toEqual(initial);
  await expect(f.publish(f.storageId, { version: "1.0.1" })).rejects.toThrow(
    "another archive or release",
  );
  await f.t.run((ctx) => ctx.db.patch(f.ticket, { expirationTime: Date.now() - 1 }));
  await f.t.mutation(internal.pluginPortalUploads.expire, { ticket: f.ticket });
  expect(await f.t.run((ctx) => ctx.storage.get(f.storageId))).toBeNull();
  expect(
    await f.t.run(async (ctx) =>
      sha256Hex(
        new Uint8Array(await (await ctx.storage.get(release.clawpackStorageId!))!.arrayBuffer()),
      ),
    ),
  ).toEqual(f.input.sha256);
});

const agentSchemaV11 = "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json";
const agentFile = strToU8(
  JSON.stringify({ $schema: agentSchemaV11, name: "agent-demo", version: "1.0.0" }),
);

it("omits listing links for unrecognized, invalid, or oversized companion sources", async () => {
  const f = await fixture(
    zipSync({
      "package.json": jsonFile({ name: metadata.name, homepage: "https://repository.example/" }),
      ".cursor-plugin/plugin.json": jsonFile({
        ...bundleIdentity,
        homepage: "https://cursor.example/",
      }),
      ".claude-plugin/plugin.json": jsonFile({
        homepage: "https://oversized.example/",
        pad: "x".repeat(256 * 1024),
      }),
      "plugin.json": jsonFile({
        name: "unrelated",
        privacyPolicyUrl: "https://unrelated.example/policy",
      }),
      "openclaw.plugin.json": jsonFile({ termsOfServiceUrl: "/terms" }),
    }),
  );
  const published = await finalizeAndRead(f, await f.publish());
  expect(published.version.bundleManifestFormat).toBe("cursor");
  const summary = published.version.pluginManifestSummary;
  expect(summary).toBeDefined();
  expect(summary).not.toHaveProperty("homepage");
  expect(summary).not.toHaveProperty("privacyPolicyUrl");
  expect(summary).not.toHaveProperty("termsOfServiceUrl");
});

it("accepts best-effort links on standalone Agent releases without marking nonconformant bytes portable", async () => {
  const f = await fixture(
    zipSync({
      "plugin.json": jsonFile({
        $schema: agentSchemaV11,
        name: "agent-demo",
        homepage: false,
        privacyPolicyURL: "https://agent.example/privacy",
        termsOfServiceUrl: "not-an-https-link",
      }),
    }),
  );
  const { version } = await finalizeAndRead(f, await f.publish());
  expect(version.pluginManifestSummary).toMatchObject({
    privacyPolicyUrl: "https://agent.example/privacy",
  });
  expect(version.pluginManifestSummary).not.toHaveProperty("homepage");
  expect(version.pluginManifestSummary).not.toHaveProperty("termsOfServiceUrl");
  expect(version.agentPluginSchema).toBeUndefined();
});

it("preserves legacy 1.0 publication without advertising invalid extensions as portable", async () => {
  const f = await fixture(
    zipSync({
      "plugin.json": jsonFile({ $schema: agentSchema, ...bundleIdentity, interface: mapInterface }),
    }),
  );
  const receipt = await f.publish();
  const release = await f.t.run((ctx) => ctx.db.get(receipt.releaseId));
  expect(release?.bundleManifestFormat).toBe("agent");
  expect(release?.agentPluginSchema).toBeUndefined();
});

it("admits standalone Agent Plugins through the pending bundle workflow", async () => {
  const f = await fixture(zipSync({ "plugin.json": agentFile }));
  const receipt = await f.publish(f.storageId, { bundle: { format: "agent" } });
  expect(receipt.status).toBe("pending");
  expect(await f.t.run((ctx) => ctx.db.get(receipt.releaseId))).toMatchObject({
    pluginFamily: "bundle-plugin",
    bundleManifestFormat: "agent",
    agentPluginSchema: agentSchemaV11,
    runtimeId: "agent-demo",
    normalizedBundleManifest: { name: "agent-demo" },
  });
});

it("keeps native identity when a packed code plugin also ships an Agent Plugins manifest", async () => {
  const f = await fixture(
    npmPackFixture({
      "package/package.json": JSON.stringify({
        name: metadata.name,
        version: metadata.version,
        homepage: "https://package.example/",
        type: "module",
        openclaw: {
          extensions: ["./dist/index.js"],
          compat: { pluginApi: ">=2026.3.24" },
          build: { openclawVersion: "2026.3.24" },
        },
      }),
      "package/openclaw.plugin.json": JSON.stringify({
        id: metadata.name,
        configSchema: { type: "object" },
      }),
      "package/dist/index.js": "export default function register() {}",
      "package/.codex-plugin/plugin.json": "malformed companion",
      "package/plugin.json": JSON.stringify({
        $schema: agentSchemaV11,
        name: "agent-demo",
        homepage: "https://agent.example/",
        termsOfServiceUrl: "https://agent.example/terms",
      }),
    }),
    "tgz",
  );
  const receipt = await f.publish(f.storageId, {
    family: "code-plugin",
    source: {
      kind: "github",
      url: "https://github.com/openclaw/portal-demo",
      repo: "openclaw/portal-demo",
      ref: "main",
      commit: "a".repeat(40),
      path: ".",
      importedAt: Date.now(),
    },
  });
  const release = await f.t.run((ctx) => ctx.db.get(receipt.releaseId));
  expect(release).toMatchObject({
    pluginFamily: "code-plugin",
    runtimeId: metadata.name,
    agentPluginSchema: agentSchemaV11,
    pluginManifestSummary: {
      homepage: "https://agent.example/",
      termsOfServiceUrl: "https://agent.example/terms",
    },
  });
  expect(release?.bundleManifestFormat).toBeUndefined();
});

it("rejects an invalid standalone manifest even if the publisher claims the format", async () => {
  const f = await fixture(
    zipSync({
      "plugin.json": strToU8(JSON.stringify({ $schema: agentSchemaV11, name: "INVALID" })),
    }),
  );
  await expect(f.publish(f.storageId, { bundle: { format: "agent" } })).rejects.toThrow(
    "Agent Plugins schema",
  );
});

it.each([
  ["plugin.json", agentFile, agentSchemaV11],
  ["nested/plugin.json", agentFile, undefined],
  ["plugin.json", strToU8("not JSON"), undefined],
  ["plugin.json", new Uint8Array(256 * 1024 + 1), undefined],
] as const)("keeps Codex precedence with companion %s (%#)", async (path, bytes, expected) => {
  const f = await fixture(zipSync({ ...contents, [path]: bytes }));
  const receipt = await f.publish();
  const release = await f.t.run((ctx) => ctx.db.get(receipt.releaseId));
  expect(release).toMatchObject({ bundleManifestFormat: "codex", runtimeId: metadata.name });
  expect(release?.agentPluginSchema).toBe(expected);
});

it("backfills only published, verified plugin roots and can resume or safely repeat", async () => {
  const f = await fixture(zipSync({ ...contents, "plugin.json": agentFile }));
  const { releaseId } = await f.publish();
  const run = internal.migrations.runAgentPluginBackfillPage;
  await f.t.run(async (ctx) => {
    await ctx.db.patch(releaseId, { agentPluginSchema: undefined });
  });
  expect(await f.t.action(run, {})).toMatchObject({ scanned: 1, candidates: 0 });
  await f.t.run(async (ctx) => {
    await ctx.db.patch(releaseId, { publicationStatus: "published" });
    const { _id, _creationTime, ...release } = (await ctx.db.get(releaseId))!;
    const root = release.files.find((file) => file.path === "plugin.json")!;
    await ctx.db.insert("packageReleases", {
      ...release,
      version: "0.9.0",
      createdAt: release.createdAt + 1,
      files: [{ ...root, sha256: "wrong" }],
    });
    await ctx.db.insert("packageReleases", {
      ...release,
      version: "0.8.0",
      createdAt: release.createdAt + 2,
      files: [{ ...root, path: "nested/plugin.json" }],
    });
  });
  const first = await f.t.action(run, { limit: 1 });
  expect(first).toMatchObject({
    dryRun: true,
    scanned: 1,
    candidates: 1,
    matched: 1,
    patched: 0,
    isDone: false,
  });
  expect(await f.t.action(run, { cursor: first.continueCursor })).toMatchObject({
    scanned: 2,
    matched: 0,
    candidates: 1,
    missingOrMismatched: 1,
    isDone: true,
  });
  await expect(f.t.action(run, { dryRun: false })).rejects.toThrow("confirm");
  const before = await f.t.run((ctx) => ctx.db.get(releaseId));
  expect(before?.agentPluginSchema).toBeUndefined();
  const apply = { dryRun: false, confirm: "backfill-agent-plugins" };
  expect(await f.t.action(run, apply)).toMatchObject({ matched: 1, patched: 1, isDone: true });
  expect(await f.t.run((ctx) => ctx.db.get(releaseId))).toEqual({
    ...before,
    agentPluginSchema: agentSchemaV11,
  });
  expect(await f.t.action(run, apply)).toMatchObject({ matched: 0, patched: 0 });
});

it("wraps a competing package/ companion so the installer and scanner share a single root", async () => {
  const files = { ...contents, "package/notes.txt": strToU8("unchanged companion") };
  const f = await fixture(zipSync(files));
  const receipt = await f.publish();
  const release = await f.t.run((ctx) => ctx.db.get(receipt.releaseId));
  expect(release?.files.map((file) => file.path).sort()).toEqual(Object.keys(files).sort());
  expect(release?.clawpackSha256).not.toBe(f.input.sha256);
  const download = await f.t.run(async (ctx) =>
    (await ctx.storage.get(release!.clawpackStorageId!))!.arrayBuffer(),
  );
  const packed = unzipSync(new Uint8Array(download));
  expect(Object.keys(packed).sort()).toEqual(
    Object.keys(files)
      .map((path) => "package/" + path)
      .sort(),
  );
  for (const [path, bytes] of Object.entries(files))
    expect(packed["package/" + path]).toEqual(bytes);
});

it("a second archive with identical file inventory but different container bytes cannot claim the earlier receipt", async () => {
  const f = await fixture();
  const receipt = await f.publish();
  const archive = zipSync(contents, { level: 0 });
  const sha256 = await sha256Hex(archive);
  expect(sha256).not.toEqual(f.input.sha256);
  const second = await f.viewer.mutation(api.pluginPortalUploads.begin, {
    ...f.input,
    sha256,
    size: archive.length,
  });
  const storageId = await f.store(second.contentType, archive);
  await expect(
    f.viewer.action(api.pluginPortalUploads.publish, {
      ticket: second.ticket,
      storageId,
      metadata,
    }),
  ).rejects.toThrow("already exists");
  expect(await f.t.run((ctx) => ctx.db.query("packageReleases").collect())).toHaveLength(1);
  expect(await f.publish()).toEqual(receipt);
});

it.each([true, false])(
  "retains exact supported npm tarballs without inventing npm metadata for plain bundle tarballs: npm=%s",
  async (npm) => {
    const archive = npmPackFixture({
      "package/.codex-plugin/plugin.json": JSON.stringify({
        name: metadata.name,
        version: metadata.version,
      }),
      ...(npm
        ? {
            "package/package.json": JSON.stringify({
              name: metadata.name,
              version: metadata.version,
              scripts: { prepare: "exit 97" },
            }),
          }
        : {}),
    });
    const f = await fixture(archive, "tgz");
    const result = await f.publish();
    const release = await f.t.run((ctx) => ctx.db.get(result.releaseId));
    expect(release?.artifactKind).toBe(npm ? "npm-pack" : "legacy-zip");
    expect(release?.files.some((file) => file.path === "package.json")).toBe(npm);
    if (npm) expect(release?.clawpackSha256).toBe(f.input.sha256);
    else expect(release?.npmIntegrity).toBeUndefined();
    expect(await f.publish()).toEqual(result);
  },
);

it("requires an active actor, immutable upload metadata and possession of this ticket's storage tag", async () => {
  const f = await fixture();
  await expect(f.t.mutation(api.pluginPortalUploads.begin, f.input)).rejects.toThrow(
    "Unauthorized",
  );
  await expect(
    f.t.withIdentity({ subject: f.otherId }).action(api.pluginPortalUploads.publish, {
      ticket: f.ticket,
      storageId: f.storageId,
      metadata,
    }),
  ).rejects.toThrow("unavailable");
  // The right bytes/digest, storage id and public support reference do not establish ownership.
  const cliTicket = await f.t.run((ctx) =>
    ctx.db.insert("packagePublishUploadTickets", {
      kind: "user",
      userId: f.otherId,
      createdAt: Date.now() - 1000,
      expiresAt: Date.now() + 1000,
    }),
  );
  await expect(
    f.t.mutation(internal.uploads.consumePackagePublishUploadTicketInternal, {
      uploadTicket: cliTicket,
      storageId: f.storageId,
      auth: { kind: "user", userId: f.otherId },
    }),
  ).rejects.toThrow("original portal upload ticket");
  const wrongTag = await f.store("application/zip");
  await expect(f.publish(wrongTag)).rejects.toThrow("does not match this upload ticket");
  const wrongHash = await f.store(f.contentType, new Uint8Array(f.archive.length));
  await expect(f.publish(wrongHash)).rejects.toThrow("does not match this upload ticket");
  await expect(
    f.publish(f.storageId, { files: [], artifact: { storageId: wrongTag } }),
  ).rejects.toThrow();
  expect(await f.t.run((ctx) => ctx.db.get(f.ticket))).not.toHaveProperty("storageId");
});

it("holds a single release claim and preserves the uploaded archive after a release error", async () => {
  const f = await fixture();
  const target = JSON.stringify(["", metadata.family, metadata.name, metadata.version]);
  const claimArgs = { ticket: f.ticket, storageId: f.storageId, userId: f.userId, target };
  const claimed = await f.t.mutation(internal.pluginPortalUploads.claim, claimArgs);
  expect(claimed.claimUntil).toBeTypeOf("number");
  await expect(f.publish()).rejects.toThrow("already being submitted");
  await f.t.mutation(internal.pluginPortalUploads.finish, {
    ticket: f.ticket,
    claimUntil: claimed.claimUntil!,
  });
  // Real publisher account age gate, not a simulated transport failure.
  await f.t.run((ctx) => ctx.db.patch(f.userId, { role: "user", githubCreatedAt: Date.now() }));
  await expect(f.publish()).rejects.toThrow("14 days");
  expect(await f.t.run((ctx) => ctx.db.query("packageReleases").collect())).toEqual([]);
  expect(
    await f.t.run(async (ctx) =>
      (await ctx.db.system.query("_storage").collect()).map((blob) => blob._id),
    ),
  ).toEqual([f.storageId]);
  await f.t.run((ctx) => ctx.db.patch(f.userId, { githubCreatedAt: Date.now() - 20 * 86_400_000 }));
  expect(await f.publish()).toMatchObject({ status: "pending" });
});

it("rejects an invalid archive and reclaims the bound input on expiry without adopting unrelated blobs", async () => {
  const f = await fixture(new Uint8Array([3, 4, 5]));
  await expect(f.publish()).rejects.toThrow();
  const other = await f.store("application/zip");
  expect(await f.t.run((ctx) => ctx.db.query("publishAttempts").collect())).toEqual([]);
  await f.t.run((ctx) => ctx.db.patch(f.ticket, { expirationTime: Date.now() - 1 }));
  await expect(f.publish()).rejects.toThrow("expired");
  await f.t.mutation(internal.pluginPortalUploads.expire, { ticket: f.ticket });
  expect(await f.t.run((ctx) => ctx.storage.get(f.storageId))).toBeNull();
  expect(await f.t.run(async (ctx) => Boolean(await ctx.storage.get(other)))).toBe(true);
});
