import {
  NEW_BACKUP_CODE_GROUPS,
  OLD_BACKUP_CODE_GROUPS,
  backupCodeLength,
  hyphenateBackupCode,
} from "@/modules/auth/lib/backup-code-shape";

const NEW_CODE_LENGTH = backupCodeLength(NEW_BACKUP_CODE_GROUPS);
const OLD_CODE_LENGTH = backupCodeLength(OLD_BACKUP_CODE_GROUPS);
/**
 * An old code's first group of hex characters, then a hyphen the user typed. Hyphens inside that group are
 * ignored: they are the ones this formatter put in for a new code, before the user's own hyphen showed the
 * old form.
 */
const OLD_CODE_HYPHEN = new RegExp(`^(?:[0-9a-f]-?){${OLD_BACKUP_CODE_GROUPS[0]}}-`, "i");
/** Anything but hex, hyphens and spaces: not a code this field can group. */
const NOT_HEX = /[^0-9a-f\s-]/i;

/**
 * Formats what the user types into a backup-code field: hex only, grouped in fours as a new code
 * (`xxxx-xxxx-xxxx-xxxx`). A user who types a hyphen after five characters has an old `xxxxx-xxxxx` code,
 * so their grouping is kept, until there is more hex than an old code holds: that is a new code. Display only: the server cleans the code up again before checking it.
 *
 * Case is kept, and input with any other character comes back as typed: a code Better Auth generated itself
 * (mixed case, any letter) is checked as typed (`normalizeBackupCodeInput`), so changing either would make it
 * unusable. The server lowercases hex.
 */
export const formatBackupCodeInput = (raw: string): string => {
  if (NOT_HEX.test(raw)) return raw;
  const allHex = raw.replaceAll(/[^0-9a-f]/gi, "");
  // More hex than an old code holds is a new code, wherever its hyphens were (a paste, say).
  if (OLD_CODE_HYPHEN.test(raw) && allHex.length <= OLD_CODE_LENGTH) {
    // Keep the hyphen the user typed until the second group starts.
    return allHex.length > OLD_BACKUP_CODE_GROUPS[0]
      ? hyphenateBackupCode(allHex, OLD_BACKUP_CODE_GROUPS)
      : `${allHex}-`;
  }
  return hyphenateBackupCode(allHex.slice(0, NEW_CODE_LENGTH), NEW_BACKUP_CODE_GROUPS);
};
