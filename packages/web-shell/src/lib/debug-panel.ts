import { DEBUG_PANEL_SCRIPT_ID } from "@/lib/constants";

/** Where the Formbricks server serves the debug panel (`src/debug-panel`, its own bundle). */
export const getDebugPanelUrl = (appUrl: string): string => `${appUrl}/js/sdk/web-debug.js`;

/**
 * In debug mode (`?formbricksDebug=true`), loads the debug panel once setup has run. It is a separate
 * file, so the SDK every visitor downloads carries none of its code; it subscribes to `formbricks_debug`
 * and gets what already happened on the page first.
 */
export const loadDebugPanel = (appUrl: string): void => {
  if (document.getElementById(DEBUG_PANEL_SCRIPT_ID)) return;
  const script = document.createElement("script");
  script.id = DEBUG_PANEL_SCRIPT_ID;
  script.src = getDebugPanelUrl(appUrl);
  script.async = true;
  // A strict nonce CSP blocks a script without the page's nonce.
  if (window.__formbricksNonce) script.nonce = window.__formbricksNonce;
  document.head.appendChild(script);
};
