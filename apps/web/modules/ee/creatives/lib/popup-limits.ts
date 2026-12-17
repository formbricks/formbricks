/**
 * The caps of a Pop-up creative, one name each, for the editor to read. The v3 schemas
 * (`docs/api-v3-reference/src/components/schemas/Popup*.yml`) declare the same values, so the generated
 * validators enforce them on every write path (create, patch, duplicate, MCP); `popup-limits.test.ts`
 * holds the two to each other. The one cap a schema cannot state, a Text's characters summed over its
 * runs, is checked by `write-rules.ts`.
 */

/** Sections in one Pop-up. */
export const POPUP_MIN_SECTIONS = 1;
export const POPUP_MAX_SECTIONS = 10;

/** Content items in one Section. */
export const POPUP_MAX_ITEMS_PER_SECTION = 10;

/** A Section's or a content item's id. */
export const POPUP_MAX_ID_LENGTH = 64;

/** A Headline, a Button label, an Image's text alternative and the accessible name, per language. */
export const POPUP_MAX_PLAIN_TEXT_LENGTH = 200;

/** A Text, per language: its characters summed over every run, and its runs. */
export const POPUP_MAX_TEXT_LENGTH = 2000;
export const POPUP_MAX_TEXT_RUNS = 100;

/** A link in a Text run, the Button's link, and an Image's or a Section photo's upload URL. */
export const POPUP_MAX_URL_LENGTH = 2048;

/** The dialog's width on desktop, in px. */
export const POPUP_MIN_WIDTH = 320;
export const POPUP_MAX_WIDTH = 1200;
export const POPUP_DEFAULT_WIDTH = 480;

/** The custom styles' corner radius and the padding per device, in px. */
export const POPUP_MAX_BORDER_RADIUS = 100;
export const POPUP_MAX_PADDING = 64;

/** The delay before a Pop-up shows, in whole seconds. */
export const POPUP_MAX_DELAY_SECONDS = 3600;
export const POPUP_DEFAULT_DELAY_SECONDS = 0;

// The custom backdrop's opacity is the survey overlay's own range: `OVERLAY_OPACITY_MIN` / `_MAX` in
// `@formbricks/types/overlay`, which the survey's overlay controls already read.

/** The Pop-up's own Custom CSS, light and dark together, in UTF-8 bytes: every creative's cap. */
export const POPUP_MAX_CUSTOM_CSS_BYTES = 20_000;

/**
 * An Image's or a Section photo's file: the types a Pop-up shows (no SVG, which can carry scripts, and no
 * HEIC, which browsers can't show) and its size. Storage serves a file with the type its extension names;
 * a Pop-up save also reads the first bytes of each file it first shows and refuses one that is not an
 * image of that type (`popup-upload-type.ts`), as defence in depth.
 */
export const POPUP_IMAGE_EXTENSIONS = ["png", "jpeg", "jpg", "webp", "gif"] as const;
export const POPUP_MAX_IMAGE_SIZE_MB = 5;
