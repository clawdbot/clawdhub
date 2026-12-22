/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */

import { convexTest } from "convex-test";
import { expect, it } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

it("qualifies a source-backed sibling for grouped standings, but not an unreleased hosted skill", async () => {
  const t = convexTest(schema, modules);
  const handle = "planner-studio";
  await t.run(async (ctx) => {
    const ownerUserId = await ctx.db.insert("users", { handle: "planner-owner" });
    const ownerPublisherId = await ctx.db.insert("publishers", {
      kind: "org",
      handle,
      displayName: "Planner Studio",
      createdAt: 1,
      updatedAt: 1,
    });
    const source = await ctx.db.insert("githubSkillSources", {
      repo: "planner-studio/planners",
      ownerPublisherId,
      displayManifestStatus: "ok",
      displayManifest: {
        notGrouped: "top",
        groupings: [{ title: "Planners", skills: ["source"] }],
      },
      createdAt: 1,
      updatedAt: 1,
    });
    const base = {
      ownerUserId,
      ownerPublisherId,
      tags: {},
      statsDownloads: 0,
      stats: { downloads: 0, stars: 0, versions: 0, comments: 0 },
      createdAt: 1,
      updatedAt: 1,
    };
    await ctx.db.insert("skills", {
      ...base,
      slug: "source",
      displayName: "Source Planner",
      installKind: "github",
      githubSourceId: source,
    });
    const skillId = await ctx.db.insert("skills", {
      ...base,
      slug: "staged",
      displayName: "Staged Planner",
    });
    await ctx.db.insert("skillVersions", {
      skillId,
      version: "1.0.0",
      publicationStatus: "pending",
      changelog: "",
      files: [],
      parsed: { frontmatter: {} },
      createdAt: 1,
      createdBy: ownerUserId,
    });
  });

  const manifest = await t.query(api.publishers.getPublishedDisplayManifest, {
    handle,
    kind: "skill",
  });
  expect(
    manifest?.sections.map(({ title, items }) => [title, items.map(({ slug }) => slug)]),
  ).toEqual([
    ["Other skills", ["staged"]],
    ["Planners", ["source"]],
  ]);
  const { page } = await t.query(api.publishers.listPublishedPage, {
    handle,
    kind: "skill",
    paginationOpts: { cursor: null, numItems: 5 },
  });
  expect(page.filter((row) => row.publicCategoryListing).map(({ slug }) => slug)).toEqual([
    "source",
  ]);
});
