/* @vitest-environment node */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getQueryMock = vi.fn();
const getRequestHostMock = vi.fn();
const setHeaderMock = vi.fn();
const fetchPluginOgMetaMock = vi.fn();
const getMarkDataUrlMock = vi.fn();
const getWatermarkDataUrlMock = vi.fn();
const ensureResvgWasmMock = vi.fn();
const getFontBuffersMock = vi.fn();
const buildPluginOgSvgMock = vi.fn();
const fetchImageDataUrlMock = vi.fn();
const fetchPublisherProfileImageDataUrlMock = vi.fn();
const renderAsPngMock = vi.fn();
const freeMock = vi.fn();
const imageFreeMock = vi.fn();
const resvgCtorMock = vi.fn();

class ResvgMockClass {
  constructor(...args: unknown[]) {
    resvgCtorMock(...args);
  }

  render() {
    return { asPng: renderAsPngMock, free: imageFreeMock };
  }

  free() {
    return freeMock();
  }
}

vi.mock("h3", () => ({
  defineEventHandler: (handler: unknown) => handler,
  getQuery: (...args: unknown[]) => getQueryMock(...args),
  getRequestHost: (...args: unknown[]) => getRequestHostMock(...args),
  setHeader: (...args: unknown[]) => setHeaderMock(...args),
}));

vi.mock("./fetchPluginOgMeta", () => ({
  fetchPluginOgMeta: (...args: unknown[]) => fetchPluginOgMetaMock(...args),
}));

vi.mock("./ogAssets", () => ({
  FONT_MONO: "IBM Plex Mono",
  FONT_SANS: "Bricolage Grotesque",
  getMarkDataUrl: (...args: unknown[]) => getMarkDataUrlMock(...args),
  getWatermarkDataUrl: (...args: unknown[]) => getWatermarkDataUrlMock(...args),
  ensureResvgWasm: (...args: unknown[]) => ensureResvgWasmMock(...args),
  getFontBuffers: (...args: unknown[]) => getFontBuffersMock(...args),
}));

vi.mock("./fetchImageDataUrl", () => ({
  fetchImageDataUrl: (...args: unknown[]) => fetchImageDataUrlMock(...args),
  fetchPublisherProfileImageDataUrl: (...args: unknown[]) =>
    fetchPublisherProfileImageDataUrlMock(...args),
}));

vi.mock("./pluginOgSvg", () => ({
  buildPluginOgSvg: (...args: unknown[]) => buildPluginOgSvgMock(...args),
}));

vi.mock("@resvg/resvg-wasm", () => ({
  Resvg: ResvgMockClass,
}));

beforeEach(() => {
  getQueryMock.mockReset();
  getRequestHostMock.mockReset();
  setHeaderMock.mockReset();
  fetchPluginOgMetaMock.mockReset();
  getMarkDataUrlMock.mockReset();
  getWatermarkDataUrlMock.mockReset();
  ensureResvgWasmMock.mockReset();
  getFontBuffersMock.mockReset();
  buildPluginOgSvgMock.mockReset();
  fetchImageDataUrlMock.mockReset();
  fetchPublisherProfileImageDataUrlMock.mockReset();
  renderAsPngMock.mockReset();
  freeMock.mockReset();
  imageFreeMock.mockReset();
  resvgCtorMock.mockReset();

  getMarkDataUrlMock.mockResolvedValue("data:image/png;base64,AAA=");
  getWatermarkDataUrlMock.mockResolvedValue("data:image/png;base64,WWW=");
  ensureResvgWasmMock.mockResolvedValue(undefined);
  getFontBuffersMock.mockResolvedValue([new Uint8Array([1, 2, 3])]);
  buildPluginOgSvgMock.mockReturnValue("<svg>plugin</svg>");
  fetchImageDataUrlMock.mockResolvedValue(null);
  fetchPublisherProfileImageDataUrlMock.mockResolvedValue(null);
  renderAsPngMock.mockReturnValue(new Uint8Array([7, 8, 9]));
});

