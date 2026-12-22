import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { getDistributionStatsOperation } from "../../lib/operations";
import { ZDistributionStatsParams, ZDistributionStatsQuery } from "../../schemas";

/**
 * `GET /api/internal/surveys/{surveyId}/distributions/{distributionId}/stats?from=&to=`: a distribution's
 * numbers per UTC day for its page. Internal and session-only.
 */
export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZDistributionStatsParams, query: ZDistributionStatsQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getDistributionStatsOperation({
      ...parsedInput.params,
      query: parsedInput.query,
      authentication,
      requestId,
      instance,
    }),
});
