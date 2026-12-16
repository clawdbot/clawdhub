import { isScalar, parseDocument, visit } from "yaml";
import {
  MAX_FILE_BYTES,
  MAX_TEMPLATE_DIRECTORY_ENTRIES,
  validateTemplateBundledSources,
  validateTemplateDirectory,
  selectTemplateBundledPluginManifest,
  type TemplatePackageFile,
} from "./templateBundled.js";
import {
  findTemplatePackagePathHierarchyCollision,
  isSafeTemplatePackagePath,
  isTemplateScriptDestination,
  isTemplateDirectoryFile,
  templateSkillFileLookup,
  portablePathKey,
} from "./templatePaths.js";
import {
  TEMPLATE_BOOTSTRAP_FILE_NAMES,
  summarizeTemplateManifest,
  templateDependencyInventory,
  type TemplateDependencyInventory,
  validateTemplateManifest,
  type TemplateManifest,
  type TemplateManifestSummary,
  TEMPLATE_DEPENDENCY_INVENTORY_MAX_BYTES,
} from "./templates.js";
import { decodeUtf8Text } from "./textFiles.js";

export { MAX_TEMPLATE_DIRECTORY_ENTRIES };
export {
  MAX_FILE_BYTES as MAX_TEMPLATE_FILE_BYTES,
  MAX_DEPTH as MAX_TEMPLATE_DIRECTORY_DEPTH,
} from "./templateBundled.js";
export { templateDirectoryMember } from "./templatePaths.js";
export type TemplatePackageTextFile = TemplatePackageFile & {
  bytes?: Uint8Array;
  shebang?: boolean;
  executable?: boolean;
};
export type TemplatePackageValidationIssue = {
  code: string;
  path: string;
  message: string;
};
export type ValidatedTemplatePackage = {
  manifestPath: string;
  manifest: TemplateManifest;
  summary: TemplateManifestSummary;
  inventory: TemplateDependencyInventory;
  hasTemplateMarkdownBody: boolean;
  bundledSources: ReturnType<typeof validateTemplateBundledSources>;
};
const EXACT_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
export const MAX_TEMPLATE_MANIFEST_BYTES = 1024 * 1024;
const MAX_PACKAGE_BOOTSTRAP_BYTES = 2 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function issue(code: string, path: string, message: string): TemplatePackageValidationIssue {
  return { code, path, message };
}

function findUnsupportedYamlFeature(document: ReturnType<typeof parseDocument>) {
  let unsupportedFeature: string | undefined;
  visit(document, {
    Alias() {
      unsupportedFeature ??= "aliases";
    },
    Node(_key, node) {
      if (node.anchor) {
        unsupportedFeature ??= "anchors";
      } else if (node.tag) {
        unsupportedFeature ??= "explicit tags";
      }
    },
    Pair(_key, pair) {
      if (!isScalar(pair.key) || typeof pair.key.value !== "string") {
        unsupportedFeature ??= "non-string mapping keys";
      } else if (pair.key.value === "<<") {
        unsupportedFeature ??= "merge keys";
      }
    },
  });
  return unsupportedFeature;
}

/** Read the same alias/tag-free YAML used at publication (also for already-admitted artwork). */
export function parseTemplateMarkdownDocument(
  raw: string,
  manifestPath: string,
):
  | { value: unknown; templateMarkdownBody?: string }
  | { issues: TemplatePackageValidationIssue[] } {
  const markdown = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return {
      issues: [
        issue(
          "missing_template_frontmatter",
          manifestPath,
          `${manifestPath} must start with YAML frontmatter delimited by --- lines.`,
        ),
      ],
    };
  }
  const document = parseDocument(match[1], { prettyErrors: false, uniqueKeys: true });
  if (document.errors.length > 0) {
    return {
      issues: document.errors.map((error) =>
        issue("invalid_template_frontmatter", manifestPath, error.message),
      ),
    };
  }
  const unsupportedFeature = findUnsupportedYamlFeature(document);
  if (unsupportedFeature) {
    return {
      issues: [
        issue(
          "unsupported_template_yaml_feature",
          manifestPath,
          `${manifestPath} uses ${unsupportedFeature}; CLAW.md frontmatter must map directly to JSON data.`,
        ),
      ],
    };
  }
  try {
    return {
      value: document.toJSON(),
      templateMarkdownBody: markdown.slice(match[0].length),
    };
  } catch (error) {
    return {
      issues: [
        issue(
          "invalid_template_frontmatter",
          manifestPath,
          error instanceof Error ? error.message : "Could not parse Template frontmatter.",
        ),
      ],
    };
  }
}

