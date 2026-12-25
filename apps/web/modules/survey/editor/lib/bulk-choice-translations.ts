import { jsonByteLength } from "@formbricks/types/surveys/copied-options-fill";
import type { TSurveyElementChoice } from "@formbricks/types/surveys/elements";
import {
  SURVEY_SAVE_MAX_BODY_BYTES,
  SURVEY_SAVE_MAX_STRING_LENGTH,
} from "@/app/api/internal/surveys/[surveyId]/lib/limits";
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
  draftBytes: number;
  lock: TElementLock;
};

export const applyChoiceTranslations = ({
  choices,
  original,
  carriedIds,
  languageCode,
  content,
  draftBytes,
  lock,
}: ChoiceTranslations): TSurveyElementChoice[] | "count" | "stale" | "locked" | "tooLong" | "tooLarge" => {
  if (lock.isActive) return "locked";
  const current = getEditableChoices(choices, carriedIds);
  if (haveChoicesChanged(current, original, languageCode)) return "stale";

  const lines = content.split(/\r?\n/, original.length + 1);
  if (lines.length !== original.length) return "count";
  if (lines.some((line) => line.length > SURVEY_SAVE_MAX_STRING_LENGTH)) return "tooLong";
  // IDs and order match the opening rows. Drafts can still contain duplicate IDs.
  let row = 0;
  const updated = choices.map((choice) => {
    if (!isEditable(choice.id, carriedIds)) return choice;
    const text = lines[row++];
    return { ...choice, label: { ...choice.label, [languageCode]: text } };
  });
  const growth = jsonByteLength(updated) - jsonByteLength(choices);
  return draftBytes + growth > SURVEY_SAVE_MAX_BODY_BYTES ? "tooLarge" : updated;
};
