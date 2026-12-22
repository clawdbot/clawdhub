import { spawnSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ApiV1PublisherStatsResponseSchema } from "clawhub-schema";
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

type Report = typeof ApiV1PublisherStatsResponseSchema.infer;

function dailyReport(page: Page) {
  return page.getByRole("region", { name: "Daily download report" });
}

async function applyRange(report: Locator, f: Fixture) {
  await report.getByLabel("From (UTC)").fill(f.from);
  await report.getByLabel("To (UTC)").fill(f.to);
  await report.getByRole("button", { name: "Apply filters" }).click();
}

async function exactArtifact(report: Locator, kind: "plugin" | "template", artifact: string) {
  await report.getByLabel("Artifact kind").selectOption(kind);
  await report.getByLabel("Exact artifact").fill(artifact);
  await report.getByRole("button", { name: "Apply filters" }).click();
}

// Read the same UTC dates and canonical counts that REST returned, not a second UI fixture.
async function expectDailyRows(report: Locator, item: Report["items"][number]) {
  const article = report.getByRole("article", { name: item.artifact, exact: true });
  await expect(article.getByRole("columnheader", { name: "Recorded downloads" })).toBeVisible();
  await expect(article.getByRole("columnheader", { name: "Labeled starts" })).toHaveCount(
    item.kind === "plugin" ? 1 : 0,
  );
  await expect(article.getByRole("row")).toHaveCount(item.days.length + 1);
  for (const day of item.days) {
    const row = article.getByRole("row", { name: new RegExp(day.date) });
    await expect(
      row.getByRole("cell", {
        name: day.downloads === null ? "Not recorded" : String(day.downloads),
        exact: true,
      }),
    ).toBeVisible();
  }
  return article;
}

async function checkReportViewports(page: Page, report: Locator, artifact: string) {
  const capture = process.env.CLAWHUB_CAPTURE_PUBLISHER_DAILY_DASHBOARD === "1";
  const dir = ".artifacts/publisher-daily-dashboard";
  if (capture) await mkdir(dir, { recursive: true });
  for (const [width, height] of [
    [390, 844],
    [768, 1024],
    [1366, 768],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(report.getByRole("article", { name: artifact, exact: true })).toBeVisible();
    await expect
      .poll(
        () =>
          page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
        { message: "Horizontal page overflow at " + width + " × " + height },
      )
      .toBeLessThanOrEqual(0);
    const outside = await report.locator("input, select, button, table").evaluateAll((elements) =>
      elements
        .filter((element) => {
          const { left, right } = element.getBoundingClientRect();
          return left < 0 || right > document.documentElement.clientWidth;
        })
        .map((element) => element.tagName),
    );
    expect(outside, "Clipped report controls or table at " + width).toEqual([]);
    if (capture) {
      // Capture from document origin: a sticky site header at the previous scroll
      // position would otherwise cover a different report row at every width.
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await page.waitForFunction(() => window.scrollY === 0);
      await page.screenshot({
        path: dir + "/after-" + width + ".png",
        fullPage: true,
        animations: "disabled",
      });
      if (width === 390 || width === 1440) {
        const clip = await report.boundingBox();
        if (!clip) throw new Error("Missing report screenshot bounds");
        await page.screenshot({
          fullPage: true,
          clip,
          path: dir + "/after-report-" + width + ".png",
          animations: "disabled",
        });
      }
    }
  }
}

test("publisher daily downloads agree across dashboard, private REST, session action, and CLI", async ({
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
      return (await response.json()) as Report;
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
      await expect(
        author.client.action(api.publisherStats.getDaily, {
          handle: f.handle,
          ...range,
        }),
      ).rejects.toThrow(/Forbidden/);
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

    const orgURL = "/dashboard?ownerHandle=" + encodeURIComponent(f.handle);
    const report = dailyReport(page);
    const restSkill = await json(f.handle, member.token, { kind: "skill", artifact: f.skill });
    const restTemplate = await json(f.handle, member.token, {
      kind: "template",
      artifact: f.template,
    });
    await page.goto(orgURL);
    await expect(page.getByLabel("Dashboard publisher")).toContainText(
      "Local publisher stats proof",
    );
    await test.step("short skill page continues to the package page and back", async () => {
      await applyRange(report, f);
      await expectDailyRows(report, restSkill.items[0]!);
      await expect(report.getByRole("article")).toHaveCount(1);
      await report.getByRole("button", { name: "Next page" }).click();
      await expectDailyRows(report, restPlugin.items[0]!);
      await expectDailyRows(report, restTemplate.items[0]!);
      await expect(report.getByRole("article")).toHaveCount(2);
      await report.getByRole("button", { name: "Previous page" }).click();
      await expectDailyRows(report, restSkill.items[0]!);
    });

    await test.step("exact template and plugin filters match REST and CLI", async () => {
      await exactArtifact(report, "template", f.template);
      await expectDailyRows(report, restTemplate.items[0]!);
      await expect(report.getByRole("article")).toHaveCount(1);
      await exactArtifact(report, "plugin", f.plugin);
      const article = await expectDailyRows(report, restPlugin.items[0]!);
      await expect(report.getByRole("article")).toHaveCount(1);
      const observed = article.getByRole("row", { name: new RegExp(f.from) });
      await expect(observed.getByText("OpenClaw CLI: 1", { exact: true })).toBeVisible();
      const gap = article.getByRole("row", { name: new RegExp(f.gap) });
      await expect(gap.getByText("None observed", { exact: true })).toBeVisible();
      await checkReportViewports(page, report, f.plugin);
      await report.getByLabel("Plugin source").selectOption("openclaw-chat");
      await report.getByRole("button", { name: "Apply filters" }).click();
      await expect(observed.getByText("None observed", { exact: true })).toBeVisible();
      await expect(article.getByText("OpenClaw CLI: 1")).toHaveCount(0);
      await expectDailyRows(report, restPlugin.items[0]!);
    });

    await test.step("switching publisher clears the private report and filters", async () => {
      await page.getByLabel("Dashboard publisher").click();
      await page.getByRole("option", { name: "Local Official Org Member" }).click();
      await expect(page.getByLabel("Dashboard publisher")).toContainText(
        "Local Official Org Member",
      );
      await expect(report.getByLabel("Artifact kind")).toHaveValue("all");
      await expect(report.getByLabel("Exact artifact")).toHaveValue("");
      await expect(report.getByRole("article", { name: f.plugin, exact: true })).toHaveCount(0);
    });

    await test.step("the historical author's dashboard cannot select the organization via URL", async () => {
      await otherPage.goto(orgURL);
      const personal = dailyReport(otherPage);
      const legacy = await json(author.handle, author.token, {
        kind: "plugin",
        artifact: f.legacy,
      });
      await applyRange(personal, f);
      await exactArtifact(personal, "plugin", f.legacy);
      await expectDailyRows(personal, legacy.items[0]!);
      await exactArtifact(personal, "plugin", f.plugin);
      await expect(personal.getByRole("status")).toHaveText(
        "No matching artifacts for this publisher.",
      );
      await expect(personal.getByRole("article")).toHaveCount(0);
      await expect(personal.getByRole("alert")).toHaveCount(0);
    });
  } finally {
    await otherPage.close();
  }
});
