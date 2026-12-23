import type { CreativeResourceBaseZodType } from "@formbricks/api-v3-schemas";
import { type TPopupContent, findPopupItem } from "./popup";

/**
 * What the creatives list's Opens column shows for a creative: its Destination (a survey, a link or a
 * Pop-up, a Pop-up's Button included), or for a Pop-up with a Survey item the survey it holds, which runs
 * inside the Pop-up rather than being opened, named by the Survey item's read-only `surveyName`.
 */
export type TCreativeOpens =
  | { kind: "none" }
  | { kind: "survey"; surveyName: string }
  | { kind: "link"; url: string }
  | { kind: "popup"; popupId: string; popupName: string }
  | { kind: "heldSurvey"; surveyId: string; surveyName: string | null };

/** What it needs of a creative resource: its Destination and, for a Pop-up, its content. */
export type TCreativeOpensInput = Pick<CreativeResourceBaseZodType, "destination"> &
  ({ type: "popup"; content: Pick<TPopupContent, "sections"> } | { type: "feedbackButton" | "banner" });

export const getCreativeOpens = (creative: TCreativeOpensInput): TCreativeOpens => {
  const { destination } = creative;
  if (destination?.type === "survey") return { kind: "survey", surveyName: destination.surveyName };
  if (destination?.type === "link") return { kind: "link", url: destination.url };
  if (destination?.type === "popup") {
    return { kind: "popup", popupId: destination.popupId, popupName: destination.popupName };
  }
  if (creative.type === "popup") {
    const item = findPopupItem(creative.content, "survey");
    if (item?.surveyId) {
      return { kind: "heldSurvey", surveyId: item.surveyId, surveyName: item.surveyName ?? null };
    }
  }
  return { kind: "none" };
};
