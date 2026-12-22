import type { PaginationOptions, PaginationResult } from "convex/server";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { tryNormalizePackageName } from "./packageReadName";
import { isSearchableSkillSlugShape, normalizeSkillSlug } from "./skillSlugValidator";

export type DailyArtifact =
  | { kind: "skill"; artifact: string; id: Id<"skills"> }
  | { kind: "plugin" | "template"; artifact: string; id: Id<"packages"> };
type Inputs = {
  publisher: Doc<"publishers">;
  user: Doc<"users">;
  kind?: DailyArtifact["kind"];
  artifact?: string;
  limit: number;
  cursor?: DailyCursor;
  first: number;
  last: number;
};
type InventoryRow = Doc<"skills"> | Doc<"packages">;
type InventoryQuery = {
  first(): Promise<InventoryRow | null>;
  paginate(opts: PaginationOptions): Promise<PaginationResult<InventoryRow>>;
};

function project(row: InventoryRow, args: Inputs): DailyArtifact | null {
  // The historical author of an org item is not its publisher. The user-only fallback
  // is exclusively for personal items that have never acquired a publisher owner.
  const owned =
    row.ownerPublisherId !== undefined
      ? row.ownerPublisherId === args.publisher._id
      : args.publisher.kind === "user" && row.ownerUserId === args.user._id;
  if (!owned || row.softDeletedAt !== undefined) return null;
  if ("slug" in row)
    return !args.kind || args.kind === "skill"
      ? { kind: "skill", artifact: row.slug, id: row._id }
      : null;
  if (row.family === "skill") return null; // skills are reported from the skills table only
  const kind = row.family === "claw" ? "template" : "plugin";
  return !args.kind || args.kind === kind ? { kind, artifact: row.name, id: row._id } : null;
}

function inventoryRanges(ctx: QueryCtx, args: Inputs, slug: string | undefined) {
  const ranges: Array<() => InventoryQuery> = [];
  const publisherId = args.publisher._id;
  if (!args.kind || args.kind === "skill") {
    // Owner indexes end in creation order: ordinary edits cannot move a row across the cursor.
    ranges.push(() =>
      slug === undefined
        ? ctx.db
            .query("skills")
            .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", publisherId))
        : ctx.db
            .query("skills")
            .withIndex("by_owner_publisher_slug", (q) =>
              q.eq("ownerPublisherId", publisherId).eq("slug", slug),
            ),
    );
    if (args.publisher.kind === "user") {
      // The composite index is staged. Probe a raw owner range so first() cannot
      // scan arbitrarily many organization rows looking for a legacy skill.
      ranges.push(() => {
        const skills = ctx.db.query("skills");
        const range =
          slug === undefined
            ? skills.withIndex("by_owner", (q) => q.eq("ownerUserId", args.user._id))
            : skills.withIndex("by_owner_slug", (q) =>
                q.eq("ownerUserId", args.user._id).eq("slug", slug),
              );
        return {
          first: () => range.first(),
          async paginate(opts) {
            const page = await range.paginate(opts);
            // Publisher-owned skills belong exclusively to the first range.
            return { ...page, page: page.page.filter((row) => row.ownerPublisherId === undefined) };
          },
        };
      });
    }
  }
  if (args.kind !== "skill") {
    ranges.push(() =>
      ctx.db
        .query("packages")
        .withIndex("by_owner_publisher", (q) => q.eq("ownerPublisherId", publisherId)),
    );
    if (args.publisher.kind === "user")
      ranges.push(() =>
        ctx.db
          .query("packages")
          .withIndex("by_ownerUserId_ownerPublisherId_runtimeId_softDeletedAt", (q) =>
            q.eq("ownerUserId", args.user._id).eq("ownerPublisherId", undefined),
          ),
      );
  }
  return ranges;
}

function invalidCursor(): never {
  throw new ConvexError("Invalid cursor");
}

type DailyCursor = {
  scope: string;
  first: number;
  last: number;
  index: number;
  token: string | null;
};

