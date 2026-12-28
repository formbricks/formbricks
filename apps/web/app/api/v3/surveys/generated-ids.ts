import { createId as createCuid } from "@paralleldrive/cuid2";

/**
 * Server-generated ids for a v3 survey document (ENG-7264 #4).
 *
 * A caller may leave out any structural id and the server mints one; an id the caller sends is kept,
 * since a jump, a condition or a later op in the same request may point at it. Generated ids match
 * `ZId` (lowercase a–z and 0–9), which every id slot accepts.
 *
 * Two reaches, because some ids are data and some are only structure:
 *
 * - `new`: everything, for content that is new by construction — a created survey, an inserted block.
 * - `existing`: only ids nothing stored is keyed by — logic rules, condition groups, conditions,
 *   actions and validation rules. On PATCH and on a block `update`, a block, element, option, form
 *   field, matrix row or column, ending or variable without its id is far more likely a dropped id than a new item,
 *   and stored data is keyed by those ids: answers, response endings and variable values, and for
 *   blocks the not-shown record, the shown/not-shown response filters and start-at links. Minting one
 *   would silently orphan that data where the caller meant an edit, so those stay required and keep
 *   failing with the schema's message.
 */
export type TV3SurveyIdReach = "new" | "existing";

type TRecord = Record<string, unknown>;
type TCreateId = () => string;

const isRecord = (value: unknown): value is TRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const withId = (value: TRecord, createId: TCreateId): TRecord =>
  value.id === undefined ? { ...value, id: createId() } : value;

const mapRecords = (value: unknown, map: (record: TRecord) => TRecord): unknown =>
  Array.isArray(value) ? value.map((item: unknown): unknown => (isRecord(item) ? map(item) : item)) : value;

/** A condition group and everything nested in it: groups have `conditions`, single conditions do not. */
const fillConditionGroup = (group: TRecord, createId: TCreateId): TRecord => {
  const filled = withId(group, createId);
  if (!Array.isArray(filled.conditions)) return filled;
  return {
    ...filled,
    conditions: mapRecords(filled.conditions, (condition) =>
      Array.isArray(condition.conditions)
        ? fillConditionGroup(condition, createId)
        : withId(condition, createId)
    ),
  };
};

const fillShowIf = (record: TRecord, createId: TCreateId): TRecord =>
  isRecord(record.showIf) ? { ...record, showIf: fillConditionGroup(record.showIf, createId) } : record;

/** A block or start rule: `{ id, conditions, actions[] }`. */
const fillLogicRule = (rule: TRecord, createId: TCreateId): TRecord => {
  const filled = withId(rule, createId);
  return {
    ...filled,
    ...(isRecord(filled.conditions) ? { conditions: fillConditionGroup(filled.conditions, createId) } : {}),
    ...(Array.isArray(filled.actions)
      ? { actions: mapRecords(filled.actions, (action) => withId(action, createId)) }
      : {}),
  };
};

const fillValidationRuleIds = (record: TRecord, createId: TCreateId): TRecord =>
  isRecord(record.validation) && Array.isArray(record.validation.rules)
    ? {
        ...record,
        validation: {
          ...record.validation,
          rules: mapRecords(record.validation.rules, (rule) => withId(rule, createId)),
        },
      }
    : record;

const OPTION_LIST_KEYS = ["choices", "rows", "columns"] as const;

const fillElement = (element: TRecord, reach: TV3SurveyIdReach, createId: TCreateId): TRecord => {
  let filled = fillShowIf(reach === "new" ? withId(element, createId) : element, createId);

  for (const key of OPTION_LIST_KEYS) {
    if (Array.isArray(filled[key])) {
      // A matrix that sends `rowsShownIf` shows each row by the source's row of the same id, so a row
      // without an id is the caller's mistake to report, not an item to mint an id for: a minted one
      // matches nothing in the source and the error would name an id the caller never sent.
      const mintsIds = reach === "new" && !(key === "rows" && filled.rowsShownIf !== undefined);
      filled = {
        ...filled,
        [key]: mapRecords(filled[key], (option) =>
          fillShowIf(mintsIds ? withId(option, createId) : option, createId)
        ),
      };
    }
  }

  // Form fields: a field's id keys its answers, like an option's; its own rules are only structure.
  if (Array.isArray(filled.fields)) {
    filled = {
      ...filled,
      fields: mapRecords(filled.fields, (field) =>
        fillValidationRuleIds(reach === "new" ? withId(field, createId) : field, createId)
      ),
    };
  }

  return fillValidationRuleIds(filled, createId);
};

/** One block: its own id (`new` only), its elements (and their options and rules), its logic and show-if. */
export const fillMissingBlockIds = (
  block: TRecord,
  reach: TV3SurveyIdReach,
  createId: TCreateId = createCuid
): TRecord => {
  let filled = fillShowIf(reach === "new" ? withId(block, createId) : block, createId);
  if (Array.isArray(filled.elements)) {
    filled = { ...filled, elements: mapRecords(filled.elements, (e) => fillElement(e, reach, createId)) };
  }
  if (Array.isArray(filled.logic)) {
    filled = { ...filled, logic: mapRecords(filled.logic, (rule) => fillLogicRule(rule, createId)) };
  }
  return filled;
};

/** Every block, ending, variable and start rule of a v3 survey document body (create or patch). */
export const fillMissingSurveyDocumentIds = (
  document: TRecord,
  reach: TV3SurveyIdReach,
  createId: TCreateId = createCuid
): TRecord => {
  const filled = { ...document };

  if (Array.isArray(filled.blocks)) {
    filled.blocks = mapRecords(filled.blocks, (block) => fillMissingBlockIds(block, reach, createId));
  }
  if (Array.isArray(filled.startLogic)) {
    filled.startLogic = mapRecords(filled.startLogic, (rule) => fillLogicRule(rule, createId));
  }
  if (reach === "new") {
    // Only keys the caller sent: on PATCH a present key replaces its whole subtree.
    for (const key of ["endings", "variables"] as const) {
      if (Array.isArray(filled[key])) filled[key] = mapRecords(filled[key], (item) => withId(item, createId));
    }
  }

  return filled;
};
