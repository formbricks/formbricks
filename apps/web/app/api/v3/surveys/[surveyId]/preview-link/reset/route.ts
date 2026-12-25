/**
 * POST /api/v3/surveys/{surveyId}/preview-link/reset: replace the preview link's address. Takes no body (one
 * sent is ignored, as on the other v3 actions), and a query parameter is a 400. A thin adapter over the
 * operation.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { resetV3SurveyPreviewLink } from "../lib/operations";
import { ZV3SurveyPreviewLinkParams } from "../lib/schemas";

export const POST = withV3ApiWrapper({
  auth: "both",
  action: "previewLinkReset",
  targetType: "survey",
  schemas: { params: ZV3SurveyPreviewLinkParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    resetV3SurveyPreviewLink({ ...parsedInput.params, authentication, auditLog, requestId, instance }),
});
