import { TFunction } from "i18next";
import {
  RESERVED_FIELD_CATALOG,
  type TReservedFieldCatalogEntry,
  listEndingReservedEntries,
  listMidSurveyReservedEntries,
} from "@formbricks/types/embedded-data-resolver";
import { type TI18nString } from "@formbricks/types/i18n";
import { isStoredFlagEnabled } from "@formbricks/types/stored-flag";
import {
  TSurveyElement,
  TSurveyElementTypeEnum,
  TSurveyMatrixElement,
  TSurveyMultipleChoiceElement,
} from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveyRecallItem } from "@formbricks/types/surveys/types";
import { createI18nString } from "@/lib/i18n/utils";
import { isLabelValidForAllLanguages } from "@/lib/i18n/utils";
import { splitRecallLabels } from "@/lib/utils/recall-labels";

// Answers recall cannot print into text: files and signatures are URLs, the rest are not text answers.
const RECALL_EXCLUDED_ELEMENT_TYPES = new Set<TSurveyElementTypeEnum>([
  TSurveyElementTypeEnum.FileUpload,
  TSurveyElementTypeEnum.Signature,
  TSurveyElementTypeEnum.CTA,
  TSurveyElementTypeEnum.Consent,
  TSurveyElementTypeEnum.PictureSelection,
  TSurveyElementTypeEnum.Cal,
  TSurveyElementTypeEnum.Matrix,
]);

export const isRecallExcludedElementType = (element: Pick<TSurveyElement, "type">): boolean =>
  RECALL_EXCLUDED_ELEMENT_TYPES.has(element.type);

/** Whether a question's Required switch is locked: always for a CTA, and by its fields for an address or contact info question. */
export const isRequiredToggleDisabled = (currentElement: TSurveyElement | undefined): boolean => {
  if (!currentElement) return false;

  // CTA elements should always have the required toggle disabled
  if (currentElement.type === TSurveyElementTypeEnum.CTA) {
    return true;
  }

  if (currentElement.type === TSurveyElementTypeEnum.Address) {
    const allFieldsAreOptional = [
      currentElement.addressLine1,
      currentElement.addressLine2,
      currentElement.city,
      currentElement.state,
      currentElement.zip,
      currentElement.country,
    ]
      .filter((field) => field.show)
      .every((field) => !field.required);

    if (allFieldsAreOptional) {
      return true;
    }

    return [
      currentElement.addressLine1,
      currentElement.addressLine2,
      currentElement.city,
      currentElement.state,
      currentElement.zip,
      currentElement.country,
    ]
      .filter((field) => field.show)
      .some((condition) => isStoredFlagEnabled(condition.required));
  }

  if (currentElement.type === TSurveyElementTypeEnum.ContactInfo) {
    const allFieldsAreOptional = [
      currentElement.firstName,
      currentElement.lastName,
      currentElement.email,
      currentElement.phone,
      currentElement.company,
    ]
      .filter((field) => field.show)
      .every((field) => !field.required);

    if (allFieldsAreOptional) {
      return true;
    }

    return [
      currentElement.firstName,
      currentElement.lastName,
      currentElement.email,
      currentElement.phone,
      currentElement.company,
    ]
      .filter((field) => field.show)
      .some((condition) => isStoredFlagEnabled(condition.required));
  }

  return false;
};

/**
 * The reserved entries the recall picker offers for the text being edited under `elementId`.
 *
 * An ending (ending card copy, its button link, a redirect-URL ending) may also recall the response
 * ID (ENG-6864); everything else (questions, the welcome card, a workflow email's nodes) gets the
 * mid-survey set. The ending check is explicit, by ending id: a workflow email passes its node id,
 * which is no element either, and already lists Response ID in its own Survey info group.
 *
 * Pass the survey's declared storage keys (Embedded Data keys and element ids) so a declared field
 * keeps owning its name, `responseId` included.
 */
export const listRecallPickerReservedEntries = (
  survey: Pick<TSurvey, "endings">,
  elementId: string,
  declaredStorageKeys: readonly string[]
): TReservedFieldCatalogEntry[] => {
  const isEnding = survey.endings.some((ending) => ending.id === elementId);
  return isEnding
    ? listEndingReservedEntries(RESERVED_FIELD_CATALOG, declaredStorageKeys)
    : listMidSurveyReservedEntries(RESERVED_FIELD_CATALOG, declaredStorageKeys);
};

// Function to get index for choice /rowLabel /columnLabel
export const getIndex = (id: string, isChoice: boolean) => {
  if (!isChoice) return null;

  const parts = id.split("-");
  if (parts.length > 1) {
    return parseInt(parts[1], 10);
  }
  return null;
};

export const getChoiceLabel = (
  question: TSurveyElement,
  choiceIdx: number,
  surveyLanguageCodes: string[]
): TI18nString => {
  const choiceQuestion = question as TSurveyMultipleChoiceElement;
  return choiceQuestion.choices[choiceIdx]?.label || createI18nString("", surveyLanguageCodes);
};

export const getMatrixLabel = (
  question: TSurveyElement,
  idx: number,
  surveyLanguageCodes: string[],
  type: "row" | "column"
): TI18nString => {
  const matrixQuestion = question as TSurveyMatrixElement;
  const matrixFields = type === "row" ? matrixQuestion.rows : matrixQuestion.columns;
  return matrixFields[idx]?.label || createI18nString("", surveyLanguageCodes);
};

export const getWelcomeCardText = (
  survey: TSurvey,
  id: string,
  surveyLanguageCodes: string[]
): TI18nString => {
  const card = survey.welcomeCard;
  return (card[id as keyof typeof card] as TI18nString) || createI18nString("", surveyLanguageCodes);
};

