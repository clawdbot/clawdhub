/* @vitest-environment node */
import { createHash } from "node:crypto";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { selectFixedSkillPublicSource } from "./clawscan-diagnostic-fixed-registry";
import { materializeFixedSkill } from "./clawscan-diagnostic-fixed038";
import { downloadFixedPublicSource } from "./clawscan-diagnostic-public-source";

vi.mock("./clawscan-diagnostic-fixed-registry", () => ({
  selectFixedSkillPublicSource: vi.fn(),
}));

const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const contents = Object.fromEntries(
  ["README.md", "SKILL.md", "a.txt", "b.txt", "c.txt", "notes/a b#?.txt"].map((path) => [
    path,
    Buffer.from(`inert control: ${path}\n`),
  ]),
);
const files = Object.entries(contents).map(([path, bytes]) => ({
  path,
  sha256: hash(bytes),
  size: bytes.length,
}));
const manifestSha256 = hash(JSON.stringify(files));
const control = {
  manifest: { archiveSha256: "0".repeat(64), manifestSha256, files },
  retrievalProvenance: {
    kind: "immutable-public-git-files",
    origin: "https://raw.githubusercontent.com",
    repository: "example/inert",
    commit: "1".repeat(40),
    subtree: "skills/control",
    manifestSha256,
    fileCount: files.length,
    originalApiDownload: "https://example.invalid/original",
  },
};
const base = `https://raw.githubusercontent.com/example/inert/${"1".repeat(40)}/skills/control/`;
const urls = new Map(
  files.map((file) => [file.path.split("/").map(encodeURIComponent).join("/"), file.path]),
);
const selected = vi.mocked(selectFixedSkillPublicSource);
const setControl = (value = control) =>
  selected.mockReturnValue(
    structuredClone(value) as ReturnType<typeof selectFixedSkillPublicSource>,
  );
const pathFor = (url: string) => {
  expect(url.startsWith(base)).toBe(true);
  const path = urls.get(url.slice(base.length));
  if (!path) throw new Error("Unexpected control URL");
  return path;
};

