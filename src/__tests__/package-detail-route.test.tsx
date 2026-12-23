/* @vitest-environment jsdom */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchPackageDetail,
  fetchPackageFile,
  fetchPackageVersion,
  fetchPackageVersions,
  type PackageDetailResponse,
  type PackageVersionDetail,
} from "../lib/packageApi";
import { loadPluginDetail, PluginDetailPage } from "../routes/plugins/$name";
import { setViewportWidth } from "./helpers/viewport";

const isRateLimitedPackageApiErrorMock = vi.fn(
  (error: unknown) =>
    typeof error === "object" && error !== null && (error as { status?: number }).status === 429,
);
const useQueryMock = vi.fn();
const useQueriesMock = vi.fn();
const useMutationMock = vi.fn();
const convexQueryMock = vi.fn();
const convexClientMock = { query: convexQueryMock };
const useAuthStatusMock = vi.fn();
const routerInvalidateMock = vi.fn();
let pathnameMock = "/plugins/demo-plugin";

type PluginDetailLoaderData = {
  detail: PackageDetailResponse;
  version: PackageVersionDetail | null;
  versions: Awaited<ReturnType<typeof fetchPackageVersions>> | null | undefined;
  readme: string | null;
  rateLimited: {
    scope: "detail" | "metadata";
    retryAfterSeconds: number | null;
  } | null;
};

const emptyVersions = { items: [], nextCursor: null };

let paramsMock = { name: "demo-plugin" };
let loaderDataMock: PluginDetailLoaderData = {
  detail: {
    package: {
      name: "demo-plugin",
      displayName: "Demo Plugin",
      family: "code-plugin" as const,
      channel: "community" as const,
      isOfficial: false,
      summary: "Demo summary",
      latestVersion: null,
      createdAt: 1,
      updatedAt: 1,
      tags: {},
      compatibility: null,
      verification: null,
    },
    owner: null,
  },
  version: null,
  versions: emptyVersions,
  readme: null as string | null,
  rateLimited: null,
};

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => () => ({}),
  useRouterState: ({
    select,
  }: {
    select?: (state: { location: { pathname: string } }) => string;
  }) => (select ? select({ location: { pathname: pathnameMock } }) : pathnameMock),
  useRouter: () => ({ invalidate: routerInvalidateMock }),
  redirect: (options: unknown) => ({ redirect: options }),
  Outlet: () => <div data-testid="nested-plugin-route" />,
  Link: ({
    children,
    to,
    ...props
  }: {
    children?: ReactNode;
    to?: string;
  } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={typeof to === "string" ? to : "#"} {...props}>
      {children}
    </a>
  ),
}));

// Pending notices have their own authenticated route tests; this suite renders
// the public detail component without a Convex provider.
vi.mock("../components/PendingPackageListing", () => ({ PendingPackageListing: () => null }));
vi.mock("convex/react", () => ({
  ConvexReactClient: class {
    query = convexQueryMock;
  },
  useConvex: () => convexClientMock,
  useQuery: (...args: unknown[]) => useQueryMock(...args),
  useQueries: (queries: Record<string, { query: unknown; args: unknown }>) =>
    useQueriesMock(queries),
  useMutation: (...args: unknown[]) => useMutationMock(...args),
  usePaginatedQuery: () => ({
    results: [],
    status: "Exhausted",
    loadMore: vi.fn(),
  }),
}));

vi.mock("../lib/useAuthStatus", () => ({
  useAuthStatus: () => useAuthStatusMock(),
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("../lib/packageApi", () => ({
  fetchPackageDetail: vi.fn(),
  fetchPackageFile: vi.fn(),
  fetchPackageVersion: vi.fn(),
  fetchPackageVersions: vi.fn(),
  isRateLimitedPackageApiError: (error: unknown) => isRateLimitedPackageApiErrorMock(error),
  getPackageArtifactDownloadPath: vi.fn(
    (name: string, version: string) =>
      `/api/v1/packages/${name}/versions/${version}/artifact/download`,
  ),
  getPackageDownloadPath: vi.fn((name: string, version?: string | null) =>
    version
      ? `/api/v1/packages/${name}/download?version=${version}`
      : `/api/v1/packages/${name}/download`,
  ),
}));

vi.mock("../components/MarkdownPreview", () => ({
  MarkdownPreview: ({
    children,
  }: {
    children: string;
    className?: string;
    highlight?: boolean;
  }) => <div>{children}</div>,
}));

function DetailPage() {
  return <PluginDetailPage name={paramsMock.name} loaderData={loaderDataMock} />;
}

function getInstallCard() {
  return within(screen.getByRole("complementary")).getByRole("article", { name: "Install" });
}

function getPluginHeader() {
  return within(screen.getByRole("heading", { level: 1 }).closest("header")!);
}

function getInstallMenuTrigger() {
  return getPluginHeader().getByRole("button", { name: "More install options" });
}

function openInstallMenu() {
  fireEvent.keyDown(getInstallMenuTrigger(), { key: "ArrowDown" });
  return within(screen.getByRole("menu")).getByRole("menuitem", { name: "Copy CLI command" });
}

function openVersions(name: string | RegExp = /^View releases?\b/) {
  const metadata = screen.getByRole("group", { name: "Plugin metadata" });
  fireEvent.click(within(metadata).getByRole("button", { name }));
  const dialog = screen.getByRole("dialog", { name: "Release details" });
  expect(within(dialog).getByRole("tab", { name: "Versions", selected: true })).toBeTruthy();
  return dialog;
}

function openActivity() {
  const dialog = openVersions();
  fireEvent.click(within(dialog).getByRole("tab", { name: "Activity" }));
  return dialog;
}

function closeDialog() {
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^Close/i }));
}

function openRelease(version: string) {
  fireEvent.click(screen.getByRole("button", { name: `Show changelog for v${version}` }));
}

