import {
  createFileRoute,
  notFound,
  Outlet,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { SkillDetailPage } from "../../../components/SkillDetailPage";
import { isOwnerRouteHandleOrIdSegment } from "../../../lib/ownerRoute";
import { consumePostPublishFlash } from "../../../lib/postPublishFlash";
import {
  hasPostPublishSearch,
  isPostPublishFlag,
  parsePostPublishSearch,
} from "../../../lib/postPublishSearch";
import { skillDetailRouteHead, createSkillRouteLoader } from "../../../lib/skillRoute";

const loadSkillDetailRouteData = createSkillRouteLoader("/$owner/skills/$slug");

function SkillDetailRoutePage({
  owner,
  slug,
  published,
  initialData,
}: {
  owner: string;
  slug: string;
  published?: true;
  initialData: Awaited<ReturnType<typeof loadSkillDetailRouteData>>["initialData"];
}) {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const searchStr = useRouterState({ select: (state) => state.location.searchStr });
  const hasPublishedSearch = isPostPublishFlag(published) || hasPostPublishSearch(searchStr);
  const [showPostPublishSuccess, setShowPostPublishSuccess] = useState(() =>
    hasPublishedSearch ? true : consumePostPublishFlash(owner, slug),
  );

  useEffect(() => {
    const hasFlash = consumePostPublishFlash(owner, slug);
    if (hasPublishedSearch || hasFlash) {
      setShowPostPublishSuccess(true);
    }
    if (hasPublishedSearch) {
      void navigate({
        to: "/$owner/skills/$slug",
        params: { owner, slug },
        search: {},
        replace: true,
      });
    }
  }, [hasPublishedSearch, navigate, owner, slug]);

  if (
    pathname.includes(`/${encodeURIComponent(slug)}/security/`) ||
    pathname.endsWith(`/${encodeURIComponent(slug)}/security-audit`) ||
    pathname.endsWith(`/${encodeURIComponent(slug)}/settings`)
  ) {
    return <Outlet />;
  }
  return (
    <SkillDetailPage
      slug={slug}
      canonicalOwner={owner}
      initialData={initialData}
      showPostPublishSuccess={showPostPublishSuccess}
      onDismissPostPublish={() => {
        setShowPostPublishSuccess(false);
        void navigate({
          to: "/$owner/skills/$slug",
          params: { owner, slug },
          search: {},
          replace: true,
        });
      }}
    />
  );
}

export const Route = createFileRoute("/$owner/skills/$slug")({
  validateSearch: parsePostPublishSearch,
  beforeLoad: ({ params }) => {
    if (!isOwnerRouteHandleOrIdSegment(params.owner)) throw notFound();
  },
  loader: async ({ params }) => loadSkillDetailRouteData(params),
  head: ({ params, loaderData }) => skillDetailRouteHead({ params, loaderData }),
  component: OwnerSkill,
});

function OwnerSkill() {
  const { owner, slug } = Route.useParams();
  const search = Route.useSearch();
  const { initialData } = Route.useLoaderData();

  return (
    <SkillDetailRoutePage
      owner={owner}
      slug={slug}
      published={search.published}
      initialData={initialData}
    />
  );
}
