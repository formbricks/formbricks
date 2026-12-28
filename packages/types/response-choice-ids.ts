import type { TResponseChoiceIds } from "./response-provenance";
import type { TResponseData, TResponseDataValue } from "./responses";

/**
 * Reads and merges the choice ids stored beside a response's answers.
 *
 * Split from `./response-provenance`, which re-exports everything here, so the survey renderer can
 * import it without bundling zod (ENG-7995). Keep it zod-free.
 */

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
