/** A new backup code: 16 hex characters, shown as `xxxx-xxxx-xxxx-xxxx`. */
const NEW_CODE_LENGTH = 16;
/** An old backup code (before 6.3): 10 hex characters, shown as `xxxxx-xxxxx`. */
const OLD_CODE_LENGTH = 10;
const OLD_CODE_HYPHEN = /^[0-9a-f]{5}-/;

/**
 * Formats what the user types into a backup-code field: lowercase hex only, grouped in fours as a new code
 * (`xxxx-xxxx-xxxx-xxxx`). A user who types a hyphen after five characters has an old `xxxxx-xxxxx` code,
 * so their grouping is kept. Display only: the server cleans the code up again before checking it.
 */
export const formatBackupCodeInput = (raw: string): string => {
  const lower = raw.toLowerCase();
  if (OLD_CODE_HYPHEN.test(lower)) {
    const hex = lower.replaceAll(/[^0-9a-f]/g, "").slice(0, OLD_CODE_LENGTH);
    return hex.length > 5 ? `${hex.slice(0, 5)}-${hex.slice(5)}` : `${hex}-`;
  }
  const hex = lower.replaceAll(/[^0-9a-f]/g, "").slice(0, NEW_CODE_LENGTH);
  return hex.match(/.{1,4}/g)?.join("-") ?? "";
};
