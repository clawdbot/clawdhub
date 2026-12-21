import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchPublisherPluginRoute,
  fetchOfficialShortlinkTarget,
  fetchOfficialSkillShortcut,
} from "./publicPluginBrowse";

const { query, consistentQuery } = vi.hoisted(() => ({ query: vi.fn(), consistentQuery: vi.fn() }));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    query = query;
    consistentQuery = consistentQuery;
  },
}));
vi.mock("./runtimeEnv", () => ({ getRequiredRuntimeEnv: () => "https://example.invalid" }));

describe("strict official skill shortcut", () => {
  const target = { kind: "skill", slug: "new-name", ownerHandle: "partner" };
  const match = { ...target, skillId: "one" };
  const sourceCalls = () => consistentQuery.mock.calls.map(([, args]) => args);
  beforeEach(() => {
    consistentQuery.mockReset();
    query.mockReset();
  });
  it("scans past community-only pages and returns a unique exact match without reading aliases", async () => {
    consistentQuery
      .mockResolvedValueOnce({ matches: [], nextCursor: "more" })
      .mockResolvedValueOnce({ matches: [match], nextCursor: null });
    await expect(fetchOfficialSkillShortcut("new-name")).resolves.toEqual(match);
    expect(sourceCalls()).toEqual([
      { slug: "new-name", source: "exact", cursor: null },
      { slug: "new-name", source: "exact", cursor: "more" },
    ]);
  });
  it("rejects two official exact rows across pages without falling through to aliases", async () => {
    consistentQuery
      .mockResolvedValueOnce({ matches: [match], nextCursor: "more" })
      .mockResolvedValueOnce({ matches: [{ ...match, skillId: "two" }], nextCursor: null });
    await expect(fetchOfficialSkillShortcut("new-name")).resolves.toBeNull();
    expect(sourceCalls().map((args) => args.source)).toEqual(["exact", "exact"]);
  });
  it("resolves old aliases to a single official skill ID only after all exact pages miss", async () => {
    consistentQuery
      .mockResolvedValueOnce({ matches: [], nextCursor: "tail" })
      .mockResolvedValueOnce({ matches: [], nextCursor: null })
      .mockResolvedValueOnce({ matches: [match], nextCursor: "more" })
      .mockResolvedValueOnce({ matches: [match], nextCursor: null });
    await expect(fetchOfficialSkillShortcut("old-name")).resolves.toEqual(match);
    expect(sourceCalls().map((args) => args.source)).toEqual(["exact", "exact", "alias", "alias"]);
  });
  it("rejects an ambiguous historical alias", async () => {
    consistentQuery
      .mockResolvedValueOnce({ matches: [], nextCursor: null })
      .mockResolvedValueOnce({ matches: [match], nextCursor: "more" })
      .mockResolvedValueOnce({ matches: [{ ...match, skillId: "two" }], nextCursor: null });
    await expect(fetchOfficialSkillShortcut("old-name")).resolves.toBeNull();
  });
  it("fails closed when the strict lookup is not deployed, without falling back to legacy reads", async () => {
    consistentQuery.mockRejectedValueOnce(
      new Error(
        "Could not find public function for 'publicPluginDiscovery:listOfficialSkillShortcutMatches'.",
      ),
    );
    await expect(fetchOfficialSkillShortcut("missing")).resolves.toBeNull();
    expect(query).not.toHaveBeenCalled();
  });
  it("propagates backend errors", async () => {
    consistentQuery.mockRejectedValueOnce(new Error("unavailable"));
    await expect(fetchOfficialSkillShortcut("missing")).rejects.toThrow("unavailable");
  });
});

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

describe("publisher URL rollout compatibility", () => {
  beforeEach(() => query.mockReset());
  it.each([
    "[Request ID: 0123456789abcdef] Server Error",
    "Could not find public function for 'publicPluginDiscovery:resolvePublisherPluginRoute'.",
  ])("retains package lookup without an ID redirect on a previous backend: %s", async (message) => {
    query.mockRejectedValueOnce(new Error(message));
    await expect(fetchPublisherPluginRoute("openclaw", "codex")).resolves.toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  });
  it("does not swallow an aborted navigation", async () => {
    const controller = new AbortController();
    query.mockImplementationOnce(async () => {
      controller.abort();
      throw new Error("[Request ID: 0123456789abcdef] Server Error");
    });
    await expect(
      fetchPublisherPluginRoute("maker", "demo", controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
  it("propagates other errors", async () => {
    query.mockRejectedValueOnce(new Error("network unavailable"));
    await expect(fetchPublisherPluginRoute("maker", "demo")).rejects.toThrow("network unavailable");
  });
});
