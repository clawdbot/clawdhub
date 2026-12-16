/* @vitest-environment node */

import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchPluginOgMeta } from "./fetchPluginOgMeta";

describe("fetchPluginOgMeta", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("reads the package scan status, icon and downloads", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        package: {
          name: "@openclaw/codex",
          displayName: "Codex",
          summary: "OpenClaw Codex harness.",
          icon: "/api/v1/skill-icons/abc123",
          latestVersion: "1.0.0",
          stats: { downloads: 99, installs: 1200 },
          scanStatus: "suspicious",
          verification: { scanStatus: "clean" },
        },
        owner: { handle: "openclaw", image: null },
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const meta = await fetchPluginOgMeta("@openclaw/codex", "https://clawhub.ai");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://clawhub.ai/api/v1/packages/%40openclaw%2Fcodex",
      {
        headers: { Accept: "application/json" },
        signal: expect.any(AbortSignal),
      },
    );
    expect(meta?.scanStatus).toBe("suspicious");
    expect(meta?.stats.downloads).toBe(99);
    expect(meta?.icon).toBe("https://clawhub.ai/api/v1/skill-icons/abc123");
  });
  it("uses verification when the package has no top-level scan result", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ package: { verification: { scanStatus: "clean" } } }),
    );
    const meta = await fetchPluginOgMeta("example", "https://clawhub.ai");
    expect(meta?.scanStatus).toBe("clean");
  });
});
