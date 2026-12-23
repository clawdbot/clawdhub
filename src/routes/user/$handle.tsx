import { useAuthActions } from "@convex-dev/auth/react";
import { createFileRoute, Link, notFound, redirect } from "@tanstack/react-router";
import { ConvexHttpClient } from "convex/browser";
import { usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  ArrowRight,
  ArrowUpRight,
  Building2,
  Download,
  Flag,
  MoreHorizontal,
  Plus,
  Search,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { GitHubIcon } from "../../components/BrandIcons";
import {
  BrowseActions,
  BrowseControls,
  BrowseControlsDivider,
  BrowseControlsRow,
  BrowseSearchInput,
  BrowseSearchPanel,
  BrowseSearchTrigger,
  BrowseChipTabs,
  BrowseSegmentedTabs,
  BrowseSortSelect,
  useBrowseSearchDisclosure,
} from "../../components/BrowseControls";
import { EmptyState } from "../../components/EmptyState";
import { Container } from "../../components/layout/Container";
import { MarketplaceIcon } from "../../components/MarketplaceIcon";
import { OfficialBadge, OfficialTag } from "../../components/OfficialBadge";
import { PluginListItem } from "../../components/PluginListItem";
import { PublisherCategoryStandings } from "../../components/PublisherCategoryStandings";
import { BrowseResultsSkeleton } from "../../components/skeletons/BrowseResultsSkeleton";
import { SkillListItem } from "../../components/SkillListItem";
import { SkillReportDialog } from "../../components/SkillReportDialog";
import { Button } from "../../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { Skeleton } from "../../components/ui/skeleton";
import { formatBrowseCount } from "../../lib/browseCount";
import { formatCompactStat } from "../../lib/numberFormat";
import { buildPublisherMeta, buildSocialMetaHead } from "../../lib/og";
import { buildPublisherProfileHref, isLegacyPublisherProfileHandle } from "../../lib/ownerRoute";
import type { PackageListItem } from "../../lib/packageApi";
import { buildPluginDetailHref, packageNameFromPublisherPluginRoute } from "../../lib/pluginRoutes";
import type {
  PublicPublisherCatalogDisplay,
  PublicPublisherCatalogItem,
  PublicPublisherProfileItem,
  SkillListItemData,
} from "../../lib/publicUser";
import { readPublicDownloadCount } from "../../lib/publicUser";
import { isAdmin } from "../../lib/roles";
import { getRequiredRuntimeEnv } from "../../lib/runtimeEnv";
import { useAuthStatus } from "../../lib/useAuthStatus";
import { usePluginRouteLinks } from "../../lib/usePluginRouteLinks";

export const Route = createFileRoute("/user/$handle")({
  beforeLoad: ({ params }) => {
    if (isLegacyPublisherProfileHandle(params.handle)) return;

    throw redirect({
      href: buildPublisherProfileHref(params.handle),
      replace: true,
    });
  },
  loader: async ({ params, abortController }) => {
    const { convexHttp } = await import("../../convex/client");
    const publisher = (await convexHttp.query(api.publishers.getProfileByHandle, {
      handle: params.handle,
    })) as PublicPublisherProfileItem | null;
    if (!publisher) throw notFound();
    return loadPublisherProfileData(publisher, abortController.signal);
  },
  headers: ({ loaderData }) =>
    loaderData?.publisher?.handle
      ? {
          Link:
            "</" +
            encodeURIComponent(loaderData.publisher.handle) +
            '/ai-catalog.json>; rel="ai-catalog"',
        }
      : undefined,
  head: ({ params, loaderData }) => {
    const publisher = loaderData?.publisher;
    const meta = buildPublisherMeta({
      handle: publisher?.handle ?? params.handle,
      displayName: publisher?.displayName,
      bio: publisher?.bio,
      image: publisher?.image,
      kind: publisher?.kind,
      official: publisher?.official ?? null,
      affiliations: publisher?.affiliations ?? null,
      downloads: publisher?.stats.downloads,
    });
    return buildSocialMetaHead(meta);
  },
  component: PublisherProfile,
});

type ProfileCatalogTab = "skills" | "plugins" | "templates" | "stars";
type ProfileCatalogSort = "downloads" | "recent";

const VISIBLE_ORG_CHIPS = 2;
const VISIBLE_MEMBER_STACK = 8;
const CATALOG_SEARCH_THRESHOLD = 8;
const PUBLISHER_REPORT_DISCORD_URL = "https://openclaw.ai/discord?from=clawhub-publisher-report";
const DEFAULT_PUBLISHER_BIO = "Publisher on Clawhub.";

const PROFILE_CATALOG_SORT_OPTIONS = [
  { value: "downloads", label: "Most downloaded" },
  { value: "recent", label: "Recent" },
] as const;

const DEFAULT_PROFILE_CATALOG_SORT = "downloads";
const CATALOG_PAGE_SIZE = 12;
const CATALOG_SEED_TIMEOUT_MS = 750;
const PUBLISHED_KIND = { skills: "skill", plugins: "plugin", templates: "template" } as const;

type InitialCatalog = { tab: keyof typeof PUBLISHED_KIND; items: PublicPublisherCatalogItem[] };

export async function loadPublisherProfileData(
  publisher: PublicPublisherProfileItem,
  navigationSignal: AbortSignal,
) {
  const tab = resolveDefaultCatalogTab(publisher);
  let initialCatalog: InitialCatalog | null = null;
  try {
    // Render only the public first page in HTML. Viewer-specific queries stay on the client.
    const signal = AbortSignal.any([
      navigationSignal,
      AbortSignal.timeout(CATALOG_SEED_TIMEOUT_MS),
    ]);
    const client = new ConvexHttpClient(getRequiredRuntimeEnv("VITE_CONVEX_URL"), {
      fetch: (input, init) => fetch(input, { ...init, signal, credentials: "omit" }),
    });
    const { page, isDone } = await client.query(api.publishers.listPublishedPage, {
      handle: publisher.handle,
      kind: PUBLISHED_KIND[tab],
      sort: DEFAULT_PROFILE_CATALOG_SORT,
      paginationOpts: { cursor: null, numItems: CATALOG_PAGE_SIZE },
    });
    // An indexed page can be empty after visibility filtering even when more rows remain.
    if (page.length || isDone) initialCatalog = { tab, items: page };
  } catch {
    navigationSignal.throwIfAborted();
    // A failed or slow optional read must not prevent the profile from rendering.
  }
  return { publisher, initialCatalog };
}

function formatCatalogTabCount(value: number | null) {
  if (value === null) return undefined;
  return formatBrowseCount(value) ?? formatCompactStat(value);
}

/** Templates are stored as packages; older backends report them in `packages` only. */
function readPluginCount(publisher: Pick<PublicPublisherProfileItem, "stats">) {
  return publisher.stats.plugins === undefined ? publisher.stats.packages : publisher.stats.plugins;
}

function hasTemplatesTab(publisher: Pick<PublicPublisherProfileItem, "stats">) {
  return publisher.stats.templates !== undefined;
}

export function resolveDefaultCatalogTab(
  publisher: Pick<PublicPublisherProfileItem, "stats">,
): Extract<ProfileCatalogTab, "skills" | "plugins" | "templates"> {
  const plugins = readPluginCount(publisher);
  if ((plugins ?? 0) > 0) return "plugins";
  if ((publisher.stats.skills ?? 0) > 0) return "skills";
  if ((publisher.stats.templates ?? 0) > 0) return "templates";
  return plugins === null && publisher.stats.skills === 0 ? "plugins" : "skills";
}

function buildCatalogTabOptions(publisher: PublicPublisherProfileItem) {
  const skills = {
    value: "skills",
    label: "Skills",
    count: formatCatalogTabCount(publisher.stats.skills),
  } as const;
  const plugins = {
    value: "plugins",
    label: "Plugins",
    count: formatCatalogTabCount(readPluginCount(publisher)),
  } as const;
  const options: Array<{
    value: ProfileCatalogTab;
    label: string;
    count?: string;
  }> = resolveDefaultCatalogTab(publisher) === "plugins" ? [plugins, skills] : [skills, plugins];
  if (publisher.stats.templates !== undefined) {
    options.push({
      value: "templates",
      label: "Templates",
      count: formatCatalogTabCount(publisher.stats.templates),
    });
  }
  if (publisher.kind === "user") {
    options.push({
      value: "stars",
      label: "Bookmarks",
      count:
        publisher.starredCount === undefined
          ? undefined
          : formatCatalogTabCount(publisher.starredCount),
    });
  }
  return options;
}

function PublisherProfileBio({ bio }: { bio: string }) {
  const [expanded, setExpanded] = useState(false);
  const [canExpand, setCanExpand] = useState(false);
  const bioRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    setExpanded(false);
  }, [bio]);

  useLayoutEffect(() => {
    const node = bioRef.current;
    if (!node) return undefined;

    const measure = () => {
      if (expanded) {
        setCanExpand(true);
        return;
      }
      setCanExpand(node.scrollHeight > node.clientHeight + 1);
    };

    measure();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }

    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [bio, expanded]);

  return (
    <div className="publisher-profile-bio-block">
      <p ref={bioRef} className={`publisher-profile-bio${expanded ? "" : " is-clamped"}`}>
        {bio}
      </p>
      {canExpand ? (
        <button
          type="button"
          className="publisher-profile-bio-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Show less" : "See more"}
        </button>
      ) : null}
    </div>
  );
}

