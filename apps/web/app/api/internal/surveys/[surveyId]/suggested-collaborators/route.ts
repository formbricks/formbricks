import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { listSuggestedSurveyCollaborators } from "../lib/suggested-collaborators";
import { ZSurveySaveParams } from "../schemas";

/**
 * `GET /api/internal/surveys/{surveyId}/suggested-collaborators`: the teams the Collaborate dialog starts
 * with when a Restricted draft is activated (ENG-8436). A suggestion only: nothing is shared until the
 * dialog saves it, and activating through the API or MCP shares with nobody.
 */
export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZSurveySaveParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    listSuggestedSurveyCollaborators({
      authentication,
      instance,
      requestId,
      surveyId: parsedInput.params.surveyId,
    }),
});
