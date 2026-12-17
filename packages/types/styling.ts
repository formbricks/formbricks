import { z } from "zod";
import { ZColor, ZStorageUrl } from "./common";

export const ZStylingColor = z.object({
  light: ZColor,
  dark: ZColor.nullish(),
});
export type TStylingColor = z.infer<typeof ZStylingColor>;

/**
 * Marks a theme field nothing sets or reads any more (ENG-7488). It is still accepted and stored, so API v1,
 * v3 and MCP clients that send it keep getting 200, and a later major release removes it (ADR-0050).
 */
const deprecatedThemeField = (reason: string) => ({
  deprecated: true,
  description: `Deprecated: ${reason} Still accepted and stored; a later release removes it.`,
});

/**
 * A color whose `dark` slot nothing reads: the brand color's dark variant is derived from `light`, and the
 * link-survey footer always renders light.
 */
const ZStylingColorWithDeprecatedDark = ZStylingColor.extend({
  dark: ZColor.nullish().meta(deprecatedThemeField("no survey reads the dark variant of this color.")),
});

// "cardless" is only supported for link surveys; app surveys keep the card-based arrangements.
export const ZLinkSurveyCardArrangementOptions = z.enum(["casual", "straight", "simple", "cardless"]);
export const ZAppSurveyCardArrangementOptions = z.enum(["casual", "straight", "simple"]);
export type TCardArrangementOptions = z.infer<typeof ZLinkSurveyCardArrangementOptions>;
export type TAppSurveyCardArrangementOptions = z.infer<typeof ZAppSurveyCardArrangementOptions>;

export const ZCardArrangement = z.object({
  linkSurveys: ZLinkSurveyCardArrangementOptions,
  appSurveys: ZAppSurveyCardArrangementOptions,
});

export const ZLinkSurveyCardWidthOptions = z.enum(["narrow", "default", "wide"]);
export type TLinkSurveyCardWidthOptions = z.infer<typeof ZLinkSurveyCardWidthOptions>;

export const LINK_SURVEY_CARD_WIDTH_MAX: Record<TLinkSurveyCardWidthOptions, string> = {
  narrow: "clamp(17.5rem, 88vw, 30rem)",
  default: "clamp(20rem, 92vw, 40rem)",
  wide: "clamp(24rem, 96vw, 60rem)",
};

export const getLinkSurveyCardMaxWidth = (cardWidth?: TLinkSurveyCardWidthOptions | null): string =>
  LINK_SURVEY_CARD_WIDTH_MAX[cardWidth ?? "default"];

export const ZLogo = z.object({
  url: ZStorageUrl.optional(),
  bgColor: z.string().optional(),
});
export type TLogo = z.infer<typeof ZLogo>;

export const ZSurveyStylingBackground = z
  .object({
    bg: z.string().nullish(),
    bgType: z.enum(["animation", "color", "image", "upload"]).nullish(),
    brightness: z.number().nullish(),
  })
  .refine(
    (surveyBackground) => {
      if (surveyBackground.bgType === "upload") {
        return Boolean(surveyBackground.bg);
      }

      return true;
    },
    {
      error: "Invalid background",
    }
  );

export type TSurveyStylingBackground = z.infer<typeof ZSurveyStylingBackground>;

