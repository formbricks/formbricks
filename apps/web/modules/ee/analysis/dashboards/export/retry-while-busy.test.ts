import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BUSY_ATTEMPTS, retryWhileBusy } from "./retry-while-busy";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const isBusy = (status: number) => status === 429;

test("asks again until a slot is free", async () => {
  const run = vi.fn().mockResolvedValueOnce(429).mockResolvedValueOnce(429).mockResolvedValue(200);
  const answer = retryWhileBusy<number>(run, isBusy);
  await vi.runAllTimersAsync();
  expect(await answer).toBe(200);
  expect(run).toHaveBeenCalledTimes(3);
});

test("gives up with the last refusal", async () => {
  const run = vi.fn().mockResolvedValue(429);
  const answer = retryWhileBusy<number>(run, isBusy);
  await vi.runAllTimersAsync();
  expect(await answer).toBe(429);
  expect(run).toHaveBeenCalledTimes(BUSY_ATTEMPTS);
});

test("a failure that is not a busy one is answered at once", async () => {
  const run = vi.fn().mockResolvedValue(502);
  expect(await retryWhileBusy<number>(run, isBusy)).toBe(502);
  expect(run).toHaveBeenCalledTimes(1);
});
