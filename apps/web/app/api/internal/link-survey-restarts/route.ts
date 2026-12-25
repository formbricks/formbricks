import { PRE_LOGIN_BODY_LIMIT_BYTES } from "@/app/api/internal/lib/limits";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { restartLinkSurveyOperation } from "./lib/operations";
import { ZLinkSurveyRestartBody } from "./schemas";

/**
 * `POST /api/internal/link-survey-restarts`: Restart on a survey link (Finish later). Unauthenticated: the key
 * in the cookie is all it needs. The wrapper refuses other origins, so another website can't restart a survey
 * with a visitor's cookie. No rate limit, like `link-survey-continuations`.
 */
export const POST = withV3ApiWrapper({
  auth: "none",
  schemas: { body: ZLinkSurveyRestartBody },
  bodyLimitBytes: PRE_LOGIN_BODY_LIMIT_BYTES,
  handler: async ({ req, parsedInput, requestId }) =>
    restartLinkSurveyOperation({ request: req, body: parsedInput.body, requestId }),
});
