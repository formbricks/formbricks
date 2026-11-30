import { randomBytes } from "node:crypto";

const BACKUP_CODE_COUNT = 10;
const BACKUP_CODE_BYTES = 8;

/** Lengths of a backup code without its hyphens, and where the hyphens go back in. */
const GROUPS_BY_LENGTH: ReadonlyMap<number, readonly number[]> = new Map([
  // Codes from before 6.3: `xxxxx-xxxxx`, 40 bits.
  [10, [5, 5]],
  // Codes from 6.3 on: `xxxx-xxxx-xxxx-xxxx`, 64 bits.
  [16, [4, 4, 4, 4]],
]);

/**
 * A backup code as the user typed it, in the form it is stored in: trimmed, spaces and hyphens dropped,
 * lowercased when it is hex, then hyphenated again for its length. Better Auth compares backup codes exactly, so without
 * this `ABCDE-12345`, `abcde12345` and ` abcde-12345 ` fail although they are the same code.
 *
 * Every stored code is lowercase hex: codes from before 6.3 come from `two-factor-auth.ts`
 * (`randomBytes().toString("hex")`, hyphenated by `reencode-two-factor.ts`), and Better Auth generates new
 * ones with `generateBackupCodes` below. A code that isn't hex keeps its case: Better Auth's own mixed-case
 * default could only have been written by its raw `/two-factor/enable` on releases that left it open, and
 * lowercasing it would make it unusable. (Such a code that happens to be all hex with an uppercase A–F is
 * still lowercased; at about (22/62)^10 per code that is accepted.)
 *
 * Any other length comes back as typed: it can't be a code, so Better Auth fails it and counts it toward
 * the attempt budget and the lockout like any other wrong code.
 */
export const normalizeBackupCodeInput = (input: string): string => {
  const stripped = input.trim().replaceAll(/[\s-]/g, "");
  const compact = /^[0-9a-f]+$/i.test(stripped) ? stripped.toLowerCase() : stripped;
  const groups = GROUPS_BY_LENGTH.get(compact.length);
  if (!groups) return input;

  const parts: string[] = [];
  let offset = 0;
  for (const size of groups) {
    parts.push(compact.slice(offset, offset + size));
    offset += size;
  }
  return parts.join("-");
};

const hyphenate = (hex: string): string => hex.match(/.{4}/g)?.join("-") ?? hex;

/**
 * Better Auth's `backupCodeOptions.customBackupCodesGenerate`: 10 codes of 16 lowercase hex characters
 * (64 bits, as NIST SP 800-63B-4 §4.2.1.1 asks), stored and shown as `xxxx-xxxx-xxxx-xxxx`. Lowercase hex
 * keeps `normalizeBackupCodeInput` exact for every stored code.
 */
export const generateBackupCodes = (): string[] =>
  Array.from({ length: BACKUP_CODE_COUNT }, () => hyphenate(randomBytes(BACKUP_CODE_BYTES).toString("hex")));
