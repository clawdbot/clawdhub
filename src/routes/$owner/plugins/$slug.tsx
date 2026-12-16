import { createFileRoute, notFound, redirect, useRouter } from "@tanstack/react-router";
import { AlertTriangle } from "lucide-react";
import { EmptyState } from "../../../components/EmptyState";
import { GenericNotFoundPage } from "../../../components/GenericNotFoundPage";
import { Container } from "../../../components/layout/Container";
import {
  isPublisherListingPath,
  PendingPackageListing,
} from "../../../components/PendingPackageListing";
import { isAmbiguousSkillSlugPackageApiError } from "../../../lib/packageApi";
import {
  buildLegacyPluginRedirectHref,
  buildPluginDetailHref,
  displayPluginPackageName,
  packageNameFromPublisherPluginRoute,
} from "../../../lib/pluginRoutes";
import { fetchPublisherPluginRoute } from "../../../lib/publicPluginBrowse";
import { buildTemplateDetailHref, normalizePublisherHandle } from "../../../lib/templateRoutes";
import {
  loadPluginDetail,
  PluginDetailPage,
  PluginDetailPending,
  PluginNotFound,
  pluginDetailHead,
  type PluginDetailLoaderData,
} from "../../plugins/$name";

function packageNameFromParams(params: { owner: string; slug: string }) {
  const packageName = packageNameFromPublisherPluginRoute(params.owner, params.slug);
  if (!packageName) throw notFound();
  return packageName;
}

async function loadPublisherPluginDetail(params: {
  owner: string;
  slug: string;
}): Promise<PluginDetailLoaderData> {
  const scopedName = packageNameFromParams(params);
  const scopedData = await loadPluginDetail(scopedName);
  if (scopedData.detail.package || scopedData.rateLimited) return scopedData;

  // A different publisher's @openclaw/slug must not shadow this owner's unscoped plugin.
  const owner = normalizePublisherHandle(params.owner);
  let unscopedData: PluginDetailLoaderData;
  try {
    unscopedData = await loadPluginDetail(
      params.slug,
      owner === "openclaw" ? undefined : [params.slug],
    );
  } catch (error) {
    // Skills from several publishers share this bare slug, so it names no plugin of this owner.
    if (isAmbiguousSkillSlugPackageApiError(error)) return scopedData;
    throw error;
  }
  if (unscopedData.rateLimited?.scope === "detail") return unscopedData;
  if (
    unscopedData.detail.package?.name &&
    normalizePublisherHandle(unscopedData.detail.owner?.handle) === owner
  ) {
    return unscopedData;
  }

  return scopedData;
}

