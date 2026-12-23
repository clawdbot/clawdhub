import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";

const exec = promisify(execFile);
test.skip(process.env.VITE_ENABLE_DEV_AUTH !== "1", "Requires the disposable local Convex runner");

test("a Web Fetch deep link filters the Web category and can be cleared", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  expect(new URL(process.env.VITE_CONVEX_URL!).hostname).toBe("127.0.0.1");
  const run = async (...args: string[]) =>
    (await exec("bunx", ["convex", "run", "--no-push", ...args], { timeout: 30000 })).stdout;
  const fixtures = [
    { name: "reader-fixture", displayName: "Page Reader", contract: "webFetchProviders" },
    { name: "finder-fixture", displayName: "Link Finder", contract: "webSearchProviders" },
  ];
  const rows = fixtures.map(({ name, displayName }) => ({
    kind: "plugin",
    name,
    displayName,
    version: "1.0.0",
    categories: ["web"],
    readme: "# " + displayName,
    dummyOwner: { handle: "catalog-proofs", displayName: "Catalog Proofs", image: "" },
  }));
  await run("devSeed:seedPublicCorpusBatch", JSON.stringify({ rows }));
  for (const { name, displayName, contract } of fixtures) {
    const { ownerUserId, ownerPublisherId } = JSON.parse(
      await run(
        "--inline-query",
        'const p = await ctx.db.query("packages").withIndex("by_name", q => q.eq("normalizedName", ' +
          JSON.stringify(name) +
          ")).unique(); return {ownerUserId:p.ownerUserId,ownerPublisherId:p.ownerPublisherId};",
      ),
    );
    await run(
      "packages:insertReleaseInternal",
      JSON.stringify({
        actorUserId: ownerUserId,
        ownerUserId,
        ownerPublisherId,
        name,
        displayName,
        family: "code-plugin",
        version: "1.0.1",
        changelog: "Declare the manifest contract.",
        tags: ["latest"],
        summary:
          contract === "webFetchProviders"
            ? "Fetch a web page by URL."
            : "Search the web for links.",
        categories: ["web"],
        topics: ["capability-page-fixture"],
        channel: "community",
        publicationStatus: "published",
        files: [],
        integritySha256: name.padEnd(64, "0"),
        sha256hash: name.padEnd(64, "0"),
        pluginManifestSummary: {
          schemaVersion: 1,
          contracts: { [contract]: [name] },
          configFields: [],
          mcpServers: [],
          bundledSkills: [],
        },
      }),
    );
  }
  const site = process.env.VITE_CONVEX_SITE_URL!;
  expect(new URL(site).hostname).toBe("127.0.0.1");
  for (const query of ["", "&curated=true&sort=downloads"]) {
    const response = await request.get(
      new URL(
        "/api/v1/plugins?category=web&topic=capability-page-fixture&capabilities=web-fetch&limit=2" +
          query,
        site,
      ).href,
    );
    expect(response.ok()).toBe(true);
    expect(await response.json()).toMatchObject({
      items: [{ name: "reader-fixture", capabilities: ["web-fetch"] }],
      nextCursor: null,
    });
  }
  const search = await request.get(
    new URL("/api/v1/plugins/search?q=reader-fixture&topic=capability-page-fixture", site).href,
  );
  expect(await search.json()).toMatchObject({
    results: [{ package: { name: "reader-fixture", capabilities: ["web-fetch"] } }],
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/plugins?category=web&capabilities=web-fetch");
  await expect(page.getByText("Page Reader", { exact: true }).first()).toBeVisible();
  const other = page.getByText("Link Finder", { exact: true });
  await expect(other).toHaveCount(0);
  if (process.env.CLAWHUB_CAPABILITY_PROOF === "1")
    await page.screenshot({ path: ".artifacts/capabilities/after.png" });
  await page.getByRole("button", { name: "Remove web-fetch capability" }).click();
  await expect(other.first()).toBeVisible();
  await expect(page).toHaveURL(/category=web/);
  expect(new URL(page.url()).searchParams.has("capabilities")).toBe(false);
  await page.getByLabel("Add capability").selectOption("web-fetch");
  await expect(other).toHaveCount(0);
});
