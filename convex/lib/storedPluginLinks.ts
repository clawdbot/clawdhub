import { isAgentPluginManifest } from "clawhub-schema/pluginInput";
import { resolvePluginLinks } from "clawhub-schema/pluginLinks";
import type { Doc } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { sha256Hex } from "./hash";

/** Historical listing links come from the signed file inventory, not extracted metadata or package.json. */
export async function readStoredPluginLinks(
  ctx: Pick<ActionCtx, "storage">,
  files: Doc<"packageReleases">["files"],
) {
  const read = async (path: string): Promise<unknown> => {
    const matches = files.filter((file) => file.path === path);
    if (matches.length !== 1 || matches[0].size > 256 * 1024) return undefined;
    const file = matches[0];
    const blob = await ctx.storage.get(file.storageId);
    // A missing blob is operationally different from an invalid optional manifest:
    // don't persist a lower-priority URL when we cannot read the higher-priority input.
    if (!blob || blob.size !== file.size) throw new Error("Missing or mismatched manifest blob");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if ((await sha256Hex(bytes)) !== file.sha256.toLowerCase())
      throw new Error("Mismatched manifest digest");
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return JSON.parse(text) as unknown;
    } catch {
      return undefined;
    }
  };
  const manifests: Parameters<typeof resolvePluginLinks>[0] = {};
  let links: ReturnType<typeof resolvePluginLinks> = {};
  for (const [source, path] of [
    ["openclaw", "openclaw.plugin.json"],
    ["codex", ".codex-plugin/plugin.json"],
    ["claude", ".claude-plugin/plugin.json"],
    ["agentPlugins", "plugin.json"],
  ] as const) {
    const raw = await read(path);
    if (raw === undefined || (source === "agentPlugins" && !isAgentPluginManifest(raw))) continue;
    manifests[source] = raw;
    links = resolvePluginLinks(manifests);
    // An unreadable lower-priority companion cannot invalidate three already-resolved links.
    if (links.homepage && links.privacyPolicyUrl && links.termsOfServiceUrl) break;
  }
  return links;
}
