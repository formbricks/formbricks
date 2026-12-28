/**
 * POST /api/v3/surveys/{surveyId}/distributions/{distributionId}/publish. Takes no body, and a query parameter
 * is a 400. A thin adapter over the operation, which the MCP tool calls too.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { moveV3SurveyDistribution } from "../../lib/operations";
import { ZV3SurveyDistributionParams } from "../../lib/schemas";

export const POST = withV3ApiWrapper({
  auth: "both",
  action: "updated",
  targetType: "distribution",
  schemas: { params: ZV3SurveyDistributionParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    moveV3SurveyDistribution({
      ...parsedInput.params,
      action: "publish",
      authentication,
      auditLog,
      requestId,
      instance,
    }),
});