/** Select only declared dependency metadata before the complete package validation. */
export function templateBundledMetadataPaths(
  raw: string,
  manifestPath: string,
  packagePaths: readonly string[],
): string[] {
  const parsed = parseTemplateMarkdownDocument(raw, manifestPath);
  if ("issues" in parsed) return [];
  const validated = validateTemplateManifest(parsed.value);
  if (!validated.ok) return [];
  return [
    ...(validated.manifest.skills ?? []).flatMap((entry) =>
      "path" in entry ? [`${entry.path}/SKILL.md`] : [],
    ),
    ...(validated.manifest.plugins ?? []).flatMap((entry) => {
      if (!("path" in entry)) return [];
      try {
        const paths = packagePaths
          .filter((path) => path.startsWith(`${entry.path}/`))
          .map((path) => path.slice(entry.path.length + 1));
        const marker = selectTemplateBundledPluginManifest(paths);
        return [marker.path, ...(marker.format === undefined ? ["package.json"] : [])].map(
          (path) => `${entry.path}/${path}`,
        );
      } catch {
        // Complete validation reports missing or invalid dependency metadata.
        return [];
      }
    }),
  ];
}

const scriptPath =
  /\.(?:[cm]?[jt]sx?|sh|bash|zsh|fish|ksh|csh|tcsh|awk|tcl|applescript|groovy|psm1|ps1|bat|cmd|pyw?|rb|pl|php|lua|swift|r|vbs)$/i;

export function hasTemplateScriptMarker(path: string, shebang: boolean, executable = false) {
  return shebang || scriptPath.test(path) || (executable && !isTemplateSupportFile(path));
}

function isTemplateSupportFile(path: string) {
  return (
    /\.(?:mdx?|rst|txt|csv|json|ya?ml|toml|svg|xml|html|css)$/i.test(path) ||
    /(?:^|\/)(?:readme|license|notice|changelog)$/i.test(path)
  );
}

const scriptPrefix = "template-scripts/";

export function validateTemplateScriptDirectory(
  files: readonly TemplatePackageFile[],
  directories: readonly string[] = [],
) {
  if (directories.some((path) => !isSafeTemplatePackagePath(path))) {
    throw new Error("Use folder names that work on all supported systems for optional scripts.");
  }
  if (
    directories.length &&
    findTemplatePackagePathHierarchyCollision(
      files.map((file) => file.path),
      directories.map((path) => path + "/"),
    )
  ) {
    throw new Error("An optional script cannot also be a folder.");
  }
  validateTemplateDirectory("template-scripts", [
    ...files,
    ...directories.map((path) => ({ path, size: 0 })),
  ]);
}

export function templateScriptLayout(manifest: TemplateManifest, manifestPath: string) {
  const workspaceTargets = [
    ...Object.keys(manifest.workspace?.bootstrapFiles ?? {}),
    ...(manifest.workspace?.files ?? []).map((entry) => entry.path),
  ];
  const sources = [
    ...Object.values(manifest.workspace?.bootstrapFiles ?? {}).map((entry) => entry.source),
    ...(manifest.workspace?.files ?? []).map((entry) => entry.source),
  ];
  const skills = (manifest.skills ?? []).flatMap((row) => ("path" in row ? [row.path + "/"] : []));
  const bundled = [
    ...skills,
    ...(manifest.plugins ?? []).flatMap((row) => ("path" in row ? [row.path + "/"] : [])),
  ];
  const targets = new Set(
    [...workspaceTargets, "CLAW.md", "BOOTSTRAP.md", "SOUL.md"].map(portablePathKey),
  );
  const installed = new Set([manifestPath, ...sources].map(portablePathKey));
  const folders = bundled.map(portablePathKey);
  const isBundledSource = (source: string) => {
    const key = portablePathKey(source);
    return folders.some((folder) => key.startsWith(folder));
  };
  const scriptDestination = (source: string) => {
    if (
      !source.startsWith(scriptPrefix) ||
      installed.has(portablePathKey(source)) ||
      isBundledSource(source)
    )
      return undefined;
    const path = source.slice(scriptPrefix.length);
    return isTemplateScriptDestination(path, targets) ? path : undefined;
  };
  return { workspaceTargets, sources, skills, isBundledSource, scriptDestination };
}

