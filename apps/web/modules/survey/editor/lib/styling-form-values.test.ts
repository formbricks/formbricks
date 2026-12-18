import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { withFormStyling } from "./styling-form-values";

const survey = {
  id: "survey",
  styling: { overwriteThemeStyling: true, cardArrangement: undefined },
} as unknown as TSurvey;

describe("withFormStyling", () => {
  test("merges the form's values over the survey's styling", () => {
    const next = withFormStyling(survey, { brandColor: { light: "#e11d48" } });

    expect(next.styling).toEqual({
      overwriteThemeStyling: true,
      cardArrangement: undefined,
      brandColor: { light: "#e11d48" },
    });
    expect(next).not.toBe(survey);
  });

  test("a later in-place change of the form's values leaves the written survey alone", () => {
    const formValues = { brandColor: { light: "#1e40af" } };
    const snapshot = withFormStyling(survey, formValues);

    formValues.brandColor.light = "#e11d48";

    expect(snapshot.styling?.brandColor?.light).toBe("#1e40af");
  });
});
