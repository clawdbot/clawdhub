/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import { hashToken } from "./lib/tokens";
import schema from "./schema";

vi.mock("./lib/verifiedClientIp", () => ({ getVerifiedClientIp: async () => "203.0.113.1" }));
const modules = import.meta.glob("./**/*.ts");
const path = "/api/v1/publishers/notebook/stats";

afterEach(() => vi.useRealTimers());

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
    for (const slug of ["first", "second"]) {
      await ctx.db.insert("skills", {
        ownerUserId: creator,
        ownerPublisherId: publisherId,
        slug,
        displayName: slug,
        tags: {},
        stats: { downloads: 0, comments: 0, stars: 0, versions: 0 },
        createdAt: 1,
        updatedAt: 1,
      });
    }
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

it("continues a bearer-authenticated default report after UTC midnight without changing its dates", async () => {
  vi.useFakeTimers({ now: new Date("2024-03-01T23:59:59Z"), toFake: ["Date"] });
  const get = await authenticatedRegistry();
  const start = path + "?kind=skill&limit=1";
  const first = await (await get(start)).json();
  expect(first).toMatchObject({
    from: "2024-02-23",
    to: "2024-02-29",
    nextCursor: expect.any(String),
  });
  vi.setSystemTime(new Date("2024-03-02T00:00:01Z"));
  const next = start + "&cursor=" + encodeURIComponent(first.nextCursor);
  const continued = await get(next);
  expect(continued.status).toBe(200);
  expect(await continued.json()).toMatchObject({
    from: first.from,
    to: first.to,
    items: [{ artifact: "second" }],
  });
  expect((await get(next + "&to=2024-03-01")).status).toBe(400);
  expect((await get(start + "&to=2024-03-02")).status).toBe(400);
  expect(await (await get(start)).json()).toMatchObject({ from: "2024-02-24", to: "2024-03-01" });
});

it("requires a bearer token even for an empty publisher report", async () => {
  const t = convexTest(schema, modules);
  registerRateLimiter(t, "rateLimiterV2");
  const response = await t.fetch(path);
  expect(response.status).toBe(401);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("vary")).toContain("Authorization");
});
