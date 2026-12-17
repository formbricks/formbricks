import type { TConnector } from "@formbricks/types/surveys/logic";

/**
 * The sentence layout of the conditions editor (ENG-6969 T6, its only layout since ENG-6970): a rule
 * reads "If … and … and …", a filter "Where … and …". There is no separate "When [all are true]" row:
 * the connector is picked in a small select before the second condition and repeated as text before
 * the rest.
 */

/** The word before the first condition: "If" for a rule, "Where" for a filter that finds rows. */
export type TConditionsEditorLead = "if" | "where";

/**
 * One row of the sentence: label · fields · actions. The label and actions columns have fixed widths,
 * so every row (a condition, or one of the rule's actions with the same classes) lines up. The label
 * column fits the and/or select ("and ▾"), the widest thing it holds, not only "If" and "Then".
 */
export const SENTENCE_ROW_CLASS = "grid grid-cols-[4rem_minmax(0,63rem)_3.75rem] items-start gap-x-2";

/**
 * Where the label column's text sits. `end` (the rule editor) lines "If" and "and" up with the actions'
 * "Then"; `start` (a show-if, which has no "Then") puts "If" at the editor's left edge, in a slimmer
 * column (review of ENG-6969).
 */
export type TSentenceLeadAlign = "start" | "end";

const SENTENCE_ROW_START_CLASS = "grid grid-cols-[3.75rem_minmax(0,63rem)_3.75rem] items-start gap-x-2";

export const getSentenceRowClass = (leadAlign: TSentenceLeadAlign): string =>
  leadAlign === "start" ? SENTENCE_ROW_START_CLASS : SENTENCE_ROW_CLASS;

/**
 * A row's fields: field · operator · value side by side when the editor has room (a container query
 * on the nearest `@container`), stacked in a narrow editor column. An action's target spans the
 * operator and value columns (`@xl:col-span-2`), so right edges line up. Conditions and actions share
 * this one template, so the If and Then rows align (ENG-6969 T6).
 *
 * Each column has a maximum, so a wide editor does not stretch the fields into gaps; the field picker
 * gets the most room (a long question name reads whole), the operator the least. The row's own middle
 * column stops where these end (`SENTENCE_ROW_CLASS`), which keeps the actions right after the last field.
 * The three maxima and the two gaps add up to the 63rem there.
 */
export const SENTENCE_FIELDS_CLASS =
  "grid min-w-0 grid-cols-1 gap-2 @xl:grid-cols-[minmax(0,24rem)_minmax(0,14rem)_minmax(0,24rem)]";

/** The label column: "If"/"Where", "and", "Then", or the and/or select, right-aligned on the first line. */
export const SENTENCE_LEAD_CLASS = "flex h-10 items-center justify-end text-sm font-medium text-slate-700";

const SENTENCE_LEAD_START_CLASS = "flex h-10 items-center justify-start text-sm font-medium text-slate-700";

export const getSentenceLeadClass = (leadAlign: TSentenceLeadAlign): string =>
  leadAlign === "start" ? SENTENCE_LEAD_START_CLASS : SENTENCE_LEAD_CLASS;

/** The actions column: borderless delete and ⋮, on the first line. */
export const SENTENCE_ROW_ACTIONS_CLASS = "flex h-10 items-center justify-end gap-0.5";

/** A borderless icon button in the actions column: delete, or the ⋮ menu's trigger. */
export const SENTENCE_ICON_BUTTON_CLASS = "size-7 text-slate-500 hover:text-slate-900";

/** What stands in the label column before a condition; `lead` is the editor's "If" or "Where". */
export type TSentenceLead =
  | { kind: "lead" }
  | { kind: "select" }
  | { kind: "text"; connector: TConnector }
  | { kind: "none" };

export const getSentenceLead = ({
  index,
  depth,
  connector,
  isConnectorLocked = false,
}: {
  /** The condition's position in its group. */
  index: number;
  /** 0 for the rule's own conditions, more inside a nested group. */
  depth: number;
  connector: TConnector;
  isConnectorLocked?: boolean;
}): TSentenceLead => {
  // A nested group's first condition: the connector before the group's box already joins it.
  if (index === 0) return depth === 0 ? { kind: "lead" } : { kind: "none" };
  if (index === 1 && !isConnectorLocked) return { kind: "select" };
  return { kind: "text", connector };
};

/**
 * The operator a condition starts with once its field is picked: the editor's default when the field
 * offers it, else the field's first. A show-if draft opens without a field (ENG-6969 T6), so the field
 * picked first may be a hidden field, whose operators the default (a question's) needn't be among.
 */
export const getOperatorForField = (
  options: readonly { value: string | number }[],
  preferred: string
): string =>
  options.length === 0 || options.some((option) => option.value === preferred)
    ? preferred
    : String(options[0].value);

/** The symbol each numeric comparison operator is drawn as. */
const COMPARISON_SYMBOLS: Readonly<Record<string, string>> = {
  equals: "=",
  doesNotEqual: "!=",
  isGreaterThan: ">",
  isLessThan: "<",
  isGreaterThanOrEqual: ">=",
  isLessThanOrEqual: "<=",
};

/** Only a number is ordered: a field offering one of these compares numbers. */
const ORDERING_OPERATORS = new Set([
  "isGreaterThan",
  "isLessThan",
  "isGreaterThanOrEqual",
  "isLessThanOrEqual",
]);

/**
 * A number field's comparisons ("=", "!=", ">", "<", ">=", "<=") drawn as the same pills as Set
 * value's operators, picked by operator value. Equality is a pill only next to the ordering operators:
 * on a text or choice field it reads "equals" / "does not equal".
 */
export const withComparisonPills = <T extends { value: string | number }>(
  options: readonly T[]
): (T & { symbol?: string; symbolOnly?: boolean })[] => {
  const comparesNumbers = options.some((option) => ORDERING_OPERATORS.has(String(option.value)));
  return options.map((option) => {
    const symbol = comparesNumbers ? COMPARISON_SYMBOLS[String(option.value)] : undefined;
    return symbol === undefined ? option : { ...option, symbol, symbolOnly: true };
  });
};

/**
 * The and/or select's choice, written as the group's `connector` through the editor's toggle callback.
 * Picking the connector the group already has changes nothing.
 */
export const pickConnector = (
  group: { id: string; connector: TConnector },
  picked: TConnector,
  toggleGroupConnector: (groupId: string) => void
): void => {
  if (picked !== group.connector) toggleGroupConnector(group.id);
};
