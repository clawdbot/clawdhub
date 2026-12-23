import "./arkConfig.js";
import { fromJsonSchema } from "arktype";
import { resolvePluginLinks } from "./pluginLinks.js";

// Pinned from the official $id URLs below. Keep the schema data local: neither
// the CLI nor a publish/backfill action should resolve an uploaded URL.
const schema100 = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  title: "Agent Plugins Manifest",
  description:
    "Machine-readable schema for plugin.json in Agent Plugins 1.0.0. The Agent Plugins specification defines additional semantic and operational requirements.",
  type: "object",
  properties: {
    $schema: {
      const: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
      description:
        "Canonical identifier of the plugin manifest schema for the Agent Plugins version targeted by this document.",
    },
    name: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      pattern: "^(?!.*(?:--|\\.\\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$",
      description: "Human-readable plugin name.",
    },
    version: {
      type: "string",
    },
    description: {
      type: "string",
    },
    author: {
      type: "object",
      properties: {
        name: {
          type: "string",
        },
        email: {
          type: "string",
        },
        url: {
          type: "string",
        },
      },
      additionalProperties: false,
    },
    homepage: {
      type: "string",
    },
    repository: {
      type: "string",
    },
    license: {
      type: "string",
    },
    keywords: {
      type: "array",
      items: {
        type: "string",
      },
    },
    extensions: {
      type: "object",
      description:
        "Client-specific manifest data keyed by reverse-domain extension namespace. Agent Plugins assigns no semantics to namespace object contents.",
      additionalProperties: {
        type: "object",
      },
    },
  },
  required: ["$schema", "name"],
  additionalProperties: false,
} as const;

const schema110 = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
  title: "Agent Plugins Manifest",
  description:
    "Machine-readable schema for plugin.json in Agent Plugins 1.1.0. The Agent Plugins specification defines additional semantic and operational requirements.",
  $comment:
    "When loading a plugin, clients must report and ignore unrecognized top-level properties, then validate the remaining manifest against this schema. All other schema violations are fatal.",
  type: "object",
  properties: {
    $schema: {
      const: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
      description:
        "Canonical identifier of the plugin manifest schema for the Agent Plugins version targeted by this document.",
    },
    name: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      pattern: "^[a-z0-9]",
      not: {
        pattern: "[^a-z0-9.-]|[.-]$|--|[.][.]",
      },
      description: "Portable plugin name.",
    },
    version: {
      type: "string",
    },
    displayName: {
      type: "string",
      description: "Human-readable plugin name for presentation.",
    },
    description: {
      type: "string",
    },
    author: {
      type: "object",
      properties: {
        name: {
          type: "string",
        },
        email: {
          type: "string",
        },
        url: {
          type: "string",
        },
      },
      additionalProperties: false,
    },
    homepage: {
      type: "string",
    },
    repository: {
      type: "string",
    },
    license: {
      type: "string",
    },
    privacyPolicyUrl: {
      type: "string",
      description: "Publisher's privacy policy URL (HTTPS recommended).",
    },
    termsOfServiceUrl: {
      type: "string",
      description: "Publisher's terms of service URL (HTTPS recommended).",
    },
    keywords: {
      type: "array",
      items: {
        type: "string",
      },
    },
    extensions: {
      type: "object",
      description:
        "Plugin extension data keyed by reverse-domain namespace. Agent Plugins assigns no semantics to namespace object contents.",
      additionalProperties: {
        type: "object",
      },
    },
  },
  required: ["$schema", "name"],
  additionalProperties: false,
} as const;

const validate100 = fromJsonSchema(schema100);
const validate110 = fromJsonSchema(schema110);

export const MAX_AGENT_PLUGIN_MANIFEST_BYTES = 256 * 1024;

/** Portable compatibility is strict about the original bytes; listing publication is not. */
export function parseAgentPluginManifest(
  bytes: Uint8Array | undefined,
  mode: "artifact" | "publish" = "artifact",
) {
  if (!bytes || bytes.byteLength > MAX_AGENT_PLUGIN_MANIFEST_BYTES) return undefined;
  let manifest: unknown;
  try {
    manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
  if (mode === "artifact") {
    return validate100.allows(manifest) || validate110.allows(manifest) ? manifest : undefined;
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return undefined;
  const fields = manifest as Record<string, unknown>;
  const links = resolvePluginLinks({ agentPlugins: fields });
  // Leave the pinned schemas intact; only these display fields can never invalidate a plugin.
  for (const key of [
    "homepage",
    "privacyPolicyUrl",
    "privacyPolicyURL",
    "termsOfServiceUrl",
    "termsOfServiceURL",
  ]) {
    delete fields[key];
  }
  if (validate100.allows(fields) || validate110.allows(fields)) return { ...fields, ...links };
  return undefined;
}
