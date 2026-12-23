import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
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
