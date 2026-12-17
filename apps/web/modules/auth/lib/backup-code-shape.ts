/**
 * The two backup-code shapes, as the groups of hex characters the hyphens separate. Shared by the server,
 * which puts a typed code back in its stored form before Better Auth compares it, and the 2FA settings
 * form, which formats the code as it is typed.
 */

/** Codes from before 6.3: `xxxxx-xxxxx`, 40 bits. */
export const OLD_BACKUP_CODE_GROUPS: readonly number[] = [5, 5];
/** Codes from 6.3 on: `xxxx-xxxx-xxxx-xxxx`, 64 bits. */
export const NEW_BACKUP_CODE_GROUPS: readonly number[] = [4, 4, 4, 4];

/** The number of hex characters in a code of this shape. */
export const backupCodeLength = (groups: readonly number[]): number =>
  groups.reduce((total, size) => total + size, 0);

/** `hex` split into `groups` and joined with hyphens. A shorter `hex` fills the groups it reaches. */
export const hyphenateBackupCode = (hex: string, groups: readonly number[]): string => {
  const parts: string[] = [];
  let offset = 0;
  for (const size of groups) {
    const part = hex.slice(offset, offset + size);
    if (!part) break;
    parts.push(part);
    offset += size;
  }
  return parts.join("-");
};
