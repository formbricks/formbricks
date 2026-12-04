import "server-only";
import { createId } from "@paralleldrive/cuid2";
import type { SecretConfig } from "better-auth/crypto";
import { prisma } from "@formbricks/database";
import { buildReencodedTwoFactorData } from "@/modules/auth/lib/cutover/reencode-two-factor";

export interface LegacyTwoFactorUser {
  id: string;
  twoFactorEnabled: boolean;
  twoFactorSecret: string | null;
  backupCodes: string | null;
}

/** The old columns don't decrypt or decode with the configured keys. Carries no value, only the cause. */
export class LegacyTwoFactorUnreadableError extends Error {
  constructor(cause: unknown) {
    super("The old two-factor columns can't be read with the configured keys", { cause });
    this.name = "LegacyTwoFactorUnreadableError";
  }
}

/**
 * Copy a 2FA setup that only lives in the old `User.twoFactorSecret` / `User.backupCodes` columns into
 * Better Auth's `TwoFactor` table, **insert-only**: `INSERT … ON CONFLICT ("userId") DO NOTHING`. It
 * never updates a row, because an existing row's backup codes may already be spent at sign-in while the
 * old column still lists them; rebuilding the row would bring them back.
 *
 * The 6.3 data migration copies these setups once. This is the fallback for rows it skipped (a wrong
 * `ENCRYPTION_KEY` at upgrade time, restored since) and for sign-ins that arrive before it finishes.
 * Called by the verify hooks, where the user is already identified by the `two_factor` cookie or the
 * session, so unlike the shim it replaces it never looks anyone up by email.
 *
 * Acts only on 2FA on with an old secret (2FA off with an old secret is an abandoned setup), and only if
 * the columns still hold what was read when the insert runs: an SSO recovery or a turn-off that commits
 * in between clears them, and must not leave a stale secret behind in a new row. `FOR SHARE` makes the
 * insert wait for a transaction changing the user row and re-check against the committed version, as the
 * 6.3 migration does: under READ COMMITTED it would otherwise read the old version.
 *
 * Throws `LegacyTwoFactorUnreadableError` when the old values can't be decrypted, decoded, or don't have
 * the shape the migration accepts (the same rule, so both copies refuse the same setups); any other error
 * (the database) propagates as is.
 */
export const copyUserLegacyTwoFactor = async (
  user: LegacyTwoFactorUser,
  secretConfig: string | SecretConfig
): Promise<void> => {
  if (!user.twoFactorEnabled || user.twoFactorSecret === null) return;

  let row: { secret: string; backupCodes: string };
  try {
    row = await buildReencodedTwoFactorData(user.twoFactorSecret, user.backupCodes, secretConfig);
  } catch (error) {
    throw new LegacyTwoFactorUnreadableError(error);
  }

  // `TwoFactor.id` has no database default, so the cuid is supplied here. The other columns take theirs.
  await prisma.$executeRaw`
    INSERT INTO "TwoFactor" ("id", "secret", "backupCodes", "userId", "verified")
    SELECT ${createId()}, ${row.secret}, ${row.backupCodes}, u."id", true
    FROM "User" u
    WHERE u."id" = ${user.id}
      AND u."twoFactorEnabled"
      AND u."twoFactorSecret" = ${user.twoFactorSecret}
      AND u."backupCodes" IS NOT DISTINCT FROM ${user.backupCodes}
    FOR SHARE
    ON CONFLICT ("userId") DO NOTHING
  `;
};
