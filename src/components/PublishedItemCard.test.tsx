import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  displaySectionsToCatalogGroups,
  PublishedItemCard,
  PublisherGroupedCatalog,
} from "../routes/user/$handle";

// PublishedItemCard uses <Link> from TanStack Router; stub it to a plain <a>.
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (config: { component: unknown }) => config,
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
  Link: ({
    to,
    children,
    ...rest
  }: {
    to: string;
    children: React.ReactNode;
    [k: string]: unknown;
  }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

const baseSkill = {
  _id: "skills:test",
  kind: "skill" as const,
  displayName: "Test Skill",
  summary: "A test skill",
  categories: ["development"],
  href: "/alice/test-skill",
  downloads: 42,
  installs: 8,
  stars: 7,
  isOfficial: false,
  updatedAt: Date.now(),
};

const basePlugin = {
  _id: "packages:test",
  kind: "plugin" as const,
  displayName: "Test Plugin",
  summary: "A test plugin",
  href: "/plugins/test-plugin",
  downloads: 10,
  installs: 6,
  stars: 2,
  isOfficial: false,
  updatedAt: Date.now(),
};

describe("PublishedItemCard", () => {
  it.each([
    { downloads: 0, installs: 8, expected: "0" },
    { downloads: undefined, installs: 8, expected: "8" },
    { downloads: undefined, installs: undefined, expected: "0" },
  ])(
    "preserves download precedence with $downloads downloads and $installs installs",
    ({ downloads, installs, expected }) => {
      render(<PublishedItemCard item={{ ...baseSkill, downloads, installs, icon: null }} />);
      expect(screen.getByText(expected)).toBeTruthy();
      expect(screen.getByRole("link").getAttribute("href")).toBe(baseSkill.href);
    },
  );

  it("renders downloads", () => {
    render(<PublishedItemCard item={{ ...baseSkill, icon: null }} />);

    expect(screen.getByText("42")).toBeTruthy();
    expect(screen.queryByText("downloads")).toBeNull();
  });

  it("omits the bookmark count from publisher catalog skill rows", () => {
    const { container } = render(<PublishedItemCard item={{ ...baseSkill, icon: null }} />);

    expect(container.querySelector(".lucide-bookmark")).toBeNull();
    expect(screen.queryByText(String(baseSkill.stars))).toBeNull();
    expect(container.querySelector(".lucide-download")).toBeTruthy();
  });

  it("renders the legacy backend metric as downloads", () => {
    render(
      <PublishedItemCard
        item={{ ...baseSkill, downloads: 42, installs: undefined, icon: null } as never}
      />,
    );

    expect(screen.getByText("42")).toBeTruthy();
    expect(screen.queryByText("downloads")).toBeNull();
  });

  it("renders the category icon for a skill even when a legacy custom icon is set", () => {
    render(<PublishedItemCard item={{ ...baseSkill, icon: "lucide:Plug" }} />);
    expect(document.querySelector("svg")?.classList.contains("lucide-wrench")).toBe(true);
  });

  it("renders Slash when skill category data is missing", () => {
    render(<PublishedItemCard item={{ ...baseSkill, categories: undefined, icon: null }} />);
    expect(document.querySelector("svg")?.classList.contains("lucide-slash")).toBe(true);
  });

  it("uses the default kind icon for plugins without a bundled icon", () => {
    render(<PublishedItemCard item={{ ...basePlugin, icon: null }} />);
    expect(document.querySelector(".marketplace-icon-glyph")).toBeTruthy();
  });

  it("renders hosted bundled icons for publisher plugin rows", () => {
    render(
      <PublishedItemCard item={{ ...basePlugin, icon: `/api/v1/skill-icons/${"a".repeat(64)}` }} />,
    );

    const image = document.querySelector<HTMLImageElement>(".marketplace-icon-image");
    expect(image).toBeTruthy();
    expect(image?.getAttribute("src")).toBe(`/api/v1/skill-icons/${"a".repeat(64)}`);
    expect(document.querySelector(".marketplace-icon-glyph")).toBeNull();
  });

  it("renders the compact official mark for official published rows", () => {
    render(<PublishedItemCard item={{ ...baseSkill, icon: null, isOfficial: true }} />);
    expect(screen.getByLabelText("Official")).toBeTruthy();
    expect(screen.queryByText("Official")).toBeNull();
  });

  it.each([baseSkill, basePlugin])(
    "can hide the official mark from publisher catalog rows",
    (item) => {
      render(
        <PublishedItemCard
          item={{ ...item, icon: null, isOfficial: true }}
          showOfficialBadge={false}
        />,
      );

      expect(screen.queryByLabelText("Official")).toBeNull();
    },
  );

  it("does not add source-backed chrome to GitHub-backed skill rows", () => {
    render(
      <PublishedItemCard
        item={{
          ...baseSkill,
          icon: null,
          sourceBacked: true,
          sourceRepo: "NVIDIA/skills",
        }}
      />,
    );

    expect(screen.queryByText("Source-backed")).toBeNull();
  });

  it("does not render artifact-kind prefixes as owner handles", () => {
    render(<PublishedItemCard item={{ ...baseSkill, icon: null }} />);

    expect(screen.queryByText("@skill")).toBeNull();
    expect(screen.queryByText("/")).toBeNull();
    expect(screen.getByText("Test Skill")).toBeTruthy();
  });

  it("does not render plugin artifact-kind prefixes as owner handles", () => {
    render(<PublishedItemCard item={{ ...basePlugin, icon: null }} />);

    expect(screen.queryByText("@plugin")).toBeNull();
    expect(screen.queryByText("/")).toBeNull();
    expect(screen.getByText("Test Plugin")).toBeTruthy();
  });

  it("keeps publisher-scoped plugin detail links from catalog hrefs", () => {
    render(
      <PublishedItemCard
        item={{
          ...basePlugin,
          icon: null,
          href: "/expediagroup/plugins/travel-gateway",
          displayName: "Travel Gateway",
        }}
      />,
    );

    const link = screen.getByRole("link", { name: /travel gateway/i });
    expect(link.getAttribute("href")).toBe("/expediagroup/plugins/travel-gateway");
    expect(screen.getByText("@expediagroup")).toBeTruthy();
  });
});

it("resolves exact publisher package names but never reconstructs one from a legacy href", async () => {
  const fetcher = vi.fn((_url: string, init: RequestInit & { body: string }) => {
    const items = JSON.parse(init.body).args[0].items as Array<{
      name: string;
      ownerHandle: string;
    }>;
    return Promise.resolve(
      Response.json({
        status: "success",
        logLines: [],
        value: items.map((item) => ({ ...item, officialId: "confirmed" })),
      }),
    );
  });
  vi.stubEnv("VITE_CONVEX_URL", "https://test.convex.cloud");
  vi.stubGlobal("fetch", fetcher);
  try {
    const item = { ...basePlugin, icon: null, href: "/owner/plugins/test-plugin" };
    await act(async () =>
      render(
        <>
          <PublishedItemCard item={item} pluginOwner="owner" />
          <PublishedItemCard item={{ ...item, slug: "test-plugin" }} pluginOwner="owner" />
        </>,
      ),
    );
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      item.href,
      "/plugins/confirmed",
    ]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetcher.mock.calls[0]![1].body).args[0].items).toEqual([
      { name: "test-plugin", ownerHandle: "owner" },
    ]);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

describe("PublisherGroupedCatalog", () => {
  it("renders manifest groups without source-backed catalog chrome", () => {
    const groups = displaySectionsToCatalogGroups({
      mode: "grouped",
      sourceRepos: ["NVIDIA/skills"],
      sections: [
        {
          key: "agentic",
          title: "Agentic AI",
          description: "Agentic AI skills.",
          sourceRepo: "NVIDIA/skills",
          items: [
            {
              ...baseSkill,
              _id: "skills:aiq-deploy",
              displayName: "AIQ Deploy",
              href: "/nvidia/aiq-deploy",
              icon: null,
              sourceBacked: true,
              sourceRepo: "NVIDIA/skills",
            },
          ],
        },
        {
          key: "other",
          title: "Other skills",
          description: null,
          sourceRepo: null,
          items: [
            {
              ...baseSkill,
              _id: "skills:other",
              displayName: "Other Skill",
              href: "/nvidia/other",
              icon: null,
              sourceBacked: true,
              sourceRepo: "NVIDIA/skills",
            },
          ],
        },
      ],
    });
    const onSelectedGroupChange = vi.fn();
    const { rerender } = render(
      <PublisherGroupedCatalog
        groups={groups}
        selectedGroup="all"
        onSelectedGroupChange={onSelectedGroupChange}
      />,
    );

    expect(screen.getByRole("radiogroup", { name: "Catalog groups" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: /agentic ai 1/i })).toBeTruthy();
    expect(screen.getByRole("radio", { name: /other skills 1/i })).toBeTruthy();
    expect(screen.getByText("AIQ Deploy")).toBeTruthy();
    expect(screen.getByText("Other Skill")).toBeTruthy();
    expect(screen.queryByText("Source-backed from NVIDIA/skills")).toBeNull();
    expect(screen.queryByText("Source-backed")).toBeNull();
    expect(screen.queryByText("NVIDIA/skills")).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: /agentic ai 1/i }));
    expect(onSelectedGroupChange).toHaveBeenCalledWith("agentic");
    rerender(
      <PublisherGroupedCatalog
        groups={groups}
        selectedGroup="agentic"
        onSelectedGroupChange={onSelectedGroupChange}
      />,
    );

    expect(screen.getByText("Agentic AI skills.")).toBeTruthy();
    expect(screen.getByText("AIQ Deploy")).toBeTruthy();
    expect(screen.queryByText("Other Skill")).toBeNull();
  });
});
