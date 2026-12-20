/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

beforeEach(() => {
  vi.stubEnv("CLAWHUB_ENV", "");
  vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
});
afterEach(() => vi.unstubAllEnvs());

async function fixture(withTopics = false) {
  const t = convexTest(schema, modules);
  registerRateLimiter(t, "rateLimiterV2");
  const ownerUserId = await t.run((ctx) => ctx.db.insert("users", { handle: "fixture" }));
  const expected: string[] = [];
  for (let start = 0; start < 320; start += 40) {
    await t.run(async (ctx) => {
      for (let i = start; i < start + 40; i++) {
        const slug = `entry-${i}`;
        const hidden: Partial<Doc<"skills">> =
          i === 0
            ? { moderationStatus: "hidden" }
            : i === 1
              ? { softDeletedAt: 10 }
              : i === 2
                ? { moderationStatus: "active", moderationReason: "pending.scan" }
                : i === 3
                  ? { moderationStatus: "removed" }
                  : i === 4
                    ? { moderationFlags: ["flagged.suspicious"] }
                    : {};
        const finance = i < 5 || i % 35 === 0;
        const skill = {
          slug,
          displayName: slug,
          ownerUserId,
          categories: finance ? ["development", "finance"] : ["development"],
          topics: withTopics && i % 2 === 0 ? ["payments"] : undefined,
          isSuspicious: i === 4,
          tags: {},
          stats: { downloads: 0, stars: 0, comments: 0, versions: 1 },
          createdAt: 1,
          updatedAt: 1000 - Math.floor(i / 5),
          ...hidden,
        };
        const skillId = await ctx.db.insert("skills", skill);
        await ctx.db.insert("skillSearchDigest", {
          ...skill,
          skillId,
          ownerHandle: "fixture",
          ownerKind: "user",
          ownerDisplayName: "Fixture",
        });
        if (skill.topics) {
          await ctx.db.insert("skillTopicSearchDigest", {
            skillId,
            topic: "payments",
            updatedAt: skill.updatedAt,
            createdAt: skill.createdAt,
            isSuspicious: skill.isSuspicious,
            softDeletedAt: skill.softDeletedAt,
          });
        }
        if (finance && i >= 5) expected.push(slug);
      }
    });
  }
  return { t, expected };
}

it("fills a sparse first preview without exposing held rows, and resumes on the unseen row", async () => {
  const { t, expected } = await fixture();
  const read = async (cursor?: string) => {
    const params = new URLSearchParams({ category: "finance", limit: "20" });
    if (cursor) params.set("cursor", cursor);
    const response = await t.fetch("/api/v1/skills?" + params);
    expect(response.status).toBe(200);
    return (await response.json()) as { items: { slug: string }[]; nextCursor: string | null };
  };
  const first = await read();
  expect(first.items.map(({ slug }) => slug)).toEqual(expected.slice(0, 8));
  expect(first.nextCursor).toBeTruthy();
  const last = await read(first.nextCursor!);
  expect(last.items.map(({ slug }) => slug)).toEqual(expected.slice(8));
  expect(last.nextCursor).toBeNull();
});

it("resumes tied full-key and legacy prefix cursors, including ascending nonsuspicious ranges", async () => {
  const { t } = await fixture();
  for (const dir of ["asc", "desc"] as const) {
    const args = {
      categorySlug: "development",
      dir,
      sort: "updated" as const,
      numItems: 8,
      nonSuspiciousOnly: true,
    };
    const first = await t.query(api.skills.listPublicPageV4, args);
    expect(first.page).toHaveLength(8);
    const cursor = JSON.parse(first.nextCursor!) as { index: string; key: unknown[] };
    expect(cursor.index).toBe("by_nonsuspicious_updated");
    const boundary = first.page.at(-1)!.skill.updatedAt;
    const tail = await t.query(api.skills.listPublicPageV4, { ...args, cursor: first.nextCursor! });
    expect(tail.page[0].skill.updatedAt).toBe(boundary);
    expect(tail.page.map(({ skill }) => skill.slug)).not.toContain(first.page.at(-1)!.skill.slug);
    const legacy = await t.query(api.skills.listPublicPageV4, {
      ...args,
      cursor: JSON.stringify(cursor.key.slice(0, 3)),
    });
    for (const { skill } of legacy.page)
      expect(dir === "asc" ? skill.updatedAt > boundary : skill.updatedAt < boundary).toBe(true);
    expect(legacy.page).toHaveLength(8);
  }
});

it("advances an empty window without spending a second scan budget", async () => {
  const { t } = await fixture();
  const args = { categorySlug: "lifestyle", numItems: 20, sort: "updated" as const };
  const first = await t.query(api.skills.listPublicPageV4, args);
  expect(first.page).toEqual([]);
  expect(first.nextCursor).toBeTruthy();
  const rest = await t.query(api.skills.listPublicPageV4, { ...args, cursor: first.nextCursor! });
  expect(rest).toEqual({ page: [], hasMore: false, nextCursor: null });
});

it("intersects the stored category and topic, including on continuation", async () => {
  const { t } = await fixture(true);
  const args = {
    categorySlug: "finance",
    topic: "payments",
    numItems: 2,
    sort: "updated" as const,
  };
  const first = await t.query(api.skills.listPublicPageV4, args);
  const found = first.page.map(({ skill }) => skill.slug);
  let cursor = first.nextCursor;
  const seen = new Set<string>();
  while (cursor) {
    expect(seen.has(cursor)).toBe(false);
    seen.add(cursor);
    expect(JSON.parse(cursor).index).toBe("by_active_topic_updated");
    const next = await t.query(api.skills.listPublicPageV4, { ...args, cursor });
    found.push(...next.page.map(({ skill }) => skill.slug));
    cursor = next.nextCursor;
  }
  expect(found).toEqual(["entry-70", "entry-140", "entry-210", "entry-280"]);
});

it("keeps the old scan boundary and stored-category precedence for legacy keyword arguments", async () => {
  const { t, expected } = await fixture();
  for (const keywords of [
    { categoryKeywords: ["unrelated"] },
    { excludeCategoryKeywords: ["entry"] },
  ]) {
    const args = { categorySlug: "finance", numItems: 20, sort: "updated" as const, ...keywords };
    const first = await t.query(api.skills.listPublicPageV4, args);
    expect(first.page.map(({ skill }) => skill.slug)).toEqual(expected.slice(0, 6));
    expect(first.nextCursor).toBeTruthy();
    const next = await t.query(api.skills.listPublicPageV4, { ...args, cursor: first.nextCursor! });
    expect(next.page.map(({ skill }) => skill.slug)).toEqual(expected.slice(6));
    expect(next.nextCursor).toBeNull();
  }
});
