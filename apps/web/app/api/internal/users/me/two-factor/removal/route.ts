import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { removeTwoFactorOperation } from "../lib/operations";
import { ZTwoFactorRemovalBody } from "../schemas";

/**
 * `POST /api/internal/users/me/two-factor/removal`: turn 2FA off with the password plus an authenticator
 * code or an unused backup code.
 */
export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { body: ZTwoFactorRemovalBody },
  customRateLimitConfig: rateLimitConfigs.actions.twoFactorManage,
  action: "updated",
  targetType: "twoFactorAuth",
  handler: async ({ parsedInput, authentication, requestId, instance, auditLog }) =>
    removeTwoFactorOperation({ body: parsedInput.body, authentication, requestId, instance, auditLog }),
});
