/** The one storage key, shared with the old JS Core until 7.0 (ADR 0067). Never change it. */
export const STORAGE_KEY = "formbricks-js";
// sessionStorage: debug mode stays on for the rest of the tab once `?formbricksDebug=true` is seen.
export const DEBUG_SESSION_STORAGE_KEY = "formbricks-debug";
// The renderer mounts the modal here (`packages/surveys/src/index.ts`).
export const CONTAINER_ID = "formbricks-modal-container";
// Shipped id contract with the renderer (packages/surveys/src/lib/live-region.ts); never change it.
export const LIVE_REGION_ID = "formbricks-live-region";
export const RECAPTCHA_SCRIPT_ID = "formbricks-recaptcha-script";
export const DEBUG_PANEL_SCRIPT_ID = "formbricks-debug-panel-script";
