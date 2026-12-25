/**
 * GET and POST /api/v3/surveys/{surveyId}/distributions — list a survey's distributions, and add one as a
 * draft. Thin adapters: the operations own authorization, the checks and the audit event, and the MCP
 * tools call them directly. The list reads raw `searchParams` because its repeated filters need the
 * operation's own parser.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { createV3SurveyDistribution, listV3SurveyDistributions } from "./lib/operations";
import { ZV3CreateDistributionBody, ZV3SurveyDistributionsParams } from "./lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: ZV3SurveyDistributionsParams },
  handler: async ({ req, authentication, parsedInput, requestId, instance }) =>
    listV3SurveyDistributions({
      surveyId: parsedInput.params.surveyId,
      searchParams: new URL(req.url).searchParams,
      authentication,
      requestId,
      instance,
    }),
});

export const POST = withV3ApiWrapper({
  auth: "both",
  action: "created",
  targetType: "distribution",
  schemas: { params: ZV3SurveyDistributionsParams, query: ZV3EmptyQuery, body: ZV3CreateDistributionBody },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    createV3SurveyDistribution({
      surveyId: parsedInput.params.surveyId,
      body: parsedInput.body,
      authentication,
      auditLog,
      requestId,
      instance,
    }),
});
