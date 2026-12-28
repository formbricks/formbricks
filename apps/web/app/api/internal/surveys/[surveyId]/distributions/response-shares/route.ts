import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { getDistributionResponseSharesOperation } from "../lib/operations";
import { ZDistributionResponseSharesParams } from "../schemas";

/**
 * `GET /api/internal/surveys/{surveyId}/distributions/response-shares`: each distribution's share of the
 * survey's responses, for the Distributions list. Internal and session-only.
 */
export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZDistributionResponseSharesParams },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getDistributionResponseSharesOperation({
      surveyId: parsedInput.params.surveyId,
      authentication,
      requestId,
      instance,
    }),
});
