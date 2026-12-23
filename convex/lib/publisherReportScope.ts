import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { requireActiveUserById } from "./access";
import {
  canAccessPublisherOwnerScope,
  getPublisherByHandle,
  normalizePublisherHandle,
  PUBLISHER_HANDLE_PATTERN,
} from "./publishers";

export async function requirePublisherReportScope(
  ctx: QueryCtx,
  actorUserId: Id<"users">,
  inputHandle: string,
) {
  const user = await requireActiveUserById(ctx, actorUserId);
  const handle = normalizePublisherHandle(inputHandle);
  if (!handle || !PUBLISHER_HANDLE_PATTERN.test(handle))
    throw new ConvexError("Invalid publisher handle");
  const publisher = await getPublisherByHandle(ctx, handle);
  if (
    !publisher ||
    !(await canAccessPublisherOwnerScope(ctx, {
      publisher,
      userId: user._id,
      legacyOwnerUserId: user.personalPublisherId === publisher._id ? user._id : undefined,
    }))
  )
    throw new ConvexError("Forbidden");
  return { user, publisher, handle };
}

// The original uploader of an organization listing is not its publisher. Only
// legacy personal listings without a publisher id fall back to the user.
export function ownsReportArtifact(
  row: Doc<"skills"> | Doc<"packages"> | null,
  scope: { publisher: Doc<"publishers">; user: Doc<"users"> },
): boolean {
  if (!row || row.softDeletedAt !== undefined) return false;
  return row.ownerPublisherId !== undefined
    ? row.ownerPublisherId === scope.publisher._id
    : scope.publisher.kind === "user" && row.ownerUserId === scope.user._id;
}
