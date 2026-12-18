import { Config } from "@/lib/common/config";
import { removeCreatives } from "@/lib/creatives/creatives";
import {
  addClickEventListener,
  addExitIntentListener,
  addPageUrlEventListeners,
  addScrollDepthListener,
  clearTimeOnPageTimers,
  removeClickEventListener,
  removeExitIntentListener,
  removePageUrlEventListeners,
  removeScrollDepthListener,
} from "@/lib/survey/no-code-action";
import { addUserStateExpiryCheckListener, clearUserStateExpiryCheckListener } from "@/lib/user/state";
import {
  addWorkspaceStateExpiryCheckListener,
  clearWorkspaceStateExpiryCheckListener,
} from "@/lib/workspace/state";

let areRemoveEventListenersAdded = false;

export const addEventListeners = (): void => {
  addWorkspaceStateExpiryCheckListener();
  addUserStateExpiryCheckListener();
  addPageUrlEventListeners();
  addClickEventListener();
  addExitIntentListener();
  addScrollDepthListener();
};

// Named, so `removeCleanupEventListeners` removes the very listeners `addCleanupEventListeners` added: an
// inline arrow there is a new function and removed nothing.
const onBeforeUnload = (): void => {
  clearWorkspaceStateExpiryCheckListener();
  clearUserStateExpiryCheckListener();
  removePageUrlEventListeners();
  removeClickEventListener();
  removeExitIntentListener();
  removeScrollDepthListener();
  clearTimeOnPageTimers();
};

// Changes kept in memory (the user state's expiry tick) are written once, as the page goes away.
const onPageHide = (): void => {
  Config.getInstance().save();
};

export const addCleanupEventListeners = (): void => {
  if (areRemoveEventListenersAdded) return;
  window.addEventListener("beforeunload", onBeforeUnload);
  window.addEventListener("pagehide", onPageHide);
  areRemoveEventListenersAdded = true;
};

export const removeCleanupEventListeners = (): void => {
  if (!areRemoveEventListenersAdded) return;
  window.removeEventListener("beforeunload", onBeforeUnload);
  window.removeEventListener("pagehide", onPageHide);
  areRemoveEventListenersAdded = false;
};

export const removeAllEventListeners = (): void => {
  removeCreatives();
  clearWorkspaceStateExpiryCheckListener();
  clearUserStateExpiryCheckListener();
  removePageUrlEventListeners();
  removeClickEventListener();
  removeExitIntentListener();
  removeScrollDepthListener();
  clearTimeOnPageTimers();
  removeCleanupEventListeners();
};
