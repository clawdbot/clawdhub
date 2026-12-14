import { createFileRoute, notFound } from "@tanstack/react-router";
import {
  loadPublisherTemplate,
  TemplateDetailError,
  templateDetailHead,
  TemplateDetailRouteView,
} from "../-templateDetail";
import { api } from "../../../convex/_generated/api";
import { GenericNotFoundPage } from "../../components/GenericNotFoundPage";
import { TemplateDetailSkeleton } from "../../components/skeletons/TemplateDetailSkeleton";
import { convexHttp } from "../../convex/client";
import { fetchPublicTemplateFile, TemplateFileReader } from "../../lib/templateFileReader";

export const Route = createFileRoute("/templates_/$slug")({
  loader: async ({ params: { slug } }) => {
    const target = await convexHttp.query(api.catalogFeed.resolveOfficialTemplateShortcut, {
      slug,
    });
    if (!target || target.name !== `@openclaw/${slug}`) throw notFound();
    return loadPublisherTemplate({ owner: "openclaw", slug }, target.version);
  },
  head: templateDetailHead,
  pendingMs: 100,
  pendingMinMs: 0,
  pendingComponent: TemplateDetailSkeleton,
  notFoundComponent: GenericNotFoundPage,
  errorComponent: TemplateDetailError,
  component: OfficialTemplatePage,
});

function OfficialTemplatePage() {
  const data = Route.useLoaderData();
  return (
    <TemplateFileReader.Provider value={fetchPublicTemplateFile}>
      <TemplateDetailRouteView data={data} owner="openclaw" />
    </TemplateFileReader.Provider>
  );
}
