import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";

const CHOICE_TYPES: ReadonlySet<string> = new Set([
  TSurveyElementTypeEnum.MultipleChoiceSingle,
  TSurveyElementTypeEnum.MultipleChoiceMulti,
  TSurveyElementTypeEnum.Ranking,
]);

/**
 * The update for switching between single select, multi select and ranking: the options travel along
 * as they are, answer codes included, and the question code is not part of the update so it stays.
 * Logic and validation rules are dropped because their operators differ by type. `null` for any
 * other switch, which starts from the new type's defaults instead.
 */
export const getChoiceTypeSwitchUpdate = (
  card: { type: string; choices?: unknown },
  type: TSurveyElementTypeEnum
) => {
  // A card can also be an ending, so its type is a plain string and is matched against the member's value.
  const newType: string = type;
  if (card.type === newType || !CHOICE_TYPES.has(card.type) || !CHOICE_TYPES.has(newType)) return null;
  return { choices: card.choices, type, logic: undefined, validation: undefined };
};
