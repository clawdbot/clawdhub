import { internal } from "./_generated/api";
import { internalMutation } from "./functions";
import { isLocalDevAuthEnabled } from "./lib/devAuth";
import { toDayKey } from "./lib/leaderboards";
import { getPublisherByHandle, getUserByHandleOrPersonalPublisher } from "./lib/publishers";
import { createInitialSkillStats } from "./lib/skillStats";

/** Synthetic proof inputs only; the normal dev personas have already signed in. */
export const seed = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (!isLocalDevAuthEnabled()) throw new Error("Disposable local auth required");
    const now = Date.now();
    const day = toDayKey(now) - 3;
    const dayMs = 86_400_000;
    const date = (d: number) => new Date(d * dayMs).toISOString().slice(0, 10);
    const member = await getUserByHandleOrPersonalPublisher(ctx, "local-official-member");
    const author = await getUserByHandleOrPersonalPublisher(ctx, "local-user");
    if (!member || !author) throw new Error("Sign in both local fixtures before seeding");
    const handle = "pw-stats-" + day;
    const fixture = {
      handle,
      skill: handle + "-skill",
      plugin: "@" + handle + "/plugin",
      template: "@" + handle + "/template",
      legacy: handle + "-legacy",
      from: date(day),
      gap: date(day + 1),
      to: date(day + 2),
    };
    // All rows commit together. Never replace an unrelated publisher's data.
    const marker = "Local publisher stats proof";
    const existing = await getPublisherByHandle(ctx, handle);
    if (existing) {
      if (existing.kind !== "org" || existing.displayName !== marker)
        throw new Error("Fixture name in use");
      return fixture;
    }
    const ownerPublisherId = await ctx.db.insert("publishers", {
      kind: "org",
      handle,
      displayName: marker,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("publisherMembers", {
      publisherId: ownerPublisherId,
      userId: member._id,
      role: "publisher",
      createdAt: now,
      updatedAt: now,
    });

    // The original author has NO membership in the org, but still owns a legacy
    // personal artifact without ownerPublisherId. These scopes must not mix.
    const shared = { ownerUserId: author._id, createdAt: now, updatedAt: now, tags: {} };
    const skillId = await ctx.db.insert("skills", {
      ...shared,
      ownerPublisherId,
      slug: fixture.skill,
      displayName: fixture.skill,
      ...createInitialSkillStats(),
    });
    for (const [d, downloads] of [
      [day, 11],
      [day + 2, 0],
    ] as const) {
      await ctx.db.insert("skillDailyStats", {
        skillId,
        day: d,
        downloads,
        installs: 15,
        updatedAt: now,
      });
    }
    for (const name of [fixture.plugin, fixture.template, fixture.legacy]) {
      const packageId = await ctx.db.insert("packages", {
        ...shared,
        ownerPublisherId: name === fixture.legacy ? undefined : ownerPublisherId,
        name,
        normalizedName: name,
        displayName: name,
        family: name === fixture.template ? "claw" : "code-plugin",
        channel: "community",
        isOfficial: false,
        stats: { downloads: 99, installs: 80, stars: 0, versions: 1 },
      });
      await ctx.db.insert("packageDailyStats", {
        packageId,
        day,
        downloads: name === fixture.plugin ? 7 : name === fixture.template ? 5 : 3,
        installs: 21,
        updatedAt: now,
      });
      // Use the existing tally writer, not a second collector. A foreign plugin
      // contributes to the same global source; it cannot inflate the org count.
      if (name !== fixture.template) {
        await ctx.runMutation(internal.downloadMetrics.recordInstallSourceMetricInternal, {
          source: "openclaw-cli",
          packageId,
          packageName: name,
          identityKind: "ip",
          identityHash: "local-stats-proof-" + name,
          dayStart: day * dayMs,
          occurredAt: day * dayMs + 1000,
        });
      }
    }
    return fixture;
  },
});
