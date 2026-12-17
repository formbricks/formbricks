import { describe, expect, test } from "vitest";
import { getContrastRatio } from "@formbricks/types/colors";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import {
  adjustForContrast,
  getContrastAdjustment,
  getContrastFixes,
  getKitContrastWarnings as getWarningsWithDirection,
  measureContrast,
} from "./contrast";

// The checks below are about what is measured; the direction has its own test.
const getKitContrastWarnings = (styling: TWorkspaceStyling) =>
  getWarningsWithDirection(styling).map(({ direction: _direction, ...warning }) => warning);

// A readable kit: a mid-blue brand (3.7 : 1 on white, 4.4 : 1 on its derived dark card), dark text on
// a white card, dark button text.
const readable: TWorkspaceStyling = {
  allowStyleOverwrite: true,
  brandColor: { light: "#3b82f6" },
  cardBackgroundColor: { light: "#ffffff" },
  elementHeadlineColor: { light: "#0f172a" },
  elementDescriptionColor: { light: "#0f172a" },
  buttonBgColor: { light: "#3b82f6" },
  buttonTextColor: { light: "#0f172a" },
  inputBgColor: { light: "#ffffff" },
  inputTextColor: { light: "#0f172a" },
};

describe("getKitContrastWarnings", () => {
  test("a readable kit has no warnings in Light or Dark", () => {
    expect(getKitContrastWarnings(readable)).toEqual([]);
  });

  test("a light text color below 4.5 : 1 on the card warns in Light, rounded down", () => {
    // #8c8c8c on white is 3.36 : 1 (the mock's "Description · Light 3.4 : 1" reads 3.3 rounded down).
    const warnings = getKitContrastWarnings({
      ...readable,
      elementDescriptionColor: { light: "#8c8c8c" },
    });
    expect(warnings).toEqual([
      { key: "elementDescriptionColor", appearance: "light", against: "card", ratio: 3.3, minimum: 4.5 },
    ]);
  });

  test("a dark override below 4.5 : 1 on the dark card warns in Dark only", () => {
    // #1f2937 on #111827 is 1.21 : 1; the light headline stays readable.
    const warnings = getKitContrastWarnings({
      ...readable,
      elementHeadlineColor: { light: "#0f172a", dark: "#1f2937" },
      cardBackgroundColor: { light: "#ffffff", dark: "#111827" },
    });
    expect(warnings).toEqual([
      { key: "elementHeadlineColor", appearance: "dark", against: "card", ratio: 1.2, minimum: 4.5 },
    ]);
  });

  test("button, input and option text are measured against their own surface", () => {
    const warnings = getKitContrastWarnings({
      ...readable,
      // #1e3a8a on #1e40af is 1.19 : 1, in both appearances: button colors keep their light value in dark.
      // (#1e40af on the white card clears 3 : 1; on the dark card it is a fill warning of its own.)
      buttonBgColor: { light: "#1e40af" },
      buttonTextColor: { light: "#1e3a8a" },
      // #94a3b8 on white is 2.56 : 1; in dark both derive and stay readable.
      inputTextColor: { light: "#94a3b8" },
      // An unset option background is the renderer's white.
      optionLabelColor: { light: "#94a3b8" },
    });
    expect(warnings).toEqual([
      { key: "inputTextColor", appearance: "light", against: "input", ratio: 2.5, minimum: 4.5 },
      { key: "optionLabelColor", appearance: "light", against: "option", ratio: 2.5, minimum: 4.5 },
      { key: "buttonTextColor", appearance: "light", against: "button", ratio: 1.1, minimum: 4.5 },
      // About 1.99 : 1 on the card derived from #3b82f6 (≈ #101b2d).
      { key: "buttonBgColor", appearance: "dark", against: "card", ratio: 1.9, minimum: 3 },
      { key: "buttonTextColor", appearance: "dark", against: "button", ratio: 1.1, minimum: 4.5 },
    ]);
  });

  test("brand, button and progress fills need 3 : 1 on the card, one warning per color typed", () => {
    // #fde68a on white is 1.24 : 1. The button and indicator in the brand color add no warning of their
    // own; on the dark card the pale brand is easy to see.
    const brand = getKitContrastWarnings({
      ...readable,
      brandColor: { light: "#fde68a" },
      buttonBgColor: { light: "#fde68a" },
      buttonTextColor: { light: "#0f172a" },
      progressIndicatorBgColor: { light: "#fde68a" },
    });
    expect(brand).toEqual([
      { key: "brandColor", appearance: "light", against: "card", ratio: 1.2, minimum: 3 },
    ]);

    const indicator = { ...readable, progressIndicatorBgColor: { light: "#fde68a" } };
    expect(getKitContrastWarnings(indicator)).toEqual([
      { key: "progressIndicatorBgColor", appearance: "light", against: "card", ratio: 1.2, minimum: 3 },
    ]);
    // A hidden progress bar has nothing to see.
    expect(getKitContrastWarnings({ ...indicator, hideProgressBar: true })).toEqual([]);
  });

  test("a typed footer link color is checked on the page background, in Light only", () => {
    // #e2e8f0 on white is 1.23 : 1. The background has no dark version, so there is no Dark entry.
    const footer = {
      ...readable,
      background: { bg: "#ffffff", bgType: "color" as const, brightness: 100 },
      footerLinkColor: { light: "#e2e8f0" },
    };
    expect(getKitContrastWarnings(footer)).toEqual([
      { key: "footerLinkColor", appearance: "light", against: "background", ratio: 1.2, minimum: 4.5 },
    ]);
    // Unset, the footer picks a readable color itself.
    expect(getKitContrastWarnings({ ...footer, footerLinkColor: undefined })).toEqual([]);
  });

  // ENG-7669: "Background has no dark version, so it is checked in Light only." A cardless link survey has
  // no card: its text and fills sit on the page background, so in Light they are measured there.
  test("a cardless link survey checks its text and fills on the page background, in Light only", () => {
    const cardless: TWorkspaceStyling = {
      ...readable,
      cardArrangement: { linkSurveys: "cardless", appSurveys: "straight" },
      background: { bg: "#0f172a", bgType: "color", brightness: 100 },
    };

    const warnings = getKitContrastWarnings(cardless).filter((warning) => warning.against === "background");

    // #0f172a text on a #0f172a page is 1 : 1; the #3b82f6 brand on it is 4.6 : 1, above 3 : 1.
    expect(warnings).toEqual([
      { key: "elementHeadlineColor", appearance: "light", against: "background", ratio: 1, minimum: 4.5 },
      { key: "elementDescriptionColor", appearance: "light", against: "background", ratio: 1, minimum: 4.5 },
    ]);
    // With a card, the text sits on the card instead.
    expect(
      getKitContrastWarnings({
        ...cardless,
        cardArrangement: { linkSurveys: "simple", appSurveys: "straight" },
      }).filter((warning) => warning.against === "background")
    ).toEqual([]);
  });

  // The footer's white backdrop sits behind the footer links only; cardless content is on the page itself.
  test("a cardless link survey on an image, animation or upload is not measured: its page color is unknown", () => {
    for (const bgType of ["image", "animation", "upload"] as const) {
      const warnings = getKitContrastWarnings({
        ...readable,
        elementHeadlineColor: { light: "#ffffff" },
        cardArrangement: { linkSurveys: "cardless", appSurveys: "straight" },
        background: { bg: "https://cdn.example.com/dark.jpg", bgType, brightness: 100 },
      }).filter((warning) => warning.against === "background");
      expect(warnings).toEqual([]);
    }
  });

  test("a cardless link survey without a background is measured on the renderer's gray page", () => {
    // #6b7280 is 4.8 : 1 on white but 3.9 : 1 on the slate-200 page.
    const warnings = getKitContrastWarnings({
      ...readable,
      elementHeadlineColor: { light: "#6b7280" },
      cardArrangement: { linkSurveys: "cardless", appSurveys: "straight" },
    }).filter((warning) => warning.against === "background");
    expect(warnings).toContainEqual({
      key: "elementHeadlineColor",
      appearance: "light",
      against: "background",
      ratio: 3.9,
      minimum: 4.5,
    });
  });
});

