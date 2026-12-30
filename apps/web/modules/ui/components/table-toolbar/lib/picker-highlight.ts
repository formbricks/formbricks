/** The typed-text item of the value picker: its cmdk value, whether it leads the list, whether it is offered. */
export type TTypedItem = Readonly<{ item: string; leads: boolean; offered: boolean }>;

/** Where the arrow keys or the pointer last moved the highlight, and the search it was moved under. */
export type TMovedHighlight = Readonly<{ value: string; needle: string }>;

/**
 * The value picker's highlighted item, as a cmdk item value. After a keystroke the highlight moves to the
 * typed item where typed text `leads` the list (a partial-match rule), else to the first listed option,
 * else to the typed item; cmdk keeps the old one otherwise, so Enter would take a value from before the
 * search, or nothing. The arrow keys and the pointer win until the next keystroke.
 */
export const highlightedItem = ({
  moved,
  needle,
  typed,
  options,
}: Readonly<{
  moved: TMovedHighlight;
  needle: string;
  typed: TTypedItem;
  options: readonly string[];
}>): string => {
  if (moved.needle === needle) return moved.value;
  if (typed.leads && typed.offered) return typed.item;
  return options[0] ?? (typed.offered ? typed.item : "");
};
