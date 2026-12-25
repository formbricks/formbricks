/**
 * Error names and codes the survey renderer matches on.
 *
 * Split from `./errors`, which re-exports everything here, so the survey renderer can
 * import them without bundling zod (ENG-7995). Keep it zod-free.
 */

export const FILE_UPLOAD_ERROR_NAMES = {
  INVALID_FILE_NAME: "InvalidFileNameError",
  STORAGE_NOT_CONFIGURED: "StorageNotConfiguredError",
  STORAGE_UPLOAD_FAILED: "StorageUploadFailedError",
  FILE_TOO_LARGE: "FileTooLargeError",
} as const;

/**
 * Stable, locale-independent marker placed in an ApiErrorResponse's `details.code` when a
 * response update is rejected because the response was already finalized. Clients key off this
 * instead of the human-readable (and potentially localized/reworded) error message.
 */
export const RESPONSE_ALREADY_FINISHED_ERROR_CODE = "response_already_finished";

/**
 * Stable marker in `details.code` when a response is refused because its survey or link was closed (paused,
 * completed, archived, or turned invite-only) while the respondent was answering, so the survey can say so.
 */
export const SURVEY_CLOSED_ERROR_CODE = "survey_closed";
