import { expect, test, vi } from "vitest";
import { countCalls } from "./dependency";

const globals = globalThis as Record<string, unknown>;

/** Each case expects a clean start, then leaves behind everything a test file can. */
export const expectCleanStartAndLeaveState = (): void => {
  // Read while the file loads: a reset that comes later is too late.
  const found = {
    added: globals.leaked,
    fetch: typeof fetch,
    env: process.env.NEXT_PHASE,
    errorListeners: process.listenerCount("unhandledRejection"),
    timers: vi.isFakeTimers(),
    calls: countCalls(),
  };

  test("starts clean", () => {
    // Shows the test that files did share a worker.
    console.log(`worker ${process.pid}`);
    expect(found).toEqual({
      added: undefined,
      fetch: "function",
      env: undefined,
      errorListeners: 1,
      timers: false,
      calls: 1,
    });

    globals.leaked = true;
    globals.fetch = "leaked";
    process.env = { NODE_ENV: "test", NEXT_PHASE: "leaked" };
    process.on("unhandledRejection", () => undefined);
    vi.useFakeTimers();
  });
};
