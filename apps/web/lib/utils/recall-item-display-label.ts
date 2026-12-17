import type { TSurveyRecallItem } from "@formbricks/types/surveys/types";
import { getTextContentWithRecallTruncated } from "./recall";

export const getRecallItemDisplayLabel = (item: TSurveyRecallItem) => {
  // A step output's name comes before the step label. Middle elision can hide the only
  // difference between two outputs, so let the available width clip the end instead.
  if (item.type === "variable" && item.id.startsWith("steps.")) {
    return { text: item.label, title: item.label };
  }

  return { text: getTextContentWithRecallTruncated(item.label), title: undefined };
};
