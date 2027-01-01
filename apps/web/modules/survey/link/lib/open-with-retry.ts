import { retryUnlessClientError, v3RetryDelay } from "@/modules/api/lib/v3-client";
import { isLinkSurveyGoneApiError } from "./api-client";

/** How many times a page repeats its open call when that failed on the way (network) or on the server (5xx). */
const OPEN_RETRIES = 1;

/**
 * What a page's open call (the invite of `/i/`, the earlier answers of `/s/`) came to: it opened; the link stopped being answerable since the
 * page loaded (a 404: the page re-renders the screen a fresh load shows); or a failure the page shows.
 */
export type TOpenOutcome<T> =
  | { kind: "opened"; value: T }
  | { kind: "gone" }
  | { kind: "failed"; error: unknown };

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Make the open call, repeating it once after a network error or a 5xx, as a v3 read is retried. Another
 * 4xx is the server's answer and is not repeated. `pause` waits before the repeat (injected in tests).
 */
export const openWithRetry = async <T>(
  open: () => Promise<T>,
  pause: (ms: number) => Promise<void> = wait
): Promise<TOpenOutcome<T>> => {
  const shouldRetry = retryUnlessClientError(OPEN_RETRIES);
  for (let failures = 0; ; failures++) {
    try {
      return { kind: "opened", value: await open() };
    } catch (error) {
      if (isLinkSurveyGoneApiError(error)) return { kind: "gone" };
      if (!shouldRetry(failures, error)) return { kind: "failed", error };
      await pause(v3RetryDelay(failures, error));
    }
  }
};
