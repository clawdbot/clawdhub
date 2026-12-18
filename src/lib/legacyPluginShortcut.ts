import { notFound, redirect } from "@tanstack/react-router";
import { buildSkillDetailHref } from "./ownerRoute";
import {
  buildLegacyPluginRedirectHref,
  buildPluginDetailHref,
  parseScopedPackageName,
} from "./pluginRoutes";
import { fetchOfficialShortlinkTarget } from "./publicPluginBrowse";

// One decision in the parent before any nested audit or scanner can select a different listing.
export async function resolveLegacyPluginShortcut({
  params,
  location,
  abortController,
}: {
  params: { name: string };
  location: { pathname: string; searchStr?: string; hash?: string };
  abortController: AbortController;
}) {
  if (parseScopedPackageName(params.name)) {
    throw redirect({
      href: buildLegacyPluginRedirectHref(buildPluginDetailHref(params.name), location),
      statusCode: 308,
    });
  }
  const pluginsOnly = location.pathname.startsWith("/plugins/");
  const target = await fetchOfficialShortlinkTarget(
    params.name,
    abortController.signal,
    pluginsOnly,
  );
  if (!target || (pluginsOnly && target.kind !== "plugin")) throw notFound();
  // Bare plugin details render here; scoped, nested and /packages URLs remain redirects.
  if (
    pluginsOnly &&
    target.kind === "plugin" &&
    location.pathname.split("/").filter(Boolean).length === 2
  )
    return { officialPlugin: target };
  const href =
    target.kind === "plugin"
      ? buildPluginDetailHref(target.name, target)
      : buildSkillDetailHref(target.ownerHandle, target.slug);
  throw redirect({ href: buildLegacyPluginRedirectHref(href, location), replace: true });
}
