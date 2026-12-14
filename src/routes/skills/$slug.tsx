import { createFileRoute, notFound } from "@tanstack/react-router";
import { SkillDetailPage } from "../../components/SkillDetailPage";
import { fetchOfficialSkillShortcut } from "../../lib/publicPluginBrowse";
import { fetchSkillPageData } from "../../lib/skillPage";
import { skillDetailRouteHead } from "../../lib/skillRoute";

export const Route = createFileRoute("/skills/$slug")({
  loader: async ({ params, abortController }) => {
    const target = await fetchOfficialSkillShortcut(params.slug, abortController.signal);
    if (!target) throw notFound();
    const data = await fetchSkillPageData(target.slug, target.ownerHandle);
    const initialData = data.initialData;
    if (
      initialData?.result?.skill?._id !== target.skillId ||
      initialData.result.skill.slug !== target.slug ||
      initialData.result.owner?.handle !== target.ownerHandle
    )
      throw notFound();
    return {
      ...data,
      slug: target.slug,
      owner: target.ownerHandle,
      initialData,
    };
  },
  head: ({ loaderData }) =>
    loaderData ? skillDetailRouteHead({ params: loaderData, loaderData }) : {},
  component: OfficialSkillDetailRoute,
});

function OfficialSkillDetailRoute() {
  const { slug, owner, initialData } = Route.useLoaderData();
  return (
    <SkillDetailPage
      officialShortcut
      slug={slug}
      canonicalOwner={owner}
      initialData={initialData}
    />
  );
}
