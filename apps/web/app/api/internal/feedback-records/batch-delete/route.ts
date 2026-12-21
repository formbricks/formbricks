import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { batchDeleteFeedbackRecordsOperation } from "../lib/operations";
import { ZFeedbackRecordBatchDeleteBody, ZFeedbackRecordWorkspaceQuery } from "../schemas";

/**
 * `POST /api/internal/feedback-records/batch-delete?workspaceId=`: delete up to 100 records across the
 * workspace's datasets in one request (one Hub call per dataset touched). Session-only; shares the per-user
 * record-deletion budget with the single-record route.
 */
export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { query: ZFeedbackRecordWorkspaceQuery, body: ZFeedbackRecordBatchDeleteBody },
  action: "deleted",
  targetType: "feedbackRecord",
  customRateLimitConfig: rateLimitConfigs.actions.feedbackRecordDeletion,
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    batchDeleteFeedbackRecordsOperation({
      authentication,
      workspaceId: parsedInput.query.workspaceId,
      ids: parsedInput.body.ids,
      datasetIds: parsedInput.body.datasetIds,
      requestId,
      instance,
      auditLog,
    }),
});