describe("plugin detail route", () => {
  beforeEach(() => {
    setViewportWidth(1071);
    paramsMock = { name: "demo-plugin" };
    pathnameMock = "/plugins/demo-plugin";
    window.history.replaceState(null, "", pathnameMock);
    vi.mocked(fetchPackageDetail).mockReset();
    vi.mocked(fetchPackageFile).mockReset();
    vi.mocked(fetchPackageVersion).mockReset();
    vi.mocked(fetchPackageVersions).mockReset();
    vi.mocked(fetchPackageVersions).mockResolvedValue(emptyVersions);
    vi.mocked(fetchPackageFile).mockImplementation(async (_name, path) =>
      path === "README.md" ? null : "# Bundled Skill",
    );
    loaderDataMock = {
      detail: {
        package: {
          name: "demo-plugin",
          displayName: "Demo Plugin",
          family: "code-plugin",
          channel: "community",
          isOfficial: false,
          summary: "Demo summary",
          latestVersion: null,
          createdAt: 1,
          updatedAt: 1,
          tags: {},
          compatibility: null,
          verification: null,
        },
        owner: null,
      },
      version: null,
      versions: emptyVersions,
      readme: null,
      rateLimited: null,
    };
    isRateLimitedPackageApiErrorMock.mockClear();
    useQueryMock.mockReset();
    useQueryMock.mockReturnValue(undefined);
    useQueriesMock.mockReset();
    // Match Convex's query-keyed results, including Error values, while keeping
    // the existing per-query fixture implementations and assertions intact.
    useQueriesMock.mockImplementation(
      (queries: Record<string, { query: unknown; args: unknown }>) =>
        Object.fromEntries(
          Object.entries(queries).map(([key, { query, args }]) => {
            try {
              return [key, useQueryMock(query, args)];
            } catch (error) {
              return [key, error instanceof Error ? error : new Error(String(error))];
            }
          }),
        ),
    );
    useMutationMock.mockReset();
    useMutationMock.mockReturnValue(vi.fn());
    convexQueryMock.mockReset();
    convexQueryMock.mockResolvedValue(null);
    useAuthStatusMock.mockReset();
    routerInvalidateMock.mockReset();
    vi.mocked(toast.error).mockReset();
    vi.mocked(toast.success).mockReset();
    useAuthStatusMock.mockReturnValue({
      isAuthenticated: false,
      isLoading: false,
      me: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("offers the desktop link and a separate keyboard-accessible install menu in the plugin header", async () => {
    loaderDataMock.detail.package = {
      ...loaderDataMock.detail.package!,
      name: "@owner/scoped-plugin",
      latestVersion: "1.0.0",
    };

    render(<DetailPage />);

    const header = getPluginHeader();
    const install = header.getByRole("link", {
      name: "Install in OpenClaw",
      description: "Requires OpenClaw desktop app",
    });
    expect(install.getAttribute("href")).toBe(
      "openclaw://plugins/install?name=%40owner%2Fscoped-plugin",
    );
    expect(header.getByRole("link", { name: "OpenClaw desktop app" }).getAttribute("href")).toBe(
      "https://openclaw.ai/install",
    );
    const trigger = getInstallMenuTrigger();
    expect(install.contains(trigger)).toBe(false);
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(screen.queryByRole("menu")).toBeNull();
    trigger.focus();
    const item = openInstallMenu();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(item, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it.each([
    ["bundle-plugin", "Detailed release description", "Detailed release description"],
    ["bundle-plugin", undefined, "Demo summary"],
    ["code-plugin", "Detailed release description", "Demo summary"],
  ] as const)(
    "uses the release description only for bundle details (%s, %s)",
    (family, longDescription, expected) => {
      loaderDataMock.detail.package!.family = family;
      loaderDataMock.detail.package!.latestVersion = "1.0.0";
      loaderDataMock.version = {
        package: null,
        version: {
          version: "1.0.0",
          createdAt: 1,
          changelog: "",
          files: [],
          pluginManifestSummary: {
            schemaVersion: 1,
            presentation: { longDescription },
            configFields: [],
            mcpServers: [],
            bundledSkills: [],
          },
        },
      };
      render(<DetailPage />);
      expect(screen.getByText(expected)).toBeTruthy();
    },
  );

  it("keeps the README and release metadata without a duplicate install card", async () => {
    loaderDataMock.detail.package!.latestVersion = "1.0.0";
    loaderDataMock.readme = "Getting started with Demo";
    render(<DetailPage />);

    expect(screen.queryByRole("article", { name: "Install" })).toBeNull();
    expect(screen.queryByText("Package details")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByText("Getting started with Demo")).toBeTruthy();
    const rail = within(screen.getByRole("complementary"));
    const metadata = within(rail.getByRole("group", { name: "Plugin metadata" }));
    expect(metadata.getByRole("button", { name: "View release 1.0.0" }).textContent).toBe("1.0.0");
    const dialog = openVersions("View release 1.0.0");
    expect(within(dialog).getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
      "/api/v1/packages/demo-plugin/download?version=1.0.0",
    );
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    {
      family: "bundle-plugin",
      name: "discord",
      href: "openclaw://plugins/install?name=discord",
    },
    {
      family: "code-plugin",
      name: "@owner/plugin",
      href: "openclaw://plugins/install?name=%40owner%2Fplugin",
    },
  ] as const)(
    "preserves the stored community $family name $name in the desktop link",
    async ({ family, name, href }) => {
      loaderDataMock.detail.package!.ownerHandle = "maker";
      loaderDataMock.detail.package = {
        ...loaderDataMock.detail.package!,
        family,
        name,
        latestVersion: "1.0.0",
      };
      render(<DetailPage />);
      expect(
        getPluginHeader().getByRole("link", { name: "Install in OpenClaw" }).getAttribute("href"),
      ).toBe(href);
    },
  );

  it.each(["unpublished", "beta-only", "skill", "malicious package", "malicious release"] as const)(
    "does not offer a Mac launch for a %s",
    async (state) => {
      loaderDataMock.detail.package = {
        ...loaderDataMock.detail.package!,
        ownerHandle: "maker",
        latestVersion: state === "unpublished" || state === "beta-only" ? null : "1.0.0",
        family: state === "skill" ? "skill" : "code-plugin",
        scanStatus: state === "malicious package" ? "malicious" : "clean",
      };
      if (state === "beta-only") {
        loaderDataMock.version = {
          package: null,
          version: { version: "1.1.0-beta.1", createdAt: 1, changelog: "", files: [] },
        };
      }
      if (state === "malicious release") {
        loaderDataMock.version = {
          package: null,
          version: {
            version: "1.0.0",
            createdAt: 1,
            changelog: "",
            files: [],
            verification: {
              tier: "source-linked",
              scope: "artifact-only",
              scanStatus: "malicious",
            },
          },
        };
      }
      render(<DetailPage />);
      expect(screen.queryByRole("link", { name: "Install in OpenClaw" })).toBeNull();
      expect(screen.queryByRole("button", { name: "More install options" })).toBeNull();
      if (state !== "skill") {
        const releaseButton =
          state === "unpublished"
            ? "View releases"
            : state === "beta-only"
              ? "View release 1.1.0-beta.1"
              : "View release 1.0.0";
        const dialog = openVersions(releaseButton);
        expect(within(dialog).queryByRole("link", { name: "Download" })).toBeNull();
        closeDialog();
      }
      if (state === "malicious package" || state === "malicious release") {
        expect(screen.getByText("Download blocked")).toBeTruthy();
        expect(screen.queryByRole("article", { name: "Install" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Install" })).toBeNull();
        expect(screen.queryByRole("button", { name: /Copy plugin install/ })).toBeNull();
        expect(screen.queryByRole("dialog")).toBeNull();
        return;
      }
      const card = getInstallCard();
      expect(within(card).queryByRole("button", { name: "Desktop" })).toBeNull();
      expect(within(card).getByRole("button", { name: "CLI", pressed: true })).toBeTruthy();
      if (state === "beta-only") {
        // No latest tag exists, so the command pins the resolved release.
        expect(card.querySelector(".skill-install-command")?.textContent).toBe(
          "openclaw plugins install @maker/demo-plugin@1.1.0-beta.1",
        );
      }
      expect(
        within(card).getByRole("button", {
          name: `Copy ${state === "skill" ? "skill" : "plugin"} install command`,
        }),
      ).toBeTruthy();
      fireEvent.click(within(card).getByRole("button", { name: "Prompt" }));
      expect(within(card).getByRole("button", { name: "Prompt", pressed: true })).toBeTruthy();
    },
  );

  it.each([
    { family: "code-plugin", name: "demo-plugin", target: "@maker/demo-plugin" },
    { family: "code-plugin", name: "discord", target: "@maker/discord" },
    { family: "code-plugin", name: "@shopify/ai-toolkit", target: "@shopify/ai-toolkit" },
    { family: "code-plugin", name: "@sliekens/voxtral", target: "@sliekens/voxtral" },
    { family: "bundle-plugin", name: "demo-bundle", target: "@maker/demo-bundle" },
    { family: "bundle-plugin", name: "@owner/scoped-bundle", target: "@owner/scoped-bundle" },
  ] as const)(
    "shows and copies the exact CLI command for $name",
    async ({ family, name, target }) => {
      loaderDataMock.detail.package!.ownerHandle = "maker";
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { clipboard: { writeText } });
      loaderDataMock.detail.package = {
        ...loaderDataMock.detail.package!,
        family,
        name,
        latestVersion: "1.0.0",
      };

      render(<DetailPage />);

      const item = openInstallMenu();
      const command = `openclaw plugins install ${target}`;
      expect(item.querySelector("code")?.textContent).toBe(command);
      fireEvent.click(item);
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith("CLI command copied"));
      expect(writeText).toHaveBeenCalledExactlyOnceWith(command);
      expect(screen.queryByRole("menu")).toBeNull();
    },
  );

  it.each([
    { isOfficial: true, target: "composio-slack" },
    { isOfficial: true, barePluginIdAvailable: false, target: "@composio/slack" },
    { isOfficial: false, target: "@composio/slack" },
  ])(
    "uses the qualified desktop target even when the CLI supports a bare ID ($isOfficial)",
    async ({ isOfficial, target, barePluginIdAvailable }) => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { clipboard: { writeText } });
      loaderDataMock.detail = {
        package: {
          ...loaderDataMock.detail.package!,
          name: "@composio/slack",
          runtimeId: "composio-slack",
          isOfficial,
          barePluginIdAvailable,
          latestVersion: "1.0.0",
        },
        owner: { handle: "composio", official: true },
      };
      render(<DetailPage />);
      const command = `openclaw plugins install ${target}`;
      expect(
        getPluginHeader().getByRole("link", { name: "Install in OpenClaw" }).getAttribute("href"),
      ).toBe("openclaw://plugins/install?name=%40composio%2Fslack");
      const item = openInstallMenu();
      expect(item.querySelector("code")?.textContent).toBe(command);
      fireEvent.click(item);
      await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(command));
    },
  );

  it.each([
    { isOfficial: true, target: "composio-slack@2.0.0-beta.1" },
    { isOfficial: false, target: "@composio/slack@2.0.0-beta.1" },
  ])(
    "pins the beta release in the install command and prompt ($isOfficial)",
    async ({ isOfficial, target }) => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { clipboard: { writeText } });
      loaderDataMock.detail.package = {
        ...loaderDataMock.detail.package!,
        name: "@composio/slack",
        runtimeId: "composio-slack",
        isOfficial,
      };
      loaderDataMock.version = {
        package: null,
        version: { version: "2.0.0-beta.1", createdAt: 1, changelog: "", files: [] },
      };
      render(<DetailPage />);
      const card = getInstallCard();
      expect(card.querySelector("pre")?.textContent).toBe(`openclaw plugins install ${target}`);
      fireEvent.click(within(card).getByRole("button", { name: "Prompt" }));
      fireEvent.click(within(card).getByRole("button", { name: "Copy OpenClaw prompt" }));
      await waitFor(() =>
        expect(writeText).toHaveBeenCalledExactlyOnceWith(
          `Install the ${target} package from ClawHub`,
        ),
      );
    },
  );

  it("does not offer an unqualified community install without publisher information", () => {
    loaderDataMock.detail.package = {
      ...loaderDataMock.detail.package!,
      name: "slack",
      runtimeId: "slack",
      latestVersion: "1.0.0",
    };
    render(<DetailPage />);
    expect(screen.queryByRole("link", { name: "Install in OpenClaw" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More install options" })).toBeNull();
    expect(screen.queryByRole("article", { name: "Install" })).toBeNull();
  });

  it.each([undefined, "@composio/slack", "not a bare id"])(
    "uses the scoped package when its official runtime ID cannot be used (%s)",
    (runtimeId) => {
      loaderDataMock.detail.package = {
        ...loaderDataMock.detail.package!,
        name: "@composio/slack",
        isOfficial: true,
        runtimeId,
        latestVersion: "1.0.0",
      };
      render(<DetailPage />);
      expect(openInstallMenu().querySelector("code")?.textContent).toBe(
        "openclaw plugins install @composio/slack",
      );
    },
  );

  it("reports a failed CLI copy without claiming success", async () => {
    loaderDataMock.detail.package!.ownerHandle = "maker";
    const writeText = vi.fn().mockRejectedValue(new Error("Clipboard denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    loaderDataMock.detail.package!.latestVersion = "1.0.0";
    render(<DetailPage />);

    fireEvent.click(openInstallMenu());

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Could not copy CLI command"));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      "openclaw plugins install @maker/demo-plugin",
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each([488, 1280])("preserves the skill command at viewport width %i", async (width) => {
    setViewportWidth(width);
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    loaderDataMock.detail.package = {
      ...loaderDataMock.detail.package!,
      family: "skill",
      name: "demo-skill",
    };
    loaderDataMock.detail.owner = { handle: "@demo-owner", displayName: "Demo Owner", image: null };

    render(<DetailPage />);

    const card = getInstallCard();
    fireEvent.click(within(card).getByRole("button", { name: "CLI" }));
    const command = "openclaw skills install @demo-owner/demo-skill";
    expect(card.querySelector("pre")?.textContent).toBe(command);
    fireEvent.click(within(card).getByRole("button", { name: "Copy skill install command" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(command));
  });

  it("expands and collapses the inline README without opening release details", async () => {
    // jsdom does not lay out text. Give the README a measured height larger than its clamp.
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(560);
    loaderDataMock.readme = Array.from({ length: 120 }, (_, i) => "README line " + i).join("\n");
    render(<DetailPage />);

    expect(screen.getByRole("heading", { name: /readme/i })).toBeTruthy();
    expect(screen.queryByRole("tab")).toBeNull();
    const toggle = screen.getByRole("button", { name: /read more|show more/i, expanded: false });
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: /less/i, expanded: true }));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("hides download actions when the plugin has no latest release", async () => {
    render(<DetailPage />);

    expect(
      within(openVersions("View releases")).queryByRole("link", { name: "Download" }),
    ).toBeNull();
  });

  it("keeps browse links for canonical topics and categories in plugin metadata", async () => {
    loaderDataMock.detail.package = {
      ...loaderDataMock.detail.package!,
      topics: ["Web Search", "Research"],
      categories: ["tools", "web", "channels"],
    };
    render(<DetailPage />);

    const metadata = within(screen.getByLabelText("Plugin metadata"));
    for (const category of ["Tools", "Web", "Channels"]) {
      expect(
        metadata.getByRole("link", { name: `View ${category} plugins` }).getAttribute("href"),
      ).toBe(`/plugins?category=${category.toLowerCase()}`);
    }
    for (const topic of ["web-search", "research"]) {
      expect(
        metadata.getByRole("link", { name: new RegExp(topic, "i") }).getAttribute("href"),
      ).toContain(topic);
    }
  });

  it("keeps a long category label on one line in the metadata sidebar", () => {
    loaderDataMock.detail.package = {
      ...loaderDataMock.detail.package!,
      categories: ["inbox-collaboration"],
    };
    const sheet = document.createElement("style");
    sheet.textContent = readFileSync("src/routes/plugins/-plugin-catalog-detail.css", "utf8");
    document.head.append(sheet);
    try {
      render(<DetailPage />);

      const chip = within(screen.getByLabelText("Plugin metadata")).getByRole("link", {
        name: "View Inbox & collaboration plugins",
      });
      // Half of the 248px sidebar is narrower than this label, so it needs the full row.
      expect(chip.closest(".catalog-detail__fact")?.className).toContain(
        "catalog-detail__fact--wide",
      );
      expect(getComputedStyle(chip).whiteSpace).toBe("nowrap");
      expect(getComputedStyle(chip).maxWidth).toBe("100%");
      // The label, not the chip, is what gets cut off when it cannot fit.
      const label = getComputedStyle(within(chip).getByText("Inbox & collaboration"));
      expect(label.overflow).toBe("hidden");
      expect(label.textOverflow).toBe("ellipsis");
    } finally {
      sheet.remove();
    }
  });

  it("renders populated active release history on the versions tab", async () => {
    const publishedAt = new Date("2026-06-01T12:00:00Z").getTime();
    loaderDataMock = {
      ...loaderDataMock,
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          latestVersion: "2.0.0",
        },
        owner: null,
      },
      versions: {
        items: [
          {
            version: "2.0.0",
            createdAt: publishedAt,
            changelog: "Adds package release history.",
            distTags: ["latest", "stable"],
          },
          {
            version: "2.0.0-beta.1",
            createdAt: publishedAt - 86_400_000,
            changelog: "Previews package release history.",
            distTags: ["beta"],
          },
        ],
        nextCursor: null,
      },
    };

    render(<DetailPage />);
    openVersions();

    expect(screen.getAllByText("v2.0.0").length).toBeGreaterThan(0);
    expect(screen.getByText(new Date(publishedAt).toLocaleDateString())).toBeTruthy();
    openRelease("2.0.0");
    expect(screen.getByText("Adds package release history.")).toBeTruthy();
    openRelease("2.0.0-beta.1");
    expect(screen.getByText("Previews package release history.")).toBeTruthy();
    expect(screen.getByText("latest")).toBeTruthy();
    expect(screen.getByText("stable")).toBeTruthy();
    expect(screen.getByText("beta")).toBeTruthy();
    expect(
      document.querySelector(
        'a[href="/api/v1/packages/demo-plugin/download?version=2.0.0-beta.1"]',
      ),
    ).toBeNull();
    expect(screen.queryByText("Download .zip")).toBeNull();
  });

  it("defers the first release-history request until Versions opens", async () => {
    loaderDataMock = { ...loaderDataMock, versions: undefined };
    vi.mocked(fetchPackageVersions).mockResolvedValueOnce({
      items: [
        {
          version: "1.0.0",
          createdAt: 1,
          changelog: "Loaded on demand",
          distTags: ["latest"],
        },
      ],
      nextCursor: null,
    });

    render(<DetailPage />);

    expect(fetchPackageVersions).not.toHaveBeenCalled();
    openVersions();

    await waitFor(() => expect(fetchPackageVersions).toHaveBeenCalledTimes(1));
    expect(fetchPackageVersions).toHaveBeenCalledWith("demo-plugin", {
      limit: 20,
      signal: expect.any(AbortSignal),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Show changelog for v1.0.0" }));
    expect(await screen.findByText("Loaded on demand")).toBeTruthy();
  });

  it("retries an unavailable first release-history request", async () => {
    loaderDataMock = { ...loaderDataMock, versions: undefined };
    vi.mocked(fetchPackageVersions)
      .mockRejectedValueOnce(new Error("versions unavailable"))
      .mockResolvedValueOnce(emptyVersions);

    render(<DetailPage />);
    openVersions();

    expect(await screen.findByText("Release history is temporarily unavailable.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("No active releases are available.")).toBeTruthy();
    expect(fetchPackageVersions).toHaveBeenCalledTimes(2);
  });

  it("falls back from plugin artwork to the official owner’s JPEG, then to the plug", async () => {
    const icon = "/api/v1/skill-icons/" + "a".repeat(64);
    const logo = "https://publisher.example/logo.jpg?v=3";
    const data = {
      ...loaderDataMock,
      detail: {
        package: { ...loaderDataMock.detail.package!, icon },
        owner: { handle: "demo", displayName: "Demo", official: true, image: logo },
      },
    };
    const { container, rerender } = render(
      <PluginDetailPage name="demo-plugin" loaderData={data} />,
    );
    const art = container.querySelector(".catalog-detail__icon")!;
    expect(art.querySelector("img")?.getAttribute("src")).toBe(icon);
    fireEvent.error(art.querySelector("img")!);
    expect(art.querySelector("img")?.getAttribute("src")).toBe(logo);
    expect(art.querySelector(".marketplace-icon img:only-child")).toBeTruthy();
    fireEvent.error(art.querySelector("img")!);
    expect(art.querySelector(".lucide-plug")).toBeTruthy();
    rerender(
      <PluginDetailPage
        name="demo-plugin"
        loaderData={{
          ...data,
          detail: {
            ...data.detail,
            package: { ...data.detail.package, icon: null },
            owner: { ...data.detail.owner, official: false },
          },
        }}
      />,
    );
    expect(art.querySelector("img")).toBeNull();
    expect(art.querySelector(".lucide-plug")).toBeTruthy();
  });

  it("aborts and discards a stale first release-history request after navigation", async () => {
    let resolveFirstPage!: (page: Awaited<ReturnType<typeof fetchPackageVersions>>) => void;
    const firstPage = new Promise<Awaited<ReturnType<typeof fetchPackageVersions>>>((resolve) => {
      resolveFirstPage = resolve;
    });
    loaderDataMock = { ...loaderDataMock, versions: undefined };
    vi.mocked(fetchPackageVersions)
      .mockReturnValueOnce(firstPage)
      .mockResolvedValueOnce({
        items: [
          {
            version: "2.0.0",
            createdAt: 2,
            changelog: "Second plugin release",
            distTags: ["latest"],
          },
        ],
        nextCursor: null,
      });
    const { rerender } = render(
      <PluginDetailPage name="demo-plugin" loaderData={loaderDataMock} />,
    );
    openVersions();
    await waitFor(() => expect(fetchPackageVersions).toHaveBeenCalledTimes(1));
    const firstSignal = vi.mocked(fetchPackageVersions).mock.calls[0]?.[1]?.signal;

    loaderDataMock = {
      ...loaderDataMock,
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          name: "second-plugin",
          displayName: "Second Plugin",
        },
        owner: null,
      },
      versions: undefined,
    };
    window.location.hash = "#versions";
    rerender(<PluginDetailPage name="second-plugin" loaderData={loaderDataMock} />);

    await waitFor(() => expect(fetchPackageVersions).toHaveBeenCalledTimes(2));
    expect(firstSignal?.aborted).toBe(true);
    await act(async () => {
      resolveFirstPage({
        items: [
          {
            version: "1.0.0",
            createdAt: 1,
            changelog: "Stale first plugin release",
            distTags: [],
          },
        ],
        nextCursor: null,
      });
    });

    openRelease("2.0.0");
    expect(screen.getByText("Second plugin release")).toBeTruthy();
    expect(screen.queryByText("Stale first plugin release")).toBeNull();
  });

  it("does not load untrusted remote package or manifest icons in the catalog header", async () => {
    loaderDataMock = {
      ...loaderDataMock,
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          icon: "https://cdn.example.test/icons/package.svg",
        },
        owner: {
          handle: "demo-owner",
          displayName: "Demo Owner",
          image: "https://cdn.example.test/avatar.png",
        },
      },
      version: {
        package: {
          name: "demo-plugin",
          displayName: "Demo Plugin",
          family: "code-plugin",
        },
        version: {
          version: "1.0.0",
          createdAt: 1,
          changelog: "Adds a manifest icon",
          files: [],
          pluginManifestSummary: {
            schemaVersion: 1,
            icon: "https://cdn.example.test/icons/manifest.svg",
            configFields: [],
            mcpServers: [],
            bundledSkills: [],
          },
        },
      },
    };

    const { container } = render(
      <PluginDetailPage name="demo-plugin" loaderData={loaderDataMock} />,
    );

    const tile = container.querySelector(".catalog-detail__hero .catalog-detail__icon");
    expect(tile?.querySelector(".marketplace-icon-glyph.lucide-plug")).toBeTruthy();
    expect(tile?.querySelector("img")).toBeNull();
  });

  it.each([
    { name: "demo-plugin", expectedHref: "openclaw://plugins/install?name=demo-plugin" },
    {
      name: "@maker/demo-plugin",
      expectedHref: "openclaw://plugins/install?name=%40maker%2Fdemo-plugin",
    },
    { name: "maker/demo-plugin", expectedHref: null },
  ])(
    "only links example prompts for app-supported package names ($name)",
    ({ name, expectedHref }) => {
      loaderDataMock.detail.package!.ownerHandle = "maker";
      loaderDataMock = {
        ...loaderDataMock,
        detail: {
          ...loaderDataMock.detail,
          package: { ...loaderDataMock.detail.package!, name, latestVersion: "1.0.0" },
        },
        version: {
          package: {
            name,
            displayName: "Demo Plugin",
            family: "code-plugin",
          },
          version: {
            version: "1.0.0",
            createdAt: 1,
            changelog: "Adds starter prompts",
            files: [],
            pluginManifestSummary: {
              schemaVersion: 1,
              recommendedPrompts: [
                "List what's assigned to me and update me on their status.",
                "Summarize my open pull requests.",
              ],
              configFields: [],
              mcpServers: [],
              bundledSkills: [],
            },
          },
        },
      };
      render(<PluginDetailPage name={name} loaderData={loaderDataMock} />);

      const prompts = screen.getByRole("region", { name: "Example prompts" });
      expect(prompts.textContent).toContain(
        "Demo Plugin List what's assigned to me and update me on their status.",
      );
      expect(prompts.textContent).toContain("Demo Plugin Summarize my open pull requests.");
      const rows = prompts.querySelectorAll("a");
      expect(rows).toHaveLength(expectedHref ? 2 : 0);
      for (const row of rows) {
        expect(row.getAttribute("href")).toBe(expectedHref);
        expect(row.getAttribute("aria-describedby")).toBe(prompts.querySelector("small")?.id);
      }
      expect(prompts.querySelector("button")).toBeNull();
      expect(screen.queryByRole("figure", { name: "OpenClaw chat preview" })).toBeNull();
    },
  );

  it("omits the prompt section when a plugin has no recommended prompts", () => {
    render(<PluginDetailPage name="demo-plugin" loaderData={loaderDataMock} />);

    expect(screen.queryByRole("region", { name: "Example prompts" })).toBeNull();
  });

  it.each([
    { rollout: undefined, name: "@maker/demo-plugin" },
    { rollout: "0", name: "@maker/demo-plugin" },
    { rollout: "1", name: "@maker/demo-plugin" },
    { rollout: "1", name: "maker/demo-plugin" },
  ])("applies the published-example link rollout ($rollout, $name)", async ({ rollout, name }) => {
    vi.stubEnv("VITE_ENABLE_PLUGIN_PROMPT_DEEP_LINKS", rollout);
    try {
      const examples = ["Find free time for a project review.", "Summarize my café notes ☕."];
      vi.mocked(fetchPackageDetail).mockResolvedValue({
        ...loaderDataMock.detail,
        package: {
          ...loaderDataMock.detail.package!,
          name,
          runtimeId: "listing-alias",
          isOfficial: true,
          latestVersion: "1.0.0",
        },
      });
      vi.mocked(fetchPackageVersion).mockResolvedValue({
        package: { name, displayName: "Demo Plugin", family: "code-plugin" },
        version: {
          version: "1.0.0",
          createdAt: 1,
          changelog: "",
          files: [],
          pluginManifestSummary: {
            schemaVersion: 1,
            recommendedPrompts: examples,
            configFields: [],
            mcpServers: [],
            bundledSkills: [],
          },
        },
      });

      const data = await loadPluginDetail("listing-alias", ["listing-alias"]);
      render(<PluginDetailPage name="listing-alias" loaderData={data} />);

      const section = within(screen.getByRole("region", { name: "Example prompts" }));
      const links = section.queryAllByRole("link").map((link) => link.getAttribute("href"));
      const legacy = "openclaw://plugins/install?name=%40maker%2Fdemo-plugin";
      if (!name.startsWith("@")) {
        expect(links).toEqual([]);
        expect(data.promptTryLinks).toBeUndefined();
      } else {
        expect(screen.getByRole("link", { name: "Install in OpenClaw" }).getAttribute("href")).toBe(
          legacy,
        );
        expect(screen.getByRole("button", { name: "More install options" })).toBeTruthy();
        if (rollout !== "0") {
          expect(section.queryByText(/Opens this example in OpenClaw/)).toBeNull();
          for (const link of section.getAllByRole("link")) {
            expect(link.hasAttribute("aria-describedby")).toBe(false);
          }
          const prefix = "openclaw://plugins/try?name=%40maker%2Fdemo-plugin&example=";
          expect(links).toEqual([
            prefix + "65e617d9bbb01bf29fb1b55ecda1d03a731f697403019020d587c445c5069dbb",
            prefix + createHash("sha256").update(examples[1], "utf8").digest("hex"),
          ]);
        } else {
          expect(data.promptTryLinks).toBeUndefined();
          expect(links).toEqual([legacy, legacy]);
          expect(
            section.getByText("Opens the plugin in OpenClaw. Choose a prompt there to try it."),
          ).toBeTruthy();
        }
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("previews a theme-only plugin in the theme's colors for the modes it ships", () => {
    const palette = {
      background: "#061009",
      foreground: "#e1f1e5",
      card: "#0a1710",
      primary: "#e6c178",
      primaryForeground: "#171207",
      secondary: "#16281d",
      secondaryForeground: "#e6c178",
      mutedForeground: "#afc9b8",
      accent: "#243e2c",
      accentForeground: "#f0d79d",
      border: "#35523e",
    };
    loaderDataMock = {
      ...loaderDataMock,
      version: {
        package: { name: "demo-plugin", displayName: "Demo Plugin", family: "code-plugin" },
        version: {
          version: "1.0.0",
          createdAt: 1,
          changelog: "Adds themes",
          files: [],
          pluginManifestSummary: {
            schemaVersion: 1,
            themes: [
              {
                id: "canopy",
                name: "Canopy",
                light: { ...palette, background: "#ffffff" },
                dark: palette,
                backgrounds: { dark: `/api/v1/skill-icons/${"d".repeat(64)}` },
              },
              { id: "night", name: "Night", dark: palette },
            ],
            configFields: [],
            mcpServers: [],
            bundledSkills: [],
          },
        },
      },
    };
    render(<PluginDetailPage name="demo-plugin" loaderData={loaderDataMock} />);

    // jsdom resolves the site to light mode, so the preview starts light.
    const light = screen.getByRole("figure", { name: "Canopy theme preview, light mode" });
    expect(light.style.getPropertyValue("--cu-bg")).toBe("#ffffff");
    expect(light.style.getPropertyValue("--cu-background-image")).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    const dark = screen.getByRole("figure", { name: "Canopy theme preview, dark mode" });
    expect(dark.style.getPropertyValue("--cu-bg")).toBe("#061009");
    // The dark-mode image appears only in dark mode.
    expect(dark.style.getPropertyValue("--cu-background-image")).toContain(
      `url("/api/v1/skill-icons/${"d".repeat(64)}")`,
    );

    // Settings-style cards list the pack's themes; clicking one switches the preview.
    const cards = screen.getByRole("group", { name: "Themes in this pack" });
    const night = within(cards).getByRole("button", { name: "Night" });
    expect(night.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(night);
    expect(night.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("figure", { name: "Night theme preview, dark mode" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Light" })).toBeNull();
    expect(screen.getByText("Dark only")).toBeTruthy();
  });

  it("previews themes for a plugin that also ships tools, alongside its prompts", () => {
    const palette = {
      background: "#061009",
      foreground: "#e1f1e5",
      card: "#0a1710",
      primary: "#e6c178",
      primaryForeground: "#171207",
      secondary: "#16281d",
      secondaryForeground: "#e6c178",
      mutedForeground: "#afc9b8",
      accent: "#243e2c",
      accentForeground: "#f0d79d",
      border: "#35523e",
    };
    loaderDataMock = {
      ...loaderDataMock,
      version: {
        package: { name: "demo-plugin", displayName: "Demo Plugin", family: "code-plugin" },
        version: {
          version: "1.0.0",
          createdAt: 1,
          changelog: "Adds a theme",
          files: [],
          pluginManifestSummary: {
            schemaVersion: 1,
            contracts: { tools: ["search"] },
            recommendedPrompts: ["Search my notes."],
            themes: [{ id: "canopy", name: "Canopy", dark: palette }],
            configFields: [],
            mcpServers: [],
            bundledSkills: [],
          },
        },
      },
    };
    render(<PluginDetailPage name="demo-plugin" loaderData={loaderDataMock} />);

    expect(screen.getByRole("region", { name: "Example prompts" }).textContent).toContain(
      "Search my notes.",
    );
    const preview = screen.getByRole("figure", { name: "Canopy theme preview, dark mode" });
    expect(preview.style.getPropertyValue("--cu-bg")).toBe("#061009");
    expect(screen.getByText("Dark only")).toBeTruthy();
  });

  it("loads and appends the next active release page", async () => {
    loaderDataMock = {
      ...loaderDataMock,
      versions: {
        items: [
          {
            version: "2.0.0",
            createdAt: 2,
            changelog: "Current page",
            distTags: ["latest"],
          },
        ],
        nextCursor: "versions:next",
      },
    };
    vi.mocked(fetchPackageVersions).mockResolvedValueOnce({
      items: [
        {
          version: "1.0.0",
          createdAt: 1,
          changelog: "Loaded next page",
          distTags: [],
        },
      ],
      nextCursor: null,
    });

    render(<DetailPage />);
    openVersions();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    });

    expect(fetchPackageVersions).toHaveBeenCalledWith("demo-plugin", {
      cursor: "versions:next",
      limit: 20,
      signal: expect.any(AbortSignal),
    });
    openRelease("2.0.0");
    expect(screen.getByText("Current page")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Show changelog for v1.0.0" }));
    expect(screen.getByText("Loaded next page")).toBeTruthy();
    expect(
      document.querySelector('a[href="/api/v1/packages/demo-plugin/download?version=1.0.0"]'),
    ).toBeNull();
    expect(screen.queryByText("Download .zip")).toBeNull();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Activity" }));
    fireEvent.click(screen.getByRole("tab", { name: "Versions" }));
    expect(screen.getByRole("button", { name: /changelog for v1\.0\.0$/ })).toBeTruthy();
    expect(fetchPackageVersions).toHaveBeenCalledTimes(1);
  });

  it("resets shared detail state when the resolved package changes", async () => {
    loaderDataMock = {
      ...loaderDataMock,
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          name: "@scope/plugin-a",
          displayName: "Plugin A",
        },
        owner: null,
      },
      readme: "Plugin A README",
      versions: {
        items: [
          {
            version: "2.0.0",
            createdAt: 2,
            changelog: "Plugin A current release",
            distTags: ["latest"],
          },
        ],
        nextCursor: "versions:next",
      },
    };
    vi.mocked(fetchPackageVersions).mockResolvedValueOnce({
      items: [
        {
          version: "1.0.0",
          createdAt: 1,
          changelog: "Plugin A loaded release",
          distTags: [],
        },
      ],
      nextCursor: null,
    });
    const { rerender } = render(
      <PluginDetailPage name="shared-plugin" loaderData={loaderDataMock} />,
    );
    openVersions();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    });
    openRelease("1.0.0");
    expect(screen.getByText("Plugin A loaded release")).toBeTruthy();

    window.history.pushState(null, "", "/plugins/@scope/plugin-b");
    pathnameMock = "/plugins/@scope/plugin-b";
    loaderDataMock = {
      ...loaderDataMock,
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          name: "@scope/plugin-b",
          displayName: "Plugin B",
        },
        owner: null,
      },
      readme: "Plugin B README",
      versions: {
        items: [
          {
            version: "3.0.0",
            createdAt: 3,
            changelog: "Plugin B release",
            distTags: ["latest"],
          },
        ],
        nextCursor: null,
      },
    };
    rerender(<PluginDetailPage name="shared-plugin" loaderData={loaderDataMock} />);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Plugin B README")).toBeTruthy();
    expect(screen.queryByText("Plugin A loaded release")).toBeNull();

    openVersions();

    openRelease("3.0.0");
    expect(screen.getByText("Plugin B release")).toBeTruthy();
    expect(screen.queryByText("Plugin A loaded release")).toBeNull();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(fetchPackageVersions).toHaveBeenCalledTimes(1);
  });

  it("does not hide a remaining release cursor when the current page is empty", async () => {
    loaderDataMock = {
      ...loaderDataMock,
      versions: {
        items: [],
        nextCursor: "versions:next",
      },
    };
    vi.mocked(fetchPackageVersions).mockResolvedValueOnce({
      items: [
        {
          version: "1.0.0",
          createdAt: 1,
          changelog: "Loaded after empty page",
          distTags: [],
        },
      ],
      nextCursor: null,
    });

    render(<DetailPage />);
    openVersions();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    });

    openRelease("1.0.0");
    expect(screen.getByText("Loaded after empty page")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it.each(["demo", "Demo Plugin"])(
    "presents a sole app with package branding and preserves its ID (%s)",
    (id) => {
      const icon = "/api/v1/skill-icons/" + "a".repeat(64);
      loaderDataMock.detail = {
        package: { ...loaderDataMock.detail.package!, icon },
        owner: { handle: "demo", official: true, image: "https://publisher.example/logo.jpg" },
      };
      loaderDataMock.version = {
        package: null,
        version: {
          version: "1.0.0",
          createdAt: 1,
          changelog: "",
          files: [],
          pluginManifestSummary: {
            schemaVersion: 1,
            configFields: [],
            bundledSkills: [],
            mcpServers: [{ name: id }],
          },
        },
      };
      render(<DetailPage />);
      const apps = within(screen.getByRole("region", { name: "Apps" }));
      const row = apps.getByRole("button", { name: /Demo Plugin/ });
      expect(within(row).getByText("Demo summary")).toBeTruthy();
      expect(row.querySelector("img")?.getAttribute("src")).toBe(icon);
      fireEvent.error(row.querySelector("img")!);
      expect(row.querySelector("img")).toBeNull();
      fireEvent.click(row);
      const dialog = screen.getByRole("dialog", { name: "Demo Plugin" });
      expect(within(dialog).getByText("Demo summary")).toBeTruthy();
      expect(dialog.querySelector("img")?.getAttribute("src")).toBe(icon);
      if (id !== "Demo Plugin") {
        expect(within(dialog).getByText("App ID")).toBeTruthy();
        expect(within(dialog).getByText(id)).toBeTruthy();
      } else {
        expect(within(dialog).queryByText("App ID")).toBeNull();
      }
      expect(within(dialog).getByText(/Connection details are not included/)).toBeTruthy();
    },
  );

  it("renders bundled manifest capabilities and lazy-loads skill previews", async () => {
    loaderDataMock = {
      ...loaderDataMock,
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          name: "example-ai-plugin",
          displayName: "Example AI Plugin",
          icon: "/api/v1/skill-icons/" + "a".repeat(64),
          ownerHandle: "example-publisher",
          latestVersion: "1.2.3",
        },
        owner: null,
      },
      version: {
        package: {
          name: "example-ai-plugin",
          displayName: "Example AI Plugin",
          family: "code-plugin",
        },
        version: {
          version: "1.2.3",
          createdAt: 1,
          changelog: "demo",
          distTags: ["latest"],
          files: [],
          compatibility: { pluginApiRange: "^1.0.0" },
          verification: null,
          artifact: null,
          pluginManifestSummary: {
            schemaVersion: 1,
            compatibility: { pluginApiRange: "^2.0.0" },
            configFields: [
              {
                name: "EXAMPLE_PLUGIN_API_KEY",
                description: "API key used to connect to the example service.",
                required: true,
                sensitive: true,
              },
              {
                name: "EXAMPLE_PLUGIN_MODEL",
                description: "Optional model override.",
                required: false,
                sensitive: false,
              },
            ],
            mcpServers: [
              {
                name: "exampleMcp",
                url: "https://mcp.example.test",
                auth: "oauth",
                transport: "streamable-http",
                scope: "documents:read",
                setup: "Select your team before connecting.",
              },
              { name: "privateMcp", endpointRedacted: true, url: "https://private.example.test" },
              { name: "minimalMcp" },
              { name: "example-ai-plugin-finance", auth: "none" },
            ],
            bundledSkills: [
              {
                name: "example-ai-plugin-finance",
                description: "Look up market prices.",
                rootPath: "skills/example-ai-plugin-finance",
                skillMdPath: "skills/example-ai-plugin-finance/SKILL.md",
                sha256: "b".repeat(64),
                size: 128,
              },
              {
                name: "research",
                description: "Deep research assistant.",
                rootPath: "skills/research",
                skillMdPath: "skills/research/SKILL.md",
                sha256: "a".repeat(64),
                size: 128,
              },
            ],
          },
        },
      },
    };
    vi.mocked(fetchPackageFile).mockResolvedValueOnce(
      [
        "---",
        "name: research",
        "description: Collect and verify source material.",
        "---",
        "# Research",
        "",
        "Compare the original sources before summarizing.",
      ].join("\n"),
    );

    render(<DetailPage />);

    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByRole("heading", { name: /skills/i })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Apps" })).toBeTruthy();
    const servers = screen.getByRole("region", { name: "Apps" });
    expect(screen.queryByText("https://mcp.example.test")).toBeNull();
    const financeRow = within(servers).getByRole("button", { name: "example-ai-plugin-finance" });
    expect(financeRow.querySelector("img")).toBeNull();
    fireEvent.click(financeRow);
    const finance = within(screen.getByRole("dialog", { name: "example-ai-plugin-finance" }));
    expect(finance.queryByText("Look up market prices.")).toBeNull();
    expect(finance.queryByText("Demo summary")).toBeNull();
    expect(finance.getByText("Not specified")).toBeTruthy();
    closeDialog();
    const serverRow = within(servers).getByRole("button", { name: "exampleMcp" });
    fireEvent.click(serverRow);
    const server = screen.getByRole("dialog", { name: "exampleMcp" });
    expect(within(server).queryByText("MCP server")).toBeNull();
    const headerIcon = server.querySelector("header [aria-hidden='true'] svg path");
    expect(headerIcon).not.toBeNull();
    expect(headerIcon?.getAttribute("d")).toBe(
      serverRow.querySelector("svg path")?.getAttribute("d"),
    );
    for (const value of [
      "https://mcp.example.test",
      "OAuth",
      "Streamable HTTP",
      "documents:read",
      "Select your team before connecting.",
    ]) {
      expect(within(server).getByText(value)).toBeTruthy();
    }
    closeDialog();
    fireEvent.click(within(servers).getByRole("button", { name: "privateMcp" }));
    const redacted = screen.getByRole("dialog", { name: "privateMcp" });
    expect(within(redacted).getByText(/withheld because/i)).toBeTruthy();
    expect(redacted.textContent).not.toContain("private.example.test");
    closeDialog();
    fireEvent.click(within(servers).getByRole("button", { name: "minimalMcp" }));
    expect(
      within(screen.getByRole("dialog", { name: "minimalMcp" })).getByText(
        /Connection details are not included/,
      ),
    ).toBeTruthy();
    closeDialog();

    const dialog = openVersions();
    expect(
      within(within(dialog).getByRole("tablist", { name: "Plugin detail tabs" }))
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Activity", "Configuration", "Compatibility", "Versions"]);
    fireEvent.click(within(dialog).getByRole("tab", { name: "Compatibility" }));
    expect(screen.getByText("OpenClaw plugin API")).toBeTruthy();
    expect(screen.getByText("^2.0.0")).toBeTruthy();
    expect(screen.queryByText("EXAMPLE_PLUGIN_API_KEY")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Configuration" }));
    expect(screen.getByText("EXAMPLE_PLUGIN_API_KEY")).toBeTruthy();
    expect(screen.getByText("Required")).toBeTruthy();
    expect(screen.getByText("Sensitive")).toBeTruthy();

    closeDialog();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Deep research assistant.")).toBeTruthy();
    expect(fetchPackageFile).not.toHaveBeenCalled();

    const skillRow = screen.getByRole("button", { name: "Preview research" });
    expect(skillRow.tagName).toBe("BUTTON");
    fireEvent.click(skillRow);

    await waitFor(() => {
      expect(fetchPackageFile).toHaveBeenCalledWith(
        "example-ai-plugin",
        "skills/research/SKILL.md",
        "1.2.3",
      );
    });
    const preview = screen.getByRole("dialog", { name: "research" });
    expect(within(preview).getByText("@example-publisher")).toBeTruthy();
    expect(
      await within(preview).findByText(/Compare the original sources before summarizing/),
    ).toBeTruthy();
    expect(within(preview).getByRole("heading", { level: 1, name: "Research" })).toBeTruthy();
    expect(preview.textContent).not.toContain("name: research");
    expect(preview.textContent).not.toContain("Collect and verify source material.");
  });

  it("keeps loaded releases and allows retry when loading more fails", async () => {
    loaderDataMock = {
      ...loaderDataMock,
      versions: {
        items: [
          {
            version: "2.0.0",
            createdAt: 2,
            changelog: "Current page",
            distTags: ["latest"],
          },
        ],
        nextCursor: "versions:next",
      },
    };
    vi.mocked(fetchPackageVersions)
      .mockRejectedValueOnce(new Error("versions unavailable"))
      .mockResolvedValueOnce({
        items: [
          {
            version: "1.0.0",
            createdAt: 1,
            changelog: "Loaded after retry",
            distTags: [],
          },
        ],
        nextCursor: null,
      });

    render(<DetailPage />);
    openVersions();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    });

    openRelease("2.0.0");
    expect(screen.getByText("Current page")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(
      "Could not load more releases. Try again.",
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    });

    expect(fetchPackageVersions).toHaveBeenLastCalledWith("demo-plugin", {
      cursor: "versions:next",
      limit: 20,
      signal: expect.any(AbortSignal),
    });
    openRelease("1.0.0");
    expect(screen.getByText("Loaded after retry")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ignores a pending release page after navigating to another plugin", async () => {
    let resolvePendingPage!: (page: Awaited<ReturnType<typeof fetchPackageVersions>>) => void;
    const pendingPage = new Promise<Awaited<ReturnType<typeof fetchPackageVersions>>>((resolve) => {
      resolvePendingPage = resolve;
    });
    loaderDataMock = {
      ...loaderDataMock,
      versions: {
        items: [
          {
            version: "2.0.0",
            createdAt: 2,
            changelog: "First plugin release",
            distTags: ["latest"],
          },
        ],
        nextCursor: "versions:next",
      },
    };
    vi.mocked(fetchPackageVersions).mockReturnValueOnce(pendingPage);
    const { rerender } = render(<DetailPage />);
    openVersions();
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    loaderDataMock = {
      ...loaderDataMock,
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          name: "second-plugin",
          displayName: "Second Plugin",
        },
        owner: null,
      },
      versions: {
        items: [
          {
            version: "3.0.0",
            createdAt: 3,
            changelog: "Second plugin release",
            distTags: ["latest"],
          },
        ],
        nextCursor: null,
      },
    };
    paramsMock = { name: "second-plugin" };
    pathnameMock = "/plugins/second-plugin";
    rerender(<DetailPage />);

    await act(async () => {
      resolvePendingPage({
        items: [
          {
            version: "1.0.0",
            createdAt: 1,
            changelog: "Stale first plugin release",
            distTags: [],
          },
        ],
        nextCursor: null,
      });
    });

    openRelease("3.0.0");
    expect(screen.getByText("Second plugin release")).toBeTruthy();
    expect(screen.queryByText("Stale first plugin release")).toBeNull();
  });

  it.each(["Activity", "Configuration", "Compatibility"])(
    "opens release details directly on the %s hash without loading versions",
    async (tab) => {
      loaderDataMock.version = {
        package: null,
        version: {
          version: "1.0.0",
          createdAt: 1,
          changelog: "First release",
          files: [],
          pluginManifestSummary: {
            schemaVersion: 1,
            compatibility: { pluginApiRange: "^2.0.0" },
            configFields: [{ name: "MODEL", required: false, sensitive: false }],
            bundledSkills: [],
            mcpServers: [],
          },
        },
      };
      loaderDataMock.versions = undefined;
      window.history.replaceState(null, "", "#" + tab.toLowerCase());
      render(<DetailPage />);
      const dialog = await screen.findByRole("dialog", { name: "Release details" });
      expect(within(dialog).getByRole("tab", { name: tab, selected: true })).toBeTruthy();
      expect(fetchPackageVersions).not.toHaveBeenCalled();
      closeDialog();
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("opens release history in release details from the versions hash", async () => {
    window.location.hash = "#versions";
    loaderDataMock = {
      ...loaderDataMock,
      versions: undefined,
    };
    vi.mocked(fetchPackageVersions).mockResolvedValueOnce({
      items: [
        {
          version: "1.0.0",
          createdAt: 1,
          changelog: "Initial release",
          distTags: ["latest"],
        },
      ],
      nextCursor: null,
    });

    render(<DetailPage />);
    const dialog = await screen.findByRole("dialog", { name: "Release details" });
    expect(within(dialog).getByRole("tab", { name: "Versions", selected: true })).toBeTruthy();
    await within(dialog).findByRole("button", { name: "Show changelog for v1.0.0" });
    expect(fetchPackageVersions).toHaveBeenCalledTimes(1);
    openRelease("1.0.0");
    expect(screen.getByText("Initial release")).toBeTruthy();
  });

  it("keeps the first render on README when the URL hash targets versions", async () => {
    window.location.hash = "#versions";
    loaderDataMock = {
      ...loaderDataMock,
      versions: {
        items: [
          {
            version: "1.0.0",
            createdAt: 1,
            changelog: "Initial release",
            distTags: ["latest"],
          },
        ],
        nextCursor: null,
      },
      readme: "SSR README",
    };
    const { renderToString } = createRequire(`${process.cwd()}/package.json`)(
      "react-dom/server",
    ) as {
      renderToString: (node: ReactNode) => string;
    };

    const html = renderToString(<DetailPage />);

    expect(html).toContain("SSR README");
    expect(html).not.toContain("Initial release");
  });

  it("keeps the versions tab available for empty active release histories", async () => {
    render(<DetailPage />);
    openVersions();

    expect(screen.getByText("No active releases are available.")).toBeTruthy();
  });

  it("distinguishes unavailable release history from an empty history", async () => {
    loaderDataMock = {
      ...loaderDataMock,
      versions: null,
    };

    render(<DetailPage />);
    openVersions();

    expect(screen.getByText("Release history is temporarily unavailable.")).toBeTruthy();
    expect(screen.queryByText("No active releases are available.")).toBeNull();
  });

  it("links the publisher byline to the canonical owner profile", async () => {
    loaderDataMock = {
      ...loaderDataMock,
      detail: {
        package: loaderDataMock.detail.package,
        owner: { handle: "openclaw", displayName: "OpenClaw", image: null },
      },
    };

    render(<DetailPage />);
    const publisher = screen.getByRole("link", { name: /openclaw/i });
    expect(publisher.closest(".catalog-detail__publisher")).toBeTruthy();
    expect(publisher.getAttribute("href")).toBe("/openclaw");
  });

  it("uses Plugins and the display name for scoped package breadcrumbs", async () => {
    loaderDataMock = {
      ...loaderDataMock,
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          name: "@openclaw/firecrawl-plugin",
          displayName: "OpenClaw Firecrawl Plugin",
        },
        owner: { handle: "openclaw", displayName: "OpenClaw", image: null },
      },
    };

    render(<DetailPage />);
    const breadcrumb = screen.getByRole("navigation", { name: /breadcrumb/i });
    expect(within(breadcrumb).getByRole("link", { name: "Plugins" }).getAttribute("href")).toBe(
      "/plugins",
    );
    expect(within(breadcrumb).getByText("OpenClaw Firecrawl Plugin")).toBeTruthy();
    expect(within(breadcrumb).queryByRole("link", { name: /^openclaw$/i })).toBeNull();
  });

  it.each([null, { handle: "openclaw", displayName: "OpenClaw", image: null }])(
    "keeps explicit package endorsements visible with owner %j",
    async (owner) => {
      loaderDataMock = {
        ...loaderDataMock,
        detail: {
          package: {
            ...loaderDataMock.detail.package!,
            channel: "official",
            isOfficial: true,
          },
          owner,
        },
      };

      const { container } = render(<DetailPage />);
      const publisher = container.querySelector<HTMLElement>(".catalog-detail__publisher");
      expect(publisher).toBeTruthy();
      expect(within(publisher!).getByLabelText("Official")).toBeTruthy();
    },
  );

  it("renders plugin activity skeletons while graphs load", async () => {
    loaderDataMock = {
      ...loaderDataMock,
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          latestVersion: "1.0.0",
          stats: { downloads: 1_234, installs: 9, stars: 0, versions: 1 },
        },
        owner: null,
      },
    };
    render(<DetailPage />);
    const dialog = openActivity();
    expect(within(dialog).getByRole("tab", { name: "Activity", selected: true })).toBeTruthy();
    expect(within(dialog).queryByText("30-day Installs")).toBeNull();
    expect(dialog.querySelectorAll(".metric-trend-card-skeleton")).toHaveLength(1);
    expect(screen.queryByRole("img", { name: "Daily installs over the last 30 days" })).toBeNull();
  });

  it("renders the plugin 30-day downloads graph from a deferred activity query", async () => {
    loaderDataMock = {
      ...loaderDataMock,
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          latestVersion: "1.0.0",
          stats: { downloads: 1_234, installs: 9, stars: 0, versions: 1 },
        },
        owner: {
          handle: "demo-owner",
          displayName: "Demo Owner",
          image: null,
        },
      },
    };
    convexQueryMock.mockResolvedValueOnce({
      downloads: {
        range: "daily",
        days: 30,
        total: 14,
        points: [
          { day: 20_451, value: 2 },
          { day: 20_452, value: 1 },
          { day: 20_453, value: 0 },
          { day: 20_454, value: 5 },
          { day: 20_455, value: 3 },
          { day: 20_456, value: 0 },
          { day: 20_457, value: 3 },
        ],
      },
    });

    render(<DetailPage />);

    const rail = within(screen.getByLabelText("Plugin metadata"));
    expect(rail.getByText("Downloads")).toBeTruthy();
    expect(rail.queryByText("Code Plugin")).toBeNull();
    expect(rail.queryByRole("img", { name: "Daily downloads over the last 30 days" })).toBeNull();
    const activity = within(openActivity());
    expect(activity.getByText(/code plugin/i)).toBeTruthy();
    expect(
      await activity.findByRole("img", { name: "Daily downloads over the last 30 days" }),
    ).toBeTruthy();
    expect(activity.getByText("14")).toBeTruthy();
    expect(screen.queryByText("30-day Installs")).toBeNull();
    expect(screen.queryByRole("img", { name: "Daily installs over the last 30 days" })).toBeNull();
    expect(screen.getByRole("img", { name: "Daily downloads over the last 30 days" })).toBeTruthy();
    expect(
      convexQueryMock.mock.calls.some(([query, args]) => {
        return (
          getFunctionName(query as never) === "packages:getActivityTrendForName" &&
          typeof args === "object" &&
          args !== null &&
          "name" in args &&
          args.name === "demo-plugin" &&
          "endDay" in args &&
          typeof args.endDay === "number"
        );
      }),
    ).toBe(true);
    expect(
      useQueryMock.mock.calls.some(
        ([query]) => getFunctionName(query as never) === "packages:getActivityTrendForName",
      ),
    ).toBe(false);
  });

  it("falls back to all-time plugin stats when activity graphs are unavailable", async () => {
    loaderDataMock = {
      ...loaderDataMock,
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          latestVersion: "1.0.0",
          stats: { downloads: 1_234, installs: 9, stars: 0, versions: 1 },
        },
        owner: null,
      },
    };
    convexQueryMock.mockResolvedValueOnce(null);
    render(<DetailPage />);
    const metadata = screen.getByLabelText("Plugin metadata");
    const dialog = openActivity();
    await waitFor(() => expect(dialog.querySelector(".metric-trend-card-skeleton")).toBeNull());
    expect(within(dialog).getByText("1.2k")).toBeTruthy();
    expect(
      within(dialog).queryByRole("img", { name: "Daily downloads over the last 30 days" }),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("img", { name: "Daily installs over the last 30 days" }),
    ).toBeNull();
    expect(within(dialog).getByRole("link", { name: "Download" })).toBeTruthy();
    closeDialog();
    expect(within(metadata).getByText("Downloads")).toBeTruthy();
    expect(within(metadata).queryByRole("link", { name: "Download" })).toBeNull();
  });

  it("shows plugin settings when the viewer can manage the plugin", async () => {
    useAuthStatusMock.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      me: { _id: "users:1", role: "moderator" },
    });
    useQueryMock.mockReturnValue({
      package: { _id: "packages:1", name: "demo-plugin", displayName: "Demo Plugin" },
      latestRelease: { _id: "packageReleases:1" },
    });
    loaderDataMock = {
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          latestVersion: "1.0.0",
        },
        owner: { handle: "demo-owner", displayName: "Demo Owner", image: null },
      },
      version: {
        package: {
          name: "demo-plugin",
          displayName: "Demo Plugin",
          family: "code-plugin",
        },
        version: {
          version: "1.0.0",
          createdAt: 1,
          changelog: "Initial release",
          distTags: ["latest"],
          files: [],
          compatibility: null,
          verification: null,
          sha256hash: null,
          llmAnalysis: null,
        },
      },
      versions: emptyVersions,
      readme: null,
      rateLimited: null,
    };

    render(<DetailPage />);

    const newVersionLink = screen.getByRole("link", { name: "New version" });
    expect(within(openVersions()).getByRole("link", { name: "Download" })).toBeTruthy();
    closeDialog();
    expect(newVersionLink.getAttribute("href")).toBe(
      "/plugins/publish?ownerHandle=demo-owner&name=demo-plugin&displayName=Demo+Plugin",
    );
    expect(screen.queryByRole("link", { name: /settings/i })).toBeNull();
    expect(useQueryMock).toHaveBeenCalledWith(expect.anything(), {
      name: "demo-plugin",
      candidateNames: ["@openclaw/demo-plugin", "demo-plugin"],
    });
  });

  it.each([true, false])(
    "keeps inspector failure as an explicit Error value without changing management permission (%s)",
    async (canManage) => {
      const error = new Error("Function execution timed out (maximum duration: 1s)");
      useAuthStatusMock.mockReturnValue({
        isAuthenticated: true,
        isLoading: false,
        me: { _id: "users:viewer", role: "user" },
      });
      useQueryMock.mockImplementation((query: unknown) => {
        const name = getFunctionName(query as never);
        if (name === "packages:getPackageInspectorValidationSummaryPublic") throw error;
        if (name === "packages:getManageContext") {
          return canManage
            ? {
                package: {
                  _id: "packages:1",
                  name: "demo-plugin",
                  displayName: "Demo Plugin",
                },
                latestRelease: { _id: "packageReleases:1", version: "1.0.0" },
              }
            : null;
        }
        return undefined;
      });
      render(<DetailPage />);

      expect(screen.getByRole("heading", { name: /^Demo Plugin$/ })).toBeTruthy();
      expect(screen.getByText(/Compatibility details are temporarily unavailable/)).toBeTruthy();
      expect(screen.queryByText("Something went wrong")).toBeNull();
      expect(Boolean(screen.queryByRole("link", { name: "New version" }))).toBe(canManage);
      expect(useQueriesMock).toHaveBeenCalledWith({
        validationSummary: {
          query: expect.anything(),
          args: { name: "demo-plugin" },
        },
      });
      expect(
        useQueriesMock.mock.results.some(
          (result) => result.type === "return" && result.value.validationSummary === error,
        ),
      ).toBe(true);
    },
  );

  it("hides plugin settings when the viewer cannot manage the plugin", async () => {
    useAuthStatusMock.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      me: { _id: "users:1", role: "user" },
    });
    useQueryMock.mockReturnValue(null);

    render(<DetailPage />);

    expect(screen.queryByRole("link", { name: "New version" })).toBeNull();
    expect(screen.queryByRole("link", { name: /settings/i })).toBeNull();
  });

  it("lets plugin owners delete a non-latest release and invalidates route metadata", async () => {
    const deleteOwnedRelease = vi.fn().mockResolvedValue({ ok: true });
    useMutationMock.mockImplementation((mutation) =>
      getFunctionName(mutation) === "packages:deleteOwnedRelease" ? deleteOwnedRelease : vi.fn(),
    );
    useAuthStatusMock.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      me: { _id: "users:owner", role: "user" },
    });
    useQueryMock.mockImplementation((query: unknown) => {
      const name = getFunctionName(query as never);
      if (name === "packages:getManageContext") {
        return {
          package: { _id: "packages:1", name: "demo-plugin", displayName: "Demo Plugin" },
          latestRelease: { _id: "packageReleases:latest", version: "2.0.0" },
        };
      }
      if (name === "packages:canDeleteVersions") return true;
      return null;
    });
    loaderDataMock = {
      ...loaderDataMock,
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          latestVersion: "2.0.0",
        },
        owner: { handle: "demo-owner", displayName: "Demo Owner", image: null },
      },
      versions: {
        items: [
          {
            version: "2.0.0",
            createdAt: 2,
            changelog: "Current plugin release",
            distTags: ["latest"],
          },
          {
            version: "1.0.0",
            createdAt: 1,
            changelog: "Older plugin release",
            distTags: [],
          },
        ],
        nextCursor: null,
      },
    };

    render(<DetailPage />);
    expect(
      useQueryMock.mock.calls
        .filter(([query]) => getFunctionName(query as never) === "packages:canDeleteVersions")
        .at(-1)?.[1],
    ).toBe("skip");
    openVersions();
    await waitFor(() =>
      expect(
        useQueryMock.mock.calls.some(
          ([query, args]) =>
            getFunctionName(query as never) === "packages:canDeleteVersions" && args !== "skip",
        ),
      ).toBe(true),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete version 1.0.0" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete version" }));

    await waitFor(() => {
      expect(deleteOwnedRelease).toHaveBeenCalledWith({
        name: "demo-plugin",
        version: "1.0.0",
      });
      expect(screen.queryByText("Older plugin release")).toBeNull();
      expect(routerInvalidateMock).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps plugin Delete hidden from staff-only managers", async () => {
    useAuthStatusMock.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      me: { _id: "users:moderator", role: "moderator" },
    });
    useQueryMock.mockImplementation((query: unknown) => {
      const name = getFunctionName(query as never);
      if (name === "packages:getManageContext") {
        return {
          package: { _id: "packages:1", name: "demo-plugin", displayName: "Demo Plugin" },
          latestRelease: { _id: "packageReleases:latest", version: "2.0.0" },
        };
      }
      if (name === "packages:canDeleteVersions") return false;
      return null;
    });
    loaderDataMock = {
      ...loaderDataMock,
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          latestVersion: "2.0.0",
        },
        owner: { handle: "demo-owner", displayName: "Demo Owner", image: null },
      },
      versions: {
        items: [
          {
            version: "2.0.0",
            createdAt: 2,
            changelog: "Current plugin release",
            distTags: ["latest"],
          },
          {
            version: "1.0.0",
            createdAt: 1,
            changelog: "Older plugin release",
            distTags: [],
          },
        ],
        nextCursor: null,
      },
    };

    render(<DetailPage />);
    expect(screen.getByRole("link", { name: "New version" })).toBeTruthy();
    openVersions();
    expect(screen.queryByRole("button", { name: /Delete version/ })).toBeNull();
    expect(
      useQueryMock.mock.calls.some(
        ([query]) => getFunctionName(query as never) === "packages:canDeleteVersions",
      ),
    ).toBe(true);
  });

  it("checks plugin management when a dev viewer exists without a Convex auth session", async () => {
    useAuthStatusMock.mockReturnValue({
      isAuthenticated: false,
      isLoading: false,
      me: { _id: "users:1", role: "user" },
    });
    useQueryMock.mockReturnValue({
      package: { _id: "packages:1", name: "demo-plugin", displayName: "Demo Plugin" },
      latestRelease: { _id: "packageReleases:1" },
    });
    loaderDataMock = {
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          latestVersion: "1.0.0",
        },
        owner: { handle: "demo-owner", displayName: "Demo Owner", image: null },
      },
      version: null,
      versions: emptyVersions,
      readme: null,
      rateLimited: null,
    };

    render(<DetailPage />);

    expect(useQueryMock).toHaveBeenCalledWith(expect.anything(), {
      name: "demo-plugin",
      candidateNames: ["@openclaw/demo-plugin", "demo-plugin"],
    });
    expect(screen.getByRole("link", { name: "New version" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /settings/i })).toBeNull();
  });

  it.each([
    { publisher: "trusted workflow", trusted: true, hasProvenance: false },
    { publisher: "manual", trusted: false, hasProvenance: true },
    { publisher: "legacy", trusted: false, hasProvenance: false },
  ])("shows release publisher metadata for a $publisher release", ({ trusted, hasProvenance }) => {
    loaderDataMock.detail.package!.latestVersion = "1.0.0";
    loaderDataMock.version = {
      package: null,
      version: {
        version: "1.0.0",
        createdAt: 1,
        changelog: "Initial release",
        files: [],
        verification: {
          tier: hasProvenance ? "provenance-verified" : "source-linked",
          scope: "artifact-only",
          sourceRepo: "demo-owner/demo-plugin",
          hasProvenance,
        },
        ...(trusted && {
          publication: {
            kind: "github-actions" as const,
            repository: "publisher/release-tools",
            workflow: "release.yml",
            runId: "12345",
          },
        }),
      },
    };

    render(<DetailPage />);

    const metadata = within(screen.getByRole("group", { name: "Plugin metadata" }));
    expect(metadata.getByText("1.0.0")).toBeTruthy();
    const label = metadata.queryByText("Published via trusted GitHub Actions");
    const run = metadata.queryByRole("link", { name: /release\.yml.*run/i });
    if (trusted) {
      expect(label).toBeTruthy();
      expect(run?.getAttribute("href")).toBe(
        "https://github.com/publisher/release-tools/actions/runs/12345",
      );
    } else {
      expect(label).toBeNull();
      expect(run).toBeNull();
    }
  });

  it.each([
    {
      links: {
        homepage: "https://example.test/",
        privacyPolicyUrl: "https://example.test/privacy/",
        termsOfServiceUrl: "https://example.test/terms/",
      },
      names: ["example.test", "example.test/privacy", "example.test/terms"],
      rows: ["Website", "Privacy Policy", "Terms of Service"],
    },
    {
      links: { privacyPolicyUrl: "https://example.test/privacy?lang=en#policy" },
      names: ["example.test/privacy?lang=en#policy"],
      rows: ["Privacy Policy"],
    },
  ])("shows only declared service links, after Topics: $rows", ({ links, names, rows }) => {
    loaderDataMock.detail.package!.topics = ["search"];
    loaderDataMock.detail.package!.latestVersion = "1.0.0";
    loaderDataMock.version = {
      package: null,
      version: {
        version: "1.0.0",
        createdAt: 1,
        changelog: "",
        files: [],
        pluginManifestSummary: {
          schemaVersion: 1,
          configFields: [],
          mcpServers: [],
          bundledSkills: [],
          ...links,
        },
      },
    };

    render(<DetailPage />);
    const rail = within(screen.getByLabelText("Plugin metadata"));
    const terms = rail.getAllByRole("term").map((term) => term.textContent?.trim());
    expect(terms.slice(terms.indexOf("Topics"))).toEqual(["Topics", ...rows]);
    for (const [index, href] of Object.values(links).entries()) {
      const link = rail.getByRole("link", { name: names[index] });
      expect(link.getAttribute("href")).toBe(href);
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer nofollow");
    }
  });

  it.each([
    ["clean", "Clean"],
    ["suspicious", "Review"],
  ] as const)(
    "renders the %s audit verdict with ordered plugin metadata",
    async (status, verdict) => {
      loaderDataMock = {
        detail: {
          ...loaderDataMock.detail,
          package: {
            ...loaderDataMock.detail.package!,
            latestVersion: "1.0.0",
            categories: ["web"],
            topics: ["search"],
            stats: { downloads: 597, installs: 0, stars: 0, versions: 1 },
          },
        },
        version: {
          package: {
            name: "demo-plugin",
            displayName: "Demo Plugin",
            family: "code-plugin",
          },
          version: {
            version: "1.0.0",
            createdAt: 1,
            changelog: "Initial release",
            distTags: ["latest"],
            files: [],
            compatibility: null,
            verification: {
              tier: "source-linked",
              scope: "artifact-only",
              scanStatus: status,
              sourceRepo: "demo-owner/demo-plugin",
            },
            sha256hash: "a".repeat(64),
            llmAnalysis: {
              status,
              verdict: status,
              summary: "Looks safe.",
              checkedAt: 1,
            },
          },
        },
        versions: emptyVersions,
        readme: null,
        rateLimited: null,
      };

      render(<DetailPage />);

      const metadata = screen.getByLabelText("Plugin metadata");
      expect(
        within(metadata)
          .getAllByRole("term")
          .map((term) => term.textContent?.trim()),
      ).toEqual([
        "Security audit",
        "Version",
        "Updated",
        "Published",
        "Downloads",
        "Categories",
        "Repository",
        "Topics",
      ]);
      const audit = within(metadata).getByRole("link", {
        name: new RegExp(`View Security Audit.*${verdict}`, "i"),
      });
      expect(audit.textContent?.trim()).toBe(verdict);
      expect(within(metadata).queryByText(/^Audit$/i)).toBeNull();
      expect(audit.getAttribute("href")).toBe("/plugins/demo-plugin/security-audit");
      expect(
        within(metadata).getByRole("button", {
          name: "Security checks for vulnerabilities and agentic risk",
        }),
      ).toBeTruthy();
      expect(within(metadata).getByText("1.0.0", { exact: true })).toBeTruthy();
      expect(within(metadata).getByText("597")).toBeTruthy();
      expect(
        within(metadata)
          .getByRole("link", { name: /demo-plugin/i })
          .getAttribute("href"),
      ).toBe("https://github.com/demo-owner/demo-plugin");
      expect(screen.queryByText("Looks safe.")).toBeNull();
    },
  );

  it("does not render owner-only plugin scanner rerun state in the detail security summary", async () => {
    useAuthStatusMock.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      me: { _id: "users:1" },
    });
    useQueryMock.mockReturnValue(null);
    loaderDataMock = {
      detail: loaderDataMock.detail,
      version: {
        package: {
          name: "demo-plugin",
          displayName: "Demo Plugin",
          family: "code-plugin",
        },
        version: {
          version: "1.0.0",
          createdAt: 1,
          changelog: "Initial release",
          distTags: ["latest"],
          files: [],
          compatibility: null,
          verification: null,
          sha256hash: "a".repeat(64),
          llmAnalysis: null,
        },
      },
      versions: emptyVersions,
      readme: null,
      rateLimited: null,
    };

    render(<DetailPage />);

    expect(screen.queryByRole("button", { name: "Rescan" })).toBeNull();
    expect(screen.queryByText(/rescans/i)).toBeNull();
  });

  it("renders ClawPack artifact details and uses the artifact download route", async () => {
    loaderDataMock.detail.package!.ownerHandle = "maker";
    loaderDataMock = {
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          latestVersion: "1.0.0",
          artifact: {
            kind: "npm-pack",
            sha256: "a".repeat(64),
            size: 2048,
            format: "tgz",
            npmIntegrity: "sha512-demo",
            npmShasum: "b".repeat(40),
            npmTarballName: "demo-plugin-1.0.0.tgz",
            npmFileCount: 3,
          },
        },
        owner: null,
      },
      version: {
        package: {
          name: "demo-plugin",
          displayName: "Demo Plugin",
          family: "code-plugin",
        },
        version: {
          version: "1.0.0",
          createdAt: 1,
          changelog: "Initial release",
          distTags: ["latest"],
          files: [],
          compatibility: null,
          verification: null,
          artifact: {
            kind: "npm-pack",
            sha256: "a".repeat(64),
            size: 2048,
            format: "tgz",
            npmIntegrity: "sha512-demo",
            npmShasum: "b".repeat(40),
            npmTarballName: "demo-plugin-1.0.0.tgz",
            npmFileCount: 3,
          },
          sha256hash: null,
          llmAnalysis: null,
        },
      },
      versions: emptyVersions,
      readme: null,
      rateLimited: null,
    };

    render(<DetailPage />);

    const dialog = openVersions();
    expect(within(dialog).getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
      "/api/v1/packages/demo-plugin/versions/1.0.0/artifact/download",
    );
    fireEvent.click(within(dialog).getByRole("tab", { name: "Compatibility" }));
    expect(within(dialog).getByText("ClawPack")).toBeTruthy();
    expect(within(dialog).getByText("demo-plugin-1.0.0.tgz")).toBeTruthy();
    expect(within(dialog).getByText("sha512-demo")).toBeTruthy();
    closeDialog();
    expect(openInstallMenu().querySelector("code")?.textContent).toBe(
      "openclaw plugins install @maker/demo-plugin",
    );
  });

  it("labels legacy ZIP plugin artifacts as compatibility risk", async () => {
    loaderDataMock = {
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          latestVersion: "1.0.0",
          artifact: {
            kind: "legacy-zip",
            sha256: "a".repeat(64),
            format: "zip",
          },
        },
        owner: null,
      },
      version: {
        package: {
          name: "demo-plugin",
          displayName: "Demo Plugin",
          family: "code-plugin",
        },
        version: {
          version: "1.0.0",
          createdAt: 1,
          changelog: "Initial release",
          distTags: ["latest"],
          files: [],
          compatibility: null,
          verification: null,
          artifact: {
            kind: "legacy-zip",
            sha256: "a".repeat(64),
            format: "zip",
          },
          sha256hash: null,
          llmAnalysis: null,
        },
      },
      versions: emptyVersions,
      readme: null,
      rateLimited: null,
    };

    render(<DetailPage />);

    const dialog = openVersions();
    expect(within(dialog).getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
      "/api/v1/packages/demo-plugin/download?version=1.0.0",
    );
    fireEvent.click(within(dialog).getByRole("tab", { name: "Compatibility" }));
    expect(within(dialog).getByText("Legacy ZIP")).toBeTruthy();
    expect(within(dialog).getByText(/legacy ZIP path/i)).toBeTruthy();
  });

  it("hides retirement notices, incompatibility alerts, and validation outputs from visitors", async () => {
    loaderDataMock.detail.package!.ownerHandle = "maker";
    useAuthStatusMock.mockReturnValue({
      isAuthenticated: false,
      isLoading: false,
      me: null,
    });
    useQueryMock.mockImplementation((query: unknown) => {
      const name = getFunctionName(query as never);
      if (name === "packages:getPackageInspectorValidationSummaryPublic") {
        return {
          findingCount: 1,
          errorCount: 1,
          warningCount: 0,
          incompatibleAfterOpenClawVersion: "0.9.0",
          apiRetirements: [
            {
              deprecatedApi: "readAcpSessionEntry",
              replacement: "readAcpSessionEntryAsync",
              removeAfter: "2026-12-31",
            },
          ],
        };
      }
      return null;
    });
    loaderDataMock = {
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          latestVersion: "1.0.0",
        },
        owner: null,
      },
      version: {
        package: {
          name: "demo-plugin",
          displayName: "Demo Plugin",
          family: "code-plugin",
        },
        version: {
          version: "1.0.0",
          createdAt: 1,
          changelog: "Initial release",
          distTags: ["latest"],
          files: [],
          compatibility: null,
          verification: null,
          artifact: null,
          sha256hash: null,
          llmAnalysis: null,
        },
      },
      versions: emptyVersions,
      readme: null,
      rateLimited: null,
    };

    render(<DetailPage />);

    expect(
      screen.queryByText("This plugin is incompatible with OpenClaw versions greater than 0.9.0."),
    ).toBeNull();
    expect(screen.queryByRole("region", { name: "OpenClaw API updates" })).toBeNull();
    expect(screen.queryByText("API details")).toBeNull();
    expect(getPluginHeader().getByRole("link", { name: "Install in OpenClaw" })).toBeTruthy();
    openVersions();
    expect(screen.queryByRole("tab", { name: /Validation/ })).toBeNull();
    expect(screen.queryByText("missing-expected-seam")).toBeNull();
  });

  it("shows validation outputs inline to plugin managers", async () => {
    useAuthStatusMock.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      me: { _id: "users:owner" },
    });
    useQueryMock.mockImplementation((query: unknown) => {
      const name = getFunctionName(query as never);
      if (name === "packages:getManageContext") {
        return {
          package: { name: "demo-plugin", displayName: "Demo Plugin" },
          latestRelease: { version: "1.0.0" },
        };
      }
      if (name === "packages:getPackageInspectorValidationSummaryPublic") {
        return {
          findingCount: 2,
          errorCount: 1,
          warningCount: 1,
          incompatibleAfterOpenClawVersion: "0.9.0",
        };
      }
      if (name === "packages:listPackageInspectorWarningsForManager") {
        return [
          {
            packageName: "demo-plugin",
            version: "1.0.0",
            findingKind: "warning",
            code: "legacy-before-agent-start",
            issueClass: "deprecation-warning",
            severity: "P2",
            message: "legacy before_agent_start hook is deprecated",
            evidence: ["src/index.ts:4"],
            inspectorVersion: "0.4.0",
            targetOpenClawVersion: "0.9.0",
            scanSource: "nightly",
            authorRemediation: {
              summary: "Replace the legacy before_agent_start hook with current prompt hooks.",
              docsUrl:
                "https://docs.openclaw.ai/clawhub/plugin-validation-fixes#legacy-before-agent-start",
            },
            createdAt: 1,
          },
          {
            packageName: "demo-plugin",
            version: "1.0.0",
            findingKind: "error",
            code: "missing-expected-seam",
            issueClass: "compatibility-error",
            severity: "P0",
            message: "registerTool is no longer available",
            evidence: ["dist/index.js:2"],
            inspectorVersion: "0.4.0",
            targetOpenClawVersion: "0.9.0",
            scanSource: "nightly",
            createdAt: 2,
          },
        ];
      }
      return null;
    });
    loaderDataMock = {
      detail: {
        package: {
          ...loaderDataMock.detail.package!,
          latestVersion: "1.0.0",
        },
        owner: null,
      },
      version: {
        package: {
          name: "demo-plugin",
          displayName: "Demo Plugin",
          family: "code-plugin",
        },
        version: {
          version: "1.0.0",
          createdAt: 1,
          changelog: "Initial release",
          distTags: ["latest"],
          files: [],
          compatibility: null,
          verification: null,
          artifact: null,
          sha256hash: null,
          llmAnalysis: null,
        },
      },
      versions: emptyVersions,
      readme: null,
      rateLimited: null,
    };
    window.location.hash = "#validation";

    render(<DetailPage />);

    expect(screen.getByRole("region", { name: "Validation" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Validation", level: 2 })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /Validation/ })).toBeNull();
    expect(screen.queryByRole("link", { name: "2 warnings" })).toBeNull();
    expect(screen.getByText("Validate locally before publishing")).toBeTruthy();
    expect(document.getElementById("validation-toolbar-cli")?.getAttribute("aria-labelledby")).toBe(
      "validation-toolbar-label",
    );
    const titleActions = document.querySelector(".plugin-validation-panel-title-actions");
    expect(titleActions?.querySelector(".plugin-validation-panel-stats")).toBeTruthy();
    expect(titleActions?.textContent).toMatch(/0 errors/);
    expect(titleActions?.textContent).toMatch(/1 warning/);
    expect(titleActions?.querySelector(".plugin-validation-panel-agent")).toBeNull();
    const validationToolbar = screen.getByRole("toolbar", { name: "Validation actions" });
    expect(
      within(validationToolbar).getByText(
        "clawhub package validate <path-to-plugin> --openclaw-version 0.9.0",
      ),
    ).toBeTruthy();
    const commandBlock = validationToolbar.querySelector(".plugin-validation-command-block");
    expect(commandBlock?.querySelector(".plugin-validation-toolbar-label")).toBeTruthy();
    expect(validationToolbar.querySelector(":scope > .plugin-validation-toolbar-label")).toBeNull();
    expect(validationToolbar.querySelector(".plugin-validation-toolbar-agent")).toBeTruthy();
    expect(
      within(validationToolbar as HTMLElement).getByRole("button", {
        name: "Copy fix instructions",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy validate command" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy fix instructions" })).toBeTruthy();
    expect(screen.getByText("Copy instructions")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Agent" })).toBeNull();
    expect(screen.getByText("legacy-before-agent-start")).toBeTruthy();
    expect(screen.getByText(/Deprecated API/)).toBeTruthy();
    expect(screen.queryByText(/Warning · Deprecated API · P2/)).toBeNull();
    expect(screen.queryByText("deprecation-warning")).toBeNull();
    expect(screen.queryByText("missing-expected-seam")).toBeNull();
    expect(screen.queryByText("registerTool is no longer available")).toBeNull();
    expect(screen.queryByText("Inspector")).toBeNull();
    expect(screen.queryByText("Scan")).toBeNull();
    expect(screen.getByRole("link", { name: "View fix guide ↗" }).getAttribute("href")).toBe(
      "https://docs.openclaw.ai/clawhub/plugin-validation-fixes#legacy-before-agent-start",
    );
    const validationRegion = screen.getByRole("region", { name: "Validation" });
    expect(within(validationRegion).getByText("Release")).toBeTruthy();
    expect(within(validationRegion).getByText("v1.0.0")).toBeTruthy();
    expect(within(validationRegion).getByText("Target")).toBeTruthy();
    expect(within(validationRegion).getByText("OpenClaw 0.9.0")).toBeTruthy();
    expect(
      within(validationRegion).getAllByText(
        "clawhub package validate <path-to-plugin> --openclaw-version 0.9.0",
      ),
    ).toHaveLength(2);
    expect(screen.getByText(/Legacy before_agent_start hook is deprecated\./)).toBeTruthy();
    expect(screen.getByText(/We found/)).toBeTruthy();
    expect(screen.queryByText(/Hey,/)).toBeNull();
    expect(screen.getByText("1 issue")).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "Validation" })).getByText("demo-plugin"),
    ).toBeTruthy();
    expect(screen.getByText(/version 1\.0\.0/)).toBeTruthy();
    expect(
      screen.getByText(/Review the findings below, apply the fix, and upload a new version\./),
    ).toBeTruthy();
  });

  it("does not show validation outputs to signed-out viewers when the hash changes", async () => {
    useQueryMock.mockImplementation((query: unknown) => {
      const name = getFunctionName(query as never);
      if (name === "packages:getPackageInspectorValidationSummaryPublic") {
        return {
          findingCount: 1,
          errorCount: 0,
          warningCount: 1,
          incompatibleAfterOpenClawVersion: null,
        };
      }
      return null;
    });

    render(<DetailPage />);
    expect(screen.queryByText("legacy-before-agent-start")).toBeNull();

    await act(async () => {
      window.location.hash = "#validation";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

    expect(screen.queryByText("legacy-before-agent-start")).toBeNull();
  });

  it("shows a retryable empty state when the detail lookup is rate limited", async () => {
    loaderDataMock = {
      detail: { package: null, owner: null },
      version: null,
      versions: emptyVersions,
      readme: null,
      rateLimited: {
        scope: "detail",
        retryAfterSeconds: 15,
      },
    };

    render(<DetailPage />);

    expect(screen.getByText("Plugin details are temporarily unavailable")).toBeTruthy();
    expect(screen.getByText(/Try again in about 15 seconds/i)).toBeTruthy();
  });

  it.each([false, true])(
    "renders a beta-only plugin's README (filtered first page: %s)",
    async (filteredFirstPage) => {
      const release = "0.1.0-beta.1";
      const readme = "# Beta plugin setup instructions";
      vi.mocked(fetchPackageDetail).mockResolvedValueOnce(loaderDataMock.detail);
      if (filteredFirstPage) {
        vi.mocked(fetchPackageVersions).mockResolvedValueOnce({ items: [], nextCursor: "next" });
      }
      vi.mocked(fetchPackageVersions).mockResolvedValueOnce({
        items: [{ version: release, createdAt: 1, changelog: "Initial beta", distTags: ["beta"] }],
        nextCursor: null,
      });
      vi.mocked(fetchPackageVersion).mockResolvedValueOnce({
        package: null,
        version: { version: release, createdAt: 1, changelog: "Initial beta", files: [] },
      });
      vi.mocked(fetchPackageFile).mockImplementation(async (_name, path, version) =>
        path === "README.md" && version === release ? readme : null,
      );

      loaderDataMock = await loadPluginDetail("demo-plugin");
      render(<DetailPage />);

      expect(screen.getByText(readme)).toBeTruthy();
      expect(screen.queryByText("No README available")).toBeNull();
      expect(loaderDataMock.detail.package?.latestVersion).toBeNull();
      expect(loaderDataMock.version?.version?.version).toBe(release);
    },
  );

  it("keeps an empty plugin page when no published release exists", async () => {
    vi.mocked(fetchPackageDetail).mockResolvedValueOnce(loaderDataMock.detail);
    vi.mocked(fetchPackageFile).mockResolvedValueOnce(null);

    const result = await loadPluginDetail("demo-plugin");

    expect(result.version).toBeNull();
    expect(result.readme).toBeNull();
    expect(fetchPackageVersion).not.toHaveBeenCalled();
    expect(fetchPackageFile).not.toHaveBeenCalled();
  });

  it("keeps plugin details when fallback release discovery is rate limited", async () => {
    vi.mocked(fetchPackageDetail).mockResolvedValueOnce(loaderDataMock.detail);
    vi.mocked(fetchPackageFile).mockResolvedValueOnce(null);
    vi.mocked(fetchPackageVersions).mockRejectedValueOnce({ status: 429, retryAfterSeconds: 11 });

    const result = await loadPluginDetail("demo-plugin");

    expect(result.detail.package?.name).toBe("demo-plugin");
    expect(result.readme).toBeNull();
    expect(result.rateLimited).toEqual({ scope: "metadata", retryAfterSeconds: 11 });
  });

  it("downgrades rate-limited README/version fetches into partial detail data", async () => {
    const fetchPackageDetailMock = vi.mocked(fetchPackageDetail);
    const fetchPackageFileMock = vi.mocked(fetchPackageFile);
    const fetchPackageVersionMock = vi.mocked(fetchPackageVersion);

    fetchPackageDetailMock.mockResolvedValueOnce({
      package: {
        name: "demo-plugin",
        displayName: "Demo Plugin",
        family: "code-plugin",
        channel: "community",
        isOfficial: false,
        summary: "Demo summary",
        latestVersion: "1.0.0",
        createdAt: 1,
        updatedAt: 1,
        tags: {},
        compatibility: null,
        verification: null,
      },
      owner: null,
    });
    fetchPackageFileMock.mockRejectedValueOnce({ status: 429, retryAfterSeconds: 11 });
    fetchPackageVersionMock.mockRejectedValueOnce({ status: 429, retryAfterSeconds: 11 });

    const result = await loadPluginDetail("demo-plugin");

    expect(result.detail.package?.name).toBe("demo-plugin");
    expect(result.readme).toBeNull();
    expect(result.version).toBeNull();
    expect(result.versions).toBeUndefined();
    expect(fetchPackageVersions).not.toHaveBeenCalled();
    expect(result.rateLimited).toEqual({
      scope: "metadata",
      retryAfterSeconds: 11,
    });
  });

  it("keeps plugin detail available when active release history is unavailable", async () => {
    vi.mocked(fetchPackageDetail).mockResolvedValueOnce({
      package: {
        ...loaderDataMock.detail.package!,
        latestVersion: "1.0.0",
      },
      owner: null,
    });
    vi.mocked(fetchPackageVersion).mockResolvedValueOnce({ package: null, version: null });
    vi.mocked(fetchPackageFile).mockResolvedValueOnce("README");
    const result = await loadPluginDetail("demo-plugin");

    expect(result.readme).toBe("README");
    expect(result.version).toEqual({ package: null, version: null });
    expect(result.versions).toBeUndefined();
    expect(fetchPackageVersions).not.toHaveBeenCalled();
    expect(result.rateLimited).toBeNull();
  });

  it("keeps latest version and README when active release history is rate limited", async () => {
    const latestVersion = { package: null, version: null };

    vi.mocked(fetchPackageDetail).mockResolvedValueOnce({
      package: {
        ...loaderDataMock.detail.package!,
        latestVersion: "1.0.0",
      },
      owner: null,
    });
    vi.mocked(fetchPackageVersion).mockResolvedValueOnce(latestVersion);
    vi.mocked(fetchPackageFile).mockResolvedValueOnce("README");
    const result = await loadPluginDetail("demo-plugin");

    expect(result.version).toBe(latestVersion);
    expect(result.readme).toBe("README");
    expect(result.versions).toBeUndefined();
    expect(fetchPackageVersions).not.toHaveBeenCalled();
    expect(result.rateLimited).toBeNull();
  });
});
