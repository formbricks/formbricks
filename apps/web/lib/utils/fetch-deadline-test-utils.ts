import { type MockInstance, vi } from "vitest";

/**
 * A `fetch` whose provider never answers: the request settles only when its `signal` aborts it, and
 * rejects with the signal's reason (a `TimeoutError` for `AbortSignal.timeout`). Without a signal it
 * never settles, so a call site that sets no deadline hangs its test.
 */
export const hungFetch = () =>
  vi.fn(
    (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })
  );

/**
 * Keeps the real `AbortSignal.timeout`, but shortened to a few milliseconds, so a test sees a deadline
 * actually fire without waiting out the production value. Pass `only` to shorten just the deadline of
 * that length and leave every other one at its real value, so a test can show which deadline ended the
 * request. The returned spy records the values the code asked for. Restore it with
 * `vi.restoreAllMocks()`.
 */
export const shortenFetchDeadlines = (only?: number): MockInstance<typeof AbortSignal.timeout> => {
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  return vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((ms) => realTimeout(only === undefined || ms === only ? 20 : ms));
};
