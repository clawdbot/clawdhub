import { createHash } from "node:crypto";
import { zipSync } from "fflate";
import { selectFixedSkillPublicSource } from "./clawscan-diagnostic-fixed-registry";

const DEADLINE_MS = 60_000;
const PARALLEL_REQUESTS = 4;
const MAXIMUM_BYTES = 10 * 1024 * 1024;
const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const safePath = (path: string) =>
  path.length > 0 &&
  path.length < 500 &&
  !/[\\:\u0000-\u001f\u007f]/.test(path) &&
  path.split("/").every((part) => part && part !== "." && part !== "..");

async function withinDeadline<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return operation();
      }),
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export async function downloadFixedPublicSource(fixture: string) {
  const { manifest, retrievalProvenance: source } = selectFixedSkillPublicSource(fixture);
  if (
    source.origin !== "https://raw.githubusercontent.com" ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(source.repository) ||
    !/^[a-f0-9]{40}$/.test(source.commit) ||
    !safePath(source.subtree) ||
    manifest.files.length !== source.fileCount ||
    hash(JSON.stringify(manifest.files)) !== source.manifestSha256 ||
    manifest.manifestSha256 !== source.manifestSha256 ||
    new Set(manifest.files.map((file) => file.path)).size !== manifest.files.length ||
    manifest.files.some(
      (file) =>
        !safePath(file.path) ||
        !/^[a-f0-9]{64}$/.test(file.sha256) ||
        !Number.isSafeInteger(file.size) ||
        file.size < 0,
    ) ||
    manifest.files.reduce((total, file) => total + file.size, 0) > MAXIMUM_BYTES
  )
    throw new Error("Fixed original public source identity differs");

  const controller = new AbortController();
  const { signal } = controller;
  // One deadline covers the whole manifest, including every response body.
  const timer = setTimeout(
    () => controller.abort(new Error("Fixed original public source deadline exceeded")),
    DEADLINE_MS,
  );
  const verified: Buffer[] = [];
  let next = 0;
  const worker = async () => {
    while (next < manifest.files.length) {
      signal.throwIfAborted();
      const index = next++;
      const file = manifest.files[index];
      const path = `${source.subtree}/${file.path}`.split("/").map(encodeURIComponent).join("/");
      const url = `${source.origin}/${source.repository}/${source.commit}/${path}`;
      const response = await withinDeadline(
        () =>
          fetch(url, {
            signal,
            redirect: "error",
            credentials: "omit",
            referrerPolicy: "no-referrer",
          }),
        signal,
      );
      if (
        response.status !== 200 ||
        response.redirected ||
        (response.url && response.url !== url) ||
        !response.body
      ) {
        void response.body?.cancel().catch(() => {});
        throw new Error("Fixed original public source download unavailable");
      }
      const reader = response.body.getReader();
      const bytes = Buffer.alloc(file.size);
      let total = 0;
      try {
        for (;;) {
          const { done, value } = await withinDeadline(() => reader.read(), signal);
          if (done) break;
          if (total + value.byteLength > file.size)
            throw new Error("Fixed original public source file exceeds size");
          bytes.set(value, total);
          total += value.byteLength;
        }
        if (total !== file.size || hash(bytes) !== file.sha256)
          throw new Error("Fixed original public source file identity mismatch");
        verified[index] = bytes;
      } catch (error) {
        void reader.cancel().catch(() => {});
        throw error;
      } finally {
        reader.releaseLock();
      }
    }
  };
  const workers = Array.from({ length: PARALLEL_REQUESTS }, worker);
  try {
    await Promise.all(workers);
    signal.throwIfAborted();
    // This ZIP is only a transfer container. The unchanged materializer verifies all files again.
    const archive = Buffer.from(
      zipSync(
        Object.fromEntries(manifest.files.map((file, index) => [file.path, verified[index]])),
        { level: 0, mtime: new Date(1980, 0, 1) },
      ),
    );
    if (archive.length > MAXIMUM_BYTES)
      throw new Error("Fixed original public source archive exceeds limit");
    return archive;
  } catch (error) {
    controller.abort(error);
    await Promise.allSettled(workers);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
