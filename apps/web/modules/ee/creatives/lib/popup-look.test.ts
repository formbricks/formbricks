import { describe, expect, test } from "vitest";
import { getContrastRatio } from "@formbricks/types/colors";
import { DEFAULT_POPUP_STYLING } from "./popup";
import { fitSurveyStylingToSurface, getPopupLook, getPopupSurveySurface } from "./popup-look";

/**
 * The one look computation the website payload and the editor preview share, so a Pop-up and its survey
 * look the same on the site as in the preview.
 */

const KIT = {
  cardBackgroundColor: { light: "#ffffff" },
  elementHeadlineColor: { light: "#142a72" },
  elementDescriptionColor: { light: "#142a72" },
};

const section = (
  overrides: Partial<Parameters<typeof getPopupSurveySurface>[0][number]> = {}
): Parameters<typeof getPopupSurveySurface>[0][number] => ({
  background: { type: "none" },
  contentBackground: null,
  items: [{ type: "survey" }],
  ...overrides,
});

describe("getPopupSurveySurface", () => {
  const frame = getPopupLook({ styling: DEFAULT_POPUP_STYLING, kitStyling: KIT, sections: [] }).style.frame;

  test("the survey sits on its Section's content background, else the Section's colour, else the frame", () => {
    expect(getPopupSurveySurface([section({ contentBackground: { light: "#fef3c7" } })], frame)).toEqual({
      light: "#fef3c7",
      dark: "#fef3c7",
    });
    expect(
      getPopupSurveySurface(
        [section({ background: { type: "color", color: { light: "#0f172a", dark: "#020617" } } })],
        frame
      )
    ).toEqual({ light: "#0f172a", dark: "#020617" });
    expect(getPopupSurveySurface([section()], frame)).toEqual({
      light: frame.light.backgroundColor,
      dark: frame.dark.backgroundColor,
    });
  });

  test("on a photo without a content background, or without a Survey item, there is no surface to fit to", () => {
    expect(getPopupSurveySurface([section({ background: { type: "photo" } })], frame)).toBeNull();
    expect(getPopupSurveySurface([section({ items: [{ type: "headline" }] })], frame)).toBeNull();
  });
});

describe("getPopupLook", () => {
  test("draws the survey in the kit fitted to the dark Section it sits in, the frame in the kit", () => {
    const { style, surveyStyling } = getPopupLook({
      styling: DEFAULT_POPUP_STYLING,
      kitStyling: KIT,
      sections: [section({ background: { type: "color", color: { light: "#0f172a" } } })],
    });

    expect(style.frame.light.backgroundColor).toBe("#ffffff");
    expect(surveyStyling.cardBackgroundColor).toEqual({ light: "#0f172a", dark: "#0f172a" });
    expect(
      getContrastRatio(surveyStyling.elementHeadlineColor?.light ?? "", "#0f172a")
    ).toBeGreaterThanOrEqual(4.5);
  });
});

describe("fitSurveyStylingToSurface", () => {
  test("question texts that would not read on the Pop-up's surface are made readable, light and dark", () => {
    const fitted = fitSurveyStylingToSurface(
      { elementHeadlineColor: { light: "#1e2a5a" }, elementDescriptionColor: { light: "#334155" } },
      { light: "#0f172a", dark: "#0f172a" }
    );

    expect(fitted.cardBackgroundColor).toEqual({ light: "#0f172a", dark: "#0f172a" });
    for (const key of [
      "elementHeadlineColor",
      "elementDescriptionColor",
      "elementUpperLabelColor",
    ] as const) {
      const color = fitted[key];
      expect(getContrastRatio(color?.light ?? "", "#0f172a")).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(color?.dark ?? "", "#0f172a")).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("a colour that already reads is kept as the kit set it", () => {
    const fitted = fitSurveyStylingToSurface(
      { elementHeadlineColor: { light: "#1e2a5a" } },
      { light: "#ffffff", dark: "#0b0f17" }
    );

    expect(fitted.elementHeadlineColor?.light).toBe("#1e2a5a");
  });

  test("on a photo the kit's theme stays as it is", () => {
    const kit = { elementHeadlineColor: { light: "#1e2a5a" } };

    expect(fitSurveyStylingToSurface(kit, null)).toBe(kit);
  });
});
