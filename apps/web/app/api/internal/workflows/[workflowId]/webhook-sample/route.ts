/**
 * DELETE /api/internal/workflows/{workflowId}/webhook-sample — Reset payload: removes the Webhook
 * trigger's expected payload and last call, so the trigger waits for a new example request. Write access,
 * the default v3 rate limit, 204. Audited as `updated` on the workflow, without the payload.
 *
 * Internal (CODING_STANDARDS "API Design"): only the editor calls it, so it is session-only, with no
 * OpenAPI entry and no stability promise.
 */
import { ZWorkflowIdInput } from "@formbricks/workflows";
import { resetWebhookSample } from "@/app/api/internal/workflows/lib/reset-webhook-sample";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";

export const DELETE = withV3ApiWrapper({
  auth: "session",
  action: "updated",
  targetType: "workflow",
  schemas: { params: ZWorkflowIdInput },
  handler: async ({ parsedInput, authentication, auditLog, requestId, instance }) =>
    resetWebhookSample({ authentication, requestId, instance, auditLog, params: parsedInput.params }),
});
