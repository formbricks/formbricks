import { z } from "zod";
import {
  MAX_RESPONSE_DATA_ENTRIES,
  MAX_RESPONSE_DATA_KEYS,
  MAX_RESPONSE_DATA_VALUES,
} from "./response-limits";
import type { TResponseData, TResponseDataValue } from "./responses";
import { MAX_NOT_SHOWN_ID_LENGTH } from "./surveys/not-shown";

/**
 * Choice ids in the same order as an answer's stored labels. A single choice has one id; multi
 * choice and ranking have one per value. `other` identifies a respondent's write-in even when its
 * text equals a regular label or the survey's choices are subsequently renamed or removed.
 * Absence and null slots mean unknown, never inferred Other. Answer values keep their format.
 */
export const ZResponseChoiceIds = z.record(z.string(), z.array(z.string().nullable()));
export type TResponseChoiceIds = z.infer<typeof ZResponseChoiceIds>;

const ZResponseChoiceIdInput = z
  .string()
  .min(1)
  .max(MAX_NOT_SHOWN_ID_LENGTH)
  .refine((id) => !id.includes("\u0000"), "must not contain NULL bytes");

const checkChoiceIdSize = (ids: Record<string, unknown>): string | undefined => {
  if (Object.keys(ids).length > MAX_RESPONSE_DATA_KEYS)
    return `Choice identity may describe at most ${MAX_RESPONSE_DATA_KEYS} answers`;
  let entries = Object.keys(ids).length;
  for (const value of Object.values(ids)) {
    if (!Array.isArray(value)) return "Choice identity must be a list";
    entries += value.length;
    if (value.length > MAX_RESPONSE_DATA_VALUES)
      return `Choice identity may hold at most ${MAX_RESPONSE_DATA_VALUES} slots per answer`;
    if (entries > MAX_RESPONSE_DATA_ENTRIES)
      return `Choice identity may hold at most ${MAX_RESPONSE_DATA_ENTRIES} entries`;
  }
  return undefined;
};

export const ZResponseChoiceIdsInput = z.preprocess(
  (value, ctx) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const issue = checkChoiceIdSize(value as Record<string, unknown>);
      if (issue) ctx.addIssue({ code: "custom", message: issue });
    }
    return value;
  },
  z.record(ZResponseChoiceIdInput, z.array(ZResponseChoiceIdInput.nullable()).max(MAX_RESPONSE_DATA_VALUES))
);

/** Identity must describe every slot, including a write-in whose text equals a canned label. */
export const getResponseChoiceIds = (
  provenance: unknown,
  elementId: string,
  answer: TResponseDataValue
): (string | null)[] | undefined => {
  if (!provenance || typeof provenance !== "object") return undefined;
  if (typeof answer !== "string" && !Array.isArray(answer)) return undefined;
  const ids: unknown = Object.getOwnPropertyDescriptor(provenance, elementId)?.value;
  const slots = Array.isArray(answer) ? answer.length : 1;
  if (
    !Array.isArray(ids) ||
    ids.length !== slots ||
    !ids.every((id): id is string | null => id === null || (typeof id === "string" && id.length > 0)) ||
    new Set(ids.filter((id) => id !== null)).size !== ids.filter((id) => id !== null).length
  ) {
    return undefined;
  }
  return ids;
};

/**
 * Provenance follows its answer through partial writes and not-shown filtering. A write that
 * replaces an answer without carrying ids loses that answer's provenance, rather than reusing an
 * old Other claim. Unrelated answers retain theirs. Own-property reads keep element ids such as
 * `constructor` from observing prototype members.
 */
export const mergeResponseChoiceIds = (
  previous: unknown,
  changedAnswers: TResponseData,
  incoming: unknown,
  keptAnswers: TResponseData
): TResponseChoiceIds => {
  const entries: [string, (string | null)[]][] = [];
  for (const [elementId, answer] of Object.entries(keptAnswers)) {
    const changed = Object.getOwnPropertyDescriptor(changedAnswers, elementId) !== undefined;
    const ids = getResponseChoiceIds(changed ? incoming : previous, elementId, answer);
    if (ids) entries.push([elementId, ids]);
  }
  return Object.fromEntries(entries);
};
