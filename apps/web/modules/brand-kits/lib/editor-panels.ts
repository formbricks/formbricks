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
