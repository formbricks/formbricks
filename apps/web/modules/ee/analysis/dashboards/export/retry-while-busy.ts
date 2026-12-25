/** How often, and how long apart, a chart asks for one of its reader's query slots before it fails. */
export const BUSY_ATTEMPTS = 15;
export const BUSY_WAIT_MS = 1000;

/**
 * `run`'s first answer that is not `isBusy`, or its last one. The dashboard behind a download shares the
 * reader's slots, so a full house is usually gone a moment later.
 */
export const retryWhileBusy = async <T>(
  run: () => Promise<T>,
  isBusy: (answer: T) => boolean
): Promise<T> => {
  let answer = await run();
  for (let attempt = 1; attempt < BUSY_ATTEMPTS && isBusy(answer); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT_MS));
    answer = await run();
  }
  return answer;
};
