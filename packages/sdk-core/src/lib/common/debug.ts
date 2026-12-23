import { isDebugEnabled } from "@/bridge/host";
import { emitDebugEventToShell } from "@/lib/common/events";
import type { TDebugPopupEvent, TDebugSurveyEvent } from "@/types/debug";

export { isDebugEnabled };

/**
 * Debug mode only (`start.debug`): why each survey on a fired trigger did or did not show. The web shell
 * keeps the page's events for a late subscriber such as the debug panel; SDK Core only sends them.
 */
export const emitDebugSurveyEvent = (event: Omit<TDebugSurveyEvent, "type" | "at">): void => {
  if (!isDebugEnabled()) return;
  emitDebugEventToShell({ type: "survey", at: Date.now(), ...event });
};

/** Debug mode only: what became of a Pop-up on this page view (ENG-7810), for the debug panel. */
export const emitDebugPopupEvent = (event: Omit<TDebugPopupEvent, "type" | "at">): void => {
  if (!isDebugEnabled()) return;
  emitDebugEventToShell({ type: "popup", at: Date.now(), ...event });
};
