import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { confirmTwoFactorEnrollmentOperation } from "../../lib/operations";
import { ZTwoFactorConfirmationBody } from "../../schemas";

/**
 * `POST /api/internal/users/me/two-factor/enrollment/confirmation`: turn 2FA on by confirming the pending
 * setup with an authenticator code. Answers with the backup codes, once.
 */
export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { body: ZTwoFactorConfirmationBody },
  customRateLimitConfig: rateLimitConfigs.actions.twoFactorManage,
  action: "updated",
  targetType: "twoFactorAuth",
  handler: async ({ parsedInput, authentication, requestId, instance, auditLog }) =>
    confirmTwoFactorEnrollmentOperation({
      body: parsedInput.body,
      authentication,
      requestId,
      instance,
      auditLog,
    }),
});
