import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createBusyRetry } from "./busy-retry";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const answerOf = (status: number, retryAfter?: number) =>
  new Response(null, { status, headers: retryAfter ? { "Retry-After": String(retryAfter) } : {} });
const refusalOf = (answer: Response) => (answer.status === 429 ? answer : undefined);
const open = new AbortController().signal;

test("waits as long as the refusal says, then asks again", async () => {
  const run = vi.fn().mockResolvedValueOnce(answerOf(429, 20)).mockResolvedValue(answerOf(200));
  const answer = createBusyRetry(60, open)(run, refusalOf);
  await vi.advanceTimersByTimeAsync(19_999);
  expect(run).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect((await answer).status).toBe(200);
  expect(run).toHaveBeenCalledTimes(2);
});

test("gives up with the last refusal once it has waited long enough in all", async () => {
  const run = vi.fn().mockResolvedValue(answerOf(429, 25));
  const retry = createBusyRetry(60, open);
  const first = retry(run, refusalOf);
  await vi.runAllTimersAsync();
  expect((await first).status).toBe(429);
  expect(run).toHaveBeenCalledTimes(3);

  // A later query of the same chart has only what is left to wait, 10 seconds.
  expect((await retry(run, refusalOf)).status).toBe(429);
  expect(run).toHaveBeenCalledTimes(4);
});

test("a failure that is no refusal is answered at once", async () => {
  const run = vi.fn().mockResolvedValue(answerOf(502));
  expect((await createBusyRetry(60, open)(run, refusalOf)).status).toBe(502);
  expect(run).toHaveBeenCalledTimes(1);
});

test("does not ask again when the download stops during the wait", async () => {
  const download = new AbortController();
  const run = vi.fn().mockResolvedValue(answerOf(429, 20));
  const answer = createBusyRetry(60, download.signal)(run, refusalOf);
  await vi.advanceTimersByTimeAsync(5000);
  download.abort();
  await vi.runAllTimersAsync();
  expect((await answer).status).toBe(429);
  expect(run).toHaveBeenCalledTimes(1);
});

test("does not ask again once the download was stopped", async () => {
  const run = vi.fn().mockResolvedValue(answerOf(429));
  expect((await createBusyRetry(60, AbortSignal.abort())(run, refusalOf)).status).toBe(429);
  expect(run).toHaveBeenCalledTimes(1);
});
