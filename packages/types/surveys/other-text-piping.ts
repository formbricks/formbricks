import type { TI18nString } from "../i18n";
import { OTHER_OPTION_ID } from "./codes";
import { collectElementPositions, indexPositionsById } from "./element-positions";
import { findByLocalizedLabel } from "./localized-label";

/**
 * Piped "Other" text (ENG-7427): a question's "Other" option can show the text the respondent typed
 * into the "Other – please specify" of an earlier question, ready to pick, instead of asking for it
 * again. The question names that earlier question in `otherTextFrom`.
 *
 * - Only the typed text moves. When the source has no Other text, the question shows its ordinary
 *   "Other" with its text box.
 * - Picking the piped option stores exactly what typing that text into "Other" stores: a label no
 *   option has. Results, export, filters, logic and integrations read it as "Other + text" already.
 * - Single select, multi select and ranking take part, as source and as target. Matrix rows don't
 *   (their answers are keyed by row label).
 *
 * Pure and Zod-free, so the validator, the v3 checks, the editor and the survey runtime share it.
 */

type TRecord = Record<string, unknown>;
type TChoiceLike = { id: string; label?: TI18nString };
type TElementLike = { id: string; type: string; choices?: readonly TChoiceLike[]; otherTextFrom?: string };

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

/** The question an element pipes its Other text from, or `undefined`. Typed for every element type. */
export const getOtherTextFrom = (element: object | null | undefined): string | undefined => {
  if (!element || !("otherTextFrom" in element)) return undefined;
  return typeof element.otherTextFrom === "string" ? element.otherTextFrom : undefined;
};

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
 * The text `element`'s Other option shows right now: the Other text of the answer to its
 * `otherTextFrom` question, or `undefined` (show the ordinary "Other" with its text box).
 */
export const getPipedOtherText = (
  blocks: readonly unknown[],
  element: TElementLike,
  responseData: Record<string, unknown>,
  language: string
): string | undefined => {
  const sourceId = getOtherTextFrom(element);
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

/** One problem with a question's `otherTextFrom`, with the exact path from the survey root. */
export type TOtherTextPipingIssue = {
  kind:
    | "missing_source"
    | "self_source"
    | "later_source"
    | "incompatible_source"
    | "source_without_other"
    | "target_without_other";
  path: (string | number)[];
  sourceId: string;
  message: string;
};

/**
 * Every problem with the `otherTextFrom` links of a survey, in document order: the question needs an
 * "Other" option, and its source must exist, sit in an earlier block or above it on its page, be a
 * single select, multi select or ranking, and have an "Other" option. A question whose type cannot
 * pipe Other text is not checked (the schema strips the key there).
 */
export const getOtherTextPipingIssues = (blocks: readonly unknown[]): TOtherTextPipingIssue[] => {
  const elements = collectElementPositions(blocks);
  const byId = indexPositionsById(elements);

  const issues: TOtherTextPipingIssue[] = [];
  for (const { blockIndex, elementIndex, flatIndex, element } of elements) {
    const sourceId = element.otherTextFrom;
    if (typeof sourceId !== "string" || !canPipeOtherText(String(element.type))) continue;

    const path = ["blocks", blockIndex, "elements", elementIndex, "otherTextFrom"];
    const owner = `question ${String(elementIndex + 1)} of block ${String(blockIndex + 1)}`;
    const lead = `Other text: ${owner} fills its "Other" option from "${sourceId}"`;
    const source = byId.get(sourceId);
    const issue = (kind: TOtherTextPipingIssue["kind"], message: string) =>
      issues.push({ kind, path, sourceId, message });

    if (!hasOtherOption(element)) {
      issue("target_without_other", `${lead}, but has no "Other" option to fill`);
    } else if (!source) {
      issue("missing_source", `${lead}, which does not exist`);
    } else if (source.element === element) {
      issue("self_source", `${lead}, which is the question itself`);
    } else if (source.flatIndex > flatIndex) {
      issue(
        "later_source",
        `${lead}, which is not above it. Other text can come from earlier blocks and from questions above it on the same page`
      );
    } else if (!canPipeOtherText(String(source.element.type))) {
      issue(
        "incompatible_source",
        `${lead}, but Other text can only come from a single select, multi select or ranking`
      );
    } else if (!hasOtherOption(source.element)) {
      issue("source_without_other", `${lead}, which has no "Other" option`);
    }
  }
  return issues;
};

/**
 * The questions `elementId` can fill its "Other" option from, in survey order: single selects, multi
 * selects and rankings with an "Other" option, in earlier blocks or above it on its page.
 */
export const getOtherTextSources = <TElement extends object>(
  blocks: readonly { elements: readonly TElement[] }[],
  elementId: string
): TElement[] => {
  const elements = blocks.flatMap((block) => block.elements);
  const index = elements.findIndex((element) => "id" in element && element.id === elementId);
  if (index === -1) return [];
  return elements
    .slice(0, index)
    .filter(
      (element) => "type" in element && canPipeOtherText(String(element.type)) && hasOtherOption(element)
    );
};
