import {
  RESPONSE_ALREADY_FINISHED_ERROR_CODE,
  SURVEY_CLOSED_ERROR_CODE,
} from "@formbricks/types/error-codes";
import type { ApiErrorResponse } from "@formbricks/types/errors";
import type { TQuotaFullResponse } from "@formbricks/types/quota";
import { RECAPTCHA_VERIFICATION_ERROR_CODE } from "@/lib/constants";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";

/**
 * 4xx client errors are permanent: the server is reachable and is rejecting the request.
 * Re-sending the identical payload will keep failing, so these must not be retried
 * (neither automatic backoff nor manual Retry) and the item must be dropped from the queue.
 *
 * Excluded (kept for retry) — the semantically transient/recoverable 4xx codes:
 *   401 (auth may recover after a token refresh),
 *   404 (the offline sync path treats it as "create never reached the server" and retries
 *        as a fresh createResponse),
 *   408 (Request Timeout) and 425 (Too Early) — explicitly retryable,
 *   429 (rate limited — transient).
 */
const RETRYABLE_CLIENT_ERROR_STATUSES = new Set([401, 404, 408, 425, 429]);

export function isTerminalClientError(error?: ApiErrorResponse): boolean {
  if (!error) return false;
  return error.status >= 400 && error.status < 500 && !RETRYABLE_CLIENT_ERROR_STATUSES.has(error.status);
}

/**
 * The response can no longer be updated because it was already finalized out-of-band
 * (e.g. a second tab / email link scanner finished the same single-use response).
 *
 * Primary signal is the stable, locale-independent marker the server sets in details.code.
 * The 409 status and the legacy English-message check are kept as fallbacks so detection
 * still works against older servers that predate the marker.
 */
export function isResponseAlreadyCompletedError(error?: ApiErrorResponse): boolean {
  if (!error) return false;
  return (
    error.details?.code === RESPONSE_ALREADY_FINISHED_ERROR_CODE ||
    error.status === 409 ||
    (error.status === 400 && typeof error.message === "string" && error.message.includes("already finished"))
  );
}

export function getTerminalClientErrorCode(error?: ApiErrorResponse): TResponseErrorCodesEnum {
  // Terminal 4xx items are dropped from the queue, so a manual Retry is pointless — return a
  // non-retryable code (never ResponseSendingError, which renders the retryable "servers
  // cannot be reached" UI).
  if (isResponseAlreadyCompletedError(error)) return TResponseErrorCodesEnum.ResponseAlreadyCompleted;
  if (error?.details?.code === SURVEY_CLOSED_ERROR_CODE) return TResponseErrorCodesEnum.SurveyClosed;
  return TResponseErrorCodesEnum.ResponseSendingErrorPermanent;
}

export function isQuotaFullResponse(data: unknown): data is TQuotaFullResponse {
  return typeof data === "object" && data !== null && "quotaFull" in data;
}

export function isRecaptchaError(error: ApiErrorResponse): boolean {
  return error.details?.code === RECAPTCHA_VERIFICATION_ERROR_CODE;
}
