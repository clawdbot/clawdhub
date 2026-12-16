/* @vitest-environment jsdom */

import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { PackageListItem } from "../lib/packageApi";
import { PluginListItem, PluginResultItems } from "./PluginListItem";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...props }: { children?: ReactNode; to?: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

describe("PluginListItem", () => {
  it("links catalog rows to verified IDs, using a public shortcut only when discovery confirms it", async () => {
    const first = makePlugin({ name: "@local/official-package", displayName: "Official package" });
    const second = makePlugin({ name: "other-package", displayName: "Other package" });
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({
        status: "success",
        logLines: [],
        value: [
          {
            name: first.name,
            ownerHandle: "local",
            officialId: "short-official",
            routeId: "short-official",
          },
          { name: second.name, ownerHandle: "local", officialId: null, routeId: "short-other" },
        ],
      }),
    );
    vi.stubEnv("VITE_CONVEX_URL", "https://test.convex.cloud");
    vi.stubGlobal("fetch", fetcher);
    try {
      await act(async () => render(<PluginResultItems items={[first, second]} />));
      expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
        "/plugins/short-official",
        "/local/plugins/short-other",
      ]);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });
  it.each(["list", "card"] as const)(
    "uses the packaged Template icon in %s and falls back to the Blobster, never the publisher",
    (variant) => {
      const icon = "/api/v1/skill-icons/" + "a".repeat(64);
      const { container } = render(
        <PluginListItem
          item={{
            ...makePlugin({ icon, ownerImage: "https://example.test/publisher.png" }),
            family: "template",
          }}
          itemKind="template"
          href="/local/templates/demo"
          variant={variant}
        />,
      );
      const image = container.querySelector(".marketplace-icon img");
      expect(image?.getAttribute("src")).toBe(icon);
      fireEvent.error(image!);
      expect(container.querySelector(".marketplace-icon img")).toBeNull();
      expect(container.querySelector(".marketplace-icon-template svg")).toBeTruthy();
    },
  );

  it.each(["list", "card"] as const)(
    "shows the Blobster instead of a publisher photo in Template %s rows",
    (variant) => {
      const { container } = render(
        <PluginListItem
          item={{
            ...makePlugin({ ownerImage: "https://example.test/publisher.png" }),
            family: "template",
          }}
          itemKind="template"
          href="/local/templates/demo"
          variant={variant}
        />,
      );
      expect(container.querySelector(".marketplace-icon img")).toBeNull();
      expect(
        container.querySelectorAll(".marketplace-icon svg circle[fill='currentColor']"),
      ).toHaveLength(2);
    },
  );

  it("shows theme-only packs as grid cards with a preview and one chip per theme", () => {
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
    const chip = {
      background: "#061009",
      foreground: "#e1f1e5",
      accent: "#243e2c",
      primary: "#e6c178",
    };
    const pack = (name: string) =>
      makePlugin({
        name,
        displayName: name,
        ownerHandle: "jjjhenriksen",
        themePreview: { id: "night", name: "Night", dark: palette },
        themeChips: [
          { id: "night", name: "Night", dark: chip },
          { id: "day", name: "Day", light: chip },
        ],
      });
    const { container } = render(
      <PluginResultItems
        items={[pack("Nautical"), pack("Travel"), makePlugin(), pack("Artemis")]}
      />,
    );
    // Consecutive packs share one grid; the ordinary plugin keeps its list row in order.
    const grids = container.querySelectorAll(".theme-pack-grid");
    expect(Array.from(grids, (grid) => grid.children.length)).toEqual([2, 1]);
    expect(container.querySelectorAll(".skill-list-item")).toHaveLength(1);
    expect(screen.getAllByText("by @jjjhenriksen")).toHaveLength(3);
    expect(screen.getAllByRole("figure", { name: "Night theme preview, dark mode" })).toHaveLength(
      3,
    );
    const chips = screen.getAllByRole("list", { name: "Themes in this pack" })[0]!.children;
    expect(Array.from(chips, (item) => item.getAttribute("title"))).toEqual(["Night", "Day"]);
    expect((chips[0] as HTMLElement).style.getPropertyValue("--theme-chip-dark-primary")).toBe(
      "#e6c178",
    );
  });

  it.each(["list", "card"] as const)("uses verified raster artwork in %s rows", (variant) => {
    vi.stubEnv("VITE_CONVEX_URL", "https://catalog.convex.cloud");
    const iconAssetUrl =
      "https://catalog.convex.cloud/api/storage/f92f78e3-1994-49e3-91ca-e49a896a4186";
    try {
      const { container } = render(
        <PluginListItem
          variant={variant}
          item={makePlugin({
            icon: "/api/v1/skill-icons/" + "a".repeat(64),
            iconAssetUrl,
          })}
        />,
      );
      expect(container.querySelector(".marketplace-icon img")?.getAttribute("src")).toBe(
        iconAssetUrl,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(["list", "card"] as const)(
    "renders complete Markdown links separately from %s navigation",
    (variant) => {
      const { container } = render(
        <PluginListItem
          item={makePlugin({
            summary:
              "Connect with [Microsoft Teams](https://example.com/" +
              "long-path/".repeat(20) +
              ") and **collaborate**.",
          })}
          variant={variant}
        />,
      );
      expect(screen.getByRole("link", { name: "Plugin: Demo Plugin" }).getAttribute("href")).toBe(
        "/local/plugins/demo-plugin",
      );
      expect(screen.getByRole("link", { name: "Microsoft Teams" }).getAttribute("href")).toBe(
        "https://example.com/" + "long-path/".repeat(20),
      );
      expect(container.querySelector("a a")).toBeNull();
      expect(container.querySelector("strong")?.textContent).toBe("collaborate");
      expect(container.querySelector(".plugin-summary")?.textContent).toBe(
        "Connect with Microsoft Teams and collaborate.",
      );
    },
  );

  it("renders official list plugins with the compact official mark", () => {
    render(<PluginListItem item={makePlugin()} />);

    expect(screen.getByLabelText("Official")).toBeTruthy();
    expect(screen.queryByText("Official")).toBeNull();
    expect(screen.queryByText("Verified")).toBeNull();
  });

  it("renders official plugin cards with the compact official mark", () => {
    render(<PluginListItem item={makePlugin()} variant="card" />);

    expect(screen.getByLabelText("Official")).toBeTruthy();
    expect(screen.queryByText("Official")).toBeNull();
    expect(screen.queryByText("Verified")).toBeNull();
  });

  it.each(["list", "card"] as const)(
    "shows publisher badges on community %s plugins",
    (variant) => {
      render(
        <PluginListItem
          item={makePlugin({ isOfficial: false, channel: "community", ownerOfficial: true })}
          variant={variant}
        />,
      );
      expect(screen.getByLabelText("Official")).toBeTruthy();
    },
  );

  it("leaves unverified community publishers unbadged", () => {
    render(
      <PluginListItem
        item={makePlugin({ isOfficial: false, channel: "community", ownerOfficial: false })}
      />,
    );
    expect(screen.queryByLabelText("Official")).toBeNull();
  });

  it("renders author topics", () => {
    render(
      <PluginListItem
        item={makePlugin({
          categories: ["models"],
          topics: ["local-models", "inference", "routing"],
        })}
      />,
    );

    expect(screen.getByText("#local-models")).toBeTruthy();
    expect(screen.getByText("#inference")).toBeTruthy();
    expect(screen.queryByText("#routing")).toBeNull();
    expect(screen.queryByText("Models")).toBeNull();
    expect(screen.getByLabelText("Topics")).toBeTruthy();
    expect(screen.queryByLabelText("Category")).toBeNull();
  });

  it("keeps the category badge on plugin cards", () => {
    render(<PluginListItem item={makePlugin({ categories: ["models"] })} variant="card" />);

    expect(screen.getByLabelText("Category").textContent).toContain("Models");
  });

  it("renders category labels when topics are unavailable", () => {
    render(<PluginListItem item={makePlugin({ categories: ["memory", "tools"] })} />);

    expect(screen.getByText("#memory")).toBeTruthy();
    expect(screen.getByText("#tools")).toBeTruthy();
    expect(screen.getByLabelText("Categories")).toBeTruthy();
  });

  it("renders a hosted bundled plugin icon with safe image attributes", () => {
    render(
      <PluginListItem
        item={makePlugin({
          icon: `/api/v1/skill-icons/${"a".repeat(64)}`,
          ownerImage: "https://example.test/publisher.png",
        })}
        variant="card"
      />,
    );

    const image = document.querySelector<HTMLImageElement>(".marketplace-icon-image");
    expect(image).toBeTruthy();
    expect(image?.getAttribute("src")).toBe(`/api/v1/skill-icons/${"a".repeat(64)}`);
    expect(image?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(image?.getAttribute("loading")).toBe("lazy");
    expect(image?.getAttribute("decoding")).toBe("async");
  });

  it.each([
    ["list", null],
    ["card", "https://composio.dev/favicon.ico"],
  ] as const)(
    "uses the standard plug rather than the publisher avatar in the %s variant without bundled artwork",
    (variant, icon) => {
      const { container } = render(
        <PluginListItem
          item={makePlugin({
            icon,
            categories: ["models"],
            ownerImage: "https://avatars.githubusercontent.com/u/128464815?v=4",
          })}
          variant={variant}
        />,
      );
      expect(container.querySelector("img")).toBeNull();
      expect(container.querySelector(".marketplace-icon-glyph.lucide-plug")).toBeTruthy();
    },
  );

  it("falls back to the standard plug when a bundled icon fails to load", () => {
    render(
      <PluginListItem
        item={makePlugin({
          categories: ["models"],
          icon: `/api/v1/skill-icons/${"b".repeat(64)}`,
        })}
      />,
    );

    const image = document.querySelector<HTMLImageElement>(".marketplace-icon-image");
    expect(image).toBeTruthy();

    fireEvent.error(image!);

    expect(document.querySelector(".marketplace-icon-image")).toBeNull();
    expect(
      document.querySelector(".marketplace-icon-glyph")?.classList.contains("lucide-plug"),
    ).toBe(true);
  });

  it.each(["list", "card"] as const)(
    "previews long plugin names in the %s variant while retaining the full label",
    (variant) => {
      const displayName = "P".repeat(71);
      const { container } = render(
        <PluginListItem
          item={makePlugin({ displayName })}
          variant={variant === "list" ? undefined : variant}
        />,
      );

      const name = container.querySelector(
        variant === "list" ? ".skill-list-item-name" : ".skill-card-title",
      );
      expect(name?.textContent).toBe(`${"P".repeat(69)}…`);
      expect(name?.getAttribute("title")).toBe(displayName);
    },
  );
});

function makePlugin(overrides: Partial<PackageListItem> = {}): PackageListItem {
  return {
    name: "demo-plugin",
    displayName: "Demo Plugin",
    family: "code-plugin",
    channel: "official",
    isOfficial: true,
    summary: "Demo summary",
    ownerHandle: "local",
    createdAt: 1,
    updatedAt: 1,
    latestVersion: "1.0.0",
    ...overrides,
  };
}
