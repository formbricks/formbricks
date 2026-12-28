import type {
  TCreativeCustomCss,
  TPopupColor,
  TPopupSectionText,
  TPopupStyle,
  TPopupTextStyle,
} from "@formbricks/creatives";
import { ensureReadable, getReadableTextColor, normalizeHex } from "@formbricks/types/colors";
import { resolveDarkColors } from "@formbricks/types/dark-palette";
import type { TStylingColor } from "@formbricks/types/styling";
import { sanitizeThemeStyling } from "@formbricks/types/styling-values";
import { STYLE_DEFAULTS } from "@/lib/styling/constants";
import { type TPopupStyleSource, type TWorkspaceStylingInput, getPopupStyle } from "./style";

/**
 * A Pop-up's look as one computation, shared by the website payload (`popup-delivery.ts`, server) and the
 * editor preview (client), so the Pop-up and the survey inside it look the same on the site as in the
 * preview: the frame and texts from the Pop-up's own kit (`getPopupStyle`), and the kit's theme fitted to
 * what the survey sits on, for the survey inside (ADR 0107).
 */

/** What the survey surface reads of a Section: its backgrounds and whether it holds the Survey item. */
export type TSurfaceSection = Readonly<{
  background: { type: "none" } | { type: "color"; color: TPopupColor } | { type: "photo" };
  contentBackground: TPopupColor | null;
  items: readonly { type: string }[];
}>;

/** The question text colours that sit straight on the Pop-up, since the embedded survey draws no card. */
const SURVEY_TEXT_KEYS = [
  "elementHeadlineColor",
  "elementDescriptionColor",
  "elementUpperLabelColor",
] as const;

const toPair = (color: TPopupColor): { light: string; dark: string } => ({
  light: color.light,
  dark: color.dark ?? color.light,
});

/**
 * What the held survey's questions sit on, light and dark: the content background of its Section, else the
 * Section's colour, else the frame. `null` on a Section photo without a content background: a photo's
 * colours are unknown here, so the kit's are kept.
 */
export const getPopupSurveySurface = (
  sections: readonly TSurfaceSection[],
  frame: TPopupStyle["frame"]
): { light: string; dark: string } | null => {
  const section = sections.find(({ items }) => items.some(({ type }) => type === "survey"));
  if (!section) return null;
  if (section.contentBackground) return toPair(section.contentBackground);
  if (section.background.type === "color") return toPair(section.background.color);
  if (section.background.type === "photo") return null;
  return { light: frame.light.backgroundColor, dark: frame.dark.backgroundColor };
};

/** WCAG 1.4.11: a control's shape against what it sits on. */
const NON_TEXT_CONTRAST_RATIO = 3;

/**
 * The survey button's fill and text, fitted to the surface like the texts are: a fill too close to the
 * surface to show as a button (under 3:1) is nudged, keeping its hue, until it shows, and its text then
 * fitted to the new fill. The survey theme has no button border to draw instead. `null` when the kit's
 * fill already shows in both appearances.
 */
const fitSurveyButtonToSurface = (
  styling: TWorkspaceStylingInput,
  dark: ReturnType<typeof resolveDarkColors>,
  surface: { light: string; dark: string }
): Pick<TWorkspaceStylingInput, "buttonBgColor" | "buttonTextColor"> | null => {
  const storedFill: TStylingColor | null | undefined = styling.buttonBgColor;
  const storedText: TStylingColor | null | undefined = styling.buttonTextColor;
  const fill = normalizeHex(storedFill?.light ?? STYLE_DEFAULTS.buttonBgColor?.light ?? "");
  if (!fill) return null;
  const darkFill = normalizeHex(dark.buttonBgColor ?? "") ?? fill;
  const light = ensureReadable(fill, surface.light, NON_TEXT_CONTRAST_RATIO);
  const darkFitted = ensureReadable(darkFill, surface.dark, NON_TEXT_CONTRAST_RATIO);
  if (light === fill && darkFitted === darkFill) return null;
  const text = normalizeHex(storedText?.light ?? "");
  const darkText = normalizeHex(dark.buttonTextColor ?? "") ?? text;
  return {
    buttonBgColor: { light, dark: darkFitted },
    buttonTextColor: {
      // Without a kit text colour, whichever label reads best on the nudged fill: a mid-tone fill lifted
      // to show on a dark Pop-up can't take white at AA.
      light: text ? ensureReadable(text, light) : getReadableTextColor(light),
      dark: darkText ? ensureReadable(darkText, darkFitted) : getReadableTextColor(darkFitted),
    },
  };
};

/**
 * The survey's progress indicator, fitted to the track it fills like the button fill is to the surface:
 * one too close to its track to tell progress by (under 3:1, as with the kit's brand colour on a dark
 * track) is nudged, keeping its hue, until it shows. `null` when it already shows in both appearances.
 * Fitted also when the kit hides the progress bar: the survey's own setting decides whether it shows.
 */
const fitSurveyProgressToTrack = (
  styling: TWorkspaceStylingInput,
  dark: ReturnType<typeof resolveDarkColors>
): Pick<TWorkspaceStylingInput, "progressIndicatorBgColor"> | null => {
  const fill = normalizeHex(
    styling.progressIndicatorBgColor?.light ?? STYLE_DEFAULTS.progressIndicatorBgColor?.light ?? ""
  );
  const track = normalizeHex(
    styling.progressTrackBgColor?.light ?? STYLE_DEFAULTS.progressTrackBgColor?.light ?? ""
  );
  const darkTrack = normalizeHex(dark.progressTrackBgColor ?? "");
  if (!fill || !track || !darkTrack) return null;
  const darkFill = normalizeHex(dark.progressIndicatorBgColor ?? "") ?? fill;
  const light = ensureReadable(fill, track, NON_TEXT_CONTRAST_RATIO);
  const darkFitted = ensureReadable(darkFill, darkTrack, NON_TEXT_CONTRAST_RATIO);
  if (light === fill && darkFitted === darkFill) return null;
  return { progressIndicatorBgColor: { light, dark: darkFitted } };
};