export const getEndingCardText = (
  survey: TSurvey,
  questions: TSurveyElement[],
  id: string,
  surveyLanguageCodes: string[],
  questionIdx: number
): TI18nString => {
  const endingCardIndex = questionIdx - questions.length;
  const card = survey.endings[endingCardIndex];

  if (card?.type === "endScreen") {
    return (card[id as keyof typeof card] as TI18nString) || createI18nString("", surveyLanguageCodes);
  } else {
    return createI18nString("", surveyLanguageCodes);
  }
};

export const determineImageUploaderVisibility = (questionIdx: number, questions: TSurveyElement[]) => {
  switch (questionIdx) {
    case -1: // Welcome Card
      return false;
    default: {
      // Regular Survey Question - derive questions from blocks
      const question = questions[questionIdx];
      return (!!question && !!question.imageUrl) || (!!question && !!question.videoUrl);
    }
  }
};

/** The uploader toggle is named for what a press does next, so a screen reader announces the action. */
export const getImageUploaderToggleLabel = (isUploaderOpen: boolean, t: TFunction) =>
  isUploaderOpen
    ? t("workspace.surveys.edit.hide_photo_or_video")
    : t("workspace.surveys.edit.add_photo_or_video");

export const getPlaceHolderById = (id: string, t: TFunction) => {
  switch (id) {
    case "headline":
      return t("workspace.surveys.edit.your_question_here_recall_information_with");
    case "subheader":
      return t("workspace.surveys.edit.your_description_here_recall_information_with");
    default:
      return "";
  }
};

export const isValueIncomplete = (
  id: string,
  isInvalid: boolean,
  surveyLanguageCodes: string[],
  value?: TI18nString
) => {
  // Define a list of IDs for which a default value needs to be checked.
  const labelIds = [
    "row",
    "column",
    "choice",
    "label",
    "headline",
    "subheader",
    "lowerLabel",
    "upperLabel",
    "buttonLabel",
    "placeholder",
    "backButtonLabel",
    "imageAltText",
  ];

  // If value is not provided, immediately return false as it cannot be incomplete.
  if (value === undefined) return false;

  // Check if the default value is incomplete. This applies only to specific label IDs.
  // For these IDs, the default value should not be an empty string.
  const isDefaultIncomplete = labelIds.includes(id) ? value["default"]?.trim() !== "" : false;

  // Return true if all the following conditions are met:
  // 1. The field is marked as invalid.
  // 2. The label is not valid for all provided language codes in the survey.
  // 4. For specific label IDs, the default value is incomplete as defined above.
  return isInvalid && !isLabelValidForAllLanguages(value, surveyLanguageCodes) && isDefaultIncomplete;
};

/** The state `RecallWrapper` writes when one or more recall items drop out of the rendered text. */
export interface TRecallItemRemoval {
  recallItems: TSurveyRecallItem[];
  fallbacks: Record<string, string>;
  value: string;
}

/**
 * The order in which `RecallWrapper` paints a rendered headline: the runs of text, and the `@Label`s it
 * highlights as recall chips.
 *
 * `getRecallItems`/`addRecallItem` blank a label's complete nested tokens in one pass that never rescans
 * what it inserted, so a label can itself read as a token afterwards (`#recall:a` + `___` +
 * `/fallback:z#`, ENG-7858). The chip is matched against the label as they normalized it; re-parsing it
 * here would look up the id its text now spells and drop the chip from text that still shows it. A label
 * the rendered text does not hold is skipped, and its text stays in the run around it.
 */
export type TRecallTextSegment = { kind: "text"; value: string } | { kind: "recall"; value: string };

export const segmentRecallChips = (renderedText: string, labels: readonly string[]): TRecallTextSegment[] => {
  return splitRecallLabels(renderedText, labels).map(({ value, itemIndex }) => ({
    kind: itemIndex === undefined ? "text" : "recall",
    value,
  }));
};

/**
 * Works out which recall items are no longer present in the rendered text, and what the whole
 * removal leaves behind: the remaining items, the fallbacks minus the removed ones, and the text
 * with each removed label stripped.
 *
 * Returns `null` when every item is still there, and the caller must then write no state at all.
 * That is load-bearing (ENG-2931): `RecallWrapper` calls this from an effect keyed on the very
 * state it writes, so producing a fresh items array and fallbacks object on a pass that removed
 * nothing re-triggers that effect with new identities and loops until React aborts the editor.
 *
 * `label.slice(0, -1)` matches the edit this cleans up after — the operator deleting the last
 * character off a rendered `@Label`, which leaves `@Labe` behind in the text to strip.
 */
export const computeRecallItemRemoval = (
  recallItems: TSurveyRecallItem[],
  remainingText: string,
  internalValue: string,
  fallbacks: Record<string, string>
): TRecallItemRemoval | null => {
  const matches = splitRecallLabels(
    remainingText,
    recallItems.map(({ label }) => label)
  );
  const present = new Set(matches.map(({ itemIndex }) => itemIndex));
  const removed = recallItems.filter((_, index) => !present.has(index));
  if (removed.length === 0) return null;

  const included = recallItems.filter((_, index) => present.has(index));
  const updatedFallbacks = { ...fallbacks };
  for (const { id } of removed) {
    if (!included.some((item) => item.id === id)) delete updatedFallbacks[id];
  }

  // Strip a partial label only outside surviving chips. Otherwise deleting @Source would strip
  // the first six characters of @Source UTM too.
  const labels = [...included.map(({ label }) => label), ...removed.map(({ label }) => label.slice(0, -1))];
  const value = splitRecallLabels(internalValue, labels)
    .filter(({ itemIndex }) => itemIndex === undefined || itemIndex < included.length)
    .map((part) => part.value)
    .join("");

  return { recallItems: included, fallbacks: updatedFallbacks, value };
};
