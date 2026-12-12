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

export const addCleanupEventListeners = (): void => {
  if (areRemoveEventListenersAdded) return;
  window.addEventListener("beforeunload", () => {
    clearWorkspaceStateExpiryCheckListener();
    clearUserStateExpiryCheckListener();
    removePageUrlEventListeners();
    removeClickEventListener();
    removeExitIntentListener();
    removeScrollDepthListener();
    clearTimeOnPageTimers();
  });
  // Changes kept in memory (the user state's expiry tick) are written once, as the page goes away.
  window.addEventListener("pagehide", () => {
    Config.getInstance().save();
  });
  areRemoveEventListenersAdded = true;
};

export const removeCleanupEventListeners = (): void => {
  if (!areRemoveEventListenersAdded) return;
  window.removeEventListener("beforeunload", () => {
    clearWorkspaceStateExpiryCheckListener();
    clearUserStateExpiryCheckListener();
    removePageUrlEventListeners();
    removeClickEventListener();
    removeExitIntentListener();
    removeScrollDepthListener();
    clearTimeOnPageTimers();
  });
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
