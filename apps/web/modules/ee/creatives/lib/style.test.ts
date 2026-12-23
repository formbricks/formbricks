import { describe, expect, test } from "vitest";
import type { BannerThemeZodType, FeedbackButtonThemeZodType } from "@formbricks/api-v3-schemas";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import { DEFAULT_CREATIVE_STYLING } from "./creative";
import { DEFAULT_POPUP_STYLING } from "./popup";
import {
  type TCreativeStyleSource,
  type TPopupStyleSource,
  getAppliedCustomCssSource,
  getCreativeStyle,
  getPopupStyle,
} from "./style";

const WORKSPACE: TWorkspaceStyling = {
  allowStyleOverwrite: true,
  brandColor: { light: "#0b5394" },
  buttonBgColor: { light: "#0b5394" },
  buttonTextColor: { light: "#ffffff" },
  buttonBorderRadius: 4,
  buttonFontSize: 15,
  buttonFontWeight: 600,
  buttonPaddingX: 20,
  buttonPaddingY: 10,
  cardBackgroundColor: { light: "#fafafa" },
  cardBorderColor: { light: "#cccccc" },
  elementHeadlineColor: { light: "#222222" },
  elementHeadlineFontSize: 17,
  elementHeadlineFontWeight: 500,
};

const buttonTheme: FeedbackButtonThemeZodType = DEFAULT_CREATIVE_STYLING.feedbackButton.theme;
const bannerTheme: BannerThemeZodType = DEFAULT_CREATIVE_STYLING.banner.theme;

const feedbackButton = (theme: Partial<FeedbackButtonThemeZodType> = {}): TCreativeStyleSource => ({
  type: "feedbackButton",
  styling: { theme: { ...buttonTheme, ...theme } },
});

const banner = (theme: Partial<BannerThemeZodType> = {}): TCreativeStyleSource => ({
  type: "banner",
  styling: { theme: { ...bannerTheme, ...theme } },
});

