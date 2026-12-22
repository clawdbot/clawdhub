/* @vitest-environment jsdom */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DocsLinks } from "clawhub-schema";
import { getFunctionName } from "convex/server";
import { unzipSync, zipSync, strToU8 } from "fflate";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { navigateMock, toastErrorMock } = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: (path: string) => (config: { component: unknown }) => ({
    __config: config,
    __path: path,
  }),
  useNavigate: () => navigateMock,
  useSearch: () => useSearchMock(),
}));

vi.mock("@convex-dev/auth/react", () => ({
  useAuthActions: () => ({ signIn: vi.fn() }),
}));

vi.mock("sonner", () => ({
  toast: {
    error: toastErrorMock,
  },
}));

const beginUpload = vi.fn();
const publishRelease = vi.fn();
const generateChangelogPreview = vi.fn();
const fetchMock = vi.fn();
const writeTextMock = vi.fn();
const useAuthStatusMock = vi.fn();
const useQueryMock = vi.fn();
const useSearchMock = vi.fn();
const originalFetch = globalThis.fetch;

vi.mock("convex/react", () => ({
  ConvexReactClient: class {},
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => {
    expect(getFunctionName(fn)).toBe("pluginPortalUploads:begin");
    return beginUpload;
  },
  useAction: (fn: unknown) => {
    const name = fn ? getFunctionName(fn as Parameters<typeof getFunctionName>[0]) : "";
    if (name === "packages:generateChangelogPreview") return generateChangelogPreview;
    expect(name).toBe("pluginPortalUploads:publish");
    return publishRelease;
  },
  useQuery: (...args: unknown[]) => useQueryMock(...args),
}));

vi.mock("../lib/useAuthStatus", () => ({
  useAuthStatus: () => useAuthStatusMock(),
}));

import { PublishPluginRoute, Route } from "../routes/plugins/publish";

function renderPublishRoute() {
  render(createElement(PublishPluginRoute as never));
}

function getPublisherMembershipArgs() {
  return useQueryMock.mock.calls.find(
    ([query]) => getFunctionName(query as never) === "publishers:listMine",
  )?.[1];
}

function withRelativePath(file: File, path: string) {
  Object.defineProperty(file, "webkitRelativePath", {
    value: path,
    configurable: true,
  });
  return file;
}

function makeCodePluginPackageJson(overrides: Record<string, unknown>) {
  return JSON.stringify({
    openclaw: {
      extensions: ["./index.ts"],
      compat: {
        pluginApi: ">=2026.3.24-beta.2",
      },
      build: {
        openclawVersion: "2026.3.24-beta.2",
      },
    },
    ...overrides,
  });
}

function uploadCodePluginPackage(
  packageJsonOverrides: Record<string, unknown>,
  directory = "demo-plugin",
  readmeText?: string,
) {
  const packageJson = withRelativePath(
    new File([makeCodePluginPackageJson(packageJsonOverrides)], "package.json", {
      type: "application/json",
    }),
    `${directory}/package.json`,
  );
  const manifest = withRelativePath(
    new File(['{"id":"demo.plugin"}'], "openclaw.plugin.json", { type: "application/json" }),
    `${directory}/openclaw.plugin.json`,
  );
  const files = [packageJson, manifest];
  if (readmeText !== undefined) {
    files.push(
      withRelativePath(
        new File([readmeText], "README.md", { type: "text/markdown" }),
        `${directory}/README.md`,
      ),
    );
  }
  fireEvent.change(getFolderInput(), { target: { files } });
}

function makeVintageAyuMembership(
  overrides: { kind?: "user" | "org"; role?: "owner" | "publisher" } = {},
) {
  return {
    publisher: {
      _id: "publishers:vintageayu",
      handle: "vintageayu",
      displayName: "VintageAyu",
      kind: overrides.kind ?? "user",
      image: "/clawd-logo.png",
    },
    role: overrides.role ?? "owner",
  };
}

function getFolderInput() {
  const input = document.querySelector("input[webkitdirectory]");
  if (!(input instanceof HTMLInputElement)) throw new Error("Missing file input");
  return input;
}

function getFileInputs() {
  return Array.from(document.querySelectorAll('input[type="file"]')) as HTMLInputElement[];
}

async function uploadedZipPaths() {
  const body = fetchMock.mock.calls.at(-1)?.[1]?.body as File;
  return Object.keys(unzipSync(new Uint8Array(await body.arrayBuffer()))).sort();
}

function bundleZip() {
  return new File(
    [
      Uint8Array.from(
        zipSync({
          ".claude-plugin/plugin.json": strToU8('{"name":"other-host"}'),
          ".codex-plugin/plugin.json": strToU8('{"name":"Release Kit","version":"0.4.2"}'),
          "plugin.json": strToU8('{"name":"not-the-host"}'),
        }),
      ),
    ],
    "bundle.zip",
  );
}

