import { type Result, err } from "@formbricks/types/error-handlers";
import type { ApiErrorResponse } from "@formbricks/types/errors";

export type SurveyApiError = ApiErrorResponse & { retryAfterMs?: number; retriedAfterRateLimit?: boolean };

// One client rate-limit window per write, even when successive attempts are rate limited.
const MAX_RETRY_WAIT_MS = 60_000;

export const retryDelayMs = (error: SurveyApiError, attempt: number, waitedMs: number): number | null => {
  const waitMs = error.retryAfterMs ?? 1000 * 2 ** attempt;
  return waitedMs + waitMs <= MAX_RETRY_WAIT_MS ? waitMs : null;
};

export const delay = (ms: number): Promise<void> => {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

/** Displays and offline replay get one retry, and only on a definite rate-limit rejection. */
export const retryRateLimited = async <T>(
  send: () => Promise<Result<T, SurveyApiError>>
): Promise<Result<T, SurveyApiError>> => {
  const result = await send();
  if (result.ok || result.error.status !== 429) return result;

  const waitMs = retryDelayMs(result.error, 0, 0);
  if (waitMs === null) return result;
  await delay(waitMs);
  const retry = await send();
  // A different failure on the retry can still leave a live answer blocked behind this write.
  return retry.ok ? retry : err({ ...retry.error, retriedAfterRateLimit: true });
};
