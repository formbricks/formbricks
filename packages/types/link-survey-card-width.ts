import type { TLinkSurveyCardWidthOptions } from "./styling";

/**
 * The widths of a link survey's card.
 *
 * Split from `./styling`, which re-exports everything here, so the survey renderer can
 * import them without bundling zod (ENG-7995). Keep it zod-free.
 */

export const LINK_SURVEY_CARD_WIDTH_MAX: Record<TLinkSurveyCardWidthOptions, string> = {
  narrow: "clamp(17.5rem, 88vw, 30rem)",
  default: "clamp(20rem, 92vw, 40rem)",
  wide: "clamp(24rem, 96vw, 60rem)",
};

export const getLinkSurveyCardMaxWidth = (cardWidth?: TLinkSurveyCardWidthOptions | null): string =>
  LINK_SURVEY_CARD_WIDTH_MAX[cardWidth ?? "default"];
