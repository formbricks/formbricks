import { TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";

type TRatingElement = Extract<
  TSurveyElement,
  {
    type:
      | TSurveyElementTypeEnum.Rating
      | TSurveyElementTypeEnum.CSAT
      | TSurveyElementTypeEnum.CES
      | TSurveyElementTypeEnum.NPS;
  }
>;

export type TRatingDisplay = Readonly<{
  scale: "number" | "star" | "smiley";
  range: number;
  addColors: boolean;
}>;

/** How a Rating, CSAT, CES or NPS answer is drawn. NPS is always a 0-10 number scale, shown like a number-scale CSAT. */
export const getRatingDisplay = (element: TRatingElement): TRatingDisplay => {
  if (element.type === TSurveyElementTypeEnum.NPS) {
    return { scale: "number", range: 10, addColors: false };
  }
  return { scale: element.scale, range: element.range, addColors: element.isColorCodingEnabled };
};
