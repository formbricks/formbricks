/**
 * POST /api/v3/surveys/{surveyId}/invites/{inviteId}/revoke — end an invite. Takes no body, and a query
 * parameter is a 400. A thin adapter over the operation, which the MCP tool calls too.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { revokeV3SurveyInvite } from "../../lib/operations";
import { ZV3SurveyInviteParams } from "../../lib/schemas";

export const POST = withV3ApiWrapper({
  auth: "both",
  action: "revoked",
  targetType: "surveyInvite",
  schemas: { params: ZV3SurveyInviteParams, query: ZV3EmptyQuery },
  handler: async ({ authentication, parsedInput, auditLog, requestId, instance }) =>
    revokeV3SurveyInvite({ ...parsedInput.params, authentication, auditLog, requestId, instance }),
});
