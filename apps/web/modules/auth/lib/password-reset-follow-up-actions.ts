import "server-only";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import type { TUserLocale } from "@formbricks/types/user";
import { DEFAULT_LOCALE } from "@/lib/constants";
import { loggableError } from "@/lib/utils/loggable-error";
import { auditPasswordReset } from "./better-auth-observability";
import { revokeOAuthGrantsAfterPasswordReset } from "./mcp-grant-revocation";
import { createPasswordResetFollowUpHook } from "./password-reset-follow-ups";

/**
 * What follows a committed password reset: the security notification (parity with the retired
 * completePasswordReset), the audit event, and revoking the OAuth grants Better Auth leaves (ENG-7364;
 * Better Auth itself revokes the sessions, `revokeSessionsOnPasswordReset`). All best-effort — never fail
 * the completed reset. The revocation starts first and overlaps the notification and audit; it is still
 * awaited because a dropped promise would leave 30-day refresh tokens alive in a serverless runtime, and
 * its transaction carries its own timeout. Runs from the account after-commit hook, exactly once per reset.
 */
export const passwordResetFollowUps = createPasswordResetFollowUpHook(async (userId) => {
  const revocation = revokeOAuthGrantsAfterPasswordReset(userId);
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, locale: true },
    });
    if (user) {
      const { sendPasswordResetNotifyEmail } = await import("@/modules/email");
      await sendPasswordResetNotifyEmail({
        email: user.email,
        locale: (user.locale ?? DEFAULT_LOCALE) as TUserLocale,
      });
    }
  } catch (error) {
    logger.error({ err: loggableError(error), userId }, "Failed to send password-reset notification email");
  }
  await auditPasswordReset(userId);
  await revocation;
});
