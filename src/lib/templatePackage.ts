import { notFound } from "@tanstack/react-router";
import { fetchPackageDetail, PackageApiError } from "./packageApi";
import { normalizePublisherHandle, packageNameFromPublisherTemplateRoute } from "./templateRoutes";

export async function loadTemplatePackage(
  params: { owner: string; slug: string },
  view?: "template-detail" | "template-inventory",
  officialVersion?: string,
) {
  const requestedName = packageNameFromPublisherTemplateRoute(params.owner, params.slug);
  if (!requestedName) throw notFound();
  const requestedOwner = normalizePublisherHandle(params.owner);
  const fetchDetail = (name: string) =>
    view ? fetchPackageDetail(name, view) : fetchPackageDetail(name);
  // A web shortcut names exactly the feed-approved release; it has no viewer or unscoped fallback.
  let detail =
    officialVersion === undefined
      ? await fetchDetail(requestedName)
      : await fetchPackageDetail(requestedName, view, "anonymous").catch((error: unknown) => {
          if (
            error instanceof PackageApiError &&
            (error.status === 401 || error.status === 403 || error.status === 423)
          )
            throw notFound();
          throw error;
        });
  if (!detail.package && officialVersion === undefined) {
    const unscoped = await fetchDetail(params.slug);
    if (unscoped.package && normalizePublisherHandle(unscoped.owner?.handle) === requestedOwner)
      detail = unscoped;
  }
  if (
    !detail.package ||
    detail.package.family !== "template" ||
    normalizePublisherHandle(detail.owner?.handle) !== requestedOwner ||
    (officialVersion !== undefined &&
      (detail.package.name !== requestedName ||
        detail.package.latestVersion !== officialVersion ||
        detail.package.channel !== "official" ||
        !detail.package.isOfficial ||
        detail.package.scanStatus === "malicious"))
  )
    throw notFound();
  return { ...detail, package: detail.package };
}
