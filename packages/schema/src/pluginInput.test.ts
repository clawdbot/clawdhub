import { describe, expect, it } from "vitest";
import {
  bundlePluginRuntimeId as cliRuntimeId,
  selectPluginManifest as cliSelect,
} from "../../clawhub/src/schema/pluginInput";
import { parseAgentPluginManifest } from "./agentPluginManifest";
import {
  bundlePluginRuntimeId,
  normalizeBundlePresentation,
  PLUGIN_BUNDLE_MANIFESTS,
  selectPluginManifest,
} from "./pluginInput";

const agentMarker = {
  name: "geo-tools",
  $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
};

describe.each([
  { name: "backend/worker", select: selectPluginManifest, identity: bundlePluginRuntimeId },
  { name: "CLI", select: cliSelect, identity: cliRuntimeId },
])("$name plugin input contract", ({ select, identity }) => {
  it.each(PLUGIN_BUNDLE_MANIFESTS)("selects $format without a native envelope", (marker) => {
    expect(
      select({
        family: "bundle-plugin",
        paths: [marker.path, "SKILL.md"],
        rootPluginJson: agentMarker,
      }),
    ).toEqual(marker);
    expect(() =>
      select({
        family: "bundle-plugin",
        paths: [marker.path],
        rootPluginJson: agentMarker,
        bundleFormat: "unknown",
      }),
    ).toThrow("does not match");
  });

  it("uses OpenClaw's host precedence regardless of the order of the uploaded files", () => {
    const claude = ".claude-plugin/plugin.json";
    const codex = ".codex-plugin/plugin.json";
    const cursor = ".cursor-plugin/plugin.json";
    const paths = ["plugin.json", claude, cursor, codex, "skills/a/SKILL.md"];
    expect(select({ family: "bundle-plugin", paths: ["plugin.json", claude] })).toEqual({
      path: claude,
      format: "claude",
    });
    expect(() => select({ family: "bundle-plugin", paths, bundleFormat: "agent" })).toThrow(
      "does not match",
    );
    expect(select({ family: "bundle-plugin", paths })).toEqual({ path: codex, format: "codex" });
    expect(select({ family: "bundle-plugin", paths: [claude, cursor] })).toEqual({
      path: cursor,
      format: "cursor",
    });
    expect(() => select({ family: "bundle-plugin", paths, bundleFormat: "claude" })).toThrow(
      "does not match",
    );
  });

  it("only recognizes a root Agent manifest with the exact schema and a name, after host and native markers", () => {
    for (const rootPluginJson of [
      { name: "demo" },
      { ...agentMarker, name: " " },
      { ...agentMarker, $schema: agentMarker.$schema + "#" },
      [],
      null,
    ]) {
      expect(() =>
        select({ family: "bundle-plugin", paths: ["plugin.json"], rootPluginJson }),
      ).toThrow("supported bundle manifest");
    }
    expect(() =>
      select({ family: "bundle-plugin", paths: ["sub/plugin.json"], rootPluginJson: agentMarker }),
    ).toThrow("supported bundle manifest");
    expect(() =>
      select({
        family: "bundle-plugin",
        paths: ["openclaw.plugin.json", "plugin.json"],
        rootPluginJson: agentMarker,
      }),
    ).toThrow("supported bundle manifest");
    for (const marker of PLUGIN_BUNDLE_MANIFESTS.filter((m) => m.format !== "agent")) {
      expect(
        select({
          family: "bundle-plugin",
          paths: ["plugin.json", marker.path],
          rootPluginJson: agentMarker,
        }),
      ).toEqual(marker);
    }
  });

  it("requires a supported bundle marker and an explicit known family", () => {
    for (const paths of [
      [],
      ["openclaw.plugin.json"],
      ["plugin.json"],
      ["nested/plugin.json"],
      ["Plugin.json"],
      ["openclaw.plugin.json", "plugin.json"],
    ]) {
      expect(() => select({ family: "bundle-plugin", paths })).toThrow("supported bundle manifest");
    }
    expect(() => select({ family: "unknown", paths: ["openclaw.plugin.json"] })).toThrow(
      "Unsupported",
    );
    expect(() =>
      select({ family: "code-plugin", paths: ["openclaw.plugin.json"], bundleFormat: "claude" }),
    ).toThrow("requires the bundle-plugin family");
    expect(() => select({ family: "code-plugin", paths: [".claude-plugin/plugin.json"] })).toThrow(
      "required",
    );
    expect(
      select({
        family: "code-plugin",
        paths: ["openclaw.plugin.json", ...PLUGIN_BUNDLE_MANIFESTS.map((marker) => marker.path)],
      }),
    ).toEqual({ path: "openclaw.plugin.json", format: undefined });
    expect(() =>
      select({
        family: "code-plugin",
        paths: PLUGIN_BUNDLE_MANIFESTS.map((marker) => marker.path),
      }),
    ).toThrow("openclaw.plugin.json is required");
    expect(
      select({
        family: "code-plugin",
        paths: ["openclaw.plugin.json", ".claude-plugin/plugin.json", "SKILL.md"],
      }).path,
    ).toBe("openclaw.plugin.json");
  });

  it("uses canonical name normalization without an artifact-directory fallback", () => {
    expect(identity({ name: " Canonical Bundle_2 ", id: "ignored" })).toBe("canonical-bundle-2");
    expect(identity({ name: "İD" })).toBe("i-d");
    expect(identity({ name: "Kelvin" })).toBe("kelvin");
    for (const name of [
      "",
      "☃",
      "../escape",
      "bad\\path",
      "a/b",
      "bad\u0001id",
      "\nbad",
      ".",
      "..",
      3,
    ]) {
      expect(() => identity({ name })).toThrow();
    }
    expect(() => identity({ id: "not-a-bundle-name" })).toThrow("declare a name");
  });
});

