import { CommandQueue } from "@/lib/common/command-queue";
import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import { getChangedAttributes, recordSentAttributes } from "@/lib/user/sent-attributes";
import { sendUpdates } from "@/lib/user/update";
import type { TAttributes, TUpdates } from "@/types/config";

export class UpdateQueue {
  private static instance: UpdateQueue | null = null;
  private updates: TUpdates | null = null;
  private pendingFlush: Promise<void> | null = null;
  /** Starts the scheduled send of `pendingFlush` early; null once that send has started. */
  private startScheduledSend: (() => void) | null = null;
  private readonly PENDING_WORK_TIMEOUT = 5000;

  private constructor() {}

  public static getInstance(): UpdateQueue {
    UpdateQueue.instance ??= new UpdateQueue();

    return UpdateQueue.instance;
  }

  public updateUserId(userId: string): void {
    const queued = this.updates;
    // Attributes queued for a previous user are that user's and must not be sent for the next one;
    // attributes queued before any user id was set go to the first one.
    const keepAttributes = !queued?.userId || queued.userId === userId;
    this.updates = { userId, attributes: keepAttributes ? (queued?.attributes ?? {}) : {} };
  }

  public updateAttributes(attributes: TAttributes): void {
    const config = Config.getInstance();
    // Get userId from updates first, then fallback to config
    const userId = this.updates?.userId ?? config.get().user.data.userId ?? "";
    // Values the backend already has from the last successful send are not queued again (ENG-7954).
    const changed = getChangedAttributes(
      config.get().sentAttributes,
      userId,
      attributes,
      this.updates?.attributes
    );
    if (Object.keys(changed).length === 0) return;

    if (!this.updates) {
      this.updates = {
        userId,
        attributes: changed,
      };
    } else {
      this.updates = {
        ...this.updates,
        userId,
        attributes: { ...this.updates.attributes, ...changed },
      };
    }
  }

  public getUpdates(): TUpdates | null {
    return this.updates;
  }

  public clearUpdates(): void {
    this.updates = null;
  }

  public isEmpty(): boolean {
    return !this.updates;
  }

  public hasPendingWork(): boolean {
    return this.updates !== null || this.pendingFlush !== null;
  }

  public async waitForPendingWork(): Promise<boolean> {
    if (!this.hasPendingWork()) return true;

    // Whoever waits needs the result now, and may itself be running inside a queued command.
    const flush = this.flushNow();
    try {
      const succeeded = await Promise.race([
        flush.then(() => true as const),
        new Promise<false>((resolve) => {
          setTimeout(() => {
            resolve(false);
          }, this.PENDING_WORK_TIMEOUT);
        }),
      ]);
      return succeeded;
    } catch {
      return false;
    }
  }

