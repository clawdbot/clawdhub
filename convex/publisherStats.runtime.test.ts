/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPackageSeedDefaults } from "../src/__tests__/helpers/packageSeed";
import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const start = Date.UTC(2024, 0, 1);
const DAY = 86_400_000;
const dates = { from: "2024-01-01", to: "2024-01-02" };

async function fixture() {
  const t = convexTest({ schema, modules });
  const ids = await t.run(async (ctx) => {
    const actor = await ctx.db.insert("users", {});
    const publisher = await ctx.db.insert("publishers", {
      kind: "user",
      handle: "fixture",
      displayName: "Fixture",
      linkedUserId: actor,
      createdAt: 1,
      updatedAt: 1,
    });
    const pkg = await ctx.db.insert("packages", {
      ...createPackageSeedDefaults(),
      ownerUserId: actor,
      ownerPublisherId: publisher,
      name: "@fixture/sample",
      normalizedName: "@fixture/sample",
      displayName: "Sample",
      stats: { downloads: 99, installs: 0, stars: 0, versions: 1 },
    });
    return { actor, publisher, pkg };
  });
  return { t, ...ids, session: t.withIdentity({ subject: ids.actor }) };
}

afterEach(() => vi.useRealTimers());

describe("publisher daily aggregate report", () => {
  it("authorizes current organization members, not platform roles or previous members", async () => {
    const { t, actor, session } = await fixture();
    const { staff, org, membership } = await t.run(async (ctx) => {
      const staffId = await ctx.db.insert("users", { role: "admin" });
      const groupId = await ctx.db.insert("publishers", {
        kind: "org",
        handle: "group",
        displayName: "Group",
        createdAt: 1,
        updatedAt: 1,
      });
      const membershipId = await ctx.db.insert("publisherMembers", {
        publisherId: groupId,
        userId: actor,
        role: "owner",
        createdAt: 1,
        updatedAt: 1,
      });
      return { staff: staffId, org: groupId, membership: membershipId };
    });
    const args = { handle: "group", ...dates };
    await expect(t.action(api.publisherStats.getDaily, args)).rejects.toThrow(/Unauthorized/);
    await expect(
      t.withIdentity({ subject: staff }).action(api.publisherStats.getDaily, args),
    ).rejects.toThrow(/Forbidden/);
    await expect(
      t.query(internal.publisherStats.getDailyInternal, {
        ...args,
        actorUserId: staff,
        today: Math.floor(Date.now() / DAY),
      }),
    ).rejects.toThrow(/Forbidden/);
    const spoofed = { ...args, actorUserId: actor };
    await expect(
      t.withIdentity({ subject: staff }).action(api.publisherStats.getDaily, spoofed),
    ).rejects.toThrow();
    for (const role of ["owner", "admin", "publisher"] as const) {
      await t.run((ctx) => ctx.db.patch(membership, { role }));
      await expect(session.action(api.publisherStats.getDaily, args)).resolves.toEqual({
        ...args,
        items: [],
        nextCursor: null,
      });
    }
    await t.run((ctx) => ctx.db.patch(org, { deletedAt: 1 }));
    await expect(session.action(api.publisherStats.getDaily, args)).rejects.toThrow(/Forbidden/);
    await t.run(async (ctx) => {
      await ctx.db.patch(org, { deletedAt: undefined });
      await ctx.db.delete(membership);
    });
    await expect(session.action(api.publisherStats.getDaily, args)).rejects.toThrow(/Forbidden/);
    await expect(
      session.action(api.publisherStats.getDaily, { ...args, handle: "unknown" }),
    ).rejects.toThrow(/Forbidden/);
  });

  it("requires an active personal link; memberships and stale reverse links cannot override it", async () => {
    const { t, actor, publisher, session } = await fixture();
    const other = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { personalPublisherId: publisher });
      await ctx.db.insert("publisherMembers", {
        publisherId: publisher,
        userId,
        role: "owner",
        createdAt: 1,
        updatedAt: 1,
      });
      return userId;
    });
    const args = { handle: "fixture", ...dates };
    await expect(
      t.withIdentity({ subject: other }).action(api.publisherStats.getDaily, args),
    ).rejects.toThrow(/Forbidden/);
    // Legacy link exists only on the account. It is valid only while the publisher has no linked user.
    await t.run(async (ctx) => {
      await ctx.db.patch(publisher, { linkedUserId: undefined });
      await ctx.db.patch(other, { personalPublisherId: undefined });
    });
    await expect(session.action(api.publisherStats.getDaily, args)).rejects.toThrow(/Forbidden/);
    await t.run((ctx) => ctx.db.patch(actor, { personalPublisherId: publisher }));
    await expect(session.action(api.publisherStats.getDaily, args)).resolves.toHaveProperty(
      "items.0.artifact",
      "@fixture/sample",
    );
    await t.run((ctx) => ctx.db.patch(publisher, { deactivatedAt: 1 }));
    await expect(session.action(api.publisherStats.getDaily, args)).rejects.toThrow(/Forbidden/);
    await t.run(async (ctx) => {
      await ctx.db.patch(publisher, { deactivatedAt: undefined });
      await ctx.db.patch(actor, { deactivatedAt: 1 });
    });
    await expect(session.action(api.publisherStats.getDaily, args)).rejects.toThrow(/Unauthorized/);
    await expect(
      t.query(internal.publisherStats.getDailyInternal, {
        ...args,
        actorUserId: actor,
        today: Math.floor(Date.now() / DAY),
      }),
    ).rejects.toThrow(/Unauthorized/);
  });

  it("defaults to seven complete UTC dates across leap day and bounds windows and filters", async () => {
    vi.useFakeTimers({ now: new Date("2024-03-01T00:00:01Z"), toFake: ["Date"] });
    const { session } = await fixture();
    const query = (
      extra: {
        from?: string;
        to?: string;
        limit?: number;
        kind?: "plugin" | "skill";
        artifact?: string;
        cursor?: string;
      } = {},
    ) => session.action(api.publisherStats.getDaily, { handle: "fixture", ...extra });
    expect(await query()).toMatchObject({ from: "2024-02-23", to: "2024-02-29" });
    expect(await query({ to: "2024-01-02" })).toMatchObject({
      from: "2023-12-27",
      to: "2024-01-02",
    });
    expect((await query({ from: "2024-01-31", limit: 10 })).items[0].days).toHaveLength(30);
    for (const extra of [
      { from: "2024-01-30" },
      { from: "2023-02-29" },
      { from: "2024-02-30" },
      { to: "2024-03-01" },
      { to: "2024-03-02" },
      { from: "2024-02-29", to: "2024-02-28" },
      { from: "2024-2-1" },
      { to: "2024-02-29T00:00:00Z" },
      { limit: 0 },
      { limit: 11 },
      { limit: 1.5 },
      { artifact: "sample" },
      { kind: "plugin", artifact: " " },
      { kind: "skill", artifact: "@fixture/sample" },
      { cursor: "not-a-page" },
    ] as const) {
      await expect(query(extra)).rejects.toThrow(/Invalid|Expected/);
    }
  });

  it("pins the default report across UTC midnight but starts a fresh report on the new day", async () => {
    vi.useFakeTimers({ now: new Date("2024-03-01T23:59:59Z"), toFake: ["Date"] });
    const { t, session, actor, publisher } = await fixture();
    await t.run((ctx) =>
      ctx.db.insert("packages", {
        ...createPackageSeedDefaults(),
        ownerUserId: actor,
        ownerPublisherId: publisher,
        name: "next",
        normalizedName: "next",
        displayName: "Next",
        stats: { downloads: 0, installs: 0, stars: 0, versions: 1 },
      }),
    );
    const args = { handle: "fixture", kind: "plugin" as const, limit: 1 };
    const page = await session.action(api.publisherStats.getDaily, args);
    expect(page).toMatchObject({ from: "2024-02-23", to: "2024-02-29" });
    if (!page.nextCursor) throw new Error("Expected continuation");
    vi.setSystemTime(new Date("2024-03-02T00:00:01Z"));
    const continued = { ...args, cursor: page.nextCursor };
    const spoofedClock = { ...args, to: "2024-03-02", today: Date.UTC(2024, 2, 10) / DAY };
    await expect(session.action(api.publisherStats.getDaily, spoofedClock)).rejects.toThrow();
    const [encodedScope, index, token] = JSON.parse(atob(page.nextCursor));
    const scope = JSON.parse(encodedScope);
    scope[2] = Date.UTC(2024, 2, 2) / DAY;
    const futureCursor = btoa(JSON.stringify([JSON.stringify(scope), index, token]));
    await expect(
      session.action(api.publisherStats.getDaily, { ...args, cursor: futureCursor }),
    ).rejects.toThrow(/complete UTC days/);
    expect(await session.action(api.publisherStats.getDaily, continued)).toMatchObject({
      from: page.from,
      to: page.to,
      items: [{ artifact: "next" }],
    });
    await expect(
      session.action(api.publisherStats.getDaily, { ...continued, to: "2024-03-01" }),
    ).rejects.toThrow(/Invalid cursor/);
    await expect(
      session.action(api.publisherStats.getDaily, { ...continued, from: "2024-02-22" }),
    ).rejects.toThrow(/Invalid cursor/);
    expect(await session.action(api.publisherStats.getDaily, args)).toMatchObject({
      from: "2024-02-24",
      to: "2024-03-01",
    });
    await expect(
      session.action(api.publisherStats.getDaily, { ...args, to: "2024-03-02" }),
    ).rejects.toThrow(/complete UTC days/);
  });

  it("bounds inventory pages and rejects cursor reuse outside the authorized report", async () => {
    const { t, actor, publisher, pkg, session } = await fixture();
    await t.run(async (ctx) => {
      for (let i = 1; i <= 11; i++) {
        const name = "package-" + i;
        await ctx.db.insert("packages", {
          ...createPackageSeedDefaults(),
          ownerUserId: actor,
          ownerPublisherId: publisher,
          name,
          normalizedName: name,
          displayName: name,
          stats: { installs: 0, downloads: 0, stars: 0, versions: 1 },
        });
      }
    });
    const args = { handle: "fixture", ...dates, kind: "plugin" as const };
    const first = await session.action(api.publisherStats.getDaily, args);
    expect(first.items).toHaveLength(5);
    const cursor = first.nextCursor;
    if (!cursor) throw new Error("Expected continuation");
    const [scope, index] = JSON.parse(atob(cursor));
    const rejectedContinuation = btoa(JSON.stringify([scope, index, "not-a-position"]));
    await expect(
      session.action(api.publisherStats.getDaily, { ...args, cursor: rejectedContinuation }),
    ).rejects.toThrow(/Invalid cursor/);
    // Activity on a returned artifact must not move it past the cursor.
    await t.run((ctx) => ctx.db.patch(pkg, { updatedAt: 99 }));
    const next = await session.action(api.publisherStats.getDaily, { ...args, cursor, limit: 10 });
    expect(next.items).toHaveLength(7);
    expect(next.nextCursor).toBeNull();
    expect(new Set([...first.items, ...next.items].map((i) => i.artifact)).size).toBe(12);
    await expect(
      session.action(api.publisherStats.getDaily, { ...args, kind: "template", cursor }),
    ).rejects.toThrow(/Invalid cursor/);
    await expect(
      session.action(api.publisherStats.getDaily, { ...args, to: dates.from, cursor }),
    ).rejects.toThrow(/Invalid cursor/);
    await t.run(async (ctx) => {
      await ctx.db.patch(publisher, { linkedUserId: await ctx.db.insert("users", {}) });
    });
    await expect(session.action(api.publisherStats.getDaily, { ...args, cursor })).rejects.toThrow(
      /Forbidden/,
    );
  });

  it("continues past organization and deleted rows to a legacy personal skill while the index builds", async () => {
    const { t, actor, session } = await fixture();
    await t.run(async (ctx) => {
      const org = await ctx.db.insert("publishers", {
        kind: "org",
        handle: "group",
        displayName: "Group",
        createdAt: 1,
        updatedAt: 1,
      });
      for (const slug of ["foreign", "deleted", "legacy"]) {
        await ctx.db.insert("skills", {
          ownerUserId: actor,
          ownerPublisherId: slug === "foreign" ? org : undefined,
          softDeletedAt: slug === "deleted" ? 2 : undefined,
          slug,
          displayName: slug,
          tags: {},
          createdAt: 1,
          updatedAt: 1,
          stats: { downloads: 0, stars: 0, versions: 1, comments: 0 },
        });
      }
    });
    const args = { handle: "fixture", ...dates, kind: "skill" as const, limit: 1 };
    const first = await session.action(api.publisherStats.getDaily, args);
    expect(first.items).toEqual([]);
    if (!first.nextCursor) throw new Error("Expected continuation after the organization row");
    const second = await session.action(api.publisherStats.getDaily, {
      ...args,
      cursor: first.nextCursor,
    });
    expect(second.items).toEqual([]);
    if (!second.nextCursor) throw new Error("Expected continuation after the deleted row");
    const last = await session.action(api.publisherStats.getDaily, {
      ...args,
      cursor: second.nextCursor,
    });
    expect(last.items.map((i) => i.artifact)).toEqual(["legacy"]);
    const exact = await session.action(api.publisherStats.getDaily, {
      ...args,
      artifact: "legacy",
    });
    expect(exact.items).toEqual(last.items);
  });

  it("pages active, currently owned artifacts without including mirrored skills or organization items in personal inventory", async () => {
    const { t, session, actor, publisher } = await fixture();
    await t.run(async (ctx) => {
      const foreignPublisher = await ctx.db.insert("publishers", {
        kind: "org",
        handle: "group",
        displayName: "Group",
        createdAt: 1,
        updatedAt: 1,
      });
      const other = await ctx.db.insert("users", {});
      const fields = { ownerUserId: actor, createdAt: 1, updatedAt: 1, tags: {} };
      const skill = { ...fields, stats: { downloads: 0, stars: 0, versions: 1, comments: 0 } };
      for (const [slug, ownerPublisherId] of [
        ["current", publisher],
        ["legacy", undefined],
        ["foreign", foreignPublisher],
      ] as const) {
        const skillId = await ctx.db.insert("skills", {
          ...skill,
          slug,
          displayName: slug,
          ownerPublisherId,
        });
        await ctx.db.insert("skillDailyStats", {
          skillId,
          day: start / DAY,
          downloads: 7,
          installs: 19,
          updatedAt: 1,
        });
      }
      await ctx.db.insert("skills", {
        ...skill,
        slug: "removed",
        displayName: "removed",
        ownerPublisherId: publisher,
        softDeletedAt: 2,
      });
      for (const [name, family, ownerPublisherId, ownerUserId] of [
        ["mirror", "skill", publisher, actor],
        ["bundle", "bundle-plugin", publisher, other],
        ["template", "claw", undefined, actor],
        ["foreign-pkg", "code-plugin", foreignPublisher, actor],
      ] as const) {
        await ctx.db.insert("packages", {
          ...createPackageSeedDefaults(),
          ...fields,
          name,
          normalizedName: name,
          displayName: name,
          family,
          ownerPublisherId,
          ownerUserId,
          stats: { downloads: 0, installs: 0, stars: 0, versions: 1 },
        });
      }
    });
    const items: Array<{ kind: string; artifact: string }> = [];
    let cursor: string | undefined;
    for (let page = 0; page < 16; page++) {
      const result = await session.action(api.publisherStats.getDaily, {
        handle: "@Fixture",
        ...dates,
        limit: 1,
        cursor,
      });
      expect(result.items.length).toBeLessThanOrEqual(1);
      for (const item of result.items) {
        items.push({ kind: item.kind, artifact: item.artifact });
        if (item.kind === "skill")
          expect(item.days).toEqual([
            { date: dates.from, downloads: 7 },
            { date: dates.to, downloads: null },
          ]);
        if (item.kind === "template")
          expect(item.days).toEqual([
            { date: dates.from, downloads: null },
            { date: dates.to, downloads: null },
          ]);
      }
      if (result.nextCursor === null) {
        cursor = undefined;
        break;
      }
      expect(result.nextCursor).not.toBe(cursor);
      cursor = result.nextCursor;
    }
    expect(cursor).toBeUndefined();
    expect(items.map((i) => i.kind + ":" + i.artifact).sort()).toEqual([
      "plugin:@fixture/sample",
      "plugin:bundle",
      "skill:current",
      "skill:legacy",
      "template:template",
    ]);
    for (const [kind, artifact] of [
      ["plugin", "template"],
      ["template", "bundle"],
      ["skill", "foreign"],
      ["plugin", "foreign-pkg"],
      ["plugin", "mirror"],
      ["skill", "removed"],
    ] as const) {
      expect(
        (
          await session.action(api.publisherStats.getDaily, {
            handle: "fixture",
            ...dates,
            kind,
            artifact,
          })
        ).items,
      ).toEqual([]);
    }
  });

  it("returns observed zero separately from a missing daily row, and only observed source labels", async () => {
    const { t, session, actor, pkg } = await fixture();
    await t.run(async (ctx) => {
      await ctx.db.insert("packageDailyStats", {
        packageId: pkg,
        day: start / DAY,
        downloads: 0,
        installs: 1,
        updatedAt: start,
      });
      await ctx.db.insert("packageInstallSourceDailyStats", {
        packageId: pkg,
        dayStart: start + DAY,
        source: "openclaw-cli",
        downloads: 3,
        updatedAt: start,
      });
      const other = await ctx.db.insert("packages", {
        ...createPackageSeedDefaults(),
        ownerUserId: await ctx.db.insert("users", {}),
        name: "elsewhere",
        normalizedName: "elsewhere",
        displayName: "Elsewhere",
        stats: { downloads: 12, installs: 0, stars: 0, versions: 1 },
      });
      for (const [packageId, dayStart] of [
        [other, start + DAY],
        [pkg, start - DAY],
        [pkg, start + 2 * DAY],
      ] as const) {
        await ctx.db.insert("packageInstallSourceDailyStats", {
          packageId,
          dayStart,
          source: "openclaw-chat",
          downloads: 12,
          updatedAt: start,
        });
      }
    });
    const args = {
      handle: "fixture",
      ...dates,
      kind: "plugin" as const,
      artifact: "@fixture/sample",
    };
    const report = {
      handle: "fixture",
      ...dates,
      items: [
        {
          kind: "plugin",
          artifact: "@fixture/sample",
          days: [
            { date: "2024-01-01", downloads: 0, labeledDownloads: [] },
            {
              date: "2024-01-02",
              downloads: null,
              labeledDownloads: [{ source: "openclaw-cli", downloads: 3 }],
            },
          ],
        },
      ],
      nextCursor: null,
    };
    await expect(session.action(api.publisherStats.getDaily, args)).resolves.toEqual(report);
    await expect(
      t.query(internal.publisherStats.getDailyInternal, {
        ...args,
        actorUserId: actor,
        today: Math.floor(Date.now() / DAY),
      }),
    ).resolves.toEqual(report);
  });
});
