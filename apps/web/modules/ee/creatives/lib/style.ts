import type {
  BannerThemeZodType,
  FeedbackButtonThemeZodType,
  PopupStylingZodType,
} from "@formbricks/api-v3-schemas";
import type {
  TCreativeColors,
  TCreativeCustomCss,
  TCreativeElementStyle,
  TCreativeStyle,
  TPopupStyle,
  TPopupTextStyle,
} from "@formbricks/creatives";
import { getContrastRatio, hexToRGBA, normalizeHex } from "@formbricks/types/colors";
import type { TCustomCssInput, TCustomCssScope } from "@formbricks/types/custom-css";
import { resolveDarkColors } from "@formbricks/types/dark-palette";
import { getOverlayBackground, getOverlayPreset } from "@formbricks/types/overlay";
import type { TBaseStyling, TStylingColor } from "@formbricks/types/styling";
import { sanitizeThemeStyling } from "@formbricks/types/styling-values";
import { STYLE_DEFAULTS } from "@/lib/styling/constants";
import { POPUP_MAX_BORDER_RADIUS } from "./popup-limits";

/**
 * A creative's look (ENG-3998, ENG-3580, ENG-3865): computed here, on the server for the environment
 * payload and in the editor for the live preview, and only applied by `@formbricks/creatives`' `render`.
 *
 * - Defaults come from a brand kit (ENG-7665): the kit of the survey the Destination opens, else (a link or
 *   no Destination) the Workspace default kit. Never from the survey's own styling, and read live: no kit
 *   is stored on the creative. A feedback button looks like the survey's Next button, a banner like the
 *   survey card with the survey button inside. A token the kit never set falls back to `STYLE_DEFAULTS`,
 *   which is also what the kit's theme editor shows for it and what the survey renderer's CSS defaults are.
 * - Dark follows the survey's dark palette (`resolveDarkColors`): explicit dark values, then the brand
 *   colours kept as typed, then values derived from the brand.
 * - "Add custom styles" (`theme.customStyles`) overrides the workspace value field by field. A colour is
 *   `{ light, dark? }`, as in the survey styling: its dark value applies in dark; without one, when the
 *   background or text colour is set both keep their light values in dark so their contrast holds, and a
 *   background set without a text colour gets readable text.
 * - Phone values apply below 768 px; a phone value left empty uses the desktop one.
 */

/**
 * The custom CSS processor scope a creative's own CSS runs under: the survey's 20 KB budget and layers
 * (see `custom-css.ts`). Here, client-safe, so the editor budgets and checks it the same way.
 */
export const CREATIVE_CSS_SCOPE = "survey" as const satisfies TCustomCssScope;

/** A brand kit's theme as stored (`BrandKit.styling`); only the survey theme tokens are read. */
export type TWorkspaceStylingInput = TBaseStyling & { allowStyleOverwrite?: boolean | null };

/** A creative's type and custom styles: a stored creative, or the editor's unsaved form. */
export type TCreativeStyleSource =
  | { type: "feedbackButton"; styling: { theme: FeedbackButtonThemeZodType } }
  | { type: "banner"; styling: { theme: BannerThemeZodType } };

/** The text colours the survey picks for a button colour without one (survey renderer, dark palette). */
const DARK_TEXT = "#0f172a";
const LIGHT_TEXT = "#ffffff";

/** A banner's bar has no survey token for its padding; these fit one line of card text. */
const BANNER_PADDING = { paddingX: 16, paddingY: 12 } as const;

const readableTextOn = (background: string): string =>
  getContrastRatio(DARK_TEXT, background) >= getContrastRatio(LIGHT_TEXT, background)
    ? DARK_TEXT
    : LIGHT_TEXT;

const toHex = (color: string | null | undefined): string | undefined =>
  color ? normalizeHex(color) : undefined;

const lightOf = (color: TStylingColor | null | undefined): string | undefined => toHex(color?.light);

/** A stored dimension in px (`12`, `"12"`, `"12px"`), or `fallback` for anything else (`"auto"`, rem…). */
const toPx = (value: number | string | null | undefined, fallback: number): number => {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : fallback;
  const match = typeof value === "string" ? /^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/.exec(value) : null;
  return match ? Number(match[1]) : fallback;
};

const FONT_WEIGHT_KEYWORDS: Record<string, number> = { normal: 400, bold: 700 };

const toFontWeight = (value: number | string | null | undefined, fallback: number): number => {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return fallback;
  return FONT_WEIGHT_KEYWORDS[value.trim()] ?? toPx(value, fallback);
};

