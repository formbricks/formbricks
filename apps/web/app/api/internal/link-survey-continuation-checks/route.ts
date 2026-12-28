import { PRE_LOGIN_BODY_LIMIT_BYTES } from "@/app/api/internal/lib/limits";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { checkLinkSurveyContinuationOperation } from "./lib/operations";
import { ZLinkSurveyContinuationCheckBody } from "./schemas";

/**
 * `POST /api/internal/link-survey-continuation-checks`: a survey link's one call after its first save, before
 * the survey says "Progress saved" (ADR 0124). Scripts can't read the key's cookie, so only the server can tell
 * whether the browser kept it. Unauthenticated, and without a rate limit, like `link-survey-continuations`.
 */
export const POST = withV3ApiWrapper({
  auth: "none",
  schemas: { body: ZLinkSurveyContinuationCheckBody },
  bodyLimitBytes: PRE_LOGIN_BODY_LIMIT_BYTES,
  handler: async ({ req, parsedInput, requestId }) =>
    checkLinkSurveyContinuationOperation({ request: req, body: parsedInput.body, requestId }),
});
