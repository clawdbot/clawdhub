import { apiRequest, registryUrl } from "../../http.js";
import {
  ApiRoutes,
  ApiV1PublisherCreateResponseSchema,
  ApiV1PublisherStatsResponseSchema,
} from "../../schema/index.js";
import { requireAuthToken } from "../authToken.js";
import { writeJsonIfRequested } from "../output.js";
import { getRegistry } from "../registry.js";
import { normalizePublisherHandle } from "../slug.js";
import type { GlobalOpts } from "../types.js";

type PublisherCreateOptions = {
  displayName?: string;
  json?: boolean;
};

function normalizePublisherHandleOrFail(handle: string) {
  const normalized = normalizePublisherHandle(handle);
  if (!normalized) throw new Error("Publisher handle is required");
  return normalized;
}

export async function cmdCreatePublisher(
  opts: GlobalOpts,
  handle: string,
  options: PublisherCreateOptions = {},
) {
  const normalizedHandle = normalizePublisherHandleOrFail(handle);
  const displayName = options.displayName?.trim();
  const registry = await getRegistry(opts, { cache: true });
  const token = await requireAuthToken(registry);
  const result = await apiRequest(
    registry,
    {
      method: "POST",
      path: ApiRoutes.publishers,
      token,
      body: {
        handle: normalizedHandle,
        ...(displayName ? { displayName } : {}),
      },
    },
    ApiV1PublisherCreateResponseSchema,
  );

  if (writeJsonIfRequested(options.json, result)) return;

  console.log(`OK. Created publisher @${result.handle}.`);
}

type PublisherStatsOptions = {
  from?: string;
  to?: string;
  kind?: "skill" | "plugin" | "template";
  artifact?: string;
  cursor?: string;
  limit?: string;
  json?: boolean;
};

export async function cmdPublisherStats(
  opts: GlobalOpts,
  handle: string,
  options: PublisherStatsOptions,
) {
  const normalizedHandle = normalizePublisherHandleOrFail(handle);
  if (options.artifact !== undefined && !options.kind)
    throw new Error("--artifact requires --kind");
  if (options.limit !== undefined && !/^(?:[1-9]|10)$/.test(options.limit)) {
    throw new Error("--limit must be an integer from 1 to 10");
  }
  const registry = await getRegistry(opts, { cache: false });
  const token = await requireAuthToken(registry);
  const url = registryUrl(
    `${ApiRoutes.publishers}/${encodeURIComponent(normalizedHandle)}/stats`,
    registry,
  );
  for (const key of ["from", "to", "kind", "artifact", "limit", "cursor"] as const) {
    const value = options[key];
    if (value !== undefined) url.searchParams.set(key, value);
  }
  const result = await apiRequest(
    registry,
    { method: "GET", url: url.toString(), token },
    ApiV1PublisherStatsResponseSchema,
  );
  if (writeJsonIfRequested(options.json, result)) return;

  console.log(`Daily downloads for @${result.handle}: ${result.from} to ${result.to} (UTC)`);
  if (!result.items.length) console.log("No matching artifacts on this page.");
  for (const item of result.items) {
    console.log(`${item.kind} ${item.artifact}`);
    for (const day of item.days) {
      console.log(`  ${day.date}  ${day.downloads ?? "not observed"}`);
      if ("labeledDownloads" in day && day.labeledDownloads?.length) {
        const labels = day.labeledDownloads.map(
          ({ source, downloads }) => `${source}=${downloads}`,
        );
        console.log(`    Labeled downloads: ${labels.join(", ")}`);
      }
    }
  }
  if (result.nextCursor)
    console.log(
      `Next page: pass --from ${result.from} --to ${result.to} --cursor ${result.nextCursor} with the same filters.`,
    );
}
