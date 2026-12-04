import "server-only";
import { createHash } from "node:crypto";
import { createCacheKey } from "@formbricks/cache";
import { logger } from "@formbricks/logger";
import { cache } from "@/lib/cache";
import { COMPARE_AND_DELETE_SCRIPT } from "@/lib/cache/lock";
import { loggableError } from "@/lib/utils/loggable-error";

/**
 * A backup code that turned 2FA off once can't be checked again: Better Auth's verify spends it before the
 * disable runs. When that disable fails with 2FA still on, a user with no authenticator left could not retry. So
 * the removal keeps a proof that this session's backup code checked out, and a retry from the same session with
 * the same code takes the proof instead of the code. The proof is a digest of user, session token and code (never
 * the code or the token), lives `TWO_FACTOR_REMOVAL_PROOF_TTL_MS`, and is taken once. The password is still
 * checked on every attempt. Without Redis there is no proof, and the retry checks the code as before.
 */
export const TWO_FACTOR_REMOVAL_PROOF_TTL_MS = 10 * 60 * 1000;

/** The digest a proof is kept under. Spaces and hyphens don't count, as the verify hook ignores them. */
export const removalProofDigest = (userId: string, sessionToken: string, backupCode: string): string =>
  createHash("sha256")
    .update(`${userId}\0${sessionToken}\0${backupCode.replaceAll(/[\s-]/g, "")}`)
    .digest("hex");

/** Keeps the proof for the user's retry. A failure is logged: the retry then checks the code as before. */
export const keepRemovalProof = async (userId: string, digest: string): Promise<void> => {
  try {
    await cache.runRedisOperation((redis) =>
      redis.set(createCacheKey.twoFactor.removalProof(userId), digest, {
        PX: TWO_FACTOR_REMOVAL_PROOF_TTL_MS,
      })
    );
  } catch (error) {
    logger.warn({ ...loggableError(error), userId }, "Could not keep the two-factor removal proof");
  }
};

/** Whether a proof under `digest` is kept for the user. Taking it deletes it; any other proof stays. */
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
