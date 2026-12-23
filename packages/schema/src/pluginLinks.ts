export type PluginLinks = {
  homepage?: string;
  privacyPolicyUrl?: string;
  termsOfServiceUrl?: string;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readHttpsLink(manifest: unknown, keys: readonly string[]): string | undefined {
  const fields = record(manifest);
  for (const key of keys) {
    const value = fields?.[key];
    if (typeof value !== "string") continue;
    const raw = value.trim();
    // URL alone also accepts missing slashes, backslashes and embedded newlines.
    if (!/^https:\/\/[^/?#]/i.test(raw) || /[\\\s\p{Cc}]/u.test(raw)) continue;
    try {
      const url = new URL(raw);
      if (!url.username && !url.password) return url.href;
    } catch {
      // An invalid display link must not hide another spelling or a lower-priority source.
    }
  }
  return undefined;
}

/** Resolve display links independently of the manifest selected for the plugin runtime. */
export function resolvePluginLinks(input: {
  openclaw?: unknown;
  codex?: unknown;
  claude?: unknown;
  agentPlugins?: unknown;
}): PluginLinks {
  const codexInterface = record(input.codex)?.interface;
  function first(rootKeys: readonly string[], codexKeys: readonly string[]) {
    return (
      readHttpsLink(input.openclaw, rootKeys) ??
      readHttpsLink(codexInterface, codexKeys) ??
      readHttpsLink(input.claude, rootKeys) ??
      readHttpsLink(input.agentPlugins, rootKeys)
    );
  }
  const homepage = first(["homepage"], ["websiteURL", "websiteUrl"]);
  const privacyPolicyUrl = first(
    ["privacyPolicyUrl", "privacyPolicyURL"],
    ["privacyPolicyURL", "privacyPolicyUrl"],
  );
  const termsOfServiceUrl = first(
    ["termsOfServiceUrl", "termsOfServiceURL"],
    ["termsOfServiceURL", "termsOfServiceUrl"],
  );
  return {
    ...(homepage && { homepage }),
    ...(privacyPolicyUrl && { privacyPolicyUrl }),
    ...(termsOfServiceUrl && { termsOfServiceUrl }),
  };
}
