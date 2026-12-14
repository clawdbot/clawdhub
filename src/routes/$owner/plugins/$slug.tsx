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
  buildPluginDetailHref,
  packageNameFromPublisherPluginRoute,
} from "../../../lib/pluginRoutes";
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
  beforeLoad: ({ params }) => {
    packageNameFromParams(params);
  },
  loader: async ({ params, location }) => {
    const data = await loadPublisherPluginDetail(params);
    // Keep the existing nested audit/scanner routes independent of the listing preview.
    const isListing = isPublisherListingPath(location.pathname);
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
            target={{ ...params, routeKind: "plugin" }}
            publishedName={packageName}
          />
        ) : null
      }
    />
  );
}
