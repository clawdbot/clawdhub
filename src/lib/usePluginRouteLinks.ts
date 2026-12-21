import { ConvexHttpClient } from "convex/browser";
import { useEffect, useState } from "react";
import { api } from "../../convex/_generated/api";
import { buildPluginDetailHref, parseScopedPackageName } from "./pluginRoutes";
import { getRequiredRuntimeEnv } from "./runtimeEnv";

type Plugin = { name: string; ownerHandle?: string | null };
type Identity = { name: string; ownerHandle: string };
type Request = { item: Identity; key: string; resolve: (href: string | null) => void };

const BATCH_SIZE = 30;
const CACHE_LIMIT = 512;
const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { href: string | null; expires: number }>();
const inFlight = new Map<string, Promise<string | null>>();
const pending: Request[] = [];

function identityKey(item: Plugin) {
  const owner = (item.ownerHandle?.trim() || parseScopedPackageName(item.name)?.scope)?.replace(
    /^@+/,
    "",
  );
  return owner && item.name ? JSON.stringify([item.name, owner]) : null;
}

async function resolveBatch(batch: Request[]) {
  try {
    // Public URL decisions must never depend on the current viewer's session.
    const client = new ConvexHttpClient(getRequiredRuntimeEnv("VITE_CONVEX_URL"), {
      fetch: (input, init) => fetch(input, { ...init, credentials: "omit" }),
    });
    const rows = await client.query(api.publicPluginDiscovery.pluginRouteIds, {
      items: batch.map(({ item }) => item),
    });
    for (const [index, { item, key, resolve }] of batch.entries()) {
      const row = rows[index];
      const href =
        row?.name === item.name &&
        row.ownerHandle === item.ownerHandle &&
        (row.routeId || row.officialId)
          ? buildPluginDetailHref(item.name, row)
          : null;
      cache.set(key, { href, expires: Date.now() + CACHE_TTL_MS });
      if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
      resolve(href);
    }
  } catch {
    // An offline client or a rolling backend deploy still has a usable legacy URL.
    for (const { resolve } of batch) resolve(null);
  } finally {
    for (const { key } of batch) inFlight.delete(key);
  }
}

function load(key: string): Promise<string | null> {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return Promise.resolve(hit.href);
  const existing = inFlight.get(key);
  if (existing) return existing;
  const [name, ownerHandle] = JSON.parse(key) as [string, string];
  const result = new Promise<string | null>((resolve) => {
    if (!pending.length)
      queueMicrotask(() => {
        // Coalesce even independently rendered rows (e.g. mixed search results).
        while (pending.length) void resolveBatch(pending.splice(0, BATCH_SIZE));
      });
    pending.push({ item: { name, ownerHandle }, key, resolve });
  });
  inFlight.set(key, result);
  return result;
}

/** Resolve only mounted public links; keep SSR and failed lookups on the original href. */
export function usePluginRouteLinks(items: readonly Plugin[]) {
  const keys = JSON.stringify([...new Set(items.map(identityKey).filter((key) => key !== null))]);
  const [links, setLinks] = useState<ReadonlyMap<string, string>>();
  useEffect(() => {
    let active = true;
    const requested = JSON.parse(keys) as string[];
    if (requested.length)
      void Promise.all(requested.map(load)).then((hrefs) => {
        if (!active) return;
        const found = new Map<string, string>();
        hrefs.forEach((href, index) => {
          if (href) found.set(requested[index]!, href);
        });
        setLinks((previous) => (found.size || previous?.size ? found : previous));
      });
    return () => {
      active = false;
    };
  }, [keys]);
  return (item: Plugin, fallback?: string) =>
    links?.get(identityKey(item) ?? "") ??
    fallback ??
    buildPluginDetailHref(item.name, { ownerHandle: item.ownerHandle });
}
