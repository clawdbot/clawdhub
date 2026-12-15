import { createFileRoute, isNotFound, notFound, redirect } from "@tanstack/react-router";
import {
  loadPublisherTemplate,
  TemplateDetailError,
  templateDetailHead,
  TemplateDetailRouteView,
} from "../../-templateDetail";
import { GenericNotFoundPage } from "../../../components/GenericNotFoundPage";
import { PendingPackageListing } from "../../../components/PendingPackageListing";
import { SignInPrompt } from "../../../components/SignInPrompt";
import { TemplateDetailSkeleton } from "../../../components/skeletons/TemplateDetailSkeleton";
import {
  buildTemplateDetailHref,
  packageNameFromPublisherTemplateRoute,
} from "../../../lib/templateRoutes";

function packageNameFromParams(params: { owner: string; slug: string }) {
  const name = packageNameFromPublisherTemplateRoute(params.owner, params.slug);
  if (!name) throw notFound();
  return name;
}

export const Route = createFileRoute("/$owner/templates/$slug")({
  validateSearch: (search): { view?: "submission" } =>
    search.view === "submission" ? { view: "submission" } : {},
  beforeLoad: ({ params }) => {
    packageNameFromParams(params);
  },
  loader: async ({ params }) => {
    const data = await loadPublisherTemplate(params).catch((error: unknown) => {
      if (isNotFound(error)) throw notFound({ data: "listing" });
      throw error;
    });
    const pkg = data.detail.package!;
    const canonicalHref = buildTemplateDetailHref(pkg.name, data.detail.owner?.handle);
    const requestedHref = buildTemplateDetailHref(packageNameFromParams(params), params.owner);
    if (canonicalHref && canonicalHref !== requestedHref) {
      throw redirect({ href: canonicalHref, replace: true });
    }
    return data;
  },
  head: templateDetailHead,
  pendingMs: 100,
  pendingMinMs: 0,
  pendingComponent: TemplateDetailSkeleton,
  notFoundComponent: PublisherTemplateNotFound,
  errorComponent: TemplateDetailError,
  component: PublisherTemplatePage,
});

function PublisherTemplateNotFound({ data }: { data?: unknown }) {
  const params = Route.useParams();
  const { view } = Route.useSearch();
  if (data !== "listing") return <GenericNotFoundPage />;
  const returnPath =
    view === "submission" ? buildTemplateDetailHref(packageNameFromParams(params)) : null;
  return (
    <PendingPackageListing
      target={{ ...params, routeKind: "template" }}
      signedOut={
        returnPath ? (
          <SignInPrompt
            title="Sign in to view a Template submission"
            description="Use the GitHub account you published with. After signing in, you’ll return to this listing."
            redirectTo={returnPath}
          />
        ) : null
      }
      notFound={<GenericNotFoundPage />}
      loading={<TemplateDetailSkeleton />}
    />
  );
}

function PublisherTemplatePage() {
  const params = Route.useParams();
  const data = Route.useLoaderData();
  return (
    <TemplateDetailRouteView
      data={data}
      owner={params.owner}
      pendingNotice={
        <PendingPackageListing
          target={{ ...params, routeKind: "template" }}
          publishedName={data.detail.package!.name}
        />
      }
    />
  );
}
