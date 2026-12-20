/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { internal } from "./_generated/api";
import { getFirstSearchToken } from "./lib/skillSearchDigestProjection";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

async function fixture() {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const ownerUserId = await t.run((ctx) =>
    ctx.db.insert("users", { handle: "owner", createdAt: 1, updatedAt: 1 }),
  );
  const insert = async (args: {
    slug: string;
    createdAt: number;
    updatedAt: number;
    topics?: string[];
    curated?: boolean;
    unavailable?: boolean;
    indexed?: boolean;
  }) => {
    const { slug, createdAt, updatedAt, topics, curated, unavailable, indexed } = args;
    await t.run(async (ctx) => {
      const text = { slug, displayName: slug, summary: "Calendar synchronization for teams." };
      const times = { createdAt, updatedAt };
      const skill = {
        ...text,
        ...times,
        ownerUserId,
        tags: {},
        stats: { downloads: 0, stars: 0, versions: 1, comments: 0 },
        isSuspicious: false,
        badges: curated ? { highlighted: { at: 1, byUserId: ownerUserId } } : undefined,
        topics,
      };
      const skillId = await ctx.db.insert("skills", skill);
      await ctx.db.insert("skillSearchDigest", {
        ...skill,
        skillId,
        ownerHandle: "owner",
        publicVersion: unavailable ? { status: "unavailable" } : undefined,
        ...(indexed
          ? {
              normalizedSlug: slug,
              normalizedSlugFirstToken: getFirstSearchToken(slug),
              normalizedDisplayName: slug,
              normalizedDisplayNameFirstToken: getFirstSearchToken(slug),
            }
          : {}),
      });
      if (curated) await ctx.db.insert("curatedSkillSearchDigest", { ...times, ...text, skillId });
      for (const topic of topics ?? []) {
        await ctx.db.insert("skillTopicSearchDigest", { ...times, skillId, topic });
      }
    });
  };
  return { t, insert };
}

describe("keyword search recall work", () => {
  it("uses complete digest rows already read by direct indexes without weakening visibility", async () => {
    const { t, insert } = await fixture();
    await insert({
      slug: "calendar-main",
      createdAt: 1,
      updatedAt: 1,
      topics: ["calendar"],
      curated: true,
      indexed: true,
    });
    await insert({
      slug: "calendar-hidden",
      createdAt: 2,
      updatedAt: 2,
      topics: ["calendar"],
      curated: true,
      unavailable: true,
      indexed: true,
    });
    await insert({ slug: "topic-only", createdAt: 3, updatedAt: 3, topics: ["calendar"] });

    await expect(
      t.query(async (ctx) => {
        const rows = await ctx.runQuery(internal.search.directPrefixSkillMatches, {
          query: "calendar",
        });
        return {
          slugs: rows.map((row) => row.skill.slug),
          databaseQueries: (await ctx.meta.getTransactionMetrics()).databaseQueries.used,
        };
      }),
      // The curated, two topic and six text scans are unchanged; only the
      // topic-only candidate is missing a complete digest from the text scans.
    ).resolves.toEqual({ slugs: ["calendar-main", "topic-only"], databaseQueries: 10 });
  });

  it("shares indirect digest reads without changing curated and topic recall order", async () => {
    const { t, insert } = await fixture();
    await insert({
      slug: "organizer",
      createdAt: 1,
      updatedAt: 1,
      topics: ["calendar", "calendar-sync"],
      curated: true,
    });
    await insert({ slug: "reminder", createdAt: 2, updatedAt: 2, topics: ["calendar-sync"] });
    await insert({
      slug: "unavailable",
      createdAt: 3,
      updatedAt: 3,
      topics: ["calendar"],
      unavailable: true,
    });

    await expect(
      t.query(async (ctx) => {
        const rows = await ctx.runQuery(internal.search.directPrefixSkillMatches, {
          query: "calendar",
        });
        return {
          slugs: rows.map((row) => row.skill.slug),
          documentsRead: (await ctx.meta.getTransactionMetrics()).documentsRead.used,
        };
      }),
      // One curated row, two exact-topic rows, and four prefix-topic rows.
      // Only the three distinct skill digests are read in addition to those.
    ).resolves.toEqual({ slugs: ["organizer", "reminder"], documentsRead: 10 });
  });

  it.each([
    { nonSuspiciousOnly: false, cutoff: 2, boundary: 2 },
    { nonSuspiciousOnly: true, cutoff: 2, boundary: 2 },
    { nonSuspiciousOnly: false, cutoff: 0, boundary: -0 },
  ])(
    "bounds creation recall at the inclusive $cutoff cutoff (non-suspicious: $nonSuspiciousOnly)",
    async ({ nonSuspiciousOnly, cutoff, boundary }) => {
      const { t, insert } = await fixture();
      await insert({ slug: "old", createdAt: cutoff - 1, updatedAt: 5 });
      await insert({ slug: "at-cutoff", createdAt: boundary, updatedAt: 4 });
      await insert({ slug: "new", createdAt: cutoff + 1, updatedAt: 3 });

      await expect(
        t.query(async (ctx) => {
          const rows = await ctx.runQuery(internal.search.lexicalFallbackSkills, {
            query: "calendar synchronization",
            queryTokens: ["calendar", "synchronization"],
            skipExactSlugLookup: true,
            nonSuspiciousOnly,
            createdAfter: cutoff,
          });
          return {
            slugs: rows.map((row) => row.skill.slug),
            documentsRead: (await ctx.meta.getTransactionMetrics()).documentsRead.used,
          };
        }),
        // Updated recall reads three rows; created recall reads only the two at
        // or above the cutoff. Updated recall still determines the merge order.
      ).resolves.toEqual({ slugs: ["at-cutoff", "new"], documentsRead: 5 });
    },
  );
});
