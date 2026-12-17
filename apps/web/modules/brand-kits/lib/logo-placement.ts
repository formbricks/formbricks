import type { TSurveyCardLogo } from "@formbricks/types/formbricks-surveys";
import type { TLogo } from "@formbricks/types/styling";
import type { TBrandKitLogoPlacement } from "../types";

/**
 * Where a brand kit puts its logo on link surveys (ENG-7668). Client-safe: the link page, the editor
 * previews and the kit editor's control all read it.
 */
export const BRAND_KIT_LOGO_PLACEMENTS = [
  "topLeft",
  "topCenter",
  "topRight",
  "card",
] as const satisfies readonly TBrandKitLogoPlacement[];

/** Where the logo always was, and where upgraded kits keep it. Matches the database default. */
export const DEFAULT_LOGO_PLACEMENT: TBrandKitLogoPlacement = "topLeft";

/** The logo's place along the top edge: `start` is the left in left-to-right text and the right in RTL. */
export type TLogoAlign = "start" | "center" | "end";

const ALIGN: Record<Exclude<TBrandKitLogoPlacement, "card">, TLogoAlign> = {
  topLeft: "start",
  topCenter: "center",
  topRight: "end",
};

const START_CORNER = "top-3 left-3 md:top-7 md:left-7";
const END_CORNER = "top-3 right-3 md:top-7 md:right-7";

/**
 * Where the link page pins the logo above the survey. `start` keeps the corner it always had: left, or
 * right in a right-to-left survey; `end` is the other corner.
 */
export const getLogoOverlayClassName = (align: TLogoAlign, dir: "ltr" | "rtl" | "auto"): string => {
  if (align === "center") return "top-3 left-1/2 -translate-x-1/2 md:top-7";
  const isStartLeft = dir !== "rtl";
  return (align === "start") === isStartLeft ? START_CORNER : END_CORNER;
};

/** Where the editor previews pin the logo above the survey (always left to right). */
export const getPreviewLogoClassName = (align: TLogoAlign): string =>
  ({ start: "top-5 left-5", center: "top-5 left-1/2 -translate-x-1/2", end: "top-5 right-5" })[align];

/** Aligns the logo in a row above a cardless survey; flex start follows the text direction. */
export const getLogoRowClassName = (align: TLogoAlign): string =>
  ({ start: "flex justify-start", center: "flex justify-center", end: "flex justify-end" })[align];

/**
 * Where a link survey draws its logo. `onCard`: inside the survey card, at its top. Otherwise on the page
 * above the survey, at `align`. A cardless survey has no card, so `card` shows like top left there.
 */
export const getLinkSurveyLogoLayout = (
  placement: TBrandKitLogoPlacement | null | undefined,
  { isCardless }: { isCardless: boolean }
): { onCard: boolean; align: TLogoAlign } => {
  const resolved = placement ?? DEFAULT_LOGO_PLACEMENT;
  if (resolved === "card") return { onCard: !isCardless, align: "start" };
  return { onCard: false, align: ALIGN[resolved] };
};

/**
 * The logo the survey card shows, for a kit that puts its logo on the card: the logo set in the applied
 * styling, else the kit's (as `resolveSurveyLook` picks it). None for a top placement, a hidden or missing
 * logo, or a cardless survey, which shows its logo in the row above instead.
 */
export const getSurveyCardLogo = ({
  placement,
  styling,
  kitLogo,
  isCardless,
  alt,
}: {
  placement: TBrandKitLogoPlacement | null | undefined;
  styling: { logo?: TLogo | null; isLogoHidden?: boolean | null };
  kitLogo: TLogo | null | undefined;
  isCardless: boolean;
  alt: string;
}): TSurveyCardLogo | null => {
  if (styling.isLogoHidden || !getLinkSurveyLogoLayout(placement, { isCardless }).onCard) return null;
  const logo = styling.logo?.url ? styling.logo : kitLogo;
  if (!logo?.url) return null;
  return { url: logo.url, bgColor: logo.bgColor, alt };
};
