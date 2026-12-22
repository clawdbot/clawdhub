import { apiRequest } from "../../http.js";
import { ApiRoutes, ApiV1CategoryPositionsResponseSchema } from "../../schema/index.js";
import { writeJsonIfRequested } from "../output.js";
import { getRegistry } from "../registry.js";
import type { GlobalOpts } from "../types.js";

export async function cmdCategoryPositions(
  opts: GlobalOpts,
  kind: string,
  category: string,
  options: { json?: boolean },
) {
  const registry = await getRegistry(opts, { cache: false });
  const query = new URLSearchParams({ kind, category });
  const result = await apiRequest(
    registry,
    { method: "GET", path: `${ApiRoutes.categoryPositions}?${query}` },
    ApiV1CategoryPositionsResponseSchema,
  );
  if (writeJsonIfRequested(options.json, result)) return;

  console.log(`${result.kind} / ${result.category} — as of ${new Date(result.asOf).toISOString()}`);
  console.log(`Coverage: ${result.complete ? "complete" : "partial"}`);
  if (!result.items.length) console.log("No positions returned.");
  for (const { position, ref } of result.items) console.log(`${position}  ${ref}`);
}