/** `STYLE_DEFAULTS` as plain values, so a workspace without a token gets what the Look & Feel shows. */
const DEFAULT_BUTTON_BG = lightOf(STYLE_DEFAULTS.buttonBgColor) ?? "#1e40af";
const DEFAULT_BUTTON_TEXT = lightOf(STYLE_DEFAULTS.buttonTextColor) ?? LIGHT_TEXT;

/** The survey's Next button in this workspace's Look & Feel, light and dark. */
const getSurveyButtonStyle = (
  workspace: TBaseStyling,
  dark: ReturnType<typeof resolveDarkColors>
): TCreativeElementStyle => {
  const savedBackground = lightOf(workspace.buttonBgColor);
  const background = savedBackground ?? DEFAULT_BUTTON_BG;
  const text =
    lightOf(workspace.buttonTextColor) ??
    (savedBackground ? readableTextOn(background) : DEFAULT_BUTTON_TEXT);

  // Button colours keep their light value in dark unless the workspace set a dark one (D12).
  const darkBackground = toHex(dark.buttonBgColor) ?? background;
  const darkText = toHex(dark.buttonTextColor) ?? (savedBackground ? readableTextOn(darkBackground) : text);

  const size = {
    fontSize: toPx(workspace.buttonFontSize, toPx(STYLE_DEFAULTS.buttonFontSize, 16)),
    paddingX: toPx(workspace.buttonPaddingX, toPx(STYLE_DEFAULTS.buttonPaddingX, 12)),
    paddingY: toPx(workspace.buttonPaddingY, toPx(STYLE_DEFAULTS.buttonPaddingY, 12)),
  };

  return {
    light: { backgroundColor: background, textColor: text, borderColor: null },
    dark: { backgroundColor: darkBackground, textColor: darkText, borderColor: null },
    desktop: size,
    phone: size,
    // The survey renderer applies the card roundness to buttons, then a button radius over it.
    borderRadius: toPx(
      workspace.buttonBorderRadius,
      toPx(workspace.roundness, toPx(STYLE_DEFAULTS.buttonBorderRadius, 8))
    ),
    fontWeight: toFontWeight(workspace.buttonFontWeight, toFontWeight(STYLE_DEFAULTS.buttonFontWeight, 500)),
  };
};

/** The survey card in this workspace's Look & Feel, light and dark: the banner's bar. */
const getSurveyCardStyle = (
  workspace: TBaseStyling,
  dark: ReturnType<typeof resolveDarkColors>
): TCreativeElementStyle => {
  const light: TCreativeColors = {
    backgroundColor:
      lightOf(workspace.cardBackgroundColor) ?? lightOf(STYLE_DEFAULTS.cardBackgroundColor) ?? LIGHT_TEXT,
    textColor:
      lightOf(workspace.elementHeadlineColor) ?? lightOf(STYLE_DEFAULTS.elementHeadlineColor) ?? DARK_TEXT,
    borderColor: lightOf(workspace.cardBorderColor) ?? lightOf(STYLE_DEFAULTS.cardBorderColor) ?? null,
  };
  const size = {
    fontSize: toPx(workspace.elementHeadlineFontSize, toPx(STYLE_DEFAULTS.elementHeadlineFontSize, 16)),
    ...BANNER_PADDING,
  };

  return {
    light,
    dark: {
      backgroundColor: toHex(dark.cardBackgroundColor) ?? light.backgroundColor,
      textColor: toHex(dark.elementHeadlineColor) ?? light.textColor,
      borderColor: toHex(dark.cardBorderColor) ?? light.borderColor,
    },
    desktop: size,
    phone: size,
    // A bar spans the page edge to edge; only buttons have a radius to set.
    borderRadius: 0,
    fontWeight: toFontWeight(
      workspace.elementHeadlineFontWeight,
      toFontWeight(STYLE_DEFAULTS.elementHeadlineFontWeight, 500)
    ),
  };
};

/**
 * The creative's own colours over the workspace ones. Light: what the author set, with readable text on a
 * background set without a text colour. Dark: the author's dark value where set; otherwise a background
 * or text colour set here keeps its light pair (so its contrast holds), a border keeps its light value,
 * and a colour left to the workspace follows the workspace dark palette.
 *
 * `onlyLightValuesPair` (Pop-ups): only a colour set for light alone carries its light pair into dark. A
 * colour with its own dark value is the author's choice for dark, so a colour left empty beside it follows
 * the kit's dark palette, as the editor says, and as the survey inside the Pop-up does: one dark Text
 * colour never turns the dark frame light around a dark survey.
 */
