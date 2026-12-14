import { z } from "zod";
import { ZId } from "./common";
import {
  MAX_RESPONSE_DATA_ENTRIES,
  MAX_RESPONSE_DATA_KEYS,
  MAX_RESPONSE_DATA_VALUES,
  MAX_RESPONSE_VARIABLE_KEYS,
} from "./response-limits";

const buildResponseDataValue = <TArray extends z.ZodType>(array: TArray) =>
  z.union([z.string(), z.number(), array, z.record(z.string(), z.string())]).optional();

export const ZResponseDataValue = buildResponseDataValue(z.array(z.string()));

export type TResponseDataValue = z.infer<typeof ZResponseDataValue>;

export const ZResponseData = z.record(z.string(), ZResponseDataValue);

export type TResponseData = z.infer<typeof ZResponseData>;

/**
 * Computed field values by storage key. A true/false field (ENG-6973) holds a real boolean; a date
 * (ENG-6935) an ISO 8601 string.
 */
export const ZResponseVariables = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));

export type TResponseVariables = z.infer<typeof ZResponseVariables>;

export const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The refusals the response caps share across API versions, so v1/v2 and v3 word them alike. */
export const RESPONSE_DATA_LIMIT_MESSAGES = {
  keys: `A response may answer at most ${MAX_RESPONSE_DATA_KEYS} fields`,
  values: `An answer may hold at most ${MAX_RESPONSE_DATA_VALUES} values`,
  rows: `A matrix answer may hold at most ${MAX_RESPONSE_DATA_VALUES} rows`,
  entries: `A response may hold at most ${MAX_RESPONSE_DATA_ENTRIES} values`,
  text: "An answer's items must be text",
  shape: "An answer must be text, a number, a list of text, or a map of text",
} as const;

/** A refusal from a size check: its message, and the path under the checked map when it names one key. */
export type TSizeCheckFailure = string | { message: string; path: string[] };

/**
 * Runs `check` on the raw input before `schema` parses it, and stops there when it fails.
 *
 * A record has no `.max()`, and a refinement only runs once Zod has parsed every key and array item —
 * reporting each bad item on its own. Checking the size first rejects an oversized map with one issue,
 * whatever its size. `z.preprocess` keeps `schema`'s output type and its OpenAPI shape; only the
 * inferred input type widens to `unknown`. A failure that names a key is reported at that key's path.
 */
export const withSizeCheck = <TSchema extends z.ZodType>(
  schema: TSchema,
  check: (record: Record<string, unknown>) => TSizeCheckFailure | undefined
) =>
  z.preprocess((value, ctx) => {
    const failure = isPlainRecord(value) ? check(value) : undefined;
    if (typeof failure === "string") ctx.addIssue({ code: "custom", message: failure });
    else if (failure) ctx.addIssue({ code: "custom", message: failure.message, path: failure.path });
    return value;
  }, schema);

/**
 * A key cap and a value check for a flat map, both run before Zod reads it. Zod reports every wrong value
 * on its own; this refuses the map at the first one, with one issue at its key.
 */
export const checkFlatMap =
  (max: number, what: string, isValue: (value: unknown) => boolean, invalid: string) =>
  (record: Record<string, unknown>): TSizeCheckFailure | undefined => {
    if (Object.keys(record).length > max) return `A response may carry at most ${max} ${what}`;
    for (const key in record) {
      if (!isValue(record[key])) return { message: invalid, path: [key] };
    }
    return undefined;
  };

const isTextOrNumber = (value: unknown) => typeof value === "string" || typeof value === "number";

const isVariableValue = (value: unknown) => isTextOrNumber(value) || typeof value === "boolean";

const NO_ITEMS: readonly unknown[] = [];

/**
 * What one answer carries: an array's items or a matrix's row values, and nothing for a scalar. An answer
 * over its cap, or of a shape no element stores, is refused with the message for it.
 */
const itemsOfAnswer = (value: unknown): readonly unknown[] | string => {
  if (Array.isArray(value)) {
    return value.length > MAX_RESPONSE_DATA_VALUES ? RESPONSE_DATA_LIMIT_MESSAGES.values : value;
  }
  if (isPlainRecord(value)) {
    const rows = Object.values(value);
    return rows.length > MAX_RESPONSE_DATA_VALUES ? RESPONSE_DATA_LIMIT_MESSAGES.rows : rows;
  }
  return value === undefined || isTextOrNumber(value) ? NO_ITEMS : RESPONSE_DATA_LIMIT_MESSAGES.shape;
};

/**
 * The caps on a submitted answer map, checked before Zod reads it, shared by every API version that writes
 * one. Each answer is checked too: it is text, a number, a list of text or a map of text, and one wrong
 * answer or item refuses the map with one issue at that answer, instead of Zod reporting every item of
 * the union it fails. Only shape is checked here; Zod still parses what passes, so the check never lets
 * through anything the schema would refuse.
 *
 * `maxEntries` bounds the keys plus every array item and matrix row. The walk stops as soon as it is
 * spent, so it never reads more than the budget allows.
 */
