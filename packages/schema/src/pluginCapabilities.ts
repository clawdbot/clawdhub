/** Array-valued OpenClaw manifest contracts, from src/plugins/manifest-contract-keys.ts. */
const contractKeys = [
  "codeModeExecutors",
  "agentToolResultMiddleware",
  "trustedToolPolicies",
  "externalAuthProviders",
  "decisionProviders",
  "embeddingProviders",
  "speechProviders",
  "realtimeTranscriptionProviders",
  "selectDictationOnInstall",
  "downloadDictationModelOnInstall",
  "realtimeVoiceProviders",
  "mediaUnderstandingProviders",
  "transcriptSourceProviders",
  "documentExtractors",
  "imageGenerationProviders",
  "videoGenerationProviders",
  "musicGenerationProviders",
  "webContentExtractors",
  "webFetchProviders",
  "webSearchProviders",
  "workerProviders",
  "workerProfileSuggestions",
  "storageProviders",
  "usageProviders",
  "migrationProviders",
  "gatewayMethodDispatch",
  "commandRuntimeCapabilities",
  "sessionScheduledTurns",
  "subagentProfiles",
  "repositoryIntegrations",
  "conversationAccess",
  "tools",
] as const;

export const PLUGIN_CAPABILITIES = contractKeys.map((contractKey) => ({
  contractKey,
  slug: contractKey
    .replace(/Providers$/, "")
    .replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase()),
}));
const known = new Set(PLUGIN_CAPABILITIES.map(({ slug }) => slug));

/** Canonical order makes equivalent intersections share URL and cursor state. */
export function parsePluginCapabilities(input: unknown): string[] {
  if (typeof input !== "string") return [];
  return [
    ...new Set(
      input
        .split(",")
        .map((part) => part.trim())
        .filter((slug) => known.has(slug)),
    ),
  ].sort();
}

export function pluginCapabilitiesFromContracts(contracts: unknown): string[] {
  if (!contracts || typeof contracts !== "object" || Array.isArray(contracts)) return [];
  return PLUGIN_CAPABILITIES.filter(({ contractKey }) => {
    const values: unknown = (contracts as Record<string, unknown>)[contractKey];
    return (
      Array.isArray(values) && values.some((value) => typeof value === "string" && value.trim())
    );
  })
    .map(({ slug }) => slug)
    .sort();
}
