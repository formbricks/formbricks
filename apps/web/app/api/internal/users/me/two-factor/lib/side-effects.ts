import "server-only";
import { after } from "next/server";
import { enqueueTwoFactorSessionRevocationJob } from "@formbricks/jobs";
import { logger } from "@formbricks/logger";
import type { TUserLocale } from "@formbricks/types/user";
import { getJobsQueueingConfig } from "@/lib/jobs/config";
import { loggableError } from "@/lib/utils/loggable-error";
import { hashSessionToken, revokeUserSessionsExcept } from "@/modules/auth/lib/session-revocation";
import { sendTwoFactorChangedEmail } from "@/modules/email/lib/account-security-emails";

type TTwoFactorChangedUser = { id: string; email: string; locale: TUserLocale };

/**
 * What follows turning 2FA on or off, once the change has committed: every other session of the user is
 * signed out before the response, and the account's own address is told after it. Neither can fail the
 * request, since the change has already landed; each failure is logged by user id only.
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
  const otherSessionsSignedOut = await signOutOtherSessions(user.id, keepSessionToken, change);

  // The email goes out after the response: the confirmation's answer carries the only copy of the backup
  // codes, and a slow mail server must not hold it until a proxy or the client gives up.
  after(() => notifyTwoFactorChange(user, change, otherSessionsSignedOut));
};

/**
 * Signs out every session of the user but `keepSessionToken` (every session when it is unknown), and says
 * whether it did. It never throws: a failure is logged by user id, and a background job retries the
 * sign-out. Also run on its own when a confirmation or a removal can't tell whether 2FA changed, since
 * signing the other sessions out is right either way.
 */
export const signOutOtherSessions = async (
  userId: string,
  keepSessionToken: string | null,
  change: "enabled" | "disabled" | "unknown"
): Promise<boolean> => {
  // The change has committed by now: a session created later, such as a sign-in with the new setting, is
  // not one the change has to end.
  const cutoff = new Date();
  if (!keepSessionToken) {
    logger.error({ userId, change }, "Two-factor change set no session cookie; signing out every session");
  }
  try {
    await revokeUserSessionsExcept({ userId, keepSessionToken: keepSessionToken ?? undefined });
    return true;
  } catch (error) {
    logger.error(
      { ...loggableError(error), userId, change },
      change === "unknown"
        ? "Other sessions were not signed out after a two-factor change of unknown outcome"
        : "Two-factor change committed but other sessions were not signed out"
    );
    await scheduleSignOutRetry(userId, keepSessionToken, cutoff, change);
    return false;
  }
};

/**
 * Hands the failed sign-out to a background job that retries it with backoff, for the sessions that existed
 * at `cutoff` and never the kept one (named by its hash, so no usable token is queued). The queue shares
 * Redis with the session store, so it can fail with it. An instance with no job consumer would only park
 * the job, so it isn't queued there. Either way that is logged by user id, and the sessions then end with
 * their expiry, as before the retry existed.
 *
 * `cutoff` is this replica's clock, and a session's `createdAt` the clock of whichever replica created it:
 * replica clocks are assumed to agree within the time a sign-in takes.
 */
const scheduleSignOutRetry = async (
  userId: string,
  keepSessionToken: string | null,
  cutoff: Date,
  change: "enabled" | "disabled" | "unknown"
): Promise<void> => {
  try {
    if (!getJobsQueueingConfig().enabled) {
      throw new Error("Background job queueing is not enabled");
    }
    await enqueueTwoFactorSessionRevocationJob({
      userId,
      cutoff: cutoff.toISOString(),
      keepSessionTokenHash: keepSessionToken ? hashSessionToken(keepSessionToken) : null,
    });
  } catch (error) {
    logger.error(
      { ...loggableError(error), userId, change },
      "Two-factor change: the sign-out retry could not be scheduled"
    );
  }
};

/**
 * Emails the account's own address about the change. It runs after the response, where nothing is left to
 * answer, so every failure ends here, logged by user id only.
 */
const notifyTwoFactorChange = async (
  user: TTwoFactorChangedUser,
  change: "enabled" | "disabled",
  otherSessionsSignedOut: boolean
): Promise<void> => {
  try {
    const sent = await sendTwoFactorChangedEmail({
      userId: user.id,
      email: user.email,
      locale: user.locale,
      change,
      otherSessionsSignedOut,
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