type PublisherMemberEntry = NonNullable<
  FunctionReturnType<typeof api.publishers.listMembers>
>["members"][number];

type PublisherStatCard = {
  key: string;
  value: string;
  label: string;
  icon: LucideIcon;
};

export function buildPublisherStatCards(
  publisher: PublicPublisherProfileItem,
): PublisherStatCard[] {
  return [
    {
      key: "downloads",
      value:
        publisher.stats.downloads === null
          ? "Unavailable"
          : formatCompactStat(publisher.stats.downloads),
      label: "downloads",
      icon: Download,
    },
  ];
}

function PublisherProfileStatCards({ cards }: { cards: PublisherStatCard[] }) {
  return (
    <dl className="publisher-profile-stat-cards" aria-label="Publisher stats">
      {cards.map((card) => {
        const Icon = card.icon;
        return (
          <div key={card.key} className="publisher-profile-stat">
            <Icon size={16} aria-hidden="true" className="publisher-profile-stat-icon" />
            <dd className="publisher-profile-stat-value">{card.value}</dd>
            <dt className="publisher-profile-stat-label">{card.label}</dt>
          </div>
        );
      })}
    </dl>
  );
}

function PublisherProfileMemberMenuRow({
  entry,
  publisherHandle,
  showRole,
}: {
  entry: PublisherMemberEntry;
  publisherHandle: string;
  showRole: boolean;
}) {
  const name = entry.user.displayName ?? entry.user.handle ?? "User";

  return (
    <DropdownMenuItem asChild>
      <Link
        to="/user/$handle"
        params={{
          handle: entry.user.personalPublisherHandle ?? entry.user.handle ?? publisherHandle,
        }}
        className="publisher-profile-member-menu-row"
      >
        <MarketplaceIcon kind="user" label={name} imageUrl={entry.user.image} size="xs" />
        <span
          className={`publisher-profile-member-menu-copy${showRole ? "" : " publisher-profile-member-menu-copy-single"}`}
        >
          <span className="publisher-profile-member-menu-name">
            {name}
            {entry.user.official ? <OfficialBadge /> : null}
          </span>
          {showRole ? (
            <span className="publisher-profile-member-menu-role">{entry.role}</span>
          ) : null}
        </span>
        <ArrowRight size={14} aria-hidden="true" className="publisher-profile-member-menu-arrow" />
      </Link>
    </DropdownMenuItem>
  );
}

