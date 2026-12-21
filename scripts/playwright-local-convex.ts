import { homedir } from "node:os";
import { join } from "node:path";

type LocalConvexBackendConfig = {
  backendVersion: string;
  deploymentName: string;
  instanceSecret: string;
  ports: { cloud: number; site: number };
};

export function localConvexBackendProcess(
  config: LocalConvexBackendConfig,
  stateDir: string,
  cloudUrl: URL,
  siteUrl: URL,
) {
  if (!/^[a-z0-9][a-z0-9._+-]*$/i.test(config.backendVersion)) {
    throw new Error("Convex reported an invalid local backend version.");
  }
  if (config.ports.cloud !== Number(cloudUrl.port) || config.ports.site !== Number(siteUrl.port)) {
    throw new Error("Convex configured different ports from the isolated local-auth ports.");
  }
  const bindAddress = (url: URL) => (url.hostname === "[::1]" ? "::1" : "127.0.0.1");
  const host = bindAddress(cloudUrl);
  if (host !== bindAddress(siteUrl)) {
    throw new Error(
      "The local Convex cloud and site URLs must use the same loopback address family.",
    );
  }
  return {
    executable: join(
      homedir(),
      ".cache",
      "convex",
      "binaries",
      config.backendVersion,
      "convex-local-backend",
    ),
    args: [
      "--interface",
      host,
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
