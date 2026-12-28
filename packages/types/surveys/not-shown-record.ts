import { OPTION_LIST_KEYS } from "./earlier-labels";
import type { TResponseNotShown } from "./not-shown";
import type { TElementOptionsNotShown, TOptionListKey } from "./show-if";

/**
 * Reads the not-shown record, and the caps its input schema enforces.
 *
 * Split from `./not-shown`, which re-exports everything here, so the survey renderer can
 * import it without bundling zod (ENG-7995). Keep it zod-free.
 */

/** Ids a list may carry. The same ceiling as a survey's block order: no real survey lists more. */
export const MAX_NOT_SHOWN_IDS = 1000;
/** Elements a per-element map (`options`, `rows`, `columns`) may key. */
export const MAX_NOT_SHOWN_MAP_KEYS = 1000;
/** Characters an id may have. Element, block and option ids are far shorter. */
export const MAX_NOT_SHOWN_ID_LENGTH = 200;

/** The record's per-element maps. */
export type TNotShownRecordKey = "options" | "rows" | "columns";

/**
 * The ids one per-element map lists for an element. Own keys only (ENG-6991): an element id such as
 * `constructor` would otherwise read the inherited member, which is not an array, and crash every
 * reader. `Object.hasOwn` is past this package's ES2021 target, hence the own-property descriptor.
 */
export const getNotShownIds = (
  record: TResponseNotShown | null | undefined,
  recordKey: TNotShownRecordKey,
  elementId: string
): string[] => {
  const map = record?.[recordKey];
  if (!map) return [];
  return (Object.getOwnPropertyDescriptor(map, elementId)?.value as string[] | undefined) ?? [];
};

/**
 * How each option list of an element is named outside the element: `recordKey`, its map in the
 * not-shown record (json-shapes §8), and `noun`, one item of it, as a shown / not shown filter targets
 * it (ENG-6951) and as an error message names it. The one table every module reads these from.
 */
export const OPTION_LIST_NAMES = {
  choices: { recordKey: "options", noun: "option" },
  rows: { recordKey: "rows", noun: "row" },
  columns: { recordKey: "columns", noun: "column" },
} as const satisfies Record<TOptionListKey, { recordKey: keyof TResponseNotShown; noun: string }>;

/** One item of an option list: an option, a matrix row or a matrix column. */
export type TOptionItemNoun = (typeof OPTION_LIST_NAMES)[TOptionListKey]["noun"];

/** The option list whose items `noun` names: `choices` for an option, `rows` / `columns` for a matrix. */
export const getOptionListKeyOfNoun = (noun: TOptionItemNoun): TOptionListKey | undefined =>
  OPTION_LIST_KEYS.find((listKey) => OPTION_LIST_NAMES[listKey].noun === noun);

/** `elements` is optional: a stored block can lack it (an unvalidated draft or migrated block, ENG-2497). */
type TBlockLike = { id: string; elements?: readonly { id: string }[] };

/**
 * The elements a record says the respondent was not shown: those it lists, plus every element of the
 * blocks it lists. Only ids of `blocks`' elements come back, so a record naming anything else (a
 * hidden field, the verified email, a deleted element) never reaches the answers through it.
 *
 * `null` or `undefined` (unknown) returns an empty set, which reads as today.
 */
export const getNotShownElementIds = (
  record: TResponseNotShown | null | undefined,
  blocks: readonly TBlockLike[]
): Set<string> => {
  const notShown = new Set<string>();
  if (!record) return notShown;

  const listedBlocks = new Set(record.blocks ?? []);
  const listedElements = new Set(record.elements ?? []);
  if (listedBlocks.size === 0 && listedElements.size === 0) return notShown;

  for (const block of blocks) {
    const wholeBlock = listedBlocks.has(block.id);
    for (const element of block.elements ?? []) {
      if (wholeBlock || listedElements.has(element.id)) notShown.add(element.id);
    }
  }
  return notShown;
};

/**
 * The options, rows and columns the record says one element did not offer, keyed by option list the
 * way show-if keys them (ENG-7332). `null` or `undefined` (unknown) returns `{}`, which reads as today.
 */
export const getElementOptionsNotShownFromRecord = (
  record: TResponseNotShown | null | undefined,
  elementId: string
): TElementOptionsNotShown => {
  const notShown: TElementOptionsNotShown = {};
  if (!record) return notShown;
  for (const listKey of OPTION_LIST_KEYS) {
    const ids = getNotShownIds(record, OPTION_LIST_NAMES[listKey].recordKey, elementId);
    if (ids.length > 0) notShown[listKey] = ids;
  }
  return notShown;
};
