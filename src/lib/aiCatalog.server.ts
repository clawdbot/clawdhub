import { api } from "../../convex/_generated/api";
import { convexHttp } from "../convex/client";
import {
  catalogEntries,
  directoryEntries,
  serializeCatalog,
  CatalogSizeLimitError,
} from "./aiCatalog";
import { isOwnerRouteHandleSegment } from "./ownerRoute";
import { getClawHubSiteUrl } from "./site";

function unavailable() {
  return new Response("Catalog is being prepared; retry shortly.", {
    status: 503,
    headers: { "Retry-After": "2", "Cache-Control": "no-store" },
  });
}

export async function serveAiCatalog(request: Request, handle?: string) {
  const { searchParams } = new URL(request.url);
  const generation = searchParams.get("generation");
  const section = searchParams.get("section");
  const page = searchParams.get("page");
  const hasShard = generation !== null || section !== null || page !== null;
  if (
    (handle !== undefined && !isOwnerRouteHandleSegment(handle)) ||
    [...searchParams.keys()].some(
      (key) =>
        !["generation", "section", "page"].includes(key) || searchParams.getAll(key).length !== 1,
    ) ||
    (hasShard &&
      (!generation ||
        generation.length > 128 ||
        !page ||
        !/^[0-9]+$/.test(page) ||
        !Number.isSafeInteger(Number(page)) ||
        (handle ? section !== "skills" && section !== "packages" : section !== "publishers")))
  )
    return new Response(null, { status: 400 });
  const origin = getClawHubSiteUrl();
  try {
    let entries;
    if (hasShard) {
      const shard = await convexHttp.query(api.aiCatalogSnapshots.getShard, {
        ...(handle ? { handle } : {}),
        generation: generation!,
        now: Date.now(),
        section: section as "publishers" | "skills" | "packages",
        ordinal: Number(page),
      });
      if (!shard)
        return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
      entries = catalogEntries(origin, shard);
    } else {
      const directory = await convexHttp.query(api.aiCatalogSnapshots.getDirectory, {
        now: Date.now(),
        ...(handle ? { handle } : {}),
      });
      if (directory.status === "not-found")
        return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
      if (directory.status === "building" || directory.refreshNeeded)
        await convexHttp.mutation(api.aiCatalogSnapshots.ensureDirectory, handle ? { handle } : {});
      if (directory.status === "building") return unavailable();
      entries = directoryEntries(
        origin,
        handle
          ? "/" + encodeURIComponent(handle.toLowerCase()) + "/ai-catalog.json"
          : "/.well-known/ai-catalog.json",
        directory.generation,
        directory.counts,
      );
    }
    const json = serializeCatalog(entries);
    const etag =
      '"' +
      Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(json))).toString(
        "hex",
      ) +
      '"';
    // Membership is cached, permission is not. Recheck live eligibility even on a conditional GET.
    const headers = {
      "Content-Type": "application/ai-catalog+json",
      "Cache-Control": "public, no-cache",
      ETag: etag,
      "Access-Control-Allow-Origin": "*",
    };
    if (request.headers.get("if-none-match") === etag)
      return new Response(null, { status: 304, headers });
    return new Response(request.method === "HEAD" ? null : json, { headers });
  } catch (error) {
    if (error instanceof CatalogSizeLimitError) return unavailable();
    throw error;
  }
}