beforeEach(() => {
  selected.mockReset();
  setControl();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error("Unexpected network request"))),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("transfers a synthetic fixed manifest anonymously and passes unchanged ZIP materialization", async () => {
  let active = 0;
  let peak = 0;
  const fetch = vi.fn(async (url: string) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 0));
    active--;
    return new Response(contents[pathFor(url)]);
  });
  vi.stubGlobal("fetch", fetch);
  const archive = await downloadFixedPublicSource("014");
  expect(selected).toHaveBeenCalledExactlyOnceWith("014");
  expect(fetch).toHaveBeenCalledTimes(files.length);
  expect(peak).toBe(4);
  const signals = new Set<AbortSignal>();
  for (const [url, options] of fetch.mock.calls as unknown as [string, RequestInit][]) {
    pathFor(url);
    expect(options).toEqual({
      signal: expect.any(AbortSignal),
      redirect: "error",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    signals.add(options.signal!);
  }
  expect(signals.size).toBe(1);
  const unpacked = unzipSync(archive);
  expect(Object.keys(unpacked)).toEqual(files.map((file) => file.path));
  for (const file of files) expect(Buffer.from(unpacked[file.path])).toEqual(contents[file.path]);
  const root = await mkdtemp(join(tmpdir(), "fixed-public-control-"));
  const target = join(root, "original");
  try {
    expect(await materializeFixedSkill(archive, target, control.manifest)).toMatchObject({
      files: files.length,
      manifestSha256,
      transferSha256: hash(archive),
      originalCompressedArchiveIdentityProven: false,
    });
    await chmod(join(target, "notes"), 0o700);
    await chmod(target, 0o700);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each(["../014", "999", "https://example.invalid/override"])(
  "does not turn unsupported selector %s into a network target",
  async (fixture) => {
    selected.mockImplementation(() => {
      throw new Error("Only sealed fixed original public sources are supported");
    });
    await expect(downloadFixedPublicSource(fixture)).rejects.toThrow("Only sealed");
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.each(["../escape", "/absolute", "a/../../escape", "a\\escape", "a//b", "a/./b"])(
  "rejects manifest path escape %s before downloading",
  async (path) => {
    const changed = structuredClone(control);
    changed.manifest.files[0].path = path;
    changed.manifest.manifestSha256 = hash(JSON.stringify(changed.manifest.files));
    changed.retrievalProvenance.manifestSha256 = changed.manifest.manifestSha256;
    setControl(changed);
    await expect(downloadFixedPublicSource("014")).rejects.toThrow("identity differs");
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.each(["hash", "count", "bytes", "duplicate", "commit", "subtree"])(
  "rejects %s identity drift before downloading",
  async (mutation) => {
    const changed = structuredClone(control);
    if (mutation === "hash") changed.retrievalProvenance.manifestSha256 = "0".repeat(64);
    if (mutation === "count") changed.retrievalProvenance.fileCount++;
    if (mutation === "bytes") changed.manifest.files[0].size++;
    if (mutation === "duplicate") changed.manifest.files[0] = changed.manifest.files[1];
    if (mutation === "commit") changed.retrievalProvenance.commit = "main";
    if (mutation === "subtree") changed.retrievalProvenance.subtree = "../escape";
    setControl(changed);
    await expect(downloadFixedPublicSource("014")).rejects.toThrow("identity differs");
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.each(["missing", "truncated", "oversized", "hash", "redirect", "followed-redirect"])(
  "rejects a %s file without retrying or returning a ZIP",
  async (failure) => {
    const requested: string[] = [];
    const fetch = vi.fn(async (url: string) => {
      const path = pathFor(url);
      requested.push(path);
      if (failure === "missing") return new Response(null, { status: 404 });
      if (failure === "redirect")
        return new Response(null, {
          status: 302,
          headers: { Location: "https://example.invalid" },
        });
      const bytes = contents[path];
      if (failure === "truncated") return new Response(bytes.subarray(1));
      if (failure === "oversized") return new Response(Buffer.concat([bytes, Buffer.from("x")]));
      if (failure === "hash") return new Response(Buffer.alloc(bytes.length));
      const response = new Response(bytes);
      Object.defineProperty(response, "redirected", { value: true });
      return response;
    });
    vi.stubGlobal("fetch", fetch);
    await expect(downloadFixedPublicSource("014")).rejects.toThrow("Fixed original public source");
    expect(new Set(requested).size).toBe(requested.length);
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(4);
  },
);

it.each(["headers", "body"])(
  "aborts every request when the shared deadline expires during %s",
  async (stall) => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const fetch = vi.fn((_url: string, options: RequestInit) => {
      signals.push(options.signal!);
      if (stall === "headers") return new Promise<Response>(() => {});
      return Promise.resolve(
        new Response(new ReadableStream({ pull: () => new Promise(() => {}) })),
      );
    });
    vi.stubGlobal("fetch", fetch);
    const result = downloadFixedPublicSource("014");
    const rejected = expect(result).rejects.toThrow("deadline exceeded");
    await vi.advanceTimersByTimeAsync(60_000);
    await rejected;
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(new Set(signals).size).toBe(1);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("settles sibling reads and releases their locks before reporting a failed file", async () => {
  let failFirst: (() => void) | undefined;
  const released: number[] = [];
  const readers = Array.from({ length: 3 }, (_, index) => ({
    read: vi.fn(() => new Promise<ReadableStreamReadResult<Uint8Array>>(() => {})),
    cancel: vi.fn(async () => {}),
    releaseLock: vi.fn(() => released.push(index)),
  }));
  let nextReader = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (pathFor(url) === files[0].path)
        return new Promise<Response>((resolve) => {
          failFirst = () => resolve(new Response(null, { status: 404 }));
        });
      const reader = readers[nextReader++];
      return Promise.resolve({
        status: 200,
        redirected: false,
        url,
        body: { getReader: () => reader },
      } as unknown as Response);
    }),
  );
  const result = downloadFixedPublicSource("014").catch((error) => {
    expect(released).toHaveLength(3);
    throw error;
  });
  const rejected = expect(result).rejects.toThrow("download unavailable");
  await vi.waitFor(() =>
    expect(readers.every((reader) => reader.read.mock.calls.length === 1)).toBe(true),
  );
  expect(failFirst).toBeTypeOf("function");
  failFirst!();
  await rejected;
  for (const reader of readers) {
    expect(reader.cancel).toHaveBeenCalledOnce();
    expect(reader.releaseLock).toHaveBeenCalledOnce();
  }
});
