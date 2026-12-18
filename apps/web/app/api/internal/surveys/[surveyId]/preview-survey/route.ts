import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { getPreviewSurveyOperation } from "./lib/operations";
import { ZPreviewSurveyParams } from "./schemas";

/** `GET /api/internal/surveys/{surveyId}/preview-survey`: the survey as the renderer draws it, to preview. */
export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZPreviewSurveyParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getPreviewSurveyOperation({
      authentication,
      surveyId: parsedInput.params.surveyId,
      requestId,
      instance,
    }),
});