  /**
   * Sends the queued updates once the command queue has drained, so `setUserId` / `setAttribute` calls
   * made in the same burst go out as one request. Outside a running command queue the send starts on
   * the next microtask.
   */
  public processUpdates(): Promise<void> {
    const logger = Logger.getInstance();
    if (!this.updates) {
      return Promise.resolve();
    }

    // If a flush is already in flight, reuse it instead of creating a new promise
    if (this.pendingFlush) {
      return this.pendingFlush;
    }

    let startSend: () => void = () => {};
    const flushPromise = new Promise<void>((resolve, reject) => {
      let started = false;
      startSend = (): void => {
        if (started) return;
        started = true;
        this.startScheduledSend = null;
        void handler();
      };

      const handler = async (): Promise<void> => {
        try {
          const sentUpdates = this.updates;

          if (sentUpdates) {
            await this.flushUpdates(sentUpdates, Config.getInstance(), logger);
          }

          // Clear only what this send carried: updates queued while it was in flight go in the next one.
          this.removeSentUpdates(sentUpdates);
          this.pendingFlush = null;
          // Whoever waits on this flush also waits for the follow-up send of what is left. It starts
          // right away: the caller may be a queued command, so waiting for the queue to drain would
          // wait on that caller.
          resolve(this.updates ? this.flushNow() : undefined);
        } catch (error: unknown) {
          this.pendingFlush = null;
          logger.error(
            `Failed to process updates: ${error instanceof Error ? error.message : "Unknown error"}`
          );
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      };
    });

    this.pendingFlush = flushPromise;
    this.startScheduledSend = startSend;
    void CommandQueue.getInstance().wait().then(startSend);
    return flushPromise;
  }

  /** Like `processUpdates`, but starts the send now instead of when the command queue drains. */
  public flushNow(): Promise<void> {
    const flush = this.processUpdates();
    this.startScheduledSend?.();
    return flush;
  }

  /**
   * Removes the updates a finished send carried, keeping a user id or attribute value that was set
   * while the send was in flight.
   */
  private removeSentUpdates(sent: TUpdates | null): void {
    const queued = this.updates;
    if (!queued || !sent) return;

    // After a user switch `updateUserId` dropped the previous user's attributes, so every queued
    // attribute belongs to the new user and none of them was sent.
    const sameUser = queued.userId === sent.userId;
    const attributes: TAttributes = {};
    for (const [key, value] of Object.entries(queued.attributes ?? {})) {
      if (!sameUser || !Object.is(sent.attributes?.[key], value)) attributes[key] = value;
    }

    this.updates = sameUser && Object.keys(attributes).length === 0 ? null : { ...queued, attributes };
  }

  private async flushUpdates(updates: Partial<TUpdates>, config: Config, logger: Logger): Promise<void> {
    let currentUpdates = updates;

    // Get userId from either updates or config
    const effectiveUserId = currentUpdates.userId ?? config.get().user.data.userId;

    if (!effectiveUserId && currentUpdates.attributes?.language) {
      currentUpdates = storeLanguageLocally(currentUpdates, config, logger);
    }

    if (Object.keys(currentUpdates.attributes ?? {}).length > 0 && !effectiveUserId) {
      const errorMessage =
        "Formbricks can't set attributes without a userId! Please set a userId first with the setUserId function";
      logger.error(errorMessage);
      this.clearUpdates();
    }

    // Only send updates if we have a userId (either from updates or local storage)
    if (effectiveUserId) {
      await sendUserUpdates(currentUpdates, effectiveUserId, config, logger);
    }
  }
}

/**
 * With no user id set, a language in the updates can only go to the local config. Stores it there and
 * returns the updates without it.
 */
const storeLanguageLocally = (
  updates: Partial<TUpdates>,
  config: Config,
  logger: Logger
): Partial<TUpdates> => {
  config.update({
    ...config.get(),
    user: {
      ...config.get().user,
      data: {
        ...config.get().user.data,
        language: updates.attributes?.language as string | undefined,
      },
    },
  });

  logger.debug("Updated language successfully");

  const { language: _, ...remainingAttributes } = updates.attributes ?? {};

  // remove language from attributes
  return {
    ...updates,
    attributes: remainingAttributes,
  };
};

/** Sends the updates for `userId` to the backend and logs the outcome. */
const sendUserUpdates = async (
  updates: Partial<TUpdates>,
  userId: string,
  config: Config,
  logger: Logger
): Promise<void> => {
  const previousUserId = config.get().user.data.userId;
  const isNewUser = updates.userId && updates.userId !== previousUserId;
  const hasAttributes = Object.keys(updates.attributes ?? {}).length > 0;

  const result = await sendUpdates({
    updates: {
      userId,
      attributes: updates.attributes ?? {},
    },
  });

  // A failed send may still have stored the values (the backend writes them before it builds the
  // response), so the record must not keep vouching for the older ones either.
  if (hasAttributes) {
    recordSentAttributes(userId, updates.attributes ?? {}, result.ok && !result.data.hasWarnings);
  }

  if (!result.ok) {
    logger.error(`Failed to send updates: ${result.error.responseMessage ?? result.error.message}`);
    return;
  }

  if (isNewUser) {
    logger.debug(`User successfully identified: ${userId}`);
  }
  // Only log success message if there were no warnings (e.g., skipped attributes)
  if (hasAttributes && !result.data.hasWarnings) {
    const attributeKeys = Object.keys(updates.attributes ?? {}).join(", ");
    logger.debug(`Attributes successfully set: ${attributeKeys}`);
  }
};
