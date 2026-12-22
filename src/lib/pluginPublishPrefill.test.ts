import { describe, expect, it } from "vitest";
import { derivePluginPrefill } from "./pluginPublishPrefill";

function jsonFile(path: string, value: unknown) {
  return {
    path,
    file: new File([JSON.stringify(value)], path.split("/").at(-1) ?? path, {
      type: "application/json",
    }),
  };
}

describe("derivePluginPrefill", () => {
  it("uses only the selected host manifest for a bundle, without an npm envelope", async () => {
    const prefill = await derivePluginPrefill([
      jsonFile("plugin.json", { name: "wrong-root" }),
      jsonFile("examples/package.json", { name: "wrong-example", version: "9.9.9" }),
      jsonFile(".claude-plugin/plugin.json", { name: "wrong-host", version: "8.8.8" }),
      jsonFile(".codex-plugin/plugin.json", {
        name: "Release Tools",
        version: "1.2.0",
        interface: { displayName: "Release Tools for Codex" },
      }),
    ]);
    expect(prefill).toMatchObject({
      family: "bundle-plugin",
      bundleFormat: "codex",
      name: "release-tools",
      displayName: "Release Tools for Codex",
      version: "1.2.0",
    });
    expect(prefill.missingRequiredFields).toBeUndefined();
  });

  it.each([false, true])(
    "prefers explicit native metadata to a bundle's inferred title (sidecar=%s)",
    async (sidecar) => {
      const prefill = await derivePluginPrefill([
        jsonFile(".codex-plugin/plugin.json", {
          name: "runtime-id",
          version: "1.0.0",
          interface: { displayName: "Bundle title" },
        }),
        jsonFile("package.json", { displayName: "Package title" }),
        ...(sidecar ? [jsonFile("openclaw.plugin.json", { name: "Native title" })] : []),
      ]);
      expect(prefill).toMatchObject({
        name: "runtime-id",
        family: "bundle-plugin",
        displayName: sidecar ? "Native title" : "Package title",
      });
    },
  );

  it("reads a schema-gated root Agent plugin without an npm envelope", async () => {
    const file = jsonFile("plugin.json", {
      $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
      name: "geo-tools",
      version: "1.4.0",
      extensions: { "com.openai": { interface: { displayName: "Places" } } },
      interface: { displayName: "unrelated" },
    });
    expect(await derivePluginPrefill([file])).toMatchObject({
      family: "bundle-plugin",
      bundleFormat: "agent",
      name: "geo-tools",
      displayName: "Places",
      version: "1.4.0",
    });
    await expect(
      derivePluginPrefill([
        file,
        jsonFile("package.json", { openclaw: { extensions: ["index.js"] } }),
      ]),
    ).rejects.toThrow("openclaw.plugin.json is required");
    expect(
      await derivePluginPrefill([
        file,
        jsonFile("openclaw.plugin.json", { id: "native", name: "Native" }),
      ]),
    ).toMatchObject({ family: "code-plugin", name: "native", displayName: "Native" });
    await expect(
      derivePluginPrefill([jsonFile("plugin.json", { name: "unrelated" })]),
    ).rejects.toThrow(/supported bundle manifest/);
  });

  it("validates standalone Agent Plugins without replacing native metadata", async () => {
    const root = jsonFile("plugin.json", {
      $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
      name: "release-tools",
      displayName: "Release Tools",
      version: "1.2.0",
    });
    await expect(derivePluginPrefill([root])).resolves.toMatchObject({
      family: "bundle-plugin",
      bundleFormat: "agent",
      name: "release-tools",
      displayName: "Release Tools",
      version: "1.2.0",
    });
    await expect(
      derivePluginPrefill([root, jsonFile("openclaw.plugin.json", { id: "native" })]),
    ).resolves.toMatchObject({ family: "code-plugin", name: "native" });
    await expect(
      derivePluginPrefill([jsonFile("plugin.json", { name: "unrelated" })]),
    ).rejects.toThrow("Agent Plugins schema");
  });

  it("does not fall back to unrelated or malformed manifest files", async () => {
    await expect(
      derivePluginPrefill([jsonFile("sub/.codex-plugin/plugin.json", { name: "wrong" })]),
    ).rejects.toThrow(/manifest/i);
    await expect(
      derivePluginPrefill([
        jsonFile(".codex-plugin/plugin.json", []),
        jsonFile(".claude-plugin/plugin.json", { name: "wrong-host" }),
      ]),
    ).rejects.toThrow(".codex-plugin/plugin.json");
  });

  it("prefers the OpenClaw plugin manifest name over package.json displayName", async () => {
    const prefill = await derivePluginPrefill([
      jsonFile("package.json", {
        name: "@scope/demo-plugin",
        displayName: "Package Display Name",
        version: "1.0.0",
      }),
      jsonFile("openclaw.plugin.json", {
        id: "demo.plugin",
        name: "Manifest Display Name",
      }),
    ]);

    expect(prefill.displayName).toBe("Manifest Display Name");
  });

  it("returns manifest-derived category suggestions without selecting them", async () => {
    const prefill = await derivePluginPrefill([
      jsonFile("package.json", {
        name: "@scope/demo-plugin",
        version: "1.0.0",
      }),
      jsonFile("openclaw.plugin.json", {
        id: "demo.plugin",
        contracts: { webSearchProviders: ["demo"] },
      }),
    ]);

    expect(prefill.suggestedCategories).toEqual(["web"]);
  });
});
