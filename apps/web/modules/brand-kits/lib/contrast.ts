import { AA_CONTRAST_RATIO, getContrastRatio, normalizeHex } from "@formbricks/types/colors";
import { type TStylingColorKey, resolveDarkColors } from "@formbricks/types/dark-palette";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { getFooterLinkSurface } from "@/lib/styling/footer-link-color";

/** The surface a warned color is measured against, for the field's "3.4 : 1 on the card" line. */
export type TKitContrastSurface = "card" | "input" | "option" | "button" | "background";

/** One kit color below its WCAG minimum in one appearance. A typed color is never changed. */
export interface TKitContrastWarning {
  key: TStylingColorKey;
  appearance: TStylingAppearance;
  against: TKitContrastSurface;
  /** Rounded down to one decimal, so a failing ratio never reads as the minimum it misses. */
  ratio: number;
  minimum: number;
}

const floorToTenth = (ratio: number): number => Math.floor(ratio * 10) / 10;

const valid = (color: string | null | undefined): string | undefined =>
  color && normalizeHex(color) ? color : undefined;

const WHITE = "#ffffff";

/** The renderer's page without a background (`MediaBackground`'s `bg-slate-200`). */
const DEFAULT_PAGE = "#e2e8f0";

type TPalette = Partial<Record<TStylingColorKey, string>>;

/** The surfaces that are colors of the palette itself; the page background is checked on its own. */
type TPaletteSurface = Exclude<TKitContrastSurface, "background">;

// WCAG 1.4.11: fills and indicators are non-text UI and need 3 : 1, as the dark contrast warnings
// have always measured them (getDarkContrastWarnings). Text needs 4.5 : 1 (WCAG 1.4.3).
const NON_TEXT_CONTRAST_RATIO = 3;

/** Brand-colored fills, measured on the card. */
const FILL_KEYS = ["brandColor", "buttonBgColor", "progressIndicatorBgColor"] as const;

/** Text colors and the surface each sits on. */
const TEXT_PAIRS: readonly { key: TStylingColorKey; against: TPaletteSurface }[] = [
  { key: "elementHeadlineColor", against: "card" },
  { key: "elementDescriptionColor", against: "card" },
  { key: "elementUpperLabelColor", against: "card" },
  { key: "inputTextColor", against: "input" },
  { key: "optionLabelColor", against: "option" },
  { key: "buttonTextColor", against: "button" },
];

// An unset surface is the renderer's near-white default; an unset button takes the brand color.
const getSurface = (palette: TPalette, surface: TPaletteSurface): string => {
  if (surface === "card") return palette.cardBackgroundColor ?? WHITE;
  if (surface === "input") return palette.inputBgColor ?? WHITE;
  if (surface === "option") return palette.optionBgColor ?? WHITE;
  return palette.buttonBgColor ?? palette.brandColor ?? WHITE;
};

/**
 * Light: only typed colors are checked, as the renderer only writes those; an unset surface is the
 * renderer's near-white default.
 */
const getLightPalette = (styling: TWorkspaceStyling): TPalette =>
  Object.fromEntries(
    Object.entries(styling).flatMap(([key, value]) => {
      const color = valid((value as { light?: string } | null | undefined)?.light);
      return color ? [[key, color]] : [];
    })
  );

const checkPalette = (
  palette: TPalette,
  appearance: TStylingAppearance,
  hideProgressBar: boolean
): TKitContrastWarning[] => {
  const warnings: TKitContrastWarning[] = [];
  const check = (key: TStylingColorKey, against: TPaletteSurface, minimum: number) => {
    const color = palette[key];
    if (!color) return;
    const ratio = getContrastRatio(color, getSurface(palette, against));
    if (ratio < minimum) warnings.push({ key, appearance, against, ratio: floorToTenth(ratio), minimum });
  };

  for (const key of FILL_KEYS) {
    // A hidden progress bar has nothing to see, and the editor hides its fields too.
    if (key === "progressIndicatorBgColor" && hideProgressBar) continue;
    // A button or indicator in the brand color is covered by the brand's warning: one color, one entry.
    if (key !== "brandColor" && palette[key]?.toLowerCase() === palette.brandColor?.toLowerCase()) continue;
    check(key, "card", NON_TEXT_CONTRAST_RATIO);
  }
  for (const { key, against } of TEXT_PAIRS) check(key, against, AA_CONTRAST_RATIO);
  return warnings;
};

