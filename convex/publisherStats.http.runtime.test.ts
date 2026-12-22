/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { expect, it, vi } from "vitest";
import { hashToken } from "./lib/tokens";
import schema from "./schema";

vi.mock("./lib/verifiedClientIp", () => ({ getVerifiedClientIp: async () => "203.0.113.1" }));
const modules = import.meta.glob("./**/*.ts");
const path = "/api/v1/publishers/notebook/stats";

async function authenticatedRegistry() {
  const t = convexTest(schema, modules);
  registerRateLimiter(t, "rateLimiterV2");
  const token = "notebook-stats-fixture";
  await t.run(async (ctx) => {
    const creator = await ctx.db.insert("users", { handle: "notebook" });
    const publisherId = await ctx.db.insert("publishers", {
      kind: "user",
      handle: "notebook",
      displayName: "Notebook",
      linkedUserId: creator,
      createdAt: 1,
      updatedAt: 1,
    });
    await ctx.db.patch(creator, { personalPublisherId: publisherId });
    await ctx.db.insert("apiTokens", {
      userId: creator,
      label: "test",
      prefix: "test",
      tokenHash: await hashToken(token),
      createdAt: 1,
    });
  });
  return (url: string) => t.fetch(url, { headers: { authorization: "Bearer " + token } });
}

it("returns an authorized report and rejects unsupported or ambiguous filters", async () => {
  const get = await authenticatedRegistry();
  const date = "2025-05-12";
  const response = await get(
    path + "?from=" + date + "&to=" + date + "&kind=skill&artifact=no-item",
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    handle: "notebook",
    from: date,
    to: date,
    items: [],
    nextCursor: null,
  });
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const invalidRange = await get(path + "?from=2025-05-01&to=2025-06-01");
  expect(invalidRange.status).toBe(400);
  expect(await invalidRange.text()).toContain("30 complete UTC days");
  for (const params of [
    "version=latest",
    "q=anything",
    "kind=skill&kind=plugin",
    "kind=other",
    "limit=2.5",
  ]) {
    const rejected = await get(path + "?" + params);
    expect(rejected.status).toBe(400);
    expect(rejected.headers.get("cache-control")).toBe("private, no-store");
  }
});

it("requires a bearer token even for an empty publisher report", async () => {
  const t = convexTest(schema, modules);
  registerRateLimiter(t, "rateLimiterV2");
  const response = await t.fetch(path);
  expect(response.status).toBe(401);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("vary")).toContain("Authorization");
});
