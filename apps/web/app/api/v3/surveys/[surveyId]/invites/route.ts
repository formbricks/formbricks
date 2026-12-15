/**
 * GET and POST /api/v3/surveys/{surveyId}/invites — list a survey's invites, and make 1 to 1,000 of them.
 *
 * Thin adapters: the operations own authorization, limits and the audit event, and the MCP tools call
 * them directly. The list reads raw `searchParams` because its bracketed, repeated filters need the
 * operation's own parser. The create takes an 8 MB body and charges its own budgets inside the operation
 * (`rateLimit: false`), apart from the caller's other v3 calls and shared with the MCP tool.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import {
  SURVEY_INVITES_CREATE_ARRAY_BUDGET,
  SURVEY_INVITES_CREATE_BODY_LIMIT_BYTES,
} from "@/modules/survey-invites/lib/limits";
import { createV3SurveyInvites, listV3SurveyInvites } from "./lib/operations";
import { ZV3CreateSurveyInvitesBody, ZV3SurveyInvitesParams } from "./lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: ZV3SurveyInvitesParams },
  handler: async ({ req, authentication, parsedInput, requestId, instance }) =>
    listV3SurveyInvites({
      surveyId: parsedInput.params.surveyId,
      searchParams: new URL(req.url).searchParams,
      authentication,
      requestId,
      instance,
    }),
});

export const POST = withV3ApiWrapper({
  auth: "both",
  rateLimit: false,
  bodyLimitBytes: SURVEY_INVITES_CREATE_BODY_LIMIT_BYTES,
  arrayBudget: SURVEY_INVITES_CREATE_ARRAY_BUDGET,
  action: "created",
  targetType: "surveyInvite",
  schemas: { params: ZV3SurveyInvitesParams, query: ZV3EmptyQuery, body: ZV3CreateSurveyInvitesBody },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    createV3SurveyInvites({
      surveyId: parsedInput.params.surveyId,
      body: parsedInput.body,
      authentication,
      auditLog,
      requestId,
      instance,
    }),
});
