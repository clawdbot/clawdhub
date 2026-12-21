import { spawn } from "node:child_process";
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
  const provisionPort = provisionHost?.split(":")[2]?.replace(/\/+$/, "");
  if (provisionPort && !/^\d+$/.test(provisionPort)) {
    throw new Error("Convex reported an invalid local provisioning port.");
  }
  const cacheName = provisionHost ? "convex-test" : "convex";
  const cacheSuffix = provisionPort && provisionPort !== "8050" ? `-${provisionPort}` : "";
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

  // The runner creates this process group. Keep its leader available until
  // the backend exits, including when the runner disappears without cleanup.
  process.on("SIGTERM", () => {});
  process.on("SIGINT", () => {});
  process.once("disconnect", () => {
    process.kill(-process.pid, "SIGTERM");
    setTimeout(() => process.kill(-process.pid, "SIGKILL"), 5_000);
  });

  process.on("message", ({ executable, args, phase }: LocalConvexCommand) => {
    const backend = spawn(executable, args, { stdio: "inherit" });
    backend.once("error", (error) => {
      console.error(`Failed to start local Convex ${phase}: ${error.message}`);
      process.exit(1);
    });
    backend.once("exit", (code) => {
      if (!process.connected) {
        process.kill(-process.pid, "SIGKILL");
      } else if (phase === "bootstrap" && code === 0) {
        process.send?.("provisioned");
      } else {
        process.exit(code ?? 1);
      }
    });
  });
}
