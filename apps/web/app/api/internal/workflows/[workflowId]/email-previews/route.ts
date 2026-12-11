/**
 * POST /api/internal/workflows/{workflowId}/email-previews — a Send email step's Preview (ENG-7915): the
 * step's unsaved subject and body rendered on the server in its brand kit, with placeholders for every
 * Variable and never a run's data. Edit rights on the workflow, the default v3 rate limit.
 *
 * Internal (CODING_STANDARDS "API Design"): only the editor calls it, so it is session-only, with no OpenAPI
 * entry and no stability promise. POST because the body it renders can be 100,000 characters.
 */
import { ZWorkflowIdInput } from "@formbricks/workflows";
import {
  ZWorkflowEmailPreviewInput,
  renderWorkflowEmailPreviewOperation,
} from "@/app/api/internal/workflows/lib/email-preview";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";

export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZWorkflowIdInput, body: ZWorkflowEmailPreviewInput },
  handler: async ({ parsedInput, authentication, requestId, instance }) =>
    renderWorkflowEmailPreviewOperation({
      authentication,
      requestId,
      instance,
      params: parsedInput.params,
      input: parsedInput.body,
    }),
});
