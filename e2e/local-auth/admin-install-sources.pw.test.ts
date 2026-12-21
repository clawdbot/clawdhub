import { spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { signInAsLocalPersona } from "./helpers";

const proofDir = ".artifacts/install-sources";
const viewports = [
  ["desktop", 1440, 900],
  ["narrow", 390, 844],
] as const;

type SeededInstallSources = {
  windowStartAt: number;
  windowEndAt: number;
  sources: { source: string; last24h: number; allTime: number }[];
  plugins: { name: string; total: number }[];
};

test.use({ locale: "en-US", timezoneId: "America/Los_Angeles" });

function seedInstallSources(state: "populated" | "empty"): SeededInstallSources {
  const result = spawnSync(
    "bunx",
    [
      "convex",
      "run",
      "--typecheck",
      "disable",
      "--codegen",
      "disable",
      "devSeedDownloadAnalytics:seedInstallSourcesInternal",
      JSON.stringify({ state }),
    ],
    { encoding: "utf8", env: process.env },
  );
  if (result.status !== 0) throw new Error("Install source fixture failed: " + result.stderr);
  return JSON.parse(result.stdout) as SeededInstallSources;
}

const numbers = new Intl.NumberFormat("en-US");

async function openDownloads(page: Page) {
  await page.goto("/management?view=downloads");
  await expect(page.getByRole("heading", { name: "Install sources", exact: true })).toBeVisible();
}

async function capture(page: Page, state: string) {
  await mkdir(proofDir, { recursive: true });
  for (const [label, width, height] of viewports) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole("heading", { name: "Install sources", exact: true })).toBeVisible();
    // The plugin table may scroll inside its card; the page itself must not.
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    // Full-page captures after a click would otherwise paint sticky chrome mid-page.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: `${proofDir}/after-${state}-${label}.png`, fullPage: true });
  }
}

test("admin sees install source counts that match the seeded tally", async ({ page }) => {
  test.setTimeout(120_000);
  const seeded = seedInstallSources("populated");
  await signInAsLocalPersona(page, "admin");
  await openDownloads(page);
  const section = page.getByRole("region", { name: "Install sources" });
  const welcome = seeded.sources.find((entry) => entry.source === "openclaw-welcome")!;
  await expect(
    section.getByRole("heading", { name: "Welcome chat · past 24 hours" }).locator("+ p"),
  ).toHaveText(numbers.format(welcome.last24h));
  await expect(
    section.getByRole("heading", { name: "Welcome chat · lifetime" }).locator("+ p"),
  ).toHaveText(numbers.format(welcome.allTime));
  for (const entry of seeded.sources) {
    const row = section.getByRole("row").filter({ hasText: entry.source });
    await expect(row.getByRole("cell")).toHaveText([
      numbers.format(entry.last24h),
      numbers.format(entry.allTime),
    ]);
  }
  // Same order as the page: most installed first, then by name.
  const ranked = [...seeded.plugins].sort(
    (a, b) => b.total - a.total || a.name.localeCompare(b.name),
  );
  for (const plugin of ranked.slice(0, 5)) {
    await expect(
      section
        .getByRole("row", { name: new RegExp(plugin.name) })
        .getByRole("cell")
        .last(),
    ).toHaveText(numbers.format(plugin.total));
  }
  await expect(section.getByText(ranked[5]!.name, { exact: true })).toHaveCount(0);
  await capture(page, "populated");

  await page.setViewportSize({ width: 1440, height: 900 });
  await section.getByRole("button", { name: `Show top ${ranked.length} plugins` }).click();
  for (const plugin of ranked.slice(5)) {
    await expect(
      section
        .getByRole("row", { name: new RegExp(plugin.name) })
        .getByRole("cell")
        .last(),
    ).toHaveText(numbers.format(plugin.total));
  }
  await capture(page, "expanded");
});

test("admin sees recorded zeros before any labelled install", async ({ page }) => {
  test.setTimeout(120_000);
  seedInstallSources("empty");
  await signInAsLocalPersona(page, "admin");
  await openDownloads(page);
  const section = page.getByRole("region", { name: "Install sources" });
  await expect(
    section.getByText("No plugin downloads with a source have been recorded yet."),
  ).toBeVisible();
  await expect(
    section.getByRole("heading", { name: "Welcome chat · lifetime" }).locator("+ p"),
  ).toHaveText("0");
  await capture(page, "empty");
});

test("admin sees a failed install source read beside a working Template summary", async ({
  page,
}) => {
  test.setTimeout(120_000);
  seedInstallSources("populated");
  await signInAsLocalPersona(page, "admin");
  // Fail only the install source query on the real sync socket; everything else passes through.
  await page.routeWebSocket(/\/api\/[^/]+\/sync/, (ws) => {
    const server = ws.connectToServer();
    const failing = new Set<number>();
    ws.onMessage((message) => {
      if (typeof message === "string") {
        const parsed = JSON.parse(message) as {
          type?: string;
          modifications?: { type: string; queryId: number; udfPath?: string }[];
        };
        if (parsed.type === "ModifyQuerySet")
          for (const change of parsed.modifications ?? [])
            if (change.type === "Add" && change.udfPath?.includes("getInstallSourceSummary"))
              failing.add(change.queryId);
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (typeof message !== "string") return ws.send(message);
      const parsed = JSON.parse(message) as {
        type?: string;
        modifications?: { type: string; queryId: number; journal?: unknown }[];
      };
      if (parsed.type === "Transition" && parsed.modifications)
        parsed.modifications = parsed.modifications.map((change) =>
          change.type === "QueryUpdated" && failing.has(change.queryId)
            ? {
                type: "QueryFailed",
                queryId: change.queryId,
                errorMessage: "Injected install source read failure for proof",
                logLines: [],
                journal: change.journal ?? null,
              }
            : change,
        );
      ws.send(JSON.stringify(parsed));
    });
  });
  await openDownloads(page);
  const section = page.getByRole("region", { name: "Install sources" });
  await expect(section.getByRole("alert")).toHaveText("Could not load install sources.");
  await expect(
    section.getByRole("button", { name: "Retry loading install sources" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Template downloads", exact: true }),
  ).toBeVisible();
  await capture(page, "error");
});

test("non-admin cannot view install sources", async ({ page }) => {
  seedInstallSources("populated");
  await signInAsLocalPersona(page, "user");
  await page.goto("/management?view=downloads");
  await expect(page.getByRole("heading", { name: "Install sources", exact: true })).toHaveCount(0);
  await expect(page.getByText("install-source-proof-gmail")).toHaveCount(0);
});
