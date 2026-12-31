import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZSurveyResponsesParams } from "../schemas";
import { getResponseFilterValuesOperation } from "./lib/operations";
import { ZResponseFilterValuesQuery } from "./schemas";

/**
 * `GET /api/internal/surveys/{surveyId}/responses/filter-values?property=&search=&limit=`: one page of the values the
 * survey's responses hold for one Responses / Summary filter property, read when that property is opened.
 * Internal and session-only.
 */
export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZSurveyResponsesParams, query: ZResponseFilterValuesQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getResponseFilterValuesOperation({
      authentication,
      surveyId: parsedInput.params.surveyId,
      query: parsedInput.query,
      requestId,
      instance,
    }),
});
