import "bcryptjs";
import { AsyncLocalStorage } from "node:async_hooks";
import { type EvaluatedModules, TestRunner, vi } from "vitest";

// `bcryptjs` is imported for its side effect: it keeps the `setImmediate` it finds when it loads. Loaded first by
// a test with fake timers, it would hold the fake one, and every later hash in the worker would hang.

type Properties = Record<string, PropertyDescriptor>;

interface CleanState {
  env: NodeJS.ProcessEnv;
  envValues: NodeJS.ProcessEnv;
  globals: Properties;
  errorListeners: Set<unknown>;
}

// On `globalThis` and not in this module: Vitest evaluates the runner again for every file, so a module
// variable would hold the state the previous file left. A symbol, so that `resetGlobals` leaves it alone.
const CLEAN_STATE = Symbol.for("formbricks.vitestRunner.cleanState");
const worker = globalThis as typeof globalThis & {
  AsyncLocalStorage?: typeof AsyncLocalStorage;
  [CLEAN_STATE]?: CleanState;
};

// Next.js reads this global once, when it loads, and works with a stand-in that throws if it is missing. Its
// server sets it first; here that would depend on which file the worker happens to run first.
worker.AsyncLocalStorage ??= AsyncLocalStorage;

const ERROR_EVENTS = ["uncaughtException", "unhandledRejection"] as const;

/** What the worker held before its first test file. */
const cleanState = (worker[CLEAN_STATE] ??= {
  env: process.env,
  envValues: { ...process.env },
  globals: Object.getOwnPropertyDescriptors(globalThis) as Properties,
  errorListeners: new Set(ERROR_EVENTS.flatMap((event): unknown[] => process.listeners(event))),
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

/**
 * Globals that packages add when they load, and look for later. A package loads once per worker, so removing
 * its global breaks the next file that uses it. Names in `__double_underscores` are treated the same.
 */
const PACKAGE_GLOBALS = new Set([
  "CSS",
  "DEBUG",
  "DEBUG_COLORS",
  "IS_REACT_ACT_ENVIRONMENT",
  "NODE_CLIENT",
  "PRISMA_INSTRUMENTATION",
  "PRISMA_WASM_PANIC_REGISTRY",
  "Prism",
  "V7_PRISMA_INSTRUMENTATION",
  "_traceGlobals",
  "awslambda",
  "self",
]);

const isOwnedByPackage = (name: string): boolean => name.startsWith("__") || PACKAGE_GLOBALS.has(name);

const resetGlobals = (): void => {
  const current = Object.getOwnPropertyDescriptors(globalThis) as Properties;
  for (const name of Object.keys(current)) {
    if (!(name in cleanState.globals) && !isOwnedByPackage(name)) Reflect.deleteProperty(globalThis, name);
  }
  for (const [name, clean] of Object.entries(cleanState.globals)) {
    if (name.startsWith("__") || isSameProperty(current[name], clean)) continue;
    Reflect.defineProperty(globalThis, name, clean);
  }
};

/** Vitest reports an unhandled rejection only while no other listener takes it. */
const resetErrorListeners = (): void => {
  for (const event of ERROR_EVENTS) {
    for (const listener of process.listeners(event)) {
      if (!cleanState.errorListeners.has(listener)) process.off(event, listener);
    }
  }
};

/**
 * Gives every test file a clean start while the files share a worker (`isolate: false`).
 *
 * A fresh worker per file loads every dependency again, which cost more than running the tests. Sharing
 * the worker keeps the packages in node_modules loaded, but Vitest then also keeps the previous file's
 * modules and mocks: a bare `vi.mock("x")` would get the factory mock another file wrote for `x`.
 */
export default class SharedWorkerRunner extends TestRunner {
  /**
   * The setup file is the first thing a test file loads, and Vitest waits for it. It does not wait for
   * `onCollectStart`, so a reset there can come after the file has already read what the last one left.
   */
  override importFile(...[filepath, source]: Parameters<TestRunner["importFile"]>): unknown {
    if (source === "setup") {
      this.resetModules();
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      resetEnv();
      resetGlobals();
      resetErrorListeners();
    }
    return super.importFile(filepath, source);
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
