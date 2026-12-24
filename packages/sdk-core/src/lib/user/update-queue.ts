import { errorName } from "@formbricks/types/error-handlers";
import { getStartInfo } from "@/bridge/host";
import { type TTimerId, cancelTimer, startTimer } from "@/bridge/timers";
import { Config } from "@/lib/common/config";
import { FORMBRICKS_EVENTS, emitFormbricksEvent } from "@/lib/common/events";
import { Logger } from "@/lib/common/logger";
import { sendUpdates } from "@/lib/user/update";
import type { TAttributes, TUpdates } from "@/types/config";
import type { ApiErrorResponse } from "@/types/error";

/** What became of one `/user` call's updates. */
type TSendOutcome = "sent" | "dropped" | ApiErrorResponse;
export type TFlushOutcome = "sent" | "dropped" | "cancelled" | "conflict" | "forbidden" | "unconfirmed";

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

/** A 2xx error result means the server's success response could not be read. */
const isUnconfirmed = (status: number): boolean =>
  (status >= 200 && status < 300) || status === 408 || status >= 500;

/** Why the app has to reconcile a failed batch, or `null` when there is nothing for it to do. */
const toFailureReason = (status: number): "conflict" | "forbidden" | "unconfirmed" | null => {
  if (status === 409) return "conflict";
  if (status === 403) return "forbidden";
  return isUnconfirmed(status) ? "unconfirmed" : null;
};

/**
 * What a failed call leaves for the next `/user` call. A rate-limited call wrote nothing, and a call without
 * attributes is safe to repeat, so both are kept whole. After a conflict or an unknown outcome the
 * attributes are the caller's to send again (ENG-3728), but the userId stays: it is saved only once a call
 * succeeds, so without it later updates would have no user to go to. Other refusals keep nothing.
 */
const updatesToPark = (payload: TUpdates, status: number): TUpdates | null => {
  if (status === 429) return payload;
  return status === 409 || isUnconfirmed(status) ? { userId: payload.userId } : null;
};

/**
 * Every `/user` call goes through here (ENG-7620 #13): `setUserId`, `setAttributes`, `setLanguage`, setup,
 * the 60 s user check and the refresh after a survey interaction. A burst of updates goes out as one call.
 */
export class UpdateQueue {
  private static instance: UpdateQueue | null = null;
  /** Updates no call has carried yet. */
  private updates: TUpdates | null = null;
  /**
   * Updates whose call failed (ENG-7620 #12), as `updatesToPark` keeps them. They wait for the next `/user`
   * call and go out with it; nothing calls `/user` just for them.
   */
  private parked: TUpdates | null = null;
  private pendingFlush: Promise<TFlushOutcome> | null = null;
  /** Bumped by `clearUpdates`: a flush started before that must not write its user back. */
  private generation = 0;
  private startPendingFlushNow: (() => void) | null = null;
  private cancelPendingDebounce: (() => void) | null = null;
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
    this.cancelPendingDebounce?.();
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

  /** Waits for the in-flight send without starting another one. */
  public async whenSettled(): Promise<void> {
    await this.pendingFlush;
  }

  /** Schedules the caller’s batch and preserves its outcome. */
  public scheduleUserUpdate(): Promise<TFlushOutcome> {
    return this.flushPending(false);
  }

  /**
   * Sends the queued updates after a 500 ms debounce, or immediately with `now`.
   * Resolves `true` when they went out or there was nothing to send.
   */
  public async processUpdates({ now = false }: { now?: boolean } = {}): Promise<boolean> {
    return (await this.flushPending(now)) === "sent";
  }

  private flushPending(now: boolean): Promise<TFlushOutcome> {
    if (this.pendingFlush) {
      const startScheduled = this.startPendingFlushNow;
      if (now) startScheduled?.();
      // Before the debounce ends, the scheduled send carries all queued updates.
      if (startScheduled || !this.updates) return this.pendingFlush;
      // Once that send started, new updates belong to the following batch.
      const generation = this.generation;
      return this.pendingFlush.then(() => {
        if (generation !== this.generation) return "cancelled";
        return this.pendingFlush ?? this.flushPending(now);
      });
    }
    if (!this.updates) return Promise.resolve("sent");

    const flush = new Promise<TFlushOutcome>((resolve) => {
      let started = false;
      let debounce: TTimerId | null = null;
      const stopDebounce = (): boolean => {
        if (started) return false;
        started = true;
        if (debounce !== null) cancelTimer(debounce);
        this.startPendingFlushNow = null;
        this.cancelPendingDebounce = null;
        return true;
      };
      const finish = (outcome: TFlushOutcome): void => {
        this.pendingFlush = null;
        resolve(outcome);
      };
      const start = (): void => {
        if (stopDebounce()) void this.flush().then(finish);
      };
      this.startPendingFlushNow = start;
      this.cancelPendingDebounce = () => {
        if (stopDebounce()) finish("cancelled");
      };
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
    let outcome: TSendOutcome;
    try {
      outcome = await sendQueuedUpdates(payload, Config.getInstance(), logger, isCurrent);
    } catch (error: unknown) {
      logger.error(`Failed to process updates: ${errorName(error)}`);
      outcome = { code: "network_error", status: 500, message: "The user update could not be confirmed." };
    }

    if (typeof outcome === "string") return outcome;
    const { status } = outcome;
    if (isCurrent()) {
      // Updates queued meanwhile are newer and win when the next call goes out.
      this.parked = updatesToPark(payload, status);
      if (this.parked) logger.debug("Keeping the failed user updates for the next /user call");
    }

    const reason = toFailureReason(status);
    const hasAttributes = Object.keys(payload.attributes ?? {}).length > 0;
    if (!reason || (reason === "unconfirmed" && !hasAttributes)) return "dropped";
    if (isCurrent() && getStartInfo()?.platform === "web-shell") {
      emitFormbricksEvent(FORMBRICKS_EVENTS.userUpdateFailed, { reason });
    }
    return reason;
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
): Promise<TSendOutcome> => {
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
): Promise<TSendOutcome> => {
  const previousUserId = config.get().user.data.userId;
  const isNewUser = updates.userId && updates.userId !== previousUserId;
  const attributes = updates.attributes ?? {};
  const hasAttributes = Object.keys(attributes).length > 0;

  const result = await sendUpdates({ updates: { userId, attributes }, isCurrent });

  if (!result.ok) {
    logger.error(`Failed to send updates: ${result.error.code} (status ${result.error.status.toString()})`);
    return result.error;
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
