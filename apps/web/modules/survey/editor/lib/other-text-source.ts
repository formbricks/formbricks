import { OTHER_OPTION_ID } from "@formbricks/types/surveys/codes";
import type {
  TSurveyElement,
  TSurveyMultipleChoiceElement,
  TSurveyRankingElement,
} from "@formbricks/types/surveys/elements";
import { getOtherTextFrom, getOtherTextSources } from "@formbricks/types/surveys/other-text-piping";
import type { TSurvey } from "@formbricks/types/surveys/types";

/**
 * Piped "Other" text (ENG-7427) in the editor. The author sets it like Recall: typing `@` in the
 * "Other" option opens a menu of the earlier questions whose "Other – please specify" text can fill
 * it, and the pick shows as a recall chip under the option.
 */

export type TOtherTextRecall = {
  /** The questions the author can pick, in survey order. */
  sources: TSurveyElement[];
  /** The stored source, if any. */
  sourceId?: string;
  /** The stored source is gone or no longer qualifies; the chip stays so the author sees and removes it. */
  isUnavailable: boolean;
};

/**
 * The recall state for `element`, or `null` when there is nothing to offer: the question has no
 * "Other" option, or no earlier question could fill it and it names no source.
 */
export const getOtherTextRecall = (
  survey: TSurvey,
  element: TSurveyMultipleChoiceElement | TSurveyRankingElement
): TOtherTextRecall | null => {
  const sourceId = getOtherTextFrom(element);
  const sources = getOtherTextSources(survey.blocks, element.id);
  const hasOther = element.choices.some((choice) => choice.id === OTHER_OPTION_ID);
  if (!hasOther || (sources.length === 0 && sourceId === undefined)) return null;

  return {
    sources,
    sourceId,
    isUnavailable: sourceId !== undefined && !sources.some((source) => source.id === sourceId),
  };
};

/**
 * Whether a key typed into the "Other" option's label opens the menu: only `@`, and only when there
 * is a question to pick, so a survey without one keeps `@` as plain text.
 */
export const opensOtherTextRecall = (key: string, recall: TOtherTextRecall | null): boolean =>
  key === "@" && (recall?.sources.length ?? 0) > 0;

/**
 * What deleting a choice changes in the question's own piping: without its "Other" option there is
 * nothing left to fill, so the question drops its source with it.
 */
export const getOtherTextFromUpdateOnChoiceDelete = (choiceId: string): { otherTextFrom?: undefined } =>
  choiceId === OTHER_OPTION_ID ? { otherTextFrom: undefined } : {};
