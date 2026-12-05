import { PRE_LOGIN_BODY_LIMIT_BYTES } from "@/app/api/internal/lib/limits";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { openSurveyInviteOperation } from "./lib/operations";
import { ZSurveyInviteOpenBody } from "./schemas";

/**
 * `POST /api/internal/survey-invite-opens`: the invite page's one call, which opens the invite and returns
 * its survey (ADR 0070). Unauthenticated: called from the public `/i/` page, which the survey domain
 * (`PUBLIC_URL`) serves, so the domain router allows this path there (`app/middleware/route-config.ts`).
 * No rate limit, as `/i/`, `/s/` and `/c/` have none: the token's length is the protection (ADR 0068).
 */
export const POST = withV3ApiWrapper({
  auth: "none",
  schemas: { body: ZSurveyInviteOpenBody },
  bodyLimitBytes: PRE_LOGIN_BODY_LIMIT_BYTES,
  handler: async ({ parsedInput, requestId, instance }) =>
    openSurveyInviteOperation({ body: parsedInput.body, requestId, instance }),
});
