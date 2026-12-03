import { createId } from "@paralleldrive/cuid2";
import { logger } from "@formbricks/logger";
import type {
  AutocommitDataMigrationContext,
  AutocommitDataMigrationScript,
} from "../../src/scripts/migration-runner";
import {
  decodeBase32,
  decryptLegacyValue,
  encryptForBetterAuth,
  isUsableLegacyKey,
  resolveBetterAuthSecret,
} from "./crypto";

/**
 * ENG-1825 (ADR 0066): carries legacy 2FA setups into Better Auth's `TwoFactor` table, so a user who set
 * up an authenticator before Better Auth keeps it and their unused backup codes, with no re-enrollment.
 *
 * **Scope.** Users with `twoFactorEnabled`, a `twoFactorSecret` and no `TwoFactor` row (they set 2FA up on
 * 5.1 or earlier and haven't signed in with a password since, or the sign-in heal failed). Abandoned setups
 * (2FA off), accounts with no secret, and every existing `TwoFactor` row are left alone.
 *
 * **Insert-only.** It never updates a row: an existing row's backup codes may already have been used at
 * sign-in, and the legacy array still lists them, so rebuilding a row from it would bring used codes back.
 * Each insert is also conditional on the user still holding the legacy values it read, so a setup that
 * changes under it (a 6.2 pod during a rolling upgrade, an SSO recovery) is skipped rather than overwritten.
 * The insert takes a share lock on the user row, so it waits for an uncommitted change to that row and
 * re-checks it, instead of copying a setup another transaction is turning off.
 *
 * **Format.** The latin1 re-encode of `apps/web/modules/auth/lib/cutover/reencode-two-factor.ts`, which
 * every existing row uses and every Better Auth version on every release line reads. Backup codes drop
 * consumed (null) slots and gain the hyphen users saved them with (`xxxxx-xxxxx`).
 *
 * **Unreadable rows are skipped and reported, never aborting the run.** A row is unreadable when it won't
 * decrypt or its plaintext isn't the shape the legacy code wrote. It is logged by user id, never by value.
 * The run ends with one summary line; when every candidate was unreadable it is logged at `error`, because
 * that almost always means `ENCRYPTION_KEY` isn't the key the setups were written with. Once the right key is
 * back, a skipped row is healed when its user next signs in (the sign-in heal, and from ENG-1825's verify
 * hooks the insert-only fallback), or by the 6.4 copy. A missing key, or one that doesn't read as 32 bytes the
 * way `apps/web/lib/crypto.ts` reads it, is a configuration error, not an unreadable row: the run refuses to
 * start with it, before anything is written, and retries next boot.
 *
 * **Autocommit.** Rows commit one by one under the runner's advisory lock, and a re-run starts from the
 * top and finds only the rows still missing, so an interrupted run is safe to resume.
 */
const BATCH_SIZE = 100;

/** otplib's base32 encoding of a 20-byte secret: 32 characters, no padding. */
const LEGACY_SECRET_PATTERN = /^[A-Z2-7]{32}$/;
const LEGACY_SECRET_BYTES = 20;
/** `crypto.randomBytes(5).toString("hex")`, as the legacy enrollment generated each backup code. */
const LEGACY_BACKUP_CODE_PATTERN = /^[0-9a-f]{10}$/;

type TPrismaHandle = AutocommitDataMigrationContext["prisma"];

interface TCandidateRow {
  id: string;
  twoFactorSecret: string;
  backupCodes: string | null;
}

export interface TLegacyTwoFactorKeys {
  encryptionKey: string | undefined;
  betterAuthSecret: string | undefined;
}

type TReadableKeys = { encryptionKey: string; betterAuthSecret: string };
/** A `TwoFactor` row's encrypted columns, as Better Auth stores them. */
type TTwoFactorValues = { secret: string; backupCodes: string };

export interface TLegacyTwoFactorCopyStats {
  candidates: number;
  copied: number;
  /** A `TwoFactor` row appeared, or the legacy setup changed, between the read and the insert. */
  skipped: number;
  unreadable: number;
}

const UNREADABLE_REASONS = ["decrypt", "secret_shape", "backup_codes_shape"] as const;
export type TUnreadableReason = (typeof UNREADABLE_REASONS)[number];

class UnreadableSetupError extends Error {
  constructor(readonly reason: TUnreadableReason) {
    super(reason);
  }
}

const decrypt = (payload: string, encryptionKey: string): string => {
  try {
    return decryptLegacyValue(payload, encryptionKey);
  } catch {
    throw new UnreadableSetupError("decrypt");
  }
};

