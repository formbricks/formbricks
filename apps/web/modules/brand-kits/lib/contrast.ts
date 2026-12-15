import {
  AA_CONTRAST_RATIO,
  getContrastRatio,
  getRelativeLuminance,
  normalizeHex,
} from "@formbricks/types/colors";
import { SHARED_COLOR_KEYS, type TStylingColorKey, resolveDarkColors } from "@formbricks/types/dark-palette";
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
  /**
   * Which way the color has to move to clear the minimum: away from its surface's lightness when that
   * can reach it, else the way that can, else the way that gets closest.
   */
  direction: "darker" | "lighter";
}

/** What a warned color's line says: its ratio, the minimum it misses and which way to move. */
export type TContrastShortfall = Pick<TKitContrastWarning, "ratio" | "minimum" | "direction">;

/** A warning with the surface color it was measured on, for the adjustment. */
type TMeasuredWarning = TKitContrastWarning & { surface: string };

/**
 * The way to move `color` so it clears `minimum` on `surface`. Moving darker can reach at most black's
 * ratio on the surface, moving lighter at most white's. Away from the surface's lightness comes first; a
 * way that cannot reach the minimum gives way to one that can, and when neither can, the closer one wins.
 */
const getDirection = (color: string, surface: string, minimum: number): TKitContrastWarning["direction"] => {
  const away = getRelativeLuminance(color) <= getRelativeLuminance(surface) ? "darker" : "lighter";
  const best = {
    darker: getContrastRatio("#000000", surface),
    lighter: getContrastRatio("#ffffff", surface),
  };
  const other = away === "darker" ? "lighter" : "darker";
  if (best[away] >= minimum) return away;
  if (best[other] >= minimum) return other;
  return best[away] >= best[other] ? away : other;
};

/**
 * How far `color` on `surface` falls below `minimum`, or null when it reads (a ratio at the minimum passes).
 * One measurement for the survey style's warnings and the email style's.
 */
export const measureContrast = (
  color: string,
  surface: string,
  minimum: number
): TContrastShortfall | null => {
  const ratio = getContrastRatio(color, surface);
  if (ratio >= minimum) return null;
  return { ratio: floorToTenth(ratio), minimum, direction: getDirection(color, surface, minimum) };
};

