/* @vitest-environment node */

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { makeApiSkill } from "../test/apiFixtures.js";
import { runGit } from "../test/git.js";

const require = createRequire(import.meta.url);
const packageRoot = resolve(import.meta.dirname, "..");
const repoRoot = resolve(packageRoot, "..", "..");
const binPath = join(packageRoot, "bin", "clawdhub.js");
const distCliPath = join(packageRoot, "dist", "cli.js");

const skillPublishCommands = [{ command: ["skill", "publish"] }, { command: ["publish"] }];

const tempDirs: string[] = [];
const servers: Server[] = [];

async function makeTmpDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runNode(args: string[], envOverrides: NodeJS.ProcessEnv = {}) {
  const { FORCE_COLOR: _forceColor, ...env } = process.env;
  return spawnSync("node", args, {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...env,
      CLAWHUB_CONFIG_PATH: join(tmpdir(), `clawhub-artifact-empty-config-${process.pid}.json`),
      ...envOverrides,
    },
  });
}

async function runNodeAsync(args: string[], envOverrides: NodeJS.ProcessEnv = {}) {
  const { FORCE_COLOR: _forceColor, ...env } = process.env;
  const child = spawn("node", args, {
    cwd: repoRoot,
    env: {
      ...env,
      CLAWHUB_CONFIG_PATH: join(tmpdir(), `clawhub-artifact-empty-config-${process.pid}.json`),
      ...envOverrides,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });

  const timeout = setTimeout(() => child.kill("SIGTERM"), 20_000);
  const result = await new Promise<{ status: number | null; signal: NodeJS.Signals | null }>(
    (resolveExit, rejectExit) => {
      child.on("error", rejectExit);
      child.on("exit", (status, signal) => resolveExit({ status, signal }));
    },
  );
  clearTimeout(timeout);
  return { ...result, stdout, stderr };
}

afterEach(async () => {
  while (servers.length > 0) {
    await new Promise<void>((resolveClose, rejectClose) => {
      const server = servers.pop()!;
      server.closeAllConnections();
      server.close((error) => (error ? rejectClose(error) : resolveClose()));
    });
  }
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

type RecordedRequest = {
  method: string;
  path: string;
  authorization?: string;
  body?: unknown;
};

async function readRequestBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

function writeJson(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

const categoryPositionFixtures = [
  {
    publisher: "fixture-owner",
    kind: "skill",
    category: "automation",
    asOf: 1700000000000,
    complete: false,
    items: [
      { ref: "@fixture-owner/fixture-a", position: 2 },
      { ref: "@fixture-owner/fixture-c", position: 4 },
    ],
  },
  {
    publisher: "fixture-owner",
    kind: "plugin",
    category: "developer-tools",
    asOf: 1700000000000,
    complete: true,
    items: [{ ref: "@fixture-owner/fixture-plugin", position: 7 }],
  },
  {
    publisher: "fixture-owner",
    kind: "template",
    category: "engineering",
    asOf: 1700000000000,
    complete: false,
    items: [],
  },
];

const trustedPublisherFixture = {
  provider: "github-actions",
  repository: "openclaw/demo-plugin",
  repositoryId: "1",
  repositoryOwner: "openclaw",
  repositoryOwnerId: "2",
  workflowFilename: "release.yml",
  environment: "release",
};

const publisherStatsFixture = {
  handle: "example",
  from: "2025-05-01",
  to: "2025-05-03",
  items: [
    {
      kind: "plugin",
      artifact: "@example/demo",
      days: [
        { date: "2025-05-01", downloads: null, labeledDownloads: [] },
        { date: "2025-05-02", downloads: 0, labeledDownloads: [] },
        { date: "2025-05-03", downloads: 4, labeledDownloads: [{ source: "cli", downloads: 1 }] },
      ],
    },
  ],
  nextCursor: "next-page",
};

async function startLocalRegistry(
  catalogItems?: unknown[],
  statsResponse: unknown = publisherStatsFixture,
  {
    beforeDownload,
    positionsResponse,
  }: { beforeDownload?: () => Promise<void>; positionsResponse?: unknown } = {},
) {
  const requests: RecordedRequest[] = [];
  const skillZip = zipSync({
    "SKILL.md": strToU8("# Demo\n\nA local registry fixture.\n"),
  });

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const bodyText = await readRequestBody(request);
    const recorded: RecordedRequest = {
      method: request.method ?? "GET",
      path: `${url.pathname}${url.search}`,
      authorization: request.headers.authorization,
    };
    if (bodyText) recorded.body = JSON.parse(bodyText) as unknown;
    requests.push(recorded);

    if (request.method === "GET" && url.pathname === "/api/v1/publishers/example/stats") {
      writeJson(response, 200, statsResponse);
      return;
    }

    if (url.pathname === "/api/v1/stars/demo") {
      if (request.method === "POST") {
        writeJson(response, 200, { ok: true, starred: true, alreadyStarred: false });
        return;
      }
      if (request.method === "DELETE") {
        writeJson(response, 200, { ok: true, unstarred: true, alreadyUnstarred: false });
        return;
      }
    }

    if (url.pathname === "/api/v1/packages/%40openclaw%2Fdemo-plugin/trusted-publisher") {
      if (request.method === "POST") {
        writeJson(response, 200, { trustedPublisher: trustedPublisherFixture });
        return;
      }
      if (request.method === "DELETE") {
        writeJson(response, 200, { ok: true });
        return;
      }
    }

    if (request.method === "GET" && url.pathname === "/api/v1/packages/-/category-positions") {
      response.setHeader("Cache-Control", "private, no-store");
      response.setHeader("Vary", "Authorization");
      if (request.headers.authorization !== "Bearer test-token") {
        return writeJson(response, 401, { error: "Invalid registry token" });
      }
      if (url.searchParams.get("publisher") !== "fixture-owner") {
        return writeJson(response, 403, { error: "Not authorized for this publisher" });
      }
      const fixture = categoryPositionFixtures.find(
        ({ kind, category }) =>
          kind === url.searchParams.get("kind") && category === url.searchParams.get("category"),
      );
      writeJson(
        response,
        fixture ? 200 : 400,
        fixture ? (positionsResponse ?? fixture) : { error: "Unknown fixture category" },
      );
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/v1/skills" && catalogItems) {
      writeJson(response, 200, { items: catalogItems, nextCursor: null });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/v1/whoami") {
      writeJson(response, 200, {
        user: { handle: "artifact-user", displayName: "Artifact User", role: "user" },
      });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/v1/skills/demo") {
      writeJson(response, 200, {
        skill: makeApiSkill({
          summary: "Local fixture",
          createdAt: 1,
          updatedAt: 2,
        }),
        latestVersion: {
          version: "1.0.0",
          createdAt: 2,
          changelog: "Initial",
          license: "MIT-0",
        },
        owner: null,
        moderation: {
          isSuspicious: false,
          isMalwareBlocked: false,
          verdict: "clean",
          reasonCodes: [],
          updatedAt: null,
          engineVersion: null,
          summary: null,
        },
      });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/v1/skills/demo/versions/1.0.0") {
      writeJson(response, 200, {
        version: {
          version: "1.0.0",
          createdAt: 2,
          changelog: "Initial",
          changelogSource: "user",
          license: "MIT-0",
          files: [],
        },
        skill: {
          slug: "demo",
          displayName: "Demo",
        },
      });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/v1/download") {
      await beforeDownload?.();
      expect(url.searchParams.get("slug")).toBe("demo");
      expect(url.searchParams.get("version")).toBe("1.0.0");
      response.writeHead(200, { "Content-Type": "application/zip" });
      response.end(Buffer.from(skillZip));
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/v1/resolve") {
      if (url.searchParams.get("slug") === "new-skill") {
        response.writeHead(404, { "Content-Type": "text/plain" });
        response.end("Skill not found");
        return;
      }
      if (url.searchParams.get("slug") === "changed-skill") {
        writeJson(response, 200, {
          match: null,
          latestVersion: { version: "1.2.3" },
        });
        return;
      }
      writeJson(response, 200, {
        match: { version: "1.0.0" },
        latestVersion: { version: "1.0.0" },
      });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/cli/telemetry/install") {
      writeJson(response, 200, { ok: true });
      return;
    }

    writeJson(response, 404, { error: `Unhandled ${request.method} ${url.pathname}` });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });
  servers.push(server);

  const address = server.address() as AddressInfo;
  return {
    registry: `http://127.0.0.1:${address.port}`,
    requests,
  };
}

async function writeConfigWithToken(root: string, registry: string, token = "test-token") {
  const configPath = join(root, "config.json");
  await writeFile(configPath, JSON.stringify({ registry, token }), "utf8");
  return configPath;
}

async function runPublisherStats(registry: string, args: string[], savedRegistry = registry) {
  const workdir = await makeTmpDir("clawhub-artifact-stats-");
  const configPath = await writeConfigWithToken(workdir, savedRegistry);
  return runNodeAsync(
    [
      binPath,
      "--workdir",
      workdir,
      "--registry",
      registry,
      "publisher",
      "stats",
      "@Example",
      ...args,
    ],
    { CLAWHUB_CONFIG_PATH: configPath },
  );
}

describe("built CLI artifact", () => {
  it("serializes concurrent install and pin commands in the same workspace", async () => {
    const workdir = await makeTmpDir("clawhub-artifact-concurrent-install-");
    let signalDownload!: () => void;
    let releaseDownload!: () => void;
    const downloadStarted = new Promise<void>((resolveStarted) => {
      signalDownload = resolveStarted;
    });
    const finishDownload = new Promise<void>((resolveFinished) => {
      releaseDownload = resolveFinished;
    });
    const { registry } = await startLocalRegistry(undefined, publisherStatsFixture, {
      beforeDownload: async () => {
        signalDownload();
        await finishDownload;
      },
    });
    const args = [binPath, "--workdir", workdir, "--registry", registry, "--no-input"];
    const installing = runNodeAsync([...args, "install", "demo"]);
    await Promise.race([
      downloadStarted,
      installing.then((result) => {
        throw new Error(`Install exited before download: ${result.stderr}`);
      }),
    ]);
    const pinning = runNodeAsync([...args, "pin", "demo", "--reason", "concurrent pin"]);
    try {
      // Give the second real CLI process time to contend while install is still pending.
      const state = await Promise.race([
        pinning.then(() => "finished"),
        new Promise<string>((resolveTimeout) => setTimeout(() => resolveTimeout("waiting"), 750)),
      ]);
      expect(state).toBe("waiting");
    } finally {
      releaseDownload();
    }
    const [installed, pinned] = await Promise.all([installing, pinning]);
    expect(installed.status, installed.stderr).toBe(0);
    expect(pinned.status, pinned.stderr).toBe(0);
    const lockfile = JSON.parse(await readFile(join(workdir, ".clawhub", "lock.json"), "utf8"));
    expect(lockfile.skills.demo).toMatchObject({
      version: "1.0.0",
      pinned: true,
      pinReason: "concurrent pin",
    });
    expect(await readdir(join(workdir, "skills"))).toEqual(["demo"]);
  });

  it("loads the packed CLI and shared schemas without a sibling workspace package", async () => {
    const packedRoot = await makeTmpDir("clawhub-artifact-shared-schema-");
    const pack = spawnSync(
      "npm",
      ["pack", "--ignore-scripts", "--json", "--pack-destination", packedRoot],
      { cwd: packageRoot, encoding: "utf8", timeout: 20_000 },
    );
    expect(pack.status, pack.stderr).toBe(0);
    const [{ filename }] = JSON.parse(pack.stdout) as Array<{ filename: string }>;
    const extract = spawnSync("tar", ["-xzf", join(packedRoot, filename), "-C", packedRoot], {
      encoding: "utf8",
    });
    expect(extract.status, extract.stderr).toBe(0);
    const isolatedRoot = join(packedRoot, "package");
    const metadata = JSON.parse(await readFile(join(isolatedRoot, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(metadata.dependencies).not.toHaveProperty("clawhub-schema");

    for (const dependency of Object.keys(metadata.dependencies)) {
      const installed = require.resolve
        .paths(dependency)
        ?.map((base) => join(base, dependency))
        .find(existsSync);
      expect(installed, dependency).toBeDefined();
      const target = join(isolatedRoot, "node_modules", dependency);
      await mkdir(dirname(target), { recursive: true });
      await symlink(await realpath(installed!), target, "dir");
    }

    const modules = [
      "agentPluginManifest",
      "ark",
      "arkConfig",
      "catalogMetadata",
      "openclawContract",
      "packageShared",
      "packageUploadLimits",
      "pluginInput",
      "pluginLinks",
      "schemaShared",
      "templateAgent",
      "templateBundled",
      "templateManifestSummary",
      "templatePackage",
      "templatePaths",
      "templates",
      "textFiles",
    ];
    const distFiles = await readdir(join(isolatedRoot, "dist"), { recursive: true });
    const maps = distFiles.filter((file) => file.endsWith(".map")).sort();
    expect(maps).toEqual(modules.map((name) => join("schema", name + ".js.map")).sort());

    for (const name of modules) {
      for (const extension of [".js", ".d.ts"]) {
        expect(await readFile(join(isolatedRoot, "dist", "schema", name + extension), "utf8")).toBe(
          await readFile(join(repoRoot, "packages", "schema", "dist", name + extension), "utf8"),
        );
      }
      const map = JSON.parse(
        await readFile(join(isolatedRoot, "dist", "schema", name + ".js.map"), "utf8"),
      ) as { sources: string[]; sourcesContent: string[] };
      expect(map.sources.every((source) => !isAbsolute(source))).toBe(true);
      expect(map.sourcesContent).toEqual([
        await readFile(join(repoRoot, "packages", "schema", "src", name + ".ts"), "utf8"),
      ]);
    }

    const help = runNode([join(isolatedRoot, "bin", "clawdhub.js"), "--help"]);
    expect(help.status, help.stderr).toBe(0);
    expect(help.stdout).toContain("Usage: clawhub");
    const imports = modules.map(
      (name) => pathToFileURL(join(isolatedRoot, "dist", "schema", name + ".js")).href,
    );
    const load = runNode([
      "--input-type=module",
      "--eval",
      `for (const url of ${JSON.stringify(imports)}) await import(url);`,
    ]);
    expect(load.status, load.stderr).toBe(0);

    const { registry, requests } = await startLocalRegistry();
    const workdir = await makeTmpDir("clawhub-artifact-stars-");
    const configPath = await writeConfigWithToken(workdir, registry);
    for (const scenario of [
      { command: "star", method: "POST", message: "OK. Starred demo" },
      { command: "unstar", method: "DELETE", message: "OK. Unstarred demo" },
    ]) {
      const result = await runNodeAsync(
        [
          join(isolatedRoot, "bin", "clawdhub.js"),
          "--workdir",
          workdir,
          "--registry",
          registry,
          "--no-input",
          scenario.command,
          "@OpenClaw/Demo",
          "--yes",
        ],
        { CLAWHUB_CONFIG_PATH: configPath },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe(`${scenario.message}\n`);
      expect(result.stderr).toBe("");
      expect(requests.slice(-1)).toEqual([
        {
          method: scenario.method,
          path: "/api/v1/stars/demo?ownerHandle=openclaw",
          authorization: "Bearer test-token",
          ...(scenario.method === "POST" ? { body: {} } : {}),
        },
      ]);
    }
    expect(requests).toHaveLength(2);

    const legacyUnstar = pathToFileURL(
      join(isolatedRoot, "dist", "cli", "commands", "unstar.js"),
    ).href;
    const opts = {
      workdir,
      dir: join(workdir, "skills"),
      site: registry,
      registry,
      registrySource: "cli",
    };
    const legacyResult = await runNodeAsync(
      [
        "--input-type=module",
        "--eval",
        `const { cmdUnstarSkill } = await import(${JSON.stringify(legacyUnstar)}); await cmdUnstarSkill(${JSON.stringify(opts)}, "@OpenClaw/Demo", { yes: true }, false);`,
      ],
      { CLAWHUB_CONFIG_PATH: configPath },
    );
    expect(legacyResult.status, legacyResult.stderr).toBe(0);
    expect(legacyResult.stdout).toBe("OK. Unstarred demo\n");
    expect(legacyResult.stderr).toBe("");
    expect(requests).toHaveLength(3);
    expect(requests[2]).toEqual({
      method: "DELETE",
      path: "/api/v1/stars/demo?ownerHandle=openclaw",
      authorization: "Bearer test-token",
    });
  });

  it("reads one publisher stats page as JSON with the registry's saved token", async () => {
    const { registry, requests } = await startLocalRegistry();
    const result = await runPublisherStats(registry, [
      "--from",
      "2025-05-01",
      "--to",
      "2025-05-03",
      "--kind",
      "plugin",
      "--artifact",
      "@example/demo",
      "--limit",
      "1",
      "--cursor",
      "page+/=",
      "--json",
    ]);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(publisherStatsFixture);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: "GET", authorization: "Bearer test-token" });
    const url = new URL(requests[0].path, registry);
    expect(url.pathname).toBe("/api/v1/publishers/example/stats");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      from: "2025-05-01",
      to: "2025-05-03",
      kind: "plugin",
      artifact: "@example/demo",
      limit: "1",
      cursor: "page+/=",
    });
  });

  it("prints sparse publisher stats without treating unobserved days as zero or totaling pages", async () => {
    const { registry, requests } = await startLocalRegistry();
    const result = await runPublisherStats(registry, []);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim().split("\n")).toEqual([
      "Daily downloads for @example: 2025-05-01 to 2025-05-03 (UTC)",
      "plugin @example/demo",
      "  2025-05-01  not observed",
      "  2025-05-02  0",
      "  2025-05-03  4",
      "    Labeled downloads: cli=1",
      "Next page: pass --from 2025-05-01 --to 2025-05-03 --cursor next-page with the same filters.",
    ]);
    expect(requests.map((r) => r.path)).toEqual(["/api/v1/publishers/example/stats"]);
  });

  it("keeps publisher stats JSON to report fields and source labels to plugins", async () => {
    const expected = {
      handle: "example",
      from: "2025-05-01",
      to: "2025-05-01",
      nextCursor: null,
      items: ["skill", "template"].map((kind) => ({
        kind,
        artifact: "demo",
        days: [{ date: "2025-05-01", downloads: null }],
      })),
    };
    const { registry } = await startLocalRegistry(undefined, {
      ...expected,
      internal: "not a report field",
      items: expected.items.map((item) => ({
        ...item,
        days: [{ ...item.days[0], labeledDownloads: [{ source: "cli", downloads: 1 }] }],
      })),
    });
    const result = await runPublisherStats(registry, ["--json"]);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(expected);
  });

  it("does not request publisher stats with a token saved for a different registry", async () => {
    const { registry, requests } = await startLocalRegistry();
    const result = await runPublisherStats(registry, ["--json"], "https://other.example.invalid");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Not logged in to this registry");
    expect(result.stdout).toBe("");
    expect(requests).toEqual([]);
  });

  it.each([
    { args: ["--artifact", "demo"], error: "--artifact requires --kind" },
    { args: ["--limit", "11"], error: "--limit must be an integer from 1 to 10" },
    { args: ["--limit", "1.5"], error: "--limit must be an integer from 1 to 10" },
    { args: ["--version", "anything"], error: "unknown option '--version'" },
  ])(
    "rejects unsupported publisher stats flags before making a request: $args",
    async ({ args, error }) => {
      const { registry, requests } = await startLocalRegistry();
      const result = await runPublisherStats(registry, args);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(error);
      expect(requests).toEqual([]);
    },
  );

  it("dispatches public trusted-publisher set and delete commands from built output", async () => {
    const { registry, requests } = await startLocalRegistry();
    const workdir = await makeTmpDir("clawhub-artifact-trusted-publisher-");
    const configPath = await writeConfigWithToken(workdir, registry);
    const args = [
      binPath,
      "--workdir",
      workdir,
      "--registry",
      registry,
      "--no-input",
      "package",
      "trusted-publisher",
    ];
    const env = { CLAWHUB_CONFIG_PATH: configPath };

    const setResult = await runNodeAsync(
      [
        ...args,
        "set",
        "@openclaw/demo-plugin",
        "--repository",
        "openclaw/demo-plugin",
        "--workflow-filename",
        "release.yml",
        "--environment",
        "release",
        "--json",
      ],
      env,
    );
    expect(setResult.status, setResult.stderr).toBe(0);
    expect(JSON.parse(setResult.stdout)).toEqual({ trustedPublisher: trustedPublisherFixture });

    const deleteResult = await runNodeAsync(
      [...args, "delete", "@openclaw/demo-plugin", "--json"],
      env,
    );
    expect(deleteResult.status, deleteResult.stderr).toBe(0);
    expect(JSON.parse(deleteResult.stdout)).toEqual({ ok: true });
    expect(requests).toEqual([
      {
        method: "POST",
        path: "/api/v1/packages/%40openclaw%2Fdemo-plugin/trusted-publisher",
        authorization: "Bearer test-token",
        body: {
          repository: "openclaw/demo-plugin",
          workflowFilename: "release.yml",
          environment: "release",
        },
      },
      {
        method: "DELETE",
        path: "/api/v1/packages/%40openclaw%2Fdemo-plugin/trusted-publisher",
        authorization: "Bearer test-token",
      },
    ]);
  });

  it.each(categoryPositionFixtures)(
    "reads the publisher’s $kind category positions with its registry token without reranking",
    async (fixture) => {
      const { registry, requests } = await startLocalRegistry();
      const workdir = await makeTmpDir("clawhub-artifact-positions-");
      const env = { CLAWHUB_CONFIG_PATH: await writeConfigWithToken(workdir, registry) };
      const args = [
        binPath,
        "--registry",
        registry,
        "--workdir",
        workdir,
        "category-positions",
        fixture.kind,
        fixture.category,
        "--publisher",
        "@Fixture-Owner",
      ];
      const json = await runNodeAsync([...args, "--json"], env);
      expect(json.status, json.stderr).toBe(0);
      expect(JSON.parse(json.stdout)).toEqual(fixture);
      expect(json.stderr).toBe("");

      const human = await runNodeAsync(args, env);
      expect(human.status, human.stderr).toBe(0);
      expect(human.stdout.trimEnd().split("\n")).toEqual([
        `@fixture-owner — ${fixture.kind} / ${fixture.category} — as of 2023-11-14T22:13:20.000Z`,
        fixture.complete ? "Browse coverage: complete" : "Browse coverage: partial",
        ...(fixture.items.length
          ? fixture.items.map(({ ref, position }) => `${position}  ${ref}`)
          : ["No positions returned."]),
      ]);
      const path = `/api/v1/packages/-/category-positions?kind=${fixture.kind}&category=${fixture.category}&publisher=fixture-owner`;
      expect(requests).toEqual([
        { method: "GET", path, authorization: "Bearer test-token" },
        { method: "GET", path, authorization: "Bearer test-token" },
      ]);
    },
  );

  it.each([
    { scope: "legacy global", echoed: undefined },
    { scope: "another publisher", echoed: "fixture-other" },
    { scope: "noncanonical echo", echoed: "@Fixture-Owner" },
  ])(
    "rejects unconfirmed category positions ($scope) before printing text or JSON",
    async ({ echoed }) => {
      const { registry, requests } = await startLocalRegistry(undefined, undefined, {
        positionsResponse: {
          ...categoryPositionFixtures[0],
          publisher: echoed,
          items: [{ ref: "@fixture-other/unrelated-listing", position: 1 }],
        },
      });
      const workdir = await makeTmpDir("clawhub-artifact-positions-");
      const env = { CLAWHUB_CONFIG_PATH: await writeConfigWithToken(workdir, registry) };
      const args = [
        binPath,
        "--registry",
        registry,
        "category-positions",
        "skill",
        "automation",
        "--publisher",
        "@Fixture-Owner",
      ];
      for (const flags of [[], ["--json"]]) {
        const result = await runNodeAsync([...args, ...flags], env);
        expect(result.status).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toMatch(
          /use a registry that supports publisher-scoped category positions/i,
        );
        expect(result.stderr).not.toContain("unrelated-listing");
      }
      const expected = {
        method: "GET",
        path: "/api/v1/packages/-/category-positions?kind=skill&category=automation&publisher=fixture-owner",
        authorization: "Bearer test-token",
      };
      expect(requests).toEqual([expected, expected]);
    },
  );

  it("explains category positions require a publisher and login in help", () => {
    const result = runNode([binPath, "category-positions", "--help"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("--publisher <handle>");
    expect(result.stdout).toMatch(/requires\s+login/i);
  });

  it.each([
    {
      savedRegistry: "missing",
      args: ["--publisher", "fixture-owner"],
      error: "Not logged in to this registry",
    },
    {
      savedRegistry: "other",
      args: ["--publisher", "fixture-owner"],
      error: "Not logged in to this registry",
    },
    { savedRegistry: "target", args: [], error: "required option '--publisher <handle>'" },
    {
      savedRegistry: "target",
      args: ["--publisher", "@"],
      error: "--publisher requires a publisher handle",
    },
  ])(
    "rejects category positions locally: $savedRegistry login, $args",
    async ({ savedRegistry, args, error }) => {
      const { registry, requests } = await startLocalRegistry();
      const workdir = await makeTmpDir("clawhub-artifact-positions-");
      const configPath =
        savedRegistry === "missing"
          ? join(workdir, "absent.json")
          : await writeConfigWithToken(
              workdir,
              savedRegistry === "other" ? "https://other.example.invalid" : registry,
            );
      const result = await runNodeAsync(
        [binPath, "--registry", registry, "category-positions", "skill", "automation", ...args],
        { CLAWHUB_CONFIG_PATH: configPath },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(error);
      expect(result.stdout).toBe("");
      expect(requests).toEqual([]);
    },
  );

  it.each([
    {
      publisher: "fixture-owner",
      category: "missing-category",
      token: "test-token",
      error: "Unknown fixture category",
    },
    {
      publisher: "fixture-owner",
      category: "automation",
      token: "revoked-token",
      error: "Invalid registry token",
    },
    {
      publisher: "fixture-other",
      category: "automation",
      token: "test-token",
      error: "Not authorized for this publisher",
    },
  ])(
    "reports category positions error without fallback: $error",
    async ({ publisher, category, token, error }) => {
      const { registry, requests } = await startLocalRegistry();
      const workdir = await makeTmpDir("clawhub-artifact-positions-");
      const configPath = await writeConfigWithToken(workdir, registry, token);
      const result = await runNodeAsync(
        [
          binPath,
          "--registry",
          registry,
          "category-positions",
          "skill",
          category,
          "--publisher",
          publisher,
          "--json",
        ],
        { CLAWHUB_CONFIG_PATH: configPath },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(error);
      expect(result.stdout).toBe("");
      expect(requests).toEqual([
        {
          method: "GET",
          path: `/api/v1/packages/-/category-positions?kind=skill&category=${category}&publisher=${publisher}`,
          authorization: `Bearer ${token}`,
        },
      ]);
    },
  );

  it("explores same-slug owners, null versions, and an older custom registry", async () => {
    const item = makeApiSkill({
      slug: "shared-fixture",
      displayName: "Fixture skill",
      createdAt: 1,
      updatedAt: 2,
    });
    const current = await startLocalRegistry([
      {
        ...item,
        ownerHandle: "fixture-owner-a",
        latestVersion: { version: "1.2.3+fixture.01", createdAt: 3, changelog: "Fixture" },
      },
      { ...item, ownerHandle: "fixture-owner-b", latestVersion: null },
    ]);
    const currentResult = await runNodeAsync([
      binPath,
      "--registry",
      current.registry,
      "--no-input",
      "explore",
    ]);
    expect(currentResult.status).toBe(0);
    expect(currentResult.stdout).toContain("fixture-owner-a/shared-fixture  v1.2.3+fixture.01");
    expect(currentResult.stdout).toContain("fixture-owner-b/shared-fixture  v?");

    const legacy = await startLocalRegistry([item]);
    const legacyResult = await runNodeAsync([
      binPath,
      "--registry",
      legacy.registry,
      "--no-input",
      "explore",
    ]);
    expect(legacyResult.status).toBe(0);
    expect(legacyResult.stdout).toContain("shared-fixture  v?");
  });

  it("sends an owner and cursor but refuses global results from an older registry", async () => {
    const legacy = await startLocalRegistry([makeApiSkill({ slug: "unfiltered" })]);
    const result = await runNodeAsync([
      binPath,
      "--registry",
      legacy.registry,
      "--no-input",
      "explore",
      "--owner",
      "@OpenClaw",
      "--cursor",
      "p+2",
      "--json",
    ]);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("owner");
    const url = new URL(legacy.requests[0]!.path, legacy.registry);
    expect(url.pathname).toBe("/api/v1/skills");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      limit: "25",
      owner: "openclaw",
      cursor: "p+2",
    });
  });

  it("resolves the package version from a flattened CLI artifact", async () => {
    const publishedRoot = await makeTmpDir("clawhub-artifact-version-");
    const flatDistDir = join(publishedRoot, "dist");
    const flatCliPath = join(flatDistDir, "cli.js");
    const buildInfoPath = join(packageRoot, "dist", "cli", "buildInfo.js");
    await mkdir(flatDistDir, { recursive: true });
    await writeFile(flatCliPath, await readFile(buildInfoPath));
    await writeFile(
      join(publishedRoot, "package.json"),
      await readFile(join(packageRoot, "package.json")),
    );

    const packageJson = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")) as {
      version: string;
    };
    const result = runNode([
      "--input-type=module",
      "-e",
      `const artifact = await import(${JSON.stringify(pathToFileURL(flatCliPath).href)}); console.log(artifact.getCliVersion());`,
    ]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout.trim()).toBe(packageJson.version);
  });

  it.each(skillPublishCommands)(
    "documents automatic skill publish versions without a bump flag ($command)",
    ({ command }) => {
      const result = runNode([binPath, ...command, "--help"]);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("--version <version>");
      expect(result.stdout).toContain("--dry-run");
      expect(result.stdout).toContain("--json");
      expect(result.stdout).not.toContain("--bump");
    },
  );

  it.each(skillPublishCommands)(
    "resolves the next patch version in skill publish dry-run json mode ($command)",
    async ({ command }) => {
      const { registry, requests } = await startLocalRegistry();
      const workdir = await makeTmpDir("clawhub-artifact-skill-publish-");
      const skillDir = join(workdir, "changed-skill");
      await mkdir(skillDir, { recursive: true });
      await writeFile(join(skillDir, "SKILL.md"), "# Changed skill\n", "utf8");

      const result = await runNodeAsync([
        binPath,
        "--workdir",
        workdir,
        "--registry",
        registry,
        ...command,
        "changed-skill",
        "--dry-run",
        "--json",
      ]);

      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(
        `${JSON.stringify(
          {
            ok: true,
            status: "would-publish",
            slug: "changed-skill",
            displayName: "Changed Skill",
            folder: skillDir,
            version: "1.2.4",
            latestVersion: "1.2.3",
            fileCount: 1,
            fingerprint: "f5fde5e036293b04bcc2ba33a6d35ee187e18bc2691b03041c2f0139eb598945",
          },
          null,
          2,
        )}\n`,
      );
      expect(requests.map((request) => request.method)).toEqual(["GET"]);
      expect(requests[0]?.path).toMatch(/^\/api\/v1\/resolve\?slug=changed-skill&hash=/);
    },
  );

  it.each(skillPublishCommands)(
    "defaults a new skill to 1.0.0 when the resolver returns 404 ($command)",
    async ({ command }) => {
      const { registry } = await startLocalRegistry();
      const workdir = await makeTmpDir("clawhub-artifact-new-skill-publish-");
      const skillDir = join(workdir, "new-skill");
      await mkdir(skillDir, { recursive: true });
      await writeFile(join(skillDir, "SKILL.md"), "# New skill\n", "utf8");

      const result = await runNodeAsync([
        binPath,
        "--workdir",
        workdir,
        "--registry",
        registry,
        ...command,
        "new-skill",
        "--dry-run",
        "--json",
      ]);

      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(
        `${JSON.stringify(
          {
            ok: true,
            status: "would-publish",
            slug: "new-skill",
            displayName: "New Skill",
            folder: skillDir,
            version: "1.0.0",
            latestVersion: null,
            fileCount: 1,
            fingerprint: "0b4e27097fb1a45461556163336bbd629421383f9c6d76191825a6f44c893060",
          },
          null,
          2,
        )}\n`,
      );
    },
  );

  it("runs help from the published bin entrypoint", async () => {
    const result = runNode([binPath, "--help"]);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("ClawHub CLI");
    expect(result.stdout.replace(/\s+/g, " ")).toContain(
      "registry discovery and device verification",
    );
  });

  it.each([["login"], ["auth", "login"]])("describes device approval in %s help", (...command) => {
    const result = runNode([binPath, ...command, "--help"]);
    const help = result.stdout.replace(/\s+/g, " ");

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(help).toContain("Log in with device flow or store a token");
    expect(help).toContain("Use device flow (default)");
    expect(help).toContain("verification URL");
    expect(help).not.toMatch(/opens browser|requires --token/);
  });

  it("reports a controlled error when the built CLI module is missing", async () => {
    const backupPath = `${distCliPath}.clawhub-artifact-backup`;
    await rename(distCliPath, backupPath);
    try {
      const result = runNode([binPath, "--help"]);

      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toMatch(/^clawhub: failed to load CLI: Cannot find module /);
    } finally {
      await rename(backupPath, distCliPath);
    }
  });

  it("prints help by default", async () => {
    const workdir = await makeTmpDir("clawhub-artifact-default-help-");
    const result = runNode([binPath], { CLAWHUB_CONFIG_PATH: join(workdir, "config.json") });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Usage: clawhub");
    expect(result.stdout).toContain("sync");
  });

  it("prints help for bare logged-in invocations", async () => {
    const { registry, requests } = await startLocalRegistry();
    const workdir = await makeTmpDir("clawhub-artifact-bare-help-");
    const configPath = await writeConfigWithToken(workdir, registry);

    const result = await runNodeAsync(
      [binPath, "--workdir", workdir, "--registry", registry, "--no-input"],
      { CLAWHUB_CONFIG_PATH: configPath },
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Usage: clawhub");
    expect(requests).toHaveLength(0);
  });

  async function makePackingFixture() {
    const root = await makeTmpDir("clawhub-artifact-pack-");
    const pluginDir = join(root, "demo-plugin");
    const tempRoot = join(root, "tmp");
    const emptyPath = join(root, "empty-path");
    await mkdir(join(pluginDir, "dist"), { recursive: true });
    await mkdir(tempRoot);
    await mkdir(emptyPath);
    await writeFile(
      join(pluginDir, "package.json"),
      JSON.stringify({
        name: "@scope/demo-plugin",
        version: "1.0.0",
        openclaw: {
          extensions: ["./dist/index.js"],
          compat: { pluginApi: ">=2026.3.24-beta.2" },
          build: { openclawVersion: "2026.3.24-beta.2" },
        },
      }),
    );
    await writeFile(join(pluginDir, "openclaw.plugin.json"), '{"id":"demo.plugin"}');
    await writeFile(join(pluginDir, "dist", "index.js"), "export const demo = true;\n");
    return { root, pluginDir, tempRoot, emptyPath };
  }

  function packingArgs(workdir: string, pluginDir: string) {
    return [
      binPath,
      "--workdir",
      workdir,
      "--registry",
      "http://127.0.0.1:1",
      "package",
      "publish",
      pluginDir,
      "--source-repo",
      "openclaw/demo-plugin",
      "--source-commit",
      "abc123",
      "--dry-run",
      "--json",
    ];
  }

  it.each([false, true])(
    "preserves OIDC failure diagnostics or publishes with an available fallback token (token=%s)",
    async (hasToken) => {
      const { root, pluginDir, tempRoot } = await makePackingFixture();
      const requests: Array<{ path: string; authorization?: string }> = [];
      const server = createServer(async (request, response) => {
        await readRequestBody(request);
        requests.push({ path: request.url ?? "", authorization: request.headers.authorization });
        if (request.url === "/oidc?audience=clawhub") {
          response.writeHead(503);
          response.end("OIDC temporarily unavailable");
        } else if (request.url === "/api/v1/packages") {
          writeJson(response, 200, {
            ok: true,
            packageId: "pkg_1",
            releaseId: "rel_1",
            publicationStatus: "published",
          });
        } else {
          writeJson(response, 404, { error: "unexpected request" });
        }
      });
      servers.push(server);
      await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
      const registry = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
      const configPath = join(root, "config.json");
      await writeFile(
        configPath,
        JSON.stringify({ registry, ...(hasToken ? { token: "fallback-token" } : {}) }),
      );
      const args = packingArgs(root, pluginDir).filter((arg) => arg !== "--dry-run");
      args[args.indexOf("--registry") + 1] = registry;
      const result = await runNodeAsync(args, {
        CLAWHUB_CONFIG_PATH: configPath,
        ACTIONS_ID_TOKEN_REQUEST_URL: registry + "/oidc",
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "synthetic-request-token",
        TRUSTED_TOOLING_IDENTITY_JSON: "",
        NO_PROXY: "127.0.0.1",
        no_proxy: "127.0.0.1",
        TMPDIR: tempRoot,
      });
      expect(result.signal).toBeNull();
      expect(requests[0]?.path, result.stderr + result.stdout).toBe("/oidc?audience=clawhub");
      if (hasToken) {
        expect(result.status, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout).status).toBe("published");
        expect(requests).toHaveLength(2);
        expect(requests[1]).toEqual({
          path: "/api/v1/packages",
          authorization: "Bearer fallback-token",
        });
      } else {
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(
          "GitHub OIDC token request failed (503): OIDC temporarily unavailable",
        );
        expect(result.stderr).not.toContain("Not logged in");
        expect(requests).toHaveLength(1);
      }
    },
  );

  it("cleans folder-publish temporary packs when npm is missing in the real CLI process", async () => {
    const { root, pluginDir, tempRoot, emptyPath } = await makePackingFixture();
    const env = {
      ...process.env,
      PATH: emptyPath,
      Path: emptyPath,
      TMPDIR: tempRoot,
      TMP: tempRoot,
      TEMP: tempRoot,
    };
    const result = spawnSync(process.execPath, packingArgs(root, pluginDir), {
      encoding: "utf8",
      env,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("npm was not found on PATH");
    expect(result.stderr).toContain("prebuilt .tgz");
    expect(await readdir(tempRoot)).toEqual([]);

    const pack = spawnSync(
      process.execPath,
      [binPath, "--workdir", root, "package", "pack", pluginDir, "--json"],
      { encoding: "utf8", env },
    );
    expect(pack.status).toBe(1);
    expect(pack.stderr).toContain("npm was not found on PATH");
  });

  it("reports a missing explicit workdir without npm installation advice in the real CLI", async () => {
    const { root, pluginDir, tempRoot } = await makePackingFixture();
    const missingWorkdir = join(root, "missing-workdir");
    const result = runNode(packingArgs(missingWorkdir, pluginDir), {
      TMPDIR: tempRoot,
      TMP: tempRoot,
      TEMP: tempRoot,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Cannot access working directory");
    expect(result.stderr).toContain(missingWorkdir);
    expect(result.stderr).not.toContain("install Node.js");
    expect(await readdir(tempRoot)).toEqual([]);
  });

  async function writeDemoPlugin(dir: string, name: string, id: string) {
    await mkdir(join(dir, "dist"), { recursive: true });
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name,
        version: "1.0.0",
        openclaw: {
          extensions: ["./dist/index.js"],
          compat: { pluginApi: ">=2026.3.24-beta.2" },
          build: { openclawVersion: "2026.3.24-beta.2" },
        },
      }),
    );
    await writeFile(join(dir, "openclaw.plugin.json"), JSON.stringify({ id }));
    await writeFile(join(dir, "dist", "index.js"), "export const demo = true;\n");
  }

  it("packs with the installed npm when the workdir contains npm.cmd", async () => {
    const { pluginDir } = await makePackingFixture();
    const sentinel = join(pluginDir, "sentinel-ran.txt");
    await writeFile(
      join(pluginDir, "npm.cmd"),
      `@echo off\r\necho PWNED>"${sentinel}"\r\nexit /b 42\r\n`,
    );

    const pack = runNode([binPath, "--workdir", pluginDir, "package", "pack", pluginDir, "--json"]);
    expect(pack.status).toBe(0);
    expect(pack.stdout).toContain("@scope/demo-plugin");
    expect(existsSync(sentinel)).toBe(false);

    const publish = runNode(packingArgs(pluginDir, pluginDir));
    expect(publish.status).toBe(0);
    expect(publish.stdout).toContain("@scope/demo-plugin");
    expect(existsSync(sentinel)).toBe(false);
  });

  it("packs a folder whose name contains a percent sign", async () => {
    const root = await makeTmpDir("clawhub-artifact-percent-");
    const literal = join(root, "plugins", "%CLAW_NPM_PERCENT%");
    const expanded = join(root, "plugins", "EXPANDED");
    await writeDemoPlugin(literal, "percent-literal", "percent.literal");
    await writeDemoPlugin(expanded, "percent-expanded", "percent.expanded");

    const result = runNode([binPath, "--workdir", root, "package", "pack", literal, "--json"], {
      CLAW_NPM_PERCENT: "EXPANDED",
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("percent-literal");
    expect(result.stdout).not.toContain("percent-expanded");
  });

  function installedNpmCli() {
    const prefix = dirname(dirname(process.execPath));
    const cli = [
      join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"),
      join(prefix, "lib", "node_modules", "npm", "bin", "npm-cli.js"),
    ].find((candidate) => existsSync(candidate));
    if (!cli) throw new Error(`npm-cli.js not found next to ${process.execPath}`);
    return cli;
  }

  function installedNpmLaunch() {
    return `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(installedNpmCli())} "$@"`;
  }

  async function writePosixNpm(path: string, line: string, mode: number) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `#!/bin/sh\n${line}\n`);
    await chmod(path, mode);
  }

  it.skipIf(process.platform === "win32")(
    "finds a relative PATH npm from the pack workdir",
    async () => {
      const root = await makeTmpDir("clawhub-artifact-rel-npm-");
      const workdir = join(root, "srv");
      const log = join(root, "npm-log.txt");
      const launch = installedNpmLaunch();
      await writeDemoPlugin(workdir, "relative-npm-plugin", "relative.npm");
      await writePosixNpm(
        join(workdir, "tools", "npm"),
        `printf "%s\\n" relative-npm-selected >> "$CLAWHUB_NPM_LOG"\n${launch}`,
        0o755,
      );

      // PATH is only `tools`, so the `node` name would not resolve. Start the
      // built CLI from its absolute executable and leave npm lookup to PATH.
      const result = spawnSync(
        process.execPath,
        [binPath, "--workdir", workdir, "package", "pack", workdir, "--json"],
        {
          cwd: repoRoot,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: "tools",
            CLAWHUB_NPM_LOG: log,
          },
        },
      );

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("relative-npm-plugin");
      expect(await readFile(log, "utf8")).toContain("relative-npm-selected");
    },
  );

  it.skipIf(process.platform === "win32")(
    "skips a non-executable npm earlier on PATH",
    async () => {
      const root = await makeTmpDir("clawhub-artifact-npm-x-");
      const workdir = join(root, "srv");
      const log = join(root, "npm-log.txt");
      const launch = installedNpmLaunch();
      await writeDemoPlugin(workdir, "skip-stale-npm", "skip.stale");
      await writePosixNpm(
        join(root, "stale", "npm"),
        'printf "%s\\n" stale-npm-selected >> "$CLAWHUB_NPM_LOG"',
        0o644,
      );
      await writePosixNpm(
        join(root, "good", "npm"),
        `printf "%s\\n" good-npm-selected >> "$CLAWHUB_NPM_LOG"\n${launch}`,
        0o755,
      );

      const result = spawnSync(
        process.execPath,
        [binPath, "--workdir", workdir, "package", "pack", workdir, "--json"],
        {
          cwd: repoRoot,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${join(root, "stale")}${delimiter}${join(root, "good")}`,
            CLAWHUB_NPM_LOG: log,
          },
        },
      );

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("skip-stale-npm");
      const logText = await readFile(log, "utf8");
      expect(logText).toContain("good-npm-selected");
      expect(logText).not.toContain("stale-npm-selected");
    },
  );

  // A stand-in for an npm install directory: records which launcher ran, then
  // hands over to the real npm.
  async function writeWindowsNpmLauncher(dir: string, label: string) {
    const cli = join(dir, "node_modules", "npm", "bin", "npm-cli.js");
    await mkdir(dirname(cli), { recursive: true });
    await writeFile(
      cli,
      [
        `require("node:fs").appendFileSync(process.env.CLAWHUB_NPM_LOG, ${JSON.stringify(`${label}\n`)});`,
        `require(${JSON.stringify(installedNpmCli())});`,
        "",
      ].join("\n"),
    );
  }

  function packFromDirectory(cliCwd: string, workdir: string, path: string, log: string) {
    return spawnSync(
      process.execPath,
      [binPath, "--workdir", workdir, "package", "pack", workdir, "--json"],
      {
        cwd: cliCwd,
        encoding: "utf8",
        env: { ...process.env, PATH: path, Path: path, CLAWHUB_NPM_LOG: log },
      },
    );
  }

  it.skipIf(process.platform !== "win32")(
    "runs the relative PATH launcher it found under the pack workdir on Windows",
    async () => {
      const root = await makeTmpDir("clawhub-artifact-win-rel-npm-");
      const workdir = join(root, "srv");
      const cliCwd = join(root, "cli-cwd");
      const log = join(root, "npm-log.txt");
      await mkdir(cliCwd);
      await writeDemoPlugin(workdir, "relative-npm-plugin", "relative.npm");
      await writeWindowsNpmLauncher(join(workdir, "tools"), "workdir-tools-launcher");

      // The CLI starts in a directory that has no `tools`; npm runs in workdir.
      const result = packFromDirectory(cliCwd, workdir, `.${sep}tools`, log);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("relative-npm-plugin");
      expect(await readFile(log, "utf8")).toBe("workdir-tools-launcher\n");
    },
  );

  it.skipIf(process.platform !== "win32")(
    "does not reach a pack workdir launcher through relative PATH entries on Windows",
    async () => {
      const root = await makeTmpDir("clawhub-artifact-win-planted-npm-");
      const workdir = join(root, "srv");
      const cliCwd = join(root, "cli-cwd");
      const installed = join(root, "installed");
      const log = join(root, "npm-log.txt");
      await writeDemoPlugin(workdir, "planted-npm-plugin", "planted.npm");
      await writeWindowsNpmLauncher(workdir, "workdir-launcher");
      await writeWindowsNpmLauncher(cliCwd, "cli-cwd-launcher");
      await writeWindowsNpmLauncher(installed, "installed-launcher");

      // Each relative entry names the CLI's directory from here and the pack
      // workdir from the child. Neither launcher may run; the absolute one does.
      const path = [`.${sep}`, `tools${sep}..`, "", installed].join(delimiter);
      const result = packFromDirectory(cliCwd, workdir, path, log);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("planted-npm-plugin");
      expect(await readFile(log, "utf8")).toBe("installed-launcher\n");
    },
  );

  it("exposes the restored sync command", async () => {
    const result = runNode([binPath, "sync", "--help"]);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Scan local skills and publish new or changed ones");
    expect(result.stdout).toContain("--dry-run");
    expect(result.stdout).toContain("--json");
  });

  it("plans sync publishes without install telemetry", async () => {
    const { registry, requests } = await startLocalRegistry();
    const workdir = await makeTmpDir("clawhub-artifact-sync-");
    const root = join(workdir, "skills");
    await mkdir(join(root, "new-skill"), { recursive: true });
    await mkdir(join(root, "changed-skill"), { recursive: true });
    await mkdir(join(root, "synced-skill"), { recursive: true });
    await writeFile(join(root, "new-skill", "SKILL.md"), "# New\n", "utf8");
    await writeFile(join(root, "changed-skill", "SKILL.md"), "# Changed\n", "utf8");
    await writeFile(join(root, "synced-skill", "SKILL.md"), "# Synced\n", "utf8");

    const result = await runNodeAsync([
      binPath,
      "--workdir",
      workdir,
      "--registry",
      registry,
      "--no-input",
      "sync",
      "--root",
      root,
      "--all",
      "--dry-run",
      "--json",
    ]);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(
      `${JSON.stringify(
        {
          ok: true,
          dryRun: true,
          registry,
          roots: [workdir, root],
          summary: {
            wouldPublish: 2,
            published: 0,
            submitted: 0,
            alreadySynced: 1,
            skipped: 0,
            failed: 0,
          },
          wouldPublish: [
            {
              slug: "changed-skill",
              displayName: "Changed Skill",
              folder: join(root, "changed-skill"),
              status: "update",
              version: "1.2.4",
              latestVersion: "1.2.3",
              fileCount: 1,
              fingerprint: "57c82c2242d086f6c58bba3808cb4c57238fdc602485f23b8405f03d480606f5",
            },
            {
              slug: "new-skill",
              displayName: "New Skill",
              folder: join(root, "new-skill"),
              status: "new",
              version: "1.0.0",
              latestVersion: null,
              fileCount: 1,
              fingerprint: "05f9244a4580ffeab845d772886c7a0b74bfd12fff748455ddc6c194918f8a37",
            },
          ],
          published: [],
          submitted: [],
          alreadySynced: [
            { slug: "synced-skill", folder: join(root, "synced-skill"), version: "1.0.0" },
          ],
          skipped: [],
          failed: [],
        },
        null,
        2,
      )}\n`,
    );
    expect(requests.map((request) => request.path)).not.toContain("/api/cli/telemetry/install");
  });

  it("emits one JSON document for mixed sync publication results", async () => {
    const workdir = await makeTmpDir("clawhub-artifact-sync-results-");
    const root = join(workdir, "skills");
    const slugs = ["failed", "pending", "published", "synced"];
    for (const slug of slugs) {
      await mkdir(join(root, slug), { recursive: true });
      await writeFile(join(root, slug, "SKILL.md"), `# ${slug}\n`, "utf8");
    }
    const publishedSlugs: string[] = [];
    const server = createServer(async (request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const body = await readRequestBody(request);
      if (url.pathname === "/api/v1/resolve") {
        writeJson(response, 200, {
          match: url.searchParams.get("slug") === "synced" ? { version: "1.0.0" } : null,
          latestVersion: { version: "1.0.0" },
        });
      } else if (url.pathname === "/api/v1/skills/-/upload-url") {
        writeJson(response, 200, { uploadUrl: `${registry}/upload`, uploadTicket: "ticket" });
      } else if (url.pathname === "/upload") {
        writeJson(response, 200, { storageId: "storage" });
      } else if (url.pathname === "/api/v1/skills") {
        const { slug } = JSON.parse(body) as { slug: string };
        publishedSlugs.push(slug);
        if (slug === "failed") {
          response.writeHead(400, { "Content-Type": "text/plain" });
          response.end("Fixture publish rejected");
        } else {
          writeJson(response, 200, {
            ok: true,
            skillId: slug,
            versionId: `${slug}-version`,
            publicationStatus: slug === "pending" ? "pending" : "published",
          });
        }
      } else {
        writeJson(response, 404, { error: "Unexpected fixture request" });
      }
    });
    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    servers.push(server);
    const registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const configPath = await writeConfigWithToken(workdir, registry);
    const result = await runNodeAsync(
      [
        binPath,
        "--workdir",
        workdir,
        "--registry",
        registry,
        "--no-input",
        "sync",
        "--all",
        "--owner",
        "artifact-user",
        "--json",
      ],
      { CLAWHUB_CONFIG_PATH: configPath },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");
    const parsed = JSON.parse(result.stdout);
    expect(parsed.failed).toEqual([
      { slug: "failed", message: expect.stringContaining("Fixture publish rejected") },
    ]);
    expect(result.stdout).toBe(
      `${JSON.stringify(
        {
          ok: false,
          dryRun: false,
          registry,
          roots: [workdir, root],
          owner: "artifact-user",
          summary: {
            wouldPublish: 0,
            published: 1,
            submitted: 1,
            alreadySynced: 1,
            skipped: 0,
            failed: 1,
          },
          wouldPublish: [],
          published: [{ slug: "published", folder: join(root, "published"), version: "1.0.1" }],
          submitted: [
            {
              slug: "pending",
              folder: join(root, "pending"),
              version: "1.0.1",
              status: "pending-publication",
              publicationStatus: "pending",
            },
          ],
          alreadySynced: [{ slug: "synced", folder: join(root, "synced"), version: "1.0.0" }],
          skipped: [],
          failed: parsed.failed,
        },
        null,
        2,
      )}\n`,
    );
    expect(publishedSlugs).toEqual(["failed", "pending", "published"]);
  });

  it("reports unknown top-level commands clearly", async () => {
    const result = runNode([binPath, "nope"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("error: unknown command 'nope'");
    expect(result.stderr).not.toContain("too many arguments");
  });

  it("reports unknown top-level commands after global options", async () => {
    const result = runNode([binPath, "--registry", "https://clawhub.ai", "nope"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("error: unknown command 'nope'");
    expect(result.stderr).not.toContain("too many arguments");
  });

  it("does not mask unknown global options", async () => {
    const result = runNode([binPath, "--bad", "nope"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("error: unknown option '--bad'");
    expect(result.stderr).not.toContain("unknown command 'nope'");
  });

  it("keeps help and version flags terminal", async () => {
    const helpResult = runNode([binPath, "nope", "--help"]);
    const versionResult = runNode([binPath, "--cli-version", "nope"]);

    expect(helpResult.status).toBe(0);
    expect(helpResult.stderr).toBe("");
    expect(helpResult.stdout).toContain("ClawHub CLI");
    expect(versionResult.status).toBe(0);
    expect(versionResult.stderr).toBe("");
    expect(versionResult.stdout).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("supports explicit help commands from the published bin entrypoint", async () => {
    const rootHelp = runNode([binPath, "help"]);
    const skillHelp = runNode([binPath, "help", "skill"]);

    expect(rootHelp.status).toBe(0);
    expect(rootHelp.stderr).toBe("");
    expect(rootHelp.stdout).toContain("Auth:");
    expect(rootHelp.stdout).toContain("Skills:");
    expect(skillHelp.status).toBe(0);
    expect(skillHelp.stderr).toBe("");
    expect(skillHelp.stdout).toContain("Usage: clawhub skill");
  });

  it("publishes a local code plugin in dry-run json mode from built output", async () => {
    const root = await makeTmpDir("clawhub-artifact-");
    const pluginDir = join(root, "demo-plugin");
    await mkdir(join(pluginDir, "src"), { recursive: true });
    await writeFile(
      join(pluginDir, "package.json"),
      JSON.stringify({
        name: "@openclaw/demo-plugin",
        displayName: "Demo Plugin",
        version: "1.0.0",
        openclaw: {
          compat: {
            pluginApi: ">=2026.3.24-beta.2",
            minGatewayVersion: "2026.3.24-beta.2",
          },
          build: {
            openclawVersion: "2026.3.24-beta.2",
            pluginSdkVersion: "2026.3.24-beta.2",
          },
        },
      }),
      "utf8",
    );
    await writeFile(
      join(pluginDir, "openclaw.plugin.json"),
      JSON.stringify({
        id: "demo.plugin",
        configSchema: {
          type: "object",
          additionalProperties: false,
        },
      }),
      "utf8",
    );
    await writeFile(join(pluginDir, "src", "index.ts"), "export const demo = true;\n", "utf8");

    runGit(root, ["init"]);
    runGit(root, ["remote", "add", "origin", "https://github.com/openclaw/demo-plugin.git"]);
    runGit(root, ["add", "."]);
    runGit(root, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "init",
    ]);

    const result = runNode([
      binPath,
      "package",
      "publish",
      pluginDir,
      "--dry-run",
      "--json",
      "--registry",
      "https://clawhub.ai",
      "--site",
      "https://clawhub.ai",
    ]);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout.trim()) as Record<string, unknown>;
    expect(output.name).toBe("@openclaw/demo-plugin");
    expect(output.family).toBe("code-plugin");
    expect(output.version).toBe("1.0.0");
    expect(output.commit).toBeTypeOf("string");
  });

  it("sends one explicit install telemetry event from the built install command", async () => {
    const { registry, requests } = await startLocalRegistry();
    const workdir = await makeTmpDir("clawhub-artifact-install-");
    const configPath = await writeConfigWithToken(workdir, registry);

    const result = await runNodeAsync(
      [
        binPath,
        "--workdir",
        workdir,
        "--registry",
        registry,
        "install",
        "demo",
        "--version",
        "1.0.0",
      ],
      { CLAWHUB_CONFIG_PATH: configPath },
    );

    expect(result.status).toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain("Installed demo");

    const telemetryRequests = requests.filter(
      (request) => request.path === "/api/cli/telemetry/install",
    );
    expect(telemetryRequests).toHaveLength(1);
    expect(telemetryRequests[0]).toEqual({
      method: "POST",
      path: "/api/cli/telemetry/install",
      authorization: "Bearer test-token",
      body: {
        event: "install",
        slug: "demo",
        version: "1.0.0",
      },
    });

    expect(requests.map((request) => request.path)).toEqual([
      "/api/v1/skills/demo",
      "/api/v1/skills/demo/versions/1.0.0",
      "/api/v1/download?slug=demo&version=1.0.0",
      "/api/cli/telemetry/install",
    ]);
  });

  it("keeps a completed force install when backup cleanup fails", async () => {
    const { registry } = await startLocalRegistry();
    const workdir = await makeTmpDir("clawhub-artifact-force-");
    const configPath = await writeConfigWithToken(workdir, registry);
    const skillsDir = join(workdir, "skills");
    const target = join(skillsDir, "demo");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "SKILL.md"), "# Previous version\n");
    const faultModule = join(workdir, "backup-cleanup-fault.mjs");
    await writeFile(
      faultModule,
      `import fs from "node:fs/promises";
import { basename } from "node:path";
import { syncBuiltinESMExports } from "node:module";
const remove = fs.rm;
fs.rm = async (path, options) => {
  if (basename(String(path)).startsWith(".demo.backup-")) {
    process.stderr.write("Injected EBUSY during backup cleanup\\n");
    throw Object.assign(new Error("Backup is busy"), { code: "EBUSY" });
  }
  return remove(path, options);
};
syncBuiltinESMExports();
`,
    );

    const result = await runNodeAsync(
      [
        "--import",
        pathToFileURL(faultModule).href,
        binPath,
        "--workdir",
        workdir,
        "--registry",
        registry,
        "install",
        "demo",
        "--force",
      ],
      { CLAWHUB_CONFIG_PATH: configPath },
    );

    expect(result.stderr).toContain("Injected EBUSY during backup cleanup");
    expect(result.status, result.stderr).toBe(0);
    expect(await readFile(join(target, "SKILL.md"), "utf8")).toContain("A local registry fixture.");
    const lock = JSON.parse(await readFile(join(workdir, ".clawhub", "lock.json"), "utf8"));
    expect(lock.skills.demo.version).toBe("1.0.0");
    const backups = (await readdir(skillsDir)).filter((name) => name.startsWith(".demo.backup-"));
    expect(backups).toHaveLength(1);
    expect(await readFile(join(skillsDir, backups[0]!, "SKILL.md"), "utf8")).toBe(
      "# Previous version\n",
    );
  });

  it("keeps the built dist free of compiled test files", async () => {
    expect(dirname(distCliPath)).toBe(join(packageRoot, "dist"));
    const result = runNode([
      "--input-type=module",
      "--eval",
      `import { readdir } from 'node:fs/promises';
       import { join } from 'node:path';
       const queue = ['${join(packageRoot, "dist").replaceAll("\\", "\\\\")}'];
       const hits = [];
       while (queue.length > 0) {
         const dir = queue.pop();
         for (const entry of await readdir(dir, { withFileTypes: true })) {
           const path = join(dir, entry.name);
           if (entry.isDirectory()) queue.push(path);
           else if (entry.name.includes('.test.')) hits.push(path);
         }
       }
       if (hits.length > 0) {
         console.error(hits.join('\\n'));
         process.exit(1);
       }`,
    ]);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });
});