/** The 20 key bytes the authenticator app holds, as the latin1 string Better Auth stores. */
const readLegacySecret = (encryptedSecret: string, encryptionKey: string): string => {
  const secret = decrypt(encryptedSecret, encryptionKey);
  if (!LEGACY_SECRET_PATTERN.test(secret)) throw new UnreadableSetupError("secret_shape");

  const bytes = decodeBase32(secret);
  // Every byte must be <= 0x7F: Better Auth HMACs the UTF-8 bytes of the stored string, which equal the
  // latin1 bytes only in that range. otplib and `generateTotpSecret` both clear the high bit.
  if (bytes.length !== LEGACY_SECRET_BYTES || bytes.some((byte) => byte > 0x7f)) {
    throw new UnreadableSetupError("secret_shape");
  }
  return Buffer.from(bytes).toString("latin1");
};

/** The unused backup codes, hyphenated as the legacy settings page displayed them. */
const readLegacyBackupCodes = (encryptedCodes: string | null, encryptionKey: string): string[] => {
  if (encryptedCodes === null) return [];

  let codes: unknown;
  try {
    codes = JSON.parse(decrypt(encryptedCodes, encryptionKey));
  } catch (error) {
    if (error instanceof UnreadableSetupError) throw error;
    throw new UnreadableSetupError("backup_codes_shape");
  }
  if (!Array.isArray(codes)) throw new UnreadableSetupError("backup_codes_shape");

  const unused: string[] = [];
  for (const code of codes as unknown[]) {
    // A null slot is a code the NextAuth-era sign-in consumed.
    if (code === null) continue;
    if (typeof code !== "string" || !LEGACY_BACKUP_CODE_PATTERN.test(code)) {
      throw new UnreadableSetupError("backup_codes_shape");
    }
    unused.push(`${code.slice(0, 5)}-${code.slice(5)}`);
  }
  return unused;
};

/**
 * The `TwoFactor` values for one legacy setup, encrypted for Better Auth. Throws `UnreadableSetupError`
 * when the setup can't be read; nothing about the values is ever put in the error.
 */
export const buildTwoFactorValues = (
  row: Pick<TCandidateRow, "twoFactorSecret" | "backupCodes">,
  keys: TReadableKeys
): TTwoFactorValues => {
  const secret = readLegacySecret(row.twoFactorSecret, keys.encryptionKey);
  const backupCodes = readLegacyBackupCodes(row.backupCodes, keys.encryptionKey);
  return {
    secret: encryptForBetterAuth(secret, keys.betterAuthSecret),
    backupCodes: encryptForBetterAuth(JSON.stringify(backupCodes), keys.betterAuthSecret),
  };
};

export const getUnreadableReason = (error: unknown): TUnreadableReason | null =>
  error instanceof UnreadableSetupError ? error.reason : null;

const fetchCandidates = (prisma: TPrismaHandle, cursor: string): Promise<TCandidateRow[]> =>
  prisma.$queryRawUnsafe<TCandidateRow[]>(
    `SELECT u."id", u."twoFactorSecret", u."backupCodes" FROM "User" u
     WHERE u."id" > $1
       AND u."twoFactorEnabled" = true
       AND u."twoFactorSecret" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "TwoFactor" t WHERE t."userId" = u."id")
     ORDER BY u."id" LIMIT $2`,
    cursor,
    BATCH_SIZE
  );

/**
 * Inserts the row only while the user still has 2FA on with the legacy values it was built from, and has
 * no `TwoFactor` row. True when it was written.
 *
 * `FOR SHARE` makes the statement wait for a transaction that is changing the user row and re-check the
 * conditions against the committed version. Without it, READ COMMITTED reads the old version and the
 * foreign-key check's `FOR KEY SHARE` doesn't conflict with an update to non-key columns, so a row could be
 * inserted for a user whose 2FA an open transaction is turning off.
 */
const insertTwoFactor = async (
  prisma: TPrismaHandle,
  row: TCandidateRow,
  values: TTwoFactorValues
): Promise<boolean> => {
  const written = await prisma.$executeRawUnsafe(
    `INSERT INTO "TwoFactor" ("id", "secret", "backupCodes", "userId", "verified")
     SELECT $1, $2, $3, u."id", true FROM "User" u
     WHERE u."id" = $4
       AND u."twoFactorEnabled" = true
       AND u."twoFactorSecret" = $5
       AND u."backupCodes" IS NOT DISTINCT FROM $6
     FOR SHARE
     ON CONFLICT ("userId") DO NOTHING`,
    createId(),
    values.secret,
    values.backupCodes,
    row.id,
    row.twoFactorSecret,
    row.backupCodes
  );
  return Number(written) === 1;
};

type TRowOutcome = "copied" | "skipped" | "unreadable";