export const ZBaseStyling = z.object({
  brandColor: ZStylingColorWithDeprecatedDark.nullish(),
  accentBgColor: ZStylingColor.nullish(),
  accentBgColorSelected: ZStylingColor.nullish(),
  // Color of the link-survey footer legal links (imprint/privacy/terms/report survey).
  // When unset, the color is auto-adjusted at render time for AA contrast with the background.
  // A cleared color picker is transformed to undefined at the form layer, so this stays a
  // strict ZColor like every other color field.
  footerLinkColor: ZStylingColorWithDeprecatedDark.nullish(),
  fontFamily: z
    .string()
    .nullish()
    .meta(deprecatedThemeField("surveys render in the theme's own fonts; only the email preview reads it.")),
  /**
   * Page font (ENG-3864): app surveys and creatives render in the host page's font instead of the survey
   * font. Absent or `false` keeps the survey font, so workspaces from before it keep their look; new
   * workspaces start with it on. Link surveys always keep the survey font.
   */
  pageFont: z.boolean().nullish(),

  // Buttons
  buttonBgColor: ZStylingColor.nullish(),
  buttonTextColor: ZStylingColor.nullish(),
  buttonBorderRadius: z.union([z.number(), z.string()]).nullish(),
  buttonHeight: z.union([z.number(), z.string()]).nullish(),
  buttonFontSize: z.union([z.number(), z.string()]).nullish(),
  buttonFontWeight: z.union([z.string(), z.number()]).nullish(),
  buttonPaddingX: z.union([z.number(), z.string()]).nullish(),
  buttonPaddingY: z.union([z.number(), z.string()]).nullish(),

  // Inputs
  inputBgColor: ZStylingColor.nullish(),
  inputBorderColor: ZStylingColor.nullish(),
  inputBorderRadius: z.union([z.number(), z.string()]).nullish(),
  inputHeight: z.union([z.number(), z.string()]).nullish(),
  inputTextColor: ZStylingColor.nullish(),
  inputFontSize: z.union([z.number(), z.string()]).nullish(),
  inputPlaceholderOpacity: z.number().max(1).min(0).nullish(),
  inputPaddingX: z.union([z.number(), z.string()]).nullish(),
  inputPaddingY: z.union([z.number(), z.string()]).nullish(),
  inputShadow: z.string().nullish(),

  // Options
  optionBgColor: ZStylingColor.nullish(),
  optionLabelColor: ZStylingColor.nullish(),
  optionBorderColor: ZStylingColor.nullish(),
  optionBorderRadius: z.union([z.number(), z.string()]).nullish(),
  optionPaddingX: z.union([z.number(), z.string()]).nullish(),
  optionPaddingY: z.union([z.number(), z.string()]).nullish(),
  optionFontSize: z.union([z.number(), z.string()]).nullish(),

  // Headlines & Descriptions
  elementHeadlineFontSize: z.union([z.number(), z.string()]).nullish(),
  elementHeadlineFontWeight: z.union([z.string(), z.number()]).nullish(),
  elementHeadlineColor: ZStylingColor.nullish(),
  elementDescriptionFontSize: z.union([z.number(), z.string()]).nullish(),
  elementDescriptionFontWeight: z.union([z.string(), z.number()]).nullish(),
  elementDescriptionColor: ZStylingColor.nullish(),
  elementUpperLabelFontSize: z.union([z.number(), z.string()]).nullish(),
  elementUpperLabelColor: ZStylingColor.nullish(),
  elementUpperLabelFontWeight: z.union([z.string(), z.number()]).nullish(),

  // Progress Bar
  progressTrackHeight: z.union([z.number(), z.string()]).nullish(),
  progressTrackBgColor: ZStylingColor.nullish(),
  progressIndicatorBgColor: ZStylingColor.nullish(),

  cardBackgroundColor: ZStylingColor.nullish(),
  cardBorderColor: ZStylingColor.nullish(),
  highlightBorderColor: ZStylingColor.nullish(),
  isDarkModeEnabled: z
    .boolean()
    .nullish()
    .meta(deprecatedThemeField("dark mode follows the host page's appearance (`formbricks.setAppearance`).")),
  roundness: z.union([z.number(), z.string()]).nullish(),
  cardArrangement: ZCardArrangement.nullish(),
  linkSurveyCardWidth: ZLinkSurveyCardWidthOptions.nullish(),
  background: ZSurveyStylingBackground.nullish(),
  hideProgressBar: z.boolean().nullish(),
  isLogoHidden: z.boolean().nullish(),
  logo: ZLogo.nullish(),
});

export type TBaseStyling = z.infer<typeof ZBaseStyling>;
