import { vi } from "vitest";

/**
 * Runs `run` and counts the Map/Set operations it performs. Tests use the count to guard algorithmic
 * complexity without wall-clock assertions, which vary with coverage and CI load (ENG-7864).
 */
export const measureMapSetWork = <T>(run: () => T): { result: T; work: number } => {
  const spies = [
    vi.spyOn(Map.prototype, "get"),
    vi.spyOn(Map.prototype, "set"),
    vi.spyOn(Map.prototype, "has"),
    vi.spyOn(Set.prototype, "add"),
    vi.spyOn(Set.prototype, "has"),
  ];
  try {
    const result = run();
    const work = spies.reduce((total, spy) => total + spy.mock.calls.length, 0);
    return { result, work };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
};
