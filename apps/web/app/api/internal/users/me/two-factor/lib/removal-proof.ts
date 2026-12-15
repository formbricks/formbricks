import "server-only";
import { createHash } from "node:crypto";
import { createCacheKey } from "@formbricks/cache";
import { logger } from "@formbricks/logger";
import { cache } from "@/lib/cache";
import { COMPARE_AND_DELETE_SCRIPT } from "@/lib/cache/lock";
import { loggableError } from "@/lib/utils/loggable-error";
import { normalizeBackupCodeInput } from "@/modules/auth/lib/backup-codes";

/**
 * A backup code that turned 2FA off once can't be checked again: Better Auth's verify spends it before the
 * disable runs. When that disable fails with 2FA still on, a user with no authenticator left could not retry. So
 * the removal keeps a proof that this session's backup code checked out, and a retry from the same session with
 * the same code takes the proof instead of the code. The proof is a digest of user, session token and code (never
 * the code or the token), lives `TWO_FACTOR_REMOVAL_PROOF_TTL_MS`, and is taken once. The password is still
 * checked on every attempt. Without Redis there is no proof, and the retry checks the code as before.
 */
export const TWO_FACTOR_REMOVAL_PROOF_TTL_MS = 10 * 60 * 1000;

/**
 * The digest a proof is kept under, of the code in its stored shape (`normalizeBackupCodeInput`), so a retry typed
 * with other spacing, hyphens or case still matches. That is never stricter than the verify hook, and looser only
 * for a mixed-case list, whose case the hook keeps: a variant gains nothing, as the proof exists only because the
 * code itself passed in this session.
 */
export const removalProofDigest = (userId: string, sessionToken: string, backupCode: string): string =>
  createHash("sha256")
    .update(`${userId}\0${sessionToken}\0${normalizeBackupCodeInput(backupCode)}`)
    .digest("hex");

/** Keeps the proof for the user's retry. A failure is logged: the retry then checks the code as before. */
export const keepRemovalProof = async (userId: string, digest: string): Promise<void> => {
  try {
    await cache.runRedisOperation((redis) =>
      redis.set(createCacheKey.twoFactor.removalProof(userId), digest, {
        expiration: { type: "PX", value: TWO_FACTOR_REMOVAL_PROOF_TTL_MS },
      })
    );
  } catch (error) {
    logger.warn({ ...loggableError(error), userId }, "Could not keep the two-factor removal proof");
  }
};

/**
 * Whether a proof under `digest` is kept for the user, taking it if so. A user has one proof at a time: a later
 * failed removal replaces it, and a digest that doesn't match leaves it in place.
 */
export const takeRemovalProof = async (userId: string, digest: string): Promise<boolean> => {
  try {
    const taken = await cache.runRedisOperation((redis) =>
      redis.eval(COMPARE_AND_DELETE_SCRIPT, {
        keys: [createCacheKey.twoFactor.removalProof(userId)],
        arguments: [digest],
      })
    );
    return taken === 1;
  } catch (error) {
    logger.warn({ ...loggableError(error), userId }, "Could not read the two-factor removal proof");
    return false;
  }
};
