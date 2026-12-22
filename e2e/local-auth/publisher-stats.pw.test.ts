import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import convexBrowser from "convex/browser";
import { api } from "../../convex/_generated/api";
import { makeTempConfig } from "../helpers/clawhubCli";
import { runDevSeed } from "../helpers/convexSeed";
import { signInAsLocalPersona } from "./helpers";

test.skip(process.env.VITE_ENABLE_DEV_AUTH !== "1", "Requires the disposable local-auth runner");
test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(180_000);

type Fixture = Record<
  "handle" | "skill" | "plugin" | "template" | "legacy" | "from" | "gap" | "to",
  string
>;

function loopback(value: string | undefined) {
  if (!value) throw new Error("Missing disposable local-auth URL");
  const url = new URL(value);
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("Refusing a non-loopback proof target");
  }
  return url.origin;
}

async function login(page: Page, cloud: string, persona: "user" | "officialOrgMember") {
  const handle = await signInAsLocalPersona(page, persona);
  const session = await page.evaluate(
    (key) => localStorage.getItem(key),
    "__convexAuthJWT_" + cloud.replace(/[^a-zA-Z0-9]/g, ""),
  );
  if (!session) throw new Error("Expected a signed-in local persona");
  const client = new convexBrowser.ConvexHttpClient(cloud);
  client.setAuth(session);
  const { token } = await client.mutation(api.tokens.create, {
    label: "Local publisher stats proof",
  });
  return { handle, client, token };
}

test("publisher daily downloads agree across private REST, session query, and CLI", async ({
  page,
  context,
  baseURL,
}) => {
  loopback(baseURL);
  const cloud = loopback(process.env.VITE_CONVEX_URL);
  const registry = loopback(process.env.VITE_CONVEX_SITE_URL);
  // Two separate cookie/localStorage jars keep both real sessions valid.
  const browser = context.browser();
  if (!browser) throw new Error("Expected a local browser");
  const otherPage = await browser.newPage({ baseURL });
  try {
    const member = await login(page, cloud, "officialOrgMember");
    const author = await login(otherPage, cloud, "user");
    const f = runDevSeed<Fixture>("devPublisherStatsFixtures:seed", {});
    const range = { from: f.from, to: f.to };
    const get = async (handle: string, token?: string, params: Record<string, string> = {}) => {
      const path = "/api/v1/publishers/" + encodeURIComponent(handle) + "/stats";
      const url = new URL(path, registry);
      url.search = new URLSearchParams({ ...range, ...params }).toString();
      const response = await fetch(url, {
        headers: token ? { Authorization: "Bearer " + token } : {},
        redirect: "error",
      });
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("vary")).toContain("Authorization");
      return response;
    };
    const json = async (handle: string, token: string, params: Record<string, string> = {}) => {
      const response = await get(handle, token, params);
      expect(response.status).toBe(200);
      return response.json();
    };
    const envelope = (handle: string, items: unknown[]) => ({
      handle,
      ...range,
      items,
      nextCursor: null,
    });
    const days = (first: number, last: number | null = null) => [
      { date: f.from, downloads: first },
      { date: f.gap, downloads: null },
      { date: f.to, downloads: last },
    ];
    const plugin = (artifact: string, downloads: number) => ({
      kind: "plugin",
      artifact,
      days: days(downloads).map((d, i) => ({
        ...d,
        labeledDownloads: i === 0 ? [{ source: "openclaw-cli", downloads: 1 }] : [],
      })),
    });

    await test.step("anonymous and unrelated publisher requests disclose no report", async () => {
      expect((await get(f.handle)).status).toBe(401);
      // Even the artifact's historical author cannot read the org without membership.
      expect((await get(f.handle, author.token)).status).toBe(403);
      expect((await get(author.handle, member.token)).status).toBe(403);
    });

    const pluginFilter = { kind: "plugin" as const, artifact: f.plugin };
    const restPlugin = await json(f.handle, member.token, pluginFilter);
    await test.step("the org receives only the agreed daily fields and per-plugin labels", async () => {
      expect(restPlugin).toEqual(envelope(f.handle, [plugin(f.plugin, 7)]));
      for (const [kind, artifact, observed, last] of [
        ["skill", f.skill, 11, 0],
        ["template", f.template, 5, null],
      ] as const) {
        expect(await json(f.handle, member.token, { kind, artifact })).toEqual(
          envelope(f.handle, [{ kind, artifact, days: days(observed, last) }]),
        );
      }
      expect(
        await member.client.action(api.publisherStats.getDaily, {
          handle: f.handle,
          ...range,
          ...pluginFilter,
        }),
      ).toEqual(restPlugin);
    });

    await test.step("legacy personal ownership doesn't grant access to organization artifacts", async () => {
      expect(
        await json(author.handle, author.token, { kind: "plugin", artifact: f.legacy }),
      ).toEqual(envelope(author.handle, [plugin(f.legacy, 3)]));
      expect(await json(author.handle, author.token, pluginFilter)).toEqual(
        envelope(author.handle, []),
      );
      expect(await json(f.handle, member.token, { kind: "plugin", artifact: f.legacy })).toEqual(
        envelope(f.handle, []),
      );
    });

    await test.step("one-item pages contain only owned artifacts and no partial-page total", async () => {
      const seen = new Set<string>();
      const cursors = new Set<string>();
      let cursor: string | null = null;
      do {
        const report = await json(f.handle, member.token, {
          limit: "1",
          ...(cursor ? { cursor } : {}),
        });
        expect(Object.keys(report).sort()).toEqual(["from", "handle", "items", "nextCursor", "to"]);
        expect(report.items.length).toBeLessThanOrEqual(1);
        for (const item of report.items) {
          expect(seen.has(item.artifact)).toBe(false);
          seen.add(item.artifact);
        }
        cursor = report.nextCursor;
        if (cursor !== null) {
          expect(typeof cursor).toBe("string");
          expect(cursors.has(cursor)).toBe(false);
          cursors.add(cursor);
          expect(cursors.size).toBeLessThan(12);
        }
      } while (cursor !== null);
      expect([...seen].sort()).toEqual([f.skill, f.plugin, f.template].sort());
    });

    await test.step("CLI JSON matches REST using its normal saved registry token", async () => {
      const config = await makeTempConfig(registry, member.token);
      try {
        const result = spawnSync(
          "bun",
          [
            "packages/clawhub/src/cli.ts",
            "--site",
            registry,
            "--registry",
            registry,
            "--no-input",
            "publisher",
            "stats",
            f.handle,
            "--from",
            f.from,
            "--to",
            f.to,
            "--kind",
            "plugin",
            "--artifact",
            f.plugin,
            "--json",
          ],
          {
            encoding: "utf8",
            timeout: 30_000,
            env: { ...process.env, CLAWHUB_CONFIG_PATH: config.path },
          },
        );
        expect(result.status, result.stderr.replaceAll(member.token, "[redacted]")).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual(restPlugin);
      } finally {
        await rm(config.dir, { recursive: true, force: true });
      }
    });
  } finally {
    await otherPage.close();
  }
});
