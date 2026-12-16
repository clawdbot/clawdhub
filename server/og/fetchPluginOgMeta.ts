import { withOgFetchTimeout } from "./ogFetchTimeout";
import { resolveRegistryIconUrl } from "./ogRequest";

export type PluginOgMeta = {
  name: string | null;
  displayName: string | null;
  summary: string | null;
  icon: string | null;
  owner: string | null;
  ownerImage: string | null;
  latestVersion: string | null;
  scanStatus: string | null;
  stats: {
    downloads: number;
  };
};

export async function fetchPluginOgMeta(
  packageName: string,
  apiBase: string,
): Promise<PluginOgMeta | null> {
  try {
    const url = new URL(`/api/v1/packages/${encodeURIComponent(packageName)}`, apiBase);
    const payload = await withOgFetchTimeout(async (signal) => {
      const response = await fetch(url.toString(), {
        headers: { Accept: "application/json" },
        signal,
      });
      if (!response.ok) return null;
      return (await response.json()) as {
        package?: {
          name?: string;
          displayName?: string;
          summary?: string | null;
          icon?: string | null;
          latestVersion?: string | null;
          scanStatus?: string | null;
          verification?: { scanStatus?: string | null } | null;
          stats?: unknown;
        } | null;
        owner?: { handle?: string | null; image?: string | null } | null;
      };
    });
    if (!payload) return null;
    const stats = readStats(payload.package?.stats);
    return {
      name: payload.package?.name ?? null,
      displayName: payload.package?.displayName ?? null,
      summary: payload.package?.summary ?? null,
      icon: resolveRegistryIconUrl(payload.package?.icon, apiBase),
      owner: payload.owner?.handle ?? null,
      ownerImage: payload.owner?.image ?? null,
      latestVersion: payload.package?.latestVersion ?? null,
      scanStatus: payload.package?.scanStatus ?? payload.package?.verification?.scanStatus ?? null,
      stats: {
        downloads: readNumber(stats.downloads),
      },
    };
  } catch {
    return null;
  }
}

function readStats(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function readNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
