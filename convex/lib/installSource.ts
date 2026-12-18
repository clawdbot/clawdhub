import type { PackageFamily } from "clawhub-schema";
import { v, type Infer } from "convex/values";

const INSTALL_SOURCES = [
  "openclaw-control-ui",
  "openclaw-chat",
  "openclaw-cli",
  "openclaw-welcome",
] as const;

export const installSource = v.union(
  v.literal(INSTALL_SOURCES[0]),
  v.literal(INSTALL_SOURCES[1]),
  v.literal(INSTALL_SOURCES[2]),
  v.literal(INSTALL_SOURCES[3]),
);
export type InstallSource = Infer<typeof installSource>;
export const installSources: readonly InstallSource[] = INSTALL_SOURCES;

/** The label is analytics attribution only: missing or unknown values are ignored. */
export function parseInstallSource(
  request: Request,
  family: PackageFamily,
): InstallSource | undefined {
  if (family !== "code-plugin" && family !== "bundle-plugin") return undefined;
  const value = new URL(request.url).searchParams.get("installSource");
  return INSTALL_SOURCES.find((source) => source === value);
}
