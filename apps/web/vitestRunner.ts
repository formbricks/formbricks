import { type EvaluatedModules, TestRunner, vi } from "vitest";

const env = process.env;
const initialEnv = { ...env };

/** What `globalThis` held before the worker's first test file, its DOM included. */
let initialGlobals: Record<string, PropertyDescriptor> | undefined;

const isSameProperty = (a: PropertyDescriptor | undefined, b: PropertyDescriptor): boolean =>
  a !== undefined && Object.is(a.value, b.value) && a.get === b.get && a.set === b.set;

/** Names in `__double_underscores` belong to Vitest and to packages that stay loaded. */
const resetGlobals = (): void => {
  const current = Object.getOwnPropertyDescriptors(globalThis) as Record<string, PropertyDescriptor>;
  if (!initialGlobals) {
    initialGlobals = current;
    return;
  }
  for (const name of Object.keys(current)) {
    if (!name.startsWith("__") && !(name in initialGlobals)) Reflect.deleteProperty(globalThis, name);
  }
  for (const [name, initial] of Object.entries(initialGlobals)) {
    if (name.startsWith("__") || isSameProperty(current[name], initial)) continue;
    Reflect.defineProperty(globalThis, name, initial);
  }
};

const resetEnv = (): void => {
  // The object too, not only its values: a test may assign `process.env`, and `vi.stubEnv` writes through to
  // the original one.
  process.env = env;
  for (const name of Object.keys(env)) {
    if (!(name in initialEnv)) delete env[name];
  }
  Object.assign(env, initialEnv);
};

/**
 * Gives every test file a clean start while the files share a worker (`isolate: false`).
 *
 * A fresh worker per file loads every dependency again, which cost more than running the tests. Sharing
 * the worker keeps the packages in node_modules loaded, but Vitest then also keeps the previous file's
 * modules and mocks: a bare `vi.mock("x")` would get the factory mock another file wrote for `x`.
 */
export default class SharedWorkerRunner extends TestRunner {
  override onCollectStart(file: Parameters<TestRunner["onCollectStart"]>[0]): void {
    this.resetModules();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetEnv();
    resetGlobals();
    super.onCollectStart(file);
  }

  /** Not `vi.resetModules()`, which keeps the mocks. */
  private resetModules(): void {
    // Vitest declares `workerState` private, so the type does not show it to a subclass.
    const { workerState } = this as unknown as { workerState?: { evaluatedModules?: EvaluatedModules } };
    // Without this the files leak into each other silently, so a Vitest upgrade that moves it has to fail.
    if (!workerState?.evaluatedModules) {
      throw new Error("vitestRunner.ts: Vitest no longer exposes its evaluated modules");
    }
    workerState.evaluatedModules.clear();
  }
}
