// The creatives renderer: `resolve` decides what a page shows, `render` draws it. Bundled into
// js-core, so keep it small, zod-free and free of runtime dependencies (`import type` only).
export { resolveClick, type TCreativeClick } from "./click";
export { getClockOffset } from "./clock";
export {
  MAX_COUNTED_PAGE_LENGTH,
  MAX_CREATIVE_EVENTS_PER_REQUEST,
  type TCreativeEvent,
  type TCreativeEventType,
  type TCreativeEventsBody,
  getCountedPage,
} from "./events";
export { type TVisitorLanguage, matchLanguage, toLanguageBase, toLanguageKey } from "./language";
// The Pop-up (ADR 0107, 0108): only the web shell and the editor preview import these. The old script
// must not: its size test checks that the Pop-up's drawing code doesn't reach its bundle.
export { loadPopupImages } from "./popup-images";
export {
  POPUP_CLASS_NAMES,
  POPUP_ROOT_CLASS,
  POPUP_SURVEY_SLOT,
  getPopupImageWidth,
  popupContentFillsSection,
  renderPopup,
  type TPopupCloseReason,
  type TPopupHandle,
  type TRenderPopupOptions,
} from "./popup-render";
export {
  getPopupView,
  resolvePopupOpeners,
  resolvePopups,
  type TPopupSkipReason,
  type TResolvePopupOpenersInput,
  type TResolvePopupOpenersResult,
  type TResolvePopupsInput,
  type TResolvePopupsResult,
} from "./popup-resolve";
export {
  CREATIVE_INSET_PROPERTY,
  CREATIVE_PHONE_MEDIA,
  CREATIVE_ROOT_CLASS,
  render,
  type TRenderOptions,
} from "./render";
export {
  resolve,
  type TCreativePage,
  type TResolveInput,
  type TResolveResult,
  type TResolveSurvey,
} from "./resolve";
export { CREATIVE_SHARE_STORAGE_KEY, createShareRolls } from "./share";
export { DEFAULT_CREATIVE_STYLE } from "./style";
export type * from "./types";
