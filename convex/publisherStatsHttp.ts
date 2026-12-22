import { ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { httpAction } from "./functions";
import { requireApiTokenUserOrResponse } from "./httpApiV1/shared";
import { json, text } from "./lib/httpHeaders";

const headers = { "Cache-Control": "private, no-store", Vary: "Authorization" };
const parameters = new Set(["from", "to", "kind", "artifact", "limit", "cursor"]);

const badRequestMessages = new Set([
  "Invalid UTC date",
  "Expected up to 30 complete UTC days",
  "Invalid limit",
  "Invalid publisher handle",
  "Invalid cursor",
  "Invalid artifact filter",
  "Invalid package name",
  "Invalid skill slug",
]);

export const get = httpAction(async (ctx, request) => {
  const url = new URL(request.url);
  const path = /^\/api\/v1\/publishers\/([^/]+)\/stats$/.exec(url.pathname);
  if (!path) return text("Not found", 404, headers);
  const auth = await requireApiTokenUserOrResponse(ctx, request, headers);
  if (!auth.ok) return auth.response;
  let handle: string;
  try {
    handle = decodeURIComponent(path[1]);
  } catch {
    return text("Invalid publisher handle", 400, headers);
  }
  const params = url.searchParams;
  for (const key of params.keys()) {
    if (!parameters.has(key) || params.getAll(key).length !== 1 || !params.get(key))
      return text("Unknown, empty, or repeated stats parameter", 400, headers);
  }
  const kind = params.get("kind");
  if (kind !== null && kind !== "skill" && kind !== "plugin" && kind !== "template")
    return text("kind must be skill, plugin or template", 400, headers);
  const limit = params.get("limit");
  if (limit !== null && !/^(?:[1-9]|10)$/.test(limit))
    return text("limit must be an integer from 1 to 10", 400, headers);
  try {
    const result = await ctx.runQuery(internal.publisherStats.getDailyInternal, {
      actorUserId: auth.userId,
      handle,
      from: params.get("from") ?? undefined,
      to: params.get("to") ?? undefined,
      kind: kind ?? undefined,
      artifact: params.get("artifact") ?? undefined,
      limit: limit === null ? undefined : Number(limit),
      cursor: params.get("cursor") ?? undefined,
    });
    return json(result, 200, headers);
  } catch (error) {
    if (error instanceof ConvexError) {
      if (error.data === "Publisher stats page unavailable") return text(error.data, 503, headers);
      if (error.data === "Forbidden") return text("Publisher access required", 403, headers);
      if (error.data === "Unauthorized") return text("Unauthorized", 401, headers);
      // Surface only fixed report validation messages, never raw platform errors or input.
      if (typeof error.data === "string" && badRequestMessages.has(error.data))
        return text(error.data, 400, headers);
    }
    throw error;
  }
});
