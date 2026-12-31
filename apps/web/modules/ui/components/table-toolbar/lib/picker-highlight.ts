import type { TFilterOption } from "./types";

/** The typed-text item of the value picker: its cmdk value, whether it leads the list, whether it is offered. */
export type TTypedItem = Readonly<{ item: string; leads: boolean; offered: boolean }>;

/** The cmdk item value of a listed option. */
export const optionItemValue = (value: string) => `option:${value}`;

/**
 * The picker's rows and the options a keystroke may highlight. A multi-select lists first every value ticked
 * earlier that the search did not return, so each can still be unticked; those are never highlighted, or
 * Enter would untick one. The highlight takes the search's own results that can be picked, and none while
 * the list still holds an earlier search's results (`fresh` false), which may not match what was typed.
 * `exact` is the candidate the typed `needle` names: by its value, else by the label shown for it, the same
 * case first, then any case (the search ignores case too).
 */
export const pickerRows = ({
  listed,
  selected,
  multiple,
  labelOf,
  isUnavailable,
  fresh,
  needle,
}: Readonly<{
  listed: readonly TFilterOption[];
  selected: readonly string[];
  multiple: boolean;
  labelOf: (value: string) => string;
  isUnavailable: (value: string) => boolean;
  fresh: boolean;
  needle: string;
}>): { shown: TFilterOption[]; candidates: string[]; exact: string | undefined } => {
  const tickedUnlisted = multiple
    ? selected
        .filter((value) => !listed.some((option) => option.value === value))
        .map((value) => ({ value, label: labelOf(value) }))
    : [];
  const pickable = fresh ? listed.filter((option) => !isUnavailable(option.value)) : [];
  const folded = needle.toLowerCase();
  const named =
    needle === ""
      ? undefined
      : (pickable.find((option) => option.value === needle) ??
        pickable.find((option) => option.label === needle) ??
        pickable.find((option) => option.value.toLowerCase() === folded) ??
        pickable.find((option) => option.label.toLowerCase() === folded));
  return {
    shown: [...tickedUnlisted, ...listed],
    candidates: pickable.map((option) => optionItemValue(option.value)),
    exact: named && optionItemValue(named.value),
  };
};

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
 * The picker's rows that can be highlighted, as cmdk item values: the typed item when offered, then every
 * shown option that can be picked (ticked values the search did not return included). None while loading.
 */
export const highlightableItems = ({
  loading,
  typed,
  shown,
  isUnavailable,
}: Readonly<{
  loading: boolean;
  typed: string | undefined;
  shown: readonly TFilterOption[];
  isUnavailable: (value: string) => boolean;
}>): string[] => {
  if (loading) return [];
  const options = shown
    .filter((option) => !isUnavailable(option.value))
    .map((option) => optionItemValue(option.value));
  return typed === undefined ? options : [typed, ...options];
};

/**
 * The value picker's highlighted item, as a cmdk item value. After a keystroke the highlight moves to the
 * typed item where typed text `leads` the list (a partial-match rule) and is offered, so Enter takes what was
 * typed (no listed value equals it, and the rule compares case); else to the listed option the typed text
 * names (`exact`), so Enter never swaps it for a longer value sorted first; else to the first listed option,
 * else to the typed item; cmdk keeps the old one otherwise, so Enter would take a value from before the
 * search, or nothing. The arrow keys and the pointer win until the next keystroke, while the row they
 * moved to is still `rendered` (a row that can be highlighted, ticked-but-unlisted ones included).
 */
export const highlightedItem = ({
  moved,
  needle,
  typed,
  exact,
  options,
  rendered,
}: Readonly<{
  moved: TMovedHighlight;
  needle: string;
  typed: TTypedItem;
  /** The listed option the typed text names, from `pickerRows`. */
  exact?: string;
  options: readonly string[];
  rendered: readonly string[];
}>): string => {
  if (moved.needle === needle && rendered.includes(moved.value)) return moved.value;
  if (typed.leads && typed.offered) return typed.item;
  if (exact !== undefined) return exact;
  return options[0] ?? (typed.offered ? typed.item : "");
};

/**
 * Tells the user's own highlight moves from cmdk's. A controlled cmdk reports every change through
 * `onValueChange`, its automatic pick of the first row included, so a key or the pointer opens the gate just
 * before cmdk handles it, and only the change it lets through counts as a move. It closes after one change.
 * A key opens it with `open`, which also closes it once the task's microtasks run, when the key moved
 * nothing. The pointer uses `hold` and `release`: React runs capture and bubble handlers from separate
 * native listeners, with a microtask checkpoint between them, so a queued close would shut the gate before
 * cmdk's row handler reports the hover.
 */
export const createMoveGate = () => {
  let open = false;
  return {
    open: () => {
      open = true;
      queueMicrotask(() => {
        open = false;
      });
    },
    hold: () => {
      open = true;
    },
    release: () => {
      open = false;
    },
    take: () => {
      const wasOpen = open;
      open = false;
      return wasOpen;
    },
  };
};

/** The keys cmdk moves its highlight with: the arrows, Home and End, and Ctrl+N/J/P/K. */
export const movesHighlight = (key: string, ctrlKey: boolean) =>
  ["ArrowDown", "ArrowUp", "Home", "End"].includes(key) || (ctrlKey && ["n", "j", "p", "k"].includes(key));

/**
 * Whether Enter in the search box takes the typed text: an offered typed value with nothing else listed,
 * or, where typed text leads (a partial-match rule), typed text the property can take (`typedAccepted`: not
 * an enum, a number where one is due, not greyed as unavailable) while nothing is highlighted, as while the
 * list still holds an earlier search's results.
 */
export const enterTakesTyped = ({
  typedIsNew,
  typedLeads,
  typedAccepted,
  needle,
  highlighted,
  shownCount,
}: Readonly<{
  typedIsNew: boolean;
  typedLeads: boolean;
  typedAccepted: boolean;
  needle: string;
  highlighted: string;
  shownCount: number;
}>): boolean =>
  (typedIsNew && shownCount === 0) || (typedLeads && typedAccepted && needle !== "" && highlighted === "");