const applyCustomColors = (
  base: Pick<TCreativeElementStyle, "light" | "dark">,
  theme: Pick<TCreativeStyleSource["styling"]["theme"], "backgroundColor" | "textColor" | "borderColor">,
  onlyLightValuesPair = false
): Pick<TCreativeElementStyle, "light" | "dark"> => {
  const { backgroundColor, textColor, borderColor } = theme;
  const lightBackground = backgroundColor?.light ?? base.light.backgroundColor;
  const light: TCreativeColors = {
    backgroundColor: lightBackground,
    textColor: textColor?.light ?? (backgroundColor ? readableTextOn(lightBackground) : base.light.textColor),
    borderColor: borderColor?.light ?? base.light.borderColor,
  };

  const carriesPair = (color: typeof backgroundColor): boolean =>
    color !== null && !(onlyLightValuesPair && color.dark);
  const keepsLightPair = carriesPair(backgroundColor) || carriesPair(textColor);
  const darkBackground =
    backgroundColor?.dark ?? (keepsLightPair ? light.backgroundColor : base.dark.backgroundColor);
  const derivedDarkText = keepsLightPair ? light.textColor : base.dark.textColor;
  const darkText =
    textColor?.dark ??
    textColor?.light ??
    // Same rule as light: a background without a text colour gets readable text on it.
    (backgroundColor ? readableTextOn(darkBackground) : derivedDarkText);

  return {
    light,
    dark: {
      backgroundColor: darkBackground,
      textColor: darkText,
      borderColor: borderColor?.dark ?? borderColor?.light ?? base.dark.borderColor,
    },
  };
};

/** The workspace look with the creative's custom styles over it. */
const applyCustomStyles = (
  base: TCreativeElementStyle,
  source: TCreativeStyleSource
): TCreativeElementStyle => {
  const { theme } = source.styling;
  if (!theme.customStyles) return base;

  const desktop = {
    fontSize: theme.fontSize.desktop ?? base.desktop.fontSize,
    paddingX: theme.paddingX.desktop ?? base.desktop.paddingX,
    paddingY: theme.paddingY.desktop ?? base.desktop.paddingY,
  };

  return {
    ...applyCustomColors(base, theme),
    desktop,
    phone: {
      fontSize: theme.fontSize.phone ?? desktop.fontSize,
      paddingX: theme.paddingX.phone ?? desktop.paddingX,
      paddingY: theme.paddingY.phone ?? desktop.paddingY,
    },
    borderRadius:
      source.type === "feedbackButton"
        ? (source.styling.theme.borderRadius ?? base.borderRadius)
        : base.borderRadius,
    fontWeight: theme.fontWeight ?? base.fontWeight,
  };
};

/**
 * The Custom CSS source that applies to a creative: its own, only while its custom styles are on (like a
 * survey's CSS, which applies only while the survey's style overrides do). `null` when there is none.
 */
export const getAppliedCustomCssSource = (
  theme: FeedbackButtonThemeZodType | BannerThemeZodType | PopupStylingZodType["theme"]
): TCustomCssInput | null => {
  if (!theme.customStyles || !theme.customCss) return null;
  const { light, dark } = theme.customCss;
  return light?.trim() || dark?.trim() ? theme.customCss : null;
};

/**
 * Everything `render` needs to draw a creative. `workspaceStyling` is the theme of the kit it starts from;
 * `customCss` is the creative's CSS as the processor compiled it (server only; the editor preview
 * compiles it through the custom CSS validation endpoint).
 */
export const getCreativeStyle = (
  source: TCreativeStyleSource,
  workspaceStyling: TWorkspaceStylingInput | null | undefined,
  customCss: TCreativeCustomCss | null = null
): TCreativeStyle => {
  // Stored styling can predate write-time validation: an unsafe value counts as unset (ENG-2950).
  const workspace = sanitizeThemeStyling(workspaceStyling ?? {});
  const dark = resolveDarkColors(workspace);
  const surveyButton = getSurveyButtonStyle(workspace, dark);
  const base = source.type === "feedbackButton" ? surveyButton : getSurveyCardStyle(workspace, dark);
  const { theme } = source.styling;
  const ownPageFont = theme.customStyles ? theme.pageFont : null;

  return {
    element: applyCustomStyles(base, source),
    button: source.type === "banner" ? surveyButton : null,
    pageFont: typeof ownPageFont === "boolean" ? ownPageFont : workspace.pageFont === true,
    customCss: theme.customStyles ? customCss : null,
  };
};

/** A Pop-up's styling without its kit, which lives in its own column: a stored Pop-up or the editor's form. */
export type TPopupStyleSource = Omit<PopupStylingZodType, "brandKitId">;

/** Space around a Section's content when neither the Pop-up nor a phone value sets one. */
export const POPUP_PADDING = { desktop: 24, phone: 16 } as const;

