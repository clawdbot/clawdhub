/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { expect, it, vi } from "vitest";
import { createPackageSeedDefaults } from "../src/__tests__/helpers/packageSeed";
import { upsertPackageSearchDigest } from "./lib/packageSearchDigest";
import { extractPackageDigestFields } from "./lib/packageSearchDigestProjection";
import schema from "./schema";

vi.mock("./lib/verifiedClientIp", () => ({ getVerifiedClientIp: async () => "203.0.113.1" }));
// Exercise the real indexes and HTTP ceiling, using two candidates per internal window
// instead of 200/500 so the fixture stays small. The 64-window allowance is unchanged.
vi.mock("./lib/packageCatalogRead", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/packageCatalogRead")>()),
  MAX_PUBLIC_LIST_PAGE_SIZE: 2,
  MAX_PUBLIC_LIST_FILTER_SCAN_DOCUMENTS: 2,
}));
const modules = import.meta.glob("./**/*.ts");

it.each([
  { curated: false, intersection: true, early: false },
  { curated: true, intersection: true, early: false },
  { curated: false, intersection: true, early: true },
  { curated: true, intersection: true, early: true },
  { curated: false, intersection: true, early: false, fixedFamily: true },
  { curated: false, intersection: false, early: false, fixedFamily: true },
  { curated: false, intersection: false, early: false },
  { curated: true, intersection: false, early: false },
])(
  "traverses past 64 sparse windows: %j",
  async ({ curated, intersection, early, fixedFamily }) => {
    const t = convexTest({ schema, modules });
    registerRateLimiter(t, "rateLimiterV2");
    const ownerUserId = await t.run((ctx) => ctx.db.insert("users", { handle: "budget-fixture" }));
    // 132 higher-ranked nonmatches for EACH capability: picking the rarer single key
    // cannot erase the gap. There are two late matches, optionally preceded by one early match.
    for (let start = 0; start < 266; start += 30)
      await t.run(async (ctx) => {
        for (let rank = start; rank < Math.min(start + 30, 266); rank++) {
          const name = "budget-" + rank;
          const pkgId = await ctx.db.insert("packages", {
            ...createPackageSeedDefaults(),
            name,
            normalizedName: name,
            displayName: name,
            ownerUserId,
            family: !fixedFamily && rank === 265 ? "bundle-plugin" : "code-plugin",
            categories: intersection || rank >= 264 ? ["web"] : ["models"],
            scanStatus: "clean",
            latestVersionSummary: { version: "1.0.0", createdAt: 1, changelog: "" },
            stats: { downloads: 266 - rank, installs: 0, stars: 0, versions: 1 },
          });
          await upsertPackageSearchDigest(ctx, {
            ...extractPackageDigestFields((await ctx.db.get(pkgId))!),
            capabilitySlugs:
              rank >= 264 || (early && rank === 0)
                ? ["tools", "web-fetch"]
                : rank % 2
                  ? ["tools"]
                  : ["web-fetch"],
          });
        }
      });
    const path =
      "/api/v1/plugins?category=web&sort=downloads&isOfficial=false&limit=2&capabilities=" +
      (intersection ? "tools,web-fetch" : "tools") +
      (curated ? "&curated=true" : "") +
      (fixedFamily ? "&family=code-plugin" : "");
    let cursor: string | null = null;
    const seen = new Set<string>();
    const names: string[] = [];
    for (let call = 0; call < 5; call++) {
      const res = await t.fetch(path + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""));
      expect(res.status).toBe(200);
      const page = await res.json();
      if (call === 0) expect(page.items).toHaveLength(intersection ? (early ? 1 : 0) : 2);
      for (const item of page.items) {
        expect(item.capabilities).toEqual(["tools", "web-fetch"]);
        names.push(item.name);
      }
      cursor = page.nextCursor;
      if (cursor === null) break;
      expect(typeof cursor).toBe("string");
      expect(cursor).not.toBe("");
      expect(seen.has(cursor)).toBe(false);
      seen.add(cursor);
    }
    expect(cursor, "must finish within five requests").toBeNull();
    expect(names).toEqual([...(early ? ["budget-0"] : []), "budget-264", "budget-265"]);
  },
);
