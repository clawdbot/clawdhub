import { expect, it } from "vitest";
import { parsePluginCapabilities, pluginCapabilitiesFromContracts } from "./pluginCapabilities.js";

it("indexes only known contract lists with a contribution", () => {
  expect(
    pluginCapabilitiesFromContracts({
      webFetchProviders: ["reader"],
      realtimeVoiceProviders: ["voice"],
      codeModeExecutors: ["exec"],
      tools: [],
      webSearchProviders: [" "],
      unknownProviders: ["x"],
    }),
  ).toEqual(["code-mode-executors", "realtime-voice", "web-fetch"]);
  expect(parsePluginCapabilities("web-fetch, unknown ,tools, tools")).toEqual([
    "tools",
    "web-fetch",
  ]);
  expect(parsePluginCapabilities(["tools"])).toEqual([]);
});
