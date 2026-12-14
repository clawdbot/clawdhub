/// <reference types="vite/client" />
/* @vitest-environment edge-runtime */

import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { describe, expect, it, vi } from "vitest";

vi.mock("./lib/verifiedClientIp", () => ({
  getVerifiedClientIp: async () => "203.0.113.1",
}));
import { createPackageSeedDefaults } from "../src/__tests__/helpers/packageSeed";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

async function fixture() {
  const t = convexTest(schema, modules);
  registerRateLimiter(t, "rateLimiterV2");
  const insertPackage = async (options: {
    name: string;
    family: "claw" | "code-plugin" | "skill";
    ownerUserId: Id<"users">;
    ownerPublisherId: Id<"publishers">;
  }) =>
    await t.run(async (ctx) => {
      const packageId = await ctx.db.insert("packages", {
        ...createPackageSeedDefaults(),
        name: options.name,
        normalizedName: options.name,
        displayName: options.name,
        family: options.family,
        ownerUserId: options.ownerUserId,
        ownerPublisherId: options.ownerPublisherId,
        scanStatus: "clean",
        stats: { downloads: 0, installs: 0, stars: 0, versions: 1 },
      });
      const releaseId = await ctx.db.insert("packageReleases", {
        packageId,
        version: "1.0.0",
        publicationStatus: "published",
        changelog: "Initial release",
        distTags: ["latest"],
        files: [],
        integritySha256: "a".repeat(64),
        createdAt: 1,
        createdBy: options.ownerUserId,
      });
      await ctx.db.patch(packageId, {
        latestReleaseId: releaseId,
        latestVersionSummary: { version: "1.0.0", createdAt: 1, changelog: "Initial release" },
        tags: { latest: releaseId },
      });
    });
  const owner = await t.run(async (ctx) => {
    const ownerUserId = await ctx.db.insert("users", { handle: "maker", role: "user" });
    const ownerPublisherId = await ctx.db.insert("publishers", {
      kind: "user",
      handle: "maker",
      displayName: "Template Maker",
      linkedUserId: ownerUserId,
      createdAt: 1,
      updatedAt: 1,
    });
    return { ownerUserId, ownerPublisherId };
  });
  await insertPackage({ name: "solo-brief", family: "claw", ...owner });
  await insertPackage({ name: "solo-plugin", family: "code-plugin", ...owner });
  return { t, owner, insertPackage };
}

describe("publisher-qualified Template references", () => {
  it("reads an unscoped Template through its publisher's handle", async () => {
    const { t } = await fixture();

    const response = await t.fetch("/api/v1/packages/@maker/solo-brief");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      package: { name: "solo-brief", family: "template", latestVersion: "1.0.0" },
      owner: { handle: "maker" },
    });

    const version = await t.fetch("/api/v1/packages/@maker/solo-brief/versions/1.0.0");
    expect(version.status).toBe(200);
    expect(await version.json()).toMatchObject({
      package: { name: "solo-brief", family: "template" },
      version: { version: "1.0.0" },
    });

    const detail = await t.query(api.packages.getByName, { name: "@Maker/solo-brief" });
    expect(detail?.package.name).toBe("solo-brief");
  });

  it("links Template security audits to the publisher's Template page", async () => {
    const { t, owner, insertPackage } = await fixture();
    await insertPackage({ name: "@maker/scoped-brief", family: "claw", ...owner });
    const auditUrl = async (name: string) => {
      const response = await t.fetch(`/api/v1/packages/${name}/versions/1.0.0/security`);
      expect(response.status, name).toBe(200);
      return (await response.json()).securityAuditUrl;
    };
    const origin = "https://some.convex.site";

    // An unscoped Template has no publisher in its name; the link needs its owner.
    expect(await auditUrl("solo-brief")).toBe(
      `${origin}/maker/templates/solo-brief/security-audit?version=1.0.0`,
    );
    expect(await auditUrl("@maker/scoped-brief")).toBe(
      `${origin}/maker/templates/scoped-brief/security-audit?version=1.0.0`,
    );
    expect(await auditUrl("solo-plugin")).toBe(
      `${origin}/maker/plugins/solo-plugin/security-audit?version=1.0.0`,
    );
  });

  it("keeps an unscoped skill-family package's release audit on its publisher page", async () => {
    const { t, owner, insertPackage } = await fixture();
    await insertPackage({ name: "solo-skill", family: "skill", ...owner });

    const response = await t.fetch("/api/v1/packages/solo-skill/versions/1.0.0/security");
    expect(response.status).toBe(200);
    expect((await response.json()).securityAuditUrl).toBe(
      "https://some.convex.site/maker/plugins/solo-skill/security-audit?version=1.0.0",
    );
  });

  it("resolves a qualified plugin only for its own publisher", async () => {
    const { t } = await fixture();

    expect((await t.fetch("/api/v1/packages/@reader/solo-brief")).status).toBe(404);
    const plugin = await t.fetch("/api/v1/packages/@maker/solo-plugin");
    expect(await plugin.json()).toMatchObject({ package: { name: "solo-plugin" } });
    expect((await t.fetch("/api/v1/packages/@reader/solo-plugin")).status).toBe(404);
    expect((await t.fetch("/api/v1/packages/@maker/missing")).status).toBe(404);
  });

  it("ignores a deleted scoped package when resolving a publisher reference", async () => {
    const { t, owner, insertPackage } = await fixture();
    await insertPackage({ name: "@maker/solo-brief", family: "claw", ...owner });
    await t.run(async (ctx) => {
      const deleted = await ctx.db
        .query("packages")
        .withIndex("by_name", (q) => q.eq("normalizedName", "@maker/solo-brief"))
        .unique();
      await ctx.db.patch(deleted!._id, { softDeletedAt: 2 });
    });

    const response = await t.fetch("/api/v1/packages/@maker/solo-brief");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      package: { name: "solo-brief", family: "template", latestVersion: "1.0.0" },
      owner: { handle: "maker" },
    });
    expect((await t.fetch("/api/v1/packages/@reader/solo-brief")).status).toBe(404);
    expect((await t.fetch("/api/v1/packages/@maker/solo-brief/versions/1.0.0")).status).toBe(200);
  });

  it("prefers the exact scoped package name", async () => {
    const { t, owner, insertPackage } = await fixture();
    await insertPackage({ name: "@maker/solo-brief", family: "claw", ...owner });

    const response = await t.fetch("/api/v1/packages/@maker/solo-brief");
    expect(await response.json()).toMatchObject({ package: { name: "@maker/solo-brief" } });
  });
});
