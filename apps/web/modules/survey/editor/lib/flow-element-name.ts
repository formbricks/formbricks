import type { TI18nString } from "@formbricks/types/i18n";
import { type TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { recallToHeadline } from "@/lib/utils/recall";
import { getElementBadgeText } from "@/modules/survey/lib/element-code-label";

/**
 * The words the Flow tab names questions and endings with: a headline as plain text, and a question as its
 * code or, for a CTA, its headline. Apart from `flow-outline-text`, which builds the sentences around them.
 */

/** A question's or ending's text as plain words, with recalled answers shown by name. */
export const getHeadlineText = (headline: TI18nString | undefined, survey: TSurvey): string =>
  headline ? getTextContent(recallToHeadline(headline, survey, false, "default").default ?? "") : "";

/** A CTA has no question code: it records a click, not an answer, so its ID would stand in for one. */
const isCta = (element: TSurveyElement): boolean => element.type === TSurveyElementTypeEnum.CTA;

/**
 * How the Flow tab names a question in a rule, a show-if or a warning: by its question code. A CTA has none,
 * so it is named by its headline, as the question list beside it is (ENG-7036); its ID stands in only when
 * the headline is empty, so the name is never blank.
 */
export const getFlowElementName = (element: TSurveyElement, survey: TSurvey): string =>
  (isCta(element) && getHeadlineText(element.headline, survey)) || getElementBadgeText(element);

/**
 * The code chip beside a question in a block's question list, or `null` for a CTA: it has no code, and its
 * headline already names it on that row.
 */
export const getFlowElementCodeBadge = (element: TSurveyElement): string | null =>
  isCta(element) ? null : getElementBadgeText(element);
