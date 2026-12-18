import { createHash } from "node:crypto";
import {
  downloadFixedSkill,
  materializeFixedSkill,
  ORIGINAL038_SOURCE,
} from "./clawscan-diagnostic-fixed038";
import registry from "./diagnostic-capture/fixed-originals.json";

export const FIXED_SKILL_REGISTRY_SHA256 =
  "46ad9d562c2cec672457ed2baa8eb2cf3f08fc69e49134992f12cc81284d39c5";

export function validateFixedSkillRegistry(value: unknown) {
  if (
    createHash("sha256").update(JSON.stringify(value)).digest("hex") !== FIXED_SKILL_REGISTRY_SHA256
  )
    throw new Error("Fixed original registry identity differs");
  return value as typeof registry;
}

const approved = structuredClone(validateFixedSkillRegistry(registry));
if (approved.source !== ORIGINAL038_SOURCE)
  throw new Error("Fixed original registry source differs");
export const FIXED_ORIGINAL_SELECTORS = [
  "original-038-encrypted",
  "original-079-encrypted",
  ...approved.originals.map((entry) => entry.selector),
];

const publicSources = {
  "014": {
    repository: "citrolabs/ego-lite",
    commit: "4cf79356509bccdead17863250b442f60a881c25",
    subtree: "skills/ego-browser",
    manifestSha256: "fe14f86e0c27f92c946d52cf6685445d49ef934eb3c99b05fc8a026b2f003827",
    fileCount: 22,
  },
  "013": {
    repository: "Ricardodpalmeida/whetstone",
    commit: "1b9c81059a3b36946a031b131341cc556bf25ca9",
    subtree: "skills/whetstone",
    manifestSha256: "f8c91902ec4e11b9f37b707c8aa3f41533e8523b1c3b93a0f0eed9ef2a887619",
    fileCount: 34,
  },
} as const;

export function selectFixedSkillPublicSource(fixture: string) {
  if (fixture !== "014" && fixture !== "013")
    throw new Error("Only sealed fixed original public sources are supported");
  const source = publicSources[fixture];
  const entry = approved.originals.find((value) => value.fixture === fixture);
  if (
    !entry ||
    entry.manifestSha256 !== source.manifestSha256 ||
    entry.files.length !== source.fileCount ||
    createHash("sha256").update(JSON.stringify(entry.files)).digest("hex") !== source.manifestSha256
  )
    throw new Error("Fixed original public source identity differs");
  return {
    manifest: {
      archiveSha256: "0".repeat(64),
      manifestSha256: entry.manifestSha256,
      files: structuredClone(entry.files),
    },
    retrievalProvenance: {
      kind: "immutable-public-git-files" as const,
      origin: "https://raw.githubusercontent.com" as const,
      ...source,
      originalApiDownload: entry.download,
    },
  };
}

export function selectFixedSkill(fixture: string) {
  const entry = approved.originals.find((value) => value.fixture === fixture);
  if (!entry) throw new Error("Only fixed originals are supported");
  // Copy the sealed value: callers cannot mutate the registry for a later selection.
  const identity = structuredClone(entry);
  const manifest = {
    archiveSha256: "0".repeat(64),
    manifestSha256: identity.manifestSha256,
    files: identity.files,
  };
  const publicSource =
    fixture === "014" || fixture === "013" ? selectFixedSkillPublicSource(fixture) : null;
  return {
    id: identity.id,
    package: identity.package,
    version: identity.version,
    manifest,
    identity,
    registrySha256: FIXED_SKILL_REGISTRY_SHA256,
    ...(publicSource ? { retrievalProvenance: publicSource.retrievalProvenance } : {}),
    // Choose the sealed transport before requesting anything; an API refusal never retries elsewhere.
    download: () =>
      publicSource
        ? import("./clawscan-diagnostic-public-source").then(({ downloadFixedPublicSource }) =>
            downloadFixedPublicSource(fixture),
          )
        : downloadFixedSkill(identity.download),
    materialize: (archive: Buffer, target: string) =>
      materializeFixedSkill(archive, target, manifest),
  };
}
