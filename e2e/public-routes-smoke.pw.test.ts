import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { loadSmokeSkillFixture } from "../scripts/lib/smokeSkillFixture";
import { buildPluginDetailHref } from "../src/lib/pluginRoutes";
import { stubExternalMediaInVitePreview } from "./helpers/externalMedia";
import { expectHealthyPage, trackRuntimeErrors, waitForHydration } from "./helpers/runtimeErrors";

test("OAuth relay aliases and assets serve only the static files with locked-down headers", async ({
  request,
  baseURL,
}) => {
  const securityHeaders = {
    "cache-control": "no-store",
    "content-security-policy":
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  };
  for (const [route, file, mime] of [
    ["start?gateway=https%3A%2F%2Fexample.test&state=smoke", "relay.html", /text\/html/],
    ["callback?code=example&state=smoke", "relay.html", /text\/html/],
    ["relay.html", "relay.html", /text\/html/],
    ["relay.js", "relay.js", /javascript/],
    ["relay.css", "relay.css", /text\/css/],
  ] as const) {
    const url = new URL(`/oauth/relay/${route}`, baseURL).href;
    const response = await request.get(url, { maxRedirects: 0 });
    expect(response.status(), route).toBe(200);
    expect(response.url()).toBe(url);
    expect(response.headers()).toMatchObject(securityHeaders);
    expect(response.headers()["content-type"]).toMatch(mime);
    expect(await response.body()).toEqual(
      await readFile(new URL(`../public/oauth/relay/${file}`, import.meta.url)),
    );
  }
  const missing = await request.get("/oauth/relay/not-a-file", { maxRedirects: 0 });
  expect(missing.status()).toBe(404);
  expect(missing.headers()).toMatchObject(securityHeaders);
  expect(await missing.text()).not.toContain("<script");
});

type SeedFixtures = {
  skill: {
    displayName: string;
    ownerHandle: string;
    slug: string;
  };
  plugin: {
    displayName: string;
    name: string;
    ownerHandle?: string | null;
  };
};

type PublicRouteCase = {
  label: string;
  path: (fixtures: SeedFixtures) => string;
  assert: (page: Page, fixtures: SeedFixtures) => Promise<void>;
};

function seedApiUrl(path: string) {
  const convexSiteUrl = process.env.VITE_CONVEX_SITE_URL?.trim();
  return convexSiteUrl ? new URL(path, convexSiteUrl).toString() : path;
}

async function getSeedFixture(request: APIRequestContext, path: string) {
  let lastResponse: Awaited<ReturnType<APIRequestContext["get"]>> | null = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    lastResponse = await request.get(seedApiUrl(path), { maxRetries: 2 });
    if (lastResponse.ok() || lastResponse.status() === 409) return lastResponse;
    await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
  }
  return lastResponse!;
}

