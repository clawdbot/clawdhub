export type PublicSkillVersionParsed = {
  description?: string;
  license?: "MIT-0";
  clawdis?: {
    os?: string[];
    nix?: { plugin?: boolean; systems?: string[] };
    requires?: { env?: string[]; config?: string[] };
    envVars?: Array<{ name: string; required?: boolean; description?: string }>;
  };
};

type SkillSetupEntry = {
  key: string;
  required: boolean;
};

function addSetupEntry(
  entries: SkillSetupEntry[],
  seen: Set<string>,
  key: string,
  required: boolean,
) {
  const normalizedKey = key.trim();
  if (!normalizedKey) return;
  if (seen.has(normalizedKey)) return;
  seen.add(normalizedKey);
  entries.push({
    key: normalizedKey,
    required,
  });
}

export function buildSkillMetadata(parsed: PublicSkillVersionParsed | undefined) {
  const clawdis = parsed?.clawdis;
  if (!clawdis) return null;

  const entries: SkillSetupEntry[] = [];
  const seen = new Set<string>();

  for (const key of clawdis.requires?.env ?? []) {
    addSetupEntry(entries, seen, key, true);
  }
  for (const key of clawdis.requires?.config ?? []) {
    addSetupEntry(entries, seen, key, true);
  }
  for (const entry of clawdis.envVars ?? []) {
    addSetupEntry(entries, seen, entry.name, entry.required ?? true);
  }

  return {
    setup: entries,
    os: clawdis.os ?? null,
    systems: clawdis.nix?.systems ?? null,
  };
}
