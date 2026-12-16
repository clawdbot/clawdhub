import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../__tests__/helpers/deferred";
import { usePluginRouteLinks } from "./usePluginRouteLinks";

type Plugin = { name: string; ownerHandle?: string };
type Input = { name: string; ownerHandle: string };
type Row = Input & { routeId?: string; officialId?: string };

function RowLink({ item }: { item: Plugin }) {
  const getHref = usePluginRouteLinks([item]);
  return <a href={getHref(item)}>{item.name}</a>;
}

function batchResponse(rows: (Row | null)[]) {
  return Response.json({ status: "success", value: rows, logLines: [] });
}

beforeEach(() => vi.stubEnv("VITE_CONVEX_URL", "https://test.convex.cloud"));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("coalesces mounted rows into anonymous batches of 30, reusing in-flight and cached identities", async () => {
  const batches: Input[][] = [];
  const fetcher = vi.fn((_url: string, init: RequestInit & { body: string }) => {
    const body = JSON.parse(init.body);
    expect(body.path).toBe("publicPluginDiscovery:pluginRouteIds");
    expect(init.credentials).toBe("omit");
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    const items = body.args[0].items as Input[];
    batches.push(items);
    return Promise.resolve(
      batchResponse(items.map((item) => ({ ...item, routeId: "verified-" + item.name }))),
    );
  });
  vi.stubGlobal("fetch", fetcher);
  const items = Array.from({ length: 31 }, (_, index) => ({
    ownerHandle: "batch-test",
    name: "pkg-" + index,
  }));
  const { unmount } = await act(async () =>
    render(
      <>
        {[...items, items[0]!].map((item, index) => (
          <RowLink key={index} item={item} />
        ))}
      </>,
    ),
  );
  expect(batches.map((batch) => batch.length)).toEqual([30, 1]);
  expect(batches.flat()).toEqual(items);
  expect(
    screen.getAllByRole("link", { name: "pkg-0" }).map((link) => link.getAttribute("href")),
  ).toEqual(["/batch-test/plugins/verified-pkg-0", "/batch-test/plugins/verified-pkg-0"]);
  unmount();
  await act(async () => render(<RowLink item={items[30]!} />));
  expect(screen.getByRole("link").getAttribute("href")).toBe("/batch-test/plugins/verified-pkg-30");
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("never promotes a wrong package, wrong owner, or unknown identity to a short link", async () => {
  const items = [
    { name: "@scope/verified" },
    { name: "community", ownerHandle: "maker" },
    { name: "badge-only", ownerHandle: "maker", officialId: "unverified" },
    { name: "collision", ownerHandle: "maker" },
    { name: "moved", ownerHandle: "maker" },
    { name: "ownerless" },
  ];
  const fetcher = vi.fn((_url: string, init: RequestInit & { body: string }) => {
    const requested = JSON.parse(init.body).args[0].items as Input[];
    expect(requested).toHaveLength(5);
    expect(requested[0]).toEqual({ name: "@scope/verified", ownerHandle: "scope" });
    return Promise.resolve(
      batchResponse([
        { ...requested[0]!, officialId: "official-id", routeId: "official-id" },
        { ...requested[1]!, routeId: "community-id" },
        null,
        { ...requested[3]!, name: "different", officialId: "wrong" },
        { ...requested[4]!, ownerHandle: "other", routeId: "wrong" },
      ]),
    );
  });
  vi.stubGlobal("fetch", fetcher);
  await act(async () =>
    render(
      <>
        {items.map((item) => (
          <RowLink key={item.name} item={item} />
        ))}
      </>,
    ),
  );
  expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
    "/plugins/official-id",
    "/maker/plugins/community-id",
    "/maker/plugins/badge-only",
    "/maker/plugins/collision",
    "/maker/plugins/moved",
    "/plugins/ownerless",
  ]);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("ignores the previous row's response when search replaces a result in place", async () => {
  const old = { name: "slow-result", ownerHandle: "search" };
  const next = { name: "new-result", ownerHandle: "search" };
  const oldResponse = deferred<Response>();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockReturnValueOnce(oldResponse.promise)
      .mockResolvedValueOnce(batchResponse([{ ...next, routeId: "new-id" }])),
  );
  const { rerender } = await act(async () => render(<RowLink item={old} />));
  await act(async () => rerender(<RowLink item={next} />));
  await act(async () => oldResponse.resolve(batchResponse([{ ...old, officialId: "stale-id" }])));
  expect(screen.getByRole("link").getAttribute("href")).toBe("/search/plugins/new-id");
});

it("keeps the legacy link when discovery is unavailable and retries on a later visit", async () => {
  const item = { name: "rolling-deploy", ownerHandle: "maker" };
  const fetcher = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(batchResponse([{ ...item, routeId: "recovered" }]));
  vi.stubGlobal("fetch", fetcher);
  const { unmount } = await act(async () => render(<RowLink item={item} />));
  expect(screen.getByRole("link").getAttribute("href")).toBe("/maker/plugins/rolling-deploy");
  unmount();
  await act(async () => render(<RowLink item={item} />));
  expect(screen.getByRole("link").getAttribute("href")).toBe("/maker/plugins/recovered");
});