test("seed fixtures retry connection resets within a bounded budget", async ({ request }) => {
  let attempts = 0;
  const server = createServer((incoming, response) => {
    attempts += 1;
    if (incoming.url === "/reset" || attempts <= 2) {
      incoming.socket.destroy();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture server port");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const response = await getSeedFixture(request, `${baseUrl}/recover`);
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(attempts).toBe(3);

    attempts = 0;
    await expect(getSeedFixture(request, `${baseUrl}/reset`)).rejects.toThrow("ECONNRESET");
    expect(attempts).toBe(3);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

async function expectHomeHeroBackgroundCentered(page: Page) {
  const metrics = await page.locator(".home-v2-hero-bg").evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      backgroundCenter: rect.left + rect.width / 2,
      backgroundWidth: rect.width,
      viewportCenter: window.innerWidth / 2,
      viewportWidth: window.innerWidth,
    };
  });

  expect(metrics.backgroundWidth).toBeGreaterThanOrEqual(metrics.viewportWidth - 20);
  expect(Math.abs(metrics.backgroundCenter - metrics.viewportCenter)).toBeLessThanOrEqual(10);
}

async function fetchSeedFixtures(request: APIRequestContext): Promise<SeedFixtures> {
  const skillPayload = await loadSmokeSkillFixture(async (path) => {
    const response = await getSeedFixture(request, path);
    return { status: response.status(), json: () => response.json() };
  });

  const pluginPath = "/api/v1/plugins?limit=1";
  const pluginResponse = await getSeedFixture(request, pluginPath);
  expect(
    pluginResponse.ok(),
    `seed plugin catalog ${pluginPath} returned ${pluginResponse.status()}`,
  ).toBe(true);
  const pluginPayload = (await pluginResponse.json()) as {
    items?: Array<{
      displayName?: string | null;
      name?: string | null;
      ownerHandle?: string | null;
    }>;
  };
  const plugin = pluginPayload.items?.find((item) => item.name?.trim() && item.displayName?.trim());
  expect(plugin, "seed plugin catalog needs at least one public plugin").toBeTruthy();

  return {
    skill: {
      displayName: skillPayload.skill.displayName,
      ownerHandle: skillPayload.owner.handle,
      slug: skillPayload.skill.slug,
    },
    plugin: {
      displayName: plugin!.displayName!.trim(),
      name: plugin!.name!.trim(),
      ownerHandle: plugin!.ownerHandle,
    },
  };
}

function publicRouteCases(): PublicRouteCase[] {
  return [
    {
      label: "home",
      path: () => "/",
      assert: async (page) => {
        await expect(page.locator("body")).toContainText("ClawHub");
        await expectHomeHeroBackgroundCentered(page);
      },
    },
    {
      label: "skills browse",
      path: () => "/skills",
      assert: async (page) => {
        await expect(page.getByRole("heading", { name: /^Skills/ })).toBeVisible();
      },
    },
    {
      label: "plugins browse",
      path: () => "/plugins",
      assert: async (page) => {
        await expect(page.getByRole("heading", { name: /^Plugins/ })).toBeVisible();
      },
    },
    {
      label: "official browse",
      path: () => "/official",
      assert: async (page) => {
        await expect(page.getByRole("heading", { name: /^Official/ })).toBeVisible();
      },
    },
    {
      label: "publishers browse redirect",
      path: () => "/publishers",
      assert: async (page) => {
        await expect(page).toHaveURL(/\/official/);
        await expect(page.getByRole("heading", { name: /^Official/ })).toBeVisible();
      },
    },
    {
      label: "search results",
      path: () => "/search?q=gifgrep",
      assert: async (page) => {
        await expect(
          page.getByRole("heading", { name: /Search results for "gifgrep"/ }),
        ).toBeVisible();
      },
    },
    {
      label: "skill detail",
      path: (fixtures) =>
        `/${encodeURIComponent(fixtures.skill.ownerHandle)}/${encodeURIComponent(fixtures.skill.slug)}`,
      assert: async (page, fixtures) => {
        await expect(
          page.getByRole("heading", { name: fixtures.skill.displayName }).first(),
        ).toBeVisible();
      },
    },
    {
      label: "skill security audit",
      path: (fixtures) =>
        `/${encodeURIComponent(fixtures.skill.ownerHandle)}/${encodeURIComponent(
          fixtures.skill.slug,
        )}/security-audit`,
      assert: async (page) => {
        await expect(page.getByText("Security Audit").first()).toBeVisible();
      },
    },
    {
      label: "publisher profile",
      path: (fixtures) => `/user/${encodeURIComponent(fixtures.skill.ownerHandle)}`,
      assert: async (page) => {
        await expect(page.getByRole("region", { name: "Publisher catalog" })).toBeVisible();
      },
    },
    {
      label: "plugin detail",
      path: ({ plugin }) => buildPluginDetailHref(plugin.name, plugin),
      assert: async (page, fixtures) => {
        await expect(
          page.getByRole("heading", { name: fixtures.plugin.displayName }).first(),
        ).toBeVisible();
      },
    },
    {
      label: "plugin security audit",
      path: ({ plugin }) => `${buildPluginDetailHref(plugin.name, plugin)}/security-audit`,
      assert: async (page) => {
        await expect(
          page.getByText(/Security Audit|Security audit is unavailable/i).first(),
        ).toBeVisible();
      },
    },
    {
      label: "signed-out skill publish",
      path: () => "/skills/publish",
      assert: async (page) => {
        await expect(page.getByText("Sign in to publish a skill")).toBeVisible();
      },
    },
    {
      label: "signed-out plugin publish",
      path: () => "/plugins/publish",
      assert: async (page) => {
        await expect(page.getByText("Sign in to publish a plugin")).toBeVisible();
      },
    },
    {
      label: "signed-out import",
      path: () => "/import",
      assert: async (page) => {
        await expect(page.getByText("Sign in to import and publish skills")).toBeVisible();
      },
    },
  ];
}

async function expectPublicRouteHealthy(
  page: Page,
  route: PublicRouteCase,
  fixtures: SeedFixtures,
) {
  await stubExternalMediaInVitePreview(page);
  const errors = trackRuntimeErrors(page);
  const path = route.path(fixtures);
  const response = await page.goto(path, { waitUntil: "domcontentloaded" });
  expect(response, `${route.label} should return a response`).not.toBeNull();
  expect(response!.status(), `${route.label} should not return a 5xx response`).toBeLessThan(500);
  await expect(page.locator("body")).not.toContainText(/\bServer Error\b/i);
  await waitForHydration(page);
  await route.assert(page, fixtures);
  await expectHealthyPage(page, errors);
}

for (const route of publicRouteCases()) {
  test(`public route renders: ${route.label}`, async ({ page, request }) => {
    const fixtures = await fetchSeedFixtures(request);
    await expectPublicRouteHealthy(page, route, fixtures);
  });
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`shared catalog detail keeps the site body background in ${colorScheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await stubExternalMediaInVitePreview(page);
    await page.goto("/plugins");
    await waitForHydration(page);
    const body = page.locator("body");
    const siteBackground = await body.evaluate((el) => getComputedStyle(el).backgroundColor);
    await page.goto("/plugins/@openclaw/codex");
    await expect(page.locator(".catalog-detail")).toBeVisible();
    await expect(body).toHaveCSS("background-color", siteBackground);
  });
}

test("plugin header install menu and catalog rail stay usable at phone and desktop widths", async ({
  page,
}) => {
  const errors = trackRuntimeErrors(page);
  await stubExternalMediaInVitePreview(page);
  await page.goto("/plugins/@openclaw/codex", { waitUntil: "domcontentloaded" });
  await waitForHydration(page);
  const detail = page.locator(".catalog-detail");
  const rail = detail.locator("aside");
  const header = detail.locator("header").filter({ has: page.getByRole("heading", { level: 1 }) });
  const install = header.getByRole("link", { name: "Install in OpenClaw" });
  const more = header.getByRole("button", { name: "More install options" });
  await expect(install).toHaveAttribute(
    "href",
    "openclaw://plugins/install?name=%40openclaw%2Fcodex",
  );
  await expect(install).toHaveAccessibleDescription("Requires OpenClaw desktop app");
  await expect(header.getByRole("link", { name: "OpenClaw desktop app" })).toHaveAttribute(
    "href",
    "https://openclaw.ai/install",
  );
  await expect(rail.getByRole("article", { name: "Install" })).toHaveCount(0);
  await expect(rail.getByLabel("Categories").getByRole("link").first()).toBeVisible();
  await expect(rail.getByLabel("Topics").getByRole("link").first()).toBeVisible();
  for (const width of [320, 600, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(install).toBeInViewport();
    await expect(install).toHaveCSS("background-color", "rgb(209, 60, 60)");
    await expect(more).toBeInViewport();
    await more.click();
    const menu = page.getByRole("menu");
    const command = menu.getByRole("menuitem", { name: "Copy CLI command" }).locator("code");
    await expect(command).toBeVisible();
    await expect(command).toHaveText("openclaw plugins install codex");
    await expect(command).toHaveCSS("white-space", "nowrap");
    await expect(command).toHaveCSS("text-overflow", "ellipsis");
    await expect(menu.getByRole("menuitem")).toHaveAccessibleDescription(
      "openclaw plugins install codex",
    );
    const menuBounds = await menu.boundingBox();
    expect(menuBounds!.x).toBeGreaterThanOrEqual(0);
    expect(menuBounds!.x + menuBounds!.width).toBeLessThanOrEqual(width + 1);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    const main = await detail.locator(".catalog-detail__main").boundingBox();
    const facts = await rail.boundingBox();
    expect(main).not.toBeNull();
    expect(facts).not.toBeNull();
    if (width <= 600) expect(facts!.y).toBeGreaterThanOrEqual(main!.y + main!.height - 1);
    else {
      expect(facts!.x).toBeGreaterThanOrEqual(main!.x + main!.width);
      expect(facts!.width).toBe(248);
      expect(main!.width).toBeGreaterThan(facts!.width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width + 1,
    );
  }
  const audit = rail.getByRole("link", { name: /^View Security Audit.+/ });
  await expect(audit.locator(".security-audit-meter")).toBeVisible();
  await expect(audit).not.toContainText(/Audit/);
  await expect(audit).toHaveAttribute("href", /\/openclaw\/plugins\/codex\/security-audit(?:\?|$)/);
  await audit.click();
  await expect(page).toHaveURL(/\/openclaw\/plugins\/codex\/security-audit(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "Security Audit Metadata" })).toBeVisible();
  await expectHealthyPage(page, errors);
});

test("removed creators route renders not found", async ({ page }) => {
  await stubExternalMediaInVitePreview(page);
  await page.goto("/creators", { waitUntil: "domcontentloaded" });
  await waitForHydration(page);
  await expect(page.getByRole("heading", { name: "We couldn't find that page." })).toBeVisible();
});
