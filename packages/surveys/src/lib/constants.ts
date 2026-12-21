export const FILE_PICK_EVENT = "formbricks:onFilePick";
/** The most files one File Upload answer holds. */
export const FILE_LIMIT = 25;
/**
 * The largest file a native pick (Android SDK) may send, checked on its base64 length before decoding.
 * Kept apart from the question's max file size, which optimizing can make a bigger photo meet, and far
 * above what a WebView event carries in practice.
 */
export const NATIVE_PICK_MAX_FILE_MB = 256;
export const RECAPTCHA_VERIFICATION_ERROR_CODE = "recaptcha_verification_failed";
