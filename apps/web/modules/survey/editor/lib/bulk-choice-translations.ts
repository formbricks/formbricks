import type { TSurveyElementChoice } from "@formbricks/types/surveys/elements";
import { SURVEY_SAVE_MAX_STRING_LENGTH } from "@/app/api/internal/surveys/[surveyId]/lib/limits";
import type { TElementLock } from "./published-lock";
import { isSpecialChoiceId } from "./special-choices";

export const getEditableChoices = (choices: TSurveyElementChoice[], carriedIds: ReadonlySet<string>) =>
  choices.filter(({ id }) => !isSpecialChoiceId(id) && !carriedIds.has(id));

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
}: ChoiceTranslations): TSurveyElementChoice[] | "count" | "stale" | "locked" | "tooLong" => {
  if (lock.isActive) return "locked";
  const current = getEditableChoices(choices, carriedIds);
  if (haveChoicesChanged(current, original, languageCode)) return "stale";

  const lines = content.split(/\r?\n/, original.length + 1);
  if (lines.length !== original.length) return "count";
  if (lines.some((line) => line.length > SURVEY_SAVE_MAX_STRING_LENGTH)) return "tooLong";
  const byId = new Map(original.map(({ id }, index) => [id, lines[index]]));
  return choices.map((choice) => {
    const text = byId.get(choice.id);
    return text === undefined ? choice : { ...choice, label: { ...choice.label, [languageCode]: text } };
  });
};
