import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { checkSurveyResponsesInProgressOperation } from "../lib/operations";
import { ZSurveyResponsesInProgressCheckBody, ZSurveyResponsesParams } from "../schemas";

/**
 * `POST /api/internal/surveys/{surveyId}/responses/in-progress-checks`: whether at least one of the given
 * responses is in progress, for the warning before a delete. A read: `POST` only carries the IDs.
 */
export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZSurveyResponsesParams, body: ZSurveyResponsesInProgressCheckBody },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    checkSurveyResponsesInProgressOperation({
      authentication,
      surveyId: parsedInput.params.surveyId,
      responseIds: parsedInput.body.responseIds,
      requestId,
      instance,
    }),
});