describe("getCreativeStyle", () => {
  describe("without custom styles", () => {
    test("a feedback button looks like the workspace's survey Next button", () => {
      const { element, button } = getCreativeStyle(feedbackButton(), WORKSPACE);

      expect(element.light).toEqual({ backgroundColor: "#0b5394", textColor: "#ffffff", borderColor: null });
      expect(element.desktop).toEqual({ fontSize: 15, paddingX: 20, paddingY: 10 });
      expect(element.phone).toEqual(element.desktop);
      expect(element.borderRadius).toBe(4);
      expect(element.fontWeight).toBe(600);
      expect(button).toBeNull();
    });

    test("a token the workspace never set uses the Look & Feel default", () => {
      const { element } = getCreativeStyle(feedbackButton(), { allowStyleOverwrite: true });

      expect(element.light).toEqual({ backgroundColor: "#1e40af", textColor: "#ffffff", borderColor: null });
      expect(element.desktop).toEqual({ fontSize: 16, paddingX: 12, paddingY: 12 });
      expect(element.borderRadius).toBe(8);
      expect(element.fontWeight).toBe(500);
    });

    test("reads stored dimensions as px and ignores values it can't draw", () => {
      const { element } = getCreativeStyle(feedbackButton(), {
        allowStyleOverwrite: true,
        buttonFontSize: "18px",
        buttonPaddingX: "14",
        buttonPaddingY: "1rem",
        buttonFontWeight: "bold",
        buttonBgColor: { light: "red;} body{display:none" },
      });

      expect(element.desktop).toEqual({ fontSize: 18, paddingX: 14, paddingY: 12 });
      expect(element.fontWeight).toBe(700);
      expect(element.light.backgroundColor).toBe("#1e40af");
    });

    test("a button colour without a text colour gets readable text, as in the survey", () => {
      const { element } = getCreativeStyle(feedbackButton(), {
        allowStyleOverwrite: true,
        buttonBgColor: { light: "#fde047" },
      });

      expect(element.light.textColor).toBe("#0f172a");
    });

    test("a banner looks like the workspace's survey card, with the survey button inside", () => {
      const { element, button } = getCreativeStyle(banner(), WORKSPACE);

      expect(element.light).toEqual({
        backgroundColor: "#fafafa",
        textColor: "#222222",
        borderColor: "#cccccc",
      });
      expect(element.desktop.fontSize).toBe(17);
      expect(element.borderRadius).toBe(0);
      expect(button?.light).toEqual({ backgroundColor: "#0b5394", textColor: "#ffffff", borderColor: null });
      expect(button?.desktop).toEqual({ fontSize: 15, paddingX: 20, paddingY: 10 });
    });

    test("ignores the custom style values while the switch is off", () => {
      const { element } = getCreativeStyle(
        feedbackButton({ customStyles: false, backgroundColor: { light: "#ff0000" }, borderRadius: 20 }),
        WORKSPACE
      );

      expect(element.light.backgroundColor).toBe("#0b5394");
      expect(element.borderRadius).toBe(4);
    });
  });

  describe("dark appearance", () => {
    test("a feedback button keeps the workspace's button colours, as the survey does", () => {
      const { element } = getCreativeStyle(feedbackButton(), WORKSPACE);

      expect(element.dark).toEqual(element.light);
    });

    test("uses the dark button colours the workspace set", () => {
      const { element } = getCreativeStyle(feedbackButton(), {
        ...WORKSPACE,
        buttonBgColor: { light: "#0b5394", dark: "#93c5fd" },
        buttonTextColor: { light: "#ffffff", dark: "#0f172a" },
      });

      expect(element.dark).toEqual({ backgroundColor: "#93c5fd", textColor: "#0f172a", borderColor: null });
    });

    test("a banner takes the survey card's dark colours", () => {
      const { element } = getCreativeStyle(banner(), {
        ...WORKSPACE,
        cardBackgroundColor: { light: "#fafafa", dark: "#111827" },
        cardBorderColor: { light: "#cccccc", dark: "#374151" },
        elementHeadlineColor: { light: "#222222", dark: "#f9fafb" },
      });

      expect(element.dark).toEqual({
        backgroundColor: "#111827",
        textColor: "#f9fafb",
        borderColor: "#374151",
      });
    });

    test("derives the banner's dark colours from the brand when the workspace set none", () => {
      const { element } = getCreativeStyle(banner(), WORKSPACE);

      expect(element.dark.backgroundColor).not.toBe(element.light.backgroundColor);
      expect(element.dark.textColor).not.toBe(element.light.textColor);
    });
  });

  describe("with custom styles", () => {
    test("overrides colours, shape and size field by field", () => {
      const { element } = getCreativeStyle(
        feedbackButton({
          customStyles: true,
          borderColor: { light: "#000000" },
          borderRadius: 0,
          fontWeight: 700,
          fontSize: { desktop: 18, phone: null },
          paddingX: { desktop: null, phone: 8 },
          paddingY: { desktop: 6, phone: 4 },
        }),
        WORKSPACE
      );

      expect(element.light).toEqual({
        backgroundColor: "#0b5394",
        textColor: "#ffffff",
        borderColor: "#000000",
      });
      expect(element.borderRadius).toBe(0);
      expect(element.fontWeight).toBe(700);
      expect(element.desktop).toEqual({ fontSize: 18, paddingX: 20, paddingY: 6 });
      expect(element.phone).toEqual({ fontSize: 18, paddingX: 8, paddingY: 4 });
    });

    test("a background without a text colour gets readable text", () => {
      const { element } = getCreativeStyle(
        banner({ customStyles: true, backgroundColor: { light: "#7f1d1d" } }),
        WORKSPACE
      );

      expect(element.light.textColor).toBe("#ffffff");
    });

    test("a background or text colour the author set keeps its pair in dark", () => {
      const { element } = getCreativeStyle(
        banner({
          customStyles: true,
          backgroundColor: { light: "#fef3c7" },
          textColor: { light: "#78350f" },
        }),
        { ...WORKSPACE, cardBackgroundColor: { light: "#fafafa", dark: "#111827" } }
      );

      expect(element.dark.backgroundColor).toBe("#fef3c7");
      expect(element.dark.textColor).toBe("#78350f");
    });

    test("a border colour the author set applies in dark too, while untouched colours follow the dark card", () => {
      const { element } = getCreativeStyle(
        banner({ customStyles: true, borderColor: { light: "#b91c1c" } }),
        {
          ...WORKSPACE,
          cardBackgroundColor: { light: "#fafafa", dark: "#111827" },
        }
      );

      expect(element.dark).toEqual(
        expect.objectContaining({ backgroundColor: "#111827", borderColor: "#b91c1c" })
      );
    });

    test("a dark value the author set applies in dark, and only there", () => {
      const { element } = getCreativeStyle(
        feedbackButton({
          customStyles: true,
          backgroundColor: { light: "#1e3a8a", dark: "#bfdbfe" },
          textColor: { light: "#ffffff", dark: "#0f172a" },
          borderColor: { light: "#000000", dark: "#93c5fd" },
        }),
        WORKSPACE
      );

      expect(element.light).toEqual({
        backgroundColor: "#1e3a8a",
        textColor: "#ffffff",
        borderColor: "#000000",
      });
      expect(element.dark).toEqual({
        backgroundColor: "#bfdbfe",
        textColor: "#0f172a",
        borderColor: "#93c5fd",
      });
    });

    test("a dark background without any text colour gets readable text on the dark background", () => {
      const { element } = getCreativeStyle(
        banner({ customStyles: true, backgroundColor: { light: "#fef3c7", dark: "#1e293b" } }),
        WORKSPACE
      );

      expect(element.light.textColor).toBe("#0f172a");
      expect(element.dark).toEqual(
        expect.objectContaining({ backgroundColor: "#1e293b", textColor: "#ffffff" })
      );
    });

    test("a text colour without a dark value keeps its light value on a dark background", () => {
      const { element } = getCreativeStyle(
        banner({
          customStyles: true,
          backgroundColor: { light: "#ffffff", dark: "#1e293b" },
          textColor: { light: "#334155" },
        }),
        WORKSPACE
      );

      expect(element.dark.textColor).toBe("#334155");
    });

    test("an explicit `dark: null` derives dark as if it were absent", () => {
      const absent = getCreativeStyle(
        banner({ customStyles: true, backgroundColor: { light: "#7f1d1d" } }),
        WORKSPACE
      );
      const cleared = getCreativeStyle(
        banner({ customStyles: true, backgroundColor: { light: "#7f1d1d", dark: null } }),
        WORKSPACE
      );

      expect(cleared.element.dark).toEqual(absent.element.dark);
      expect(cleared.element.dark.backgroundColor).toBe("#7f1d1d");
    });

    test("a dark text colour over a background left to the workspace keeps the light background", () => {
      const { element } = getCreativeStyle(
        feedbackButton({ customStyles: true, textColor: { light: "#ffffff", dark: "#fde047" } }),
        { ...WORKSPACE, buttonBgColor: { light: "#0b5394", dark: "#93c5fd" } }
      );

      expect(element.dark).toEqual(
        expect.objectContaining({ backgroundColor: "#0b5394", textColor: "#fde047" })
      );
    });

    test("never restyles the banner's button", () => {
      const { button } = getCreativeStyle(
        banner({
          customStyles: true,
          backgroundColor: { light: "#000000" },
          fontSize: { desktop: 30, phone: null },
        }),
        WORKSPACE
      );

      expect(button?.light.backgroundColor).toBe("#0b5394");
      expect(button?.desktop.fontSize).toBe(15);
    });
  });

  describe("page font", () => {
    test("follows the workspace setting, which is off when absent", () => {
      expect(getCreativeStyle(feedbackButton(), { ...WORKSPACE, pageFont: true }).pageFont).toBe(true);
      expect(getCreativeStyle(feedbackButton(), WORKSPACE).pageFont).toBe(false);
    });

    test("a creative's custom styles override the workspace setting", () => {
      const pageFontOff = feedbackButton({ customStyles: true, pageFont: false });
      const pageFontOn = banner({ customStyles: true, pageFont: true });

      expect(getCreativeStyle(pageFontOff, { ...WORKSPACE, pageFont: true }).pageFont).toBe(false);
      expect(getCreativeStyle(pageFontOn, WORKSPACE).pageFont).toBe(true);
      expect(
        getCreativeStyle(feedbackButton({ pageFont: false }), { ...WORKSPACE, pageFont: true }).pageFont
      ).toBe(true);
    });
  });

  describe("custom CSS", () => {
    const compiled = { light: "@layer fb-survey{.fb-creative-button{color:red!important}}" };

    test("applies the creative's compiled CSS only while its custom styles are on", () => {
      expect(getCreativeStyle(feedbackButton({ customStyles: true }), WORKSPACE, compiled).customCss).toEqual(
        compiled
      );
      expect(getCreativeStyle(feedbackButton(), WORKSPACE, compiled).customCss).toBeNull();
    });

    test("only CSS with content counts as applied source", () => {
      const css = { light: ".x{color:red}", dark: null };

      expect(getAppliedCustomCssSource({ ...buttonTheme, customStyles: true, customCss: css })).toEqual(css);
      expect(getAppliedCustomCssSource({ ...buttonTheme, customStyles: false, customCss: css })).toBeNull();
      expect(
        getAppliedCustomCssSource({
          ...bannerTheme,
          customStyles: true,
          customCss: { light: "  ", dark: "" },
        })
      ).toBeNull();
    });
  });
});