/** Both keys, or the problem that stops the run. The message names the variable, never its value. */
const checkKeys = (keys: TLegacyTwoFactorKeys): { keys: TReadableKeys } | { problem: string } => {
  const { encryptionKey, betterAuthSecret } = keys;
  if (!encryptionKey) {
    return { problem: "ENCRYPTION_KEY is not set, so the legacy two-factor setups cannot be read" };
  }
  if (!isUsableLegacyKey(encryptionKey)) {
    return {
      problem:
        "ENCRYPTION_KEY must read as a 32-byte key (32 characters, or 64 hex characters) to read the legacy two-factor setups",
    };
  }
  if (!betterAuthSecret) {
    return {
      problem:
        "BETTER_AUTH_SECRET (or NEXTAUTH_SECRET) is not set, so the legacy two-factor setups cannot be copied",
    };
  }
  return { keys: { encryptionKey, betterAuthSecret } };
};

/**
 * Both keys, or a thrown error naming the problem. Called only once there are setups to copy. The problem is
 * logged first, because the runner logs a failed migration's stack without its message.
 */
const requireKeys = (keys: TLegacyTwoFactorKeys): TReadableKeys => {
  const checked = checkKeys(keys);
  if ("problem" in checked) {
    logger.error(checked.problem);
    throw new Error(checked.problem);
  }
  return checked.keys;
};

const copyRow = async (
  prisma: TPrismaHandle,
  row: TCandidateRow,
  keys: TReadableKeys
): Promise<{ outcome: TRowOutcome; reason?: TUnreadableReason }> => {
  let values: TTwoFactorValues;
  try {
    values = buildTwoFactorValues(row, keys);
  } catch (error) {
    const reason = getUnreadableReason(error);
    if (!reason) throw error;
    logger.warn({ userId: row.id, reason }, "Skipped an unreadable legacy two-factor setup");
    return { outcome: "unreadable", reason };
  }
  return { outcome: (await insertTwoFactor(prisma, row, values)) ? "copied" : "skipped" };
};

/**
 * One summary line. Unreadable rows are counted per reason. Any `decrypt` failure in a run where nothing
 * could be read points at the key: a wrong key usually fails to decrypt, and on a legacy CBC value (no
 * integrity check) it can instead yield garbage that fails the shape check.
 */
const logSummary = (stats: TLegacyTwoFactorCopyStats, reasons: Map<TUnreadableReason, number>): void => {
  // A fixed order, so the line reads the same on every run and can be grepped or alerted on.
  const byReason = UNREADABLE_REASONS.filter((reason) => reasons.has(reason))
    .map((reason) => `${reason}: ${(reasons.get(reason) ?? 0).toString()}`)
    .join(", ");
  const reasonSuffix = byReason ? ` (${byReason})` : "";
  const summary = `Legacy two-factor copy complete: ${stats.copied.toString()} copied, ${stats.skipped.toString()} skipped, ${stats.unreadable.toString()} unreadable${reasonSuffix}`;

  if (stats.unreadable === 0) {
    logger.info(summary);
  } else if (stats.unreadable === stats.candidates) {
    logger.error(
      reasons.has("decrypt")
        ? `${summary}. No legacy two-factor setup could be read: ENCRYPTION_KEY is probably not the key they were written with.`
        : `${summary}. No legacy two-factor setup could be read.`
    );
  } else {
    logger.warn(summary);
  }
};

/**
 * Copies every legacy setup in scope. Walks `User` by keyset on `id`, so an unreadable row (which stays a
 * candidate) is passed over rather than read again within the run.
 */
export const copyLegacyTwoFactor = async (
  prisma: TPrismaHandle,
  keys: TLegacyTwoFactorKeys,
  signal?: AbortSignal
): Promise<TLegacyTwoFactorCopyStats> => {
  const stats: TLegacyTwoFactorCopyStats = { candidates: 0, copied: 0, skipped: 0, unreadable: 0 };
  let readableKeys: TReadableKeys | null = null;
  const reasons = new Map<TUnreadableReason, number>();
  let cursor = "";

  for (;;) {
    signal?.throwIfAborted();
    const rows = await fetchCandidates(prisma, cursor);
    if (rows.length === 0) break;
    // There are setups to copy: refuse to go on without the keys, loudly, before anything is written.
    readableKeys ??= requireKeys(keys);
    cursor = rows[rows.length - 1].id;
    stats.candidates += rows.length;

    for (const row of rows) {
      const { outcome, reason } = await copyRow(prisma, row, readableKeys);
      stats[outcome] += 1;
      if (reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
  }

  logSummary(stats, reasons);
  return stats;
};

export const copyLegacyTwoFactorMigration: AutocommitDataMigrationScript = {
  type: "data",
  id: "t89xktxeyh1ox7dhp2yekjdi",
  name: "20261130130000_copy_legacy_two_factor",
  transactional: false,
  // The migration runs in the app image, whose environment carries the same keys as the pods.
  run: async ({ prisma, signal }) => {
    await copyLegacyTwoFactor(
      prisma,
      {
        encryptionKey: process.env.ENCRYPTION_KEY,
        betterAuthSecret: resolveBetterAuthSecret(process.env),
      },
      signal
    );
  },
};
