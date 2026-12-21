/* @vitest-environment node */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { localConvexBackendProcess } from "./playwright-local-convex";

const config = {
  backendVersion: "precompiled-2026-10-22-1447815",
  deploymentName: "anonymous-fixture",
  instanceSecret: "synthetic-fixture-secret",
  ports: { cloud: 4321, site: 4322 },
};
const cloud = new URL("http://127.0.0.1:4321");
const site = new URL("http://127.0.0.1:4322");
const state = ".convex/local/default";

it("starts the provisioned version with the same loopback deployment and state", () => {
  const { executable, args } = localConvexBackendProcess(config, state, cloud, site, {});
  expect(executable.endsWith(join("binaries", config.backendVersion, "convex-local-backend"))).toBe(
    true,
  );
  expect(args).toEqual([
    "--interface",
    "127.0.0.1",
    "--port",
    "4321",
    "--site-proxy-port",
    "4322",
    "--convex-origin",
    cloud.origin,
    "--convex-site",
    site.origin,
    "--instance-name",
    config.deploymentName,
    "--instance-secret",
    config.instanceSecret,
    "--disable-beacon",
    "--local-storage",
    join(state, "convex_local_storage"),
    join(state, "convex_local_backend.sqlite3"),
  ]);
});

it.each([
  ["8014/", "convex-test-8014"],
  ["8050/", "convex-test-8050"],
  ["8050", "convex-test"],
])("resumes from the binary cache for provision port %s", (port, cacheName) => {
  const { executable } = localConvexBackendProcess(config, state, cloud, site, {
    CONVEX_PROVISION_HOST: `http://127.0.0.1:${port}`,
  });
  expect(executable).toContain(join(cacheName, "binaries"));
});

it.skipIf(process.platform === "win32").each([
  ["bootstrap", "disconnect"],
  ["backend", "disconnect"],
  ["bootstrap", "failure"],
  ["bootstrap", "signal"],
] as const)("cleans up Convex during %s on %s", async (phase, stop) => {
  const directory = await mkdtemp(join(tmpdir(), "clawhub-convex-owner-"));
  const pidFile = join(directory, "backend.pid");
  const owner = spawn("bun", ["scripts/playwright-local-convex.ts"], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const exited = once(owner, "exit");
  try {
    await once(owner, "spawn");
    const stayAlive =
      "require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)";
    const failingBootstrap = `
const spawn = require('node:child_process').spawn;
spawn(process.execPath, ['-e', ${JSON.stringify(stayAlive)}, process.argv[1]], {stdio: 'ignore'});
setInterval(() => {
  if (require('node:fs').existsSync(process.argv[1])) process.exit(7);
}, 10);
`;
    const result = stop === "failure" ? once(owner, "message") : undefined;
    owner.send({
      phase,
      executable: process.execPath,
      args: ["-e", stop === "failure" ? failingBootstrap : stayAlive, pidFile],
    });
    await expect.poll(() => readFile(pidFile, "utf8").catch(() => "")).toMatch(/^\d+$/);
    const backendPid = Number(await readFile(pidFile, "utf8"));
    if (result) {
      expect((await result)[0]).toEqual({
        status: "failed",
        message: "Local Convex bootstrap exited with code 7.",
      });
      expect(owner.exitCode).toBeNull();
    }
    if (stop === "disconnect") owner.disconnect();
    else if (owner.pid) process.kill(-owner.pid, "SIGTERM");
    await exited;
    await expect
      .poll(() => {
        try {
          process.kill(backendPid, 0);
          return true;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
          return false;
        }
      })
      .toBe(false);
  } finally {
    if (owner.pid && owner.exitCode === null && owner.signalCode === null) {
      process.kill(-owner.pid, "SIGKILL");
      await exited;
    }
    await rm(directory, { recursive: true, force: true });
  }
});

it("rejects a bootstrap config for an unexpected port or binary location", () => {
  expect(() =>
    localConvexBackendProcess(config, state, new URL("http://127.0.0.1:4323"), site),
  ).toThrow("different ports");
  expect(() =>
    localConvexBackendProcess({ ...config, backendVersion: "../outside" }, state, cloud, site),
  ).toThrow("invalid local backend version");
});
