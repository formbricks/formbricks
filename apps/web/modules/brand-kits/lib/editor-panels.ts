import type { TStylingColorKey } from "@formbricks/types/dark-palette";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import { COLOR_DEFAULTS } from "@/lib/styling/constants";
import type { TCustomCssDraft } from "@/modules/custom-css/components/lib/draft";

/** The Style tab's five folding panels, in order (decision of 23 Nov). */
export const STYLE_PANEL_IDS = ["logoAndImages", "colorsAndText", "card", "background", "customCss"] as const;

export type TStylePanelId = (typeof STYLE_PANEL_IDS)[number];

/** Logo and images and Colors and text start open; the rest start folded and show their values. */
export const INITIAL_OPEN_PANELS: ReadonlySet<TStylePanelId> = new Set(["logoAndImages", "colorsAndText"]);

export const withPanelsOpen = (
  current: ReadonlySet<TStylePanelId>,
  ids: readonly TStylePanelId[],
  open: boolean
): ReadonlySet<TStylePanelId> => {
  const next = new Set(current);
  for (const id of ids) {
    if (open) next.add(id);
    else next.delete(id);
  }
  return next;
};

/**
 * The panel holding a color field, so a contrast warning entry can open it before focusing the field:
 * the progress indicator is in Card, the footer link color in Background, the rest in Colors and text.
 */
export const getContrastFieldPanel = (key: TStylingColorKey): TStylePanelId => {
  if (key === "progressIndicatorBgColor") return "card";
  if (key === "footerLinkColor") return "background";
  return "colorsAndText";
};

const DEFAULT_ROUNDNESS = 8;

/** What a folded Card says: its roundness and its card and border colors, Formbricks' where unset. */
export const getCardSummary = (
  styling: TWorkspaceStyling
): { roundness: number | string; colors: string[] } => ({
  roundness: styling.roundness ?? DEFAULT_ROUNDNESS,
  colors: [
    styling.cardBackgroundColor?.light ?? COLOR_DEFAULTS.cardBackgroundColor,
    styling.cardBorderColor?.light ?? COLOR_DEFAULTS.cardBorderColor,
  ],
});

export type TBackgroundSummary =
  | { kind: "color"; color: string }
  | { kind: "image" | "animation" | "upload" | "none" };

/** What a folded Background says: its color, or what kind of background it is. */
export const getBackgroundSummary = (styling: TWorkspaceStyling): TBackgroundSummary => {
  const background = styling.background;
  if (!background?.bgType || !background.bg) return { kind: "none" };
  if (background.bgType === "color") return { kind: "color", color: background.bg };
  return { kind: background.bgType };
};

/** Which appearances a folded Custom CSS has CSS for. */
export const getCustomCssSummary = (draft: TCustomCssDraft): ("light" | "dark")[] =>
  (["light", "dark"] as const).filter((appearance) => draft[appearance].trim() !== "");

type TStylingPanelId = Exclude<TStylePanelId, "customCss">;

const CARD_KEYS = new Set([
  "roundness",
  "cardBackgroundColor",
  "cardBorderColor",
  "highlightBorderColor",
  "cardArrangement",
  "linkSurveyCardWidth",
  "hideProgressBar",
  "progressTrackHeight",
  "progressTrackBgColor",
  "progressIndicatorBgColor",
]);
const BACKGROUND_KEYS = new Set(["background", "footerLinkColor"]);
const LOGO_KEYS = new Set(["logo", "isLogoHidden"]);
const COLORS_AND_TEXT_KEYS = new Set(["brandColor", "pageFont"]);
const COLORS_AND_TEXT_PREFIXES = ["button", "input", "option", "element"];

/** The panel a styling key is edited in, or `null` for keys no panel shows (e.g. `overwriteThemeStyling`). */
export const getStylingKeyPanel = (key: string): TStylingPanelId | null => {
  if (LOGO_KEYS.has(key)) return "logoAndImages";
  if (CARD_KEYS.has(key)) return "card";
  if (BACKGROUND_KEYS.has(key)) return "background";
  if (COLORS_AND_TEXT_KEYS.has(key) || COLORS_AND_TEXT_PREFIXES.some((prefix) => key.startsWith(prefix)))
    return "colorsAndText";
  return null;
};

// Unset, `null` and empty objects all mean "not set", so `{ light: "#fff", dark: null }` equals `{ light: "#fff" }`.
const normalize = (value: unknown): unknown => {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) return value.map(normalize);
  if (typeof value !== "object") return value;
  const entries = Object.entries(value)
    .map(([key, inner]) => [key, normalize(inner)] as const)
    .filter(([, inner]) => inner !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
};

const isSameValue = (a: unknown, b: unknown) =>
  JSON.stringify(normalize(a) ?? null) === JSON.stringify(normalize(b) ?? null);

/**
 * The survey editor's panels whose every value is still the brand kit's, so the folded panel says
 * "From <kit>" (ENG-7663). A value the survey leaves unset falls back to `defaults`, as the kit's does.
 */
export const getInheritedPanels = (
  styling: Record<string, unknown>,
  kitStyling: Record<string, unknown> | null,
  defaults: Record<string, unknown>
): ReadonlySet<TStylingPanelId> => {
  const inherited = new Set<TStylingPanelId>(["logoAndImages", "colorsAndText", "card", "background"]);
  const keys = new Set([...Object.keys(styling), ...Object.keys(kitStyling ?? {})]);
  for (const key of keys) {
    const panel = getStylingKeyPanel(key);
    if (!panel || !inherited.has(panel)) continue;
    const surveyValue = styling[key] ?? defaults[key];
    const kitValue = kitStyling?.[key] ?? defaults[key];
    if (!isSameValue(surveyValue, kitValue)) inherited.delete(panel);
  }
  return inherited;
};
