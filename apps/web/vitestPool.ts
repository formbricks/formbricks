import {
  ForksPoolWorker,
  type PoolOptions,
  type PoolRunnerInitializer,
  type PoolTask,
  type WorkerRequest,
} from "vitest/node";

/**
 * How many files share one worker. Vitest keeps every mock a worker ever made and visits them all before each
 * test, so a worker that runs hundreds of files gets several times slower.
 */
const MAX_FILES_PER_WORKER = 50;

const POOL_NAME = "recycled-forks";

class RecycledForksWorker extends ForksPoolWorker {
  override name = POOL_NAME;
  private readonly environment: PoolOptions["environment"];
  private files = 0;

  constructor(options: PoolOptions) {
    super(options);
    this.environment = options.environment;
  }

  override send(message: WorkerRequest): void {
    if (message.type === "run") this.files += message.context.files.length;
    super.send(message);
  }

  /** Replaces Vitest's own check, which only compares the environments. */
  canReuse(task: PoolTask): boolean {
    return this.files < MAX_FILES_PER_WORKER && task.context.environment.name === this.environment.name;
  }
}

/** Vitest's `forks` pool, with a fresh worker after every `MAX_FILES_PER_WORKER` files. */
export const recycledForks: PoolRunnerInitializer = {
  name: POOL_NAME,
  createPoolWorker: (options) => new RecycledForksWorker(options),
};
