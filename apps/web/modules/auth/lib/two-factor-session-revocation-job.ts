import "server-only";
import type { JobHandler, TTwoFactorSessionRevocationJobData } from "@formbricks/jobs";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";
import { revokeUserSessionsCreatedBy } from "@/modules/auth/lib/session-revocation";

/**
 * Retries a two-factor change's sign-out of the user's other sessions, after the synchronous one failed
 * (ENG-1825). Only the sessions that existed when the change committed are revoked, never the one it kept,
 * so a sign-in after the change survives every attempt. A failure throws, and BullMQ retries it with the
 * job's backoff; each failure is logged by user id only.
 */
export const processTwoFactorSessionRevocationJob: JobHandler<TTwoFactorSessionRevocationJobData> = async (
  { userId, cutoff, keepSessionTokenHash },
  { attempt, maxAttempts }
) => {
  try {
    const revoked = await revokeUserSessionsCreatedBy({
      userId,
      cutoff: new Date(cutoff),
      keepSessionTokenHash,
    });
    logger.info({ userId, revoked, attempt }, "Two-factor change: other sessions signed out on retry");
  } catch (error) {
    logger.error(
      { ...loggableError(error), userId, attempt, maxAttempts },
      attempt >= maxAttempts
        ? "Two-factor change: other sessions were not signed out, retries exhausted"
        : "Two-factor change: sign-out retry failed, will retry"
    );
    throw error;
  }
};
