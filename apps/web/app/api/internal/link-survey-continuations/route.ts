import { PRE_LOGIN_BODY_LIMIT_BYTES } from "@/app/api/internal/lib/limits";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { continueLinkSurveyOperation } from "./lib/operations";
import { ZLinkSurveyContinuationBody } from "./schemas";

/**
 * `POST /api/internal/link-survey-continuations`: a survey link's one call for the earlier answers of the
 * response this browser has in progress (ADR 0119). Unauthenticated: called from the public link-survey page,
 * which the survey domain (`PUBLIC_URL`) serves, so the domain router allows this path there
 * (`app/middleware/route-config.ts`). A POST although it reads, because the wrapper refuses other origins only
 * on one. No rate limit, as `/s/` has none: the key's length is the protection.
 */
export const POST = withV3ApiWrapper({
  auth: "none",
  schemas: { body: ZLinkSurveyContinuationBody },
  bodyLimitBytes: PRE_LOGIN_BODY_LIMIT_BYTES,
  handler: async ({ req, parsedInput, requestId, instance }) =>
    continueLinkSurveyOperation({ request: req, body: parsedInput.body, requestId, instance }),
});
