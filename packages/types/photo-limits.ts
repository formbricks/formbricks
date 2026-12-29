/**
 * Photo optimization limits on File Upload questions (ENG-6863). Here, not in the survey bundle, so the
 * editor text that names the limits and the tests read the same values the optimizer uses.
 * The size profile (ENG-8295) is fixed in code: no editor or API setting.
 *
 * Split from `./storage`, which re-exports everything here, so the survey renderer can import them
 * without bundling zod (ENG-7995). Keep it zod-free.
 */

export const PHOTO_MAX_LONG_EDGE = 2560;
// The limits (ENG-8304): past either, decoding can run a phone out of memory, so the original goes up.
export const PHOTO_MAX_SOURCE_MB = 32;
export const PHOTO_MAX_SOURCE_BYTES = PHOTO_MAX_SOURCE_MB * 1024 * 1024;
export const PHOTO_MAX_MEGAPIXELS = 64;
export const PHOTO_MAX_PIXELS = PHOTO_MAX_MEGAPIXELS * 1_000_000;
