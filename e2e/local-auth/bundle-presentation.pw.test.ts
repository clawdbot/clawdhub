import { expect, test } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import { waitForHydration } from "../helpers/runtimeErrors";
import {
  buildPluginDetailHref,
  claimMockPrePublicationChecks,
  completeMockPrePublicationChecks,
  publishedDetailTitle,
  signInAsLocalPersona,
} from "./helpers";

test.skip(process.env.VITE_ENABLE_DEV_AUTH !== "1", "Requires the local auth runner");

test("Agent bundle retains its presentation through publication with mock scan verdicts", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(180_000);
  const name = `trip-planner-${Date.now().toString(36)}`;
  const version = "1.2.3";
  const displayName = "Trip Planner";
  const shortDescription = "Plan a trip.";
  const longDescription = "Build a daily itinerary from your favorite stops and travel dates.";
  const defaultPrompt = "Plan a weekend in Lisbon.";
  const manifest = {
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    name,
    version,
    extensions: {
      "com.openai": {
        interface: { displayName, shortDescription, longDescription, defaultPrompt },
      },
    },
  };
  const zip = zipSync({
    "plugin.json": strToU8(JSON.stringify(manifest)),
    "skills/plan/SKILL.md": strToU8(
      "---\nname: plan\ndescription: Plan an itinerary.\n---\nHelp plan a trip.",
    ),
  });
  await signInAsLocalPersona(page, "admin");
  await page.goto("/plugins/publish");
  await waitForHydration(page);
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({ name: "trip.zip", mimeType: "application/zip", buffer: Buffer.from(zip) });
  await expect(page.locator("#pluginName")).toHaveValue(name);
  await expect(page.locator("#pluginDisplayName")).toHaveValue(displayName);
  await expect(page.locator("#pluginVersion")).toHaveValue(version);
  await page.getByRole("button", { name: "Publish plugin", exact: true }).click();
  await expect(
    page.getByText("Publish received. Security checks are running.", { exact: true }),
  ).toBeVisible({ timeout: 60_000 });
  const release = { kind: "package" as const, slug: name, version };
  const claim = await claimMockPrePublicationChecks(release);
  await completeMockPrePublicationChecks({ ...release, claim });
  const url = `${process.env.VITE_CONVEX_SITE_URL}/api/v1/packages/${name}/versions/${version}`;
  await expect
    .poll(
      async () => {
        const response = await request.get(url);
        return response.ok() ? (await response.json()).version.pluginManifestSummary : null;
      },
      { timeout: 60_000 },
    )
    .toMatchObject({
      presentation: { displayName, shortDescription, longDescription },
      recommendedPrompts: [defaultPrompt],
      bundledSkills: [{ name: "plan" }],
    });
  await page.goto(buildPluginDetailHref(name, { ownerHandle: "local-admin" }));
  await waitForHydration(page);
  await expect(publishedDetailTitle(page)).toHaveText(displayName);
  await expect(page.getByText(longDescription, { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Example prompts" })).toContainText(defaultPrompt);
  await page.screenshot({ path: testInfo.outputPath("bundle-detail.png"), fullPage: true });
});
