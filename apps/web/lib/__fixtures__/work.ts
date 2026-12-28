import { vi } from "vitest";

/**
 * Two ways for a test to prove that code stays fast without a time limit, which fails on a slow or busy
 * runner although nothing changed. Prefer `callsOf`: a count is the same on every machine.
 */

/** Every call to a built-in method (`String.prototype`, `Map.prototype`, …) while `run` runs. */
export const callsOf = <T extends object>(
  prototype: T,
  method: keyof T,
  run: () => unknown
): { self: unknown; args: unknown[] }[] => {
  const native = prototype[method] as (...args: unknown[]) => unknown;
  const calls: { self: unknown; args: unknown[] }[] = [];
  const spy = vi.spyOn(prototype as Record<string, (...args: unknown[]) => unknown>, method as string);
  spy.mockImplementation(function (this: unknown, ...args: unknown[]) {
    calls.push({ self: this, args });
    return native.apply(this, args);
  });
  try {
    run();
  } finally {
    spy.mockRestore();
  }
  return calls;
};

const SCALE = 16;
const ROUNDS = 5;
/** Time for more rounds when the growth still looks too high after `ROUNDS`. */
const EXTRA_ROUNDS_MS = 500;

/** Halfway, on a log scale, between linear (1) and quadratic (`SCALE`). */
export const LINEAR_COST_GROWTH = Math.sqrt(SCALE);

/**
 * How many times longer `run` takes on one input of `size` than on 16 inputs a sixteenth of it: about 1
 * when its time is linear in the input, about 16 when it is quadratic. For work no test can count: the steps
 * of a regex, or of a loop over a string's characters.
 *
 * A slow or busy runner doesn't move the ratio. Both sides run in this process, in turns, and a linear `run`
 * does the same work on each. The fastest round of each side counts, which leaves out a warm-up, a garbage
 * collection or another process's turn on the CPU. A `run` of a millisecond may find no quiet round in five, so
 * more follow while the growth looks too high. They only bring each side closer to its own cost: a quadratic
 * `run` stays at 16.
 */
export const costGrowth = <T>(
  inputOf: (size: number) => T,
  run: (input: T) => unknown,
  size: number
): number => {
  const large = inputOf(size);
  const small = inputOf(size / SCALE);
  const time = (input: T, times: number): number => {
    const startedAt = performance.now();
    for (let call = 0; call < times; call += 1) run(input);
    return performance.now() - startedAt;
  };
  let fastestLarge = Infinity;
  let fastestSmall = Infinity;
  const growthAfterRound = (): number => {
    fastestLarge = Math.min(fastestLarge, time(large, 1));
    fastestSmall = Math.min(fastestSmall, time(small, SCALE));
    return fastestLarge / fastestSmall;
  };
  let growth = Infinity;
  for (let round = 0; round < ROUNDS; round += 1) growth = growthAfterRound();
  const extraUntil = performance.now() + EXTRA_ROUNDS_MS;
  while (growth >= LINEAR_COST_GROWTH && performance.now() < extraUntil) growth = growthAfterRound();
  return growth;
};
