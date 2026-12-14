/**
 * POST /api/internal/tags/{tagId}/merge — move every response tagged `{tagId}` onto `newTagId`, then drop
 * `{tagId}`. Both tags must belong to the same workspace; the operation rejects a cross-workspace merge.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { mergeTagsOperation } from "../../lib/manage-tags";
import { ZMergeTagBody, ZTagIdParams } from "../../schemas";

export const POST = withV3ApiWrapper({
  auth: "session",
  action: "merged",
  targetType: "tag",
  schemas: { params: ZTagIdParams, body: ZMergeTagBody },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    mergeTagsOperation({
      authentication,
      tagId: parsedInput.params.tagId,
      newTagId: parsedInput.body.newTagId,
      auditLog,
      requestId,
      instance,
    }),
});