export const Route = createFileRoute("/$owner/plugins/$slug")({
  beforeLoad: async ({ params, location, abortController }) => {
    const requested = packageNameFromParams(params);
    if (isPublisherListingPath(location.pathname)) return;
    const target = await fetchPublisherPluginRoute(
      params.owner,
      params.slug,
      abortController.signal,
    );
    if (!target?.routeId) return;
    const stored = buildPluginDetailHref(target.name, { ownerHandle: target.ownerHandle });
    if (stored !== buildPluginDetailHref(requested)) {
      throw redirect({ href: buildLegacyPluginRedirectHref(stored, location, 3), replace: true });
    }
  },
  loader: async ({ params, location, abortController }) => {
    // Nested historical audits use the original distribution name, even when the
    // public listing has moved. A short audit URL redirects there separately.
    const isListing = isPublisherListingPath(location.pathname);
    const target = isListing
      ? await fetchPublisherPluginRoute(params.owner, params.slug, abortController.signal)
      : null;
    if (target) {
      const href = buildPluginDetailHref(target.name, target);
      if (
        (target.routeId || target.officialId) &&
        href !== buildPluginDetailHref(packageNameFromParams(params))
      ) {
        throw redirect({
          href: buildLegacyPluginRedirectHref(href, location, 3),
          statusCode: 301,
          replace: true,
        });
      }
      // Never synthesize @owner/name for a legacy package: that can be a
      // different distribution. Do not let a bare name select an official ID.
      const data = await loadPluginDetail(
        target.name,
        [target.name],
        ({ package: pkg, owner }) =>
          Boolean(
            pkg &&
            (pkg.family === "code-plugin" || pkg.family === "bundle-plugin") &&
            pkg.name === target.name &&
            owner?.handle === target.ownerHandle &&
            (!target.routeId ||
              pkg.runtimeId?.split("/").at(-1)?.toLowerCase() === target.routeId) &&
            pkg.channel !== "private" &&
            pkg.scanStatus !== "malicious",
          ),
        target.name.startsWith("@") ? undefined : "stored-package",
      );
      // Exact unscoped metadata deliberately bypasses official shortcut selection.
      // Do not advertise an unverified bare install command on a fallback page.
      const pkg = data.detail.package;
      if (!target.officialId && pkg?.isOfficial) {
        return {
          ...data,
          detail: { ...data.detail, package: { ...pkg, barePluginIdAvailable: false as const } },
        };
      }
      return { ...data, routeId: target.routeId };
    }
    const data = await loadPublisherPluginDetail(params);
    const pkg = data.detail.package;
    // Explicit publisher URLs can also address public skill-family packages. Templates
    // have their own canonical page; a missing public plugin may still be in review.
    if (isListing && data.rateLimited?.scope !== "detail") {
      if (!pkg) throw notFound({ data: "listing" });
      if (pkg.family === "template") {
        const href = buildTemplateDetailHref(pkg.name, data.detail.owner?.handle);
        if (!href) throw notFound();
        throw redirect({ href, replace: true });
      }
    }
    const ownerHandle = data.detail.owner?.handle ?? params.owner;
    const packageName = data.detail.package?.name ?? packageNameFromParams(params);
    const canonicalHref = buildPluginDetailHref(packageName, { ownerHandle });

    if (canonicalHref !== buildPluginDetailHref(packageNameFromParams(params))) {
      throw redirect({
        href: canonicalHref,
        replace: true,
      });
    }

    return data;
  },
  head: ({ params, loaderData }) =>
    pluginDetailHead(loaderData?.detail.package?.name ?? packageNameFromParams(params), loaderData),
  pendingComponent: PluginDetailPending,
  notFoundComponent: PublisherPluginNotFound,
  errorComponent: PluginDetailError,
  component: PublisherPluginDetailRoute,
});

function PluginDetailError() {
  const router = useRouter();
  return (
    <main className="py-10">
      <Container size="narrow">
        <div role="alert">
          <EmptyState
            icon={AlertTriangle}
            title="Could not load this plugin"
            description="The registry could not return the plugin details. Please try again."
            action={{ label: "Try again", onClick: () => void router.invalidate() }}
          />
        </div>
      </Container>
    </main>
  );
}

function PublisherPluginNotFound({ data }: { data?: unknown }) {
  const params = Route.useParams();
  if (data !== "listing") return <GenericNotFoundPage />;
  return (
    <PendingPackageListing
      target={{ ...params, routeKind: "plugin" }}
      notFound={<PluginNotFound />}
      loading={<PluginDetailPending />}
    />
  );
}

function PublisherPluginDetailRoute() {
  const params = Route.useParams();
  const loaderData = Route.useLoaderData() as PluginDetailLoaderData;
  const pkg = loaderData.detail.package;
  const packageName = pkg?.name ?? packageNameFromParams(params);

  return (
    <PluginDetailPage
      name={packageName}
      loaderData={loaderData}
      pendingNotice={
        pkg?.family === "code-plugin" || pkg?.family === "bundle-plugin" ? (
          <PendingPackageListing
            target={{ ...params, slug: displayPluginPackageName(packageName), routeKind: "plugin" }}
            publishedName={packageName}
          />
        ) : null
      }
    />
  );
}
