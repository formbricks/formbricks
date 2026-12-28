import { createId } from "@paralleldrive/cuid2";
import { jsonByteLength } from "@formbricks/types/surveys/copied-options-fill";
import type { TSurveyElementChoice } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  SURVEY_SAVE_ARRAY_BUDGET,
  SURVEY_SAVE_MAX_BODY_BYTES,
  SURVEY_SAVE_MAX_STRING_LENGTH,
} from "@/app/api/internal/surveys/[surveyId]/lib/limits";
import { findArrayBudgetViolation } from "@/app/api/v3/lib/array-budget";
import { findElementLocation, updateElementInBlock } from "./blocks";
import { syncCarriedForwardOptions } from "./carry-forward";
import type { TElementLock } from "./published-lock";
import { isSpecialChoiceId } from "./special-choices";

const isEditable = (id: string, carriedIds: ReadonlySet<string>) =>
  !isSpecialChoiceId(id) && !carriedIds.has(id);

export const getEditableChoices = (choices: TSurveyElementChoice[], carriedIds: ReadonlySet<string>) =>
  choices.filter(({ id }) => isEditable(id, carriedIds));

export const haveChoicesChanged = (
  current: TSurveyElementChoice[],
  original: TSurveyElementChoice[],
  languageCode: string
) =>
  current.length !== original.length ||
  current.some(({ id, label }, index) => {
    const before = original[index];
    return (
      id !== before.id ||
      label.default !== before.label.default ||
      label[languageCode] !== before.label[languageCode]
    );
  });

type ChoiceTranslations = {
  choices: TSurveyElementChoice[];
  carriedIds: ReadonlySet<string>;
  original: TSurveyElementChoice[];
  languageCode: string;
  content: string;
  lock: TElementLock;
};

export const applyChoiceTranslations = ({
  choices,
  original,
  carriedIds,
  languageCode,
  content,
  lock,
}: ChoiceTranslations): TSurveyElementChoice[] | "count" | "stale" | "locked" => {
  if (lock.isActive) return "locked";
  const current = getEditableChoices(choices, carriedIds);
  if (haveChoicesChanged(current, original, languageCode)) return "stale";

  const lines = content.split(/\r?\n/, original.length + 1);
  if (lines.length !== original.length) return "count";
  // IDs and order match the opening rows. Drafts can still contain duplicate IDs.
  let row = 0;
  return choices.map((choice) => {
    if (!isEditable(choice.id, carriedIds)) return choice;
    const text = lines[row++];
    return { ...choice, label: { ...choice.label, [languageCode]: text } };
  });
};

// Preview the same update as ElementsView. A source label can be repeated in several later questions.
export const getBulkEditSizeError = (
  survey: TSurvey,
  elementId: string,
  choices: TSurveyElementChoice[]
): "tooMany" | "tooLarge" | "tooLong" | "stale" | null => {
  if (
    choices.some(({ label }) =>
      Object.values(label).some((text) => text.length > SURVEY_SAVE_MAX_STRING_LENGTH)
    )
  ) {
    return "tooLong";
  }
  const { blockId } = findElementLocation(survey, elementId);
  if (!blockId) return "stale";
  const update = updateElementInBlock(survey, blockId, elementId, { choices });
  if (!update.ok) return "stale";
  const draft = syncCarriedForwardOptions(update.data, createId);
  if (findArrayBudgetViolation(draft, SURVEY_SAVE_ARRAY_BUDGET)) return "tooMany";
  return jsonByteLength(draft) > SURVEY_SAVE_MAX_BODY_BYTES ? "tooLarge" : null;
};
