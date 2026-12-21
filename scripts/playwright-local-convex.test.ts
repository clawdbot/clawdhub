/* @vitest-environment node */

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
  const { executable, args } = localConvexBackendProcess(config, state, cloud, site);
  expect(executable).toMatch(/\/binaries\/precompiled-2026-10-22-1447815\/convex-local-backend$/);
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
    `${state}/convex_local_storage`,
    `${state}/convex_local_backend.sqlite3`,
  ]);
});

it("rejects a bootstrap config for an unexpected port or binary location", () => {
  expect(() =>
    localConvexBackendProcess(config, state, new URL("http://127.0.0.1:4323"), site),
  ).toThrow("different ports");
  expect(() =>
    localConvexBackendProcess({ ...config, backendVersion: "../outside" }, state, cloud, site),
  ).toThrow("invalid local backend version");
});