export function validateTemplatePackageContents(input: {
  packageName: string;
  version: string;
  packageJson: unknown;
  files: readonly TemplatePackageTextFile[];
  publicSubmission?: boolean;
  scriptDirectories?: readonly string[];
}):
  | { ok: true; value: ValidatedTemplatePackage }
  | { ok: false; issues: TemplatePackageValidationIssue[] } {
  const issues: TemplatePackageValidationIssue[] = [];
  if (!isRecord(input.packageJson)) {
    return {
      ok: false,
      issues: [
        issue("missing_package_json", "package.json", "Template packages require package.json."),
      ],
    };
  }
  const declaredName = typeof input.packageJson.name === "string" ? input.packageJson.name : "";
  const declaredVersion =
    typeof input.packageJson.version === "string" ? input.packageJson.version : "";
  const openclaw = isRecord(input.packageJson.openclaw) ? input.packageJson.openclaw : undefined;
  const manifestPath = typeof openclaw?.template === "string" ? openclaw.template : "";
  if (declaredName !== input.packageName) {
    issues.push(
      issue("package_name_mismatch", "package.json.name", `Must match ${input.packageName}.`),
    );
  }
  if (!EXACT_VERSION_PATTERN.test(declaredVersion) || declaredVersion !== input.version) {
    issues.push(
      issue(
        "package_version_mismatch",
        "package.json.version",
        `Must be exact semver ${input.version}.`,
      ),
    );
  }
  if (
    Object.hasOwn(openclaw ?? {}, "claw") ||
    !manifestPath ||
    manifestPath.split("/").at(-1) !== "CLAW.md" ||
    !isSafeTemplatePackagePath(manifestPath)
  ) {
    issues.push(
      issue(
        "invalid_template_manifest_path",
        "package.json.openclaw.template",
        "Must use only openclaw.template naming a safe package-relative CLAW.md.",
      ),
    );
  }
  if (issues.length > 0) return { ok: false, issues };

  const fileByPath = new Map<string, TemplatePackageTextFile>();
  const portablePaths = new Set<string>();
  let usesScriptFolder = Boolean(input.scriptDirectories?.length);
  for (const file of input.files) {
    if (!isSafeTemplatePackagePath(file.path)) {
      issues.push(
        issue(
          "invalid_package_path",
          file.path,
          "Package files must use safe canonical package-relative paths.",
        ),
      );
      continue;
    }
    const key = portablePathKey(file.path);
    usesScriptFolder ||= key === "template-scripts" || key.startsWith(scriptPrefix);
    if (portablePaths.has(key)) {
      issues.push(
        issue(
          "duplicate_portable_path",
          file.path,
          "Package paths must be unique across supported filesystems.",
        ),
      );
    } else {
      portablePaths.add(key);
      fileByPath.set(file.path, file);
    }
  }
  const hierarchyCollision = findTemplatePackagePathHierarchyCollision([...fileByPath.keys()]);
  if (hierarchyCollision) {
    issues.push(
      issue(
        "portable_path_hierarchy_collision",
        hierarchyCollision.descendant,
        `Package file ${hierarchyCollision.ancestor} cannot also be an ancestor of ${hierarchyCollision.descendant}.`,
      ),
    );
  }
  const manifestFile = fileByPath.get(manifestPath);
  if (!manifestFile || manifestFile.text === undefined) {
    issues.push(
      issue(
        "missing_template_manifest",
        manifestPath,
        "The declared Template manifest is missing or is not UTF-8 text.",
      ),
    );
    return { ok: false, issues };
  }
  if (new TextEncoder().encode(manifestFile.text).byteLength > MAX_TEMPLATE_MANIFEST_BYTES) {
    return {
      ok: false,
      issues: [
        issue(
          "template_manifest_too_large",
          manifestPath,
          `The Template manifest exceeds ${MAX_TEMPLATE_MANIFEST_BYTES} bytes.`,
        ),
      ],
    };
  }
  const parsed = parseTemplateMarkdownDocument(manifestFile.text, manifestPath);
  if ("issues" in parsed) return { ok: false, issues: parsed.issues };
  const validated = validateTemplateManifest(parsed.value);
  if (!validated.ok) {
    return {
      ok: false,
      issues: validated.issues.map((entry) =>
        issue("invalid_template_manifest", entry.path, entry.message),
      ),
    };
  }
  const hasTemplateMarkdownBody = (parsed.templateMarkdownBody?.trim().length ?? 0) > 0;
  const implicitSoulPath = "SOUL.md";
  const { workspaceTargets, sources, skills, scriptDestination } = templateScriptLayout(
    validated.manifest,
    manifestPath,
  );
  const hasImplicitSoulConflict =
    workspaceTargets.some((path) => portablePathKey(path) === portablePathKey(implicitSoulPath)) ||
    findTemplatePackagePathHierarchyCollision([implicitSoulPath, ...workspaceTargets]) !== null;
  if (hasTemplateMarkdownBody && hasImplicitSoulConflict) {
    issues.push(
      issue(
        "template_body_soul_conflict",
        "$.workspace",
        "CLAW.md body content and an explicit SOUL.md workspace declaration cannot both be present.",
      ),
    );
  }

  const packageBootstrap = [...fileByPath.values()].find(
    (file) => portablePathKey(file.path) === portablePathKey("BOOTSTRAP.md"),
  );
  if (packageBootstrap && packageBootstrap.path !== "BOOTSTRAP.md") {
    issues.push(
      issue(
        "invalid_package_path",
        packageBootstrap.path,
        "Package-root bootstrap files must use the exact path BOOTSTRAP.md.",
      ),
    );
  } else if (packageBootstrap) {
    if (packageBootstrap.text === undefined) {
      issues.push(
        issue(
          "package_bootstrap_invalid",
          "BOOTSTRAP.md",
          "Package-root BOOTSTRAP.md must be UTF-8 text.",
        ),
      );
    } else if (
      new TextEncoder().encode(packageBootstrap.text).byteLength > MAX_PACKAGE_BOOTSTRAP_BYTES
    ) {
      issues.push(
        issue(
          "package_bootstrap_too_large",
          "BOOTSTRAP.md",
          `Package-root BOOTSTRAP.md exceeds ${MAX_PACKAGE_BOOTSTRAP_BYTES} bytes.`,
        ),
      );
    } else if (packageBootstrap.text.trim().length === 0) {
      issues.push(
        issue(
          "package_bootstrap_empty",
          "BOOTSTRAP.md",
          "Package-root BOOTSTRAP.md must contain first-run instructions.",
        ),
      );
    }
  }

  for (const file of fileByPath.values()) {
    if (portablePathKey(file.path).startsWith("profiles/")) {
      issues.push(
        issue(
          "retired_template_profile",
          file.path,
          "Template profiles are no longer supported. Move native settings into CLAW.md agent and extensions into CLAW.md plugins.",
        ),
      );
    }
  }

  const instructionNames = new Set(TEMPLATE_BOOTSTRAP_FILE_NAMES.map(portablePathKey));
  const instructions = new Set([
    "BOOTSTRAP.md",
    ...Object.values(validated.manifest.workspace?.bootstrapFiles ?? {}).map((row) => row.source),
    ...(validated.manifest.workspace?.files ?? [])
      .filter((row) => instructionNames.has(portablePathKey(row.path)))
      .map((row) => row.source),
  ]);
  const scripts: TemplatePackageTextFile[] = [];
  for (const file of input.publicSubmission ? input.files : []) {
    const key = portablePathKey(file.path);
    if (key.startsWith(scriptPrefix) && sources.includes(file.path)) {
      issues.push(
        issue(
          "invalid_template_script",
          file.path,
          "Keep workspace sources outside template-scripts/.",
        ),
      );
      continue;
    }
    const executable = file.executable && file.text !== undefined && !file.text.includes("\0");
    const script = hasTemplateScriptMarker(
      file.path,
      file.shebang ?? file.text?.startsWith("#!") ?? false,
      executable,
    );
    if (key === "template-scripts" || isTemplateDirectoryFile(key, scriptPrefix)) {
      if (
        !script ||
        !scriptDestination(file.path) ||
        file.text === undefined ||
        file.text.includes("\0")
      ) {
        issues.push(
          issue(
            "invalid_template_script",
            file.path,
            script
              ? "Use a separate text file for each optional script."
              : "Use a script extension, add an interpreter line (#!), or mark the file executable.",
          ),
        );
      }
      scripts.push(file);
    } else if (
      (script && (file.path === "BOOTSTRAP.md" || sources.includes(file.path))) ||
      (validated.manifest.workspace?.files ?? []).some(
        (row) => row.source === file.path && hasTemplateScriptMarker(row.path, false, executable),
      ) ||
      skills.some(
        (dir) =>
          isTemplateDirectoryFile(file.path, dir) && file.path !== dir + "SKILL.md" && script,
      )
    ) {
      if (!usesScriptFolder && !instructions.has(file.path)) {
        const size =
          file.bytes?.byteLength ?? file.size ?? new TextEncoder().encode(file.text).byteLength;
        if (size <= MAX_FILE_BYTES) {
          const text = file.text ?? (file.bytes && decodeUtf8Text(file.bytes));
          if (typeof text === "string" && !text.includes("\0")) continue;
        }
      }
      issues.push(
        issue(
          "embedded_template_script",
          file.path,
          "Move this script to template-scripts/ before publishing.",
        ),
      );
    }
  }
  if (scripts.length || (input.publicSubmission && input.scriptDirectories?.length)) {
    try {
      validateTemplateScriptDirectory(scripts, input.scriptDirectories);
    } catch (error) {
      issues.push(
        issue(
          "invalid_template_script",
          scriptPrefix,
          error instanceof Error ? error.message : "Invalid script directory.",
        ),
      );
    }
  }
  for (const source of sources) {
    if (!fileByPath.has(source)) {
      issues.push(
        issue(
          "missing_workspace_source",
          source,
          "Declared workspace source is missing from the package.",
        ),
      );
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  let bundledSources: ReturnType<typeof validateTemplateBundledSources>;
  try {
    bundledSources = validateTemplateBundledSources(validated.manifest, input.files);
  } catch (error) {
    return {
      ok: false,
      issues: [
        issue(
          "invalid_bundled_dependency",
          "$.skills/plugins",
          error instanceof Error ? error.message : "Invalid bundled dependency.",
        ),
      ],
    };
  }
  if (scripts.length) {
    const occupied = templateSkillFileLookup(
      [...fileByPath.keys()],
      bundledSources.filter((item) => item.kind === "skill"),
    );
    for (const file of scripts) {
      if (occupied(file.path.slice(scriptPrefix.length))) {
        return {
          ok: false,
          issues: [
            issue(
              "invalid_template_script",
              file.path,
              "A bundled skill already uses this file name. Choose another name for the script.",
            ),
          ],
        };
      }
    }
  }
  const summary = summarizeTemplateManifest(validated.manifest, {
    templateMarkdownBody: hasTemplateMarkdownBody,
  });
  const inventory = templateDependencyInventory(validated.manifest, bundledSources);
  // Leave document headroom for the release envelope and its other bounded metadata.
  if (
    new TextEncoder().encode(JSON.stringify(inventory)).byteLength >
    TEMPLATE_DEPENDENCY_INVENTORY_MAX_BYTES
  ) {
    return {
      ok: false,
      issues: [
        issue(
          "template_inventory_too_large",
          "$.skills/plugins",
          `Template dependency inventory exceeds ${TEMPLATE_DEPENDENCY_INVENTORY_MAX_BYTES} bytes.`,
        ),
      ],
    };
  }
  if (packageBootstrap) {
    summary.workspace.bootstrapFiles = [...summary.workspace.bootstrapFiles, "BOOTSTRAP.md"].sort();
  }
  return {
    ok: true,
    value: {
      manifestPath,
      manifest: validated.manifest,
      summary,
      inventory,
      hasTemplateMarkdownBody,
      bundledSources,
    },
  };
}

export { TEMPLATE_BOOTSTRAP_FILE_NAMES } from "./templates.js";

export {
  findTemplatePackagePathHierarchyCollision,
  isSafeTemplatePackagePath,
} from "./templatePaths.js";