describe("contrast direction", () => {
  test("a color lighter than a light surface has to get darker, one on a dark surface lighter", () => {
    const warnings = getWarningsWithDirection({
      ...readable,
      elementDescriptionColor: { light: "#8c8c8c" },
      elementHeadlineColor: { light: "#0f172a", dark: "#1f2937" },
      cardBackgroundColor: { light: "#ffffff", dark: "#111827" },
    });
    expect(warnings.map(({ key, appearance, direction }) => ({ key, appearance, direction }))).toEqual([
      { key: "elementDescriptionColor", appearance: "light", direction: "darker" },
      { key: "elementHeadlineColor", appearance: "dark", direction: "lighter" },
    ]);
  });
});

describe("measureContrast", () => {
  test("a color that reads is not measured", () => {
    expect(measureContrast("#0f172a", "#ffffff", 4.5)).toBeNull();
  });

  test("a light gray on white has to get darker, a dark text on a dark card lighter", () => {
    expect(measureContrast("#8c8c8c", "#ffffff", 4.5)).toEqual({
      ratio: 3.3,
      minimum: 4.5,
      direction: "darker",
    });
    expect(measureContrast("#1f2937", "#111827", 4.5)?.direction).toBe("lighter");
  });

  test("a pale text on a yellow brand has to get darker, as even white stays below the minimum", () => {
    // #fef9c3 is lighter than #fde047, but white on it is only about 1.3 : 1; black is about 16 : 1.
    expect(measureContrast("#fef9c3", "#fde047", 4.5)?.direction).toBe("darker");
  });

  test("when neither way reaches the minimum, the way that gets closest", () => {
    // On #777777 white reaches 4.5 : 1 and black 4.7 : 1, both below 7 : 1: black gets closer.
    expect(measureContrast("#808080", "#777777", 7)?.direction).toBe("darker");
    // On #707070 white reaches 5 : 1 and black 4.2 : 1: white gets closer.
    expect(measureContrast("#6a6a6a", "#707070", 7)?.direction).toBe("lighter");
  });
});

