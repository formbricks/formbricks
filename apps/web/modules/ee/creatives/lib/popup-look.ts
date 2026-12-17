import type { TCreativeCustomCss, TPopupColor, TPopupStyle } from "@formbricks/creatives";
import { ensureReadable, normalizeHex } from "@formbricks/types/colors";
import { resolveDarkColors } from "@formbricks/types/dark-palette";
import type { TStylingColor } from "@formbricks/types/styling";
import { sanitizeThemeStyling } from "@formbricks/types/styling-values";
import { STYLE_DEFAULTS } from "@/lib/styling/constants";
import { type TPopupStyleSource, type TWorkspaceStylingInput, getPopupStyle } from "./style";

/**
 * A Pop-up's look as one computation, shared by the website payload (`popup-delivery.ts`, server) and the
 * editor preview (client), so the Pop-up and the survey inside it look the same on the site as in the
 * preview: the frame and texts from the Pop-up's own kit (`getPopupStyle`), and the kit's theme fitted to
 * what the survey sits on, for the survey inside (ADR 0106).
 */

/** What the survey surface reads of a Section: its backgrounds and whether it holds the Survey item. */
type TSurfaceSection = Readonly<{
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

/**
 * The kit's theme fitted to what the survey sits on inside the Pop-up. The embedded survey is transparent,
 * so its card colour becomes that surface (what the renderer derives from the card then matches it), and
 * each question text colour is nudged, keeping its hue, until it reads on it (WCAG AA), in light and dark.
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
    fitted[key] = {
      light: ensureReadable(light, surface.light),
      dark: ensureReadable(normalizeHex(dark[key] ?? "") ?? light, surface.dark),
    };
  }
  return fitted;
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
}: Readonly<{
  styling: TPopupStyleSource;
  kitStyling: TWorkspaceStylingInput;
  sections: readonly TSurfaceSection[];
  customCss?: TCreativeCustomCss | null;
}>): { style: TPopupStyle; surveyStyling: TWorkspaceStylingInput } => {
  const style = getPopupStyle(styling, kitStyling, customCss);
  return {
    style,
    surveyStyling: fitSurveyStylingToSurface(kitStyling, getPopupSurveySurface(sections, style.frame)),
  };
};
