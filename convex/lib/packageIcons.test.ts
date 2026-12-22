/* @vitest-environment node */
import { getFunctionName } from "convex/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "./hash";
import {
  bundledPluginIconSourceUrl,
  resolvePackageIcon,
  resolveTemplatePackageIcon,
  withThemeBackgrounds,
} from "./packageIcons";

const png = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  ),
);
const source = {
  sourceRepo: "openclaw/openclaw",
  sourceCommit: "a".repeat(40),
  sourcePath: "extensions/whatsapp",
};
function context(bytes = png) {
  return {
    storage: {
      get: vi.fn(async (_id: string) => new Blob([new Uint8Array(bytes)])),
      store: vi.fn(async (_blob: Blob) => "storage:hosted"),
      delete: vi.fn(),
    },
    runQuery: vi.fn(async () => null),
    runMutation: vi.fn(async (_ref, args) => args),
    runAction: vi.fn(
      async (ref) => getFunctionName(ref) === "skillPresentationImageNode:validateRasterInternal",
    ),
  };
}
async function file(bytes = png, path = "assets/icon.png") {
  return {
    path,
    size: bytes.length,
    sha256: await sha256Hex(bytes),
    storageId: "storage:icon" as never,
    contentType: "application/octet-stream",
  };
}
afterEach(() => vi.unstubAllGlobals());

describe("package icons", () => {
  it("hosts the portable PNG with the correct MIME type", async () => {
    const ctx = context();
    expect(
      await resolvePackageIcon(ctx as never, {
        files: [await file()],
      }),
    ).toBe(`/api/v1/skill-icons/${await sha256Hex(png)}`);
    expect(ctx.storage.store.mock.calls[0]?.[0]).toHaveProperty("type", "image/png");
  });
  it("uses a decodable declared local PNG only as a fallback and never fetches a manifest URL", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const ctx = context();
    const fallback = await file(png, "assets/brand.png");
    const candidates = [
      "https://example.com/logo.png",
      "../logo.png",
      "assets/icon.svg",
      fallback.path,
    ];
    const icon = await resolvePackageIcon(ctx as never, {
      files: [fallback],
      bundleIconPaths: candidates,
      trustedSource: source,
    });
    expect(icon).toBe(`/api/v1/skill-icons/${await sha256Hex(png)}`);
    expect(ctx.storage.get).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
    ctx.storage.get.mockClear();
    await resolvePackageIcon(ctx as never, {
      files: [await file(), fallback],
      bundleIconPaths: candidates,
      dryRun: true,
    });
    expect(ctx.storage.get).toHaveBeenCalledTimes(1);
    const invalid = new Uint8Array([1, 2, 3]);
    expect(
      await resolvePackageIcon(context(invalid) as never, {
        files: [await file(invalid, fallback.path)],
        bundleIconPaths: [fallback.path],
      }),
    ).toBeUndefined();
  });
  it("checks a Template's fixed PNG first and does not fetch or write in a dry run", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const ctx = context();
    const icon = await resolveTemplatePackageIcon(ctx as never, {
      files: [await file()],
      manifest: {
        schemaVersion: 1,
        agent: { id: "example", identity: { avatar: "avatars/unused.svg" } },
      },
      dryRun: true,
    });
    expect(icon).toBe(`/api/v1/skill-icons/${await sha256Hex(png)}`);
    expect(ctx.storage.get).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
    expect(ctx.storage.store).not.toHaveBeenCalled();
  });
  it("leaves unreadable or changed Template artwork generic when there is no avatar", async () => {
    const ctx = context();
    const fixed = await file();
    const missing = { ...ctx, storage: { ...ctx.storage, get: vi.fn(async () => null) } };
    for (const [reader, entry] of [
      [missing, fixed],
      [ctx, { ...fixed, sha256: "0".repeat(64) }],
    ] as const) {
      expect(await resolveTemplatePackageIcon(reader as never, { files: [entry] })).toBeUndefined();
    }
    expect(ctx.storage.store).not.toHaveBeenCalled();
  });
  it("recovers an omitted official asset from the immutable source without writes during dry run", async () => {
    const fetcher = vi.fn(async () => new Response(png));
    vi.stubGlobal("fetch", fetcher);
    const ctx = context();
    const icon = await resolvePackageIcon(ctx as never, {
      files: [],
      trustedSource: source,
      dryRun: true,
    });
    expect(icon).toBe(`/api/v1/skill-icons/${await sha256Hex(png)}`);
    expect(fetcher).toHaveBeenCalledWith(
      `https://raw.githubusercontent.com/openclaw/openclaw/${source.sourceCommit}/extensions/whatsapp/assets/icon.png`,
      expect.objectContaining({ redirect: "error" }),
    );
    expect(ctx.storage.store).not.toHaveBeenCalled();
    expect(ctx.runMutation).not.toHaveBeenCalled();
  });
  it("does not fetch untrusted sources, moving refs, or traversal paths", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    for (const trustedSource of [
      undefined,
      { ...source, sourceRepo: "attacker/openclaw" },
      { ...source, sourceCommit: "main" },
      { ...source, sourcePath: "extensions/../../secrets" },
    ]) {
      expect(bundledPluginIconSourceUrl(trustedSource)).toBeUndefined();
      expect(
        await resolvePackageIcon(context() as never, {
          files: [],
          trustedSource,
        }),
      ).toBeUndefined();
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("ignores nested lookalike paths and rejects tampered upload hashes", async () => {
    expect(
      await resolvePackageIcon(context() as never, {
        files: [await file(png, "nested/assets/icon.png")],
      }),
    ).toBeUndefined();
    await expect(
      resolvePackageIcon(context() as never, {
        files: [{ ...(await file()), sha256: "0".repeat(64) }],
      }),
    ).rejects.toThrow("changed during upload");
  });
  it("keeps fallback behavior for missing, malformed, oversized, or undecodable PNGs", async () => {
    for (const bytes of [new Uint8Array([1, 2, 3]), new Uint8Array(512 * 1024 + 1)]) {
      const ctx = context(bytes);
      expect(
        await resolvePackageIcon(ctx as never, { files: [await file(bytes)] }),
      ).toBeUndefined();
      expect(ctx.storage.store).not.toHaveBeenCalled();
    }
    const ctx = context();
    ctx.runAction.mockResolvedValue(false);
    expect(await resolvePackageIcon(ctx as never, { files: [await file()] })).toBeUndefined();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 404 })),
    );
    expect(
      await resolvePackageIcon(ctx as never, { files: [], trustedSource: source }),
    ).toBeUndefined();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Uint8Array(512 * 1024 + 1))),
    );
    expect(
      await resolvePackageIcon(ctx as never, { files: [], trustedSource: source }),
    ).toBeUndefined();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 503 })),
    );
    await expect(
      resolvePackageIcon(ctx as never, { files: [], trustedSource: source }),
    ).rejects.toThrow("503");
  });
});

