/** Most responses one in-progress check takes: the longest array an internal request may carry. */
export const IN_PROGRESS_CHECK_MAX_RESPONSES = 1000;

/** Far above the two short strings the call sends. Anyone can send one, so far below the 2 MB default. */
export const SURVEY_CONTINUATION_BODY_LIMIT_BYTES = 16 * 1024;

/** A key is a response ID, a dot and 43 characters. */
export const CONTINUE_KEY_MAX_LENGTH = 128;

/** A link's PIN and email tokens are signed JWTs we made; the bound only keeps a caller from sending more. */
export const GATE_TOKEN_MAX_LENGTH = 4096;

export const RESPONSE_ID_MAX_LENGTH = 64;
