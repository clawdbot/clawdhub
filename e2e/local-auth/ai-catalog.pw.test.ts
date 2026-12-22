import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { assertValidCatalog, mediaTypes, parseCatalogJson } from "ai-catalog-sdk";
import { unzipSync } from "fflate";

test("discovers a local publisher and fetches version-pinned public archives", async ({
  request,
  baseURL,
}) => {
  test.skip(
    !baseURL || new URL(baseURL).hostname !== "127.0.0.1" || process.env.DEV_AUTH_ENABLED !== "1",
    "Requires the local-auth runner",
  );
  test.setTimeout(90_000);
  function run(name: string, args: Record<string, unknown> = {}) {
    return execFileSync(
      "node",
      ["node_modules/convex/bin/main.js", "run", name, JSON.stringify(args)],
      { encoding: "utf8" },
    );
  }
  run("devSeed:seedLocalFixtures");
  run("devSeed:seedAiCatalogFixture");
  async function catalog(url: string) {
    await expect.poll(async () => (await request.get(url)).status(), { timeout: 60_000 }).toBe(200);
    const response = await request.get(url);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain(mediaTypes.aiCatalog);
    const text = await response.text();
    const result = parseCatalogJson(text);
    assertValidCatalog(result);
    if (process.env.AI_CATALOG_VALIDATE === "1")
      execFileSync("ai-catalog", ["validate", "-"], { input: text });
    expect(result.specVersion).toBe("0.9");
    const cached = await request.get(url, {
      headers: { "If-None-Match": response.headers().etag },
    });
    expect(cached.status()).toBe(304);
    return result.entries;
  }
  async function collect(
    url: string,
    depth = 0,
    stopAtPublishers = false,
  ): Promise<Awaited<ReturnType<typeof catalog>>> {
    expect(depth).toBeLessThanOrEqual(4);
    const output: Awaited<ReturnType<typeof catalog>> = [];
    for (const entry of await catalog(url)) {
      if (
        entry.type !== mediaTypes.aiCatalog ||
        (stopAtPublishers && entry.identifier.startsWith("urn:air:"))
      ) {
        output.push(entry);
        continue;
      }
      expect(entry.url).toBeTruthy();
      output.push(...(await collect(entry.url!, depth + 1, stopAtPublishers)));
    }
    return output;
  }
  const root = await collect("/.well-known/ai-catalog.json", 0, true);
  expect(root.length).toBeGreaterThan(100);
  expect(
    root.some((entry) => entry.identifier === "urn:air:clawhub.ai:catalog-publisher-100:catalog"),
  ).toBe(true);
  const publisher = root.find((entry) => entry.identifier === "urn:air:clawhub.ai:local:catalog");
  expect(publisher?.url).toBe(baseURL + "/local/ai-catalog.json");
  const entries = await collect(publisher!.url!, 2);
  expect(entries.map((entry) => entry.identifier).join(" ")).not.toContain("local-flagged");
  for (const [kind, file] of [
    ["skill", "SKILL.md"],
    ["openclaw-plugin", "package/README.md"],
  ]) {
    const entry = entries.find((entry) => entry.identifier.endsWith(":" + kind));
    expect(entry?.url).toContain("version=" + entry?.version);
    const archive = await request.get(entry!.url!);
    expect(archive.status()).toBe(200);
    expect(unzipSync(new Uint8Array(await archive.body()))[file]).toBeDefined();
  }
  const org = root.find((entry) => entry.identifier === "urn:air:clawhub.ai:catalog-demo:catalog");
  expect(org?.url).toBe(baseURL + "/catalog-demo/ai-catalog.json");
  const before = await collect(org!.url!, 2);
  expect(before.length).toBeGreaterThan(6);
  for (const format of ["codex", "claude", "cursor"]) {
    const entry = before.find(
      (row) => row.type === "application/vnd.clawhub." + (format + "-plugin") + "+zip",
    )!;
    expect(entry).toBeDefined();
    const archive = await request.get(entry.url!);
    expect(archive.status()).toBe(200);
    const names = Object.keys(unzipSync(new Uint8Array(await archive.body())));
    expect(names).toContain("package/." + format + "-plugin/plugin.json");
  }
  const codex = before.find((entry) => entry.type === "application/vnd.clawhub.codex-plugin+zip")!;
  expect((await request.get(codex.url! + "&format=agent-plugin")).status()).toBe(404);
  function backfill(dryRun: boolean) {
    let cursor: string | null = null;
    let matched = 0,
      patched = 0;
    do {
      const page = JSON.parse(
        run("migrations:runAgentPluginBackfillPage", {
          cursor,
          dryRun,
          ...(dryRun ? {} : { confirm: "backfill-agent-plugins" }),
        }),
      );
      matched += page.matched;
      patched += page.patched;
      cursor = page.isDone ? null : page.continueCursor;
    } while (cursor);
    return { matched, patched };
  }
  expect(backfill(true)).toEqual({ matched: 1, patched: 0 });
  expect(backfill(false)).toEqual({ matched: 1, patched: 1 });
  expect(backfill(true)).toEqual({ matched: 0, patched: 0 });
  const after = await collect(org!.url!, 2);
  expect(after).toContainEqual(before[0]);
  const agent = after.find((entry) => entry.type === mediaTypes.agentPluginZip);
  const agentZip = await request.get(agent!.url!);
  expect(agentZip.headers()["content-type"]).toContain(mediaTypes.agentPluginZip);
  const files = unzipSync(new Uint8Array(await agentZip.body()));
  expect(JSON.parse(new TextDecoder().decode(files["plugin.json"])).name).toBe("catalog-demo");
  expect(files[".codex-plugin/plugin.json"]).toBeDefined();
  const profile = await request.get("/local");
  expect(profile.headers().link).toContain('</local/ai-catalog.json>; rel="ai-catalog"');
  expect((await request.head("/.well-known/ai-catalog.json")).status()).toBe(200);
  expect((await request.get("/missing-publisher/ai-catalog.json")).status()).toBe(404);
});