const measure = (
  key: TStylingColorKey,
  appearance: TStylingAppearance,
  against: TKitContrastSurface,
  color: string,
  surface: string,
  minimum: number
): TMeasuredWarning | null => {
  const shortfall = measureContrast(color, surface, minimum);
  return shortfall ? { key, appearance, against, ...shortfall, surface } : null;
};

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
): TMeasuredWarning[] => {
  const warnings: TMeasuredWarning[] = [];
  const check = (key: TStylingColorKey, against: TPaletteSurface, minimum: number) => {
    const color = palette[key];
    if (!color) return;
    const warning = measure(key, appearance, against, color, getSurface(palette, against), minimum);
    if (warning) warnings.push(warning);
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
export const getKitContrastWarnings = (styling: TWorkspaceStyling): TKitContrastWarning[] =>
  getMeasuredWarnings(styling).map(({ surface: _surface, ...warning }) => warning);

const getMeasuredWarnings = (styling: TWorkspaceStyling): TMeasuredWarning[] => {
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
): TMeasuredWarning[] => {
  if (styling.cardArrangement?.linkSurveys !== "cardless") return [];
  const page = getCardlessPageSurface(styling);
  if (!page) return [];
  const warnings: TMeasuredWarning[] = [];
  const check = (key: TStylingColorKey, minimum: number) => {
    const color = palette[key];
    if (!color) return;
    const warning = measure(key, "light", "background", color, page, minimum);
    if (warning) warnings.push(warning);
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
const getFooterLinkWarnings = (styling: TWorkspaceStyling): TMeasuredWarning[] => {
  const color = valid(styling.footerLinkColor?.light);
  if (!color) return [];
  const warning = measure(
    "footerLinkColor",
    "light",
    "background",
    color,
    getFooterLinkSurface(styling),
    AA_CONTRAST_RATIO
  );
  return warning ? [warning] : [];
};

// --- Adjusting colors for readability ---------------------------------------------------------------

type THsl = { h: number; s: number; l: number };

const toHsl = (hex: string): THsl => {
  const full = normalizeHex(hex) ?? "#000000";
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(full.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return { h: h / 6, s, l };
};

const toHex = ({ h, s, l }: THsl): string => {
  const hueToChannel = (p: number, q: number, t: number): number => {
    const u = ((t % 1) + 1) % 1;
    if (u < 1 / 6) return p + (q - p) * 6 * u;
    if (u < 1 / 2) return q;
    if (u < 2 / 3) return p + (q - p) * (2 / 3 - u) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channels = s === 0 ? [l, l, l] : [h + 1 / 3, h, h - 1 / 3].map((t) => hueToChannel(p, q, t));
  return `#${channels
    .map((c) =>
      Math.round(c * 255)
        .toString(16)
        .padStart(2, "0")
    )
    .join("")}`;
};

const LIGHTNESS_STEP = 0.01;

/** Steps the lightness one way, keeping hue and saturation, until the color clears the minimum. */
const stepLightness = (color: string, surface: string, minimum: number, step: number): string | null => {
  const hsl = toHsl(color);
  for (let l = hsl.l + step; l >= 0 && l <= 1; l += step) {
    const candidate = toHex({ ...hsl, l });
    if (getContrastRatio(candidate, surface) >= minimum) return candidate;
  }
  return null;
};

/**
 * The nearest color of the same hue that clears `minimum` on `surface`, stepped the way the warning's
 * direction points; the other way when that runs out; else black or white.
 */
export const adjustForContrast = (color: string, surface: string, minimum: number): string => {
  if (getContrastRatio(color, surface) >= minimum) return color;
  const first = getDirection(color, surface, minimum) === "darker" ? -LIGHTNESS_STEP : LIGHTNESS_STEP;
  return (
    stepLightness(color, surface, minimum, first) ??
    stepLightness(color, surface, minimum, -first) ??
    (getContrastRatio("#000000", surface) >= getContrastRatio("#ffffff", surface) ? "#000000" : "#ffffff")
  );
};

const SHARED_KEYS = new Set<TStylingColorKey>(SHARED_COLOR_KEYS);

/** The light fills that sit in the brand color, when the brand's own Light warning is fixed. */
const getFillsInColor = (
  styling: TWorkspaceStyling,
  warning: TMeasuredWarning,
  color: string
): TStylingColorKey[] =>
  warning.key === "brandColor" && warning.appearance === "light"
    ? FILL_KEYS.filter(
        (key) => key !== "brandColor" && valid(styling[key]?.light)?.toLowerCase() === color.toLowerCase()
      )
    : [];

/** A form path and the color the "Adjust colors for readability" button writes to it. */
export type TContrastFix = { path: `${TStylingColorKey}.${TStylingAppearance}`; color: string };

// One fix can move another check's surface (a darker brand is the button's surface), so the warnings
// are measured again after each round; a color between two clashing surfaces stops at the cap.
const MAX_FIX_ROUNDS = 4;

/** Writes one warning's fix into the styling and `fixes`; the styling unchanged when it has none. */
const applyFix = (
  styling: TWorkspaceStyling,
  warning: TMeasuredWarning,
  fixes: Map<TContrastFix["path"], string>
): TWorkspaceStyling => {
  const color =
    warning.appearance === "light"
      ? valid(styling[warning.key]?.light)
      : resolveDarkColors(styling)[warning.key];
  if (!color) return styling;
  const adjusted = adjustForContrast(color, warning.surface, warning.minimum);
  if (adjusted === color) return styling;
  // A fill in the brand color was left to the brand's warning, so it moves with the brand.
  let next = styling;
  for (const key of [warning.key, ...getFillsInColor(styling, warning, color)]) {
    fixes.set(`${key}.${warning.appearance}`, adjusted);
    next = { ...next, [key]: { ...next[key], [warning.appearance]: adjusted } };
  }
  return next;
};

/**
 * The colors that clear every fixable warning: the light value in Light, a dark override in Dark. The
 * brand color has one value for both appearances, so a Dark warning on it is left for the user.
 */
export const getContrastFixes = (styling: TWorkspaceStyling): TContrastFix[] => {
  const fixes = new Map<TContrastFix["path"], string>();
  let current = styling;
  for (let round = 0; round < MAX_FIX_ROUNDS; round++) {
    const warnings = getMeasuredWarnings(current).filter(
      (warning) => !(warning.appearance === "dark" && SHARED_KEYS.has(warning.key))
    );
    if (warnings.length === 0) break;
    const next = warnings.reduce((styled, warning) => applyFix(styled, warning, fixes), current);
    if (next === current) break;
    current = next;
  }
  return [...fixes].map(([path, color]) => ({ path, color }));
};

/** What the kit's contrast warning offers besides its list of warned colors. */
export interface TContrastAdjustment {
  /** Whether "Adjust colors for readability" is shown: only while it has a color to change. */
  canAdjust: boolean;
  /** Whether the brand color has a Dark warning, which the button leaves for the user to fix. */
  isBrandColorLeft: boolean;
}

export const getContrastAdjustment = (styling: TWorkspaceStyling): TContrastAdjustment => ({
  canAdjust: getContrastFixes(styling).length > 0,
  isBrandColorLeft: getKitContrastWarnings(styling).some(
    (warning) => warning.appearance === "dark" && SHARED_KEYS.has(warning.key)
  ),
});