describe("plugins publish route", () => {
  beforeEach(() => {
    beginUpload.mockReset();
    publishRelease.mockReset();
    generateChangelogPreview.mockReset();
    fetchMock.mockReset();
    writeTextMock.mockReset();
    useAuthStatusMock.mockReset();
    useQueryMock.mockReset();
    useSearchMock.mockReset();
    navigateMock.mockReset();
    toastErrorMock.mockReset();

    useSearchMock.mockReturnValue({
      ownerHandle: undefined,
      name: undefined,
      displayName: undefined,
      family: undefined,
      nextVersion: undefined,
      sourceRepo: undefined,
    });
    useAuthStatusMock.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      me: { _id: "users:1" },
    });
    useQueryMock.mockImplementation((fn: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      const name = fn ? getFunctionName(fn as Parameters<typeof getFunctionName>[0]) : "";
      if (name !== "publishers:listMine") return null;
      return [makeVintageAyuMembership()];
    });
    beginUpload.mockResolvedValue({
      ticket: "ticket-1",
      uploadUrl: "https://upload.local",
      contentType: "application/x-ticket-1",
    });
    publishRelease.mockResolvedValue({ ok: true, packageId: "pkg:1", releaseId: "rel:1" });
    generateChangelogPreview.mockResolvedValue({ changelog: "- Updated package." });
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => ({
      ok: true,
      json: async () => ({
        storageId: `storage:${((init?.body as File | undefined)?.name ?? "unknown").replaceAll("/", "_")}`,
      }),
    }));
    Object.defineProperty(globalThis, "fetch", {
      value: fetchMock,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: writeTextMock.mockResolvedValue(undefined),
      },
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "fetch", {
      value: originalFetch,
      configurable: true,
      writable: true,
    });
  });

  it("registers the publish form on /plugins/publish", () => {
    expect(Route).toBeTruthy();
  });

  it("links to the plugin publishing guide", () => {
    renderPublishRoute();

    const guideLink = screen.getByRole("link", { name: /Plugin docs/i });
    expect(guideLink.getAttribute("href")).toBe(
      "https://docs.openclaw.ai/clawhub/publishing#plugins",
    );
    expect(guideLink.getAttribute("target")).toBe("_blank");
  });

  it("loads publisher memberships without published items for the owner picker", () => {
    renderPublishRoute();

    expect(getPublisherMembershipArgs()).toEqual({ includePublishedItems: false });
  });

  it("requires sign-in before showing the plugin publish form", () => {
    useAuthStatusMock.mockReturnValue({
      isAuthenticated: false,
      isLoading: false,
      me: null,
    });

    renderPublishRoute();

    expect(getPublisherMembershipArgs()).toBe("skip");
    expect(screen.getByText("Sign in to publish a plugin")).toBeTruthy();
    expect(
      screen.getByText("You need to be signed in to publish plugins on ClawHub."),
    ).toBeTruthy();
    expect(screen.queryByText(/Upload plugin first/i)).toBeNull();
    expect(screen.queryByPlaceholderText("Plugin name")).toBeNull();
  });

  it("hides metadata inputs until plugin files are uploaded", () => {
    renderPublishRoute();

    expect(screen.getByText(/Upload plugin first/i)).toBeTruthy();
    expect(
      screen.getByText("Drop one plugin folder or a .zip, .tgz, or .tar.gz archive here."),
    ).toBeTruthy();
    expect(screen.queryByPlaceholderText("Plugin name")).toBeNull();
    expect(screen.queryByPlaceholderText("Display name")).toBeNull();
    expect(screen.queryByPlaceholderText("Version")).toBeNull();
    expect(screen.queryByPlaceholderText("Describe what changed in this release...")).toBeNull();
    expect(screen.queryByLabelText("Owner")).toBeNull();
    expect(screen.queryByRole("button", { name: "Publish plugin" })).toBeNull();
  });

  it("opens only the directory picker when clicking Choose folder", () => {
    renderPublishRoute();

    const [archiveInput, directoryInput] = getFileInputs();
    const archiveClick = vi.fn();
    const directoryClick = vi.fn();
    archiveInput.click = archiveClick;
    directoryInput.click = directoryClick;

    fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));

    expect(directoryClick).toHaveBeenCalledTimes(1);
    expect(archiveClick).not.toHaveBeenCalled();
  });

  it("opens only the archive picker when clicking Choose file", () => {
    renderPublishRoute();

    const [archiveInput, directoryInput] = getFileInputs();
    const archiveClick = vi.fn();
    const directoryClick = vi.fn();
    archiveInput.click = archiveClick;
    directoryInput.click = directoryClick;

    fireEvent.click(screen.getByRole("button", { name: "Choose file" }));

    expect(archiveClick).toHaveBeenCalledTimes(1);
    expect(directoryClick).not.toHaveBeenCalled();
  });

  it("publishes a code plugin folder with source metadata and normalized file paths", async () => {
    renderPublishRoute();

    const packageJson = withRelativePath(
      new File(
        [
          makeCodePluginPackageJson({
            name: "demo-plugin",
            displayName: "Demo Plugin",
            version: "1.2.3",
            repository: "https://github.com/openclaw/demo-plugin.git",
          }),
        ],
        "package.json",
        { type: "application/json" },
      ),
      "demo-plugin/package.json",
    );
    const manifest = withRelativePath(
      new File(['{"id":"demo.plugin"}'], "openclaw.plugin.json", { type: "application/json" }),
      "demo-plugin/openclaw.plugin.json",
    );
    const dist = withRelativePath(
      new File(["export const demo = true;\n"], "index.js", { type: "text/javascript" }),
      "demo-plugin/dist/index.js",
    );

    fireEvent.change(getFolderInput(), { target: { files: [packageJson, manifest, dist] } });

    await waitFor(() => {
      expect(screen.getByDisplayValue("demo-plugin")).toBeTruthy();
      expect(screen.getByDisplayValue("Demo Plugin")).toBeTruthy();
      expect(screen.getByDisplayValue("1.2.3")).toBeTruthy();
      expect(screen.getByDisplayValue("openclaw/demo-plugin")).toBeTruthy();
      expect(screen.getByPlaceholderText("Plugin name").getAttribute("disabled")).toBeNull();
      expect(screen.getByText(/Complete commit SHA to publish/i)).toBeTruthy();
    });

    fireEvent.change(screen.getByPlaceholderText("Full commit SHA"), {
      target: { value: "abc123" },
    });
    fireEvent.change(screen.getByPlaceholderText("v1.0.0 or main"), {
      target: { value: "refs/tags/v1.2.3" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Publish plugin" }));

    await waitFor(() => {
      expect(publishRelease).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(
        screen.getByText(
          /Published\. Pending security checks and verification before public listing\./i,
        ),
      ).toBeTruthy();
    });

    expect(await uploadedZipPaths()).toEqual([
      "dist/index.js",
      "openclaw.plugin.json",
      "package.json",
    ]);
    expect(publishRelease.mock.calls[0][0].metadata).not.toHaveProperty("files");
    expect(beginUpload).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(publishRelease).toHaveBeenCalledWith({
      ticket: "ticket-1",
      storageId: "storage:plugin.zip",
      metadata: expect.objectContaining({
        name: "demo-plugin",
        displayName: "Demo Plugin",
        family: "code-plugin",
        version: "1.2.3",
        changelog: "",
        source: expect.objectContaining({
          kind: "github",
          repo: "openclaw/demo-plugin",
          url: "https://github.com/openclaw/demo-plugin",
          ref: "refs/tags/v1.2.3",
          commit: "abc123",
          path: ".",
        }),
      }),
    });
  });

  it("prefills a wrapped Agent archive and publishes the uploader's explicit display name and version", async () => {
    renderPublishRoute();
    const manifest = {
      name: "geo-tools",
      version: "1.3.0",
      $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
      extensions: { "com.openai": { interface: { displayName: "Geospatial Tools" } } },
    };
    const file = new File(
      [Uint8Array.from(zipSync({ "release/plugin.json": strToU8(JSON.stringify(manifest)) }))],
      "agent.zip",
    );
    fireEvent.change(getFileInputs()[0], { target: { files: [file] } });
    const title = await screen.findByDisplayValue("Geospatial Tools");
    expect(screen.getByDisplayValue("geo-tools")).toBeTruthy();
    expect(screen.getByDisplayValue("agent")).toBeTruthy();
    expect(screen.getByText("Agent metadata")).toBeTruthy();
    fireEvent.change(title, { target: { value: "Custom listing" } });
    fireEvent.change(screen.getByDisplayValue("1.3.0"), { target: { value: "1.3.1" } });
    fireEvent.click(screen.getByRole("button", { name: "Publish plugin" }));
    await waitFor(() => expect(publishRelease).toHaveBeenCalledTimes(1));
    expect(publishRelease.mock.calls[0][0].metadata).toMatchObject({
      family: "bundle-plugin",
      name: "geo-tools",
      displayName: "Custom listing",
      version: "1.3.1",
      bundle: { format: "agent" },
    });
  });

  it("uploads the exact archive once and retries a failed release using the same staged ID", async () => {
    renderPublishRoute();
    const file = bundleZip();
    fireEvent.change(getFileInputs()[0], { target: { files: [file] } });
    expect(await screen.findByDisplayValue("release-kit")).toBeTruthy();
    expect(screen.getByDisplayValue("0.4.2")).toBeTruthy();
    expect(screen.getByDisplayValue("codex")).toBeTruthy();
    const unrelatedRootRow = screen.getByTitle("plugin.json").parentElement!;
    expect(within(unrelatedRootRow).queryByText("Agent metadata")).toBeNull();
    expect(screen.getByText("Bundle plugin")).toBeTruthy();
    expect(screen.queryByText("Missing metadata")).toBeNull();
    publishRelease.mockRejectedValueOnce(new Error("Temporary release failure"));
    fireEvent.click(screen.getByRole("button", { name: "Publish plugin" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Release failed");
    expect(beginUpload).toHaveBeenCalledWith({
      format: "zip",
      size: file.size,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      reference: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    const reference = beginUpload.mock.calls[0][0].reference;
    expect(alert.textContent).toContain(reference);
    fireEvent.click(within(alert).getByRole("button", { name: "Copy reference" }));
    expect(writeTextMock).toHaveBeenCalledWith(reference);
    expect(fetchMock).toHaveBeenCalledWith("https://upload.local", {
      method: "POST",
      headers: { "Content-Type": "application/x-ticket-1" },
      body: file,
    });
    expect(fetchMock.mock.calls[0][1].body).toBe(file);
    const release = publishRelease.mock.calls[0][0];
    expect(release).toMatchObject({
      ticket: "ticket-1",
      storageId: "storage:bundle.zip",
      metadata: {
        family: "bundle-plugin",
        name: "release-kit",
        version: "0.4.2",
        bundle: { format: "codex" },
      },
    });
    expect(release.metadata).not.toHaveProperty("files");
    fireEvent.click(screen.getByRole("button", { name: "Retry release" }));
    expect(await screen.findByRole("heading", { name: "Plugin submitted" })).toBeTruthy();
    expect(beginUpload).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(publishRelease.mock.calls[1][0]).toEqual(release);
  });

  it("retains the prepared archive after a storage failure and prevents changing the selection mid-upload", async () => {
    renderPublishRoute();
    const file = bundleZip();
    fireEvent.change(getFileInputs()[0], { target: { files: [file] } });
    await screen.findByDisplayValue("release-kit");
    let rejectUpload!: (err: Error) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectUpload = reject;
        }),
    );
    const submit = screen.getByRole("button", { name: "Publish plugin" });
    act(() => {
      submit.click();
      submit.click();
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(
      (screen.getByRole("button", { name: "Clear package" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Replace package" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.change(getFolderInput(), { target: { files: [new File(["x"], "wrong-file")] } });
    await act(async () => rejectUpload(new Error("Network unavailable")));
    expect((await screen.findByRole("alert")).textContent).toContain("Upload failed");
    expect(publishRelease).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry upload" }));
    expect(await screen.findByRole("heading", { name: "Plugin submitted" })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(beginUpload.mock.calls[1][0]).toEqual(beginUpload.mock.calls[0][0]);
    expect(fetchMock.mock.calls[1][1].body).toBe(file);
    expect(publishRelease).toHaveBeenCalledTimes(1);
  });

  it("can retry an upload setup failure without reading the selected archive again", async () => {
    renderPublishRoute();
    const file = bundleZip();
    fireEvent.change(getFileInputs()[0], { target: { files: [file] } });
    await screen.findByDisplayValue("release-kit");
    const read = vi.spyOn(file, "arrayBuffer");
    beginUpload.mockRejectedValueOnce(new Error("Upload service unavailable"));
    fireEvent.click(screen.getByRole("button", { name: "Publish plugin" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Upload setup failed.");
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry upload" }));
    await screen.findByRole("heading", { name: "Plugin submitted" });
    expect(read).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not report success or re-upload if the release reply is missing a receipt", async () => {
    renderPublishRoute();
    fireEvent.change(getFileInputs()[0], { target: { files: [bundleZip()] } });
    await screen.findByDisplayValue("release-kit");
    publishRelease.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole("button", { name: "Publish plugin" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "did not return a release receipt",
    );
    expect(screen.queryByRole("heading", { name: "Plugin submitted" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry release" }));
    await screen.findByRole("heading", { name: "Plugin submitted" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not describe a pending publication receipt as published", async () => {
    publishRelease.mockResolvedValueOnce({
      ok: true,
      packageId: "pkg:1",
      releaseId: "rel:1",
      publicationStatus: "pending",
    });
    renderPublishRoute();
    fireEvent.change(getFileInputs()[0], { target: { files: [bundleZip()] } });
    await screen.findByDisplayValue("release-kit");
    fireEvent.click(screen.getByRole("button", { name: "Publish plugin" }));
    expect(await screen.findByText("Publish received. Security checks are running.")).toBeTruthy();
    expect(screen.queryByText(/^Published\./)).toBeNull();
  });

  it("shows preparation failures before metadata is visible and never begins an upload", async () => {
    renderPublishRoute();
    fireEvent.change(getFileInputs()[0], {
      target: { files: [new File(["broken"], "plugin.zip")] },
    });
    expect((await screen.findByRole("alert")).textContent).toContain("Preparation failed.");
    expect(screen.queryByRole("button", { name: "Publish plugin" })).toBeNull();
    expect(beginUpload).not.toHaveBeenCalled();
  });

  it("retains metadata across clear and publishes only the replacement package", async () => {
    renderPublishRoute();
    uploadCodePluginPackage(
      {
        name: "first-plugin",
        displayName: "First Plugin",
        version: "1.0.0",
        repository: "https://github.com/openclaw/first-plugin.git",
      },
      "first-plugin",
      "# First package",
    );

    await waitFor(() => {
      expect(screen.getByDisplayValue("First Plugin")).toBeTruthy();
      expect(screen.getByDisplayValue("openclaw/first-plugin")).toBeTruthy();
      expect(screen.getByText("README")).toBeTruthy();
    });
    fireEvent.change(screen.getByPlaceholderText("Full commit SHA"), {
      target: { value: "abc123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Clear package" }));

    expect(
      screen.getByText("Drop one plugin folder or a .zip, .tgz, or .tar.gz archive here."),
    ).toBeTruthy();
    expect(screen.queryByText("README")).toBeNull();
    expect(screen.queryByPlaceholderText("Plugin name")).toBeNull();
    expect(publishRelease).not.toHaveBeenCalled();

    uploadCodePluginPackage({ name: "replacement-plugin", version: "2.0.0" }, "replacement");
    await waitFor(() => {
      expect(screen.getByDisplayValue("replacement-plugin")).toBeTruthy();
      expect(screen.getByDisplayValue("2.0.0")).toBeTruthy();
      expect(screen.getByDisplayValue("First Plugin")).toBeTruthy();
      expect(screen.getByDisplayValue("openclaw/first-plugin")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Replace folder" })).toBeTruthy();
      expect(screen.getByText("Package manifest")).toBeTruthy();
      expect(screen.getByText("Plugin manifest")).toBeTruthy();
    });
    expect(screen.queryByText("README")).toBeNull();
    expect(screen.queryByText("Missing metadata")).toBeNull();
    expect(screen.getByDisplayValue("abc123")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Publish plugin" }));
    await waitFor(() => expect(publishRelease).toHaveBeenCalledTimes(1));
    expect(beginUpload).toHaveBeenCalledTimes(1);
    expect(await uploadedZipPaths()).toEqual(["openclaw.plugin.json", "package.json"]);
    expect(publishRelease).toHaveBeenCalledWith({
      ticket: "ticket-1",
      storageId: "storage:plugin.zip",
      metadata: expect.objectContaining({
        name: "replacement-plugin",
        displayName: "First Plugin",
        version: "2.0.0",
        family: "code-plugin",
        source: expect.objectContaining({ repo: "openclaw/first-plugin", commit: "abc123" }),
      }),
    });
  });

  it("links a newly staged first plugin release to its canonical listing", async () => {
    publishRelease.mockResolvedValueOnce({
      ok: true,
      status: "pending",
      publicationStatus: "pending",
      packageId: "pkg:1",
      releaseId: "rel:1",
      attemptId: "publishAttempts:1",
      packageName: "demo-plugin",
      version: "1.2.3",
    });
    useSearchMock.mockReturnValue({
      ownerHandle: "@VintageAyu",
      name: undefined,
      displayName: undefined,
      family: undefined,
      nextVersion: undefined,
      sourceRepo: undefined,
    });
    renderPublishRoute();

    uploadCodePluginPackage({
      name: "demo-plugin",
      displayName: "Demo Plugin",
      version: "1.2.3",
      repository: "https://github.com/openclaw/demo-plugin.git",
    });

    await waitFor(() => {
      expect(screen.getByDisplayValue("demo-plugin")).toBeTruthy();
    });
    fireEvent.change(screen.getByPlaceholderText("Full commit SHA"), {
      target: { value: "abc123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Publish plugin" }));

    expect(await screen.findByRole("heading", { name: "Plugin submitted" })).toBeTruthy();
    const submittedDialog = within(screen.getByRole("dialog"));
    expect(submittedDialog.getByText("Your plugin is under review")).toBeTruthy();
    expect(submittedDialog.getByText("Demo Plugin")).toBeTruthy();
    expect(submittedDialog.getByText("VintageAyu")).toBeTruthy();
    expect(submittedDialog.getByText("@vintageayu")).toBeTruthy();

    const pluginLink = screen.getByRole("link", {
      name: "clawhub.ai/vintageayu/plugins/demo-plugin",
    });
    expect(pluginLink.getAttribute("href")).toBe(
      "https://clawhub.ai/vintageayu/plugins/demo-plugin",
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy plugin link" }));
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(
        "https://clawhub.ai/vintageayu/plugins/demo-plugin",
      );
    });

    const viewPlugin = screen.getByRole("link", { name: "View plugin" });
    expect(viewPlugin.getAttribute("href")).toBe("/vintageayu/plugins/demo-plugin");
    expect(publishRelease).toHaveBeenCalledWith({
      ticket: "ticket-1",
      storageId: "storage:plugin.zip",
      metadata: expect.objectContaining({ ownerHandle: "vintageayu" }),
    });
    expect(screen.queryByRole("link", { name: /Share on Discord/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /Share on Twitter/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: "Plugin submitted" })).toBeNull();
    });
  });

  it("keeps publish disabled until a publisher identity resolves", async () => {
    useQueryMock.mockImplementation((fn: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      const name = fn ? getFunctionName(fn as Parameters<typeof getFunctionName>[0]) : "";
      if (name === "publishers:listMine") return undefined;
      return null;
    });
    renderPublishRoute();

    uploadCodePluginPackage({ name: "demo-plugin", version: "1.0.0" });

    expect(await screen.findByText("Loading publishing identities…")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Publish plugin" }).getAttribute("disabled"),
    ).not.toBeNull();
    expect(publishRelease).not.toHaveBeenCalled();
  });

  it("keeps publish disabled when the requested publisher is not available", async () => {
    useSearchMock.mockReturnValue({
      ownerHandle: "not-a-member",
      name: undefined,
      displayName: undefined,
      family: undefined,
      nextVersion: undefined,
      sourceRepo: undefined,
    });

    renderPublishRoute();

    uploadCodePluginPackage({ name: "demo-plugin", version: "1.0.0" });
    await waitFor(() => {
      expect(screen.getByPlaceholderText("Full commit SHA").getAttribute("disabled")).toBeNull();
    });
    fireEvent.change(screen.getByPlaceholderText("Full commit SHA"), {
      target: { value: "abc123" },
    });

    expect(screen.getByText("Select an available publisher to publish.")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Publish plugin" }).getAttribute("disabled"),
    ).not.toBeNull();
    expect(publishRelease).not.toHaveBeenCalled();
  });

  it("skips the package-page lookup for backend-reserved package names", async () => {
    let getByNameCalls = 0;
    useQueryMock.mockImplementation((fn: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      const name = fn ? getFunctionName(fn as Parameters<typeof getFunctionName>[0]) : "";
      if (name === "packages:getByName") {
        getByNameCalls += 1;
        throw new Error("Reserved package names must not be queried");
      }
      if (name === "publishers:listMine") {
        return [makeVintageAyuMembership()];
      }
      return null;
    });

    renderPublishRoute();

    uploadCodePluginPackage({ name: "publish", version: "1.0.0" }, "publish");

    expect(await screen.findByDisplayValue("publish")).toBeTruthy();
    expect(getByNameCalls).toBe(0);
  });

  it("keeps an existing-plugin publish disabled until its context resolves", () => {
    useSearchMock.mockReturnValue({
      ownerHandle: "vintageayu",
      name: "demo-plugin",
      displayName: "Demo Plugin",
      family: "code-plugin",
      nextVersion: "1.2.4",
      sourceRepo: "openclaw/demo-plugin",
    });
    useQueryMock.mockImplementation((fn: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      const name = fn ? getFunctionName(fn as Parameters<typeof getFunctionName>[0]) : "";
      if (name === "packages:getManageContext") return undefined;
      if (name === "publishers:listMine") {
        return [makeVintageAyuMembership()];
      }
      return null;
    });

    renderPublishRoute();

    expect(screen.getByText("Loading plugin details…")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Publish plugin" }).getAttribute("disabled"),
    ).not.toBeNull();
    expect(publishRelease).not.toHaveBeenCalled();
  });

  it.each([
    { label: "existing labels", incoming: ["GPU development"], expected: ["GPU development"] },
    {
      label: "punctuation and blank legacy labels",
      incoming: [" CI, CD ", "", ' He said "ship" '],
      expected: ["CI, CD", 'He said "ship"'],
    },
    { label: "multiple blank labels", incoming: ["", " "], expected: [] },
    { label: "one blank label", incoming: [" "], expected: undefined },
  ])("preserves untouched $label in plugin publish payloads", async ({ incoming, expected }) => {
    useSearchMock.mockReturnValue({
      ownerHandle: "vintageayu",
      name: "demo-plugin",
      displayName: "Demo Plugin",
      family: "code-plugin",
      nextVersion: "1.2.4",
      sourceRepo: "openclaw/demo-plugin",
    });
    useQueryMock.mockImplementation((fn: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      const name = fn ? getFunctionName(fn as Parameters<typeof getFunctionName>[0]) : "";
      if (name === "packages:getManageContext") {
        return {
          package: {
            name: "demo-plugin",
            displayName: "Demo Plugin",
            categories: ["tools"],
            topics: incoming,
          },
          latestRelease: { version: "1.2.3" },
          suggestedCategories: [],
        };
      }
      if (name === "publishers:listMine") {
        return [makeVintageAyuMembership()];
      }
      return null;
    });

    renderPublishRoute();

    await waitFor(() => {
      expect((screen.getByPlaceholderText("Plugin name") as HTMLInputElement).value).toBe(
        "demo-plugin",
      );
    });
    expect(screen.queryAllByRole("button", { name: /^Remove .* keyword$/ })).toHaveLength(
      expected?.length ?? 0,
    );
    expect(screen.queryByRole("button", { name: "Categories" })).toBeNull();

    const packageJson = withRelativePath(
      new File(
        [
          makeCodePluginPackageJson({
            name: "demo-plugin",
            displayName: "Demo Plugin",
            version: "1.2.4",
            repository: "https://github.com/openclaw/demo-plugin.git",
          }),
        ],
        "package.json",
        { type: "application/json" },
      ),
      "demo-plugin/package.json",
    );
    const manifest = withRelativePath(
      new File(['{"id":"demo.plugin"}'], "openclaw.plugin.json", { type: "application/json" }),
      "demo-plugin/openclaw.plugin.json",
    );
    fireEvent.change(getFolderInput(), { target: { files: [packageJson, manifest] } });

    await waitFor(() => {
      expect(screen.getByPlaceholderText("Plugin name").getAttribute("disabled")).toBeNull();
    });
    fireEvent.change(screen.getByPlaceholderText("Full commit SHA"), {
      target: { value: "abc123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Publish plugin" }));

    await waitFor(() => {
      expect(publishRelease).toHaveBeenCalledTimes(1);
    });
    const payload = publishRelease.mock.calls[0]?.[0].metadata;
    if (expected === undefined) {
      expect(payload).not.toHaveProperty("topics");
    } else {
      expect(payload.topics).toEqual(expected);
    }
    expect(publishRelease.mock.calls[0]?.[0].metadata).not.toHaveProperty("categories");
  });

  it("auto-fills a package changelog preview from the uploaded README", async () => {
    useSearchMock.mockReturnValue({
      ownerHandle: "vintageayu",
      name: "demo-plugin",
      displayName: "Demo Plugin",
      family: "code-plugin",
      nextVersion: "1.2.4",
      sourceRepo: "openclaw/demo-plugin",
    });
    generateChangelogPreview.mockResolvedValueOnce({
      changelog: "- Added README-driven install guidance.",
    });

    renderPublishRoute();

    uploadCodePluginPackage(
      {
        name: "demo-plugin",
        displayName: "Demo Plugin",
        version: "1.2.4",
        repository: "https://github.com/openclaw/demo-plugin.git",
      },
      "demo-plugin",
      "# Demo Plugin\n\nAdds install guidance.",
    );

    await waitFor(() => {
      expect(generateChangelogPreview).toHaveBeenCalledWith({
        name: "demo-plugin",
        family: "code-plugin",
        version: "1.2.4",
        readmeText: "# Demo Plugin\n\nAdds install guidance.",
        filePaths: ["package.json", "openclaw.plugin.json", "README.md"],
      });
      expect(
        (
          screen.getByPlaceholderText(
            "Describe what changed in this release...",
          ) as HTMLTextAreaElement
        ).value,
      ).toBe("- Added README-driven install guidance.");
    });
  });

  it.each([
    { description: "manual text", draft: "Manual release notes." },
    { description: "a manually cleared draft", draft: "" },
  ])("does not let a stale package changelog preview overwrite $description", async ({ draft }) => {
    useSearchMock.mockReturnValue({
      ownerHandle: "vintageayu",
      name: "demo-plugin",
      displayName: "Demo Plugin",
      family: "code-plugin",
      nextVersion: "1.2.4",
      sourceRepo: "openclaw/demo-plugin",
    });
    let resolvePreview: ((value: { changelog: string }) => void) | undefined;
    generateChangelogPreview.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePreview = resolve;
        }),
    );

    renderPublishRoute();

    uploadCodePluginPackage(
      {
        name: "demo-plugin",
        displayName: "Demo Plugin",
        version: "1.2.4",
        repository: "https://github.com/openclaw/demo-plugin.git",
      },
      "demo-plugin",
      "# Demo Plugin\n\nAdds install guidance.",
    );

    await waitFor(() => {
      expect(generateChangelogPreview).toHaveBeenCalledTimes(1);
    });
    const changelog = screen.getByPlaceholderText(
      "Describe what changed in this release...",
    ) as HTMLTextAreaElement;
    fireEvent.change(changelog, { target: { value: "Manual release notes." } });
    if (draft === "") fireEvent.change(changelog, { target: { value: "" } });
    await act(async () => {
      resolvePreview?.({ changelog: "- Stale generated text." });
    });

    expect(changelog.value).toBe(draft);
  });

  it("does not apply a package changelog preview after preview inputs change", async () => {
    useSearchMock.mockReturnValue({
      ownerHandle: "vintageayu",
      name: "demo-plugin",
      displayName: "Demo Plugin",
      family: "code-plugin",
      nextVersion: "1.2.4",
      sourceRepo: "openclaw/demo-plugin",
    });
    let resolvePreview: ((value: { changelog: string }) => void) | undefined;
    generateChangelogPreview.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePreview = resolve;
        }),
    );
    generateChangelogPreview.mockImplementationOnce(() => new Promise(() => {}));

    renderPublishRoute();

    uploadCodePluginPackage(
      {
        name: "demo-plugin",
        displayName: "Demo Plugin",
        version: "1.2.4",
        repository: "https://github.com/openclaw/demo-plugin.git",
      },
      "demo-plugin",
      "# Demo Plugin\n\nAdds install guidance.",
    );

    await waitFor(() => {
      expect(generateChangelogPreview).toHaveBeenCalledTimes(1);
    });
    fireEvent.change(screen.getByPlaceholderText("Version"), {
      target: { value: "1.2.5" },
    });
    await waitFor(() => {
      expect(generateChangelogPreview).toHaveBeenCalledTimes(2);
    });

    const changelog = screen.getByPlaceholderText(
      "Describe what changed in this release...",
    ) as HTMLTextAreaElement;
    resolvePreview?.({ changelog: "- Stale generated text." });

    await waitFor(() => {
      expect(changelog.value).toBe("");
    });
  });

  it("sends empty topics when they are cleared on a plugin version publish", async () => {
    useSearchMock.mockReturnValue({
      ownerHandle: "vintageayu",
      name: "demo-plugin",
      displayName: "Demo Plugin",
      family: "code-plugin",
      nextVersion: "1.2.4",
      sourceRepo: "openclaw/demo-plugin",
    });
    useQueryMock.mockImplementation((fn: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      const name = fn ? getFunctionName(fn as Parameters<typeof getFunctionName>[0]) : "";
      if (name === "packages:getManageContext") {
        return {
          package: {
            name: "demo-plugin",
            displayName: "Demo Plugin",
            categories: ["tools"],
            topics: ["GPU development"],
          },
          latestRelease: { version: "1.2.3" },
          suggestedCategories: [],
        };
      }
      if (name === "publishers:listMine") {
        return [makeVintageAyuMembership()];
      }
      return null;
    });

    renderPublishRoute();

    const packageJson = withRelativePath(
      new File(
        [
          makeCodePluginPackageJson({
            name: "demo-plugin",
            displayName: "Demo Plugin",
            version: "1.2.4",
            repository: "https://github.com/openclaw/demo-plugin.git",
          }),
        ],
        "package.json",
        { type: "application/json" },
      ),
      "demo-plugin/package.json",
    );
    const manifest = withRelativePath(
      new File(['{"id":"demo.plugin"}'], "openclaw.plugin.json", { type: "application/json" }),
      "demo-plugin/openclaw.plugin.json",
    );
    fireEvent.change(getFolderInput(), { target: { files: [packageJson, manifest] } });

    await waitFor(() => {
      expect(
        (
          screen.getByRole("button", {
            name: "Remove GPU development keyword",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
    });
    expect(screen.queryByRole("button", { name: "Categories" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove GPU development keyword" }));
    fireEvent.change(screen.getByPlaceholderText("Full commit SHA"), {
      target: { value: "abc123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Publish plugin" }));

    await waitFor(() => {
      expect(publishRelease).toHaveBeenCalledTimes(1);
    });
    expect(publishRelease).toHaveBeenCalledWith({
      ticket: "ticket-1",
      storageId: "storage:plugin.zip",
      metadata: expect.objectContaining({
        topics: [],
      }),
    });
    expect(publishRelease.mock.calls[0]?.[0].metadata).not.toHaveProperty("categories");
  });

  it("shows backend publish failures inline on the upload form", async () => {
    publishRelease.mockRejectedValueOnce(
      new Error(
        "demo-plugin declares openclaw.extensions entry ./dist/index.js, but that file is missing from the package. OpenClaw cannot load this plugin without it.",
      ),
    );
    renderPublishRoute();

    const packageJson = withRelativePath(
      new File(
        [
          makeCodePluginPackageJson({
            name: "demo-plugin",
            displayName: "Demo Plugin",
            version: "1.2.3",
            repository: "https://github.com/openclaw/demo-plugin.git",
          }),
        ],
        "package.json",
        { type: "application/json" },
      ),
      "demo-plugin/package.json",
    );
    const manifest = withRelativePath(
      new File(['{"id":"demo.plugin"}'], "openclaw.plugin.json", { type: "application/json" }),
      "demo-plugin/openclaw.plugin.json",
    );
    const dist = withRelativePath(
      new File(["export const demo = true;\n"], "index.js", { type: "text/javascript" }),
      "demo-plugin/dist/index.js",
    );

    fireEvent.change(getFolderInput(), { target: { files: [packageJson, manifest, dist] } });

    await waitFor(() => {
      expect(screen.getByDisplayValue("demo-plugin")).toBeTruthy();
    });

    fireEvent.change(screen.getByPlaceholderText("Full commit SHA"), {
      target: { value: "abc123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Publish plugin" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "openclaw.extensions entry ./dist/index.js, but that file is missing from the package",
      );
    });
    expect(toastErrorMock).toHaveBeenCalledWith(
      expect.stringContaining("openclaw.extensions entry ./dist/index.js"),
    );
  });

  it("surfaces missing OpenClaw compatibility metadata before publish", async () => {
    renderPublishRoute();

    const packageJson = withRelativePath(
      new File(
        [
          makeCodePluginPackageJson({
            name: "demo-plugin",
            displayName: "Demo Plugin",
            version: "1.2.3",
            openclaw: {
              extensions: ["./index.ts"],
            },
          }),
        ],
        "package.json",
        { type: "application/json" },
      ),
      "demo-plugin/package.json",
    );
    const manifest = withRelativePath(
      new File(
        [
          JSON.stringify({
            id: "demo.plugin",
            name: "Demo Plugin",
            configSchema: { type: "object", additionalProperties: false },
          }),
        ],
        "openclaw.plugin.json",
        { type: "application/json" },
      ),
      "demo-plugin/openclaw.plugin.json",
    );

    fireEvent.change(getFolderInput(), { target: { files: [packageJson, manifest] } });

    await waitFor(() => {
      expect(screen.getByText(/Fix package metadata:/i)).toBeTruthy();
    });

    expect(screen.getByText(/openclaw\.compat\.pluginApi/i)).toBeTruthy();
    expect(screen.getByText(/openclaw\.build\.openclawVersion/i)).toBeTruthy();
    expect(screen.getByText("Missing metadata")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Publish plugin" }).getAttribute("disabled"),
    ).not.toBeNull();
    expect(publishRelease).not.toHaveBeenCalled();
  });

  it("blocks scoped package names that do not match the selected owner", async () => {
    renderPublishRoute();

    const packageJson = withRelativePath(
      new File(
        [
          makeCodePluginPackageJson({
            name: "@openclaw/dronzer",
            displayName: "Dronzer Controller",
            version: "1.0.0",
            repository: "https://github.com/VintageAyu/dronzerclaw.git",
          }),
        ],
        "package.json",
        { type: "application/json" },
      ),
      "dronzer/package.json",
    );
    const manifest = withRelativePath(
      new File(['{"id":"dronzer"}'], "openclaw.plugin.json", { type: "application/json" }),
      "dronzer/openclaw.plugin.json",
    );

    fireEvent.change(getFolderInput(), { target: { files: [packageJson, manifest] } });

    await waitFor(() => {
      expect(screen.getByDisplayValue("@openclaw/dronzer")).toBeTruthy();
      expect(
        screen.getAllByText(/Package scope "@openclaw" must match selected owner "@vintageayu"/i)
          .length,
      ).toBeGreaterThan(0);
    });

    const docsLink = screen.getByRole("link", { name: /Learn how publishing works/i });
    expect(docsLink.getAttribute("href")).toBe(DocsLinks.clawhub.packageScopeFaq);
    expect(docsLink.getAttribute("target")).toBe("_blank");
    expect(docsLink.getAttribute("rel")).toBe("noopener noreferrer");
    expect(
      screen.getByRole("button", { name: "Publish plugin" }).getAttribute("disabled"),
    ).not.toBeNull();
    expect(publishRelease).not.toHaveBeenCalled();
  });

  it("does not mark the upload summary ready while validation errors are present", async () => {
    renderPublishRoute();

    const bigFile = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "too-big.bin", {
      type: "application/octet-stream",
    });

    fireEvent.change(getFolderInput(), { target: { files: [bigFile] } });

    await waitFor(() => {
      expect(screen.getAllByText(/file exceeds 10 MiB limit/i).length).toBeGreaterThan(0);
    });

    const summaryBorders = document.querySelectorAll(".border-emerald-300\\/45");
    expect(summaryBorders.length).toBe(0);
  });

  it("keeps native entrypoints on the code-plugin path even when a bundle marker exists", async () => {
    renderPublishRoute();

    const packageJson = withRelativePath(
      new File(
        [
          makeCodePluginPackageJson({
            name: "demo-bundle",
            displayName: "Demo Bundle",
            version: "0.4.0",
          }),
        ],
        "package.json",
        { type: "application/json" },
      ),
      "demo-bundle/package.json",
    );
    const manifest = withRelativePath(
      new File(['{"id":"demo.bundle"}'], "openclaw.plugin.json", { type: "application/json" }),
      "demo-bundle/openclaw.plugin.json",
    );
    const bundleMarker = withRelativePath(
      new File(['{"name":"Demo Bundle"}'], "plugin.json", { type: "application/json" }),
      "demo-bundle/.codex-plugin/plugin.json",
    );
    const binary = withRelativePath(
      new File([new Uint8Array([1, 2, 3])], "plugin.wasm", { type: "application/wasm" }),
      "demo-bundle/dist/plugin.wasm",
    );

    fireEvent.change(getFolderInput(), {
      target: { files: [packageJson, manifest, bundleMarker, binary] },
    });

    await waitFor(() => {
      expect(screen.getByDisplayValue("demo-bundle")).toBeTruthy();
      expect(screen.getByDisplayValue("Demo Bundle")).toBeTruthy();
      expect(screen.getByDisplayValue("0.4.0")).toBeTruthy();
      expect(screen.getByText("Code plugin")).toBeTruthy();
      expect(screen.queryByText("Bundle plugin")).toBeNull();
      expect(screen.getByText("Agent metadata")).toBeTruthy();
      expect(screen.queryByPlaceholderText("Bundle format")).toBeNull();
      expect(screen.getByText(/Replace folder/i)).toBeTruthy();
      expect(screen.getByText(/Clear package/i)).toBeTruthy();
    });
    expect(publishRelease).not.toHaveBeenCalled();
  });

  it("prefills metadata from a wrapped GitHub release package", async () => {
    renderPublishRoute();

    const packageJson = new File(
      [
        JSON.stringify({
          name: "@opik/opik-openclaw",
          version: "0.2.9",
          openclaw: {
            compat: {
              pluginApi: ">=2026.3.24-beta.2",
              minGatewayVersion: "2026.3.24-beta.2",
            },
            build: {
              openclawVersion: "2026.3.24-beta.2",
              pluginSdkVersion: "2026.3.24-beta.2",
            },
          },
          repository: {
            type: "git",
            url: "https://github.com/comet-ml/opik-openclaw.git",
          },
        }),
      ],
      "opik-openclaw-0.2.9/package.json",
      { type: "application/json" },
    );
    const manifest = new File(
      [JSON.stringify({ id: "opik-openclaw", name: "Opik" })],
      "opik-openclaw-0.2.9/openclaw.plugin.json",
      { type: "application/json" },
    );
    const readme = new File(["# Opik OpenClaw\n"], "opik-openclaw-0.2.9/README.md", {
      type: "text/markdown",
    });

    fireEvent.change(getFolderInput(), { target: { files: [packageJson, manifest, readme] } });

    await waitFor(() => {
      expect(screen.getByDisplayValue("@opik/opik-openclaw")).toBeTruthy();
      expect(screen.getByDisplayValue("Opik")).toBeTruthy();
      expect(screen.getByDisplayValue("0.2.9")).toBeTruthy();
      expect(screen.getByDisplayValue("comet-ml/opik-openclaw")).toBeTruthy();
      expect(screen.getByText(/Package detected/i)).toBeTruthy();
      expect(screen.queryByText(/^Compatibility:/i)).toBeNull();
      expect(screen.queryByText("Compatibility")).toBeNull();
      expect(screen.getByText("Package manifest")).toBeTruthy();
      expect(screen.getByText("Plugin manifest")).toBeTruthy();
      expect(screen.queryByText("opik-openclaw-0.2.9/package.json")).toBeNull();
    });
  });

  it("applies ignore rules before uploading a plugin folder", async () => {
    renderPublishRoute();

    const packageJson = withRelativePath(
      new File(
        [makeCodePluginPackageJson({ name: "demo-plugin", version: "1.0.0" })],
        "package.json",
        {
          type: "application/json",
        },
      ),
      "demo-plugin/package.json",
    );
    const ignoreFile = withRelativePath(
      new File(["dist/\n"], ".gitignore", { type: "text/plain" }),
      "demo-plugin/.gitignore",
    );
    const manifest = withRelativePath(
      new File(['{"id":"demo.plugin"}'], "openclaw.plugin.json", { type: "application/json" }),
      "demo-plugin/openclaw.plugin.json",
    );
    const kept = withRelativePath(
      new File(["export const demo = true;\n"], "index.js", { type: "text/javascript" }),
      "demo-plugin/src/index.js",
    );
    const ignoredNodeModules = withRelativePath(
      new File(["ignored"], "index.js", { type: "text/javascript" }),
      "demo-plugin/node_modules/dep/index.js",
    );
    const ignoredDist = withRelativePath(
      new File(["ignored"], "index.js", { type: "text/javascript" }),
      "demo-plugin/dist/index.js",
    );

    fireEvent.change(getFolderInput(), {
      target: { files: [packageJson, ignoreFile, manifest, kept, ignoredNodeModules, ignoredDist] },
    });
    await waitFor(() => {
      expect(screen.getByText(/Ignored: node_modules\/dep\/index\.js/i)).toBeTruthy();
    });

    fireEvent.change(screen.getByPlaceholderText("owner/repo"), {
      target: { value: "openclaw/demo-plugin" },
    });
    fireEvent.change(screen.getByPlaceholderText("Full commit SHA"), {
      target: { value: "abc123" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Publish plugin" }));

    await waitFor(() => {
      expect(publishRelease).toHaveBeenCalledTimes(1);
    });

    expect(beginUpload).toHaveBeenCalledTimes(1);
    expect(await uploadedZipPaths()).toEqual([
      ".gitignore",
      "dist/index.js",
      "openclaw.plugin.json",
      "package.json",
      "src/index.js",
    ]);
  });

  it("blocks plugin publish when a file exceeds 10MB", async () => {
    renderPublishRoute();

    const packageJson = withRelativePath(
      new File(
        [makeCodePluginPackageJson({ name: "demo-plugin", version: "1.0.0" })],
        "package.json",
        {
          type: "application/json",
        },
      ),
      "demo-plugin/package.json",
    );
    const manifest = withRelativePath(
      new File(['{"id":"demo.plugin"}'], "openclaw.plugin.json", { type: "application/json" }),
      "demo-plugin/openclaw.plugin.json",
    );
    const huge = withRelativePath(
      new File(["x"], "plugin.wasm", { type: "application/wasm" }),
      "demo-plugin/dist/plugin.wasm",
    );
    Object.defineProperty(huge, "size", {
      value: 10 * 1024 * 1024 + 1,
      configurable: true,
    });

    fireEvent.change(getFolderInput(), { target: { files: [packageJson, manifest, huge] } });

    await waitFor(() => {
      expect(screen.getAllByText(/file exceeds 10 MiB limit/i).length).toBeGreaterThan(0);
    });
    expect(screen.queryByRole("button", { name: "Publish plugin" })).toBeNull();
    expect(publishRelease).not.toHaveBeenCalled();
  });

  it("redirects to the dashboard for a legacy attempt-only receipt with no staged package", async () => {
    publishRelease.mockResolvedValueOnce({
      ok: true,
      status: "pending",
      attemptId: "publishAttempts:1",
      packageName: "demo-plugin",
      version: "1.0.0",
    });
    renderPublishRoute();

    const packageJson = withRelativePath(
      new File(
        [makeCodePluginPackageJson({ name: "demo-plugin", version: "1.0.0" })],
        "package.json",
        {
          type: "application/json",
        },
      ),
      "demo-plugin/package.json",
    );
    const manifest = withRelativePath(
      new File(['{"id":"demo.plugin"}'], "openclaw.plugin.json", { type: "application/json" }),
      "demo-plugin/openclaw.plugin.json",
    );
    const dist = withRelativePath(
      new File(["export const demo = true;\n"], "index.js", { type: "text/javascript" }),
      "demo-plugin/dist/index.js",
    );

    fireEvent.change(getFolderInput(), { target: { files: [packageJson, manifest, dist] } });
    await waitFor(() => {
      expect(screen.getByDisplayValue("demo-plugin")).toBeTruthy();
    });
    fireEvent.change(screen.getByPlaceholderText("owner/repo"), {
      target: { value: "openclaw/demo-plugin" },
    });
    fireEvent.change(screen.getByPlaceholderText("Full commit SHA"), {
      target: { value: "abc123" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Publish plugin" }));

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith({ to: "/dashboard" });
    });
    expect(screen.queryByText(/Running TruffleHog and ClawScan/i)).toBeNull();
    expect(screen.queryByText("Publishing release...")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Plugin submitted" })).toBeNull();
  });

  it("shows the submitted modal for a staged version of an existing plugin", async () => {
    useSearchMock.mockReturnValue({
      ownerHandle: "vintageayu",
      name: "demo-plugin",
      displayName: "Demo Plugin",
      family: "code-plugin",
      nextVersion: "1.2.4",
      sourceRepo: "openclaw/demo-plugin",
    });
    useQueryMock.mockImplementation((fn: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      const name = fn ? getFunctionName(fn as Parameters<typeof getFunctionName>[0]) : "";
      if (name === "packages:getManageContext") {
        return {
          package: { name: "demo-plugin", displayName: "Demo Plugin" },
          latestRelease: { version: "1.2.3" },
          suggestedCategories: [],
        };
      }
      if (name === "publishers:listMine") {
        return [makeVintageAyuMembership()];
      }
      return null;
    });
    publishRelease.mockResolvedValueOnce({
      ok: true,
      status: "pending",
      attemptId: "publishAttempts:2",
      packageName: "demo-plugin",
      version: "1.2.4",
    });
    renderPublishRoute();

    uploadCodePluginPackage({ name: "demo-plugin", version: "1.2.4" });
    await waitFor(() => {
      expect(screen.getByPlaceholderText("Full commit SHA").getAttribute("disabled")).toBeNull();
    });
    fireEvent.change(screen.getByPlaceholderText("Full commit SHA"), {
      target: { value: "abc123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Publish plugin" }));

    expect(await screen.findByRole("heading", { name: "Plugin submitted" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "View plugin" }).getAttribute("href")).toBe(
      "/vintageayu/plugins/demo-plugin",
    );
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByText("Publish received. Security checks are running.")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Publish plugin" }).getAttribute("disabled"),
    ).not.toBeNull();
    expect(screen.queryByRole("heading", { name: "Plugin submitted" })).toBeNull();
  });

  it("shows a canonical submitted modal for an existing plugin uploaded from the generic route", async () => {
    useQueryMock.mockImplementation((fn: unknown, args: unknown) => {
      if (args === "skip") return undefined;
      const name = fn ? getFunctionName(fn as Parameters<typeof getFunctionName>[0]) : "";
      if (name === "packages:getByName") {
        return {
          package: { name: "demo-plugin", displayName: "Demo Plugin" },
          latestRelease: { version: "1.2.3" },
          owner: { handle: "vintageayu" },
        };
      }
      if (name === "publishers:listMine") {
        return [makeVintageAyuMembership({ kind: "org", role: "publisher" })];
      }
      return null;
    });
    publishRelease.mockResolvedValueOnce({
      ok: true,
      status: "pending",
      attemptId: "publishAttempts:3",
      packageName: "demo-plugin",
      version: "1.2.4",
    });
    renderPublishRoute();

    uploadCodePluginPackage({
      name: "Demo-Plugin",
      displayName: "Demo Plugin",
      version: "1.2.4",
      repository: "https://github.com/openclaw/demo-plugin.git",
    });
    await waitFor(() => {
      expect(screen.getByPlaceholderText("Full commit SHA").getAttribute("disabled")).toBeNull();
    });
    fireEvent.change(screen.getByPlaceholderText("Full commit SHA"), {
      target: { value: "abc123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Publish plugin" }));

    expect(await screen.findByRole("heading", { name: "Plugin submitted" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "View plugin" }).getAttribute("href")).toBe(
      "/vintageayu/plugins/demo-plugin",
    );
    expect(
      screen.getByRole("link", { name: "clawhub.ai/vintageayu/plugins/demo-plugin" }),
    ).toBeTruthy();
  });

  it("warns when README references relative image paths but no source repo/commit is set", async () => {
    renderPublishRoute();

    uploadCodePluginPackage(
      { name: "demo-plugin", version: "1.0.0" },
      "demo-plugin",
      '# Demo Plugin\n\n![diagram](./images/foo.png)\n\n<img src="./images/bar.png" alt="x"/>',
    );

    await waitFor(() => {
      expect(screen.getByText(/2 package-relative image paths/i)).toBeTruthy();
    });
    expect(screen.getByText(/can't resolve them to your source host/i)).toBeTruthy();
    expect(screen.getByText(/\.\/images\/foo\.png/)).toBeTruthy();
    expect(screen.getByText(/\.\/images\/bar\.png/)).toBeTruthy();
  });

  it("warns when README picture source srcset references relative image paths", async () => {
    renderPublishRoute();

    uploadCodePluginPackage(
      { name: "demo-plugin", version: "1.0.0" },
      "demo-plugin",
      '# Demo Plugin\n\n<picture><source media="(prefers-color-scheme: dark)" srcset="./images/dark.png 1x, ./images/dark@2x.png 2x"><img src="https://example.com/fallback.png" alt="x"></picture>',
    );

    await waitFor(() => {
      expect(screen.getByText(/2 package-relative image paths/i)).toBeTruthy();
    });
    expect(screen.getByText(/\.\/images\/dark\.png/)).toBeTruthy();
    expect(screen.getByText(/\.\/images\/dark@2x\.png/)).toBeTruthy();
  });

  it("swaps the missing-source warning for a Package-path reminder once Source repo and a valid 40-hex Source commit are filled", async () => {
    renderPublishRoute();

    uploadCodePluginPackage(
      { name: "demo-plugin", version: "1.0.0" },
      "demo-plugin",
      "# Demo\n\n![diagram](./images/foo.png)\n",
    );

    await waitFor(() => {
      expect(screen.getByText(/a package-relative image path/i)).toBeTruthy();
    });
    // Before source is filled, the missing-source copy is shown.
    expect(screen.getByText(/Without Source repo \+ Commit SHA/i)).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText("owner/repo"), {
      target: { value: "openclaw/demo-plugin" },
    });
    // Use a real 40-hex SHA so buildReadmeAssetBaseUrl actually accepts it
    // and the publish form's promise lines up with the renderer's behavior.
    const validSha = "abc1234567890abcdef1234567890abcdef12345";
    fireEvent.change(screen.getByPlaceholderText("Full commit SHA"), {
      target: { value: validSha },
    });

    // After source is filled, the missing-source copy disappears but a softer
    // reminder remains, prompting the publisher to verify Package path against
    // the constructed raw.githubusercontent.com URL preview.
    await waitFor(() => {
      expect(screen.queryByText(/Without Source repo \+ Commit SHA/i)).toBeNull();
    });
    expect(screen.getByText(/make sure Package path matches/i)).toBeTruthy();
    expect(
      screen.getByText(
        new RegExp(`raw\\.githubusercontent\\.com/openclaw/demo-plugin/${validSha}/`, "i"),
      ),
    ).toBeTruthy();
  });

  it("keeps the missing-source warning when Source commit is not a valid 40-hex SHA, because the renderer would silently drop the rewrite", async () => {
    // Regression: the form previously accepted any non-empty Commit SHA and
    // promised relative README images would be served from raw.githubusercontent.com,
    // but buildReadmeAssetBaseUrl (used at render time) requires a 40-hex SHA
    // and silently returns undefined for shorter or otherwise malformed input.
    // The result: the publisher saw a green-light reminder, shipped, and the
    // detail page 404'd. The form must now hold the renderer's validation line.
    renderPublishRoute();

    uploadCodePluginPackage(
      { name: "demo-plugin", version: "1.0.0" },
      "demo-plugin",
      "# Demo\n\n![diagram](./images/foo.png)\n",
    );

    await waitFor(() => {
      expect(screen.getByText(/Without Source repo \+ Commit SHA/i)).toBeTruthy();
    });

    fireEvent.change(screen.getByPlaceholderText("owner/repo"), {
      target: { value: "openclaw/demo-plugin" },
    });
    // 7-char short SHA: GitHub itself would resolve this, but our render-time
    // base-URL builder rejects anything that isn't 40 hex chars, so the form
    // must keep showing the missing-source copy rather than the "will be
    // served from raw.githubusercontent.com" reminder.
    fireEvent.change(screen.getByPlaceholderText("Full commit SHA"), {
      target: { value: "abc1234" },
    });

    // Give React a tick to recompute the warning useMemo.
    await waitFor(() => {
      expect(screen.getByText(/Without Source repo \+ Commit SHA/i)).toBeTruthy();
    });
    expect(screen.queryByText(/make sure Package path matches/i)).toBeNull();
    expect(
      screen.queryByText(/raw\.githubusercontent\.com\/openclaw\/demo-plugin\/abc1234/i),
    ).toBeNull();
  });

  it("keeps the missing-source warning when Package path cannot be resolved safely", async () => {
    renderPublishRoute();

    uploadCodePluginPackage(
      { name: "demo-plugin", version: "1.0.0" },
      "demo-plugin",
      "# Demo\n\n![diagram](./images/foo.png)\n",
    );

    await waitFor(() => {
      expect(screen.getByText(/Without Source repo \+ Commit SHA/i)).toBeTruthy();
    });

    fireEvent.change(screen.getByPlaceholderText("owner/repo"), {
      target: { value: "openclaw/demo-plugin" },
    });
    fireEvent.change(screen.getByPlaceholderText("Full commit SHA"), {
      target: { value: "abc1234567890abcdef1234567890abcdef12345" },
    });
    fireEvent.change(screen.getByPlaceholderText("."), {
      target: { value: "../demo-plugin" },
    });

    await waitFor(() => {
      expect(screen.getByText(/Without Source repo \+ Commit SHA/i)).toBeTruthy();
    });
    expect(screen.queryByText(/make sure Package path matches/i)).toBeNull();
    expect(screen.queryByText(/raw\.githubusercontent\.com\/openclaw\/demo-plugin/i)).toBeNull();
  });

  it("stops nudging about Package path once source is filled and the README has no relative images", async () => {
    renderPublishRoute();

    uploadCodePluginPackage(
      { name: "demo-plugin", version: "1.0.0" },
      "demo-plugin",
      "# Demo\n\n![ok](https://example.com/foo.png)\n",
    );

    await waitFor(() => {
      expect(screen.getByDisplayValue("demo-plugin")).toBeTruthy();
    });
    fireEvent.change(screen.getByPlaceholderText("owner/repo"), {
      target: { value: "openclaw/demo-plugin" },
    });
    fireEvent.change(screen.getByPlaceholderText("Full commit SHA"), {
      target: { value: "abc1234567890abcdef1234567890abcdef12345" },
    });

    expect(screen.queryByText(/Your README references/i)).toBeNull();
    expect(screen.queryByText(/make sure Package path matches/i)).toBeNull();
  });

  it("keeps warning about root-absolute README image paths even when Source repo and Source commit are filled", async () => {
    renderPublishRoute();

    uploadCodePluginPackage(
      { name: "demo-plugin", version: "1.0.0" },
      "demo-plugin",
      "# Demo\n\n![logo](/static/logo.png)\n",
    );

    await waitFor(() => {
      expect(screen.getByText(/a root-absolute image path/i)).toBeTruthy();
    });

    fireEvent.change(screen.getByPlaceholderText("owner/repo"), {
      target: { value: "openclaw/demo-plugin" },
    });
    fireEvent.change(screen.getByPlaceholderText("Full commit SHA"), {
      target: { value: "abc1234567890abcdef1234567890abcdef12345" },
    });

    // Filling in source metadata must not silence the unresolvable warning,
    // because root-absolute paths are never rewritten by the renderer.
    expect(screen.getByText(/a root-absolute image path/i)).toBeTruthy();
    expect(screen.getByText(/\/static\/logo\.png/)).toBeTruthy();
  });

  it("does not warn when README only uses absolute image URLs", async () => {
    renderPublishRoute();

    uploadCodePluginPackage(
      { name: "demo-plugin", version: "1.0.0" },
      "demo-plugin",
      "# Demo\n\n![ok](https://example.com/foo.png)\n",
    );

    await waitFor(() => {
      expect(screen.getByDisplayValue("demo-plugin")).toBeTruthy();
    });
    expect(screen.queryByText(/Your README references/i)).toBeNull();
  });

  it("clears the README relative-asset warning when the user clears the selected package", async () => {
    renderPublishRoute();

    uploadCodePluginPackage(
      { name: "demo-plugin", version: "1.0.0" },
      "demo-plugin",
      "# Demo\n\n![diagram](./images/foo.png)\n",
    );

    await waitFor(() => {
      expect(screen.getByText(/a package-relative image path/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /Clear package/i }));

    // The Badge must not keep parroting the previous package's findings once
    // the user has cleared the selection — otherwise the next pick window
    // briefly shows stale warnings.
    await waitFor(() => {
      expect(screen.queryByText(/Your README references/i)).toBeNull();
    });
  });
});
