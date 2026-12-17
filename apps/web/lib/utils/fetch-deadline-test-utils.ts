import { type MockInstance, vi } from "vitest";
import { toError } from "@/lib/utils/to-error";

/**
 * A `fetch` whose provider never answers: the request settles only when its `signal` aborts it, and
 * rejects with the signal's reason (a `TimeoutError` for `AbortSignal.timeout`). Without a signal it
 * never settles, so a call site that sets no deadline hangs its test.
 */
export const hungFetch = () =>
  vi.fn(
    (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(toError(init.signal?.reason)));
      })
  );

/**
 * A `fetch` whose provider sends headers and the start of a body, then stalls: the body errors only
 * when the request's `signal` aborts, as a real fetch body does. Without a signal it never ends, so a
 * call site whose deadline stops at the headers hangs its test.
 */
export const stalledBodyFetch = (bodyStart: string) =>
  vi.fn((_input: string | URL | Request, init?: RequestInit) =>
    Promise.resolve(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(bodyStart));
            init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
          },
        }),
        { status: 200 }
      )
    )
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
