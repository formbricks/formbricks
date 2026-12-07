import "server-only";
import { base32 } from "@better-auth/utils/base32";
import { type SecretConfig, symmetricEncrypt } from "better-auth/crypto";
import { prisma } from "@formbricks/database";
import { ENCRYPTION_KEY } from "@/lib/constants";
import { symmetricDecrypt } from "@/lib/crypto";

/**
 * Re-encode a NextAuth-era 2FA secret + backup codes into Better Auth's TwoFactor format (ENG-1054,
 * spike S3) so existing users keep their authenticator app at cutover — no re-enrollment.
 *
 * NextAuth/otplib stored the TOTP secret as a base32 string (`twoFactorSecret`), encrypted with
 * `ENCRYPTION_KEY` (AES-GCM, lib/crypto.ts), and HMACs base32-decode(secret). Better Auth stores the
 * key bytes (encrypted with its own `secretConfig`) and HMACs `utf8(secretString)` directly. So the
 * bridge is: decrypt with ENCRYPTION_KEY → base32-decode to the key bytes → re-encrypt with secretConfig.
 *
 * Why a latin1 string survives: otplib's `authenticator.generateSecret(20)` ascii-masks its entropy
 * (`randomBytes(20).toString("ascii")`) BEFORE base32-encoding, so `base32.decode` always yields bytes
 * ≤ 0x7F. Within that 7-bit range latin1 and utf8 coincide, so `latin1 → symmetricEncrypt(utf8) →
 * symmetricDecrypt(utf8) → HMAC(utf8)` round-trips byte-exact. This is NOT generically latin1-safe — it
 * holds because the pre-6.3 setup was the only writer of `twoFactorSecret` and always used
 * `generateSecret(20)`; `LEGACY_SECRET_PATTERN` refuses anything else. Validated end-to-end (the user's
 * current authenticator code verifies via BA) by reencode-two-factor.integration.test.ts.
 *
 * `secretConfig` comes from `(await auth.$context).secretConfig` (the BA secret string, or — under key
 * rotation — the SecretConfig object). These run at the cutover deploy; the per-user functions are pure
 * so they're harness-testable.
 */
/**
 * The shape the legacy enrollment wrote, and the 6.3 data migration (`20261130130000_copy_legacy_two_factor`)
 * checks before it copies a setup. Both copies refuse the same values, so a setup the migration reports as
 * unreadable is never written here instead: otplib's base32 of a 20-byte secret, every byte <= 0x7F (the
 * latin1 string below only survives Better Auth's UTF-8 HMAC in that range), and backup codes that are
 * `crypto.randomBytes(5).toString("hex")`.
 */
const LEGACY_SECRET_PATTERN = /^[A-Z2-7]{32}$/;
const LEGACY_SECRET_BYTES = 20;
const LEGACY_BACKUP_CODE_PATTERN = /^[0-9a-f]{10}$/;

/** A legacy value that decrypted but isn't what the legacy code wrote. Carries the rule, never the value. */
export class LegacyTwoFactorShapeError extends Error {
  constructor(readonly field: "secret" | "backupCodes") {
    super(`The legacy two-factor ${field} doesn't have the shape the legacy enrollment wrote`);
    this.name = "LegacyTwoFactorShapeError";
  }
}

export const reencodeTwoFactorSecret = async (
  encryptedFormbricksSecret: string,
  secretConfig: string | SecretConfig
): Promise<string> => {
  const formbricksSecret = symmetricDecrypt(encryptedFormbricksSecret, ENCRYPTION_KEY); // otplib base32
  if (!LEGACY_SECRET_PATTERN.test(formbricksSecret)) throw new LegacyTwoFactorShapeError("secret");
  const keyBytes = Buffer.from(base32.decode(formbricksSecret));
  if (keyBytes.length !== LEGACY_SECRET_BYTES || keyBytes.some((byte) => byte > 0x7f)) {
    throw new LegacyTwoFactorShapeError("secret");
  }
  return symmetricEncrypt({ key: secretConfig, data: keyBytes.toString("latin1") });
};

/**
 * Re-encode backup codes from the Formbricks envelope (a JSON array, AES-GCM with ENCRYPTION_KEY) into
 * Better Auth's envelope (a JSON array encrypted with secretConfig — matching BA's
 * `storeBackupCodes: "encrypted"`). Formbricks stored bare 10-char hex but DISPLAYED (so users saved)
 * the hyphenated `XXXXX-XXXXX` form (`display-backup-codes.tsx` formatBackupCode), and BA's
 * verify-backup-code does an EXACT match with no hyphen-stripping. So we store the displayed form — the
 * string the user will actually enter.
 *
 * The legacy login CONSUMED a used backup code by nulling its slot in place (`backupCodes[i] = null`),
 * so a real user who ever used one has `null` entries in the stored array. We drop those — a consumed
 * code is spent, and BA's model is that the stored array is just the still-valid codes. Without this
 * filter the re-encode throws on `null.slice(...)`, which the sign-in heal swallows → no `TwoFactor`
 * row → "TOTP not enabled" (ENG-1824).
 */
