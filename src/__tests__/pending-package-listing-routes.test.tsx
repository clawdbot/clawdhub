import {
  type AnyRoute,
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRequestHandler, defaultRenderHandler } from "@tanstack/react-router/ssr/server";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GenericNotFoundPage } from "../components/GenericNotFoundPage";
import { PackageApiError } from "../lib/packageApi";
import { routeTree } from "../routeTree.gen";
import { expectHeaderInstall } from "./helpers/headerInstall";

const mocks = vi.hoisted(() => ({
  auth: { isLoading: false, isAuthenticated: true },
  revision: 0,
  subscriptions: new Set<() => void>(),
  signIn: vi.fn(),
  pending: vi.fn(),
  detail: vi.fn(),
  shortcut: vi.fn(),
  publisherRoute: vi.fn(),
  skillShortcut: vi.fn(),
  skillDetail: vi.fn(),
  file: vi.fn(),
  version: vi.fn(),
}));
vi.mock("@convex-dev/auth/react", () => ({ useAuthActions: () => ({ signIn: mocks.signIn }) }));
vi.mock("../lib/useAuthStatus", () => ({ useAuthStatus: () => mocks.auth }));
vi.mock("convex/react", async (importOriginal) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await importOriginal<typeof import("convex/react")>()),
    useConvexAuth: () => mocks.auth,
    useQuery: () => undefined,
    useQueries: (queries: Record<string, { query: FunctionReference<"query">; args: unknown }>) => {
      useSyncExternalStore(
        (listener) => {
          mocks.subscriptions.add(listener);
          return () => {
            mocks.subscriptions.delete(listener);
          };
        },
        () => mocks.revision,
        () => 0,
      );
      return Object.fromEntries(
        Object.entries(queries).map(([key, { query, args }]) => [
          key,
          getFunctionName(query) === "packages:getPendingListingForViewer"
            ? mocks.pending(args)
            : undefined,
        ]),
      );
    },
    useConvex: () => null,
    useMutation: () => vi.fn(),
    useAction: () => vi.fn(),
  };
});
vi.mock("../lib/publicPluginBrowse", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/publicPluginBrowse")>()),
  fetchOfficialShortlinkTarget: mocks.shortcut,
  fetchPublisherPluginRoute: mocks.publisherRoute,
  fetchOfficialSkillShortcut: mocks.skillShortcut,
}));
vi.mock("../lib/skillPage", () => ({ fetchSkillPageData: mocks.skillDetail }));
vi.mock("../lib/packageApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/packageApi")>()),
  fetchPackageDetail: mocks.detail,
  fetchPackageFile: mocks.file,
  fetchPackageVersion: mocks.version,
}));

const auditEmailCopy = "We’ll email you the result when the audit is complete.";
const pending = {
  isAuditEmailRecipient: true,
  name: "@maker/brief",
  displayName: "Private brief",
  summary: "A private summary",
  owner: { handle: "maker", displayName: "Maker Studio", image: null },
  version: "1.2.0",
};

type Kind = "plugin" | "template" | "skill";
function makeRouter(kind: Kind, isServer = false, suffix = "") {
  const root = createRootRoute({ notFoundComponent: GenericNotFoundPage });
  // Use production branches (including the competing legacy skill aliases), without app-shell auth.
  const paths =
    kind === "plugin"
      ? [
          "/$owner/plugins/$slug",
          "/plugins/$name",
          "/plugins/$scope/$name",
          "/packages/$name",
          "/packages/$scope/$name",
          "/$owner/$slug",
        ]
      : kind === "skill"
        ? ["/skills/$slug", "/$owner/$slug"]
        : ["/$owner/templates/$slug"];
  const branches = (Object.values(routeTree.children ?? {}) as AnyRoute[])
    .filter((route) => "path" in route.options && paths.includes(route.options.path))
    .map((route) => route.update({ getParentRoute: () => root } as never));
  return createRouter({
    isServer,
    routeTree: root.addChildren(branches),
    history: createMemoryHistory({ initialEntries: ["/maker/" + kind + "s/brief" + suffix] }),
    defaultPendingMinMs: 0,
  });
}

