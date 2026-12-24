import type { TI18nString } from "@formbricks/types/i18n";
import type { TResponseData, TResponseDataValue } from "@formbricks/types/responses";
import { OTHER_OPTION_ID } from "@formbricks/types/surveys/codes";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { hasFormFieldAnswer } from "@formbricks/types/surveys/form-fields";
import { findByLocalizedLabel } from "@formbricks/types/surveys/localized-label";

/**
 * Whether a stored answer still fits its question (ADR 0090, spec 5.1): the rule a prefilled answer from
 * the link passes, applied to an answer as the response stores it. Its type matches the question's, and a
 * chosen option, row or column still exists. Select and ranking answers name options by their label in the
 * language the response was started in; picture selection names them by ID. An empty answer counts as not
 * given. A survey edited since the answer was given can make it not fit; the survey then asks again.
 */

type TLabelled = { id: string; label?: TI18nString };

/** The slice of a question this module reads. */
export interface TFitElement {
  id: string;
  type: TSurveyElementTypeEnum;
  required?: boolean;
  range?: number;
  allowMulti?: boolean;
  choices?: readonly TLabelled[];
  rows?: readonly TLabelled[];
  columns?: readonly TLabelled[];
}

const NPS_MAX = 10;
const DEFAULT_RATING_RANGE = 5;

const isNonEmptyString = (value: TResponseDataValue): value is string =>
  typeof value === "string" && value.trim() !== "";

const isStringList = (value: TResponseDataValue): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every((entry) => typeof entry === "string");

const isIntegerBetween = (value: TResponseDataValue, min: number, max: number): boolean =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

const namesChoice = (element: TFitElement, value: string, language: string): boolean =>
  findByLocalizedLabel(
    (element.choices ?? []).filter((choice) => choice.id !== OTHER_OPTION_ID),
    value,
    language
  ) !== undefined;

const hasOther = (element: TFitElement): boolean =>
  (element.choices ?? []).some((choice) => choice.id === OTHER_OPTION_ID);

/** A single select: an option's label, or free text where the question has Other. */
const fitsSingleSelect = (element: TFitElement, value: TResponseDataValue, language: string): boolean =>
  isNonEmptyString(value) && (namesChoice(element, value, language) || hasOther(element));

/** A multi select: options' labels, and at most one free text where the question has Other. */
const fitsMultiSelect = (element: TFitElement, value: TResponseDataValue, language: string): boolean => {
  if (!isStringList(value)) return false;
  const freeTexts = value.filter((entry) => !namesChoice(element, entry, language));
  return freeTexts.length === 0 || (freeTexts.length === 1 && hasOther(element));
};

const fitsRanking = (element: TFitElement, value: TResponseDataValue, language: string): boolean =>
  isStringList(value) && value.every((entry) => namesChoice(element, entry, language));

const fitsPictureSelection = (element: TFitElement, value: TResponseDataValue): boolean =>
  isStringList(value) &&
  (element.allowMulti === true || value.length === 1) &&
  value.every((id) => (element.choices ?? []).some((choice) => choice.id === id));

/** A matrix: `{ rowLabel: columnLabel }`, every row and column still on the question. */
const fitsMatrix = (element: TFitElement, value: TResponseDataValue, language: string): boolean => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length > 0 &&
    entries.every(
      ([row, column]) =>
        findByLocalizedLabel(element.rows ?? [], row, language) !== undefined &&
        findByLocalizedLabel(element.columns ?? [], column, language) !== undefined
    )
  );
};

export const answerFitsElement = (
  element: TFitElement,
  value: TResponseDataValue | undefined,
  language: string
): boolean => {
  if (value === undefined || value === null) return false;
  switch (element.type) {
    case TSurveyElementTypeEnum.OpenText:
      return isNonEmptyString(value) || typeof value === "number";
    case TSurveyElementTypeEnum.MultipleChoiceSingle:
      return fitsSingleSelect(element, value, language);
    case TSurveyElementTypeEnum.MultipleChoiceMulti:
      return fitsMultiSelect(element, value, language);
    case TSurveyElementTypeEnum.Ranking:
      return fitsRanking(element, value, language);
    case TSurveyElementTypeEnum.PictureSelection:
      return fitsPictureSelection(element, value);
    case TSurveyElementTypeEnum.Matrix:
      return fitsMatrix(element, value, language);
    case TSurveyElementTypeEnum.FormFields:
      return hasFormFieldAnswer(value);
    case TSurveyElementTypeEnum.NPS:
      return isIntegerBetween(value, 0, NPS_MAX);
    case TSurveyElementTypeEnum.Rating:
    case TSurveyElementTypeEnum.CSAT:
    case TSurveyElementTypeEnum.CES:
      return isIntegerBetween(value, 1, element.range ?? DEFAULT_RATING_RANGE);
    case TSurveyElementTypeEnum.Consent:
      return value === "accepted";
    case TSurveyElementTypeEnum.CTA:
      return value === "clicked";
    case TSurveyElementTypeEnum.FileUpload:
    case TSurveyElementTypeEnum.Address:
    case TSurveyElementTypeEnum.ContactInfo:
      return isStringList(value);
    case TSurveyElementTypeEnum.Date:
    case TSurveyElementTypeEnum.Cal:
    case TSurveyElementTypeEnum.Signature:
      return isNonEmptyString(value);
    default:
      return false;
  }
};

/** The answers of `data` that are to one of `elements` and still fit it, by Question ID. */
export const getFittingAnswers = (
  elements: readonly TFitElement[],
  data: TResponseData,
  language: string
): TResponseData => {
  const fitting: TResponseData = {};
  for (const element of elements) {
    const value = data[element.id];
    if (answerFitsElement(element, value, language)) fitting[element.id] = value;
  }
  return fitting;
};
