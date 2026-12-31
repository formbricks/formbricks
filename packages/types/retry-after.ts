/** Date.parse also accepts signed numbers and incomplete dates. Require a full HTTP date or delay-seconds. */
export const readRetryAfterMs = (header: string | null | undefined): number | undefined => {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value) * 1000;

  // IMF-fixdate and RFC 850 end in GMT. The older asctime form leaves the zone implicit.
  if (
    !/^[A-Z][a-z]{2,8}, \d{2}[ -][A-Z][a-z]{2}[ -]\d{2,4} \d\d:\d\d:\d\d GMT$/.test(value) &&
    !/^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4}$/.test(value)
  )
    return undefined;
  const at = Date.parse(value.endsWith("GMT") ? value : value + " GMT");
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
};
