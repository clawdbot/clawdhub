import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchOfficialShortlinkTarget } from "./publicPluginBrowse";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    query = query;
  },
}));
vi.mock("./runtimeEnv", () => ({ getRequiredRuntimeEnv: () => "https://example.invalid" }));

const missing = new Error(
  "Could not find public function for 'publicPluginDiscovery:resolveOfficialShortlinkPage'.",
);
describe("official shortlink rollout compatibility", () => {
  beforeEach(() => query.mockReset());
  it("reports no official target when an older deployment lacks the query", async () => {
    query.mockRejectedValueOnce(missing);
    await expect(fetchOfficialShortlinkTarget("deep-research")).resolves.toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  });
  it("fails closed if the backend cannot enforce plugin-only routing yet", async () => {
    query.mockRejectedValueOnce(
      new Error(
        "ArgumentValidationError: Object contains extra field `pluginsOnly` that is not in the validator.",
      ),
    );
    await expect(fetchOfficialShortlinkTarget("tool", undefined, true)).resolves.toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  });
  it("does not send users to a different publisher on a failed lookup", async () => {
    query.mockRejectedValueOnce(new Error("unavailable"));
    await expect(fetchOfficialShortlinkTarget("meta")).rejects.toThrow("unavailable");
  });
  it("does not downgrade an already-started lookup", async () => {
    query
      .mockResolvedValueOnce({ target: null, nextCursor: "next" })
      .mockRejectedValueOnce(missing);
    await expect(fetchOfficialShortlinkTarget("meta")).rejects.toThrow(missing.message);
  });
});
