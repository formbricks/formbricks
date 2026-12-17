import type { TCreativeStyle, TPopupStyle } from "@formbricks/creatives";
import { AA_CONTRAST_RATIO, getContrastRatio } from "@formbricks/types/colors";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { type TSurfaceSection, getPopupSectionSurface } from "./popup-look";

/** Text on background below WCAG AA in one appearance. */
export interface TCreativeContrastWarning {
  appearance: TStylingAppearance;
  /** Rounded down to one decimal, so a failing ratio never reads as the 4.5 it misses. */
  ratio: number;
}

const floorToTenth = (ratio: number): number => Math.floor(ratio * 10) / 10;

/**
 * The Styling tab's contrast warning (Section 508, CMS's VPAT): the creative's own text on its own
 * background, the feedback button or the banner's bar, in the appearance being edited, as the survey's
 * dark contrast warnings check the palette on screen. The banner's button is left out: it always looks
 * like the survey button, which the Look & Feel owns.
 */
export const getCreativeContrastWarning = (
  style: TCreativeStyle,
  appearance: TStylingAppearance
): TCreativeContrastWarning | null => {
  const { textColor, backgroundColor } = style.element[appearance];
  const ratio = getContrastRatio(textColor, backgroundColor);
  return ratio < AA_CONTRAST_RATIO ? { appearance, ratio: floorToTenth(ratio) } : null;
};

/**
 * A Pop-up's Styling tab warning: its Headline and Text on what they sit on, the frame and each Section's
 * colour or content background, in the appearance being edited, as drawn (`style.sectionText` where a
 * Section's are fitted). The editor asks only while custom styles set the colours: the kit's are the kit's
 * to check, and only an author's own text colour is kept unfitted (`popup-look.ts`).
 */
export const getPopupContrastWarning = (
  style: Pick<TPopupStyle, "frame" | "headline" | "text" | "sectionText">,
  sections: readonly TSurfaceSection[],
  appearance: TStylingAppearance
): TCreativeContrastWarning | null => {
  const frame = style.frame[appearance].backgroundColor;
  const ratios = [
    getContrastRatio(style.headline[appearance], frame),
    getContrastRatio(style.text[appearance], frame),
  ];
  sections.forEach((section, index) => {
    const surface = getPopupSectionSurface(section);
    if (!surface) return;
    // A surface without a dark value keeps its light colour in dark, and the texts on it keep theirs.
    const side = appearance === "dark" && surface.dark ? "dark" : "light";
    const background = side === "dark" ? (surface.dark ?? surface.light) : surface.light;
    const fitted = style.sectionText?.[index];
    const at = side === "dark" ? 1 : 0;
    ratios.push(
      getContrastRatio(fitted ? fitted.headline[at] : style.headline[side], background),
      getContrastRatio(fitted ? fitted.text[at] : style.text[side], background)
    );
  });
  const ratio = Math.min(...ratios);
  return ratio < AA_CONTRAST_RATIO ? { appearance, ratio: floorToTenth(ratio) } : null;
};
