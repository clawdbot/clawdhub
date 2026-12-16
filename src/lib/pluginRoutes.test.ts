/* @vitest-environment node */

import { describe, expect, it } from "vitest";
import { buildPluginMeta } from "./og";
import {
  buildLegacyPluginRedirectHref,
  buildPluginDetailHref,
  buildPluginSecurityAuditHref,
  displayPluginPackageName,
  packageNameFromScopedRoute,
  parseScopedPackageName,
} from "./pluginRoutes";

describe("plugin routes", () => {
  it("only uses a confirmed public ID for detail links", () => {
    expect(buildPluginDetailHref("@acme/foo-plugin", { ownerHandle: "acme", routeId: "foo" })).toBe(
      "/acme/plugins/foo",
    );
    expect(
      buildPluginDetailHref("@acme/foo-plugin", { ownerHandle: "acme", officialId: "foo" }),
    ).toBe("/plugins/foo");
    expect(buildPluginDetailHref("@acme/foo-plugin", { ownerHandle: "acme", routeId: null })).toBe(
      "/acme/plugins/foo-plugin",
    );
    expect(
      buildPluginSecurityAuditHref("@acme/foo-plugin", { ownerHandle: "acme", officialId: "foo" }),
    ).toBe("/acme/plugins/foo-plugin/security-audit");
    expect(
      buildLegacyPluginRedirectHref(
        "/acme/plugins/foo",
        { pathname: "/acme/plugins/foo-plugin", searchStr: "?ref=external", hash: "readme" },
        3,
      ),
    ).toBe("/acme/plugins/foo?ref=external#readme");
  });

  it.each([
    [{ officialId: "demo" }, "/plugins/demo"],
    [{ routeId: "demo" }, "/acme/plugins/demo"],
    [{}, "/acme/plugins/demo-plugin"],
  ] as const)("keeps canonical and social links aligned with the ID decision %o", (ids, path) => {
    const meta = buildPluginMeta({ name: "@acme/demo-plugin", owner: "acme", ...ids });
    expect(new URL(meta.url).pathname).toBe(path);
    expect(new URL(meta.image).searchParams.get("name")).toBe("@acme/demo-plugin");
  });

  it("keeps scoped package routes readable", () => {
    expect(buildPluginDetailHref("@openclaw/codex")).toBe("/openclaw/plugins/codex");
    expect(buildPluginSecurityAuditHref("@openclaw/codex")).toBe(
      "/openclaw/plugins/codex/security-audit",
    );
    expect(buildPluginSecurityAuditHref("@openclaw/codex", { version: "1.2.3+build" })).toBe(
      "/openclaw/plugins/codex/security-audit?version=1.2.3%2Bbuild",
    );
  });

  it("keeps unscoped package routes single-segment encoded", () => {
    expect(buildPluginDetailHref("demo plugin")).toBe("/plugins/demo%20plugin");
  });

  it("uses explicit owner handles for unscoped package detail routes", () => {
    expect(buildPluginDetailHref("demo-plugin", { ownerHandle: "acme" })).toBe(
      "/acme/plugins/demo-plugin",
    );
    expect(buildPluginSecurityAuditHref("demo-plugin", { ownerHandle: "@acme" })).toBe(
      "/acme/plugins/demo-plugin/security-audit",
    );
  });

  it("does not rewrite scoped package names to unrelated owner handles", () => {
    expect(buildPluginDetailHref("@scope/demo-plugin", { ownerHandle: "acme" })).toBe(
      "/scope/plugins/demo-plugin",
    );
  });

  it.each(["security-audit", "security/virustotal"])(
    "preserves audit search through %s redirects",
    (suffix) => {
      expect(
        buildLegacyPluginRedirectHref("/acme/plugins/demo-plugin", {
          pathname: "/plugins/demo-plugin/" + suffix,
          searchStr: "?version=1.2.3%2Bbuild&view=detail",
        }),
      ).toBe("/acme/plugins/demo-plugin/security-audit?version=1.2.3%2Bbuild&view=detail");
    },
  );

  it("parses scoped package names and scoped routes", () => {
    expect(parseScopedPackageName("@openclaw/codex")).toEqual({
      scope: "@openclaw",
      name: "codex",
    });
    expect(packageNameFromScopedRoute("@openclaw", "codex")).toBe("@openclaw/codex");
    expect(packageNameFromScopedRoute("openclaw", "codex")).toBeNull();
  });

  it("formats scoped package names for display without changing unscoped names", () => {
    expect(displayPluginPackageName("@openclaw/firecrawl-plugin")).toBe("firecrawl-plugin");
    expect(displayPluginPackageName("web-search-plus-plugin-v2")).toBe("web-search-plus-plugin-v2");
  });
});
