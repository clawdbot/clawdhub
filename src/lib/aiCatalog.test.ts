import { mediaTypes, parseCatalogJson } from "ai-catalog-sdk";
import { expect, it } from "vitest";
import { catalogEntries, directoryEntries, serializeCatalog } from "./aiCatalog";
const origin = "https://example.test";
it("links every shard directly instead of recursively nesting continuation pages", () => {
  const entries = directoryEntries(origin, "/org/ai-catalog.json", "generation-1", {
    publishers: 0,
    skills: 30,
    packages: 20,
  });
  expect(entries).toHaveLength(50);
  expect(entries[0].url).toBe(
    origin + "/org/ai-catalog.json?generation=generation-1&section=skills&page=0",
  );
  expect(entries.at(-1)?.url).toBe(
    origin + "/org/ai-catalog.json?generation=generation-1&section=packages&page=19",
  );
  expect(parseCatalogJson(serializeCatalog(entries)).entries).toEqual(entries);
  expect(entries.every((entry) => entry.type === mediaTypes.aiCatalog)).toBe(true);
});
it("emits versioned skills and plugin formats without continuation or Template entries", () => {
  const entries = catalogEntries(origin, {
    kind: "artifacts",
    handle: "org",
    items: [
      "skill",
      "agent-plugin",
      "openclaw-plugin",
      "claude-plugin",
      "codex-plugin",
      "cursor-plugin",
    ].map((kind) => ({
      name: "canvas",
      displayName: "Canvas",
      tags: ["design"],
      description: "Draw",
      version: "1.0.0",
      kind,
      gzip: kind === "openclaw-plugin",
      path: "/archive?version=1.0.0",
      representativeQueries: ["Draw a line"],
    })),
  });
  expect(parseCatalogJson(serializeCatalog(entries)).entries).toEqual(entries);
  expect(entries.map((entry) => entry.type)).toEqual([
    mediaTypes.agentSkillZip,
    mediaTypes.agentPluginZip,
    "application/vnd.clawhub.openclaw-plugin+gzip",
    "application/vnd.clawhub.claude-plugin+zip",
    "application/vnd.clawhub.codex-plugin+zip",
    "application/vnd.clawhub.cursor-plugin+zip",
  ]);
  expect(entries[0]).toMatchObject({
    identifier: "urn:air:clawhub.ai:org/canvas:skill",
    representativeQueries: ["Draw a line"],
  });
  expect(() => serializeCatalog([entries[0], entries[0]])).toThrow();
});
it("links current publisher handles from directory shards", () => {
  expect(
    catalogEntries(origin, {
      kind: "publishers",
      items: [{ handle: "org", displayName: "Organization" }],
    }),
  ).toEqual([
    {
      identifier: "urn:air:clawhub.ai:org:catalog",
      displayName: "Organization",
      url: origin + "/org/ai-catalog.json",
      type: mediaTypes.aiCatalog,
    },
  ]);
});
it("fails explicitly rather than returning a truncated oversized catalog", () => {
  expect(() =>
    directoryEntries(origin, "/org/ai-catalog.json", "snapshot", {
      publishers: 0,
      skills: 100000,
      packages: 0,
    }),
  ).toThrow("10 MiB");
  expect(() =>
    serializeCatalog([
      { identifier: "example", type: "text/plain", data: "a".repeat(10 * 1024 * 1024) },
    ]),
  ).toThrow("10 MiB");
});
