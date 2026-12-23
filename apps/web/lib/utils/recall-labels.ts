type TChip = { value: string; itemIndex: number };
type TRecallPart = { value: string; itemIndex?: number };

// Stored order disambiguates a label followed by literal text. A Source chip followed by
// " UTM" reads exactly like a Source UTM chip, so keep their positions while both are present.
const splitInOrder = (text: string, chips: readonly TChip[]): TRecallPart[] | null => {
  const parts: TRecallPart[] = [];
  let cursor = 0;
  for (const chip of chips) {
    const { value } = chip;
    const start = text.indexOf(value, cursor);
    if (start === -1) return null;
    if (cursor < start) parts.push({ value: text.slice(cursor, start) });
    parts.push(chip);
    cursor = start + value.length;
  }
  if (cursor < text.length) parts.push({ value: text.slice(cursor) });
  return parts;
};

/**
 * If a chip is missing, match the longest labels first to identify the surviving items.
 * In French, deleting @Source must leave @Source UTM intact. Keep the original item index
 * so saving, highlighting and removal agree on which chips survived.
 */
export const splitRecallLabels = (text: string, labels: readonly string[]): TRecallPart[] => {
  const chips = labels.map((label, itemIndex) => ({ value: `@${label}`, itemIndex }));
  const ordered = splitInOrder(text, chips);
  if (ordered) return ordered;

  const pending = [...chips].sort((a, b) => b.value.length - a.value.length);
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
  // An unrelated deletion can still leave two identical-looking chips. Restore their saved
  // order when possible. If the author moved them, keep the matches in the edited text.
  const missing = new Set(pending);
  return (
    splitInOrder(
      text,
      chips.filter((chip) => !missing.has(chip))
    ) ?? parts
  );
};
