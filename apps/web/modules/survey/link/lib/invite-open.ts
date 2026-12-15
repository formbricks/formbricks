import { retryUnlessClientError, v3RetryDelay } from "@/modules/api/lib/v3-client";
import { isLinkSurveyGoneApiError } from "./api-client";

/** How many times the `/i/` page repeats an open call that failed on the way (network) or on the server (5xx). */
export const SURVEY_INVITE_OPEN_RETRIES = 1;

/**
 * What the `/i/` page's open call came to: the invite opened; the link stopped being answerable since the
 * page loaded (a 404: the page re-renders the screen a fresh load shows); or a failure the page shows.
 */
export type TSurveyInviteOpenOutcome<T> =
  | { kind: "opened"; value: T }
  | { kind: "gone" }
  | { kind: "failed"; error: unknown };

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Make the open call, repeating it once after a network error or a 5xx, as a v3 read is retried. Another
 * 4xx is the server's answer and is not repeated. `pause` waits before the repeat (injected in tests).
 */
export const openSurveyInviteWithRetry = async <T>(
  open: () => Promise<T>,
  pause: (ms: number) => Promise<void> = wait
): Promise<TSurveyInviteOpenOutcome<T>> => {
  const shouldRetry = retryUnlessClientError(SURVEY_INVITE_OPEN_RETRIES);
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
