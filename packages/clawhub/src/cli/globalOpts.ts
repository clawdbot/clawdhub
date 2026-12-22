import { mkdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import { lock } from "proper-lockfile";
import { resolveClawdbotDefaultWorkspace } from "./clawdbotConfig.js";
import { pathExists } from "./fs.js";
import { DEFAULT_REGISTRY, DEFAULT_SITE } from "./registry.js";
import type { GlobalOpts } from "./types.js";

export async function resolveGlobalOpts(raw: {
  workdir?: string;
  dir?: string;
  site?: string;
  registry?: string;
}): Promise<GlobalOpts> {
  const workdir = await resolveWorkdir(raw.workdir);
  const dir = resolve(workdir, raw.dir ?? "skills");
  const site = raw.site ?? process.env.CLAWHUB_SITE ?? process.env.CLAWDHUB_SITE ?? DEFAULT_SITE;
  const registrySource = raw.registry
    ? "cli"
    : process.env.CLAWHUB_REGISTRY || process.env.CLAWDHUB_REGISTRY
      ? "env"
      : "default";
  const registry =
    raw.registry ??
    process.env.CLAWHUB_REGISTRY ??
    process.env.CLAWDHUB_REGISTRY ??
    DEFAULT_REGISTRY;
  return { workdir, dir, site, registry, registrySource };
}

async function resolveWorkdir(explicit?: string) {
  if (explicit?.trim()) return resolve(explicit.trim());
  const envWorkdir = process.env.CLAWHUB_WORKDIR?.trim() ?? process.env.CLAWDHUB_WORKDIR?.trim();
  if (envWorkdir) return resolve(envWorkdir);

  const cwd = resolve(process.cwd());
  const hasMarker = await hasClawhubMarker(cwd);
  if (hasMarker) return cwd;

  const clawdbotWorkspace = await resolveClawdbotDefaultWorkspace();
  return clawdbotWorkspace ? resolve(clawdbotWorkspace) : cwd;
}

async function hasClawhubMarker(workdir: string) {
  const lockfile = join(workdir, ".clawhub", "lock.json");
  if (await pathExists(lockfile)) return true;
  const markerDir = join(workdir, ".clawhub");
  if (await pathExists(markerDir)) return true;
  const legacyLockfile = join(workdir, ".clawdhub", "lock.json");
  if (await pathExists(legacyLockfile)) return true;
  const legacyMarkerDir = join(workdir, ".clawdhub");
  return pathExists(legacyMarkerDir);
}

type CommandActionArgs = Parameters<Parameters<Command["action"]>[0]>;

export function createGlobalOptsAction(resolveOptions: () => Promise<GlobalOpts>) {
  return (action: (opts: GlobalOpts, ...args: CommandActionArgs) => Promise<unknown>) =>
    async (...args: CommandActionArgs) => {
      const opts = await resolveOptions();
      await action(opts, ...args);
    };
}

// Serialize both shared lockfile writes and skill tree swaps, including when
// separate workdirs point at the same skills directory. Consistent acquisition
// order avoids deadlocks if the directories overlap across commands.
export async function withSkillWorkspaceLock<T>(opts: GlobalOpts, action: () => Promise<T>) {
  const directories = [opts.workdir, opts.dir];
  await Promise.all(directories.map((path) => mkdir(path, { recursive: true })));
  const roots = [...new Set(await Promise.all(directories.map((path) => realpath(path))))].sort();
  const releases: Array<() => Promise<void>> = [];
  try {
    for (const root of roots) {
      releases.push(
        await lock(root, {
          lockfilePath: join(root, ".clawhub-skills.lock"),
          stale: 120_000,
          retries: { retries: 8, minTimeout: 100, maxTimeout: 1_000 },
        }),
      );
    }
    return await action();
  } finally {
    await Promise.all(releases.map((release) => release()));
  }
}
