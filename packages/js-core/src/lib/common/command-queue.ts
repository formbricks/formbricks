/* eslint-disable @typescript-eslint/no-explicit-any -- required for command queue */
import { errorName } from "@formbricks/types/error-handlers";
import { checkSetup } from "@/lib/common/status";
import { wrapThrowsAsync } from "@/lib/common/utils";
import { UpdateQueue } from "@/lib/user/update-queue";
import { type Result } from "@/types/error";

export type TCommand = (
  ...args: any[]
) => Promise<Result<void, unknown>> | Result<void, unknown> | Promise<void>;

export enum CommandType {
  Setup,
  UserAction,
  GeneralAction,
}

interface InternalQueueItem {
  command: TCommand;
  type: CommandType;
  checkSetup: boolean;
  commandArgs: any[];
}

export class CommandQueue {
  private queue: InternalQueueItem[] = [];
  private running = false;
  private drainWaiters: (() => void)[] = [];
  private static instance: CommandQueue | null = null;

  public static getInstance(): CommandQueue {
    CommandQueue.instance ??= new CommandQueue();
    return CommandQueue.instance;
  }

  public add(
    command: TCommand,
    type: CommandType,
    shouldCheckSetupFlag = true,
    ...args: any[]
  ): Promise<Result<void, unknown>> {
    return new Promise((addResolve) => {
      try {
        const newItem: InternalQueueItem = {
          command,
          type,
          checkSetup: shouldCheckSetupFlag,
          commandArgs: args,
        };

        this.queue.push(newItem);

        if (!this.running) void this.run();

        addResolve({ ok: true, data: undefined });
      } catch (error) {
        addResolve({ ok: false, error: error as Error });
      }
    });
  }

  /**
   * Resolves once every queued command has run, or right away when the queue is idle. Also works from
   * inside a running command, which is how the update queue holds a send until a burst of calls is in.
   */
  public wait(): Promise<void> {
    if (!this.running) return Promise.resolve();
    return new Promise((resolve) => {
      this.drainWaiters.push(resolve);
    });
  }

  private async run(): Promise<void> {
    this.running = true;

    while (this.queue.length > 0) {
      const currentItem = this.queue.shift();

      if (currentItem) await executeQueueItem(currentItem);
    }

    this.running = false;
    const drainWaiters = this.drainWaiters;
    this.drainWaiters = [];
    for (const resolveDrain of drainWaiters) resolveDrain();
  }
}

/** Runs one queued command, logging (never throwing) its failure so the queue keeps draining. */
const executeQueueItem = async (item: InternalQueueItem): Promise<void> => {
  if (item.checkSetup && !checkSetup().ok) {
    console.warn(`🧱 Formbricks - Setup not complete.`);
    return;
  }

  if (item.type === CommandType.GeneralAction) {
    // first check if there are pending updates in the update queue
    const updateQueue = UpdateQueue.getInstance();
    if (!updateQueue.isEmpty()) {
      console.log("🧱 Formbricks - Waiting for pending updates to complete before executing command");
      // Send now: an update waiting for the queue to drain would wait on this very command.
      try {
        await updateQueue.flushNow();
      } catch {
        // Logged by the update queue. A failed send must not skip this command or wedge the queue.
      }
    }
  }

  const result = await wrapThrowsAsync(async () => item.command.apply(null, item.commandArgs))();

  if (!result.ok) {
    console.error("🧱 Formbricks - Global error: ", errorName(result.error));
  } else if (result.data && !result.data.ok) {
    const error = result.data.error;
    const code = (error as { code?: unknown } | null)?.code;
    console.error("🧱 Formbricks - Global error: ", typeof code === "string" ? code : errorName(error));
  }
};
