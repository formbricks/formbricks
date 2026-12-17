import { describe, expect, test } from "vitest";
import { resolveSurveyLook } from "@/modules/survey/lib/survey-look";
import { getKitResetStyling } from "./kit-reset-styling";

const kitStyling = {
  allowStyleOverwrite: true,
  brandColor: { light: "#111111" },
  cardBackgroundColor: { light: "#eeeeee" },
};

describe("getKitResetStyling", () => {
  test("turns the survey's custom styling off and seeds the form with the kit's values", () => {
    expect(getKitResetStyling(kitStyling)).toEqual({
      brandColor: { light: "#111111" },
      cardBackgroundColor: { light: "#eeeeee" },
      overwriteThemeStyling: false,
    });
  });

  test("a survey reset to its kit renders the kit's later edits, not a copy of the kit (ENG-8127)", () => {
    const surveyStyling = getKitResetStyling(kitStyling);
    const editedKitStyling = {
      ...kitStyling,
      brandColor: { light: "#00aa00" },
      cardBackgroundColor: { light: "#ffffff" },
    };

    const look = resolveSurveyLook({
      kit: { styling: editedKitStyling },
      survey: { styling: surveyStyling },
    });

    expect(look.isSurveyStylingApplied).toBe(false);
    expect(look.styling.brandColor).toEqual({ light: "#00aa00" });
    expect(look.styling.cardBackgroundColor).toEqual({ light: "#ffffff" });
  });

  test("a workspace without kit styling still resets to the kit", () => {
    expect(getKitResetStyling(null)).toEqual({ overwriteThemeStyling: false });
  });
});