export const checkResponseDataSize = (
  data: Record<string, unknown>,
  maxEntries = Number.POSITIVE_INFINITY
): TSizeCheckFailure | undefined => {
  // Keys first: on a large map walking the entries costs more than counting them, so it only runs once
  // the map is under the cap.
  const keyCount = Object.keys(data).length;
  if (keyCount > MAX_RESPONSE_DATA_KEYS) return RESPONSE_DATA_LIMIT_MESSAGES.keys;
  // The budget counts the keys too, so a map with more keys than it allows is refused before any answer.
  let entries = keyCount;
  if (entries > maxEntries) return RESPONSE_DATA_LIMIT_MESSAGES.entries;
  for (const key in data) {
    const items = itemsOfAnswer(data[key]);
    if (typeof items === "string") return { message: items, path: [key] };
    if (items.length === 0) continue;
    entries += items.length;
    if (entries > maxEntries) return RESPONSE_DATA_LIMIT_MESSAGES.entries;
    if (!items.every((item) => typeof item === "string")) {
      return { message: RESPONSE_DATA_LIMIT_MESSAGES.text, path: [key] };
    }
  }
  return undefined;
};

/** `ZResponseData` with the caps above, for the create and update inputs. */
export const ZResponseDataInput = withSizeCheck(
  z.record(z.string(), buildResponseDataValue(z.array(z.string()).max(MAX_RESPONSE_DATA_VALUES))),
  (data) => checkResponseDataSize(data, MAX_RESPONSE_DATA_ENTRIES)
);

export const ZResponseVariablesInput = withSizeCheck(
  ZResponseVariables,
  checkFlatMap(
    MAX_RESPONSE_VARIABLE_KEYS,
    "variables",
    isVariableValue,
    "A variable must be text, a number or true/false"
  )
);

export const ZResponseTtc = z.record(z.string(), z.number());

export type TResponseTtc = z.infer<typeof ZResponseTtc>;

// Per-element time-to-complete (ttc, in ms) is attacker-controlled telemetry on the public
// response endpoints. We sanitize each measurement at the schema boundary: z.number() already
// rejects NaN/Infinity, and we clamp the remaining finite values into [0, MAX_RESPONSE_TTC] so
// negative or absurdly large numbers can no longer skew analytics or overflow the summed
// `_total`. Clamping rather than rejecting means a real submission is never dropped over a
// noisy timing value — a question is only briefly "active", so anything past a day is
// meaningless rather than a reason to reject the response. Stored/returned responses keep the
// unbounded ZResponseTtc so historical data still parses. One entry per element, so it shares the
// response's key cap.
export const MAX_RESPONSE_TTC = 1000 * 60 * 60 * 24;

// 24 hours per element

export const ZResponseTtcInput = withSizeCheck(
  z.record(
    z.string(),
    z.number().transform((value) => Math.min(Math.max(value, 0), MAX_RESPONSE_TTC))
  ),
  checkFlatMap(
    MAX_RESPONSE_DATA_KEYS,
    "timing entries",
    (value) => typeof value === "number",
    "A timing entry must be a number"
  )
);

export type TResponseTtcInput = z.infer<typeof ZResponseTtcInput>;

export const ZResponseContactAttributes = z.record(z.string(), z.string()).nullable();

export type TResponseContactAttributes = z.infer<typeof ZResponseContactAttributes>;

export const ZSurveyContactAttributes = z.record(z.string(), z.array(z.string()));

export type TSurveyContactAttributes = z.infer<typeof ZSurveyContactAttributes>;

export const ZSurveyMetaFieldFilter = z.record(z.string(), z.array(z.string()));

export type TSurveyMetaFieldFilter = z.infer<typeof ZSurveyMetaFieldFilter>;

export const ZResponseHiddenFieldsFilter = z.record(z.string(), z.array(z.string()));

export type TResponseHiddenFieldsFilter = z.infer<typeof ZResponseHiddenFieldsFilter>;

export const ZResponseContact = z.object({
  id: ZId,
  userId: z.string().optional(),
  /**
   * Set by the app's own results reads only: the workspace can no longer reach this contact, because it
   * sits in another contact directory or the workspace has none. The results then show the identifier
   * saved on the response, without a link to the contact.
   */
  unavailable: z.boolean().optional(),
});

export type TResponseContact = z.infer<typeof ZResponseContact>;

export const ZResponseHiddenFieldValue = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.array(z.string())])
);

export type TResponseHiddenFieldValue = z.infer<typeof ZResponseHiddenFieldValue>;
