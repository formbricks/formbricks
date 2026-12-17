import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { getSurveyBrandKitOperation } from "./lib/operations";
import { ZSurveyBrandKitParams } from "./schemas";

/** `GET /api/internal/surveys/{surveyId}/brand-kit`: the look of the survey's brand kit. */
export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZSurveyBrandKitParams },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getSurveyBrandKitOperation({
      authentication,
      surveyId: parsedInput.params.surveyId,
      requestId,
      instance,
    }),
});
