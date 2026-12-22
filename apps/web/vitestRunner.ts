import { type EvaluatedModules, TestRunner, vi } from "vitest";

const initialEnv = { ...process.env };

/**
 * Gives every test file a clean start while the files share a worker (`isolate: false`).
 *
 * A fresh worker per file loads every dependency again, which cost more than running the tests. Sharing
 * the worker keeps the packages in node_modules loaded, but Vitest then also keeps the previous file's
 * modules and mocks: a bare `vi.mock("x")` would get the factory mock another file wrote for `x`.
 */
export default class SharedWorkerRunner extends TestRunner {
  override onCollectStart(file: Parameters<TestRunner["onCollectStart"]>[0]): void {
    this.resetWorker();
    super.onCollectStart(file);
  }

  private resetWorker(): void {
    // Vitest declares `workerState` private, so the type does not show it to a subclass.
    const { workerState } = this as unknown as { workerState?: { evaluatedModules?: EvaluatedModules } };
    // Without this the files leak into each other silently, so a Vitest upgrade that moves it has to fail.
    if (!workerState?.evaluatedModules) {
      throw new Error("vitestRunner.ts: Vitest no longer exposes its evaluated modules");
    }
    // Not `vi.resetModules()`: it keeps the mocks.
    workerState.evaluatedModules.clear();

    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    for (const name of Object.keys(process.env)) {
      if (!(name in initialEnv)) delete process.env[name];
    }
    Object.assign(process.env, initialEnv);
  }
}
