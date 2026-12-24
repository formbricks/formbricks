import { vi } from "vitest";

const turns = vi.hoisted(() => ({ completed: 0 }));

export const completedTurns = () => turns.completed;

vi.mock("node:timers/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:timers/promises")>();
  return {
    ...original,
    setImmediate: async (...args: Parameters<typeof original.setImmediate>) => {
      // Two pauses scheduled before either completes give the loop back only once.
      const scheduledAt = turns.completed;
      const value = await original.setImmediate(...args);
      if (turns.completed === scheduledAt) turns.completed += 1;
      return value;
    },
  };
});

/** Make every slice due. Count real event-loop turns completed before the stage returns. */
export async function countYields<T>(work: () => Promise<T>) {
  const start = turns.completed;
  let now = 0;
  // Advance just past the 10 ms budget, so widening that budget also breaks the test.
  const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += 11));
  try {
    const result = await work();
    return { result, yields: turns.completed - start };
  } finally {
    clock.mockRestore();
  }
}
