/**
 * GET and PATCH /api/v3/surveys/{surveyId}/preview-link: read a survey's preview link, and turn it on or
 * off. Thin adapters over the operations.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { getV3SurveyPreviewLink, updateV3SurveyPreviewLink } from "./lib/operations";
import { ZV3SurveyPreviewLinkParams, ZV3UpdateSurveyPreviewLinkBody } from "./lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: ZV3SurveyPreviewLinkParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getV3SurveyPreviewLink({ ...parsedInput.params, authentication, requestId, instance }),
});

export const PATCH = withV3ApiWrapper({
  auth: "both",
  action: "previewLinkChanged",
  targetType: "survey",
  schemas: {
    params: ZV3SurveyPreviewLinkParams,
    query: ZV3EmptyQuery,
    body: ZV3UpdateSurveyPreviewLinkBody,
  },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    updateV3SurveyPreviewLink({
      ...parsedInput.params,
      body: parsedInput.body,
      authentication,
      auditLog,
      requestId,
      instance,
    }),
});
