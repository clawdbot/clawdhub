import { assertValidCatalog, mediaTypes, type AICatalog, type CatalogEntry } from "ai-catalog-sdk";
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";

type CatalogShard = NonNullable<FunctionReturnType<typeof api.aiCatalogSnapshots.getShard>>;
type ChunkCounts = { publishers: number; skills: number; packages: number };
const MAX_CATALOG_BYTES = 10 * 1024 * 1024;
export class CatalogSizeLimitError extends Error {}

export function directoryEntries(
  origin: string,
  path: string,
  generation: string,
  counts: ChunkCounts,
) {
  const entries: CatalogEntry[] = [];
  let size = 512;
  for (const section of ["publishers", "skills", "packages"] as const) {
    for (let page = 0; page < counts[section]; page++) {
      const url = new URL(path, origin);
      url.searchParams.set("generation", generation);
      url.searchParams.set("section", section);
      url.searchParams.set("page", String(page));
      const entry = {
        identifier: url.href,
        url: url.href,
        type: mediaTypes.aiCatalog,
        displayName: section + " " + (page + 1),
      };
      size += new TextEncoder().encode(JSON.stringify(entry)).byteLength + 1;
      if (size > MAX_CATALOG_BYTES)
        throw new CatalogSizeLimitError("Catalog directory exceeds 10 MiB");
      entries.push(entry);
    }
  }
  return entries;
}

export function catalogEntries(origin: string, shard: CatalogShard): CatalogEntry[] {
  if (shard.kind === "publishers")
    return shard.items.map((publisher) => ({
      identifier: "urn:air:clawhub.ai:" + publisher.handle + ":catalog",
      type: mediaTypes.aiCatalog,
      displayName: publisher.displayName,
      url: new URL("/" + encodeURIComponent(publisher.handle) + "/ai-catalog.json", origin).href,
    }));
  return shard.items.map((item) => ({
    identifier:
      "urn:air:clawhub.ai:" + shard.handle + "/" + encodeURIComponent(item.name) + ":" + item.kind,
    displayName: item.displayName,
    type:
      item.kind === "skill"
        ? mediaTypes.agentSkillZip
        : item.kind === "agent-plugin"
          ? mediaTypes.agentPluginZip
          : "application/vnd.clawhub." + item.kind + (item.gzip ? "+gzip" : "+zip"),
    version: item.version,
    url: new URL(item.path, origin).href,
    ...(item.description ? { description: item.description } : {}),
    ...(item.tags.length ? { tags: item.tags } : {}),
    ...(item.representativeQueries.length
      ? { representativeQueries: item.representativeQueries }
      : {}),
  }));
}

export function serializeCatalog(entries: CatalogEntry[]) {
  const catalog = {
    specVersion: "0.9",
    host: { identifier: "clawhub.ai", displayName: "ClawHub" },
    entries,
  } satisfies AICatalog;
  assertValidCatalog(catalog);
  const json = JSON.stringify(catalog);
  if (new TextEncoder().encode(json).byteLength > MAX_CATALOG_BYTES)
    throw new CatalogSizeLimitError("Catalog exceeds 10 MiB");
  return json;
}
