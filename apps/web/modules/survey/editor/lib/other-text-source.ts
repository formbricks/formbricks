import { OTHER_OPTION_ID } from "@formbricks/types/surveys/codes";
import type {
  TSurveyElement,
  TSurveyMultipleChoiceElement,
  TSurveyRankingElement,
} from "@formbricks/types/surveys/elements";
import { getOtherTextFrom, getOtherTextSources } from "@formbricks/types/surveys/other-text-piping";
import type { TSurvey } from "@formbricks/types/surveys/types";

/**
 * Piped "Other" text (ENG-7427) in the editor: the state of the picker that names the earlier
 * question whose "Other – please specify" text fills this question's "Other" option.
 */

/**
 * The picker's value for "no source": Radix Select can't take an empty string, and a question id can't
 * contain a space, so this can't be a question's id.
 */
export const NO_OTHER_TEXT_SOURCE = "no source";

export type TOtherTextSourcePicker = {
  /** The selected value: the source's id, or `NO_OTHER_TEXT_SOURCE`. */
  value: string;
  /** The questions the author can pick, in survey order. */
  sources: TSurveyElement[];
  /** A stored source that is gone or no longer qualifies, kept selectable so the author sees and resets it. */
  unavailableSourceId?: string;
};

/**
 * The picker for `element`, or `null` when it isn't shown: the question has no "Other" option, or no
 * earlier question could fill it and it names no source.
 */
export const getOtherTextSourcePicker = (
  survey: TSurvey,
  element: TSurveyMultipleChoiceElement | TSurveyRankingElement
): TOtherTextSourcePicker | null => {
  const current = getOtherTextFrom(element);
  const sources = getOtherTextSources(survey.blocks, element.id);
  const hasOther = element.choices.some((choice) => choice.id === OTHER_OPTION_ID);
  if (!hasOther || (sources.length === 0 && current === undefined)) return null;

  const isListed = current === undefined || sources.some((source) => source.id === current);
  return {
    value: current ?? NO_OTHER_TEXT_SOURCE,
    sources,
    ...(!isListed && { unavailableSourceId: current }),
  };
};

/** The `otherTextFrom` a picked value stores: the source's id, or none. */
export const otherTextFromPickerValue = (value: string): string | undefined =>
  value === NO_OTHER_TEXT_SOURCE ? undefined : value;

/**
 * What deleting a choice changes in the question's own piping: without its "Other" option there is
 * nothing left to fill, so the question drops its source with it.
 */
export const getOtherTextFromUpdateOnChoiceDelete = (choiceId: string): { otherTextFrom?: undefined } =>
  choiceId === OTHER_OPTION_ID ? { otherTextFrom: undefined } : {};
