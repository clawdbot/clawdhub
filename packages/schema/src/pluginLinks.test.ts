import { expect, it } from "vitest";
import { resolvePluginLinks } from "./pluginLinks";

it.each(["openclaw", "claude", "agentPlugins"])("accepts top-level URL aliases in %s", (source) => {
  expect(
    resolvePluginLinks({
      [source]: {
        homepage: "https://SERVICE.example:443",
        privacyPolicyUrl: false,
        privacyPolicyURL: "https://service.example/privacy?region=eu#rights",
        termsOfServiceURL: "https://service.example/terms",
      },
    }),
  ).toStrictEqual({
    homepage: "https://service.example/",
    privacyPolicyUrl: "https://service.example/privacy?region=eu#rights",
    termsOfServiceUrl: "https://service.example/terms",
  });
});

it("reads Codex URL aliases only inside interface and doesn't let a bad spelling mask a valid one", () => {
  expect(
    resolvePluginLinks({
      codex: {
        homepage: "https://wrong.example/",
        interface: {
          websiteURL: null,
          websiteUrl: "https://service.example/",
          privacyPolicyUrl: "https://service.example/privacy",
          termsOfServiceUrl: "https://service.example/terms",
        },
      },
    }),
  ).toStrictEqual({
    homepage: "https://service.example/",
    privacyPolicyUrl: "https://service.example/privacy",
    termsOfServiceUrl: "https://service.example/terms",
  });
});

it.each([
  true,
  null,
  42,
  {},
  [],
  "",
  "/privacy",
  "//service.example/privacy",
  "http://service.example",
  "javascript:alert(1)",
  "https:service.example",
  "https:///service.example",
  "https://",
  "https://service.example:99999",
  "https://service.example/\nterms",
  "https://service.example\\privacy",
  "https://name:pass@service.example/",
])("omits a malformed or unsafe display link (%j)", (invalid) => {
  expect(resolvePluginLinks({ openclaw: { homepage: invalid } })).toStrictEqual({});
});

it("ignores malformed manifests, package metadata, repositories, and unsupported manifest locations", () => {
  const manifests = {
    openclaw: {
      repository: "https://repo.example/",
      interface: { websiteURL: "https://wrong.example/" },
    },
    codex: { homepage: "https://wrong.example/", interface: [] },
    claude: false,
    agentPlugins: null,
    packageJson: { homepage: "https://wrong.example/" },
  };
  expect(resolvePluginLinks(manifests)).toStrictEqual({});
  expect(resolvePluginLinks({})).toStrictEqual({});
});

it("chooses the first valid manifest value for each listing link independently", () => {
  expect(
    resolvePluginLinks({
      openclaw: { homepage: "https://SERVICE.example:443", privacyPolicyUrl: "/privacy" },
      codex: {
        interface: {
          websiteURL: "https://codex.example",
          privacyPolicyURL: "https://codex.example/p",
        },
      },
      claude: {
        privacyPolicyUrl: "https://claude.example/p",
        termsOfServiceUrl: "https://claude.example/t",
      },
      agentPlugins: { termsOfServiceUrl: "https://agent.example/t" },
    }),
  ).toStrictEqual({
    homepage: "https://service.example/",
    privacyPolicyUrl: "https://codex.example/p",
    termsOfServiceUrl: "https://claude.example/t",
  });
});
