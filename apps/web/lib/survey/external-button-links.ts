import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import type { TSurveyEnding } from "@formbricks/types/surveys/types";
import { isDefaultEndingCardButtonLink } from "@/lib/survey/default-ending-card";
import { getElementsFromBlocks } from "@/lib/survey/utils";

/** The parts of a survey that hold external button links. */
export type TExternalButtonSurveyContent = {
  blocks?: TSurveyBlock[] | null;
  endings?: TSurveyEnding[] | null;
};

/**
 * Whether the new survey adds or changes an ending card's external button link. A link the old survey
 * already had is grandfathered, and the default ending card's link is not external.
 */
export const addsExternalEndingLink = (
  newSurvey: TExternalButtonSurveyContent,
  oldSurvey: TExternalButtonSurveyContent | null | undefined
): boolean =>
  (newSurvey.endings ?? []).some((newEnding) => {
    if (
      newEnding.type !== "endScreen" ||
      !newEnding.buttonLink ||
      isDefaultEndingCardButtonLink(newEnding.buttonLink)
    ) {
      return false;
    }
    const oldEnding = oldSurvey?.endings?.find((e) => e.id === newEnding.id);
    return oldEnding?.type !== "endScreen" || oldEnding.buttonLink !== newEnding.buttonLink;
  });

/**
 * Whether the new survey adds or changes a CTA element's external button URL. A URL the old survey
 * already had on the same element is grandfathered.
 */
export const addsExternalCtaUrl = (
  newSurvey: TExternalButtonSurveyContent,
  oldSurvey: TExternalButtonSurveyContent | null | undefined
): boolean => {
  if (!newSurvey.blocks) return false;
  const newElements = getElementsFromBlocks(newSurvey.blocks);
  const oldElements = oldSurvey?.blocks ? getElementsFromBlocks(oldSurvey.blocks) : [];

  return newElements.some((newElement) => {
    if (newElement.type !== TSurveyElementTypeEnum.CTA || !newElement.buttonExternal) return false;
    const oldElement = oldElements.find((e) => e.id === newElement.id);
    return (
      oldElement?.type !== TSurveyElementTypeEnum.CTA ||
      !oldElement.buttonExternal ||
      oldElement.buttonUrl !== newElement.buttonUrl
    );
  });
};
