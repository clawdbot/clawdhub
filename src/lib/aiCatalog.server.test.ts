import { beforeEach, expect, it, vi } from "vitest";
const query = vi.fn(),
  mutation = vi.fn();
vi.mock("../convex/client", () => ({ convexHttp: { query, mutation } }));
vi.mock("./site", () => ({ getClawHubSiteUrl: () => "https://example.test" }));
const { serveAiCatalog } = await import("./aiCatalog.server");
beforeEach(() => {
  query.mockReset();
  mutation.mockReset();
});
it("starts a cold build without advertising an incomplete catalog", async () => {
  query.mockResolvedValue({ status: "building" });
  const result = await serveAiCatalog(
    new Request("https://example.test/.well-known/ai-catalog.json"),
  );
  expect(result.status).toBe(503);
  expect(result.headers.get("retry-after")).toBe("2");
  expect(result.headers.get("cache-control")).toBe("no-store");
  expect(mutation).toHaveBeenCalledTimes(1);
});
it("serves sibling shard URLs and conditionally revalidates the directory", async () => {
  query.mockResolvedValue({
    status: "ready",
    generation: "snapshot",
    counts: { publishers: 2, skills: 0, packages: 0 },
    refreshNeeded: false,
  });
  const url = "https://example.test/.well-known/ai-catalog.json";
  const first = await serveAiCatalog(new Request(url));
  expect((await first.json()).entries).toHaveLength(2);
  expect(
    (
      await serveAiCatalog(
        new Request(url, { headers: { "if-none-match": first.headers.get("etag")! } }),
      )
    ).status,
  ).toBe(304);
  expect(query).toHaveBeenCalledTimes(2);
  expect(mutation).not.toHaveBeenCalled();
});
it("rechecks live leaf eligibility before returning 304", async () => {
  query.mockResolvedValue({ kind: "publishers", items: [{ handle: "demo", displayName: "Demo" }] });
  const url =
    "https://example.test/.well-known/ai-catalog.json?generation=snapshot&section=publishers&page=0";
  const first = await serveAiCatalog(new Request(url));
  query.mockResolvedValue({ kind: "publishers", items: [] });
  const next = await serveAiCatalog(
    new Request(url, { headers: { "if-none-match": first.headers.get("etag")! } }),
  );
  expect(next.status).toBe(200);
  expect((await next.json()).entries).toEqual([]);
});
it.each([
  "?cursor=old",
  "?generation=one",
  "?generation=one&section=skills&page=0",
  "?generation=one&section=publishers&page=-1",
  "?generation=one&section=publishers&page=0&page=1",
])("rejects invalid root shard requests: %s", async (suffix) => {
  expect(
    (await serveAiCatalog(new Request("https://example.test/.well-known/ai-catalog.json" + suffix)))
      .status,
  ).toBe(400);
  expect(query).not.toHaveBeenCalled();
});
it("returns 404 for a hidden publisher or retired shard", async () => {
  query.mockResolvedValue({ status: "not-found" });
  expect(
    (await serveAiCatalog(new Request("https://example.test/missing/ai-catalog.json"), "missing"))
      .status,
  ).toBe(404);
  query.mockResolvedValue(null);
  expect(
    (
      await serveAiCatalog(
        new Request(
          "https://example.test/missing/ai-catalog.json?generation=old&section=packages&page=0",
        ),
        "missing",
      )
    ).status,
  ).toBe(404);
});
