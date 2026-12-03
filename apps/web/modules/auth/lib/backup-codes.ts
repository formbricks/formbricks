import { randomBytes } from "node:crypto";
import {
  NEW_BACKUP_CODE_GROUPS,
  OLD_BACKUP_CODE_GROUPS,
  backupCodeLength,
  hyphenateBackupCode,
} from "./backup-code-shape";

const BACKUP_CODE_COUNT = 10;
const BACKUP_CODE_BYTES = 8;

/** The stored shape of a backup code, by its length without hyphens. */
const GROUPS_BY_LENGTH: ReadonlyMap<number, readonly number[]> = new Map(
  [OLD_BACKUP_CODE_GROUPS, NEW_BACKUP_CODE_GROUPS].map((groups) => [backupCodeLength(groups), groups])
);

/** Hyphenated for its length, or `input` itself when no stored code has that length. */
const toStoredShape = (input: string, compact: string): string => {
  const groups = GROUPS_BY_LENGTH.get(compact.length);
  return groups ? hyphenateBackupCode(compact, groups) : input;
};

const compactOf = (input: string): string => input.trim().replaceAll(/[\s-]/g, "");

/**
 * A backup code as the user typed it, in the form it is stored in: trimmed, spaces and hyphens dropped,
 * lowercased when it is hex, then hyphenated again for its length. Better Auth compares backup codes
 * exactly, so without this `ABCDE-12345`, `abcde12345` and ` abcde-12345 ` fail although they are the
 * same code.
 *
 * Every code Formbricks stores is lowercase hex: codes from before 6.3 were generated with
 * `randomBytes().toString("hex")` and hyphenated when copied into Better Auth's row, and Better Auth generates new
 * ones with `generateBackupCodes` below. A code that isn't hex keeps its case: Better Auth's own mixed-case
 * default could only have been written by its raw `/two-factor/enable` on releases that left it open, and
 * lowercasing it would make it unusable. Such a code that happens to be all hex with an uppercase A–F is
 * lowercased here too; the verify hook checks it as typed first (`backupCodeAsTyped`).
 *
 * Any other length comes back as typed: it can't be a code, so Better Auth fails it and counts it toward
 * the attempt budget and the lockout like any other wrong code.
 */
export const normalizeBackupCodeInput = (input: string): string => {
  const compact = compactOf(input);
  return toStoredShape(input, /^[0-9a-f]+$/i.test(compact) ? compact.toLowerCase() : compact);
};

/** `normalizeBackupCodeInput` without the lowercasing: the form a mixed-case default code is stored in. */
export const backupCodeAsTyped = (input: string): string => toStoredShape(input, compactOf(input));

/**
 * Better Auth's `backupCodeOptions.customBackupCodesGenerate`: 10 codes of 16 lowercase hex characters
 * (64 bits, as NIST SP 800-63B-4 §4.2.1.1 asks), stored and shown as `xxxx-xxxx-xxxx-xxxx`. Lowercase hex
 * keeps `normalizeBackupCodeInput` exact for every stored code.
 */
export const generateBackupCodes = (): string[] =>
  Array.from({ length: BACKUP_CODE_COUNT }, () =>
    hyphenateBackupCode(randomBytes(BACKUP_CODE_BYTES).toString("hex"), NEW_BACKUP_CODE_GROUPS)
  );
