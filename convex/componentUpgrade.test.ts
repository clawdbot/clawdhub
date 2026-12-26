/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import rateLimiter from "@convex-dev/rate-limiter/test";
import workpool from "@convex-dev/workpool/test";
import { convexTest } from "convex-test";
import { defineSchema, defineTable } from "convex/server";
import previousRateLimiter from "rate-limiter-previous/test";
import { expect, it, vi } from "vitest";
import previousWorkpool from "workpool-previous/test";
import { api, internal } from "./_generated/api";
import schema from "./schema";

type Modules = Record<string, () => Promise<unknown>>;

function switchingModules(previous: Modules, current: Modules, upgraded: () => boolean): Modules {
  return Object.fromEntries(
    [...new Set([...Object.keys(previous), ...Object.keys(current)])].map((key) => [
      key,
      () => {
        const load = (upgraded() ? current : previous)[key];
        if (!load) throw new Error(`Missing component module: ${key}`);
        return load();
      },
    ]),
  );
}

it("retains consumed quota and queued reports when component implementations change", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 8, 16));
  try {
    let upgraded = false;
    const t = convexTest(schema, import.meta.glob("./**/*.ts"));
    const implementations: Record<string, Modules> = {
      rateLimiterV2: switchingModules(
        previousRateLimiter.modules,
        rateLimiter.modules,
        () => upgraded,
      ),
      searchReports: switchingModules(previousWorkpool.modules, workpool.modules, () => upgraded),
    };
    // Register once so both implementations see the same rows and scheduled jobs.
    const registration: typeof t = {
      ...t,
      registerComponent: (name, componentSchema, modules) => {
        const implementation = implementations[name] ?? modules;
        if (name !== "searchReports") {
          return t.registerComponent(name, componentSchema, implementation);
        }
        // The in-memory schema is fixed at registration. Keep the removed index for
        // the old status query while the old implementation enqueues the report.
        const pendingStart = defineTable(componentSchema.tables.pendingStart.validator)
          .index("scanTs", ["scanTs", "segment"])
          .index("segment", ["segment"])
          .index("workId", ["workId"]);
        return t.registerComponent(
          name,
          defineSchema({ ...componentSchema.tables, pendingStart }),
          implementation,
        );
      },
    };
    rateLimiter.register(registration, "rateLimiterV2");
    workpool.register(registration, "searchReports");

    const quota = {
      name: "component-upgrade",
      key: "retained-user",
      config: { kind: "fixed window" as const, rate: 1, period: 60_000, start: 0 },
    };
    expect(await t.mutation(internal.rateLimits.consumeHttpRateLimitKeyInternal, quota)).toEqual({
      ok: true,
    });
    const staff = await t.run((ctx) => ctx.db.insert("users", { role: "moderator" }));
    const signed = t.withIdentity({ subject: staff });
    const queued = await signed.mutation(api.searchReports.start, {
      view: "recommendations",
      artifactKind: "plugin",
    });
    expect(queued.status).toBe("pending");
    const before = await t.run((ctx) => ctx.db.query("searchReportRuns").unique());
    expect(before?.workId).toBeTruthy();

    upgraded = true;
    expect(await t.run((ctx) => ctx.db.query("searchReportRuns").unique())).toEqual(before);
    expect(
      await signed.query(api.searchReports.status, { reportId: queued.reportId, now: Date.now() }),
    ).toMatchObject({ reportId: queued.reportId, status: "pending" });
    const denied = await t.run(async (ctx) => ({
      now: Date.now(),
      status: await ctx.runMutation(internal.rateLimits.consumeHttpRateLimitKeyInternal, quota),
    }));
    const windowEnd = Date.UTC(2026, 8, 16) + quota.config.period;
    expect(denied.status).toMatchObject({
      ok: false,
      retryAfter: windowEnd - denied.now,
    });
    vi.setSystemTime(windowEnd - 1);
    expect(await t.mutation(internal.rateLimits.consumeHttpRateLimitKeyInternal, quota)).toEqual({
      ok: false,
      retryAfter: 1,
    });
    vi.setSystemTime(windowEnd);
    expect(await t.mutation(internal.rateLimits.consumeHttpRateLimitKeyInternal, quota)).toEqual({
      ok: true,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const ready = await signed.action(api.searchReports.get, { reportId: queued.reportId });
    expect(ready.status).toBe("ready");
    const reused = await signed.mutation(api.searchReports.start, {
      view: "recommendations",
      artifactKind: "plugin",
    });
    expect(reused).toMatchObject({ reportId: queued.reportId, status: "ready" });
  } finally {
    vi.useRealTimers();
  }
});
