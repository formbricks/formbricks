import { describe, expect, test } from "vitest";
import { getCreativeOpens } from "./list-opens";

const surveyItem = (surveyId: string | null, surveyName: string | null = null) => ({
  sections: [
    {
      id: "s1",
      background: { type: "none" as const },
      contentPosition: "middle" as const,
      contentBackground: null,
      items: [{ id: "i1", type: "survey" as const, surveyId, surveyName }],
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
        destination: { type: "popup", popupId: "p", popupName: "Spring sale", popupDisplayStatus: "active" },
      })
    ).toEqual({ kind: "popup", popupId: "p", popupName: "Spring sale" });
    expect(
      getCreativeOpens({
        type: "popup",
        content: { sections: [] },
        destination: { type: "link", url: "https://site.com", opensAs: "newTab" },
      })
    ).toEqual({ kind: "link", url: "https://site.com" });
  });

  test("a Pop-up with a Survey item shows the survey it holds, by the name the resource gives", () => {
    expect(
      getCreativeOpens({ type: "popup", content: surveyItem("survey_1", "Site visit"), destination: null })
    ).toEqual({ kind: "heldSurvey", surveyId: "survey_1", surveyName: "Site visit" });
  });

  test("nothing when there is no Destination and no survey chosen", () => {
    expect(getCreativeOpens({ type: "popup", content: surveyItem(null), destination: null })).toEqual({
      kind: "none",
    });
    expect(getCreativeOpens({ type: "banner", destination: null })).toEqual({ kind: "none" });
  });
});