// Continuations carry a range hint, not authority. The reader independently checks the
// dates against its server-supplied UTC day and rechecks ownership on every page.
export function readDailyCursor(raw?: string): DailyCursor | undefined {
  if (raw === undefined) return undefined;
  if (raw.length > 8192) return invalidCursor();
  try {
    const parts: unknown = JSON.parse(atob(raw));
    if (!Array.isArray(parts) || parts.length !== 3) return invalidCursor();
    const [scope, index, token] = parts;
    if (
      typeof scope !== "string" ||
      !Number.isInteger(index) ||
      index < 0 ||
      !(token === null || (typeof token === "string" && token.length > 0))
    )
      return invalidCursor();
    const fields: unknown = JSON.parse(scope);
    if (
      !Array.isArray(fields) ||
      fields.length !== 5 ||
      !Number.isSafeInteger(fields[1]) ||
      !Number.isSafeInteger(fields[2])
    )
      return invalidCursor();
    return { scope, first: fields[1], last: fields[2], index, token };
  } catch {
    return invalidCursor();
  }
}

export async function listOwnedDailyArtifacts(
  ctx: QueryCtx,
  args: Inputs,
): Promise<{ items: DailyArtifact[]; nextCursor: string | null }> {
  let slug: string | undefined;
  if (args.artifact !== undefined) {
    if (!args.kind || args.artifact.length > 512) throw new ConvexError("Invalid artifact filter");
    if (args.kind !== "skill") {
      if (args.cursor !== undefined) return invalidCursor();
      const name = tryNormalizePackageName(args.artifact);
      if (!name) throw new ConvexError("Invalid package name");
      const pkg = await ctx.db
        .query("packages")
        .withIndex("by_name", (q) => q.eq("normalizedName", name))
        .unique();
      const item = pkg && project(pkg, args);
      return { items: item ? [item] : [], nextCursor: null };
    }
    slug = normalizeSkillSlug(args.artifact);
    if (!isSearchableSkillSlugShape(slug)) throw new ConvexError("Invalid skill slug");
  }
  const ranges = inventoryRanges(ctx, args, slug);
  const scope = JSON.stringify([
    args.publisher.handle,
    args.first,
    args.last,
    args.kind ?? null,
    slug ?? null,
  ]);
  if (args.cursor && (args.cursor.scope !== scope || args.cursor.index >= ranges.length))
    return invalidCursor();
  let index = args.cursor?.index ?? 0;
  const token = args.cursor?.token ?? null;
  const encode = (i: number, c: string | null) => btoa(JSON.stringify([scope, i, c]));
  // Convex allows one native paginate per transaction. Probe at most four disjoint
  // owner ranges to skip empty ones; do not scan to fill a sparse class-filtered page.
  if (token === null) {
    while (index < ranges.length && !(await ranges[index]().first())) index++;
  }
  if (index >= ranges.length) return { items: [], nextCursor: null };
  let page: PaginationResult<InventoryRow>;
  try {
    page = await ranges[index]().paginate({
      cursor: token,
      numItems: args.limit,
      maximumRowsRead: args.limit,
      maximumBytesRead: 1_048_576,
    });
  } catch (error) {
    // Native continuation errors can echo the untrusted opaque payload; never expose it.
    if (
      token !== null &&
      error instanceof Error &&
      (error instanceof SyntaxError ||
        error.message.includes("InvalidCursor") ||
        error.message.endsWith("is not valid JSON") ||
        (error instanceof ConvexError &&
          typeof error.data === "object" &&
          error.data?.paginationError === "InvalidCursor"))
    )
      return invalidCursor();
    if (token !== null) throw new ConvexError("Publisher stats page unavailable");
    throw error;
  }
  const items = page.page.map((row) => project(row, args)).filter((item) => item !== null);
  if (!page.isDone) return { items, nextCursor: encode(index, page.continueCursor) };
  index++;
  while (index < ranges.length && !(await ranges[index]().first())) index++;
  return { items, nextCursor: index < ranges.length ? encode(index, null) : null };
}
