import "server-only";
import { logger } from "@formbricks/logger";
import type { TUserLocale } from "@formbricks/types/user";
import { loggableError } from "@/lib/utils/loggable-error";
import { revokeUserSessionsExcept } from "@/modules/auth/lib/session-revocation";
import { sendTwoFactorChangedEmail } from "@/modules/email";

type TTwoFactorChangedUser = { id: string; email: string; locale: TUserLocale };

/**
 * What follows turning 2FA on or off, once the change has committed: every other session of the user is
 * signed out, and the account's own address is told. Neither can fail the request, since the change has
 * already landed; each failure is logged by user id only.
 *
 * Sessions are enumerated from Postgres (`revokeUserSessionsExcept`), not with `auth.api.revokeOtherSessions`,
 * which reads the Redis `active-sessions` index and revokes nothing once that key is evicted. OAuth and MCP
 * grants and API keys are kept. When the new session's token is unknown, every session goes, this one too:
 * the user signs in again rather than an old session surviving.
 */
export const afterTwoFactorChange = async ({
  user,
  change,
  keepSessionToken,
}: {
  user: TTwoFactorChangedUser;
  change: "enabled" | "disabled";
  keepSessionToken: string | null;
}): Promise<void> => {
  if (!keepSessionToken) {
    logger.error(
      { userId: user.id, change },
      "Two-factor change set no session cookie; signing out every session"
    );
  }
  try {
    await revokeUserSessionsExcept({ userId: user.id, keepSessionToken: keepSessionToken ?? undefined });
  } catch (error) {
    logger.error(
      { ...loggableError(error), userId: user.id, change },
      "Two-factor change committed but other sessions were not signed out"
    );
  }

  try {
    const sent = await sendTwoFactorChangedEmail({
      userId: user.id,
      email: user.email,
      locale: user.locale,
      change,
    });
    // `sendEmail` reports an unconfigured mailer by returning false, not by throwing.
    if (!sent) {
      logger.error({ userId: user.id, change }, "Two-factor change committed but the email was not sent");
    }
  } catch (error) {
    logger.error(
      { ...loggableError(error), userId: user.id, change },
      "Two-factor change committed but the email failed"
    );
  }
};
