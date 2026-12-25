import type { TSurvey } from "@formbricks/types/surveys/types";

/** How long the widget stays on the ending card before it closes itself on a site. */
const ENDING_CARD_CLOSE_DELAY_MS = 3000;

/**
 * After how long a finished web/app survey closes itself, or null when it stays open: the rule of the live
 * widget (`packages/surveys/src/lib/ending-close.ts`), which leaves a survey shown inline, as here, alone.
 */
export const getWidgetCloseDelay = ({
  endings,
  keepEndingCardOpen,
}: Pick<TSurvey, "endings" | "keepEndingCardOpen">): number | null => {
  if (endings.length === 0) return 0;
  if (endings[0].type === "redirectToUrl" || keepEndingCardOpen) return null;
  return ENDING_CARD_CLOSE_DELAY_MS;
};
