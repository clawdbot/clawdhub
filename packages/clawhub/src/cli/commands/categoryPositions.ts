import { apiRequest } from "../../http.js";
import { ApiRoutes, ApiV1CategoryPositionsResponseSchema } from "../../schema/index.js";
import { requireAuthToken } from "../authToken.js";
import { writeJsonIfRequested } from "../output.js";
import { getRegistry } from "../registry.js";
import { normalizePublisherHandle } from "../slug.js";
import type { GlobalOpts } from "../types.js";

export async function cmdCategoryPositions(
  opts: GlobalOpts,
  kind: string,
  category: string,
  options: { publisher: string; json?: boolean },
) {
  const publisher = normalizePublisherHandle(options.publisher);
  if (!publisher) throw new Error("--publisher requires a publisher handle");
  const registry = await getRegistry(opts, { cache: false });
  const token = await requireAuthToken(registry);
  const query = new URLSearchParams({ kind, category, publisher });
  const result = await apiRequest<unknown>(registry, {
    method: "GET",
    path: `${ApiRoutes.categoryPositions}?${query}`,
    token,
  });
  if (
    !ApiV1CategoryPositionsResponseSchema.allows(result) ||
    result.publisher !== publisher ||
    result.kind !== kind ||
    result.category !== category
  ) {
    throw new Error(
      "Could not confirm this report. Use a registry that supports publisher-scoped category positions and check --publisher <handle>.",
    );
  }
  if (writeJsonIfRequested(options.json, result)) return;

  console.log(
    `@${publisher} — ${result.kind} / ${result.category} — as of ${new Date(result.asOf).toISOString()}`,
  );
  console.log(`Browse coverage: ${result.complete ? "complete" : "partial"}`);
  if (!result.items.length) console.log("No positions returned.");
  for (const { position, ref } of result.items) console.log(`${position}  ${ref}`);
}
