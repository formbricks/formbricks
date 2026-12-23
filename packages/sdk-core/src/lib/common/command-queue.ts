/* eslint-disable @typescript-eslint/no-explicit-any -- required for command queue */
import { errorName } from "@formbricks/types/error-handlers";
import { Logger } from "@/lib/common/logger";
import { checkSetup } from "@/lib/common/status";
import { wrapThrowsAsync } from "@/lib/common/utils";
import { UpdateQueue } from "@/lib/user/update-queue";
import { type Result, err, okVoid } from "@/types/error";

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
  onDone: (result: Result<void, unknown>) => void;
}

export class CommandQueue {
  private readonly queue: InternalQueueItem[] = [];
  private running = false;
  private resolvePromise: (() => void) | null = null;
  private commandPromise: Promise<void> | null = null;
  private static instance: CommandQueue | null = null;

  public static getInstance(): CommandQueue {
    CommandQueue.instance ??= new CommandQueue();
    return CommandQueue.instance;
  }

  /**
   * Queues a command and resolves with its outcome once it has run, so the shell gets its answer when
   * the command has really finished (ENG-7623 #7). The old JS Core resolved as soon as it was queued.
   */
  public add(
    command: TCommand,
    type: CommandType,
    shouldCheckSetupFlag = true,
    ...args: any[]
  ): Promise<Result<void, unknown>> {
    return new Promise((onDone) => {
      this.queue.push({ command, type, checkSetup: shouldCheckSetupFlag, commandArgs: args, onDone });

      if (!this.running) {
        this.commandPromise = new Promise((resolve) => {
          this.resolvePromise = resolve;
          void this.run();
        });
      }
    });
  }

  /** Whether a command is running or waiting, so a command that skips the queue would jump ahead of it. */
  public isBusy(): boolean {
    return this.running;
  }

  /** Answers every command still waiting `not_setup`, without running it. The one running finishes. */
  public dropQueued(): void {
    for (const item of this.queue.splice(0)) {
      item.onDone(err({ code: "not_setup", message: "Formbricks was cleaned up before this command ran" }));
    }
  }

  public async wait(): Promise<void> {
    if (this.running) {
      await this.commandPromise;
    }
  }

  private async run(): Promise<void> {
    this.running = true;

    while (this.queue.length > 0) {
      const currentItem = this.queue.shift();

      if (currentItem) currentItem.onDone(await executeQueueItem(currentItem));
    }

    this.running = false;
    if (this.resolvePromise) {
      this.resolvePromise();
      this.resolvePromise = null;
      this.commandPromise = null;
    }
  }
}

/** Runs one queued command, logging (never throwing) its failure so the queue keeps draining. */
const executeQueueItem = async (item: InternalQueueItem): Promise<Result<void, unknown>> => {
  const logger = Logger.getInstance();
  const setupCheck = item.checkSetup ? checkSetup() : okVoid();
  if (!setupCheck.ok) {
    logger.warn("Setup not complete.");
    return setupCheck;
  }

  if (item.type === CommandType.GeneralAction) {
    // ENG-7620 #1: wait up to 5 s for pending user updates, then go on with the segments we have. There
    // is no second check before a survey shows.
    const updateQueue = UpdateQueue.getInstance();
    if (updateQueue.hasPendingWork()) {
      logger.debug("Waiting for pending updates to complete before executing command");
      await updateQueue.waitForPendingWork();
    }
  }

  const result = await wrapThrowsAsync(async () => item.command.apply(null, item.commandArgs))();

  if (!result.ok) {
    logger.error(`Global error: ${errorName(result.error)}`);
    return err(result.error);
  }
  if (result.data && !result.data.ok) {
    logger.error(`Global error: ${describeError(result.data.error)}`);
    return err(result.data.error);
  }
  return okVoid();
};

const describeError = (error: unknown): string => {
  if (error instanceof Error) return errorName(error);
  if (typeof error === "object" && error !== null) {
    const { code, message } = error as { code?: unknown; message?: unknown };
    if (code === "invalid_code" && typeof message === "string") return `invalid_code - ${message}`;
    if (typeof code === "string") return code;
  }
  return errorName(error);
};
