export function parseScopedPackageName(name: string): { scope: string; name: string } | null {
  const trimmed = name.trim();
  if (!trimmed.startsWith("@")) return null;

  const slashIndex = trimmed.indexOf("/");
  if (slashIndex <= 1 || slashIndex === trimmed.length - 1) return null;

  const scope = trimmed.slice(0, slashIndex);
  const packageName = trimmed.slice(slashIndex + 1);
  if (packageName.includes("/")) return null;

  return { scope, name: packageName };
}

export function displayPluginPackageName(name: string) {
  return parseScopedPackageName(name)?.name ?? name;
}

type PluginRouteOptions = {
  ownerHandle?: string | null;
  version?: string | null;
  // Only IDs verified by the registry resolver may be used as link targets.
  routeId?: string | null;
  officialId?: string | null;
};

function cleanOwnerHandle(ownerHandle: string | null | undefined) {
  return ownerHandle?.trim().replace(/^@+/, "") || null;
}

function routeSegment(value: string) {
  return encodeURIComponent(value.trim().replace(/^@+/, ""));
}

export function buildPluginDetailHref(name: string, options: PluginRouteOptions = {}) {
  const scoped = parseScopedPackageName(name);
  if (options.officialId) return `/plugins/${routeSegment(options.officialId)}`;
  const publisher = cleanOwnerHandle(options.ownerHandle);
  if (publisher && options.routeId) {
    return `/${routeSegment(publisher)}/plugins/${routeSegment(options.routeId)}`;
  }
  const ownerHandle = cleanOwnerHandle(scoped?.scope) ?? publisher;

  if (ownerHandle) {
    return `/${routeSegment(ownerHandle)}/plugins/${routeSegment(scoped?.name ?? name)}`;
  }

  if (!scoped) return `/plugins/${encodeURIComponent(name)}`;

  return `/plugins/@${encodeURIComponent(scoped.scope.slice(1))}/${encodeURIComponent(
    scoped.name,
  )}`;
}

export function buildPluginSecurityAuditHref(name: string, options: PluginRouteOptions = {}) {
  // Historical audits always identify a distribution, not its current public shortcut.
  const href = `${buildPluginDetailHref(name, { ownerHandle: options.ownerHandle })}/security-audit`;
  if (!options.version) return href;
  const search = new URLSearchParams({ version: options.version });
  return `${href}?${search.toString()}`;
}

// Preserve the complete search string (including a pinned historical version) across redirects.
export function buildLegacyPluginRedirectHref(
  detailHref: string,
  location: { pathname: string; searchStr?: string; hash?: string },
  detailSegmentCount = 2,
) {
  const [nested] = location.pathname.split("/").filter(Boolean).slice(detailSegmentCount);
  const path =
    nested === "security-audit" || nested === "security"
      ? detailHref + "/security-audit"
      : detailHref;
  return path + (location.searchStr ?? "") + (location.hash ? "#" + location.hash : "");
}

export function buildPluginValidationHref(name: string, options: PluginRouteOptions = {}) {
  return `${buildPluginDetailHref(name, options)}#validation`;
}

export function packageNameFromScopedRoute(scope: string, name: string) {
  if (!scope.startsWith("@") || !name || name.includes("/")) return null;
  return `${scope}/${name}`;
}

export function packageNameFromPublisherPluginRoute(owner: string, name: string) {
  const ownerHandle = cleanOwnerHandle(owner);
  if (!ownerHandle || !name || name.includes("/")) return null;
  return `@${ownerHandle}/${name}`;
}
