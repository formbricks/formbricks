import { describe, expect, test } from "vitest";
import { type TPopupContent, toStoredPopupContent, withPopupSurveyName } from "./popup";

const content = (surveyId: string | null, surveyName?: string | null): TPopupContent => ({
  accessibleName: null,
  sections: [
    {
      id: "s1",
      background: { type: "none" },
      contentPosition: "middle",
      contentBackground: null,
      items: [
        { id: "h1", type: "headline", text: { "en-US": "Hi" } },
        { id: "i1", type: "survey", surveyId, ...(surveyName === undefined ? {} : { surveyName }) },
      ],
    },
  ],
});

describe("the Survey item's read-only surveyName", () => {
  test("a response names the survey the item holds, and nothing while none is chosen", () => {
    expect(withPopupSurveyName(content("survey_1"), "Site visit").sections[0].items[1]).toEqual({
      id: "i1",
      type: "survey",
      surveyId: "survey_1",
      surveyName: "Site visit",
    });
    expect(withPopupSurveyName(content(null), "Site visit").sections[0].items[1]).toMatchObject({
      surveyName: null,
    });
  });

  test("a write that sends it back stores neither the name nor the survey", () => {
    expect(toStoredPopupContent(content("survey_1", "Old name")).sections[0].items[1]).toEqual({
      id: "i1",
      type: "survey",
    });
  });
});
