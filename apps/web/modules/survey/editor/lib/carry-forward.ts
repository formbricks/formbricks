import {
  canCopyOptionsBetween,
  copyOptionsFrom,
  getCopyableOptions,
  getOptionsCopiedFrom,
  isPickedInSourceShowIf,
} from "@formbricks/types/surveys/copied-options";
import type { TSurveyElement, TSurveyElementChoice } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";

/**
 * Carry forward in the editor (ENG-7427). A single select, multi select or ranking can carry forward
 * the options picked in an earlier one: the source's options come first, each shown only if it was
 * picked there, and the question's own options (such as "None of these" or "Other") follow. The editor
 * keeps the carried options in sync with the source. The survey stores the link as `optionsCopiedFrom`
 * and the carried options as ordinary copies (`@formbricks/types/surveys/copied-options`).
 */

const CARRY_FORWARD_TYPES: ReadonlySet<string> = new Set([
  "multipleChoiceSingle",
  "multipleChoiceMulti",
  "ranking",
]);

/** Whether a question of this type can carry options forward, or be carried from, in the editor. */
export const canCarryForward = (type: string): boolean => CARRY_FORWARD_TYPES.has(type);

type TChoiceElement = TSurveyElement & { choices: TSurveyElementChoice[] };

const flatElements = (survey: TSurvey): TSurveyElement[] => survey.blocks.flatMap((block) => block.elements);

const hasChoices = (element: TSurveyElement): element is TChoiceElement =>
  "choices" in element && Array.isArray(element.choices);

/** The questions `elementId` can carry options forward from: earlier ones with options to carry. */
export const getCarryForwardSources = (survey: TSurvey, elementId: string): TSurveyElement[] => {
  const elements = flatElements(survey);
  const index = elements.findIndex((element) => element.id === elementId);
  if (index === -1) return [];
  return elements
    .slice(0, index)
    .filter((element) => canCarryForward(element.type) && getCopyableOptions(element).length > 0);
};

/** The source `element` carries its options from, when it exists above it and is compatible. */
export const getCarryForwardSource = (survey: TSurvey, element: TSurveyElement): TSurveyElement | null => {
  const sourceId = getOptionsCopiedFrom(element);
  if (sourceId === undefined) return null;
  const elements = flatElements(survey);
  const sourceIndex = elements.findIndex((candidate) => candidate.id === sourceId);
  const index = elements.findIndex((candidate) => candidate.id === element.id);
  const source = elements[sourceIndex];
  if (!source || sourceIndex >= index || !canCopyOptionsBetween(source.type, element.type)) return null;
  return source;
};

/** The ids of the options `element` carries from its source (read-only rows in the editor). */
export const getCarriedOptionIds = (survey: TSurvey, element: TSurveyElement): Set<string> => {
  const source = getCarryForwardSource(survey, element);
  if (!source || !hasChoices(element)) return new Set();
  const sourceIds = new Set(getCopyableOptions(source).map((option) => option.id));
  return new Set(element.choices.map((choice) => choice.id).filter((id) => sourceIds.has(id)));
};

const normalized = (label: unknown): string =>
  typeof label === "object" && label !== null && "default" in label && typeof label.default === "string"
    ? label.default.trim().toLowerCase()
    : "";

/** `element`'s options with the carried ones made its own: no longer shown only if picked in the source. */
const withoutCarry = (survey: TSurvey, element: TChoiceElement): TSurveyElementChoice[] => {
  const source = getCarryForwardSource(survey, element);
  if (!source) return element.choices;
  return element.choices.map((choice) => {
    if (!isPickedInSourceShowIf(choice.showIf, source, choice.id)) return choice;
    const { showIf: _showIf, ...rest } = choice;
    return rest;
  });
};

/**
 * The attributes that turn carrying forward on (from `sourceId`) or off (`undefined`).
 *
 * - On: the source's options come first, each shown only if picked there; the question keeps its own
 *   options below them, except, on a draft, one with the text of a carried option.
 * - Off: the carried options stay, as the question's own options shown always.
 */
export const getCarryForwardUpdate = (
  survey: TSurvey,
  element: TSurveyElement,
  sourceId: string | undefined,
  createId: () => string
): { optionsCopiedFrom: string | undefined; choices?: TSurveyElementChoice[] } => {
  if (!hasChoices(element)) return { optionsCopiedFrom: undefined };
  const own = withoutCarry(survey, element);
  const source = flatElements(survey).find((candidate) => candidate.id === sourceId);
  if (!source || sourceId === undefined) return { optionsCopiedFrom: undefined, choices: own };

  const copyable = getCopyableOptions(source);
  const carriedTexts = new Set(copyable.map((option) => normalized(option.label)));
  const isDraft = survey.status === "draft";
  // The carried options bring the source's codes. An own option holding one of them gives it up, and
  // the editor's code fill gives it the next code free in both questions.
  const carriedCodes = new Set(
    copyable.flatMap((option) => (option.code ? [option.code.toLowerCase()] : []))
  );
  const ownWithFreeCodes = own.map((choice) => {
    if (!choice.code || !carriedCodes.has(choice.code.toLowerCase())) return choice;
    const { code: _code, ...rest } = choice;
    return rest;
  });
  // A first copy from this source: the question's own options stay as the settings below say.
  const target = { id: element.id, type: element.type, choices: ownWithFreeCodes };
  const choices = copyOptionsFrom(source, target, {
    createId,
    keepOptionId: (optionId) => {
      const choice = own.find((candidate) => candidate.id === optionId);
      return !isDraft || !carriedTexts.has(normalized(choice?.label));
    },
  }) as TSurveyElementChoice[];
  return { optionsCopiedFrom: sourceId, choices };
};

/** One pass of `syncCarriedForwardOptions`. */
const syncOnce = (survey: TSurvey, createId: () => string): TSurvey => {
  const isDraft = survey.status === "draft";
  let changed = false;

  const blocks = survey.blocks.map((block) => {
    let blockChanged = false;
    const elements = block.elements.map((element) => {
      const source = getCarryForwardSource(survey, element);
      if (!source || !hasChoices(element)) return element;
      const sourceIds = new Set(getCopyableOptions(source).map((option) => option.id));
      const synced = (copyOptionsFrom(source, element, { createId }) as TSurveyElementChoice[]).filter(
        (choice) =>
          !isDraft || sourceIds.has(choice.id) || !isPickedInSourceShowIf(choice.showIf, source, choice.id)
      );
      if (JSON.stringify(synced) === JSON.stringify(element.choices)) return element;
      blockChanged = true;
      return { ...element, choices: synced } as TSurveyElement;
    });
    if (!blockChanged) return block;
    changed = true;
    return { ...block, elements };
  });

  return changed ? { ...survey, blocks } : survey;
};

/**
 * `survey` with every question's carried options brought in line with its source: options the source
 * gained, renamed or reordered follow it, its own options stay below. On a draft, a carried option the
 * source no longer has is removed; on a published survey it stays, since launch options are kept. A
 * chain (C3 from C2 from C1) settles too. `survey` itself when nothing changed.
 */
export const syncCarriedForwardOptions = (survey: TSurvey, createId: () => string): TSurvey => {
  let current = survey;
  // Each pass settles one more link of a chain, and a chain can run through every question, even
  // inside one block; sources sit above their targets, so it ends.
  const passes = flatElements(survey).length;
  for (let pass = 0; pass <= passes; pass++) {
    const next = syncOnce(current, createId);
    if (next === current) return current;
    current = next;
  }
  return current;
};
