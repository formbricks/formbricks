import { vi } from "vitest";
import { ARM_CODES, CHECKS, QUEUE_CALLS, RUN_CODES, type TRunName, queueCode } from "@/conformance/protocol";
import {
  APP_ORIGIN,
  type TCallResult,
  type TDevice,
  type TEngine,
  type TReferenceShell,
  type TShellOptions,
  startReferenceShell,
} from "@/tests/conformance-shell";

/**
 * The harness side of the conformance protocol, as each SDK repo writes it (README "Runs"), driving the
 * reference shell. The numbers are the README's run numbers. Needs fake timers: it moves the clock until each run reports.
 */

export interface TSuiteCheck {
  ok: boolean;
  message: string;
}

const STEP_MS = 50;
const RUN_LIMIT_MS = 120_000;
const RESTART_MS = 1_000;

const advanceUntil = async (condition: () => boolean, maxMs: number): Promise<boolean> => {
  let elapsed = 0;
  while (!condition()) {
    if (elapsed >= maxMs) return false;
    await vi.advanceTimersByTimeAsync(STEP_MS);
    elapsed += STEP_MS;
  }
  return true;
};

const hasRun = (shell: TReferenceShell, run: TRunName): boolean =>
  shell.records().some((record) => record.kind === "run" && record.run === run);

/** Calls `track(code)` and waits for the fake's answer. */
const track = async (shell: TReferenceShell, code: string): Promise<TCallResult | null> => {
  let result: TCallResult | null = null;
  void shell.call("track", { code }).then((answer) => {
    result = answer;
  });
  await advanceUntil(() => result !== null, RUN_LIMIT_MS);
  return result;
};

const isNotSetup = (result: TCallResult | null): boolean =>
  result !== null && "error" in result && result.error.code === "not_setup";

/**
 * One verdict per check: a check reported twice counts as failed if either report failed, the fake's
 * fail line beats the harness's own pass, and a check nobody reported is failed.
 */
const mergeVerdicts = (
  shells: readonly TReferenceShell[],
  harnessChecks: Record<string, TSuiteCheck>
): Record<string, TSuiteCheck> => {
  const checks: Record<string, TSuiteCheck> = {};
  const add = (name: string, verdict: TSuiteCheck): void => {
    const before = checks[name] as TSuiteCheck | undefined;
    checks[name] = before && !before.ok ? before : verdict;
  };
  const records = shells.flatMap((shell) => shell.records());
  for (const record of records) {
    if (record.kind === "check") add(record.check, { ok: record.ok, message: record.message });
  }
  for (const [name, verdict] of Object.entries(harnessChecks)) add(name, verdict);
  for (const name of CHECKS) {
    checks[name] ??= { ok: false, message: "No result arrived" };
  }
  return checks;
};

/**
 * Runs every documented run in order on one device and returns one verdict per check: the fake's own
 * records, plus the two checks only the harness can see (`protocol.mismatch`, `queue.notSetup`).
 */
export const runConformanceSuite = async (
  engine: TEngine,
  options: TShellOptions = {}
): Promise<{ checks: Record<string, TSuiteCheck>; shells: TReferenceShell[] }> => {
  const device: TDevice = { stored: null };
  const shells: TReferenceShell[] = [];
  // An app restart takes a moment; a real harness never starts the next run in the same turn.
  const start = async (): Promise<TReferenceShell> => {
    await vi.advanceTimersByTimeAsync(RESTART_MS);
    const shell = startReferenceShell(device, engine, options);
    shells.push(shell);
    return shell;
  };
  const harnessChecks: Record<string, TSuiteCheck> = {};

  // 1. main: from empty storage.
  const main = await start();
  void main.setup({ appUrl: APP_ORIGIN, workspaceId: "conformance-workspace" });
  void main.call("track", { code: RUN_CODES.main });
  await advanceUntil(() => hasRun(main, "main"), RUN_LIMIT_MS);

  // 2. restart: storage kept.
  const restart = await start();
  void restart.call("track", { code: RUN_CODES.restart });
  await advanceUntil(() => hasRun(restart, "restart"), RUN_LIMIT_MS);

  // 3. removed: storage kept. 4. Clear storage and arm the queue run.
  const removed = await start();
  void removed.call("track", { code: RUN_CODES.removed });
  await advanceUntil(() => hasRun(removed, "removed"), RUN_LIMIT_MS);
  device.stored = null;
  await track(removed, ARM_CODES.queue);

  // 5. queue: a setup and QUEUE_CALLS tracks right after start, before ready.
  const queue = await start();
  void queue.setup({ appUrl: APP_ORIGIN, workspaceId: "conformance-workspace" });
  for (let n = 1; n <= QUEUE_CALLS; n += 1) void queue.call("track", { code: queueCode(n) });
  await advanceUntil(() => hasRun(queue, "queue"), RUN_LIMIT_MS);

  // 6–7. protocol mismatch: arm from empty storage, restart, and expect the call to end as not_setup.
  device.stored = null;
  await track(await start(), ARM_CODES["protocol-mismatch"]);
  const mismatch = await start();
  const mismatchResult = await track(mismatch, "conformance:after-mismatch");
  const reachedCopy = mismatch.records().some((record) => record.kind === "check");
  harnessChecks["protocol.mismatch"] =
    isNotSetup(mismatchResult) && !reachedCopy
      ? { ok: true, message: "The shell refused a copy that answered another protocol" }
      : {
          ok: false,
          message: `The call reached the copy or didn't end as not_setup: ${JSON.stringify(mismatchResult)}`,
        };

  // 8–9. never ready: arm from empty storage, restart, and expect every call to end as not_setup.
  device.stored = null;
  await track(await start(), ARM_CODES["never-ready"]);
  const neverReady = await start();
  const results: (TCallResult | null)[] = [null, null, null];
  results.forEach((_, index) => {
    void neverReady.call("track", { code: "conformance:never-ready" }).then((result) => {
      results[index] = result;
    });
  });
  await advanceUntil(() => results.every((result) => result !== null), 11_000);
  harnessChecks["queue.notSetup"] = results.every(isNotSetup)
    ? { ok: true, message: "Calls made while SDK Core never loads end as not_setup" }
    : { ok: false, message: `Not every call ended as not_setup within 11 s: ${JSON.stringify(results)}` };
  device.stored = null;

  return { checks: mergeVerdicts(shells, harnessChecks), shells };
};
