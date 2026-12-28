import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { getRatingDisplay } from "./rating-display";

const base = { id: "q1", headline: { default: "Q" }, required: true } as const;

describe("getRatingDisplay", () => {
  test("an NPS answer uses the 0-10 number scale, without colours", () => {
    const element = { ...base, type: TSurveyElementTypeEnum.NPS, isColorCodingEnabled: true } as const;

    expect(getRatingDisplay(element as never)).toEqual({ scale: "number", range: 10, addColors: false });
  });

  test("a number-scale CSAT answer uses the same number scale as NPS", () => {
    const element = {
      ...base,
      type: TSurveyElementTypeEnum.CSAT,
      scale: "number",
      range: 5,
      isColorCodingEnabled: false,
    } as const;

    expect(getRatingDisplay(element as never)).toEqual({ scale: "number", range: 5, addColors: false });
  });

  test("a rating answer keeps its own scale, range and colour coding", () => {
    const element = {
      ...base,
      type: TSurveyElementTypeEnum.Rating,
      scale: "smiley",
      range: 7,
      isColorCodingEnabled: true,
    } as const;

    expect(getRatingDisplay(element as never)).toEqual({ scale: "smiley", range: 7, addColors: true });
  });
});