export const reencodeTwoFactorBackupCodes = async (
  encryptedFormbricksBackupCodes: string,
  secretConfig: string | SecretConfig
): Promise<string> => {
  let storedCodes: unknown;
  try {
    storedCodes = JSON.parse(symmetricDecrypt(encryptedFormbricksBackupCodes, ENCRYPTION_KEY));
  } catch (error) {
    // A decrypt failure stays itself; plaintext that isn't JSON is the wrong shape.
    if (error instanceof SyntaxError) throw new LegacyTwoFactorShapeError("backupCodes");
    throw error;
  }
  if (!Array.isArray(storedCodes)) throw new LegacyTwoFactorShapeError("backupCodes");
  const displayedCodes: string[] = [];
  for (const code of storedCodes as unknown[]) {
    if (code === null) continue;
    if (typeof code !== "string" || !LEGACY_BACKUP_CODE_PATTERN.test(code)) {
      throw new LegacyTwoFactorShapeError("backupCodes");
    }
    displayedCodes.push(`${code.slice(0, 5)}-${code.slice(5, 10)}`);
  }
  return symmetricEncrypt({ key: secretConfig, data: JSON.stringify(displayedCodes) });
};

/**
 * Build a Better Auth `TwoFactor`-row payload (`{ secret, backupCodes }`) from a user's legacy
 * `User.twoFactorSecret` / `User.backupCodes` (both `ENCRYPTION_KEY`-encrypted). Shared by the one-shot
 * cutover batch below and the live enable / sign-in bridge (ENG-1824). A user with a secret but no
 * stored backup codes gets an empty (encrypted) code list.
 */
export const buildReencodedTwoFactorData = async (
  encryptedFormbricksSecret: string,
  encryptedFormbricksBackupCodes: string | null,
  secretConfig: string | SecretConfig
): Promise<{ secret: string; backupCodes: string }> => ({
  secret: await reencodeTwoFactorSecret(encryptedFormbricksSecret, secretConfig),
  backupCodes:
    encryptedFormbricksBackupCodes !== null
      ? await reencodeTwoFactorBackupCodes(encryptedFormbricksBackupCodes, secretConfig)
      : await symmetricEncrypt({ key: secretConfig, data: "[]" }),
});

interface TwoFactorUserRow {
  id: string;
  twoFactorSecret: string;
  backupCodes: string | null;
}

/**
 * Batch re-encode for the cutover deploy: create a Better Auth TwoFactor row for every legacy 2FA user
 * (those with a `User.twoFactorSecret`). Idempotent — skips users who already have a TwoFactor row. Run
 * from a cutover script that supplies `secretConfig = (await auth.$context).secretConfig`. A user with a
 * secret but no stored backup codes gets an empty (encrypted) code list.
 */
export const reencodeAllTwoFactorSecrets = async (
  secretConfig: string | SecretConfig
): Promise<{ scanned: number; migrated: number; skipped: number }> => {
  const stats = { scanned: 0, migrated: 0, skipped: 0 };
  const BATCH_SIZE = 500;

  // Keyset pagination via raw SQL (avoids Prisma's relation-select inference quirk). Idempotency is a
  // per-user findUnique on TwoFactor.userId (now `@@unique`) — safe for this one-shot, single-process
  // cutover migration (NOT concurrency-safe; don't run alongside live BA enrollment).
  const fetchBatch = (afterUserId: string | null): Promise<TwoFactorUserRow[]> =>
    afterUserId
      ? prisma.$queryRaw<TwoFactorUserRow[]>`
          SELECT "id", "twoFactorSecret", "backupCodes" FROM "User"
          WHERE "twoFactorSecret" IS NOT NULL AND "id" > ${afterUserId}
          ORDER BY "id" ASC LIMIT ${BATCH_SIZE}`
      : prisma.$queryRaw<TwoFactorUserRow[]>`
          SELECT "id", "twoFactorSecret", "backupCodes" FROM "User"
          WHERE "twoFactorSecret" IS NOT NULL
          ORDER BY "id" ASC LIMIT ${BATCH_SIZE}`;

  let lastUserId: string | null = null;
  for (;;) {
    const users = await fetchBatch(lastUserId);
    if (users.length === 0) break;
    stats.scanned += users.length;

    for (const user of users) {
      const existing = await prisma.twoFactor.findUnique({
        where: { userId: user.id },
        select: { id: true },
      });
      if (existing) {
        stats.skipped += 1; // already migrated (idempotent re-run)
        continue;
      }
      await prisma.twoFactor.create({
        data: {
          userId: user.id,
          ...(await buildReencodedTwoFactorData(user.twoFactorSecret, user.backupCodes, secretConfig)),
        },
      });
      stats.migrated += 1;
    }
    const lastUser = users.at(-1);
    if (!lastUser) break; // unreachable (users is non-empty here) — keeps the keyset cursor type-safe
    lastUserId = lastUser.id;
  }

  return stats;
};
