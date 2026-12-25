import { PRE_LOGIN_BODY_LIMIT_BYTES } from "@/app/api/internal/lib/limits";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { restartSurveyInviteOperation } from "./lib/operations";
import { ZSurveyInviteRestartBody } from "./schemas";

/**
 * `POST /api/internal/survey-invite-restarts`: Restart on a survey invite (ADR 0122). Unauthenticated: the
 * token names the invite, as on `survey-invite-opens`, and has no rate limit for the same reason.
 */
export const POST = withV3ApiWrapper({
  auth: "none",
  schemas: { body: ZSurveyInviteRestartBody },
  bodyLimitBytes: PRE_LOGIN_BODY_LIMIT_BYTES,
  handler: async ({ parsedInput, requestId, instance }) =>
    restartSurveyInviteOperation({ body: parsedInput.body, requestId, instance }),
});
