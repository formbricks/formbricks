import { PRE_LOGIN_BODY_LIMIT_BYTES } from "@/app/api/internal/lib/limits";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { verifySetupTokenOperation } from "./lib/operations";
import { ZSetupTokenVerificationBody } from "./schemas";

/** `POST /api/internal/setup-token-verifications`: enter the setup token of a fresh instance (pre-login). */
export const POST = withV3ApiWrapper({
  auth: "none",
  schemas: { body: ZSetupTokenVerificationBody },
  bodyLimitBytes: PRE_LOGIN_BODY_LIMIT_BYTES,
  handler: async ({ parsedInput, requestId, instance }) =>
    verifySetupTokenOperation({ body: parsedInput.body, requestId, instance }),
});
