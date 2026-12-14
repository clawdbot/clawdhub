import { caseFold } from "unicode-case-folding";

const WINDOWS_INVALID_PATH_CHARS = /[<>:"|?*]/;
const WINDOWS_RESERVED_PATH_SEGMENT = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const UNICODE_CONTROL_CHARACTER = /\p{Cc}/u;

export function hasPortablePathSegments(normalized: string): boolean {
  return normalized
    .split("/")
    .every(
      (segment) =>
        segment !== "" &&
        segment !== "." &&
        segment !== ".." &&
        !WINDOWS_INVALID_PATH_CHARS.test(segment) &&
        !UNICODE_CONTROL_CHARACTER.test(segment) &&
        !segment.endsWith(".") &&
        !segment.endsWith(" ") &&
        !WINDOWS_RESERVED_PATH_SEGMENT.test(segment),
    );
}

export function portablePathKey(value: string): string {
  return caseFold(value.replaceAll("\\", "/").normalize("NFC"));
}

export function isSafeTemplatePackagePath(value: string): boolean {
  const normalized = value.replaceAll("\\", "/");
  if (
    !normalized ||
    normalized !== value ||
    normalized !== normalized.trim() ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:\//.test(normalized)
  ) {
    return false;
  }
  return hasPortablePathSegments(normalized);
}

export function templateDirectoryMember(path: string, prefix: string) {
  if (!path.startsWith(prefix)) return undefined;
  const relative = path.slice(prefix.length);
  const ignored = portablePathKey(relative)
    .split("/")
    .findIndex((part) => part === ".git" || part === "node_modules");
  if (ignored < 0) return path;
  return ignored ? prefix + relative.split("/").slice(0, ignored).join("/") : undefined;
}

export function isTemplateDirectoryFile(path: string, prefix: string) {
  return templateDirectoryMember(path, prefix) === path;
}

export function isTemplateScriptDestination(path: string, targets: Set<string>) {
  const key = portablePathKey(path);
  if (
    !isSafeTemplatePackagePath(path) ||
    key.split("/").some((part) => part.startsWith(".") || part === "node_modules")
  )
    return false;
  for (const target of targets) {
    if (target === key || target.startsWith(key + "/") || key.startsWith(target + "/"))
      return false;
  }
  return true;
}

export function findTemplatePackagePathHierarchyCollision(
  paths: readonly string[],
  descendants: readonly string[] = paths,
): { ancestor: string; descendant: string } | null {
  const pathByKey = new Map(paths.map((path) => [portablePathKey(path), path]));
  for (const descendant of descendants) {
    const segments = portablePathKey(descendant).split("/");
    for (let length = 1; length < segments.length; length += 1) {
      const ancestor = pathByKey.get(segments.slice(0, length).join("/"));
      if (ancestor !== undefined) {
        return { ancestor, descendant };
      }
    }
  }
  return null;
}

export function templateSkillFileLookup(
  paths: readonly string[],
  skills: readonly { path?: string; name?: string }[],
) {
  const targets = new Set<string>();
  for (const item of skills) {
    if (!item.path) continue;
    const id =
      item.name && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(item.name)
        ? item.name
        : item.path.split("/").at(-1)!;
    const prefix = item.path + "/";
    for (const source of paths) {
      if (isTemplateDirectoryFile(source, prefix))
        targets.add(portablePathKey("skills/" + id + "/" + source.slice(prefix.length)));
    }
  }
  return (path: string) => !isTemplateScriptDestination(path, targets);
}
