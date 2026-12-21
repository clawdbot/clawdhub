/* @vitest-environment jsdom */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { TemplateReleaseInventory } from "./TemplateReleaseInventory";

const { query, version } = vi.hoisted(() => ({ query: vi.fn(), version: vi.fn() }));
vi.mock("../convex/client", () => ({ convexHttp: { query } }));
vi.mock("../lib/packageApi", () => ({ fetchPackageVersion: version, fetchPackageFile: vi.fn() }));

async function openPlugin(ref: string) {
  render(
    <TemplateReleaseInventory
      packageName="@template-author/starter"
      manifest={null}
      dependencies={[{ kind: "plugin", source: "clawhub", ref, version: "1.0.0" }]}
      workspace={null}
      personality={null}
      documentLoading={false}
    />,
  );
  const trigger = screen.getByRole("button");
  expect(version).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  return within(await screen.findByRole("dialog"));
}

it("previews the pinned summary with the publisher's verified identity and a new-tab listing action", async () => {
  const pkg = { name: "@maker/demo", displayName: "Demo Tools", family: "bundle-plugin" };
  query.mockResolvedValue({ package: pkg, owner: { handle: "maker", official: true } });
  version.mockResolvedValue({
    package: pkg,
    version: {
      version: "1.0.0",
      pluginManifestSummary: {
        manifestIdentity: { description: "Published summary of this release." },
      },
    },
  });
  const dialog = await openPlugin(pkg.name);
  expect(await dialog.findByText("Published summary of this release.")).toBeTruthy();
  expect(dialog.getByRole("heading", { name: "Demo Tools" })).toBeTruthy();
  expect(dialog.getByText("@maker")).toBeTruthy();
  expect(dialog.getByLabelText("Official")).toBeTruthy();
  expect(dialog.queryByText(/1\.0\.0/)).toBeNull();
  const link = dialog.getByRole("link", { name: "View plugin" });
  expect(link.getAttribute("href")).toBe("/maker/plugins/demo");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(version).toHaveBeenCalledWith(pkg.name, "1.0.0", { viewerMode: "anonymous" });
});

it("resolves a bare name to its exact registry owner, not the Template author or an official shortcut", async () => {
  query.mockResolvedValue({
    package: { name: "demo", family: "code-plugin", displayName: "Demo", isOfficial: true },
    owner: { handle: "community", official: false },
  });
  version.mockResolvedValue(null);
  const dialog = await openPlugin("demo");
  const link = await dialog.findByRole("link", { name: "View plugin" });
  expect(link.getAttribute("href")).toBe("/community/plugins/demo");
  expect(dialog.getByText("@community")).toBeTruthy();
  expect(dialog.queryByLabelText("Official")).toBeNull();
  expect(await dialog.findByText("No summary is available for this release.")).toBeTruthy();
});

it.each([
  null,
  { package: { name: "other", family: "bundle-plugin" }, owner: { handle: "community" } },
  { package: { name: "demo", family: "bundle-plugin" }, owner: null },
  { package: { name: "demo", family: "skill" }, owner: { handle: "community" } },
])("offers no shortcut or attribution for an unresolved bare plugin: %j", async (result) => {
  query.mockResolvedValue(result);
  version.mockResolvedValue(null);
  const dialog = await openPlugin("demo");
  await dialog.findByText("No summary is available for this release.");
  expect(dialog.queryByRole("link")).toBeNull();
  expect(dialog.queryByText("@community")).toBeNull();
});

it.each([
  ["@other/demo", "1.0.0", "code-plugin"],
  ["@named/demo", "2.0.0", "code-plugin"],
  ["@named/demo", "1.0.0", "template"],
])(
  "keeps the declared scope and never borrows a summary from %s@%s (%s)",
  async (name, tag, family) => {
    query.mockResolvedValue(null);
    version.mockResolvedValue({
      package: { name, family },
      version: {
        version: tag,
        pluginManifestSummary: { manifestIdentity: { description: "Wrong!" } },
      },
    });
    const dialog = await openPlugin("@named/demo");
    await dialog.findByText("No summary is available for this release.");
    expect(dialog.queryByText("Wrong!")).toBeNull();
    expect(dialog.getByRole("link").getAttribute("href")).toBe("/named/plugins/demo");
    expect(dialog.queryByLabelText("Official")).toBeNull();
  },
);