describe("getPopupStyle", () => {
  const popup = (
    overrides: Partial<TPopupStyleSource> = {},
    theme: Partial<TPopupStyleSource["theme"]> = {}
  ): TPopupStyleSource => ({
    ...DEFAULT_POPUP_STYLING,
    ...overrides,
    theme: { ...DEFAULT_POPUP_STYLING.theme, ...theme },
  });
  const KIT: TWorkspaceStyling = {
    ...WORKSPACE,
    roundness: 12,
    elementDescriptionColor: { light: "#444444" },
    elementDescriptionFontSize: 15,
  };

  test("the scrollbar takes the kit's brand colour, as the survey's does", () => {
    const scrollbarColor = (brandColor: TWorkspaceStyling["brandColor"]) =>
      getPopupStyle(popup(), { ...KIT, brandColor }).scrollbarColor;

    expect(scrollbarColor({ light: "#AA0000" })).toBe("#aa0000");
    expect(scrollbarColor(null)).toBe("#1e40af");
  });

  test("without custom styles the frame is the kit's survey card and the Button its survey button", () => {
    const style = getPopupStyle(popup(), KIT);

    expect(style.width).toBe(480);
    expect(style.frame.light).toEqual({
      backgroundColor: "#fafafa",
      textColor: "#222222",
      borderColor: "#cccccc",
    });
    expect(style.frame.borderRadius).toBe(12);
    expect(style.frame.padding).toEqual({ desktop: 24, phone: 16 });
    expect(style.headline).toMatchObject({ light: "#222222", fontSize: 26, fontWeight: 700 });
    expect(style.text).toMatchObject({ light: "#444444", fontSize: 15, fontWeight: 400 });
    expect(style.button).toEqual(getCreativeStyle(banner(), KIT).button);
    expect(style.customCss).toBeNull();
  });

  test("caps an inherited kit roundness at the custom radius's limit, so content keeps its width", () => {
    expect(getPopupStyle(popup(), { ...KIT, roundness: 999 }).frame.borderRadius).toBe(100);
    expect(
      getPopupStyle(popup({}, { customStyles: true }), { ...KIT, roundness: "999px" }).frame.borderRadius
    ).toBe(100);
  });

  test("the backdrop is the survey overlay: a preset, a custom colour, or none", () => {
    expect(getPopupStyle(popup({ overlay: "dark" }), KIT).overlay).toBe("rgba(49, 65, 88, 0.8)");
    expect(getPopupStyle(popup({ overlay: "light" }), KIT).overlay).toBe("rgba(144, 161, 185, 0.5)");
    expect(
      getPopupStyle(popup({ overlay: "dark", overlayColor: "#ff0000", overlayOpacity: 40 }), KIT).overlay
    ).toBe("rgba(255, 0, 0, 0.4)");
    expect(getPopupStyle(popup({ overlay: "none" }), KIT).overlay).toBeNull();
  });

  test("custom styles override the kit value by value, and set colours recolour both text classes", () => {
    const style = getPopupStyle(
      popup(
        {},
        {
          customStyles: true,
          backgroundColor: { light: "#111111" },
          borderRadius: 0,
          padding: { desktop: 40, phone: null },
          pageFont: true,
        }
      ),
      KIT,
      { light: ".fb-creative-popup{color:red}" }
    );

    expect(style.frame.light.backgroundColor).toBe("#111111");
    expect(style.frame.light.textColor).toBe("#ffffff");
    expect(style.headline.light).toBe("#ffffff");
    expect(style.text.light).toBe("#ffffff");
    expect(style.frame.borderRadius).toBe(0);
    expect(style.frame.padding).toEqual({ desktop: 40, phone: 40 });
    expect(style.pageFont).toBe(true);
    expect(style.customCss).toEqual({ light: ".fb-creative-popup{color:red}" });
  });

  test("in dark, a colour left empty beside one set for dark follows the kit's dark palette, not the light one", () => {
    const kit: TWorkspaceStyling = {
      ...KIT,
      cardBackgroundColor: { light: "#fafafa", dark: "#0d1426" },
      cardBorderColor: { light: "#cccccc", dark: "#334155" },
    };
    // Only a dark Text colour: the editor stores the light colour on screen beside it.
    const darkTextOnly = getPopupStyle(
      popup({}, { customStyles: true, textColor: { light: "#222222", dark: "#1e293b" } }),
      kit
    );
    expect(darkTextOnly.frame.dark).toEqual({
      backgroundColor: "#0d1426",
      textColor: "#1e293b",
      borderColor: "#334155",
    });

    // A colour set for light alone still carries its light pair into dark, so its contrast holds.
    const lightTextOnly = getPopupStyle(
      popup({}, { customStyles: true, textColor: { light: "#222222" } }),
      kit
    );
    expect(lightTextOnly.frame.dark).toMatchObject({ backgroundColor: "#fafafa", textColor: "#222222" });
  });

  test("custom styles that are off are kept but not applied, CSS included", () => {
    const style = getPopupStyle(
      popup({}, { customStyles: false, backgroundColor: { light: "#111111" }, borderRadius: 0 }),
      KIT,
      { light: ".x{}" }
    );

    expect(style.frame.light.backgroundColor).toBe("#fafafa");
    expect(style.frame.borderRadius).toBe(12);
    expect(style.customCss).toBeNull();
  });
});