async function listingRouter(kind: Kind) {
  const router = makeRouter(kind);
  await router.load();
  return router;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  Object.assign(mocks.auth, { isLoading: false, isAuthenticated: true });
  mocks.detail.mockResolvedValue({ package: null, owner: null });
  mocks.publisherRoute.mockResolvedValue(null);
  mocks.file.mockResolvedValue(null);
  mocks.version.mockResolvedValue(null);
  mocks.pending.mockReturnValue(pending);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function requestListing(kind: Kind, path: string) {
  return createRequestHandler({
    request: new Request(new URL(path, "http://localhost")),
    createRouter: () => makeRouter(kind, true),
  })(defaultRenderHandler);
}

it.each([
  ["/plugins/@acme/meta/security/endor?version=1", "/acme/plugins/meta/security-audit?version=1"],
  [
    "/packages/@acme/meta/security/endor?version=1",
    "/plugins/%40acme%2Fmeta/security-audit?version=1",
  ],
  ["/packages/meta?view=detail", "/openclaw/plugins/meta-provider?view=detail"],
  [
    "/packages/meta/security/endor?version=1",
    "/openclaw/plugins/meta-provider/security-audit?version=1",
  ],
  ["/packages/special/security-audit", "/partner/skills/special/security-audit"],
  ["/packages/%40acme%2Fmeta/security-audit", "/acme/plugins/meta/security-audit"],
  [
    "/plugins/parallel/security-audit?version=1.2.3%2Bbuild",
    "/openclaw/plugins/parallel-plugin/security-audit?version=1.2.3%2Bbuild",
  ],
  [
    "/plugins/meta/security/virustotal?version=1.2.3%2Bbuild",
    "/openclaw/plugins/meta-provider/security-audit?version=1.2.3%2Bbuild",
  ],

  [
    "/plugins/%40acme%2Fmeta/security-audit?version=1.0.0",
    "/acme/plugins/meta/security-audit?version=1.0.0",
  ],
])("redirects %s without loading fallback package details", async (path, expected) => {
  mocks.shortcut.mockImplementation((slug: string) =>
    slug === "special"
      ? { kind: "skill", slug, ownerHandle: "partner" }
      : {
          kind: "plugin",
          name: slug === "meta" ? "@openclaw/meta-provider" : "@openclaw/parallel-plugin",
          ownerHandle: "openclaw",
        },
  );
  const response = await requestListing("plugin", path);
  expect(response.headers.get("location")).toBe(expected);
  expect(mocks.shortcut).toHaveBeenCalledTimes(path.includes("acme") ? 0 : 1);
  expect(mocks.detail).not.toHaveBeenCalled();
});

const communityRoute = {
  name: "@maker/brief-plugin",
  ownerHandle: "maker",
  routeId: "brief",
  officialId: null,
};
function mockPublisherPlugin(name = communityRoute.name) {
  mocks.detail.mockResolvedValue({
    package: {
      name,
      runtimeId: "brief",
      family: "code-plugin",
      channel: "community",
      latestVersion: "1.0.0",
      displayName: "Public Brief",
      tags: {},
      createdAt: 1,
      updatedAt: 2,
    },
    owner: { handle: "maker" },
  });
}

it.each([
  [communityRoute, "/maker/plugins/brief"],
  [{ ...communityRoute, routeId: null, officialId: "brief" }, "/plugins/brief"],
] as const)(
  "permanently redirects an old package link to its verified route %o",
  async (target, path) => {
    mocks.publisherRoute.mockResolvedValue(target);
    const response = await requestListing(
      "plugin",
      "/maker/plugins/brief-plugin?version=1.0.0%2Bbuild&ref=docs",
    );
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe(path + "?version=1.0.0%2Bbuild&ref=docs");
    expect(mocks.detail).not.toHaveBeenCalled();
  },
);

it.each(["@maker/brief-plugin", "brief-plugin"])(
  "serves an ID via the exact package %s, not the ID as a package",
  async (name) => {
    mocks.publisherRoute.mockResolvedValue({ ...communityRoute, name });
    mockPublisherPlugin(name);
    const response = await requestListing("plugin", "/maker/plugins/brief");
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    if (name.startsWith("@")) expect(mocks.detail).toHaveBeenCalledWith(name);
    else expect(mocks.detail).toHaveBeenCalledWith(name, "stored-package");
    expect(mocks.version).toHaveBeenCalledWith(name, "1.0.0");
    expect(await response.text()).toContain("Public Brief");
  },
);

it("rejects a different distribution if the selected owner mapping changed", async () => {
  mocks.publisherRoute.mockResolvedValue(communityRoute);
  mockPublisherPlugin("@other/brief");
  expect((await requestListing("plugin", "/maker/plugins/brief")).status).toBe(404);
});

it("keeps an ambiguous ID on its package URL", async () => {
  mocks.publisherRoute.mockResolvedValue({ ...communityRoute, routeId: null });
  mockPublisherPlugin();
  const response = await requestListing("plugin", "/maker/plugins/brief-plugin");
  expect(response.status).toBe(200);
  expect(response.headers.get("location")).toBeNull();
});

it("uses the exact stored distribution even when an ambiguous bare ID has no shortcut", async () => {
  mocks.publisherRoute.mockResolvedValue({
    ...communityRoute,
    name: "brief-plugin",
    routeId: null,
  });
  mockPublisherPlugin("brief-plugin");
  const response = await requestListing("plugin", "/maker/plugins/brief-plugin");
  expect(response.status).toBe(200);
  expect(response.headers.get("location")).toBeNull();
  expect(mocks.detail.mock.calls).toEqual([["brief-plugin", "stored-package"]]);
  expect(mocks.version).toHaveBeenCalledWith("brief-plugin", "1.0.0");
});

it("takes an ID audit to the original distribution without losing its version", async () => {
  mocks.publisherRoute.mockResolvedValue(communityRoute);
  const response = await requestListing(
    "plugin",
    "/maker/plugins/brief/security-audit?version=1.0.0%2Bpre&ref=docs",
  );
  expect(response.status).toBe(307);
  expect(response.headers.get("location")).toBe(
    "/maker/plugins/brief-plugin/security-audit?version=1.0.0%2Bpre&ref=docs",
  );
});

it("checks pending updates by package slug after a publisher ID redirect", async () => {
  mocks.publisherRoute.mockResolvedValue(communityRoute);
  mockPublisherPlugin();
  mocks.pending.mockReturnValue({ ...pending, name: communityRoute.name });
  render(<RouterProvider router={await listingRouter("plugin")} />);
  expect(await screen.findByText("Version 1.2.0 is under review")).toBeTruthy();
  expect(mocks.pending).toHaveBeenCalledWith({
    owner: "maker",
    slug: "brief-plugin",
    routeKind: "plugin",
  });
});

it("keeps the client-only published update notice after an official redirect", async () => {
  mocks.shortcut.mockResolvedValue({
    kind: "plugin",
    name: communityRoute.name,
    ownerHandle: "maker",
  });
  mocks.detail.mockResolvedValue({
    package: {
      name: communityRoute.name,
      family: "code-plugin",
      runtimeId: "brief",
      isOfficial: true,
      channel: "official",
      latestVersion: "1.0.0",
      displayName: "Public Brief",
      tags: {},
      createdAt: 1,
      updatedAt: 2,
    },
    owner: { handle: "maker" },
  });
  mocks.pending.mockReturnValue({ ...pending, name: communityRoute.name });
  const router = makeRouter("plugin");
  router.history.replace("/plugins/brief");
  await router.load();
  render(<RouterProvider router={router} />);
  expect(await screen.findByText("Version 1.2.0 is under review")).toBeTruthy();
  expect(mocks.pending).toHaveBeenCalledWith({
    owner: "maker",
    slug: "brief-plugin",
    routeKind: "plugin",
  });
  expect(screen.queryByText(pending.summary)).toBeNull();
});

it("renders the selected official plugin in place and reads releases by stored name", async () => {
  mocks.shortcut.mockResolvedValue({
    kind: "plugin",
    name: "@openclaw/meta-provider",
    ownerHandle: "openclaw",
  });
  mocks.detail.mockResolvedValue({
    package: {
      name: "@openclaw/meta-provider",
      family: "code-plugin",
      runtimeId: "meta",
      isOfficial: true,
      channel: "official",
      latestVersion: "1.0.0",
      displayName: "Official Meta",
      tags: {},
      createdAt: 1,
      updatedAt: 2,
    },
    owner: { handle: "openclaw" },
  });
  const response = await requestListing("plugin", "/plugins/meta?ref=docs");
  expect(response.status).toBe(200);
  expect(response.headers.get("location")).toBeNull();
  expect(await response.text()).toContain("Official Meta");
  expect(mocks.detail).toHaveBeenCalledWith("@openclaw/meta-provider");
  expect(mocks.version).toHaveBeenCalledWith("@openclaw/meta-provider", "1.0.0");
  expect(mocks.pending).not.toHaveBeenCalled();
});

it.each([
  { family: "skill" },
  { name: "@other/shadow" },
  { runtimeId: "different-id" },
  { isOfficial: false },
  { channel: "private" },
  { barePluginIdAvailable: false },
])("fails closed if the selected plugin has changed: %o", async (changed) => {
  mocks.shortcut.mockResolvedValue({
    kind: "plugin",
    name: "obsidian-tools",
    ownerHandle: "maker",
  });
  mocks.detail.mockResolvedValue({
    package: {
      name: "obsidian-tools",
      family: "code-plugin",
      runtimeId: "obsidian",
      isOfficial: true,
      channel: "official",
      ...changed,
    },
    owner: { handle: "maker" },
  });
  const response = await requestListing("plugin", "/plugins/obsidian");
  expect(response.status).toBe(404);
  expect(response.headers.get("location")).toBeNull();
  expect(mocks.detail).toHaveBeenCalledWith("obsidian");
  expect(mocks.version).not.toHaveBeenCalled();
  expect(mocks.file).not.toHaveBeenCalled();
});

it("renders an official skill alias using its owner and current slug", async () => {
  mocks.skillShortcut.mockResolvedValue({
    kind: "skill",
    ownerHandle: "maker",
    slug: "brief",
    skillId: "skill-1",
  });
  mocks.skillDetail.mockResolvedValue({
    owner: "maker",
    displayName: "Official brief",
    initialData: {
      lookupOwnerHandle: "maker",
      result: {
        skill: {
          _id: "skill-1",
          slug: "brief",
          displayName: "Official brief",
          tags: {},
          stats: { downloads: 1, stars: 0 },
          updatedAt: 1,
        },
        owner: { handle: "maker" },
        resolvedSlug: "brief",
      },
    },
  });
  const response = await requestListing("skill", "/skills/old-brief?ref=docs");
  expect(response.status).toBe(200);
  expect(response.headers.get("location")).toBeNull();
  expect(await response.text()).toContain("Official brief");
  expect(mocks.skillDetail).toHaveBeenCalledWith("brief", "maker");
  expect(mocks.shortcut).not.toHaveBeenCalled();
});

it("does not render another skill that reclaimed the resolved owner and slug", async () => {
  mocks.skillShortcut.mockResolvedValue({
    kind: "skill",
    ownerHandle: "maker",
    slug: "brief",
    skillId: "previous",
  });
  mocks.skillDetail.mockResolvedValue({
    initialData: {
      result: { skill: { _id: "replacement", slug: "brief" }, owner: { handle: "maker" } },
    },
  });
  expect((await requestListing("skill", "/skills/brief")).status).toBe(404);
});

it("returns a plain 404 for a skill shortcut miss without consulting another registry", async () => {
  mocks.skillShortcut.mockResolvedValue(null);
  const response = await requestListing("skill", "/skills/community-only");
  expect(response.status).toBe(404);
  expect(response.headers.get("location")).toBeNull();
  expect(mocks.shortcut).not.toHaveBeenCalled();
  expect(mocks.skillDetail).not.toHaveBeenCalled();
});

it("does not redirect a missing plugin to a same-name skill", async () => {
  mocks.shortcut.mockResolvedValue({ kind: "skill", slug: "special", ownerHandle: "partner" });
  const response = await requestListing("plugin", "/plugins/special/security-audit?version=1.0.0");
  expect(response.status).toBe(404);
  expect(response.headers.get("location")).toBeNull();
});

it.each([
  "/plugins/deep-research",
  "/plugins/deep-research/security-audit?version=1.0.0",
  "/plugins/deep-research/security/virustotal",
  "/packages/deep-research",
  "/packages/deep-research/security-audit?version=1.0.0",
  "/packages/deep-research/security/virustotal",
])("returns HTTP 404 for %s without consulting community package loaders", async (path) => {
  mocks.shortcut.mockResolvedValue(null);
  mocks.detail.mockResolvedValue({
    package: { name: "deep-research", displayName: "Community research", latestVersion: "1.0.0" },
    owner: { handle: "community" },
  });
  const response = await requestListing("plugin", path);
  expect(response.status).toBe(404);
  expect(response.headers.get("location")).toBeNull();
  expect(mocks.shortcut).toHaveBeenCalledWith(
    "deep-research",
    expect.any(AbortSignal),
    path.startsWith("/plugins/"),
  );
  expect(mocks.detail).not.toHaveBeenCalled();
  expect(mocks.version).not.toHaveBeenCalled();
});

it("renders an explicitly addressed public skill-family package without a private plugin preview", async () => {
  mocks.detail.mockImplementation(async (name: string) =>
    name === "brief"
      ? {
          package: {
            name: "brief",
            displayName: "Published skill",
            summary: "Organize the daily brief.",
            family: "skill",
            latestVersion: "0.9.0",
            tags: {},
            createdAt: 1,
            updatedAt: 2,
          },
          owner: pending.owner,
        }
      : { package: null, owner: null },
  );
  mocks.pending.mockReturnValue({ ...pending, name: "brief" });
  const response = await requestListing("plugin", "/maker/plugins/brief");
  expect(response.status).toBe(200);
  const page = new DOMParser().parseFromString(await response.text(), "text/html");
  expect(page.querySelector("pre code")?.textContent).toBe("openclaw skills install @maker/brief");
  render(<RouterProvider router={await listingRouter("plugin")} />);
  expect(await screen.findByRole("heading", { name: "Published skill" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy skill install command" })).toBeTruthy();
  expect(screen.queryByText(/is under review/)).toBeNull();
  expect(screen.queryByText(/email you the result/)).toBeNull();
  expect(mocks.pending).not.toHaveBeenCalled();
});

// A missing @maker/brief falls back to the bare name, which other publishers' skills can share.
function rejectBareSlug(error: PackageApiError) {
  mocks.detail.mockImplementation(async (name: string) => {
    if (name === "brief") throw error;
    return { package: null, owner: null };
  });
}
const ambiguousSkillSlug = new PackageApiError(
  JSON.stringify({
    code: "AMBIGUOUS_SKILL_SLUG",
    message: 'Found multiple skills with the slug "brief"; specify which one you want to install:',
    slug: "brief",
    matches: [
      { ownerHandle: "other", slug: "brief", ref: "@other/brief", url: "/other/skills/brief" },
    ],
  }),
  { status: 409 },
);

it("reports a missing plugin when its bare slug matches several publishers' skills", async () => {
  rejectBareSlug(ambiguousSkillSlug);
  const response = await requestListing("plugin", "/maker/plugins/brief");
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain("Could not load this plugin");
  expect(mocks.detail.mock.calls.map(([name]) => name)).toEqual(["@maker/brief", "brief"]);
});

it("shows the unavailable audit when the plugin's bare slug matches several publishers' skills", async () => {
  rejectBareSlug(ambiguousSkillSlug);
  const response = await requestListing("plugin", "/maker/plugins/brief/security-audit");
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain("Security audit is unavailable for this plugin.");
  expect(html).not.toContain("Could not load this plugin");
});

it("keeps other registry failures on the bare slug as load errors", async () => {
  rejectBareSlug(new PackageApiError("Service unavailable", { status: 503 }));
  const response = await requestListing("plugin", "/maker/plugins/brief");
  expect(response.status).toBe(500);
  expect(await response.text()).toContain("Could not load this plugin");
});

it("redirects a publisher-qualified Template link to its published Template page", async () => {
  mocks.detail.mockImplementation(async (name: string) =>
    name === "brief"
      ? {
          package: {
            name: "brief",
            displayName: "Published Template",
            summary: "Public daily brief",
            family: "template",
            latestVersion: "0.9.0",
            tags: {},
            createdAt: 1,
            updatedAt: 2,
          },
          owner: pending.owner,
        }
      : { package: null, owner: null },
  );
  const response = await requestListing("plugin", "/maker/plugins/brief");
  expect(response.headers.get("location")).toBe("/maker/templates/brief");
  const published = await requestListing("template", "/maker/templates/brief");
  expect(published.status).toBe(200);
  expect(await published.text()).toContain("Published Template");
  expect(mocks.pending).not.toHaveBeenCalled();
});

it.each(["deep-research", "@maker/deep-research"])(
  "loads the historical audit by stored name for %s",
  async (lookup) => {
    mocks.detail.mockImplementation(async (name: string) =>
      name === lookup || name === "@openclaw/deep-research"
        ? {
            package: {
              name: name === lookup ? "deep-research" : name,
              family: "code-plugin",
              displayName: "Research",
              latestVersion: "2.0.0",
            },
            owner: { handle: name === lookup ? "maker" : "openclaw" },
          }
        : { package: null, owner: null },
    );
    mocks.version.mockResolvedValue({ version: { version: "1.0.0", files: [] } });
    const response = await requestListing(
      "plugin",
      "/maker/plugins/deep-research/security-audit?version=1.0.0",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(await response.text()).toContain("Research");
    expect(mocks.version).toHaveBeenCalledWith("deep-research", "1.0.0");
    expect(mocks.detail).not.toHaveBeenCalledWith("@openclaw/deep-research");
    expect(mocks.shortcut).not.toHaveBeenCalled();
  },
);

it("offers sign-in only on a signed-out Template submission link and returns to the clean listing", async () => {
  mocks.auth.isAuthenticated = false;
  mocks.signIn.mockResolvedValue({ signingIn: true });
  const router = makeRouter("template", false, "?view=submission&redirectTo=/dashboard#ignored");
  await router.load();
  render(<RouterProvider router={router} />);
  const signIn = await screen.findByRole("button", { name: "Sign in with GitHub" });
  expect(screen.queryByText(pending.displayName)).toBeNull();
  expect(mocks.pending).not.toHaveBeenCalled();
  fireEvent.click(signIn);
  expect(mocks.signIn).toHaveBeenCalledWith("github", { redirectTo: "/maker/templates/brief" });
});

it.each([true, false])(
  "leaves submission access to the existing private lookup (authorized: %s)",
  async (authorized) => {
    mocks.pending.mockReturnValue(authorized ? pending : null);
    const router = makeRouter("template", false, "?view=submission");
    await router.load();
    render(<RouterProvider router={router} />);
    expect(
      await screen.findByRole("heading", {
        name: authorized ? pending.displayName : "We couldn't find that page.",
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in with GitHub" })).toBeNull();
  },
);

describe.each(["plugin", "template"] as const)("canonical pending %s listing", (kind) => {
  const missing = kind === "plugin" ? "Plugin not found" : "We couldn't find that page.";

  it("never displays the private preview on an unknown subpage", async () => {
    const router = makeRouter(kind, false, "/unknown");
    await router.load();
    render(<RouterProvider router={router} />);
    expect(await screen.findByRole("heading", { name: missing })).toBeTruthy();
    expect(mocks.pending).not.toHaveBeenCalled();
  });

  it("keeps a rate-limited registry on its normal error path without trying a private preview", async () => {
    mocks.detail.mockRejectedValue(new PackageApiError("Too many requests", { status: 429 }));
    render(<RouterProvider router={await listingRouter(kind)} />);
    const title =
      kind === "plugin"
        ? "Plugin details are temporarily unavailable"
        : "Could not load this Template";
    expect(await screen.findByRole("heading", { name: title })).toBeTruthy();
    expect(mocks.pending).not.toHaveBeenCalled();
  });

  it("sends a no-JS HTTP 404 without a permanent loader or private preview", async () => {
    const response = await requestListing(kind, "/maker/" + kind + "s/brief");
    expect(response.status).toBe(404);
    const html = await response.text();
    // DOMParser parses noscript children as markup (scripting disabled), not inert text.
    const document = new DOMParser().parseFromString("<body>" + html + "</body>", "text/html");
    const noScript = document.querySelector("noscript");
    expect(noScript?.querySelector("h1, h2, h3")?.textContent).toBe(missing);
    expect(document.querySelector('[aria-busy="true"], [role="status"]')).toBeNull();
    // A scripting-enabled browser must not paint that missing state before auth resolves.
    noScript?.remove();
    expect(document.querySelector("h1, h2, h3")).toBeNull();
    expect(html).not.toMatch(/Private brief|private summary|1\.2\.0|is under review/);
    expect(mocks.pending).not.toHaveBeenCalled();
  });

  it.each(["signed out", "no permission"])(
    "preserves the existing missing page when %s",
    async (viewer) => {
      mocks.auth.isAuthenticated = viewer === "no permission";
      mocks.pending.mockReturnValue(null);
      render(<RouterProvider router={await listingRouter(kind)} />);
      expect(await screen.findByRole("heading", { name: missing })).toBeTruthy();
      expect(screen.queryByText(/under review/)).toBeNull();
      if (viewer === "signed out") expect(mocks.pending).not.toHaveBeenCalled();
    },
  );

  it.each(["authentication", "private lookup"])(
    "does not report missing while resolving %s",
    async (loading) => {
      mocks.auth.isLoading = loading === "authentication";
      mocks.pending.mockReturnValue(undefined);
      render(<RouterProvider router={await listingRouter(kind)} />);
      expect(screen.queryByRole("heading", { name: missing })).toBeNull();
      expect(screen.getByRole("status")).toBeTruthy();
      if (loading === "authentication") expect(mocks.pending).not.toHaveBeenCalled();
    },
  );

  it.each(["submitter", "inspecting staff", "visitor", "private lookup error"])(
    "keeps an unscoped public release and its install surface for the %s",
    async (viewer) => {
      mocks.auth.isAuthenticated = viewer !== "visitor";
      mocks.detail.mockImplementation(async (name: string) =>
        name !== "brief"
          ? { package: null, owner: null }
          : {
              package: {
                name: "brief",
                displayName: "Public brief",
                summary: "Public summary",
                latestVersion: "0.9.0",
                family: kind === "template" ? "template" : "code-plugin",
                scanStatus: "clean",
                tags: {},
                createdAt: 1,
                updatedAt: 2,
              },
              owner: pending.owner,
            },
      );
      mocks.pending.mockReturnValue(
        viewer === "private lookup error"
          ? new Error("offline")
          : { ...pending, name: "brief", isAuditEmailRecipient: viewer === "submitter" },
      );
      mocks.file.mockImplementation(async (_name: string, path: string) =>
        path === "README.md"
          ? "# Published instructions"
          : '---\n{"schemaVersion":1,"agent":{"id":"brief"}}\n---\n# Published instructions',
      );
      mocks.version.mockResolvedValue({
        version: { version: "0.9.0", files: [], changelog: "Public changelog", createdAt: 1 },
      });
      render(<RouterProvider router={await listingRouter(kind)} />);
      expect(await screen.findByRole("heading", { name: "Public brief" })).toBeTruthy();
      const publicInstructions = screen.getByText("Published instructions", { exact: true });
      expect(publicInstructions).toBeTruthy();
      expect(screen.queryByText(pending.displayName)).toBeNull();
      expect(screen.queryByText(pending.summary)).toBeNull();
      expect(Boolean(screen.queryByText(auditEmailCopy, { exact: false }))).toBe(
        kind === "template" && viewer === "submitter",
      );
      const notice = screen.queryByText("Version 1.2.0 is under review");
      if (viewer === "submitter" || viewer === "inspecting staff") {
        expect(notice).toBeTruthy();
        const main = document.querySelector(".catalog-detail__main")!;
        expect(main.contains(notice)).toBe(true);
        expect(
          notice!.compareDocumentPosition(publicInstructions) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      } else expect(notice).toBeNull();
      expectHeaderInstall(
        kind === "plugin"
          ? "openclaw://plugins/install?name=%40maker%2Fbrief"
          : "openclaw://templates/install?name=%40maker%2Fbrief",
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      for (const call of [...mocks.version.mock.calls, ...mocks.file.mock.calls]) {
        expect(call).toContain("0.9.0");
      }
      if (kind === "plugin") {
        expect(mocks.file).toHaveBeenCalledWith("brief", "README.md", "0.9.0");
      }
    },
  );

  it("opens the ordinary published page when review finishes without retaining private metadata", async () => {
    render(<RouterProvider router={await listingRouter(kind)} />);
    expect(await screen.findByRole("heading", { name: pending.displayName })).toBeTruthy();
    mocks.detail.mockResolvedValue({
      package: {
        name: pending.name,
        displayName: "Approved brief",
        summary: "Approved summary",
        latestVersion: "1.2.0",
        family: kind === "template" ? "template" : "code-plugin",
        tags: {},
        createdAt: 1,
        updatedAt: 2,
      },
      owner: pending.owner,
    });
    mocks.pending.mockReturnValue(null);
    await act(async () => {
      mocks.revision++;
      for (const notify of mocks.subscriptions) notify();
    });
    expect(await screen.findByRole("heading", { name: "Approved brief" })).toBeTruthy();
    expect(screen.queryByText("Version 1.2.0 is under review")).toBeNull();
  });

  it.each(["sign-out", "withdrawal"])("removes an open private preview after %s", async (event) => {
    render(<RouterProvider router={await listingRouter(kind)} />);
    expect(await screen.findByRole("heading", { name: pending.displayName })).toBeTruthy();
    if (event === "sign-out") mocks.auth.isAuthenticated = false;
    else mocks.pending.mockReturnValue(null);
    await act(async () => {
      mocks.revision++;
      for (const notify of mocks.subscriptions) notify();
    });
    expect(await screen.findByRole("heading", { name: missing })).toBeTruthy();
    expect(screen.queryByText(pending.displayName)).toBeNull();
    expect(screen.queryByText(/under review/)).toBeNull();
  });

  it("shows the first-release notice without promising email to a nonrecipient", async () => {
    mocks.pending.mockReturnValue({ ...pending, isAuditEmailRecipient: false });
    render(<RouterProvider router={await listingRouter(kind)} />);
    expect(await screen.findByText("Version 1.2.0 is under review")).toBeTruthy();
    expect(screen.getByRole("status").textContent).not.toMatch(/email/i);
  });

  it("renders just the authorized first-release preview on a public 404", async () => {
    const router = await listingRouter(kind);
    expect(router.state.matches.at(-1)?.status).toBe("notFound");
    expect(mocks.pending).not.toHaveBeenCalled();
    render(<RouterProvider router={router} />);
    expect(await screen.findByRole("heading", { name: "Private brief" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "View Maker Studio profile" })).toBeTruthy();
    expect(screen.getByText("Version 1.2.0 is under review")).toBeTruthy();
    expect(
      screen.getByText(
        "Only the publisher and ClawHub staff can see this release. Once it’s published, anyone can view and install it." +
          (kind === "template" ? " " + auditEmailCopy : ""),
      ),
    ).toBeTruthy();
    expect(mocks.pending).toHaveBeenCalledWith({ owner: "maker", slug: "brief", routeKind: kind });
    const tabs = screen.getByRole("tablist", {
      name: kind === "template" ? "Template contents" : "Plugin detail tabs",
    });
    expect(screen.getByRole("status").nextElementSibling?.contains(tabs)).toBe(true);
    const labels =
      kind === "template"
        ? ["CLAW.md", "Skills", "Automations", "Plugins", "Workspace files"]
        : ["README.md", "Versions"];
    expect(
      within(tabs)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(labels);
    for (const label of labels) {
      const tab = within(tabs).getByRole("tab", { name: label });
      fireEvent.click(tab);
      const panel = screen.getByRole("tabpanel", { name: label });
      expect(tab.getAttribute("aria-selected")).toBe("true");
      expect(tab.getAttribute("aria-controls")).toBe(panel.id);
      expect(panel.textContent).toBe("Release contents will be available after publication.");
      expect(panel.querySelector("a, button, code")).toBeNull();
    }
    fireEvent.keyDown(within(tabs).getByRole("tab", { selected: true }), { key: "Home" });
    expect(within(tabs).getByRole("tab", { selected: true }).textContent).toBe(labels[0]);
    expect(screen.queryByRole("button", { name: /download|install|add|copy/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /download|install|add/i })).toBeNull();
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.version).not.toHaveBeenCalled();
  });
});