describe("normalizeBundlePresentation", () => {
  const ui = {
    displayName: "Geo Tools",
    shortDescription: " Find places. ",
    longDescription: "Longer listing copy.",
    composerIcon: "./assets/square.png",
    logo: "assets/logo.PNG",
    defaultPrompt: ["Find  places\nnear me", "😀".repeat(128)],
    developerName: "ignored",
    capabilities: ["Write"],
    brandColor: "#ff0000",
  };
  it.each(["codex", "agent"] as const)(
    "maps the correct OpenAI interface for %s without altering runtime identity",
    (format) => {
      const manifest = {
        name: "geo-tools",
        version: " 1.0.0 ",
        description: "Root copy",
        keywords: ["Geo", "geo", "Official", 2, "Maps", "GIS", "Routes", "Search", "Extra"],
        interface: format === "codex" ? ui : { displayName: "wrong" },
        extensions: {
          "com.openai": { interface: format === "agent" ? ui : { displayName: "wrong" } },
        },
      };
      expect(normalizeBundlePresentation(format, manifest)).toEqual({
        displayName: "Geo Tools",
        shortDescription: "Find places.",
        longDescription: "Longer listing copy.",
        version: "1.0.0",
        iconPaths: ["assets/square.png", "assets/logo.PNG"],
        recommendedPrompts: ["Find places near me", "😀".repeat(128)],
        topics: ["Geo", "Maps", "GIS", "Routes", "Search"],
      });
      expect(bundlePluginRuntimeId(manifest)).toBe("geo-tools");
    },
  );

  it.each(["claude", "cursor"] as const)(
    "maps %s listing fields without reading another host's interface",
    (format) => {
      expect(
        normalizeBundlePresentation(format, {
          name: "geo-tools",
          displayName: "Geo Tools",
          version: "1.0.1",
          description: "Find places",
          keywords: ["Maps"],
          tags: ["Maps", "Geo"],
          icon: "./assets/claude.png",
          logo: "./assets/cursor.png",
          interface: ui,
        }),
      ).toEqual({
        displayName: "Geo Tools",
        shortDescription: "Find places",
        version: "1.0.1",
        topics: format === "cursor" ? ["Maps", "Geo"] : ["Maps"],
        iconPaths: ["assets/" + format + ".png"],
      });
    },
  );

  it.each(["agent", "codex"] as const)("also accepts one %s prompt", (format) => {
    const settings = { interface: { defaultPrompt: " One  good prompt. " } };
    expect(
      normalizeBundlePresentation(
        format,
        format === "agent" ? { extensions: { "com.openai": settings } } : settings,
      ),
    ).toEqual({ recommendedPrompts: ["One good prompt."] });
  });
  it.each(
    [
      undefined,
      "",
      "😀".repeat(129),
      [],
      ["one", "two", "three", "four"],
      ["one", " \n"],
      ["one", false],
      ["😀".repeat(129)],
    ].map((value) => [value]),
  )("omits an invalid prompt list as a whole (%j)", (defaultPrompt) => {
    expect(
      normalizeBundlePresentation("codex", { interface: { defaultPrompt } }),
    ).not.toHaveProperty("recommendedPrompts");
  });

  it.each([
    "https://site.example/logo.png",
    "//host/icon.png",
    "C:\\files\\icon.png",
    "/outside.png",
    "assets/../icon.png",
    "assets/%2e%2e/icon.png",
    "assets/icon.svg",
    "assets/#frag.png",
    "assets/?v=.png",
    "assets/\u0000.png",
    "assets/\u202e.png",
    "assets/NUL.png",
  ])("omits an unsafe or unsupported icon %j", (logo) => {
    expect(normalizeBundlePresentation("cursor", { logo })).toEqual({});
  });
  it("does not duplicate icon candidates or accept unnamespaced Agent interface metadata", () => {
    expect(
      normalizeBundlePresentation("codex", {
        interface: { composerIcon: "./icon.png", logo: "icon.png" },
      }),
    ).toEqual({ iconPaths: ["icon.png"] });
    expect(
      normalizeBundlePresentation("agent", {
        interface: ui,
        extensions: { stranger: { interface: ui } },
        keywords: ["Official"],
        description: "Portable copy",
      }),
    ).toEqual({ shortDescription: "Portable copy" });
  });
});

