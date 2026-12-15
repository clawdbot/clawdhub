/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import { npmPackFixture, npmPackFixtureEntries } from "../packages/clawhub/test/npmPack";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { parseClawPack } from "./lib/clawpack";
import { sha256Hex } from "./lib/hash";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const name = "@maker/source-test";
const version = "1.0.0";
const manifest = (label: string) =>
  `---\nschemaVersion: 1\nagent: { id: source-test, name: ${label} }\ncategories: [productivity]\n---\nInternal guide text.\n`;

async function fixture(archiveName = name, largeBundle = false, legacyScript = false) {
  vi.useFakeTimers();
  const t = convexTest(schema, modules);
  const envelope = (packageName: string) =>
    JSON.stringify({ name: packageName, version, openclaw: { template: "CLAW.md" } });
  const bundle = largeBundle ? "x".repeat(8 * 1024 * 1024) : undefined;
  const script = new Uint8Array([...new TextEncoder().encode("#!/bin/sh\n# caf"), 0xe9]);
  const document = (label: string) =>
    legacyScript
      ? manifest(label).replace(
          "categories:",
          "workspace: { files: [{ source: workspace/run, path: run }] }\ncategories:",
        )
      : manifest(label);
  const archive = npmPackFixture({
    ...(legacyScript ? { "package/workspace/run": script } : {}),
    "package/package.json": envelope(archiveName),
    "package/CLAW.md": document("Exact archive"),
    ...(bundle ? { "package/workspace/bundle.txt": bundle } : {}),
  });
  const parsed = await parseClawPack(archive);
  const archiveBlob = new Blob([Uint8Array.from(archive)]);
  const staged = await t.run(async (ctx) => {
    const actorUserId = await ctx.db.insert("users", { handle: "maker", role: "admin" });
    const storageId = await ctx.storage.store(archiveBlob);
    // Both markers are valid. Only the .tgz, not these individually staged files, binds display.
    const files = [];
    for (const [path, body] of Object.entries({
      "package.json": envelope(name),
      ...(legacyScript ? { "workspace/run": script } : {}),
      "CLAW.md": document(largeBundle ? "Exact archive" : "Staged marker"),
      ...(bundle ? { "workspace/bundle.txt": bundle } : {}),
    })) {
      const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
      files.push({
        path,
        size: bytes.length,
        sha256: await sha256Hex(bytes),
        storageId: await ctx.storage.store(new Blob([body])),
      });
    }
    return { actorUserId, storageId, files };
  });
  const artifact = {
    kind: "npm-pack",
    storageId: staged.storageId,
    sha256: parsed.artifactSha256,
    size: archive.length,
    format: "tgz",
    npmIntegrity: parsed.npmIntegrity,
    npmShasum: parsed.npmShasum,
    npmTarballName: parsed.npmTarballName,
    npmUnpackedSize: parsed.unpackedSize,
    npmFileCount: parsed.fileCount,
  };
  const publish = (overrides: Partial<typeof artifact> = {}) =>
    t.action(internal.packages.publishPackageForUserInternal, {
      actorUserId: staged.actorUserId,
      payload: {
        name,
        family: "template",
        version,
        changelog: "First version",
        expectedArtifactSha256: artifact.sha256,
        files: staged.files,
        artifact: { ...artifact, ...overrides },
      },
    });
  const snapshot = (releaseId: Id<"packageReleases">) =>
    t.run((ctx) =>
      ctx.db
        .query("templateDisplaySnapshots")
        .withIndex("by_release", (q) => q.eq("releaseId", releaseId))
        .unique(),
    );
  return { t, publish, snapshot, artifact, archiveBlob, actorUserId: staged.actorUserId };
}

afterEach(() => {
  vi.useRealTimers();
});

it("rejects a public workspace shebang even with a non-UTF-8 comment", async () => {
  const { publish } = await fixture(name, false, true);
  await expect(publish()).rejects.toThrow("Move this script");
});

