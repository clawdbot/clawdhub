import { beforeEach, expect, it, vi } from "vitest";
import { Route as PublisherRoute } from "../$owner/templates/$slug";
import { GenericNotFoundPage } from "../../components/GenericNotFoundPage";
import { Route } from "./$slug";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  fetchPackageDetail: vi.fn(),
  fetchPackageFile: vi.fn(),
  fetchPackageVersion: vi.fn(),
}));
vi.mock("../../convex/client", () => ({ convexHttp: { query: mocks.query } }));
vi.mock("../../lib/packageApi", async (orig) => ({
  ...(await orig<typeof import("../../lib/packageApi")>()),
  fetchPackageDetail: mocks.fetchPackageDetail,
  fetchPackageFile: mocks.fetchPackageFile,
  fetchPackageVersion: mocks.fetchPackageVersion,
}));

const target = { name: "@openclaw/sdr", version: "1.0.0" };
const pkg = {
  name: target.name,
  family: "template",
  channel: "official",
  isOfficial: true,
  latestVersion: target.version,
  displayName: "SDR",
  scanStatus: "clean",
};
const response = {
  package: pkg,
  owner: { handle: "openclaw" },
  templateRelease: { version: target.version, contents: "# SDR", llmAnalysis: null },
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.query.mockResolvedValue(target);
  mocks.fetchPackageDetail.mockResolvedValue(response);
});
function load(slug = "sdr") {
  const loader = Route.options.loader;
  if (typeof loader !== "function") throw new Error("Missing loader");
  return loader({ params: { slug } } as Parameters<typeof loader>[0]);
}
it("loads the public publisher detail in place with the same canonical head", async () => {
  const data = await load();
  expect(data).toMatchObject({ detail: { package: pkg }, contents: "# SDR" });
  expect(mocks.fetchPackageDetail.mock.calls).toEqual([
    [target.name, "template-inventory", "anonymous"],
  ]);
  const head = Route.options.head!;
  const result = await head({ loaderData: data } as Parameters<typeof head>[0]);
  const canonicalHead = PublisherRoute.options.head!;
  expect(result).toEqual(
    await canonicalHead({ loaderData: data } as Parameters<typeof canonicalHead>[0]),
  );
  expect(result?.links).toContainEqual({
    rel: "canonical",
    href: "https://clawhub.ai/openclaw/templates/sdr",
  });
});
it("returns a plain 404 without a submission or listing fallback", async () => {
  mocks.query.mockResolvedValue(null);
  await expect(load()).rejects.toMatchObject({ isNotFound: true });
  expect(Route.options.notFoundComponent).toBe(GenericNotFoundPage);
  expect(mocks.fetchPackageDetail).not.toHaveBeenCalled();
});
it.each([
  null,
  { ...pkg, name: "sdr" },
  { ...pkg, family: "code-plugin" },
  { ...pkg, channel: "private" },
  { ...pkg, latestVersion: "2.0.0" },
])(
  "rejects a missing or changed exact public target without reading any preview: %j",
  async (candidate) => {
    mocks.fetchPackageDetail.mockResolvedValue({ ...response, package: candidate });
    await expect(load()).rejects.toMatchObject({ isNotFound: true });
    expect(mocks.fetchPackageDetail).toHaveBeenCalledTimes(1);
    expect(mocks.fetchPackageFile).not.toHaveBeenCalled();
    expect(mocks.fetchPackageVersion).not.toHaveBeenCalled();
  },
);
