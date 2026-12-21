/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { convexTest } from "convex-test";
import { expect, it } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

it("recalls official brands outside the popular window and keeps namesakes distinct", async () => {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const dates = { createdAt: 1, updatedAt: 1 };
    for (const [handle, downloads] of [
      ["north-wind", 0],
      ["northwind-io", 999],
    ] as const) {
      const publisherId = await ctx.db.insert("publishers", {
        ...dates,
        kind: "org",
        handle,
        displayName: "NorthWind",
        totalDownloads: downloads,
        totalInstalls: downloads,
      });
      await ctx.db.insert("officialPublishers", { ...dates, publisherId });
    }
    for (let i = 0; i < 500; i++) {
      await ctx.db.insert("publishers", {
        ...dates,
        kind: "org",
        handle: "other-" + i,
        displayName: "Other",
        totalDownloads: 2,
        totalInstalls: 2,
      });
    }
  });
  for (const query of ["northwind", "North Wind", "nrothwind"]) {
    const { page } = await t.query(api.publishers.listPublicPage, {
      query,
      paginationOpts: { cursor: null, numItems: 1 },
    });
    expect(
      page.map((row) => row.handle),
      query,
    ).toEqual(["north-wind"]);
  }
  const both = await t.query(api.publishers.listPublicPage, {
    query: "northwind",
    paginationOpts: { cursor: null, numItems: 2 },
  });
  expect(both.page.map((row) => row.handle)).toEqual(["north-wind", "northwind-io"]);
});
