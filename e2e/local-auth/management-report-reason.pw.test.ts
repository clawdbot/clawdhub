import { expect, test } from "@playwright/test";
import { waitForHydration } from "../helpers/runtimeErrors";
import { buildSkillDetailHref, expectLocalPersonaActive, signInAsLocalPersona } from "./helpers";

test.skip(
  process.env.VITE_ENABLE_DEV_AUTH !== "1" ||
    process.env.PLAYWRIGHT_LOCAL_AUTH_SEED_CATALOG !== "1",
  "report layout tests require the seeded local dev-auth catalog",
);

test("keeps the full report reason readable on a phone", async ({ page }, testInfo) => {
  const owner = "local";
  const slug = "local-agentic-risk-demo";
  const evidenceId = "1a473bc592e80d6f".repeat(18);
  const reason = [
    "The instructions point to an unexpected download.",
    "",
    "What I saw:",
    "- The listing only mentions local files.",
    `- Setup links to https://downloads.example.invalid/artifact?id=${evidenceId}`,
  ].join("\n");

  await signInAsLocalPersona(page, "user");
  await page.goto(buildSkillDetailHref(owner, slug));
  await waitForHydration(page);
  await expectLocalPersonaActive(page, "user");
  await page.getByRole("button", { name: "Report", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Report skill" });
  await dialog.getByRole("textbox", { name: "Report reason" }).fill(reason);
  const confirmation = page.waitForEvent("dialog").then(async (alert) => {
    const message = alert.message();
    await alert.accept();
    return message;
  });
  await dialog.getByRole("button", { name: "Submit report" }).click();
  // The disposable backend is reused for Playwright retries and repetitions.
  expect(await confirmation).toMatch(/your report has been submitted|already reported this skill/);

  await signInAsLocalPersona(page, "admin");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/management?view=reports");
  await expect(page.getByRole("heading", { name: "Reported skills" })).toBeVisible();
  const reasonText = page.getByText(reason, { exact: true });
  await expect(reasonText).toBeVisible();
  // Rendered text must retain authored breaks as well as wrap the long URL below.
  expect(await reasonText.innerText()).toBe(reason);
  const card = page.locator(".management-item").filter({ has: reasonText });
  await expect(card.getByRole("link", { name: `Manage ${owner}/${slug}` })).toBeVisible();
  await expect(card.getByRole("button", { name: `Hide ${owner}/${slug}` })).toBeVisible();

  const layout = await reasonText.evaluate((node) => {
    const card = node.closest(".management-item")!.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth;
    const range = document.createRange();
    range.selectNodeContents(node);
    const lines = Array.from(range.getClientRects());
    return {
      cardRight: card.right,
      viewportWidth,
      rightmostText: Math.max(...lines.map((line) => line.right)),
      reasonBottom: node.getBoundingClientRect().bottom,
      bottommostText: Math.max(...lines.map((line) => line.bottom)),
      lineCount: new Set(lines.map((line) => line.top)).size,
    };
  });
  await testInfo.attach("report layout", {
    body: JSON.stringify(layout),
    contentType: "application/json",
  });
  expect(layout.rightmostText, JSON.stringify(layout)).toBeLessThanOrEqual(
    Math.min(layout.cardRight, layout.viewportWidth),
  );
  expect(layout.bottommostText, JSON.stringify(layout)).toBeLessThanOrEqual(layout.reasonBottom);
  expect(layout.lineCount).toBeGreaterThan(2);
});
