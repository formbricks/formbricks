import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { startTwoFactorEnrollmentOperation } from "../lib/operations";
import { ZTwoFactorEnrollmentBody } from "../schemas";

/** `POST /api/internal/users/me/two-factor/enrollment`: start a 2FA setup with the account password. */
export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { body: ZTwoFactorEnrollmentBody },
  // The only limiter on the 2FA routes: Better Auth's own doesn't run for in-process `auth.api` calls.
  customRateLimitConfig: rateLimitConfigs.actions.twoFactorManage,
  action: "updated",
  targetType: "twoFactorAuth",
  handler: async ({ parsedInput, authentication, requestId, instance, auditLog }) =>
    startTwoFactorEnrollmentOperation({
      body: parsedInput.body,
      authentication,
      requestId,
      instance,
      auditLog,
    }),
});
