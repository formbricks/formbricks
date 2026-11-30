/** Lengths of a backup code without its hyphens, and where the hyphens go back in. */
const GROUPS_BY_LENGTH: ReadonlyMap<number, readonly number[]> = new Map([
  // Codes from before 6.3: `xxxxx-xxxxx`, 40 bits.
  [10, [5, 5]],
  // Codes from 6.3 on: `xxxx-xxxx-xxxx-xxxx`, 64 bits.
  [16, [4, 4, 4, 4]],
]);

/**
 * A backup code as the user typed it, in the form it is stored in: trimmed, spaces and hyphens dropped,
 * lowercased, then hyphenated again for its length. Better Auth compares backup codes exactly, so without
 * this `ABCDE-12345`, `abcde12345` and ` abcde-12345 ` fail although they are the same code.
 *
 * Every stored code is lowercase hex (`two-factor-auth.ts` generates them with `randomBytes().toString("hex")`
 * and `reencode-two-factor.ts` hyphenates them), so lowercasing never breaks a valid code.
 *
 * Any other length comes back as typed: it can't be a code, so Better Auth fails it and counts it toward
 * the attempt budget and the lockout like any other wrong code.
 */
export const normalizeBackupCodeInput = (input: string): string => {
  const compact = input.trim().replaceAll(/[\s-]/g, "").toLowerCase();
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