/**
 * A Pop-up's Headline is a dialog title, not a question: the kit has no token for it, so it is the kit's
 * question headline scaled up, bold. The Text is the kit's question description.
 */
const POPUP_HEADLINE_SCALE = 1.5;
const POPUP_HEADLINE_WEIGHT = 700;

/** The backdrop: `null` for none, else the survey overlay's colour (a preset, or the custom colour). */
const getPopupOverlay = ({ overlay, overlayColor, overlayOpacity }: TPopupStyleSource): string | null => {
  if (overlay === "none") return null;
  const appearance = { overlay, color: overlayColor, opacity: overlayOpacity };
  const preset = getOverlayPreset(overlay);
  return getOverlayBackground(appearance) ?? hexToRGBA(preset.color, preset.opacity / 100) ?? null;
};

/** One text class of the Pop-up in the kit's colours, or the author's text colour while custom styles apply. */
const getPopupTextStyle = (
  kitLight: string,
  kitDark: string | undefined,
  frame: TPopupStyle["frame"],
  overridesKit: boolean,
  fontSize: number,
  fontWeight: number
): TPopupTextStyle =>
  overridesKit
    ? { light: frame.light.textColor, dark: frame.dark.textColor, fontSize, fontWeight }
    : { light: kitLight, dark: kitDark ?? kitLight, fontSize, fontWeight };

/**
 * Everything `renderPopup` needs to draw a Pop-up (spec 3.3), from the Pop-up's **own** brand kit (ADR
 * 0109), never from the survey it holds. With custom styles off the frame is the kit's survey card and the
 * values set here are kept but not applied, as for a banner; with them on each set value wins. The Button
 * always looks like the kit's survey button. `customCss` is the Pop-up's own CSS as the processor compiled
 * it, scoped to `.fb-creative-popup`; the width, the backdrop and `closeOnClickOutside` apply either way.
 */
export const getPopupStyle = (
  styling: TPopupStyleSource,
  kitStyling: TWorkspaceStylingInput | null | undefined,
  customCss: TCreativeCustomCss | null = null
): TPopupStyle => {
  const kit = sanitizeThemeStyling(kitStyling ?? {});
  const dark = resolveDarkColors(kit);
  const card = getSurveyCardStyle(kit, dark);
  const { theme } = styling;
  const custom = theme.customStyles ? theme : null;

  const colors = custom ? applyCustomColors(card, custom, true) : card;
  const desktopPadding = custom?.padding.desktop ?? POPUP_PADDING.desktop;
  const frame: TPopupStyle["frame"] = {
    light: colors.light,
    dark: colors.dark,
    // The kit's roundness has no cap, so it gets the custom radius's: past it, the corner inset would leave
    // the content no width.
    borderRadius:
      custom?.borderRadius ??
      Math.min(toPx(kit.roundness, toPx(STYLE_DEFAULTS.roundness, 8)), POPUP_MAX_BORDER_RADIUS),
    padding: {
      desktop: desktopPadding,
      phone: custom?.padding.phone ?? custom?.padding.desktop ?? POPUP_PADDING.phone,
    },
  };
  // A colour the author set for the frame recolours both text classes, so they stay readable on it.
  const overridesKitText = custom !== null && (custom.backgroundColor !== null || custom.textColor !== null);

  const headlineSize = toPx(kit.elementHeadlineFontSize, toPx(STYLE_DEFAULTS.elementHeadlineFontSize, 16));
  const descriptionLight =
    lightOf(kit.elementDescriptionColor) ?? lightOf(STYLE_DEFAULTS.elementDescriptionColor) ?? DARK_TEXT;

  return {
    width: styling.width,
    overlay: getPopupOverlay(styling),
    frame,
    headline: getPopupTextStyle(
      card.light.textColor,
      card.dark.textColor,
      frame,
      overridesKitText,
      Math.round(headlineSize * POPUP_HEADLINE_SCALE),
      POPUP_HEADLINE_WEIGHT
    ),
    text: getPopupTextStyle(
      descriptionLight,
      toHex(dark.elementDescriptionColor),
      frame,
      overridesKitText,
      toPx(kit.elementDescriptionFontSize, toPx(STYLE_DEFAULTS.elementDescriptionFontSize, 14)),
      toFontWeight(
        kit.elementDescriptionFontWeight,
        toFontWeight(STYLE_DEFAULTS.elementDescriptionFontWeight, 400)
      )
    ),
    button: getSurveyButtonStyle(kit, dark),
    pageFont: typeof custom?.pageFont === "boolean" ? custom.pageFont : kit.pageFont === true,
    scrollbarColor: lightOf(kit.brandColor) ?? lightOf(STYLE_DEFAULTS.brandColor),
    customCss: custom ? customCss : null,
  };
};