/**
 * The kit's theme fitted to what the survey sits on inside the Pop-up. The embedded survey is transparent,
 * so its card colour becomes that surface (what the renderer derives from the card then matches it), and
 * each question text colour is nudged, keeping its hue, until it reads on it (WCAG AA), in light and dark.
 * The button's fill likewise, until it shows against it (`fitSurveyButtonToSurface`), and the progress
 * indicator against its track (`fitSurveyProgressToTrack`).
 */
export const fitSurveyStylingToSurface = (
  kitStyling: TWorkspaceStylingInput,
  surface: { light: string; dark: string } | null
): TWorkspaceStylingInput => {
  if (!surface) return kitStyling;
  const styling = sanitizeThemeStyling(kitStyling);
  const dark = resolveDarkColors(styling);
  const fitted: TWorkspaceStylingInput = { ...kitStyling, cardBackgroundColor: { ...surface } };
  for (const key of SURVEY_TEXT_KEYS) {
    const stored: TStylingColor | null | undefined = styling[key];
    const light = normalizeHex(stored?.light ?? STYLE_DEFAULTS[key]?.light ?? "");
    if (!light) continue;
    // On a surface that looks the same in dark, the light colour is the start in dark too, as for the
    // Pop-up's own Headline and Text (`getPopupSectionText`), so the two never differ in hue there.
    const darkStart = surface.light === surface.dark ? light : (normalizeHex(dark[key] ?? "") ?? light);
    fitted[key] = {
      light: ensureReadable(light, surface.light),
      dark: ensureReadable(darkStart, surface.dark),
    };
  }
  return {
    ...fitted,
    ...fitSurveyButtonToSurface(styling, dark, surface),
    ...fitSurveyProgressToTrack(styling, dark),
  };
};

/**
 * The known colour a Section's Headline and Text sit on: its content background when it has items, else
 * its Section colour; `null` on no background or a photo, whose colours are unknown.
 */
export const getPopupSectionSurface = (section: TSurfaceSection): TPopupColor | null => {
  if (section.contentBackground && section.items.length > 0) return section.contentBackground;
  return section.background.type === "color" ? section.background.color : null;
};

/**
 * The Pop-up's own Headline and Text colours per Section, fitted to a known surface they sit on, as the
 * survey's are (D9): its content background when it has items, else its Section colour. A photo's colours
 * are unknown, and the frame is what the kit's text colours are made for, so those keep `style`'s. In dark,
 * a surface without a dark value keeps its light colour, and so do the texts on it (see `renderPopup`).
 * `undefined` when no Section needs one, and always when the author set the text colour themselves: an
 * explicit choice is kept as it is (the editor warns about its contrast instead).
 */
export const getPopupSectionText = (
  sections: readonly TSurfaceSection[],
  { headline, text }: Pick<TPopupStyle, "headline" | "text">
): (TPopupSectionText | null)[] | undefined => {
  const fitted = sections.map((section): TPopupSectionText | null => {
    const surface = getPopupSectionSurface(section);
    if (!surface) return null;
    const { light, dark } = toPair(surface);
    const fit = (style: TPopupTextStyle): [string, string] => [
      ensureReadable(style.light, light),
      ensureReadable(light === dark ? style.light : style.dark, dark),
    ];
    const kept = (style: TPopupTextStyle, [fitLight, fitDark]: [string, string]): boolean =>
      fitLight === style.light && fitDark === (light === dark ? style.light : style.dark);
    const fittedHeadline = fit(headline);
    const fittedText = fit(text);
    return kept(headline, fittedHeadline) && kept(text, fittedText)
      ? null
      : { headline: fittedHeadline, text: fittedText };
  });
  return fitted.some(Boolean) ? fitted : undefined;
};

/**
 * The Pop-up's look (`style`) and the theme the survey inside it is drawn in (`surveyStyling`, before
 * storage URLs are resolved), from its styling, its kit's theme, its Sections and its compiled own CSS.
 */
export const getPopupLook = ({
  styling,
  kitStyling,
  sections,
  customCss = null,
  logoBackground,
}: Readonly<{
  styling: TPopupStyleSource;
  kitStyling: TWorkspaceStylingInput;
  sections: readonly TSurfaceSection[];
  customCss?: TCreativeCustomCss | null;
  /** The kit logo's background colour (`logo.bgColor`), behind its "Brand kit logo" Images. */
  logoBackground?: string | null;
}>): { style: TPopupStyle; surveyStyling: TWorkspaceStylingInput } => {
  const style = getPopupStyle(styling, kitStyling, customCss);
  const { customStyles, textColor } = styling.theme;
  const sectionText = customStyles && textColor ? undefined : getPopupSectionText(sections, style);
  const logo = normalizeHex(logoBackground ?? "");
  return {
    style: {
      ...style,
      ...(sectionText ? { sectionText } : {}),
      ...(logo ? { logoBackground: logo } : {}),
    },
    surveyStyling: fitSurveyStylingToSurface(kitStyling, getPopupSurveySurface(sections, style.frame)),
  };
};
