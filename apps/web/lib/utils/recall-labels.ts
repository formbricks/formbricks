type TRecallPart = { value: string; itemIndex?: number };

/**
 * Match each chip once, longest label first. In French, deleting @Source must leave @Source UTM
 * intact. Keep the original item index so saving, highlighting and removal agree on which chip
 * survived, even when several chips have the same label.
 */
export const splitRecallLabels = (text: string, labels: readonly string[]): TRecallPart[] => {
  const pending = labels
    .map((label, itemIndex) => ({ value: `@${label}`, itemIndex }))
    .sort((a, b) => b.value.length - a.value.length);
  const parts: TRecallPart[] = [];
  let cursor = 0;
  let start = text.indexOf("@");
  while (start !== -1 && pending.length > 0) {
    const match = pending.findIndex(({ value }) => text.startsWith(value, start));
    if (match === -1) {
      start = text.indexOf("@", start + 1);
      continue;
    }
    if (cursor < start) parts.push({ value: text.slice(cursor, start) });
    const [chip] = pending.splice(match, 1);
    parts.push(chip);
    cursor = start + chip.value.length;
    start = text.indexOf("@", cursor);
  }
  if (cursor < text.length) parts.push({ value: text.slice(cursor) });
  return parts;
};