afterEach(() => {
  delete process.env.VITE_CONVEX_SITE_URL;
  delete process.env.SITE_URL;
  delete process.env.VITE_SITE_URL;
});

describe("plugin og route", () => {
  it("returns plain text when name is missing", async () => {
    getQueryMock.mockReturnValue({});

    const handler = (await import("../routes/og/plugin.png")).default;
    await expect(handler({} as never)).resolves.toBe("Missing `name` query param.");

    expect(setHeaderMock).toHaveBeenCalledWith({}, "Content-Type", "text/plain; charset=utf-8");
    expect(fetchPluginOgMetaMock).not.toHaveBeenCalled();
    expect(resvgCtorMock).not.toHaveBeenCalled();
  });

  it("keeps downloads but omits an unavailable audit", async () => {
    getQueryMock.mockReturnValue({ name: "@openclaw/codex" });
    getRequestHostMock.mockReturnValue("preview.clawhub.ai");
    fetchPluginOgMetaMock.mockResolvedValue({
      name: "@openclaw/codex",
      owner: "openclaw",
      icon: null,
      ownerImage: null,
      latestVersion: "1.0.0",
      displayName: "Codex",
      summary: "OpenClaw Codex harness.",
      stats: { downloads: 1200 },
    });

    const handler = (await import("../routes/og/plugin.png")).default;
    const response = (await handler({} as never)) as Response;

    expect(fetchPluginOgMetaMock).toHaveBeenCalledWith(
      "@openclaw/codex",
      "https://preview.clawhub.ai",
    );
    expect(response.headers.get("Content-Type")).toBe("image/png");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(buildPluginOgSvgMock).toHaveBeenCalledWith(
      expect.objectContaining({
        stats: [{ value: "1.2k", label: "Downloads" }],
      }),
    );
  });

  it.each(["clean", "suspicious", "malicious", "pending", "not-run"])(
    "shows the registry audit (%s) alongside the plugin icon, ignoring query claims",
    async (scanStatus) => {
      getQueryMock.mockReturnValue({ name: "@warden-protocol/warden", audit: "PASS" });
      fetchPluginOgMetaMock.mockResolvedValue({
        name: "@warden-protocol/warden",
        owner: "warden-protocol",
        icon: "https://clawhub.ai/api/v1/skill-icons/abc",
        latestVersion: "1.0.0",
        scanStatus,
        stats: { downloads: 10 },
      });
      fetchPublisherProfileImageDataUrlMock.mockResolvedValue("data:image/png;base64,ICON");
      const handler = (await import("../routes/og/plugin.png")).default;
      const response = (await handler({} as never)) as Response;
      expect(buildPluginOgSvgMock).toHaveBeenCalledWith(
        expect.objectContaining({
          avatarDataUrl: "data:image/png;base64,ICON",
          ownerLabel: "@warden-protocol",
          stats: [
            { value: "10", label: "Downloads" },
            { value: scanStatus.toUpperCase().replace("-", " "), label: "Audit" },
          ],
        }),
      );
      expect(response.headers.get("Cache-Control")).toBe("public, max-age=300");
    },
  );

  it("does not cache a transient plugin icon failure", async () => {
    getQueryMock.mockReturnValue({ name: "example" });
    fetchPluginOgMetaMock.mockResolvedValue({
      icon: "https://clawhub.ai/api/v1/skill-icons/abc",
      latestVersion: "1.0.0",
      scanStatus: "clean",
      stats: { downloads: 3 },
    });
    const handler = (await import("../routes/og/plugin.png")).default;
    const response = (await handler({} as never)) as Response;
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("does not attach the registry audit to custom display fields", async () => {
    getQueryMock.mockReturnValue({ name: "example", title: "Another plugin" });
    fetchPluginOgMetaMock.mockResolvedValue({ scanStatus: "clean", stats: { downloads: 3 } });
    const handler = (await import("../routes/og/plugin.png")).default;
    await handler({} as never);
    expect(buildPluginOgSvgMock).toHaveBeenCalledWith(
      expect.objectContaining({ stats: [{ value: "3", label: "Downloads" }] }),
    );
  });

  it("ignores an audit query param", async () => {
    getQueryMock.mockReturnValue({
      name: "@openclaw/codex",
      owner: "openclaw",
      title: "Codex",
      description: "OpenClaw Codex harness.",
      downloads: "0",
      audit: "Audit PASS",
    });

    const handler = (await import("../routes/og/plugin.png")).default;
    await handler({} as never);

    expect(fetchPluginOgMetaMock).not.toHaveBeenCalled();
    expect(buildPluginOgSvgMock).toHaveBeenCalledWith(
      expect.objectContaining({
        stats: [{ value: "0", label: "Downloads" }],
      }),
    );
  });

  it("shows the plugin's own icon instead of the publisher avatar", async () => {
    getQueryMock.mockReturnValue({ name: "@openclaw/suno" });
    fetchPluginOgMetaMock.mockResolvedValue({
      name: "@openclaw/suno",
      owner: "openclaw",
      icon: "https://clawhub.ai/api/v1/skill-icons/abc",
      ownerImage: "https://avatars.githubusercontent.com/u/1",
      latestVersion: "1.0.0",
      displayName: "Suno",
      summary: "Create songs.",
      stats: { downloads: 2 },
    });
    fetchPublisherProfileImageDataUrlMock.mockResolvedValue("data:image/png;base64,ICON");
    fetchImageDataUrlMock.mockResolvedValue("data:image/png;base64,OWNER");

    const handler = (await import("../routes/og/plugin.png")).default;
    await handler({} as never);

    expect(fetchPublisherProfileImageDataUrlMock).toHaveBeenCalledWith(
      "https://clawhub.ai/api/v1/skill-icons/abc",
    );
    expect(fetchImageDataUrlMock).not.toHaveBeenCalled();
    expect(buildPluginOgSvgMock).toHaveBeenCalledWith(
      expect.objectContaining({ avatarDataUrl: "data:image/png;base64,ICON" }),
    );
  });

  it("falls back to the publisher avatar when the plugin has no usable icon", async () => {
    getQueryMock.mockReturnValue({ name: "@openclaw/codex" });
    fetchPluginOgMetaMock.mockResolvedValue({
      name: "@openclaw/codex",
      owner: "openclaw",
      icon: null,
      ownerImage: "https://avatars.githubusercontent.com/u/1",
      latestVersion: "1.0.0",
      displayName: "Codex",
      summary: "OpenClaw Codex harness.",
      stats: { downloads: 1200 },
    });
    fetchImageDataUrlMock.mockResolvedValue("data:image/png;base64,OWNER");

    const handler = (await import("../routes/og/plugin.png")).default;
    await handler({} as never);

    expect(fetchImageDataUrlMock).toHaveBeenCalledWith("https://avatars.githubusercontent.com/u/1");
    expect(buildPluginOgSvgMock).toHaveBeenCalledWith(
      expect.objectContaining({ avatarDataUrl: "data:image/png;base64,OWNER" }),
    );
  });

  it("uses explicit downloads over legacy installs query params", async () => {
    getQueryMock.mockReturnValue({
      name: "@openclaw/codex",
      owner: "openclaw",
      title: "Codex",
      description: "OpenClaw Codex harness.",
      downloads: "0",
      installs: "9.9k",
    });

    const handler = (await import("../routes/og/plugin.png")).default;
    await handler({} as never);

    expect(fetchPluginOgMetaMock).not.toHaveBeenCalled();
    expect(buildPluginOgSvgMock).toHaveBeenCalledWith(
      expect.objectContaining({
        stats: [{ value: "0", label: "Downloads" }],
      }),
    );
  });
});
