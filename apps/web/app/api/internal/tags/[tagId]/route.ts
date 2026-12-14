/**
 * PATCH  /api/internal/tags/{tagId} — rename a tag.
 * DELETE /api/internal/tags/{tagId} — delete a tag and its response links.
 *
 * The workspace is resolved from the tag, never from the request, so the caller cannot supply the scope
 * it is authorized against. Session-only, matching the actions these replace.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { deleteTagOperation, renameTagOperation } from "../lib/manage-tags";
import { ZRenameTagBody, ZTagIdParams } from "../schemas";

export const PATCH = withV3ApiWrapper({
  auth: "session",
  action: "updated",
  targetType: "tag",
  schemas: { params: ZTagIdParams, body: ZRenameTagBody },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    renameTagOperation({
      authentication,
      tagId: parsedInput.params.tagId,
      name: parsedInput.body.name,
      auditLog,
      requestId,
      instance,
    }),
});

export const DELETE = withV3ApiWrapper({
  auth: "session",
  action: "deleted",
  targetType: "tag",
  schemas: { params: ZTagIdParams },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    deleteTagOperation({
      authentication,
      tagId: parsedInput.params.tagId,
      auditLog,
      requestId,
      instance,
    }),
});