describe("adjustForContrast", () => {
  test("darkens a light gray just past 4.5 : 1 on white, and leaves a readable color alone", () => {
    const adjusted = adjustForContrast("#8c8c8c", "#ffffff", 4.5);
    expect(getContrastRatio(adjusted, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    // Only just: a step lighter would fail again.
    expect(getContrastRatio(adjusted, "#ffffff")).toBeLessThan(4.8);
    expect(adjustForContrast("#0f172a", "#ffffff", 4.5)).toBe("#0f172a");
  });

  test("keeps the hue: an amber brand stays amber, only darker", () => {
    const adjusted = adjustForContrast("#fcd34d", "#ffffff", 3);
    expect(getContrastRatio(adjusted, "#ffffff")).toBeGreaterThanOrEqual(3);
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(adjusted.slice(i, i + 2), 16));
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
  });

  test("lightens a dark text on a dark card", () => {
    const adjusted = adjustForContrast("#1f2937", "#111827", 4.5);
    expect(getContrastRatio(adjusted, "#111827")).toBeGreaterThanOrEqual(4.5);
  });
});

describe("getContrastFixes", () => {
  test("the fixed kit has no warnings left, Light values in light and overrides in dark", () => {
    const styling: TWorkspaceStyling = {
      ...readable,
      brandColor: { light: "#fcd34d" },
      buttonBgColor: { light: "#fcd34d" },
      elementDescriptionColor: { light: "#8c8c8c" },
      elementHeadlineColor: { light: "#0f172a", dark: "#1f2937" },
      cardBackgroundColor: { light: "#ffffff", dark: "#111827" },
    };
    const fixes = getContrastFixes(styling);
    expect(fixes.map(({ path }) => path).sort()).toEqual(
      [
        "brandColor.light",
        "buttonBgColor.light",
        "elementDescriptionColor.light",
        "elementHeadlineColor.dark",
      ].sort()
    );
    // The button in the brand color moves with the brand.
    const brandFix = fixes.find(({ path }) => path === "brandColor.light")?.color;
    expect(fixes.find(({ path }) => path === "buttonBgColor.light")?.color).toBe(brandFix);

    const fixed = structuredClone(styling) as unknown as Record<string, Record<string, string>>;
    for (const { path, color } of fixes) {
      const [key, appearance] = path.split(".");
      fixed[key] = { ...fixed[key], [appearance]: color };
    }
    expect(getWarningsWithDirection(fixed as unknown as TWorkspaceStyling)).toEqual([]);
  });

  test("leaves a Dark warning on the shared brand color: it has one value for both appearances", () => {
    expect(
      getContrastFixes({ ...readable, brandColor: { light: "#1e3a8a" }, buttonBgColor: undefined }).every(
        ({ path }) => path !== "brandColor.dark"
      )
    ).toBe(true);
  });
});

describe("getContrastAdjustment", () => {
  // A navy brand: readable on the white card, too dark on the dark card. The button's text is white,
  // so the only warning is the brand color's in Dark.
  const navyBrand: TWorkspaceStyling = {
    ...readable,
    brandColor: { light: "#1e3a8a" },
    buttonBgColor: undefined,
    buttonTextColor: { light: "#ffffff" },
  };
  const greyDescription: TWorkspaceStyling["elementDescriptionColor"] = { light: "#8c8c8c" };

  test("offers no adjustment when only the brand color's Dark warning is left, and leaves it to the user", () => {
    expect(getWarningsWithDirection(navyBrand).map(({ key, appearance }) => `${key}.${appearance}`)).toEqual([
      "brandColor.dark",
    ]);
    expect(getContrastAdjustment(navyBrand)).toEqual({ canAdjust: false, isBrandColorLeft: true });
  });

  test("offers the adjustment while it has a color to change, and says what it leaves", () => {
    expect(getContrastAdjustment({ ...readable, elementDescriptionColor: greyDescription })).toEqual({
      canAdjust: true,
      isBrandColorLeft: false,
    });
    expect(getContrastAdjustment({ ...navyBrand, elementDescriptionColor: greyDescription })).toEqual({
      canAdjust: true,
      isBrandColorLeft: true,
    });
  });

  test("offers nothing for a readable kit", () => {
    expect(getContrastAdjustment(readable)).toEqual({ canAdjust: false, isBrandColorLeft: false });
  });
});
