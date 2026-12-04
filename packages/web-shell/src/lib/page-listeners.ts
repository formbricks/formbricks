import type { TWebCommandArgs } from "@formbricks/sdk-core/web";
import { addNoCodeListeners, removeNoCodeListeners } from "@/lib/no-code";
import { addPageChangeListeners, removePageChangeListeners } from "@/lib/page";

/**
 * The listeners a set-up shell adds to the page: SPA navigation (page-view and time-on-page actions) and
 * clicks, exit intent and scroll (the other no-code actions). They stay for the life of the document.
 *
 * The old JS Core took them off on `beforeunload`. That event also fires for a navigation the visitor
 * then cancels, and before a page goes into the back/forward cache, so the page came back without them.
 */

export const removePageListeners = (): void => {
  removePageChangeListeners();
  removeNoCodeListeners();
};

export const addPageListeners = ({
  onPageChange,
  onNoCodeEvent,
}: {
  onPageChange: () => void;
  onNoCodeEvent: (event: TWebCommandArgs["noCodeAction"]) => void;
}): void => {
  addPageChangeListeners(onPageChange);
  addNoCodeListeners(onNoCodeEvent);
};
