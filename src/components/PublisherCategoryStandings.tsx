import {
  getTemplateCategoryLabel,
  isPluginCategorySlug,
  isTemplateCategorySlug,
} from "clawhub-schema/catalogMetadata";
import { useConvex } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useState } from "react";
import { api } from "../../convex/_generated/api";
import { getPluginCategoryBySlug, getSkillCategoriesForSkill } from "../lib/categories";
import { presentationTitle } from "../lib/presentationTitle";
import type { PublicPublisherCatalogItem } from "../lib/publicUser";

type Kind = PublicPublisherCatalogItem["kind"];
type Category = { slug: string; label: string };
type Group = Category & { items: Map<string, string> };
type Snapshot = FunctionReturnType<typeof api.categoryStandings.getPublisherCategoryStanding>;
const snapshotTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const MAX_CATEGORIES = 3;

function itemCategories(item: PublicPublisherCatalogItem, slug: string): Category[] {
  // Profile cards and manifests are not authority for public directory placement.
  // A missing marker (including on an older cached response) must not use a slot.
  if (!item.publicCategoryListing) return [];
  if (item.kind === "skill") return getSkillCategoriesForSkill({ ...item, slug });
  const categories = item.categories ?? [];
  if (item.kind === "template")
    return categories
      .filter(isTemplateCategorySlug)
      .map((category) => ({ slug: category, label: getTemplateCategoryLabel(category) }));
  return categories.flatMap((category) => {
    const match = isPluginCategorySlug(category) && getPluginCategoryBySlug(category);
    return match ? [match] : [];
  });
}

function groupsFor(kind: Kind, items: PublicPublisherCatalogItem[]) {
  const groups = new Map<string, Group>();
  for (const item of items) {
    if (item.kind !== kind || !item.slug) continue;
    // A skill slug can appear under multiple publishers. A package name is exact, including its scope.
    const key = kind === "skill" ? item._id : item.slug;
    const title = presentationTitle(item.displayName, item.slug);
    for (const category of itemCategories(item, item.slug)) {
      const group = groups.get(category.slug);
      if (group) group.items.set(key, title);
      else if (groups.size < MAX_CATEGORIES)
        groups.set(category.slug, { ...category, items: new Map([[key, title]]) });
    }
  }
  return [...groups.values()];
}

export function PublisherCategoryStandings({
  handle,
  kind,
  items,
}: {
  handle: string;
  kind: Kind;
  items: PublicPublisherCatalogItem[];
}) {
  const groups = groupsFor(kind, items);
  if (!groups.length) return null;
  const categories = groups
    .map(({ slug }) => slug)
    .sort()
    .join(",");
  return (
    <StandingResults
      key={handle + ":" + kind + ":" + categories}
      handle={handle}
      kind={kind}
      categories={categories}
      groups={groups}
    />
  );
}

function StandingResults({
  handle,
  kind,
  categories,
  groups,
}: {
  handle: string;
  kind: Kind;
  categories: string;
  groups: Group[];
}) {
  const client = useConvex();
  const [snapshots, setSnapshots] = useState<Record<string, Snapshot>>({});
  useEffect(() => {
    let current = true;
    for (const category of categories.split(",")) {
      void client
        .query(api.categoryStandings.getPublisherCategoryStanding, { handle, kind, category })
        .then(
          (snapshot) => {
            if (current) setSnapshots((previous) => ({ ...previous, [category]: snapshot }));
          },
          () => {
            /* Optional publisher data: keep the rest of the profile usable. */
          },
        );
    }
    return () => {
      current = false;
    };
  }, [client, handle, kind, categories]);
  const placements = groups.flatMap((group) => {
    const snapshot = snapshots[group.slug];
    const matches = snapshot?.items
      .filter(
        ({ key, position }) =>
          group.items.has(key) && Number.isSafeInteger(position) && position > 0,
      )
      .sort((a, b) => a.position - b.position);
    if (!matches?.length) return [];
    const [match, ...others] = matches;
    return [{ group, match, others, asOf: snapshot.asOf }];
  });
  if (!placements.length) return null;
  return (
    <section className="publisher-standings" aria-label="Category standings">
      <h2>Category standings</h2>
      <p>
        Only visible to this publisher. Positions follow catalog order in up to three categories.
      </p>
      <ul>
        {placements.map(({ group, match, others, asOf }) => (
          <li key={group.slug}>
            <strong>#{match.position}</strong>
            <div>
              <span>{group.items.get(match.key)}</span>
              <a href={`/${kind}s?category=${group.slug}`}>
                {group.label} {kind}s
              </a>
              <small>
                As of{" "}
                <time dateTime={new Date(asOf).toISOString()}>{snapshotTime.format(asOf)}</time>
              </small>
              {others.length > 0 ? (
                <details>
                  <summary>
                    {others.length} more {others.length === 1 ? "listing" : "listings"}
                  </summary>
                  <dl>
                    {others.map(({ key, position }) => (
                      <div key={key}>
                        <dt>{group.items.get(key)}</dt>
                        <dd>#{position}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
