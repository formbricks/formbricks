/**
 * GET, PATCH and DELETE /api/v3/surveys/{surveyId}/invites/{inviteId}. Thin adapters over the operations,
 * which the MCP tools call too.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { deleteV3SurveyInvite, getV3SurveyInvite, updateV3SurveyInvite } from "../lib/operations";
import { ZV3PatchSurveyInviteBody, ZV3SurveyInviteParams } from "../lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: ZV3SurveyInviteParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    getV3SurveyInvite({ ...parsedInput.params, authentication, requestId, instance }),
});

export const PATCH = withV3ApiWrapper({
  auth: "both",
  action: "updated",
  targetType: "surveyInvite",
  schemas: { params: ZV3SurveyInviteParams, query: ZV3EmptyQuery, body: ZV3PatchSurveyInviteBody },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    updateV3SurveyInvite({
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
  targetType: "surveyInvite",
  schemas: { params: ZV3SurveyInviteParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    deleteV3SurveyInvite({ ...parsedInput.params, authentication, auditLog, requestId, instance }),
});
