import { createFileRoute, useRouter } from "@tanstack/react-router";
import type { TemplateCategorySlug } from "clawhub-schema/catalogMetadata";
import { PackageSearch } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { PluginListItem } from "../../components/PluginListItem";
import { BrowseResultsSkeleton } from "../../components/skeletons/BrowseResultsSkeleton";
import { Button } from "../../components/ui/button";
import { formatRetryDelay } from "../../lib/formatRetryDelay";
import { buildSocialMetaHead } from "../../lib/og";
import { fetchTemplateCatalog, isRateLimitedPackageApiError } from "../../lib/packageApi";
import { getClawHubSiteUrl } from "../../lib/site";
import { buildTemplateDetailHref } from "../../lib/templateRoutes";
import { TEMPLATE_DIRECTORY_SHARE } from "../../lib/templateShare";
import { useLoadMoreObserver } from "../../lib/useLoadMoreObserver";

type CatalogSearch = { q?: string; category?: TemplateCategorySlug };
type CatalogPage = Awaited<ReturnType<typeof fetchTemplateCatalog>> & {
  loadedPages?: number;
  loadError?: string;
};
type CatalogResult = CatalogPage | { error: string };

// Browser history remembers depth, never records or cursors that can become stale.
const historyPages = new Map<string, number>();
const historyKey = (entry: string | undefined, { q, category }: CatalogSearch) =>
  JSON.stringify([entry, q, category]);

async function loadCatalogPage(
  search: CatalogSearch,
  signal: AbortSignal,
  cursor?: string,
): Promise<CatalogResult> {
  try {
    return await fetchTemplateCatalog({
      ...search,
      cursor,
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    return {
      error: isRateLimitedPackageApiError(error)
        ? `Try again ${formatRetryDelay(error.retryAfterSeconds)}.`
        : "The Template catalog is temporarily unavailable. Please try again later.",
    };
  }
}

export const Route = createFileRoute("/templates/")({
  loaderDeps: ({ search }) => ({ q: search.q, category: search.category }),
  loader: {
    // Restore the full list height before the router restores the scroll position.
    staleReloadMode: "blocking",
    handler: async ({ deps, abortController, location, preload }): Promise<CatalogResult> => {
      let page = await loadCatalogPage(deps, abortController.signal);
      if ("error" in page) return page;
      const pages = preload
        ? 1
        : (historyPages.get(historyKey(location.state.__TSR_key, deps)) ?? 1);
      let loadedPages = 1;
      while (loadedPages < pages && page.nextCursor) {
        const next = await loadCatalogPage(deps, abortController.signal, page.nextCursor);
        if ("error" in next) return { ...page, loadedPages, loadError: next.error };
        page = { items: [...page.items, ...next.items], nextCursor: next.nextCursor };
        loadedPages++;
      }
      return { ...page, loadedPages };
    },
  },
  head: () => {
    const site = getClawHubSiteUrl();
    const { title, description, imagePath } = TEMPLATE_DIRECTORY_SHARE;
    const head = buildSocialMetaHead({
      title,
      description,
      image: site + imagePath,
      url: site + "/templates",
    });
    return { ...head, meta: [...head.meta, { name: "twitter:image:alt", content: title }] };
  },
  pendingComponent: TemplatesPending,
  component: TemplatesIndex,
});

function TemplatesPending() {
  return <BrowseResultsSkeleton showCategoryColumn={false} downloadsOnly count={12} />;
}

function TemplatesIndex() {
  const router = useRouter();
  const isFetching = Route.useMatch({ select: (match) => match.isFetching });
  const search = Route.useSearch();
  const initialPage = Route.useLoaderData();
  if ("error" in initialPage)
    return (
      <div className="empty-state">
        <PackageSearch size={22} className="empty-state-icon" aria-hidden="true" />
        <p className="empty-state-title">Unable to load templates</p>
        <p className="empty-state-body">{initialPage.error}</p>
        <Button type="button" onClick={() => void router.invalidate()} disabled={!!isFetching}>
          {isFetching ? "Retrying..." : "Try again"}
        </Button>
      </div>
    );
  return (
    <TemplateResults
      key={JSON.stringify([search.q, search.category])}
      initialPage={initialPage}
      search={search}
    />
  );
}

function TemplateResults({
  initialPage,
  search: { q, category },
}: {
  initialPage: CatalogPage;
  search: CatalogSearch;
}) {
  const [more, setMore] = useState<{ initialPage: CatalogPage; page: CatalogPage }>();
  const [loadError, setLoadError] = useState(initialPage.loadError);
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  const page = more?.initialPage === initialPage ? more.page : initialPage;
  const cursor = page.nextCursor;

  useEffect(() => {
    setLoading(false);
    setLoadError(initialPage.loadError);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [initialPage]);

  const loadMore = useCallback(async () => {
    if (!cursor || request.current) return;
    const controller = new AbortController();
    const entry = window.history.state?.__TSR_key as string | undefined;
    request.current = controller;
    setLoading(true);
    setLoadError(undefined);
    try {
      const result = await loadCatalogPage({ q, category }, controller.signal, cursor);
      if (controller.signal.aborted) return;
      if ("error" in result) {
        setLoadError(result.error);
      } else {
        const loadedPages = (page.loadedPages ?? 1) + 1;
        if (entry) {
          const key = historyKey(entry, { q, category });
          historyPages.delete(key);
          historyPages.set(key, loadedPages);
          if (historyPages.size > 20) historyPages.delete(historyPages.keys().next().value!);
        }
        setMore({
          initialPage,
          page: {
            items: [...page.items, ...result.items],
            nextCursor: result.nextCursor,
            loadedPages,
          },
        });
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    }
  }, [q, category, cursor, initialPage, page]);

  const sentinel = useLoadMoreObserver(Boolean(cursor) && !loading && !loadError, loadMore);

  const rows = page.items.flatMap((item) => {
    const href = buildTemplateDetailHref(item.name, item.ownerHandle);
    return href
      ? [<PluginListItem key={item.name} item={item} itemKind="template" href={href} />]
      : [];
  });
  return (
    <>
      {rows.length ? (
        <div className="browse-list-stack">
          <div className="results-list">{rows}</div>
        </div>
      ) : (
        <div className="empty-state">
          <p className="empty-state-title">No templates found</p>
          <p className="empty-state-body">Try a different search term or remove filters.</p>
        </div>
      )}
      {cursor ? (
        <div ref={sentinel} className="mt-5 flex flex-col items-center gap-2">
          {loadError ? <p role="status">{loadError}</p> : null}
          <Button variant="primary" type="button" onClick={loadMore} disabled={loading}>
            {loading ? "Loading..." : "Load more"}
          </Button>
        </div>
      ) : null}
    </>
  );
}
