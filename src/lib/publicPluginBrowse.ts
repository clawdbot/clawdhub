import type { PackageListItem } from "clawhub-schema";
import { ConvexHttpClient } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import { readInitialPublicPluginPage } from "../../convex/lib/pluginBrowseRead";
import { getRequiredRuntimeEnv } from "./runtimeEnv";

function createAnonymousBrowseClient(signal?: AbortSignal) {
  signal?.throwIfAborted();
  // Keep this client anonymous and cancellation scoped to this navigation.
  return new ConvexHttpClient(getRequiredRuntimeEnv("VITE_CONVEX_URL"), {
    fetch: (input, init) => fetch(input, { ...init, signal }),
  });
}

export async function fetchPublisherPluginRoute(
  ownerHandle: string,
  slug: string,
  signal?: AbortSignal,
) {
  const client = createAnonymousBrowseClient(signal);
  try {
    return await client.query(api.publicPluginDiscovery.resolvePublisherPluginRoute, {
      ownerHandle,
      slug,
    });
  } catch (error) {
    signal?.throwIfAborted();
    // A frontend preview or rolling deploy may be ahead of Convex. Production
    // masks missing functions with a request ID. Fall back to the original
    // package loader; never infer an ID redirect from an unsuccessful read.
    if (
      error instanceof Error &&
      (error.message.includes(
        "Could not find public function for 'publicPluginDiscovery:resolvePublisherPluginRoute'",
      ) ||
        /^\[Request ID: [0-9a-f]+\] Server Error$/.test(error.message.trim()))
    )
      return null;
    throw error;
  }
}

export async function fetchOfficialShortlinkTarget(
  slug: string,
  signal?: AbortSignal,
  pluginsOnly = false,
) {
  const client = createAnonymousBrowseClient(signal);
  let cursor: string | null = null;
  do {
    let page: FunctionReturnType<typeof api.publicPluginDiscovery.resolveOfficialShortlinkPage>;
    try {
      page = await client.query(api.publicPluginDiscovery.resolveOfficialShortlinkPage, {
        slug,
        cursor,
        ...(pluginsOnly ? { pluginsOnly: true } : {}),
      });
    } catch (error) {
      // An older Convex deploy cannot establish an official target: return a miss
      // (HTTP 404), not a name-only fallback. Propagate other lookup failures.
      if (
        !cursor &&
        error instanceof Error &&
        (error.message.includes(
          "Could not find public function for 'publicPluginDiscovery:resolveOfficialShortlinkPage'",
        ) ||
          (pluginsOnly && error.message.includes("Object contains extra field `pluginsOnly`")))
      )
        return null;
      throw error;
    }
    if (page.target) return page.target;
    cursor = page.nextCursor;
  } while (cursor);
  return null;
}

export async function fetchOfficialSkillShortcut(slug: string, signal?: AbortSignal) {
  const client = createAnonymousBrowseClient(signal);
  const query = api.publicPluginDiscovery.listOfficialSkillShortcutMatches;
  type Page = FunctionReturnType<typeof query>;
  // A publish, rename or badge change between pages must not create a false
  // unique match. Use one anonymous snapshot for both the exact and alias scans.
  for (const source of ["exact", "alias"] as const) {
    let cursor: string | null = null;
    let match: Page["matches"][number] | undefined;
    do {
      let page: Page;
      try {
        page = await client.consistentQuery(query, { slug, source, cursor });
      } catch (error) {
        if (
          source === "exact" &&
          !cursor &&
          error instanceof Error &&
          error.message.includes(
            "Could not find public function for 'publicPluginDiscovery:listOfficialSkillShortcutMatches'",
          )
        )
          return null;
        throw error;
      }
      for (const candidate of page.matches) {
        if (match && candidate.skillId !== match.skillId) return null;
        match = candidate;
      }
      cursor = page.nextCursor;
    } while (cursor);
    if (match) return match;
  }
  return null;
}

function requirePluginFamily<T extends PackageListItem>(item: T) {
  if (item.family !== "code-plugin" && item.family !== "bundle-plugin") {
    throw new Error("Unexpected family in public plugin catalog");
  }
  return { ...item, family: item.family };
}

export async function fetchInitialPublicPluginCatalog(signal?: AbortSignal) {
  const client = createAnonymousBrowseClient(signal);
  const result = await readInitialPublicPluginPage({
    readMetadata: () => client.query(api.publicPluginBrowse.getMetadata, {}),
    fetchPage: (args) => client.query(api.publicPluginFamily.listPage, args),
  });
  signal?.throwIfAborted();
  const items = result.items.map(requirePluginFamily);
  return { ...result, items };
}

export async function fetchInitialPublicPluginCategory(category: string, signal?: AbortSignal) {
  const client = createAnonymousBrowseClient(signal);
  const result = await client.query(api.publicPluginDiscovery.listInitialPage, { category });
  signal?.throwIfAborted();
  return {
    items: result.page.map(requirePluginFamily),
    nextCursor: result.isDone ? null : result.continueCursor,
    totalCount: null,
  };
}
