/**
 * GET, PATCH and DELETE /api/v3/surveys/{surveyId}/distributions/{distributionId}. Thin adapters over the
 * operations, which the MCP tools call too.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import {
  deleteV3SurveyDistribution,
  getV3SurveyDistribution,
  updateV3SurveyDistribution,
} from "../lib/operations";
import { ZV3PatchDistributionBody, ZV3SurveyDistributionParams } from "../lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: ZV3SurveyDistributionParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getV3SurveyDistribution({ ...parsedInput.params, authentication, requestId, instance }),
});

export const PATCH = withV3ApiWrapper({
  auth: "both",
  action: "updated",
  targetType: "distribution",
  schemas: { params: ZV3SurveyDistributionParams, query: ZV3EmptyQuery, body: ZV3PatchDistributionBody },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    updateV3SurveyDistribution({
      ...parsedInput.params,
      body: parsedInput.body,
      authentication,
      auditLog,
      requestId,
      instance,
    }),
});

export const DELETE = withV3ApiWrapper({
  auth: "both",
  action: "deleted",
  targetType: "distribution",
  schemas: { params: ZV3SurveyDistributionParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    deleteV3SurveyDistribution({ ...parsedInput.params, authentication, auditLog, requestId, instance }),
});
