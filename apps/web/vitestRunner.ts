import { type EvaluatedModules, TestRunner, vi } from "vitest";

type Properties = Record<string, PropertyDescriptor>;

interface CleanState {
  env: NodeJS.ProcessEnv;
  envValues: NodeJS.ProcessEnv;
  globals: Properties;
}

// On `globalThis` and not in this module: Vitest evaluates the runner again for every file, so a module
// variable would hold the state the previous file left. A symbol, so that `resetGlobals` leaves it alone.
const CLEAN_STATE = Symbol.for("formbricks.vitestRunner.cleanState");
const worker = globalThis as typeof globalThis & { [CLEAN_STATE]?: CleanState };

/** What the worker held before its first test file, the DOM included. */
const cleanState = (worker[CLEAN_STATE] ??= {
  env: process.env,
  envValues: { ...process.env },
  globals: Object.getOwnPropertyDescriptors(globalThis) as Properties,
});

const resetEnv = (): void => {
  const { env, envValues } = cleanState;
  // The object too, not only its values: a test may assign `process.env`, and `vi.stubEnv` writes through to
  // the original one.
  process.env = env;
  for (const name of Object.keys(env)) {
    if (!(name in envValues)) delete env[name];
  }
  Object.assign(env, envValues);
};

const isSameProperty = (a: PropertyDescriptor | undefined, b: PropertyDescriptor): boolean =>
  a !== undefined && Object.is(a.value, b.value) && a.get === b.get && a.set === b.set;

/** Names in `__double_underscores` belong to Vitest and to packages that stay loaded. */
const resetGlobals = (): void => {
  const current = Object.getOwnPropertyDescriptors(globalThis) as Properties;
  for (const name of Object.keys(current)) {
    if (!name.startsWith("__") && !(name in cleanState.globals)) Reflect.deleteProperty(globalThis, name);
  }
  for (const [name, clean] of Object.entries(cleanState.globals)) {
    if (name.startsWith("__") || isSameProperty(current[name], clean)) continue;
    Reflect.defineProperty(globalThis, name, clean);
  }
};

const resetDom = (): void => {
  if (typeof document === "undefined") return;
  document.head.replaceChildren();
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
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
    resetDom();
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
