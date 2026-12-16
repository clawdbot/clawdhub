/* @vitest-environment node */

import { describe, expect, it } from "vitest";
import { buildPluginOgSvg } from "./pluginOgSvg";

describe("plugin OG card", () => {
  it("shows only the publisher handle in the eyebrow", () => {
    const svg = buildPluginOgSvg({
      markDataUrl: "data:image/png;base64,AAA=",
      title: "Suno",
      description: "Create songs.",
      packageName: "@openclaw/suno",
      ownerLabel: "@openclaw",
      stats: [{ value: "2", label: "Downloads" }],
    });

    expect(svg).toContain(">@openclaw<");
    expect(svg).not.toContain(" / Plugin");
  });
});
