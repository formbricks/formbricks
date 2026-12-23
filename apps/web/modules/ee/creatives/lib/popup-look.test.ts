import { describe, expect, test } from "vitest";
import { getContrastRatio } from "@formbricks/types/colors";
import { resolveDarkColors } from "@formbricks/types/dark-palette";
import { DEFAULT_POPUP_STYLING } from "./popup";
import {
  fitSurveyStylingToSurface,
  getPopupLook,
  getPopupSectionText,
  getPopupSurveySurface,
} from "./popup-look";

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

describe("getPopupLook: the Pop-up's own texts", () => {
  const DARK_SECTION = section({
    background: { type: "color", color: { light: "#1e293b" } },
    items: [{ type: "headline" }],
  });

  test("fits the Headline and Text to a dark Section colour, light and dark, keeping the frame's elsewhere", () => {
    const { style } = getPopupLook({
      styling: DEFAULT_POPUP_STYLING,
      kitStyling: KIT,
      sections: [section({ items: [{ type: "headline" }] }), DARK_SECTION],
    });

    expect(style.sectionText?.[0]).toBeNull();
    const fitted = style.sectionText?.[1];
    for (const color of [...(fitted?.headline ?? []), ...(fitted?.text ?? [])]) {
      expect(getContrastRatio(color, "#1e293b")).toBeGreaterThanOrEqual(4.5);
    }
    expect(fitted?.headline).toHaveLength(2);
  });

  test("fits to a content background over a photo, and leaves a photo without one, and colours that read, alone", () => {
    const sections = [
      section({
        background: { type: "photo" },
        contentBackground: { light: "#1e3a8a", dark: "#1e3a8a" },
        items: [{ type: "text" }],
      }),
      section({ background: { type: "photo" }, items: [{ type: "text" }] }),
      section({ background: { type: "color", color: { light: "#ffffff" } }, items: [{ type: "text" }] }),
    ];

    const fitted = getPopupSectionText(
      sections,
      getPopupLook({ styling: DEFAULT_POPUP_STYLING, kitStyling: KIT, sections }).style
    );

    expect(fitted?.[0]).not.toBeNull();
    expect(fitted?.slice(1)).toEqual([null, null]);
    expect(
      getPopupLook({ styling: DEFAULT_POPUP_STYLING, kitStyling: KIT, sections: [sections[2]] }).style
    ).not.toHaveProperty("sectionText");
  });

  test("keeps a text colour the author set, unreadable or not", () => {
    const { style } = getPopupLook({
      styling: {
        ...DEFAULT_POPUP_STYLING,
        theme: { ...DEFAULT_POPUP_STYLING.theme, customStyles: true, textColor: { light: "#334155" } },
      },
      kitStyling: KIT,
      sections: [DARK_SECTION],
    });

    expect(style).not.toHaveProperty("sectionText");
  });

  test("carries the kit logo's background colour, only a valid one", () => {
    const look = (logoBackground: string | null) =>
      getPopupLook({ styling: DEFAULT_POPUP_STYLING, kitStyling: KIT, sections: [], logoBackground }).style;

    expect(look("#FFFFFF").logoBackground).toBe("#ffffff");
    expect(look(null)).not.toHaveProperty("logoBackground");
    expect(look("red;x:y")).not.toHaveProperty("logoBackground");
  });
});

describe("fitSurveyStylingToSurface", () => {
  test("a button fill that would vanish on the surface is nudged until it shows, its text fitted to it", () => {
    const fitted = fitSurveyStylingToSurface(
      { buttonBgColor: { light: "#1e40af" }, buttonTextColor: { light: "#ffffff" } },
      { light: "#1e3a8a", dark: "#1e3a8a" }
    );

    for (const appearance of ["light", "dark"] as const) {
      const fill = fitted.buttonBgColor?.[appearance] ?? "";
      expect(getContrastRatio(fill, "#1e3a8a")).toBeGreaterThanOrEqual(3);
      expect(getContrastRatio(fitted.buttonTextColor?.[appearance] ?? "", fill)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("a nudged button fill without a kit text colour gets a label that reads on it (AA)", () => {
    // Johannes' review, point 1: lifted to show on a dark Pop-up, the fill turned mid-tone and white sat on
    // it at about 4.1:1, so the button looked disabled.
    for (const surface of ["#0d1426", "#004b73", "#1e293b", "#3f1d38"]) {
      const fitted = fitSurveyStylingToSurface({}, { light: surface, dark: surface });

      for (const appearance of ["light", "dark"] as const) {
        const fill = fitted.buttonBgColor?.[appearance] ?? "";
        expect(getContrastRatio(fill, surface)).toBeGreaterThanOrEqual(3);
        expect(
          getContrastRatio(fitted.buttonTextColor?.[appearance] ?? "", fill),
          `label on ${fill} (${surface}, ${appearance})`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  test("a button fill that shows on the surface is left as the kit set it", () => {
    const kit = { buttonBgColor: { light: "#1e40af" } };

    expect(fitSurveyStylingToSurface(kit, { light: "#ffffff", dark: "#ffffff" })).not.toHaveProperty(
      "buttonBgColor.dark"
    );
  });

  test("a progress indicator its dark track would hide is nudged until it shows; one that shows is kept", () => {
    const kit = { brandColor: { light: "#1e40af" }, progressIndicatorBgColor: { light: "#1e40af" } };
    const fitted = fitSurveyStylingToSurface(kit, { light: "#ffffff", dark: "#0d1426" });
    const darkTrack = resolveDarkColors(kit).progressTrackBgColor ?? "";

    expect(getContrastRatio("#1e40af", darkTrack)).toBeLessThan(3);
    expect(getContrastRatio(fitted.progressIndicatorBgColor?.dark ?? "", darkTrack)).toBeGreaterThanOrEqual(
      3
    );
    // In light it already shows on its light track: kept as the kit set it.
    expect(fitted.progressIndicatorBgColor?.light).toBe("#1e40af");
    // Fitted when the kit hides the bar too: a survey's own setting can show it inside the Pop-up.
    expect(
      fitSurveyStylingToSurface({ ...kit, hideProgressBar: true }, { light: "#ffffff", dark: "#0d1426" })
        .progressIndicatorBgColor
    ).toEqual(fitted.progressIndicatorBgColor);
  });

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
      // The surface looks the same in dark: so do the texts on it, as the Pop-up's own Headline does.
      expect(color?.dark).toBe(color?.light);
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
