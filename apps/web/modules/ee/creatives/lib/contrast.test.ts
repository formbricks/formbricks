import { describe, expect, test } from "vitest";
import type {
  TCreativeColors,
  TCreativeElementStyle,
  TCreativeStyle,
  TPopupSectionText,
  TPopupStyle,
} from "@formbricks/creatives";
import { getCreativeContrastWarning, getPopupContrastWarning } from "./contrast";

const SIZE = { fontSize: 14, paddingX: 16, paddingY: 8 };

const styleWith = (light: TCreativeColors, dark: TCreativeColors): TCreativeStyle => {
  const element: TCreativeElementStyle = {
    light,
    dark,
    desktop: SIZE,
    phone: SIZE,
    borderRadius: 8,
    fontWeight: 600,
  };
  return { element, button: null, pageFont: false, customCss: null };
};

const colors = (backgroundColor: string, textColor: string): TCreativeColors => ({
  backgroundColor,
  textColor,
  borderColor: null,
});

describe("contrast warning", () => {
  test("readable text in the appearance being edited raises nothing", () => {
    // White on blue-800 is 8.7:1, slate-900 on white 17.9:1.
    const style = styleWith(colors("#1e40af", "#ffffff"), colors("#ffffff", "#0f172a"));

    expect(getCreativeContrastWarning(style, "light")).toBeNull();
    expect(getCreativeContrastWarning(style, "dark")).toBeNull();
  });

  test("checks only the appearance being edited, rounded down", () => {
    // White on amber-500 is 2.15:1 in light; dark keeps a readable pair.
    const style = styleWith(colors("#f59e0b", "#ffffff"), colors("#1e40af", "#ffffff"));

    expect(getCreativeContrastWarning(style, "light")).toEqual({ appearance: "light", ratio: 2.1 });
    expect(getCreativeContrastWarning(style, "dark")).toBeNull();
  });

  test("a poor dark pair is flagged while editing dark only", () => {
    const style = styleWith(colors("#ffffff", "#0f172a"), colors("#0f172a", "#334155"));

    expect(getCreativeContrastWarning(style, "light")).toBeNull();
    expect(getCreativeContrastWarning(style, "dark")).toEqual({ appearance: "dark", ratio: 1.7 });
  });

  test("4.5:1 is the line: #767676 on white passes, #777777 (4.48:1) does not and never reads as 4.5", () => {
    expect(
      getCreativeContrastWarning(
        styleWith(colors("#ffffff", "#767676"), colors("#ffffff", "#767676")),
        "dark"
      )
    ).toBeNull();
    expect(
      getCreativeContrastWarning(
        styleWith(colors("#1e40af", "#ffffff"), colors("#ffffff", "#777777")),
        "dark"
      )
    ).toEqual({ appearance: "dark", ratio: 4.4 });
  });
});

describe("Pop-up contrast warning", () => {
  const popupStyle = (
    background: string,
    headline: string,
    text: string
  ): Pick<TPopupStyle, "frame" | "headline" | "text" | "sectionText"> => ({
    frame: {
      light: colors(background, text),
      dark: colors("#0f172a", "#f8fafc"),
      borderRadius: 8,
      padding: { desktop: 24, phone: 16 },
    },
    headline: { light: headline, dark: "#f8fafc", fontSize: 24, fontWeight: 700 },
    text: { light: text, dark: "#f8fafc", fontSize: 16, fontWeight: 400 },
  });

  const plain = (...types: string[]) => ({
    background: { type: "none" as const },
    contentBackground: null,
    items: types.map((type) => ({ type })),
  });

  test("flags white text on pale blue, the lower of Headline and Text", () => {
    // slate-50 on blue-100 is about 1.2:1.
    const sections = [plain("headline", "text")];
    expect(
      getPopupContrastWarning(popupStyle("#dbeafe", "#0f172a", "#f8fafc"), sections, "light")
    ).toMatchObject({ appearance: "light" });
    expect(getPopupContrastWarning(popupStyle("#dbeafe", "#0f172a", "#f8fafc"), sections, "dark")).toBeNull();
  });

  test("readable Headline and Text raise nothing", () => {
    const sections = [plain("headline", "text")];
    expect(
      getPopupContrastWarning(popupStyle("#ffffff", "#0f172a", "#334155"), sections, "light")
    ).toBeNull();
  });

  test("checks only text the Pop-up has: no Text, or a Section with neither, raises nothing", () => {
    const style = popupStyle("#dbeafe", "#0f172a", "#f8fafc");

    expect(getPopupContrastWarning(style, [plain("headline")], "light")).toBeNull();
    expect(getPopupContrastWarning(style, [plain("image", "survey")], "light")).toBeNull();
    // An Image-only coloured Section has nothing to read either.
    const colourImage = {
      ...plain("image"),
      background: { type: "color" as const, color: { light: "#ffffff" } },
    };
    expect(getPopupContrastWarning(style, [colourImage], "light")).toBeNull();
  });

  test("checks the texts on a Section's content background too, as drawn there", () => {
    const style = popupStyle("#0f172a", "#f8fafc", "#f8fafc");
    const section = {
      background: { type: "none" as const },
      contentBackground: { light: "#dbeafe", dark: null },
      items: [{ type: "headline" }],
    };

    expect(getPopupContrastWarning(style, [plain("headline")], "light")).toBeNull();
    expect(getPopupContrastWarning(style, [section], "light")).toMatchObject({ appearance: "light" });
    // Fitted where the author left the text colour to the kit: what is drawn reads.
    const navy: TPopupSectionText = { headline: ["#0f172a", "#0f172a"], text: ["#0f172a", "#0f172a"] };
    const fitted = { ...style, sectionText: [navy] };
    expect(getPopupContrastWarning(fitted, [section], "light")).toBeNull();
  });

  test("in dark, checks the light text colours on a surface whose dark value is its light one, as drawn", () => {
    // Black light texts and white dark texts on a Section that is white in both appearances.
    const style = popupStyle("#ffffff", "#000000", "#000000");
    const white = {
      background: { type: "color" as const, color: { light: "#ffffff", dark: "#ffffff" } },
      contentBackground: null,
      items: [{ type: "headline" }, { type: "text" }],
    };

    expect(getPopupContrastWarning(style, [white], "dark")).toBeNull();
    const reversed = { ...style, headline: { ...style.headline, light: "#ffffff", dark: "#000000" } };
    expect(getPopupContrastWarning(reversed, [white], "dark")).toEqual({ appearance: "dark", ratio: 1 });
  });
});
