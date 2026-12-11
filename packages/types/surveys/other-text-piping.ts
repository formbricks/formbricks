import type { TI18nString } from "../i18n";
import { OTHER_OPTION_ID } from "./codes";
import { getOptionsCopiedFrom } from "./copied-options";
import { collectElementPositions } from "./element-positions";
import { findByLocalizedLabel } from "./localized-label";

/**
 * Carried-forward Other text (ENG-7427): a question that carries forward the options picked in an
 * earlier question (`optionsCopiedFrom`) also carries forward the text the respondent typed into that
 * question's "Other – please specify". It takes the place of the question's own "Other" option, ready
 * to pick, instead of asking for the text again.
 *
 * - Only the typed text moves. When the source has no Other text, or the question has no "Other"
 *   option of its own, the question shows its options as authored.
 * - Picking the piped option stores exactly what typing that text into "Other" stores: a label no
 *   option has. Results, export, filters, logic and integrations read it as "Other + text" already.
 * - Single select, multi select and ranking take part, as source and as target. Matrix rows don't
 *   (their answers are keyed by row label).
 *
 * Pure and Zod-free, so the validator, the v3 checks, the editor and the survey runtime share it.
 */

type TRecord = Record<string, unknown>;
type TChoiceLike = { id: string; label?: TI18nString };
type TElementLike = {
  id: string;
  type: string;
  choices?: readonly TChoiceLike[];
  optionsCopiedFrom?: string;
};

/** The id the piped option is rendered with, so the renderer treats it as an ordinary option. */
export const PIPED_OTHER_OPTION_ID = "other-piped";

/** Marks the option `withPipedOtherOption` makes, so the renderer tells it from an authored option. */
const PIPED_OTHER_MARK = "pipedOther";

/** Whether `choice` is the option that shows piped Other text, not an authored option. */
export const isPipedOtherOption = (choice: object): boolean =>
  PIPED_OTHER_MARK in choice && choice[PIPED_OTHER_MARK] === true;

const PIPING_TYPES: ReadonlySet<string> = new Set(["multipleChoiceSingle", "multipleChoiceMulti", "ranking"]);

const isRecord = (value: unknown): value is TRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a question of this type can pipe Other text, as source or as target. */
export const canPipeOtherText = (type: string): boolean => PIPING_TYPES.has(type);

const getChoices = (element: unknown): TChoiceLike[] => {
  if (!isRecord(element) || !Array.isArray(element.choices)) return [];
  return element.choices.filter(
    (choice): choice is TChoiceLike => isRecord(choice) && typeof choice.id === "string"
  );
};

const hasOtherOption = (element: unknown): boolean =>
  getChoices(element).some((choice) => choice.id === OTHER_OPTION_ID);

/**
 * Whether an answer entry is the respondent's Other text: not empty (the multi select's "Other is
 * picked" marker) and naming no option of `element` by label, in any language, or by id (answers
 * stored by older bundles).
 */
const isOtherTextEntry = (element: TElementLike, entry: unknown, language: string): entry is string => {
  if (typeof entry !== "string" || entry.trim() === "" || entry === OTHER_OPTION_ID) return false;
  const named = getChoices(element).filter((choice) => choice.id !== OTHER_OPTION_ID);
  if (named.some((choice) => choice.id === entry)) return false;
  return findByLocalizedLabel(named, entry, language) === undefined;
};

/** The Other text in an answer to `source`, or `undefined` when it has none. */
export const getOtherTextOfAnswer = (
  source: TElementLike,
  answer: unknown,
  language: string
): string | undefined => {
  if (!hasOtherOption(source)) return undefined;
  if (typeof answer === "string") return isOtherTextEntry(source, answer, language) ? answer : undefined;
  if (Array.isArray(answer)) return answer.find((entry) => isOtherTextEntry(source, entry, language));
  return undefined;
};

/** The elements of every block, in survey order. */
const flatten = (blocks: readonly unknown[]): TRecord[] =>
  collectElementPositions(blocks).map(({ element }) => element);

/**
 * The text `element`'s Other option shows right now: the Other text of the answer to the question it
 * carries its options forward from, or `undefined` (show the ordinary "Other" with its text box).
 */
export const getPipedOtherText = (
  blocks: readonly unknown[],
  element: TElementLike,
  responseData: Record<string, unknown>,
  language: string
): string | undefined => {
  const sourceId = getOptionsCopiedFrom(element);
  if (sourceId === undefined || sourceId === element.id || !hasOtherOption(element)) return undefined;
  const source = flatten(blocks).find((candidate) => candidate.id === sourceId);
  if (!source || !canPipeOtherText(String(source.type))) return undefined;
  const text = getOtherTextOfAnswer(source as TElementLike, responseData[sourceId], language);
  // A text that names one of the question's own options is not piped: the respondent picks that
  // option itself, so a saved answer never mixes the piped option up with an authored one.
  return text !== undefined && isOtherTextEntry(element, text, language) ? text : undefined;
};

/**
 * `element` as the respondent sees it with `pipedText`: its "Other" option becomes an ordinary
 * option labelled with the text in every language, with no text box. Its id is
 * `PIPED_OTHER_OPTION_ID`, made unique among the question's option ids and labels when one already has it.
 * `element` itself when there is nothing to pipe.
 */
export const withPipedOtherOption = <TElement extends { choices?: readonly TChoiceLike[] }>(
  element: TElement,
  pipedText: string | undefined
): TElement => {
  if (pipedText === undefined || !element.choices?.some((choice) => choice.id === OTHER_OPTION_ID)) {
    return element;
  }
  // Renderers match a stored answer against option ids before labels, so the id avoids both.
  const taken = new Set(
    element.choices.flatMap((choice) => [choice.id, ...Object.values(choice.label ?? {})])
  );
  let id = PIPED_OTHER_OPTION_ID;
  while (taken.has(id)) id = `${id}-`;
  return {
    ...element,
    choices: element.choices.map((choice) => {
      if (choice.id !== OTHER_OPTION_ID) return choice;
      const label: TI18nString = { default: pipedText };
      for (const language of Object.keys(choice.label ?? {})) label[language] = pipedText;
      return { ...choice, id, label, [PIPED_OTHER_MARK]: true };
    }),
  };
};

/**
 * `element`'s answer with its Other text replaced by `pipedText`: when the respondent goes back and
 * changes the text in the source after answering, the piped option they picked follows it.
 * `value` itself when nothing changes.
 */
export const withPipedOtherAnswer = (
  element: TElementLike,
  value: unknown,
  pipedText: string | undefined,
  language: string
): unknown => {
  if (pipedText === undefined) return value;
  const replace = (entry: unknown) =>
    entry !== pipedText && isOtherTextEntry(element, entry, language) ? pipedText : entry;

  if (typeof value === "string") return replace(value);
  if (!Array.isArray(value)) return value;
  const next = value.map(replace);
  if (next.every((entry, index) => entry === value[index])) return value;
  // An entry already holding the new text would now appear twice.
  return next.filter((entry, index) => entry === "" || next.indexOf(entry) === index);
};
