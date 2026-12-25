/** Asks again while the answer is a refusal: `run`'s first other answer, or the last refusal. */
export type TBusyRetry = <T>(
  run: () => Promise<T>,
  /** The refusal an answer is, if it is one. */
  refusalOf: (answer: T) => Response | undefined
) => Promise<T>;

/** What a refusal asks its caller to wait, at least a second. */
const retryAfterSeconds = (refusal: Response): number =>
  Math.max(1, Number(refusal.headers.get("Retry-After")) || 1);

/**
 * Waits out refused queries as long as each `Retry-After` says, `maxWaitSeconds` in all over every call.
 * The dashboard behind a download shares its reader's query slots, so a full house is usually gone a moment
 * later. Stops asking once `signal` aborts.
 */
export const createBusyRetry = (maxWaitSeconds: number, signal: AbortSignal): TBusyRetry => {
  let secondsLeft = maxWaitSeconds;
  return async (run, refusalOf) => {
    let answer = await run();
    for (;;) {
      const refusal = refusalOf(answer);
      if (!refusal || signal.aborted) return answer;
      const wait = retryAfterSeconds(refusal);
      if (wait > secondsLeft) return answer;
      secondsLeft -= wait;
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
      if (signal.aborted) return answer;
      answer = await run();
    }
  };
};
