import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { createSegmentInvitesOperation } from "./lib/operations";
import { ZSurveySegmentInvitesBody, ZSurveySegmentInvitesParams } from "./schemas";

/**
 * `POST /api/internal/surveys/{surveyId}/segment-invites`: an invite on one Link for each contact in a
 * segment, with their links as a CSV file. Licence-gated (Contacts). The create budgets are charged inside
 * the operation, shared with `POST /api/v3/surveys/{surveyId}/invites`.
 */
export const POST = withV3ApiWrapper({
  auth: "session",
  rateLimit: false,
  action: "created",
  targetType: "surveyInvite",
  schemas: { params: ZSurveySegmentInvitesParams, body: ZSurveySegmentInvitesBody },
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    createSegmentInvitesOperation({
      authentication,
      surveyId: parsedInput.params.surveyId,
      body: parsedInput.body,
      requestId,
      instance,
      auditLog,
    }),
});
