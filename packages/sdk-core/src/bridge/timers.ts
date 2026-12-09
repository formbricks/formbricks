/**
 * Every timer SDK Core starts, so `stop` can cancel them all. `setTimeout`/`clearTimeout` are the only
 * timers in the runtime baseline: no `setInterval`, so a repeating check chains timeouts.
 */
const active = new Set<ReturnType<typeof setTimeout>>();

export type TTimerId = ReturnType<typeof setTimeout>;

export const startTimer = (callback: () => void, delayMs: number): TTimerId => {
  const id = setTimeout(() => {
    active.delete(id);
    callback();
  }, delayMs);
  active.add(id);
  return id;
};

export const cancelTimer = (id: TTimerId): void => {
  clearTimeout(id);
  active.delete(id);
};

export const cancelAllTimers = (): void => {
  for (const id of active) clearTimeout(id);
  active.clear();
};

/**
 * Runs `task` every `intervalMs` until cancelled, as chained timeouts: the next run is scheduled only
 * once this one has finished, so a slow run never overlaps the next.
 */
export const startRepeatingTimer = (task: () => Promise<void> | void, intervalMs: number): (() => void) => {
  let current: TTimerId | null = null;
  let isCancelled = false;

  const schedule = (): void => {
    current = startTimer(() => {
      void Promise.resolve()
        .then(task)
        .catch(() => undefined)
        .then(() => {
          if (!isCancelled) schedule();
        });
    }, intervalMs);
  };
  schedule();

  return () => {
    isCancelled = true;
    if (current !== null) cancelTimer(current);
  };
};
