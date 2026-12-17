import { describe, expect, test } from "vitest";
import { getCreativeOpens } from "./list-opens";

const surveyItem = (surveyId: string | null) => ({
  sections: [
    {
      id: "s1",
      background: { type: "none" as const },
      contentPosition: "middle" as const,
      contentBackground: null,
      items: [{ id: "i1", type: "survey" as const, surveyId }],
    },
  ],
});

describe("getCreativeOpens", () => {
  test("a creative's Destination, whatever its type", () => {
    expect(
      getCreativeOpens({
        type: "banner",
        destination: { type: "survey", surveyId: "s", surveyName: "Site visit", opensAs: "popup" },
      })
    ).toEqual({ kind: "survey", surveyName: "Site visit" });
    expect(
      getCreativeOpens({
        type: "feedbackButton",
        destination: { type: "popup", popupId: "p", popupName: "Spring sale" },
      })
    ).toEqual({ kind: "popup", popupName: "Spring sale" });
    expect(
      getCreativeOpens({
        type: "popup",
        content: { sections: [] },
        destination: { type: "link", url: "https://site.com", opensAs: "newTab" },
      })
    ).toEqual({ kind: "link", url: "https://site.com" });
  });

  test("a Pop-up with a Survey item shows the survey it holds", () => {
    expect(getCreativeOpens({ type: "popup", content: surveyItem("survey_1"), destination: null })).toEqual({
      kind: "heldSurvey",
      surveyId: "survey_1",
    });
  });

  test("nothing when there is no Destination and no survey chosen", () => {
    expect(getCreativeOpens({ type: "popup", content: surveyItem(null), destination: null })).toEqual({
      kind: "none",
    });
    expect(getCreativeOpens({ type: "banner", destination: null })).toEqual({ kind: "none" });
  });
});