it.each([
  ["executable", ["research/scripts/run", "echo hello", 0o755], /scripts\/run: Move this script/],
  ["deep directory", ["template-scripts/" + "x/".repeat(17), ""], /directory depth limit/],
  ["first-run instructions", ["BOOTSTRAP.md", "#!/bin/sh\necho hello"], /Move this script/],
  ["first-run byte order mark", ["BOOTSTRAP.md", "\uFEFF#!/bin/sh\necho hello"], null],
  [
    "numeric skill name",
    ["template-scripts/skills/123/SKILL.md", "#!/bin/sh\necho hello"],
    /A bundled skill already uses/,
  ],
  ["reserved directory", ["template-scripts/aux/", ""], /folder names/],
  ["file as folder", ["template-scripts/scripts/brief.py/empty/", ""], /cannot also be a folder/],
  [
    "mapped ignored source",
    ["template-scripts/node_modules/notes.txt", "Notes"],
    /Keep workspace sources outside/,
  ],
  [
    "ignored asset",
    ["template-scripts/node_modules/tool/data.bin", new Uint8Array([0, 255])],
    null,
  ],
  [
    "byte order mark",
    ["template-scripts/scripts/brief", "\uFEFF#!/bin/sh\necho hello"],
    /Use a script extension/,
  ],
] as const)("checks the exact script archive (%s)", async (scenario, entry, error) => {
  const [path, content, mode] = entry;
  const { t, actorUserId } = await fixture();
  const skillName = scenario === "numeric skill name" ? "123" : "research";
  const workspace =
    scenario === "mapped ignored source"
      ? `workspace: { files: [{ source: ${path}, path: notes.txt }] }\n`
      : "";
  const bytes = npmPackFixtureEntries([
    ["package/package.json", JSON.stringify({ name, version, openclaw: { template: "CLAW.md" } })],
    [
      "package/CLAW.md",
      manifest("Script").replace(
        "categories:",
        workspace + "skills: [{path: research}]\ncategories:",
      ),
    ],
    [
      "package/research/SKILL.md",
      `---\nname: ${skillName}\ndescription: Read sources.\n---\nRead sources.`,
    ],
    ["package/research/scripts/README.md", "Guide", 0o755],
    ["package/" + path, content, mode],
    ["package/template-scripts/scripts/brief.py", "print(1)"],
  ]);
  const artifactStorageId = await t.run((ctx) =>
    ctx.storage.store(new Blob([Uint8Array.from(bytes)])),
  );
  const { payloadJson } = await t.action(internal.packageClawpackNode.prepareClawPackInternal, {
    artifactStorageId,
    metadataJson: JSON.stringify({
      name,
      family: "template",
      version,
      changelog: "First",
      expectedArtifactSha256: await sha256Hex(bytes),
    }),
  });
  const publication = t.action(internal.packages.publishPackageForUserInternal, {
    actorUserId,
    payload: JSON.parse(payloadJson),
  });
  if (error) await expect(publication).rejects.toThrow(error);
  else await expect(publication).resolves.toMatchObject({ publicationStatus: "pending" });
});

it("binds the stored archive's display data to the pending release without exposing it or rebinding on retry", async () => {
  const { t, publish, snapshot, artifact, archiveBlob } = await fixture();
  const result = await publish();
  expect(result).toMatchObject({ publicationStatus: "pending", artifactSha256: artifact.sha256 });
  const saved = await snapshot(result.releaseId);
  expect(saved).toMatchObject({
    releaseId: result.releaseId,
    packageId: result.packageId,
    binding: {
      packageName: name,
      version,
      storageId: artifact.storageId,
      sha256: artifact.sha256,
      npmIntegrity: artifact.npmIntegrity,
      npmShasum: artifact.npmShasum,
      size: archiveBlob.size,
    },
    data: {
      manifestPath: "CLAW.md",
      templateManifestSummary: { agent: { name: "Exact archive" } },
      contents: { instructions: [{ name: "SOUL.md", source: "CLAW.md#body" }] },
    },
  });
  expect(JSON.stringify(saved)).not.toContain("Internal guide text");
  expect(
    await t.query(internal.packages.getPublicTemplateInventoryInternal, { name, version }),
  ).toBeNull();
  const secondStorageId = await t.run((ctx) => ctx.storage.store(archiveBlob));
  expect(await publish({ storageId: secondStorageId })).toEqual(result);
  expect(await snapshot(result.releaseId)).toEqual(saved);
});

it("captures the first pending Template even when its reserved name still has a plugin family", async () => {
  const { t, publish, snapshot, actorUserId } = await fixture();
  await t.mutation(internal.packages.reservePackageNameInternal, {
    name,
    actorUserId,
    ownerUserId: actorUserId,
  });
  const result = await publish();
  expect(result.publicationStatus).toBe("pending");
  expect(await t.run((ctx) => ctx.db.get(result.packageId))).toMatchObject({
    family: "code-plugin",
    channel: "private",
  });
  expect(await snapshot(result.releaseId)).toMatchObject({
    data: { templateManifestSummary: { agent: { name: "Exact archive" } } },
  });
  expect(
    await t.query(internal.packages.getPublicTemplateInventoryInternal, { name, version }),
  ).toBeNull();
});

it("accepts a Template beyond inventory capacity without giving the pending release public access", async () => {
  const { t, publish, snapshot } = await fixture(name, true);
  const result = await publish();
  expect(result.publicationStatus).toBe("pending");
  expect(await snapshot(result.releaseId)).toBeNull();
  expect(await t.run((ctx) => ctx.db.get(result.releaseId))).toMatchObject({
    extractedPackageJson: { name, version, openclaw: { template: "CLAW.md" } },
    clawManifestSummary: { schemaVersion: 1 },
  });
  expect(await t.query(internal.packages.getPublicTemplateInventoryInternal, { name })).toBeNull();
});

it("keeps publication compatible but writes no display snapshot for a different archive envelope", async () => {
  const { publish, snapshot } = await fixture("@maker/another-template");
  const result = await publish();
  expect(result.publicationStatus).toBe("pending");
  expect(await snapshot(result.releaseId)).toBeNull();
});
