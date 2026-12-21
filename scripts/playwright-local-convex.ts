import { spawn, type ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

type LocalConvexBackendConfig = {
  backendVersion: string;
  deploymentName: string;
  instanceSecret: string;
  ports: { cloud: number; site: number };
};

type BackendProcess = { executable: string; args: string[] };
export type LocalConvexCommand = BackendProcess & { phase: "bootstrap" | "backend" };
export type LocalConvexResult = { status: "provisioned" } | { status: "failed"; message: string };

export function localConvexBackendProcess(
  config: LocalConvexBackendConfig,
  stateDir: string,
  cloudUrl: URL,
  siteUrl: URL,
  env: NodeJS.ProcessEnv = process.env,
): BackendProcess {
  if (!/^[a-z0-9][a-z0-9._+-]*$/i.test(config.backendVersion)) {
    throw new Error("Convex reported an invalid local backend version.");
  }
  if (config.ports.cloud !== Number(cloudUrl.port) || config.ports.site !== Number(siteUrl.port)) {
    throw new Error("Convex configured different ports from the isolated local-auth ports.");
  }
  // Convex separates the cache for local provision-host fixtures.
  const provisionHost = env.CONVEX_PROVISION_HOST;
  const rawPort = provisionHost?.split(":")[2];
  const provisionPort = rawPort?.replace(/\/+$/, "");
  if (rawPort && !/^\d+$/.test(provisionPort ?? "")) {
    throw new Error("Convex reported an invalid local provisioning port.");
  }
  const cacheName = provisionHost ? "convex-test" : "convex";
  const cacheSuffix = rawPort && rawPort !== "8050" ? `-${provisionPort}` : "";
  return {
    executable: join(
      homedir(),
      ".cache",
      `${cacheName}${cacheSuffix}`,
      "binaries",
      config.backendVersion,
      "convex-local-backend",
    ),
    args: [
      "--interface",
      "127.0.0.1",
      "--port",
      cloudUrl.port,
      "--site-proxy-port",
      siteUrl.port,
      "--convex-origin",
      cloudUrl.origin,
      "--convex-site",
      siteUrl.origin,
      "--instance-name",
      config.deploymentName,
      "--instance-secret",
      config.instanceSecret,
      "--disable-beacon",
      "--local-storage",
      join(stateDir, "convex_local_storage"),
      join(stateDir, "convex_local_backend.sqlite3"),
    ],
  };
}

if (import.meta.main) {
  if (!process.connected) throw new Error("Local Convex requires its runner's IPC channel.");

  let child: ChildProcess | undefined;
  let stopping = false;
  const killGroup = () => process.kill(-process.pid, "SIGKILL");

  // Keep the process group available for cleanup even if its direct child fails.
  const stopGroup = () => {
    if (stopping) return;
    stopping = true;
    if (!child) killGroup();
    else setTimeout(killGroup, 5_000);
  };
  process.on("SIGTERM", stopGroup);
  process.on("SIGINT", stopGroup);
  process.once("disconnect", () => process.kill(-process.pid, "SIGTERM"));

  const report = (result: LocalConvexResult) => {
    child = undefined;
    if (stopping || !process.connected) killGroup();
    else process.send?.(result);
  };

  process.on("message", ({ executable, args, phase }: LocalConvexCommand) => {
    if (stopping || child) return;
    child = spawn(executable, args, { stdio: "inherit" });
    child.once("error", (error) =>
      report({
        status: "failed",
        message: `Could not start local Convex ${phase}: ${error.message}`,
      }),
    );
    child.once("exit", (code, signal) =>
      report(
        phase === "bootstrap" && code === 0
          ? { status: "provisioned" }
          : {
              status: "failed",
              message: `Local Convex ${phase} exited with ${signal ?? `code ${code}`}.`,
            },
      ),
    );
  });
}
