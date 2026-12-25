import { setTimeout as sleep } from "node:timers/promises";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { recycledForks } from "../../../vitestPool.ts";

/** By name: the cases that mock with a factory have to run before the ones that must not see that mock. */
class ByNameSequencer extends BaseSequencer {
  override sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    return Promise.resolve(files.toSorted((a, b) => a.moduleId.localeCompare(b.moduleId)));
  }
}

/** Runs the cases with the web app's own pool and runner. `../../shared-test-workers.test.ts` starts it. */
export default defineConfig({
  root: import.meta.dirname,
  test: {
    include: ["*.case.ts"],
    setupFiles: ["./setup.ts"],
    pool: recycledForks,
    isolate: false,
    maxWorkers: 2,
    sequence: { sequencer: ByNameSequencer },
    runner: "../../../vitestRunner.ts",
    // Vitest starts `onCollectStart` only once this resolves, and loads the file meanwhile.
    reporters: ["default", { onTestModuleQueued: () => sleep(200) }],
  },
});
