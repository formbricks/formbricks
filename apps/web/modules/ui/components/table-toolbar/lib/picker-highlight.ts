/** The typed-text item of the value picker: its cmdk value, whether it leads the list, whether it is offered. */
export type TTypedItem = Readonly<{ item: string; leads: boolean; offered: boolean }>;

/** The cmdk item value of a listed option. */
export const optionItemValue = (value: string) => `option:${value}`;

/**
 * The options a keystroke may highlight, in list order: the search's own results that can be picked. Not
 * the values ticked earlier that a multi-select lists first (Enter would untick one), and none while the
 * list still holds an earlier search's results (`fresh` false), which may not match what was typed.
 */
export const highlightCandidates = ({
  listed,
  isUnavailable,
  fresh,
}: Readonly<{
  listed: readonly string[];
  isUnavailable: (value: string) => boolean;
  fresh: boolean;
}>): string[] => (fresh ? listed.filter((value) => !isUnavailable(value)).map(optionItemValue) : []);

/**
 * Whether the list answers the search typed: always for fixed options; for loaded ones, once the debounced
 * search has caught up and the results are its own, not the previous search's kept on screen meanwhile.
 */
export const isFreshList = ({
  loads,
  needle,
  searched,
  previousShown,
}: Readonly<{ loads: boolean; needle: string; searched: string; previousShown: boolean }>): boolean =>
  !loads || (needle === searched && !previousShown);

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