function PublisherProfileMembers({
  members,
  publisherHandle,
  showMemberRoles,
}: {
  members: PublisherMemberEntry[];
  publisherHandle: string;
  showMemberRoles: boolean;
}) {
  const stackMembers = members.slice(0, VISIBLE_MEMBER_STACK);
  const hiddenMemberCount = Math.max(0, members.length - VISIBLE_MEMBER_STACK);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="publisher-profile-members-trigger"
          aria-label={`Show ${members.length} members`}
        >
          <span className="publisher-profile-member-avatar-stack" aria-hidden="true">
            {stackMembers.map((entry, index) => {
              const name = entry.user.displayName ?? entry.user.handle ?? "User";
              return (
                <span
                  key={`${entry.user._id}:${entry.role}`}
                  className="publisher-profile-member-avatar-stack-item"
                  style={{ zIndex: stackMembers.length - index }}
                  title={name}
                >
                  <MarketplaceIcon kind="user" label={name} imageUrl={entry.user.image} size="xs" />
                </span>
              );
            })}
          </span>
          {hiddenMemberCount > 0 ? (
            <span className="publisher-profile-members-more">+{hiddenMemberCount} more</span>
          ) : null}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        sideOffset={6}
        className="publisher-profile-members-menu !overflow-hidden !rounded-[var(--oc-radius-surface)] p-0 shadow-none"
        aria-label={`${members.length} members`}
      >
        <div className="publisher-profile-members-menu-list">
          {members.map((entry) => (
            <PublisherProfileMemberMenuRow
              key={`${entry.user._id}:${entry.role}`}
              entry={entry}
              publisherHandle={publisherHandle}
              showRole={showMemberRoles}
            />
          ))}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PublisherProfile() {
  const { publisher, initialCatalog } = Route.useLoaderData();
  return (
    <PublisherProfilePage
      key={publisher._id}
      loaderPublisher={publisher}
      initialCatalog={initialCatalog}
    />
  );
}

function PublisherProfileChromeActions({
  addHandle,
  showEditProfile,
  isAuthenticated,
  onReport,
  requireSignIn,
}: {
  addHandle?: string;
  showEditProfile: boolean;
  isAuthenticated: boolean;
  onReport: () => void;
  requireSignIn: () => void;
}) {
  return (
    <div className="publisher-profile-chrome-actions">
      {showEditProfile ? (
        <Button asChild size="sm" variant="outline">
          <Link to="/settings">Edit profile</Link>
        </Button>
      ) : null}
      {addHandle ? (
        <Button asChild size="sm" variant="primary">
          <Link to="/add" search={{ kind: "skill", ownerHandle: addHandle, method: undefined }}>
            <Plus size={15} aria-hidden="true" />
            Add
          </Link>
        </Button>
      ) : null}
      {showEditProfile ? null : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Profile actions"
              className="publisher-profile-chrome-more-trigger rounded-full focus-visible:ring-0 focus-visible:ring-offset-0"
            >
              <MoreHorizontal size={16} aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="publisher-profile-chrome-more-menu">
            <DropdownMenuItem
              onSelect={() => {
                if (!isAuthenticated) {
                  requireSignIn();
                  return;
                }
                onReport();
              }}
            >
              <Flag size={14} aria-hidden="true" />
              Report profile
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

function PublisherProfileChromeIdentity({ publisher }: { publisher: PublicPublisherProfileItem }) {
  return (
    <div className="publisher-profile-chrome-identity">
      <div className="publisher-profile-avatar">
        <MarketplaceIcon
          kind={publisher.kind === "org" ? "org" : "user"}
          label={publisher.displayName}
          imageUrl={publisher.image}
          size="md"
        />
      </div>
      <div className="publisher-profile-heading">
        <div className="publisher-profile-title-row">
          <h1>
            <span className="publisher-profile-title-text">{publisher.displayName}</span>
          </h1>
          {publisher.official ? (
            <OfficialTag className="publisher-profile-title-official-tag" />
          ) : null}
        </div>
        <span className="publisher-profile-handle-row">
          <span className="publisher-profile-handle">@{publisher.handle}</span>
          {publisher.official ? (
            <OfficialBadge className="publisher-profile-handle-official-badge" />
          ) : null}
        </span>
      </div>
    </div>
  );
}

export function PublisherProfilePage({
  loaderPublisher,
  initialCatalog,
}: {
  loaderPublisher: PublicPublisherProfileItem;
  initialCatalog: InitialCatalog | null;
}) {
  const handle = loaderPublisher.handle;
  const { isAuthenticated, me } = useAuthStatus();
  const { signIn } = useAuthActions();
  const [catalogTab, setCatalogTab] = useState<ProfileCatalogTab>(() =>
    resolveDefaultCatalogTab(loaderPublisher),
  );
  const queriedPublisher = useQuery(api.publishers.getProfileByHandle, { handle }) as
    | PublicPublisherProfileItem
    | null
    | undefined;
  const publisher = queriedPublisher === undefined ? loaderPublisher : queriedPublisher;
  // The tab list comes from the live profile, so the hash must accept the same tabs.
  // The two can differ when the backend deploys while this page is open.
  const templatesTabAvailable = hasTemplatesTab(publisher ?? loaderPublisher);
  useEffect(() => {
    const syncTabFromHash = () => {
      const hash = window.location.hash.slice(1);
      const tab =
        hash === "skills" ||
        hash === "plugins" ||
        (hash === "templates" && templatesTabAvailable) ||
        (hash === "stars" && loaderPublisher.kind === "user")
          ? hash
          : resolveDefaultCatalogTab(loaderPublisher);
      setCatalogTab(tab);
    };
    syncTabFromHash();
    window.addEventListener("hashchange", syncTabFromHash);
    return () => window.removeEventListener("hashchange", syncTabFromHash);
  }, [handle, loaderPublisher, templatesTabAvailable]);
  const [catalogSort, setCatalogSort] = useState<ProfileCatalogSort>(DEFAULT_PROFILE_CATALOG_SORT);
  const [catalogSearch, setCatalogSearch] = useState("");
  useEffect(() => {
    // History navigation changes tabs without going through the tab click handler.
    setCatalogSearch("");
  }, [catalogTab]);
  const [selectedCatalogGroup, setSelectedCatalogGroup] = useState("all");
  const [showAllOrgs, setShowAllOrgs] = useState(false);
  const [isReportDialogOpen, setIsReportDialogOpen] = useState(false);
  const [reportReason, setReportReason] = useState("");
  const [reportError, setReportError] = useState<string | null>(null);
  const [isSubmittingReport, setIsSubmittingReport] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const browseSearch = useBrowseSearchDisclosure({
    value: catalogSearch,
    onClear: () => setCatalogSearch(""),
    inputRef: searchInputRef,
  });

  const activeCatalogSort = catalogSort === DEFAULT_PROFILE_CATALOG_SORT ? undefined : catalogSort;

  const publishedQueryArgs = useMemo(
    () => ({
      handle,
      sort: catalogSort,
      kind: catalogTab === "stars" ? ("skill" as const) : PUBLISHED_KIND[catalogTab],
    }),
    [handle, catalogTab, catalogSort],
  );

  const linkedUser = useQuery(
    api.users.getById,
    publisher?.kind === "user" && publisher.linkedUserId
      ? { userId: publisher.linkedUserId }
      : "skip",
  );
  // Personal publisher handles can differ from the login saved by GitHub sign-in.
  const githubHandle = publisher?.kind === "org" ? publisher.githubHandle : linkedUser?.name;

  const publishedDisplay = useQuery(
    api.publishers.getPublishedDisplayManifest,
    catalogTab === "skills" ? { handle, sort: catalogSort, kind: "skill" } : "skip",
  ) as PublicPublisherCatalogDisplay | null | undefined;

  const members = useQuery(api.publishers.listMembers, { publisherHandle: handle });

  const myPublisherMemberships = useQuery(
    api.publishers.listMine,
    isAuthenticated ? { includePublishedItems: false } : "skip",
  ) as Array<{ publisher: { handle: string; kind: "user" | "org" }; role: string }> | undefined;

  const viewerCanSeeMemberRoles = useMemo(() => {
    if (!myPublisherMemberships) return false;
    return myPublisherMemberships.some(
      (entry) =>
        entry.publisher.kind === "org" &&
        entry.publisher.handle === handle &&
        (entry.role === "owner" || entry.role === "admin"),
    );
  }, [myPublisherMemberships, handle]);
  const viewerCanAddToPublisher = useMemo(
    () => Boolean(myPublisherMemberships?.some((entry) => entry.publisher.handle === handle)),
    [myPublisherMemberships, handle],
  );
  const viewerOwnsPersonalPublisher =
    publisher?.kind === "user" &&
    (viewerCanAddToPublisher || (me?.handle != null && me.handle === handle));
  const viewerCanSeeOrgRoles = isAdmin(me) || (me?.handle != null && me.handle === handle);

  const {
    results: publishedResults,
    status: publishedStatus,
    loadMore,
  } = usePaginatedQuery(api.publishers.listPublishedPage, publishedQueryArgs, {
    initialNumItems: CATALOG_PAGE_SIZE,
  });

  const {
    results: starredResults,
    status: starredStatus,
    loadMore: loadMoreStarred,
  } = usePaginatedQuery(
    api.publishers.listStarredPage,
    { handle, sort: catalogSort },
    { initialNumItems: 12 },
  );

  const matchingInitialCatalog =
    publishedStatus === "LoadingFirstPage" &&
    initialCatalog?.tab === catalogTab &&
    catalogSort === DEFAULT_PROFILE_CATALOG_SORT
      ? initialCatalog
      : null;
  const publishedItems = (matchingInitialCatalog?.items ??
    publishedResults ??
    []) as PublicPublisherCatalogItem[];
  const starredItems = (starredResults ?? []) as PublicPublisherCatalogItem[];
  // Older catalog responses use ownerless plugin links, even on a known publisher's profile.
  const activeItems =
    catalogTab === "stars"
      ? starredItems
      : publishedItems.map((item) =>
          item.kind === "plugin" && !item.slug && item.href.startsWith("/plugins/")
            ? {
                ...item,
                href: buildPluginDetailHref(parsePluginCatalogRoute(item).name, {
                  ownerHandle: handle,
                }),
              }
            : item,
        );

  const filteredItems = useMemo(() => {
    const query = catalogSearch.trim().toLowerCase();
    if (!query) return activeItems;
    return activeItems.filter((item) => {
      const identifier =
        item.kind === "plugin"
          ? (item.slug ?? parsePluginCatalogRoute(item).name)
          : parseCatalogItemSlug(item);
      const haystack = `${item.displayName} ${identifier} ${item.summary ?? ""}`.toLowerCase();
      return haystack.includes(query);
    });
  }, [catalogSearch, activeItems]);

  const activePublishedDisplay = catalogTab === "skills" ? publishedDisplay : null;

  // Only a publisher's own skills.sh.json arranges sections. Topics are free-text search
  // keywords, so they never group a profile; everything else renders as one list.
  const catalogGroups = useMemo(() => {
    if (activePublishedDisplay && catalogSearch.trim().length === 0) {
      return displaySectionsToCatalogGroups(activePublishedDisplay);
    }
    return [];
  }, [activePublishedDisplay, catalogSearch]);

  useEffect(() => {
    setSelectedCatalogGroup("all");
  }, [catalogTab, catalogSearch, catalogSort]);

  const closeReportDialog = () => {
    setIsReportDialogOpen(false);
    setReportReason("");
    setReportError(null);
    setIsSubmittingReport(false);
  };

  const openReportDialog = () => {
    setReportReason("");
    setReportError(null);
    setIsSubmittingReport(false);
    setIsReportDialogOpen(true);
  };

  const submitPublisherReport = async (reportedPublisher: PublicPublisherProfileItem) => {
    const trimmedReason = reportReason.trim();
    if (!trimmedReason) {
      setReportError("Report reason required.");
      return;
    }

    setIsSubmittingReport(true);
    setReportError(null);
    try {
      const reportText = [
        `Publisher report: @${reportedPublisher.handle}`,
        `Name: ${reportedPublisher.displayName}`,
        `Profile: ${window.location.href}`,
        "",
        trimmedReason,
      ].join("\n");
      await navigator.clipboard.writeText(reportText);
      window.open(PUBLISHER_REPORT_DISCORD_URL, "_blank", "noopener,noreferrer");
      closeReportDialog();
      toast.success("Report copied. Paste it for moderators on Discord.");
    } catch (error) {
      console.error("Failed to prepare publisher report", error);
      setReportError("Could not copy the report. Try again.");
      setIsSubmittingReport(false);
    }
  };

  if (publisher === undefined) {
    return (
      <main className="publisher-profile-route py-10">
        <Container className="publisher-profile-container">
          <div className="publisher-profile-page">
            <div className="publisher-profile-chrome">
              <div className="publisher-profile-chrome-inner">
                <Skeleton className="h-[72px] w-[72px] rounded-[var(--r-md)]" />
                <div className="publisher-profile-heading">
                  <Skeleton className="h-8 w-56" />
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-4 w-80 max-w-full" />
                </div>
              </div>
            </div>
            <BrowseResultsSkeleton count={6} />
          </div>
        </Container>
      </main>
    );
  }

  if (!publisher) {
    return (
      <main className="publisher-profile-route py-10">
        <Container className="publisher-profile-container">
          <EmptyState
            icon={Building2}
            title="Publisher not found"
            description="This publisher doesn't exist or may have been removed."
            action={{ label: "Browse official organizations", href: "/official" }}
          />
        </Container>
      </main>
    );
  }

  const affiliations = publisher.affiliations ?? [];
  const memberEntries = members?.members ?? [];
  const activeStatus = catalogTab === "stars" ? starredStatus : publishedStatus;
  const activeLoadMore = catalogTab === "stars" ? loadMoreStarred : loadMore;
  const isLoadingCatalog = activeStatus === "LoadingFirstPage" && !matchingInitialCatalog;
  const catalogCount =
    catalogTab === "stars"
      ? (publisher.starredCount ?? starredItems.length)
      : catalogTab === "plugins"
        ? readPluginCount(publisher)
        : catalogTab === "templates"
          ? (publisher.stats.templates ?? null)
          : publisher.stats.skills;
  let standingItems = filteredItems;
  if (catalogGroups.length > 1) {
    // The manifest arranges the catalog, including hosted skills with no public release.
    // Use only the verified page rows (and their public version's categories) for standings.
    const eligibleById = new Map(
      publishedItems.filter((item) => item.publicCategoryListing).map((item) => [item._id, item]),
    );
    standingItems = catalogGroups
      .filter((group) => selectedCatalogGroup === "all" || group.key === selectedCatalogGroup)
      .flatMap((group) => group.items.flatMap(({ _id }) => eligibleById.get(_id) ?? []));
  }
  const showCatalogSearch = catalogCount === null || catalogCount >= CATALOG_SEARCH_THRESHOLD;
  const catalogTabOptions = buildCatalogTabOptions(publisher);

  const showCatalogLoadMore = shouldShowPublisherCatalogLoadMore({
    activeStatus,
    catalogSearch,
    activePublishedDisplay,
  });

  const visibleOrgs = showAllOrgs ? affiliations : affiliations.slice(0, VISIBLE_ORG_CHIPS);
  const hiddenOrgCount = Math.max(0, affiliations.length - VISIBLE_ORG_CHIPS);
  const showOrganizations = publisher.kind === "user" && affiliations.length > 0;
  const showMembers = publisher.kind === "org" && memberEntries.length > 0;
  const publisherStatCards = buildPublisherStatCards(publisher);
  const profileBio = publisher.bio?.trim() || DEFAULT_PUBLISHER_BIO;

  return (
    <main className="publisher-profile-route">
      <Container className="publisher-profile-container">
        <div className="publisher-profile-page">
          <section className="publisher-profile-chrome" aria-label="Publisher profile">
            <div className="publisher-profile-chrome-top">
              <PublisherProfileChromeIdentity publisher={publisher} />
              <PublisherProfileChromeActions
                addHandle={viewerCanAddToPublisher ? publisher.handle : undefined}
                showEditProfile={viewerOwnsPersonalPublisher}
                isAuthenticated={isAuthenticated}
                onReport={openReportDialog}
                requireSignIn={() => {
                  void signIn("github");
                }}
              />
            </div>

            <div className="publisher-profile-chrome-divider" aria-hidden="true" />

            <div className="publisher-profile-chrome-body">
              <div className="publisher-profile-chrome-content">
                <div className="publisher-profile-about-row">
                  <section className="publisher-profile-detail-block" aria-label="About">
                    <h2 className="publisher-profile-detail-label">About</h2>
                    <PublisherProfileBio bio={profileBio} />
                  </section>
                  <PublisherProfileStatCards cards={publisherStatCards} />
                </div>

                <div className="publisher-profile-details-inline">
                  {showMembers ? (
                    <section
                      className="publisher-profile-detail-block publisher-profile-detail-block-fit publisher-profile-details-members"
                      aria-label="Members"
                    >
                      <h2 className="publisher-profile-detail-label">Members</h2>
                      <PublisherProfileMembers
                        members={memberEntries}
                        publisherHandle={publisher.handle}
                        showMemberRoles={viewerCanSeeMemberRoles}
                      />
                    </section>
                  ) : null}

                  {showOrganizations ? (
                    <section
                      className="publisher-profile-detail-block publisher-profile-detail-block-fit publisher-profile-details-organizations"
                      aria-label="Organizations"
                    >
                      <h2 className="publisher-profile-detail-label">Organizations</h2>
                      <div className="publisher-profile-meta-chips">
                        {visibleOrgs.map((entry) => (
                          <Link
                            key={entry.publisher._id}
                            to="/user/$handle"
                            params={{ handle: entry.publisher.handle }}
                            className="publisher-profile-meta-chip"
                          >
                            <MarketplaceIcon
                              kind="org"
                              label={entry.publisher.displayName}
                              imageUrl={entry.publisher.image}
                              size="xs"
                            />
                            <span className="publisher-profile-meta-chip-copy">
                              <strong>{entry.publisher.displayName}</strong>
                              {viewerCanSeeOrgRoles ? <small>{entry.role}</small> : null}
                            </span>
                          </Link>
                        ))}
                        {!showAllOrgs && hiddenOrgCount > 0 ? (
                          <button
                            type="button"
                            className="publisher-profile-meta-chip publisher-profile-meta-chip-more"
                            onClick={() => setShowAllOrgs(true)}
                          >
                            +{hiddenOrgCount}
                          </button>
                        ) : null}
                      </div>
                    </section>
                  ) : null}

                  {githubHandle ? (
                    <section
                      className="publisher-profile-detail-block publisher-profile-details-links"
                      aria-label="Links"
                    >
                      <h2 className="publisher-profile-detail-label">Links</h2>
                      <div className="publisher-profile-meta-row">
                        <a
                          className="publisher-profile-meta-link"
                          href={`https://github.com/${githubHandle}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <GitHubIcon size={14} />
                          GitHub · @{githubHandle}
                          <ArrowUpRight
                            className="publisher-profile-meta-link-external-icon"
                            size={12}
                            aria-hidden="true"
                          />
                        </a>
                      </div>
                    </section>
                  ) : null}
                </div>
              </div>
            </div>
          </section>

          {isAuthenticated &&
          me &&
          viewerCanAddToPublisher &&
          catalogTab !== "stars" &&
          !isLoadingCatalog ? (
            <PublisherCategoryStandings
              key={me._id}
              handle={handle}
              kind={PUBLISHED_KIND[catalogTab]}
              items={standingItems}
            />
          ) : null}

          <div className="publisher-profile-tab-bar">
            <BrowseControls>
              <BrowseControlsRow>
                <BrowseSegmentedTabs
                  ariaLabel="Catalog"
                  options={catalogTabOptions}
                  value={catalogTab}
                  onChange={(value) => {
                    if (!value) return;
                    setCatalogTab(value as ProfileCatalogTab);
                    window.location.hash = value;
                    setCatalogSearch("");
                  }}
                />
                <BrowseActions>
                  <BrowseSortSelect
                    options={PROFILE_CATALOG_SORT_OPTIONS}
                    value={activeCatalogSort}
                    onChange={(value) =>
                      setCatalogSort((value ?? DEFAULT_PROFILE_CATALOG_SORT) as ProfileCatalogSort)
                    }
                  />
                  {showCatalogSearch ? (
                    <>
                      <BrowseControlsDivider />
                      <BrowseSearchTrigger
                        open={browseSearch.open}
                        onOpen={browseSearch.openSearch}
                        label="Filter catalog"
                      />
                    </>
                  ) : null}
                </BrowseActions>
                {showCatalogSearch ? (
                  <BrowseSearchPanel open={browseSearch.open}>
                    <BrowseSearchInput
                      inputRef={searchInputRef}
                      label="catalog search"
                      placeholder="Filter items..."
                      value={catalogSearch}
                      onChange={setCatalogSearch}
                      onClear={browseSearch.closeSearch}
                      closeLabel="Close search"
                    />
                  </BrowseSearchPanel>
                ) : null}
              </BrowseControlsRow>
            </BrowseControls>
          </div>

          <div className="publisher-profile-catalog-panel">
            <section
              className="publisher-profile-catalog browse-page"
              aria-label="Publisher catalog"
            >
              {isLoadingCatalog ? (
                <BrowseResultsSkeleton count={6} />
              ) : catalogGroups.length > 1 ? (
                <PublisherGroupedCatalog
                  groups={catalogGroups}
                  selectedGroup={selectedCatalogGroup}
                  onSelectedGroupChange={setSelectedCatalogGroup}
                  totalCount={catalogCount}
                  footer={
                    showCatalogLoadMore ? (
                      <div className="publisher-profile-load-more">
                        <Button type="button" onClick={() => activeLoadMore(12)}>
                          Load more
                        </Button>
                      </div>
                    ) : activeStatus === "LoadingMore" ? (
                      <div className="publisher-profile-loading">Loading more...</div>
                    ) : null
                  }
                />
              ) : filteredItems.length > 0 ? (
                <>
                  <PublisherCatalogItems
                    items={filteredItems}
                    pluginOwner={catalogTab === "stars" ? undefined : handle}
                  />
                  {showCatalogLoadMore ? (
                    <div className="publisher-profile-load-more">
                      <Button type="button" onClick={() => activeLoadMore(12)}>
                        Load more
                      </Button>
                    </div>
                  ) : null}
                  {activeStatus === "LoadingMore" ? (
                    <div className="publisher-profile-loading">Loading more...</div>
                  ) : null}
                </>
              ) : (
                <EmptyState
                  icon={catalogSearch.trim().length > 0 ? Search : undefined}
                  title={
                    showCatalogLoadMore
                      ? "No visible items on this page"
                      : catalogSearch.trim().length > 0
                        ? "No matching items"
                        : catalogTab === "stars"
                          ? "No bookmarks yet"
                          : catalogTab === "plugins"
                            ? "No published plugins yet"
                            : catalogTab === "templates"
                              ? "No published templates yet"
                              : "No published skills yet"
                  }
                  action={
                    showCatalogLoadMore
                      ? { label: "Load more", onClick: () => activeLoadMore(12) }
                      : undefined
                  }
                />
              )}
            </section>
          </div>
        </div>
      </Container>

      <SkillReportDialog
        isOpen={isAuthenticated && isReportDialogOpen}
        isSubmitting={isSubmittingReport}
        reportReason={reportReason}
        reportError={reportError}
        title="Report profile"
        description="Describe the issue so moderators can review this publisher."
        submitLabel="Copy report"
        onReasonChange={setReportReason}
        onCancel={closeReportDialog}
        onSubmit={() => void submitPublisherReport(publisher)}
      />
    </main>
  );
}

const UNCATEGORIZED_GROUP_TITLE = "Uncategorized";

export type PublisherCatalogGroup = {
  key: string;
  title: string;
  description?: string | null;
  items: PublicPublisherCatalogItem[];
};

export function displaySectionsToCatalogGroups(
  display: PublicPublisherCatalogDisplay,
): PublisherCatalogGroup[] {
  return display.sections.map((section) => ({
    key: section.key,
    title: section.title === "Other" ? UNCATEGORIZED_GROUP_TITLE : section.title,
    description: section.description,
    items: section.items,
  }));
}

export function buildPublisherGroupTabOptions(
  groups: PublisherCatalogGroup[],
  options?: { totalCount?: number | null },
) {
  const allCount = options?.totalCount ?? null;
  return [
    { value: "all", label: "All", count: formatCatalogTabCount(allCount) },
    ...groups.map((group) => ({
      value: group.key,
      label: group.title,
      count: formatCatalogTabCount(group.items.length),
    })),
  ];
}

export function shouldShowPublisherCatalogLoadMore({
  activeStatus,
  catalogSearch: _catalogSearch,
  activePublishedDisplay,
}: {
  activeStatus: string;
  catalogSearch: string;
  activePublishedDisplay: PublicPublisherCatalogDisplay | null | undefined;
}) {
  return activeStatus === "CanLoadMore" && !activePublishedDisplay;
}

function PublisherCatalogItems({
  items,
  pluginOwner,
  showOfficialBadge = true,
}: {
  items: PublicPublisherCatalogItem[];
  pluginOwner?: string;
  showOfficialBadge?: boolean;
}) {
  return (
    <div className="browse-list-stack">
      <div className="results-list">
        {items.map((item) => (
          <PublishedItemCard
            key={`${item.kind}:${item._id}`}
            item={item}
            pluginOwner={pluginOwner}
            showOfficialBadge={showOfficialBadge}
          />
        ))}
      </div>
    </div>
  );
}

function PublisherCatalogGroupSection({
  group,
  showOfficialBadge,
}: {
  group: PublisherCatalogGroup;
  showOfficialBadge?: boolean;
}) {
  return (
    <section
      className="publisher-profile-manifest-section"
      aria-labelledby={`catalog-group-${group.key}`}
    >
      <header className="publisher-profile-manifest-heading">
        <h3 id={`catalog-group-${group.key}`}>{group.title}</h3>
        {group.description ? <p>{group.description}</p> : null}
      </header>
      <PublisherCatalogItems items={group.items} showOfficialBadge={showOfficialBadge} />
    </section>
  );
}

export function PublisherGroupedCatalog({
  groups,
  selectedGroup,
  onSelectedGroupChange,
  footer,
  totalCount,
  showOfficialBadge,
}: {
  groups: PublisherCatalogGroup[];
  selectedGroup: string;
  onSelectedGroupChange: (value: string) => void;
  footer?: ReactNode;
  totalCount?: number | null;
  showOfficialBadge?: boolean;
}) {
  const activeGroup =
    selectedGroup === "all" ? null : (groups.find((group) => group.key === selectedGroup) ?? null);
  const groupTabOptions = buildPublisherGroupTabOptions(groups, { totalCount });

  return (
    <div className="publisher-profile-grouped-catalog">
      <div className="publisher-profile-group-tabs">
        <BrowseChipTabs
          ariaLabel="Catalog groups"
          options={groupTabOptions}
          value={selectedGroup}
          onChange={(value) => {
            if (!value) return;
            onSelectedGroupChange(value);
          }}
        />
      </div>
      {selectedGroup === "all" ? (
        <div className="publisher-profile-catalog-sections">
          {groups.map((group) => (
            <PublisherCatalogGroupSection
              key={group.key}
              group={group}
              showOfficialBadge={showOfficialBadge}
            />
          ))}
        </div>
      ) : activeGroup ? (
        <PublisherCatalogGroupSection group={activeGroup} showOfficialBadge={showOfficialBadge} />
      ) : null}
      {footer}
    </div>
  );
}

function parseCatalogItemSlug(item: PublicPublisherCatalogItem) {
  if (item.slug?.trim()) return item.slug.trim();
  const segments = item.href.split("/").filter(Boolean);
  return segments[segments.length - 1] ?? item._id;
}

export function parsePluginCatalogRoute(item: PublicPublisherCatalogItem): {
  name: string;
  ownerHandle?: string;
} {
  const segments = item.href.split("/").filter(Boolean);
  const pluginsIndex = segments.indexOf("plugins");
  if (pluginsIndex < 0) {
    return { name: parseCatalogItemSlug(item) };
  }

  const pluginSegment = segments[pluginsIndex + 1];
  if (!pluginSegment) {
    return { name: parseCatalogItemSlug(item) };
  }

  if (pluginsIndex > 0) {
    const ownerHandle = decodeURIComponent(segments[pluginsIndex - 1]);
    const pluginName = decodeURIComponent(pluginSegment);
    return {
      ownerHandle,
      name: packageNameFromPublisherPluginRoute(ownerHandle, pluginName) ?? pluginName,
    };
  }

  if (pluginSegment.startsWith("@") && segments[pluginsIndex + 2]) {
    const scope = decodeURIComponent(pluginSegment);
    const pluginName = decodeURIComponent(segments[pluginsIndex + 2]);
    return { name: `${scope}/${pluginName}` };
  }

  return { name: decodeURIComponent(pluginSegment) };
}

function catalogItemToSkillListItem(item: PublicPublisherCatalogItem): SkillListItemData {
  return {
    _id: item._id,
    slug: parseCatalogItemSlug(item),
    displayName: item.displayName,
    summary: item.summary ?? undefined,
    icon: item.icon ?? undefined,
    categories: item.categories,
    inferredCategories: item.inferredCategories,
    latestVersionId: item.latestVersionId,
    inferredFromVersionId: item.inferredFromVersionId,
    topics: item.topics,
    badges:
      item.isOfficial || item.ownerOfficial
        ? { official: { byUserId: "users:system" as Id<"users">, at: 0 } }
        : {},
    stats: {
      downloads: readPublicDownloadCount(item),
      stars: item.stars,
    },
    updatedAt: item.updatedAt,
  };
}

function catalogItemToPackageListItem(
  item: PublicPublisherCatalogItem,
  pluginOwner?: string,
): PackageListItem {
  const route = parsePluginCatalogRoute(item);
  return {
    name: item.kind === "plugin" && item.slug ? item.slug : route.name,
    ownerHandle: (item.kind === "plugin" ? pluginOwner : undefined) ?? route.ownerHandle,
    displayName: item.displayName,
    family: "code-plugin",
    channel: item.channel ?? "community",
    isOfficial: item.isOfficial,
    ownerOfficial: item.ownerOfficial,
    summary: item.summary,
    icon: item.icon,
    createdAt: item.updatedAt,
    updatedAt: item.updatedAt,
    categories: item.categories,
    topics: item.topics,
    stats: {
      downloads: readPublicDownloadCount(item),
      installs: item.installs ?? 0,
      stars: item.stars,
      versions: 0,
    },
  };
}

export function PublishedItemCard({
  item,
  pluginOwner,
  showOfficialBadge = true,
}: {
  item: PublicPublisherCatalogItem;
  pluginOwner?: string;
  showOfficialBadge?: boolean;
}) {
  // Legacy owner URLs collapse "demo" and "@owner/demo". Do not infer a
  // package identity from the href to choose a different detail page.
  const exactPlugin =
    item.kind === "plugin" && item.slug ? { name: item.slug, ownerHandle: pluginOwner } : null;
  const getPluginHref = usePluginRouteLinks(exactPlugin ? [exactPlugin] : []);
  if (item.kind === "plugin" || item.kind === "template") {
    const plugin = catalogItemToPackageListItem(item, pluginOwner);
    return (
      <PluginListItem
        item={plugin}
        variant="list"
        href={exactPlugin ? getPluginHref(exactPlugin, item.href) : item.href}
        itemKind={item.kind}
        showOfficialBadge={showOfficialBadge}
      />
    );
  }

  const skill = catalogItemToSkillListItem(item);
  return (
    <SkillListItem
      skill={skill}
      href={item.href}
      showOfficialBadge={showOfficialBadge}
      showBookmarks={false}
    />
  );
}
