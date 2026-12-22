/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */

import { convexTest } from "convex-test";
import { expect, it } from "vitest";
import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

it("counts only listed packages in anonymous profile and share totals, not raw distribution totals", async () => {
  const t = convexTest(schema, modules);
  const handle = "plum-quarry";
  const owner = await t.run(async ({ db }) => {
    const ownerUserId = await db.insert("users", { handle: "plum-keeper" });
    const ownerPublisherId = await db.insert("publishers", {
      handle,
      kind: "org",
      displayName: "Plum Quarry",
      createdAt: 1,
      updatedAt: 1,
      publishedSkills: 1,
      skillTotalDownloads: 7,
      skillTotalStars: 3,
      skillTotalInstalls: 2,
      publishedPackages: 4,
      totalDownloads: 30097,
      totalStars: 13,
      totalInstalls: 12,
    });
    const pkg = (name: string, downloads: number, fields: Partial<Doc<"packages">> = {}) =>
      db.insert("packages", {
        name,
        normalizedName: name,
        displayName: name,
        ownerPublisherId,
        ownerUserId,
        family: "code-plugin",
        channel: "community",
        isOfficial: false,
        tags: {},
        stats: { downloads, stars: 2, installs: 2, versions: 1 },
        createdAt: 1,
        updatedAt: 1,
        ...fields,
      });
    const visible = await pkg("plum-toolkit", 45);
    await pkg("plum-daybook", 45, { family: "claw" });
    await pkg("cobalt-lens", 20000, { scanStatus: "malicious" });
    await pkg("indigo-journal", 9000, { family: "claw", channel: "private" });
    await pkg("plum-alias", 1000, { consolidatedInto: visible });
    await db.insert("skills", {
      ownerUserId,
      ownerPublisherId,
      slug: "plum-notes",
      displayName: "Plum Notes",
      tags: {},
      stats: { downloads: 7, stars: 3, installsAllTime: 2, comments: 0, versions: 1 },
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert("skills", {
      ownerUserId,
      ownerPublisherId,
      slug: "plum-hidden",
      displayName: "Plum Hidden",
      moderationStatus: "hidden",
      tags: {},
      stats: { downloads: 5000, stars: 4, comments: 0, versions: 1 },
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert("skills", {
      ownerUserId,
      ownerPublisherId,
      slug: "plum-draft",
      displayName: "Plum Draft",
      moderationReason: "pending.scan",
      tags: {},
      stats: { downloads: 6000, stars: 4, comments: 0, versions: 0 },
      createdAt: 1,
      updatedAt: 1,
    });
    return ownerPublisherId;
  });
  const expected = { skills: 1, packages: 2, installs: 6, downloads: 97, stars: 7 };
  const profile = await t.query(api.publishers.getProfileByHandle, { handle });
  expect(profile?.stats).toEqual({ ...expected, plugins: 1, templates: 1 });
  expect((await t.query(api.publishers.getOgMetaByHandle, { handle }))?.stats).toMatchObject(
    expected,
  );
  expect((await t.run(({ db }) => db.get(owner)))?.totalDownloads).toBe(30097);
});

it.each(["row", "byte"] as const)(
  "does not publish a partial inventory when the %s budget is exceeded",
  async (budget) => {
    const t = convexTest(schema, modules);
    const handle = "fern-quarry";
    const insert = await t.run(async ({ db }) => {
      const ownerUserId = await db.insert("users", { handle: "fern-keeper" });
      const ownerPublisherId = await db.insert("publishers", {
        handle,
        kind: "org",
        displayName: "Fern Quarry",
        createdAt: 1,
        updatedAt: 1,
      });
      const base = {
        ownerUserId,
        ownerPublisherId,
        channel: "community" as const,
        family: "code-plugin" as const,
        isOfficial: false,
        tags: {},
        stats: { downloads: 1, stars: 0, installs: 0, versions: 1 },
        createdAt: 1,
        updatedAt: 1,
      };
      const count = budget === "row" ? 128 : 1;
      for (let i = 0; i < count; i++) {
        const name = "fern-tool-" + i;
        await db.insert("packages", {
          ...base,
          name,
          normalizedName: name,
          displayName: name,
          summary: budget === "byte" ? "x".repeat(600_000) : undefined,
        });
      }
      return base;
    });
    const profile = () => t.query(api.publishers.getProfileByHandle, { handle });
    expect((await profile())?.stats.downloads).toBe(budget === "row" ? 128 : 1);
    await t.run(({ db }) =>
      db.insert("packages", {
        ...insert,
        name: "fern-extra",
        normalizedName: "fern-extra",
        displayName: "Fern Extra",
        summary: budget === "byte" ? "y".repeat(600_000) : undefined,
      }),
    );
    expect((await profile())?.stats).toEqual({
      skills: 0,
      plugins: null,
      templates: null,
      packages: null,
      downloads: null,
      installs: null,
      stars: null,
    });
  },
);
