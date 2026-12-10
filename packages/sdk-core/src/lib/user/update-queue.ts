import { type TTimerId, cancelTimer, startTimer } from "@/bridge/timers";
import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import { sendUpdates } from "@/lib/user/update";
import type { TAttributes, TUpdates } from "@/types/config";
import type { ApiErrorResponse } from "@/types/error";

/** What became of one `/user` call's updates. */
type TFlushOutcome = "sent" | "failed" | "dropped";

/**
 * Two sets of updates, the older one first, as one: a newer value for the same field wins (ENG-7620
 * #12). Updates for another user are never carried over to this one.
 */
const mergeUpdates = (older: TUpdates | null, newer: TUpdates | null): TUpdates | null => {
  if (!older) return newer;
  if (!newer) return older;
  if (older.userId && newer.userId && older.userId !== newer.userId) return newer;
  return {
    userId: newer.userId || older.userId,
    attributes: { ...older.attributes, ...newer.attributes },
  };
};

/**
 * A failure worth sending again with the next `/user` call: the network, a timeout, a 5xx or a 429, each
 * after its retries. Any other 4xx says the update itself is wrong, and sending it again would fail every
 * later call too.
 */
const isWorthResending = ({ status }: ApiErrorResponse): boolean =>
  !(status >= 400 && status < 500 && status !== 429);

/**
 * Every `/user` call goes through here (ENG-7620 #13): `setUserId`, `setAttributes`, `setLanguage`, setup,
 * the 60 s user check and the refresh after a survey interaction. A burst of updates goes out as one call.
 */
export class UpdateQueue {
  private static instance: UpdateQueue | null = null;
  /** Updates no call has carried yet. */
  private updates: TUpdates | null = null;
  /**
   * Updates whose call failed (ENG-7620 #12). They wait for the next `/user` call and go out with it;
   * nothing calls `/user` just for them.
   */
  private parked: TUpdates | null = null;
  private pendingFlush: Promise<boolean> | null = null;
  /** Bumped by `clearUpdates`: a flush started before that must not write its user back. */
  private generation = 0;
  private startPendingFlushNow: (() => void) | null = null;
  private readonly DEBOUNCE_DELAY = 500;
  private readonly PENDING_WORK_TIMEOUT = 5000;

  private constructor() {}

  public static getInstance(): UpdateQueue {
    UpdateQueue.instance ??= new UpdateQueue();

    return UpdateQueue.instance;
  }

  public updateUserId(userId: string): void {
    this.updates = { userId, attributes: this.updates?.attributes ?? {} };
  }

  public updateAttributes(attributes: TAttributes): void {
    const config = Config.getInstance();
    // Get userId from updates first, then fallback to config
    const userId = this.updates?.userId ?? config.get().user.data.userId ?? "";

    this.updates = { userId, attributes: { ...this.updates?.attributes, ...attributes } };
  }

  public getUpdates(): TUpdates | null {
    return this.updates;
  }

  /** Drops every update, the failed ones too: on `logout`, a user switch and a clean start. */
  public clearUpdates(): void {
    this.updates = null;
    this.parked = null;
    this.generation += 1;
  }

  public isEmpty(): boolean {
    return !this.updates;
  }

  /** Whether updates wait to go out or are on their way. Failed updates waiting for a later call don't count. */
  public hasPendingWork(): boolean {
    return this.updates !== null || this.pendingFlush !== null;
  }

  /**
   * Waits for the pending updates to go out, at most 5 s (ENG-7620 #1). Resolves `true` when they went
   * out, `false` when they failed or the time ran out.
   */
  public async waitForPendingWork(): Promise<boolean> {
    if (!this.hasPendingWork()) return true;

    let timeUp: (value: false) => void = () => undefined;
    const timeout = new Promise<false>((resolve) => {
      timeUp = resolve;
    });
    const timer = startTimer(() => {
      timeUp(false);
    }, this.PENDING_WORK_TIMEOUT);
    const succeeded = await Promise.race([this.processUpdates(), timeout]);
    cancelTimer(timer);
    return succeeded;
  }

  /**
   * Resolves once the flush in flight (if any) has finished, without starting one or failing: a
   * command that queued an update answers the shell only then (ENG-7623 #7).
   */
  public async whenSettled(): Promise<void> {
    await this.pendingFlush;
  }

