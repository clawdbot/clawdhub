import { copyFile, mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { expectNoFatalErrorUi, waitForHydration } from "./helpers/runtimeErrors";
import { routeVercelProtectionBypass } from "./helpers/vercelProtection";

test.skip(
  process.env.CLAWHUB_E2E_SKILLS_SH_EXTERNAL !== "1",
  "requires the controlled CLAW-583 permanent-Test fixture",
);

test.use({ video: { mode: "on", size: { width: 1440, height: 900 } } });

test("denies the unscanned skills.sh listing despite legacy visibility flags", async ({ page }) => {
  await routeVercelProtectionBypass(page);
  await mkdir("proof/claw-583", { recursive: true });

  await page.goto("/search?q=skills-sh%3Apatrick-erichsen%2Fskills%2Fhtml&type=skills", {
    waitUntil: "domcontentloaded",
  });
  await waitForHydration(page);
  const result = page.getByRole("link", { name: /HTML Artifact Chooser/ });
  await expect(result).toHaveCount(0);
  await page.screenshot({ path: "proof/claw-583/external-search.png", fullPage: true });
  await expectNoFatalErrorUi(page);

  await page.goto("/skills-sh/patrick-erichsen/skills/html", { waitUntil: "domcontentloaded" });
  await waitForHydration(page);
  await expect(page.getByRole("heading", { name: /couldn.t find that page/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: "HTML Artifact Chooser" })).toHaveCount(0);
  await expect(
    page.getByText("skills-sh:patrick-erichsen/skills/html", { exact: true }),
  ).toHaveCount(0);
  await page.screenshot({ path: "proof/claw-583/external-detail.png", fullPage: true });
  await expectNoFatalErrorUi(page);

  await page.waitForTimeout(2_000);
  const video = page.video();
  await page.close();
  const videoPath = await video?.path();
  expect(videoPath).toBeTruthy();
  await copyFile(videoPath!, "proof/claw-583/external-flow.webm");
});
