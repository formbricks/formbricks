import type { TResponseData } from "@formbricks/types/responses";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { listFormFieldAnswers } from "@formbricks/types/surveys/form-fields";
import { type TPreselections, resolvePreselectedAnswer } from "@formbricks/types/surveys/preselect-answer";
import { validateElementResponse } from "@/lib/validation/evaluator";

/**
 * A link can fill some fields of a form only, or fill one with text its rules refuse: the page then stays
 * open for the respondent to complete it.
 */
export const isPrefilled = (
  element: TSurveyBlock["elements"][number],
  answer: TResponseData[string] | undefined
) =>
  element.type === TSurveyElementTypeEnum.FormFields
    ? listFormFieldAnswers(element, answer).every(({ value }) => value !== undefined) &&
      validateElementResponse(element, answer, "default").valid
    : answer !== undefined;

/**
 * What a page does with URL prefill when it mounts: the prefilled answers it applies, and whether
 * `skipPrefilled` submits it straight away.
 *
 * It reads the block's every element, not only those shown on the first render: a show-if hides a
 * follow-up until its answer is in, so a prefill that would reveal a required follow-up must keep the
 * page open for it rather than submit past it.
 *
 * A form the respondent already answered (they came Back to it) keeps that answer: the link may fill some of
 * its fields only, and applying it again would drop what they typed into the others.
 */
export const getBlockPrefill = (
  { elements }: Pick<TSurveyBlock, "elements">,
  prefilledResponseData: TResponseData | undefined,
  skipPrefilled: boolean | undefined,
  answers: TResponseData
): { data: TResponseData; autoSubmit: boolean } => {
  const data: TResponseData = {};
  if (!prefilledResponseData) return { data, autoSubmit: false };

  for (const element of elements) {
    const prefilled = prefilledResponseData[element.id];
    if (prefilled === undefined) continue;
    const given = element.type === TSurveyElementTypeEnum.FormFields ? answers[element.id] : undefined;
    data[element.id] = given ?? prefilled;
  }
  const hasAny = Object.keys(data).length > 0;
  const allPrefilled = elements.every((element) => isPrefilled(element, data[element.id]));

  return { data, autoSubmit: Boolean(skipPrefilled) && hasAny && allPrefilled };
};

/**
 * The answers a page opens with from rules that pre-selected them (ENG-7437): for each of the
 * block's questions with a pre-selection and no answer yet, that pre-selection in the respondent's
 * language. A question the respondent already answered (they came Back, or a URL prefill gave it)
 * keeps that answer; a pre-selection that no longer fits its question (an option deleted since) gives
 * nothing.
 *
 * The answers are the page's like any other: the respondent can change them, and the response stores
 * what the page submits. A page that is never shown submits nothing, so its pre-selections are never
 * an answer.
 */
export const getBlockPreselection = (
  { elements }: Pick<TSurveyBlock, "elements">,
  preselections: TPreselections,
  answers: TResponseData,
  languageId: string
): TResponseData => {
  const data: TResponseData = {};
  for (const element of elements) {
    if (!Object.hasOwn(preselections, element.id) || answers[element.id] !== undefined) continue;
    const answer = resolvePreselectedAnswer(element, preselections[element.id], languageId);
    if (answer !== undefined) data[element.id] = answer;
  }
  return data;
};