describe("pinned Agent Plugins schemas", () => {
  const v1 = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
  const v11 = "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json";
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  it.each([v1, v11])(
    "ignores invalid display links but retains valid aliases for %s",
    ($schema) => {
      const manifest = {
        $schema,
        name: "demo",
        homepage: ["not a string"],
        privacyPolicyUrl: "http://service.example/privacy",
        privacyPolicyURL: "https://SERVICE.example:443/privacy",
        termsOfServiceURL: false,
      };
      expect(parseAgentPluginManifest(bytes(manifest))).toBeUndefined();
      expect(parseAgentPluginManifest(bytes(manifest), "publish")).toStrictEqual({
        $schema,
        name: "demo",
        privacyPolicyUrl: "https://service.example/privacy",
      });
      expect(
        parseAgentPluginManifest(bytes({ ...manifest, keywords: false }), "publish"),
      ).toBeUndefined();
    },
  );
  it.each([v1, v11])("validates the whole manifest for %s", ($schema) => {
    const valid = {
      $schema,
      name: "agent.example-1",
      extensions: { "org.example": { custom: true } },
    };
    expect(parseAgentPluginManifest(bytes(valid))).toEqual(valid);
    for (const invalid of [
      { $schema: undefined },
      { $schema: v1 + "#" },
      { $schema: "https://example.test/plugin.schema.json" },
      { name: undefined },
      { name: "Bad" },
      { name: "bad..name" },
      { name: "bad--name" },
      { name: "a".repeat(65) },
      { author: { extra: 1 } },
      { author: [] },
      { keywords: [1] },
      { extensions: { bad: [] } },
      { extra: true },
    ])
      expect(parseAgentPluginManifest(bytes({ ...valid, ...invalid }))).toBeUndefined();
  });
  it("uses the declared version and requires bounded UTF-8 JSON", () => {
    const manifest = {
      name: "example",
      displayName: "Example",
      privacyPolicyUrl: "policy",
      termsOfServiceUrl: "terms",
    };
    expect(parseAgentPluginManifest(bytes({ $schema: v1, ...manifest }))).toBeUndefined();
    expect(parseAgentPluginManifest(bytes({ $schema: v11, ...manifest }))?.$schema).toBe(v11);
    expect(
      parseAgentPluginManifest(
        bytes({ $schema: v11, ...manifest, description: "x".repeat(256 * 1024) }),
      ),
    ).toBeUndefined();
    const malformed = bytes({ $schema: v11, ...manifest });
    malformed[malformed.indexOf(69)] = 255;
    expect(parseAgentPluginManifest(malformed)).toBeUndefined();
    expect(parseAgentPluginManifest(new TextEncoder().encode("{"))).toBeUndefined();
  });
});