  /**
   * Sends the queued updates, together with any failed ones, as one `/user` call: after a 500 ms
   * debounce, or right away with `now`. Resolves `true` when they went out (or there was nothing to
   * send) and `false` when the call failed. Never rejects.
   */
  public processUpdates({ now = false }: { now?: boolean } = {}): Promise<boolean> {
    if (this.pendingFlush) {
      if (now) this.startPendingFlushNow?.();
      // Updates queued while this call was on its way go out right after it.
      return this.pendingFlush.then((sent) => (this.updates ? this.processUpdates({ now }) : sent));
    }
    if (!this.updates) return Promise.resolve(true);

    const flush = new Promise<boolean>((resolve) => {
      let started = false;
      let debounce: TTimerId | null = null;
      const start = (): void => {
        if (started) return;
        started = true;
        if (debounce !== null) cancelTimer(debounce);
        this.startPendingFlushNow = null;
        void this.flush().then((outcome) => {
          this.pendingFlush = null;
          resolve(outcome === "sent");
        });
      };
      this.startPendingFlushNow = start;
      if (now) start();
      else debounce = startTimer(start, this.DEBOUNCE_DELAY);
    });

    this.pendingFlush ??= flush;
    return flush;
  }

  private async flush(): Promise<TFlushOutcome> {
    const logger = Logger.getInstance();
    const payload = mergeUpdates(this.parked, this.updates);
    this.updates = null;
    this.parked = null;
    if (!payload) return "sent";

    const generation = this.generation;
    const isCurrent = (): boolean => this.generation === generation;
    let outcome: TFlushOutcome;
    try {
      outcome = await sendQueuedUpdates(payload, Config.getInstance(), logger, isCurrent);
    } catch (error: unknown) {
      logger.error(`Failed to process updates: ${error instanceof Error ? error.message : "Unknown error"}`);
      outcome = "failed";
    }

    if (outcome === "failed" && isCurrent()) {
      // Updates queued meanwhile are newer and win; they are merged over these when the next call goes out.
      this.parked = payload;
      logger.debug("Keeping the failed user updates for the next /user call");
    }
    return outcome;
  }
}

/**
 * With no user id set, a language in the updates can only go to the local config. Stores it there and
 * returns the updates without it.
 */
const storeLanguageLocally = (updates: TUpdates, config: Config, logger: Logger): TUpdates => {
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

  return { ...updates, attributes: remainingAttributes };
};

/** Sends one set of updates, or keeps what can't be sent without a user locally. */
const sendQueuedUpdates = async (
  updates: TUpdates,
  config: Config,
  logger: Logger,
  isCurrent: () => boolean
): Promise<TFlushOutcome> => {
  let currentUpdates = updates;
  const effectiveUserId = currentUpdates.userId || config.get().user.data.userId;

  if (!effectiveUserId && currentUpdates.attributes?.language) {
    currentUpdates = storeLanguageLocally(currentUpdates, config, logger);
  }

  if (!effectiveUserId) {
    if (Object.keys(currentUpdates.attributes ?? {}).length > 0) {
      logger.error(
        "Formbricks can't set attributes without a userId! Please set a userId first with the setUserId function"
      );
    }
    return "dropped";
  }

  return sendUserUpdates(currentUpdates, effectiveUserId, config, logger, isCurrent);
};

/** Sends the updates for `userId` to the backend and logs the outcome. */
const sendUserUpdates = async (
  updates: TUpdates,
  userId: string,
  config: Config,
  logger: Logger,
  isCurrent: () => boolean
): Promise<TFlushOutcome> => {
  const previousUserId = config.get().user.data.userId;
  const isNewUser = updates.userId && updates.userId !== previousUserId;
  const attributes = updates.attributes ?? {};
  const hasAttributes = Object.keys(attributes).length > 0;

  const result = await sendUpdates({ updates: { userId, attributes }, isCurrent });

  if (!result.ok) {
    logger.error(`Failed to send updates: ${result.error.code} (status ${result.error.status.toString()})`);
    return isWorthResending(result.error) ? "failed" : "dropped";
  }

  if (isNewUser) {
    logger.debug(`User successfully identified: ${userId}`);
  }
  // Only log success message if there were no warnings (e.g., skipped attributes)
  if (hasAttributes && !result.data.hasWarnings) {
    const attributeKeys = Object.keys(attributes).join(", ");
    logger.debug(`Attributes successfully set: ${attributeKeys}`);
  }
  return "sent";
};
