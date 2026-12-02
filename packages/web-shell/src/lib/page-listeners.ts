import type { TWebCommandArgs } from "@formbricks/sdk-core/web";
import { addNoCodeListeners, removeNoCodeListeners } from "@/lib/no-code";
import { addPageChangeListeners, removePageChangeListeners } from "@/lib/page";

/**
 * The listeners a set-up shell adds to the page: SPA navigation (page-view and time-on-page actions) and
 * clicks, exit intent and scroll (the other no-code actions). As in the old JS Core they come off when the
 * page unloads (`beforeunload`).
 *
 * The old JS Core removed its `beforeunload` cleanup by passing a new function, so it was never removed;
 * here the same function is added once and removed with the rest.
 */

let isCleanupAdded = false;

export const removePageListeners = (): void => {
  removePageChangeListeners();
  removeNoCodeListeners();
  if (!isCleanupAdded) return;
  window.removeEventListener("beforeunload", removePageListeners);
  isCleanupAdded = false;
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
  if (isCleanupAdded) return;
  window.addEventListener("beforeunload", removePageListeners);
  isCleanupAdded = true;
};
