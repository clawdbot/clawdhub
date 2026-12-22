/* @vitest-environment node */
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAuthTokenModuleMocks,
  createHttpModuleMocks,
  createRegistryModuleMocks,
  createUiModuleMocks,
  makeGlobalOpts,
} from "../../../test/cliCommandTestKit.js";
import { buildGitHubFolderContentHash, hashFileInventory } from "../../fileInventory.js";
import { listManualSkills, readLockfile, readSkillOrigin } from "../../skills.js";

const http = createHttpModuleMocks();
const auth = createAuthTokenModuleMocks();
const registry = createRegistryModuleMocks();
const ui = createUiModuleMocks();
vi.mock("../../http.js", () => http.moduleFactory());
vi.mock("../authToken.js", () => auth.moduleFactory());
vi.mock("../registry.js", () => registry.moduleFactory());
vi.mock("../ui.js", () => ui.moduleFactory());
const { cmdInstall, cmdUpdate } = await import("./skills.js");

const sourceRef = "skills-sh:fixture/repo/demo";
const commit = "a".repeat(40);
const skill = "---\nname: demo\ndescription: Inert test fixture.\n---\n";
const files = {
  "SKILL.md": skill,
  ".gitignore": "ignored.txt\n",
  ".hidden": "hidden file",
  "ignored.txt": "gitignored file",
  "node_modules/fixture/index.js": "/* inert fixture */",
};
let workdir: string;

function contentHash(contents: Record<string, string>) {
  return buildGitHubFolderContentHash(
    hashFileInventory(
      Object.entries(contents).map(([relPath, value]) => ({
        relPath,
        bytes: strToU8(value),
      })),
    ),
  );
}

function serve(
  contents: Record<string, string>,
  approvedHash = contentHash(contents),
  scanned = true,
) {
  http.apiRequest.mockResolvedValue({
    ok: true,
    slug: sourceRef,
    installKind: "github",
    github: {
      repo: "fixture/repo",
      path: "skills/demo",
      commit,
      contentHash: approvedHash,
      sourceUrl: `https://github.com/fixture/repo/tree/${commit}/skills/demo`,
    },
    provenance: { source: "skills.sh", reference: sourceRef },
    trust: {
      clawhubScan: scanned ? "scanned" : "unscanned",
      label: scanned ? "Scanned by ClawHub" : "Not scanned by ClawHub",
    },
    canonicalRef: null,
  });
  http.fetchBinary.mockResolvedValue(
    zipSync(
      Object.fromEntries(
        Object.entries(contents).map(([path, value]) => [
          `repo-main/skills/demo/${path}`,
          strToU8(value),
        ]),
      ),
    ),
  );
}

beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), "clawhub-skill-transaction-"));
});
afterEach(async () => {
  await rm(workdir, { recursive: true, force: true });
  vi.clearAllMocks();
});

describe("transactional GitHub skill installation", () => {
  it("rejects a hash that omits ignored files and leaves no discoverable fresh install", async () => {
    serve(files, contentHash({ "SKILL.md": skill }));
    const opts = makeGlobalOpts(workdir);
    await expect(cmdInstall(opts, sourceRef)).rejects.toThrow("folder hash does not match");
    expect(await readdir(opts.dir)).toEqual([]);
    expect(await listManualSkills(opts.dir, new Set())).toEqual([]);
    expect((await readLockfile(workdir)).skills).toEqual({});
  });

  it("installs the entire approved tree and protects ignored files during later updates", async () => {
    serve(files);
    const opts = makeGlobalOpts(workdir);
    const target = join(opts.dir, "demo");
    await cmdInstall(opts, sourceRef);
    for (const [path, value] of Object.entries(files)) {
      expect(await readFile(join(target, path), "utf8")).toBe(value);
    }
    expect((await readSkillOrigin(target))?.clawhubScan).toBe("scanned");
    expect((await readLockfile(workdir)).skills[sourceRef]?.version).toBe(commit);
    await writeFile(join(target, "node_modules/fixture/index.js"), "local change");
    await cmdUpdate(opts, sourceRef, {}, false);
    expect(http.fetchBinary).toHaveBeenCalledTimes(1);
    expect(await readFile(join(target, "node_modules/fixture/index.js"), "utf8")).toBe(
      "local change",
    );
    await cmdUpdate(opts, sourceRef, { force: true }, false);
    expect(await readFile(join(target, "node_modules/fixture/index.js"), "utf8")).toBe(
      files["node_modules/fixture/index.js"],
    );
  });

  it("rejects a case-insensitive file/ancestor collision and preserves an existing install", async () => {
    const opts = makeGlobalOpts(workdir);
    serve(files);
    await cmdInstall(opts, sourceRef);
    const before = await readFile(join(workdir, ".clawhub/lock.json"), "utf8");
    serve({ ...files, "ZZ-COLLISION/placeholder": "inert", "zz-collision": "inert" });
    await expect(cmdInstall(opts, sourceRef, undefined, true)).rejects.toThrow("colliding paths");
    expect(await readdir(opts.dir)).toEqual(["demo"]);
    expect(await readFile(join(opts.dir, "demo/SKILL.md"), "utf8")).toBe(skill);
    expect(await readFile(join(workdir, ".clawhub/lock.json"), "utf8")).toBe(before);
  });

  it("refuses unscanned resolver responses before fetching any files", async () => {
    serve(files, contentHash(files), false);
    await expect(cmdInstall(makeGlobalOpts(workdir), sourceRef)).rejects.toThrow(
      "require a clean ClawHub scan",
    );
    expect(http.fetchBinary).not.toHaveBeenCalled();
  });

  it("rolls back fresh and replacement installs when recording the lockfile fails", async () => {
    const opts = makeGlobalOpts(workdir);
    const metadata = join(workdir, ".clawhub");
    serve(files);
    await writeFile(metadata, "prevent creation of lockfile directory");
    await expect(cmdInstall(opts, sourceRef)).rejects.toThrow();
    expect(await readdir(opts.dir)).toEqual([]);
    await rm(metadata);
    await cmdInstall(opts, sourceRef);
    await rename(metadata, `${metadata}-original`);
    await writeFile(metadata, "prevent creation of lockfile directory");
    serve({ ...files, "SKILL.md": "replacement skill" });
    await expect(cmdInstall(opts, sourceRef, undefined, true)).rejects.toThrow();
    expect(await readFile(join(opts.dir, "demo/SKILL.md"), "utf8")).toBe(skill);
    expect(await readdir(opts.dir)).toEqual(["demo"]);
  });
});
