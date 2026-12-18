/* @vitest-environment node */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchPackageDetail } from "./packageApi";

const { getRequestHeaders } = vi.hoisted(() => ({ getRequestHeaders: vi.fn<() => Headers>() }));
vi.mock("@tanstack/react-start/server", () => ({ getRequestHeaders }));
vi.mock("nitro/app", () => ({ serverFetch: (url: string, init: RequestInit) => fetch(url, init) }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Template website view transport", () => {
  it("keeps shortcut inventory anonymous even on a credentialed SSR request", async () => {
    vi.stubEnv("VITE_CONVEX_SITE_URL", "https://registry.example");
    getRequestHeaders.mockReturnValue(
      new Headers({ cookie: "session=example", authorization: "Bearer example" }),
    );
    const transport = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 404 }));
    await fetchPackageDetail("@openclaw/sdr", "template-inventory", "anonymous");
    const [url, init] = transport.mock.calls[0]!;
    if (typeof url !== "string") throw new Error("Expected an SSR package URL string");
    expect(new URL(url).searchParams.get("view")).toBe("template-inventory");
    expect(init?.credentials).toBe("omit");
    const headers = new Headers(init?.headers);
    expect(headers.has("authorization") || headers.has("cookie")).toBe(false);
  });

  it.each([
    { cookie: undefined, view: "template-inventory" },
    { cookie: "session=example", view: "template-detail" },
  ])("uses $view for SSR without a privilege-changing second read", async ({ cookie, view }) => {
    vi.stubEnv("VITE_CONVEX_SITE_URL", "https://registry.example");
    getRequestHeaders.mockReturnValue(new Headers(cookie ? { cookie } : {}));
    const transport = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 403 }));
    await expect(fetchPackageDetail("template", "template-inventory")).rejects.toMatchObject({
      status: 403,
    });
    expect(transport).toHaveBeenCalledTimes(1);
    const url = transport.mock.calls[0]?.[0];
    if (typeof url !== "string") throw new Error("Expected an SSR package URL string");
    expect(new URL(url).searchParams.get("view")).toBe(view);
  });
});