/**
 * The kit editor's one contrast warning (ENG-7669): every kit color that is hard to read on its
 * surface, in Light and in Dark. Dark uses the colors respondents see there: an override, the light
 * value for brand colors, else the derived palette (resolveDarkColors).
 */
export const getKitContrastWarnings = (styling: TWorkspaceStyling): TKitContrastWarning[] => {
  const hideProgressBar = styling.hideProgressBar === true;
  const lightPalette = getLightPalette(styling);
  return [
    ...checkPalette(lightPalette, "light", hideProgressBar),
    ...getFooterLinkWarnings(styling),
    ...getCardlessWarnings(styling, lightPalette, hideProgressBar),
    ...checkPalette(resolveDarkColors(styling), "dark", hideProgressBar),
  ];
};

/**
 * The page a cardless link survey's content sits on: a solid color as the renderer shows it (brightness
 * applied, white for an unset one), else the default page. An image, animation or upload has no single
 * color, so it gives `null` and nothing is measured; the footer's white backdrop is behind the links only.
 */
const getCardlessPageSurface = (styling: TWorkspaceStyling): string | null => {
  const bgType = styling.background?.bgType;
  if (bgType === "color") return getFooterLinkSurface(styling);
  return bgType ? null : DEFAULT_PAGE;
};

/**
 * A cardless link survey has no card: what would sit on the card (its text and brand fills) sits on the
 * page background. The background has no dark version (link surveys always show light), so this is
 * checked in Light only.
 */
const getCardlessWarnings = (
  styling: TWorkspaceStyling,
  palette: TPalette,
  hideProgressBar: boolean
): TKitContrastWarning[] => {
  if (styling.cardArrangement?.linkSurveys !== "cardless") return [];
  const page = getCardlessPageSurface(styling);
  if (!page) return [];
  const warnings: TKitContrastWarning[] = [];
  const check = (key: TStylingColorKey, minimum: number) => {
    const color = palette[key];
    if (!color) return;
    const ratio = getContrastRatio(color, page);
    if (ratio < minimum) {
      warnings.push({ key, appearance: "light", against: "background", ratio: floorToTenth(ratio), minimum });
    }
  };
  for (const key of FILL_KEYS) {
    if (key === "progressIndicatorBgColor" && hideProgressBar) continue;
    if (key !== "brandColor" && palette[key]?.toLowerCase() === palette.brandColor?.toLowerCase()) continue;
    check(key, NON_TEXT_CONTRAST_RATIO);
  }
  for (const { key, against } of TEXT_PAIRS) if (against === "card") check(key, AA_CONTRAST_RATIO);
  return warnings;
};

/**
 * The footer links sit on the page background, which has no dark version (link surveys always show
 * light), so they are checked in Light only. Unset, the footer picks a readable color itself.
 */
const getFooterLinkWarnings = (styling: TWorkspaceStyling): TKitContrastWarning[] => {
  const color = valid(styling.footerLinkColor?.light);
  if (!color) return [];
  const ratio = getContrastRatio(color, getFooterLinkSurface(styling));
  return ratio < AA_CONTRAST_RATIO
    ? [
        {
          key: "footerLinkColor",
          appearance: "light",
          against: "background",
          ratio: floorToTenth(ratio),
          minimum: AA_CONTRAST_RATIO,
        },
      ]
    : [];
};