describe("theme backgrounds", () => {
  const theme = { id: "chart-room", name: "Chart Room" };
  const manifest = {
    themes: [{ ...theme, backgrounds: { light: "./assets/light.png", dark: "assets/dark.webp" } }],
  };

  it("hosts a valid PNG for its mode and drops a non-image without dropping the theme", async () => {
    const ctx = context();
    ctx.storage.get.mockImplementation(
      async (id: string) =>
        new Blob([id === "storage:dark" ? new TextEncoder().encode("not an image") : png]),
    );
    const notImage = new TextEncoder().encode("not an image");
    const themes = await withThemeBackgrounds(ctx as never, {
      pluginManifest: manifest,
      files: [
        await file(png, "assets/light.png"),
        { ...(await file(notImage, "assets/dark.webp")), storageId: "storage:dark" as never },
      ],
      themes: [theme],
    });
    expect(themes).toEqual([
      { ...theme, backgrounds: { light: `/api/v1/skill-icons/${await sha256Hex(png)}` } },
    ]);
    expect(ctx.storage.store).toHaveBeenCalledTimes(1);
  });

  it("drops oversized, mismatched, undecodable, and undeclared images; dry runs store nothing", async () => {
    const light = await file(png, "assets/light.png");
    for (const files of [
      [{ ...light, size: 512 * 1024 + 1 }],
      [{ ...light, sha256: "0".repeat(64) }],
      [{ ...light, path: "assets/other.png" }],
    ]) {
      const ctx = context();
      expect(
        await withThemeBackgrounds(ctx as never, {
          pluginManifest: manifest,
          files,
          themes: [theme],
        }),
      ).toEqual([theme]);
    }
    const undecodable = context();
    undecodable.runAction.mockResolvedValue(false);
    expect(
      await withThemeBackgrounds(undecodable as never, {
        pluginManifest: manifest,
        files: [light],
        themes: [theme],
      }),
    ).toEqual([theme]);
    const dryRun = context();
    expect(
      (
        await withThemeBackgrounds(dryRun as never, {
          pluginManifest: manifest,
          files: [light],
          themes: [theme],
          dryRun: true,
        })
      )?.[0]?.backgrounds?.light,
    ).toBe(`/api/v1/skill-icons/${await sha256Hex(png)}`);
    expect(dryRun.storage.store).not.toHaveBeenCalled();
  });
});
