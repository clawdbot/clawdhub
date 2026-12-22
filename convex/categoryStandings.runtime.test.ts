/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { convexTest } from "convex-test";
import { expect, it } from "vitest";
import { api } from "./_generated/api";
import { syncSkillSearchDigestForSkill } from "./lib/skillSearchDigest";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

it("does not rank removed template URL filters against the unfiltered directory", async () => {
  const t = convexTest(schema, modules);
  expect(
    await t.query(api.categoryStandings.getPublicCategoryStanding, {
      kind: "template",
      category: "personal",
    }),
  ).toMatchObject({ items: [], complete: false });
});

it("uses the native category's curated prefix and keeps same-slug skills distinct", async () => {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const insert = async (handle: string, highlighted: boolean) => {
      const ownerUserId = await ctx.db.insert("users", { handle });
      const id = await ctx.db.insert("skills", {
        slug: "shared",
        displayName: "Shared",
        categories: ["automation"],
        ownerUserId,
        badges: highlighted ? { highlighted: { at: 1, byUserId: ownerUserId } } : {},
        tags: {},
        stats: { downloads: highlighted ? 1 : 1000, comments: 0, stars: 0, versions: 0 },
        moderationStatus: "active",
        createdAt: 1,
        updatedAt: 1,
      });
      await syncSkillSearchDigestForSkill(ctx, await ctx.db.get(id));
      return id;
    };
    return [await insert("featured-studio", true), await insert("community-studio", false)];
  });
  const positions = await t.query(api.categoryStandings.getPublicCategoryStanding, {
    kind: "skill",
    category: "automation",
  });
  expect(positions.items).toEqual([
    { key: ids[0], position: 1 },
    { key: ids[1], position: 2 },
  ]);
});
