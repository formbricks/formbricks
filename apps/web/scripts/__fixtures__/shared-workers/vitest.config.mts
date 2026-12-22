import { setTimeout as sleep } from "node:timers/promises";
import { defineConfig } from "vitest/config";
import { recycledForks } from "../../../vitestPool.ts";

/** Runs the cases with the web app's own pool and runner. `../../shared-test-workers.test.ts` starts it. */
export default defineConfig({
  root: import.meta.dirname,
  test: {
    include: ["*.case.ts"],
    setupFiles: ["./setup.ts"],
    pool: recycledForks,
    isolate: false,
    maxWorkers: 2,
    runner: "../../../vitestRunner.ts",
    // Vitest starts `onCollectStart` only once this resolves, and loads the file meanwhile.
    reporters: ["default", { onTestModuleQueued: () => sleep(200) }],
  },
});
