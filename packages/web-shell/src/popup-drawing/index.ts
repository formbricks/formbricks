// The Pop-up's drawing code, its own file (`/js/sdk/web-popup.js`, ADR 0110): every page loads the web
// shell, few ever show a Pop-up. The shell loads this when a Pop-up is about to show (`lib/popup-drawing.ts`)
// and reads it from the `formbricksPopupDrawing` global the IIFE build assigns. What it exports changes
// add-only (`TPopupDrawing`): shells from earlier builds load the newest copy under the same name.
export { loadPopupImages, renderPopup } from "@formbricks/creatives";
