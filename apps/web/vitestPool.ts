import { availableParallelism } from "node:os";
import {
  ForksPoolWorker,
  type PoolOptions,
  type PoolRunnerInitializer,
  type PoolTask,
  type PoolWorker,
  type VitestPluginContext,
  type WorkerRequest,
} from "vitest/node";

/**
 * How many files share one worker. Vitest keeps every mock a worker ever made and visits them all before each
 * test, so a worker that runs hundreds of files gets several times slower.
 */
const MAX_FILES_PER_WORKER = 50;

const POOL_NAME = "recycled-forks";

class RecycledForksWorker extends ForksPoolWorker implements PoolWorker {
  override name = POOL_NAME;
  private filesRun = 0;
  private readonly isNode: boolean;

  constructor(options: PoolOptions) {
    super(options);
    this.isNode = options.environment.name === "node";
  }

  override send(message: WorkerRequest): void {
    if (message.type === "run") this.filesRun += message.context.files.length;
    super.send(message);
  }

  /**
   * Asked before a file runs in a worker that ran another one of the same project. Replaces Vitest's own check,
   * which compares the environments. jsdom files never share: too much of a DOM outlives a reset (the URL,
   * cookies, listeners, patched prototypes).
   */
  canReuse(task: PoolTask): boolean {
    return this.filesRun < MAX_FILES_PER_WORKER && this.isNode && task.context.environment.name === "node";
  }
}

/** Vitest's `forks` pool, where Node test files share a worker, `MAX_FILES_PER_WORKER` at most. */
export const recycledForks: PoolRunnerInitializer = {
  name: POOL_NAME,
  createPoolWorker: (options) => new RecycledForksWorker(options),
};

/**
 * Gives each file its own worker when only one runs at a time. Vitest then hands that worker every file at
 * once and never asks `canReuse`.
 */
export const isolateSingleWorker = {
  name: "isolate-single-worker",
  configureVitest: ({ project, vitest }: VitestPluginContext): void => {
    const cpus = availableParallelism();
    const byDefault = vitest.config.watch ? Math.floor(cpus / 2) : cpus - 1;
    const workers = project.config.maxWorkers || vitest.config.maxWorkers || byDefault;
    if (workers <= 1) project.config.isolate = true;
  },
};
