import { Result, err, ok } from "@formbricks/types/error-handlers";
import type { TSurveyResponseSave } from "@formbricks/types/formbricks-surveys";
import { TQuotaFullResponse } from "@formbricks/types/quota";
import { TResponseUpdate } from "@formbricks/types/responses";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";
import { ApiClient } from "./api-client";
import {
  type NextReplayPage,
  addPendingResponse,
  clearSurveyProgress,
  countPendingResponsesStrict,
  getPendingResponsesStrict,
  getSurveyProgress,
  removePendingResponseStrict,
} from "./offline-storage";
import { getResponseCreatePayload, serializeSurveyState } from "./response-payload";
import {
  getTerminalClientErrorCode,
  isQuotaFullResponse,
  isRecaptchaError,
  isResponseAlreadyCompletedError,
  isTerminalClientError,
} from "./response-queue-errors";
import {
  type QueueConfig,
  type ReplayEntry,
  getProcessedDbIdsPendingRemoval,
  pendingDbIdsByDisplay,
  prepareReplay,
  queueByDisplay,
  removePendingDbId,
  removeProcessedQueueItemsByDbId,
  requestInProgressBySurvey,
  sendPersistedEntry,
  setRequestInProgress,
  shareLinkResponse,
  sharedFor,
  syncingBySurvey,
} from "./response-queue-state";
import { type SurveyApiError, delay, retryDelayMs } from "./survey-rate-limit";
import { SurveyState } from "./survey-state";

/** Includes the ordinary backoff (15 seconds). Allow extra time for server-directed waits. */
const WAIT_UNTIL_SENT_TIMEOUT_MS = 30_000;

type ReplayResult = {
  outcome: "synced" | "skipped" | "stop";
  accepted: boolean;
  error?: SurveyApiError;
};

export class ResponseQueue {
  private readonly ownQueue: TResponseUpdate[] = [];
  readonly config: QueueConfig;
  private surveyState: SurveyState;
  readonly api: ApiClient;
  private responseRecaptchaToken?: string;
  private readonly ownPendingDbIds: Map<TResponseUpdate, number> = new Map();

  constructor(config: QueueConfig, surveyState: SurveyState) {
    this.config = config;
    this.surveyState = surveyState;
    this.api = new ApiClient({
      appUrl: config.appUrl,
      workspaceId: config.workspaceId,
    });
  }

  private get displayRegistryKey(): string | undefined {
    const { surveyId, displayKey } = this.config;
    return surveyId && displayKey ? `${surveyId}:${displayKey}` : surveyId;
  }

  get queue(): TResponseUpdate[] {
    return sharedFor(queueByDisplay, this.displayRegistryKey, () => [], this.ownQueue);
  }

  /** Maps queued response objects to their IndexedDB ids for cleanup after successful sends. */
  private get pendingDbIds(): Map<TResponseUpdate, number> {
    return sharedFor(pendingDbIdsByDisplay, this.displayRegistryKey, () => new Map(), this.ownPendingDbIds);
  }

  private get isSyncing(): boolean {
    return this.config.surveyId ? (syncingBySurvey.get(this.config.surveyId) ?? false) : false;
  }

  private set isSyncing(value: boolean) {
    if (this.config.surveyId) {
      syncingBySurvey.set(this.config.surveyId, value);
    }
  }

  private get isRequestInProgress(): boolean {
    return Boolean(this.config.surveyId && requestInProgressBySurvey.has(this.config.surveyId));
  }

  private set isRequestInProgress(value: boolean) {
    if (this.config.surveyId) setRequestInProgress(this.config.surveyId, value);
  }

  setResponseRecaptchaToken(token?: string) {
    this.responseRecaptchaToken = token;
  }

  private logOfflinePersistenceError(message: string, error: unknown) {
    console.error(`Formbricks: ${message}`, {
      error,
      surveyId: this.config.surveyId,
    });
  }

  private processQueueInBackground(context: string) {
    void this.processQueue().catch((error) => {
      this.logOfflinePersistenceError(context, error);
    });
  }

  private syncPersistedResponsesInBackground(context: string) {
    void this.syncPersistedResponses().catch((error) => {
      this.logOfflinePersistenceError(context, error);
    });
  }

  private async countPersistedResponses(): Promise<number> {
    if (!this.config.surveyId) return 0;

    try {
      const pendingCount = await countPendingResponsesStrict(this.config.surveyId);
      return Math.max(0, pendingCount - getProcessedDbIdsPendingRemoval(this.config.surveyId).size);
    } catch (error) {
      this.logOfflinePersistenceError("Failed to count pending responses in IndexedDB", error);
      throw error;
    }
  }

  private async removePendingResponseFromIndexedDB(
    dbId: number,
    context: string,
    options: { removeTrackedDbIdOnSuccess?: boolean; nextPage?: NextReplayPage } = {}
  ): Promise<boolean> {
    try {
      if (options.nextPage) {
        await removePendingResponseStrict(dbId, options.nextPage);
      } else {
        await removePendingResponseStrict(dbId);
      }
      getProcessedDbIdsPendingRemoval(this.config.surveyId).delete(dbId);
      if (options.removeTrackedDbIdOnSuccess ?? true) {
        removePendingDbId(this.pendingDbIds, dbId);
      }
      return true;
    } catch (error) {
      getProcessedDbIdsPendingRemoval(this.config.surveyId).set(dbId, options.nextPage);
      this.logOfflinePersistenceError(context, error);
      return false;
    }
  }

  /** The page queued after `dbId` on this display. It can go offline before its turn, so it needs the response id. */
  private getNextQueuedPage(dbId: number): NextReplayPage | undefined {
    const { responseId, responseOwnerUnproven } = this.surveyState;
    const id = this.queue
      .map((responseUpdate) => this.pendingDbIds.get(responseUpdate))
      .find((queuedId) => queuedId !== undefined && queuedId > dbId);
    // A page saved before an unproven create returned has the ID handed on here, so the marker goes too.
    return id !== undefined && responseId
      ? { id, responseId, ownerUnproven: responseOwnerUnproven }
      : undefined;
  }

  /** The page to hand a synced entry's response id to: from the replay, or queued while it was running. */
  private getNextPage(
    dbId: number,
    state: SurveyState,
    nextPageId?: number,
    ownerUnproven = false
  ): NextReplayPage | undefined {
    if (nextPageId !== undefined && state.responseId) {
      return { id: nextPageId, responseId: state.responseId, ownerUnproven };
    }
    return state === this.surveyState ? this.getNextQueuedPage(dbId) : undefined;
  }

  private async retryProcessedDbIdCleanup() {
    for (const [dbId, nextPage] of Array.from(getProcessedDbIdsPendingRemoval(this.config.surveyId))) {
      const removed = await this.removePendingResponseFromIndexedDB(
        dbId,
        "Failed to remove processed response from IndexedDB",
        { nextPage }
      );
      if (!removed && nextPage) return false;
    }
    return true;
  }

  add(responseUpdate: TResponseUpdate) {
    // update survey state
    this.surveyState.accumulateResponse(responseUpdate);
    if (this.config.setSurveyState) {
      this.config.setSurveyState(this.surveyState);
    }
    // add response to queue
    this.queue.push(responseUpdate);
    this.config.onUnsentChange?.(true);

    // persist to IndexedDB if offline persistence is enabled,
    // then start processing only after the DB write completes
    if (this.config.persistOffline && this.config.surveyId) {
      void addPendingResponse({
        surveyId: this.config.surveyId,
        responseUpdate,
        surveyStateSnapshot: serializeSurveyState(this.surveyState),
        createdAt: Date.now(),
      })
        .then((dbId) => {
          if (dbId > 0) {
            this.pendingDbIds.set(responseUpdate, dbId);
          }
          this.processQueueInBackground("Failed to process queue after persisting response");
        })
        .catch((error) => {
          this.logOfflinePersistenceError("Failed to persist pending response to IndexedDB", error);
          this.processQueueInBackground("Failed to process queue after IndexedDB persistence failure");
        });
    } else {
      this.processQueueInBackground("Failed to process queue after adding response");
    }
  }

  /**
   * Resolves once nothing is being sent: every queued page has arrived, or sending them failed. Rejects when a
   * request hangs, which nothing else ends.
   */
  async waitUntilSent(): Promise<void> {
    const { surveyId } = this.config;
    if (!surveyId) return;
    let request = requestInProgressBySurvey.get(surveyId);
    while (request) {
      const deadline = Date.now() + WAIT_UNTIL_SENT_TIMEOUT_MS;
      while (requestInProgressBySurvey.get(surveyId) === request) {
        if (Date.now() >= deadline + request.retryWaitMs)
          throw new Error("The last save got no answer in time");
        await delay(50);
      }
      request = requestInProgressBySurvey.get(surveyId);
    }
  }

  /** Manual Retry also reaches a restored answer that only exists in IndexedDB. */
  async retry(): Promise<{ success: boolean }> {
    const pending = await this.getPendingCount();
    if (pending > 1 || (pending === 1 && this.queue.length === 0)) {
      return this.syncPersistedResponses(undefined, { manualRetry: true });
    }
    return this.processQueue();
  }

  async processQueue(): Promise<{ success: boolean }> {
    if (this.isRequestInProgress || this.queue.length === 0) {
      return { success: false };
    }

    // If offline and persistence is enabled, don't attempt to send — data is safe in IndexedDB.
    if (this.isOfflineWithPersistence()) {
      return { success: false };
    }

    // Don't send while syncPersistedResponses is draining IndexedDB — it handles everything.
    if (this.isSyncing) {
      return { success: false };
    }

    // Only with persistence on: otherwise nothing may yield before the request flag is set, or a
    // second call in the same turn would pass the guards above and send the same queue head.
    if (this.hasOfflinePersistence() && (await this.shouldDeferToPersistedSync())) {
      return { success: false };
    }

    const responseUpdate = this.queue[0];
    this.isRequestInProgress = true;
    const result = await this.sendResponseWithRetry(responseUpdate);

    if (result.success) {
      // Remove from IndexedDB on successful send
      const dbId = this.pendingDbIds.get(responseUpdate);
      if (dbId !== undefined) {
        await this.removePendingResponseFromIndexedDB(dbId, "Failed to remove sent response from IndexedDB", {
          nextPage: this.getNextQueuedPage(dbId),
        });
      }

      this.handleSuccessfulResponse(responseUpdate, result.quotaFullResponse);
      return { success: true };
    }

    await this.handleUnsentResponse(responseUpdate, result);
    return { success: false };
  }

  /** Responses are persisted to IndexedDB while they wait to be sent. */
  private hasOfflinePersistence(): boolean {
    return Boolean(this.config.persistOffline && this.config.surveyId);
  }

  /** Offline persistence is on and the browser is offline: what is queued is safe in IndexedDB. */
  private isOfflineWithPersistence(): boolean {
    return Boolean(this.config.persistOffline && typeof navigator !== "undefined" && !navigator.onLine);
  }

  /**
   * When offline support is active and there are multiple pending entries in IndexedDB, processQueue
   * defers to syncPersistedResponses, which drains them in order. This prevents processQueue and
   * syncPersistedResponses from racing to create the same response concurrently (duplicate POSTs).
   * Also true when IndexedDB can't be read, or another send or sync started meanwhile.
   */
  private async shouldDeferToPersistedSync(): Promise<boolean> {
    let pendingCount: number;
    try {
      await this.retryProcessedDbIdCleanup();
      pendingCount = await this.countPersistedResponses();
    } catch {
      return true;
    }

    // Re-check after await — another processQueue/sync may have started during the yield
    if (this.isSyncing || this.isRequestInProgress || this.queue.length === 0) {
      return true;
    }

    if (pendingCount > 1) {
      this.syncPersistedResponsesInBackground("Failed to sync persisted responses in background");
      return true;
    }
    return false;
  }

  /** A send that failed: kept while offline, dropped when the server rejects it for good. */
  private async handleUnsentResponse(
    responseUpdate: TResponseUpdate,
    result: Awaited<ReturnType<ResponseQueue["sendResponseWithRetry"]>>
  ): Promise<void> {
    // If offline persistence is enabled and we're now offline, don't treat it as a failure
    if (this.isOfflineWithPersistence()) {
      this.isRequestInProgress = false;
      return;
    }

    // Permanent 4xx rejection: drop the dead item so the manual Retry button can't
    // re-send the identical payload forever.
    if (result.isTerminalClientError) {
      this.queue.shift();
      const dbId = this.pendingDbIds.get(responseUpdate);
      if (dbId !== undefined) {
        await this.removePendingResponseFromIndexedDB(
          dbId,
          "Failed to remove rejected response from IndexedDB"
        );
      }
    }

    this.handleFailedResponse(responseUpdate, result.isRecaptchaError, result.errorCode);
  }

  /**
   * Returns the count of persisted pending responses without loading full data.
   * Does NOT populate the in-memory queue — syncPersistedResponses reads directly from IndexedDB.
   */
  async loadPersistedQueue(): Promise<number> {
    return this.getPendingCount();
  }

  async getPendingCount(): Promise<number> {
    if (!this.config.persistOffline || !this.config.surveyId) return 0;
    try {
      await this.retryProcessedDbIdCleanup();
      return await this.countPersistedResponses();
    } catch {
      return 0;
    }
  }

  /**
   * Drains all persisted pending responses by sending them to the server in order.
   * Reads directly from IndexedDB to avoid object-identity issues with the in-memory queue.
   *
   * Only this display's entries may update the live form. Older entries carry their response id
   * forward within the replay, even when multiple pages were saved before the first create succeeded.
   */
  async syncPersistedResponses(
    onProgress?: (synced: number, total: number) => void,
    { manualRetry = false } = {}
  ): Promise<{ success: boolean; syncedCount: number }> {
    if (!this.config.persistOffline || !this.config.surveyId) {
      return { success: true, syncedCount: 0 };
    }

    // Concurrency guard: prevent duplicate syncs from online/offline flicker
    if (this.isSyncing) return { success: false, syncedCount: 0 };

    // If processQueue already has a request in flight, don't start syncing —
    // let it finish first to avoid both paths creating the same response.
    if (this.isRequestInProgress) return { success: false, syncedCount: 0 };

    this.isSyncing = true;
    let syncedCount = 0;
    let finishedLiveResponse = false;

    try {
      if (!(await this.retryProcessedDbIdCleanup())) return { success: false, syncedCount };
      const entries = await getPendingResponsesStrict(this.config.surveyId);
      const entriesToSync = entries.filter((entry) => {
        return entry.id === undefined || !getProcessedDbIdsPendingRemoval(this.config.surveyId).has(entry.id);
      });
      const processedDbIds = new Set<number>();

      const savedProgress = await getSurveyProgress(this.config.surveyId);
      const replay = prepareReplay(
        entriesToSync,
        this.surveyState,
        this.pendingDbIds.values(),
        savedProgress?.surveyStateSnapshot
      );
      const linkStates = [this.surveyState, ...replay.map(({ state }) => state)];
      for (const page of replay) {
        const result = await this.syncPersistedEntry(page, processedDbIds);
        const { outcome, accepted } = result;
        if (accepted) shareLinkResponse(page.state, linkStates);
        finishedLiveResponse ||=
          accepted && page.state === this.surveyState && page.entry.responseUpdate.finished;
        if (this.shouldStopReplay(result, page, manualRetry)) {
          removeProcessedQueueItemsByDbId(this.queue, this.pendingDbIds, processedDbIds);
          this.reportReplayFailure(result, replay, page);
          return { success: false, syncedCount };
        }
        if (outcome === "synced") {
          syncedCount++;
          onProgress?.(syncedCount, entriesToSync.length);
        }
      }

      removeProcessedQueueItemsByDbId(this.queue, this.pendingDbIds, processedDbIds);
      this.reportIfAllSent();
    } catch (error) {
      this.logOfflinePersistenceError("Failed to sync persisted responses from IndexedDB", error);
      return { success: false, syncedCount };
    } finally {
      this.isSyncing = false;
      // Not for an older response or another respondent's: the one on screen can still be unsent.
      if (finishedLiveResponse) this.config.onResponseSendingFinished?.();
    }

    // processQueue checks isSyncing immediately. Resume answers added during replay only after unlocking.
    if (this.queue.length > 0) {
      this.processQueueInBackground("Failed to process queue after persisted response sync");
    }
    return { success: true, syncedCount };
  }

  private shouldStopReplay({ outcome }: ReplayResult, page: ReplayEntry, manualRetry: boolean) {
    // Dropping a stale page is normal during background sync. A rejected manual Retry must stay visible.
    return outcome === "stop" || (manualRetry && outcome === "skipped" && page.state === this.surveyState);
  }

  private reportReplayFailure({ error, outcome }: ReplayResult, replay: ReplayEntry[], page: ReplayEntry) {
    if (outcome === "stop" && (error?.status === 429 || error?.retriedAfterRateLimit)) {
      // An older display can block this one's answers. Only offer Retry for an unsent live answer.
      const start = replay.indexOf(page);
      const live = replay.find((item, index) => index >= start && item.state === this.surveyState);
      const update = live?.entry.responseUpdate ?? this.queue[0];
      if (update) this.config.onResponseSendingFailed?.(update, TResponseErrorCodesEnum.ResponseSendingError);
    } else if (outcome === "skipped" && error) {
      this.config.onResponseSendingFailed?.(page.entry.responseUpdate, getTerminalClientErrorCode(error));
    }
  }

  /**
   * Syncs one persisted entry and removes it from IndexedDB: "synced" when sent, "skipped" when the
   * server rejected it for good (a permanent 4xx such as 400 "already finished" or 409 stale, which
   * can never be accepted), "stop" when syncing must end here — a server or network error, whose
   * entry stays for the next attempt, or an entry IndexedDB would not let go of.
   * `accepted` says whether the server took it, which a failed removal leaves true.
   */
  private async syncPersistedEntry(
    { entry, state, nextPageId, ownerUnproven }: ReplayEntry,
    processedDbIds: Set<number>
  ): Promise<ReplayResult> {
    const acknowledgeFinished = !ownerUnproven;
    const result = await sendPersistedEntry(this, entry, state, acknowledgeFinished);
    if (result.ok && acknowledgeFinished && entry.responseUpdate.finished && state === this.surveyState) {
      this.acknowledgeFinishedResponse();
    }

    const isTerminal = !result.ok && Boolean(result.error) && isTerminalClientError(result.error);
    if (!result.ok && (entry.id === undefined || !isTerminal)) {
      return { outcome: "stop", accepted: false, error: result.error };
    }
    if (entry.id === undefined) return { outcome: "synced", accepted: true };

    // A different tab may have finished this response. The survey can already have
    // progress for a newer response, so only discard the one the server rejected.
    const responseId = state.responseId;
    if (!result.ok && responseId && isResponseAlreadyCompletedError(result.error)) {
      await clearSurveyProgress(
        entry.surveyId,
        (progress) => progress.surveyStateSnapshot?.responseId === responseId
      );
    }

    const removed = await this.removePendingResponseFromIndexedDB(
      entry.id,
      result.ok
        ? "Failed to remove synced response from IndexedDB"
        : "Failed to remove stale response from IndexedDB",
      {
        removeTrackedDbIdOnSuccess: false,
        nextPage: result.ok ? this.getNextPage(entry.id, state, nextPageId, ownerUnproven) : undefined,
      }
    );
    processedDbIds.add(entry.id);
    if (!removed) return { outcome: "stop", accepted: result.ok };
    return result.ok
      ? { outcome: "synced", accepted: true }
      : { outcome: "skipped", accepted: false, error: result.error };
  }

  private async waitForRetry(
    error: SurveyApiError,
    attempt: number,
    waitedMs: number
  ): Promise<number | null> {
    const waitMs = retryDelayMs(error, attempt, waitedMs);
    if (waitMs === null) return null;
    const totalMs = waitedMs + waitMs;
    if (error.retryAfterMs !== undefined) {
      if (attempt + 1 === this.config.retryAttempts) return null;
      const request = this.config.surveyId && requestInProgressBySurvey.get(this.config.surveyId);
      if (request) request.retryWaitMs = totalMs;
    }
    await delay(waitMs);
    return totalMs;
  }

  private async sendResponseWithRetry(responseUpdate: TResponseUpdate): Promise<{
    success: boolean;
    quotaFullResponse?: TQuotaFullResponse;
    isRecaptchaError?: boolean;
    isTerminalClientError?: boolean;
    errorCode?: TResponseErrorCodesEnum;
  }> {
    let attempts = 0;
    let waitedMs = 0;
    let quotaFullResponse: TQuotaFullResponse | null = null;

    while (attempts < this.config.retryAttempts) {
      const res = await this.sendResponse(responseUpdate);

      if (res.ok) {
        this.queue.shift(); // remove the successfully sent response from the queue

        if (isQuotaFullResponse(res.data)) {
          quotaFullResponse = res.data;
        }

        if (attempts > 0) {
          console.log(`Formbricks: Response sent successfully after ${attempts + 1} attempts`);
        }

        return { success: true, quotaFullResponse: quotaFullResponse ?? undefined };
      }

      if (isRecaptchaError(res.error)) {
        console.error("Formbricks: Recaptcha verification failed", {
          error: res.error,
          responseId: this.surveyState.responseId,
        });
        return { success: false, isRecaptchaError: true };
      }

      // Permanent 4xx rejection — don't retry (backoff or manual Retry would just loop on the
      // same rejection). Signal the caller to drop the item from the queue.
      if (isTerminalClientError(res.error)) {
        console.error("Formbricks: Response rejected permanently, dropping from queue", {
          error: res.error,
          responseId: this.surveyState.responseId,
          queueLength: this.queue.length,
        });
        return {
          success: false,
          isTerminalClientError: true,
          errorCode: getTerminalClientErrorCode(res.error),
        };
      }

      console.error(`Formbricks: Response send failed`, {
        attempt: attempts + 1,
        maxAttempts: this.config.retryAttempts,
        error: res.error,
        responseId: this.surveyState.responseId,
        queueLength: this.queue.length,
      });

      const totalMs = await this.waitForRetry(res.error, attempts, waitedMs);
      if (totalMs === null) return { success: false };
      waitedMs = totalMs;
      attempts++;
    }

    console.error(`Formbricks: Failed to send response after ${this.config.retryAttempts} attempts`, {
      queueLength: this.queue.length,
      responseId: this.surveyState.responseId,
      surveyId: this.surveyState.surveyId,
    });

    return { success: false, isRecaptchaError: false };
  }

  private handleSuccessfulResponse(responseUpdate: TResponseUpdate, quotaFullResponse?: TQuotaFullResponse) {
    if (responseUpdate.finished) {
      this.acknowledgeFinishedResponse();
      this.config.onResponseSendingFinished?.();
    }

    this.isRequestInProgress = false;
    this.reportIfAllSent();

    if (quotaFullResponse) {
      // A full endSurvey quota finishes the response on the server, whatever this page sent.
      if (quotaFullResponse.action === "endSurvey") this.acknowledgeFinishedResponse();
      this.config.onQuotaFull?.(quotaFullResponse);
    }

    this.processQueueInBackground("Failed to process next queued response");
  }

  private reportIfAllSent() {
    if (this.queue.length === 0) this.config.onUnsentChange?.(false);
  }

  private acknowledgeFinishedResponse() {
    const { responseId, responseOwnerUnproven } = this.surveyState;
    if (responseId && !responseOwnerUnproven) this.config.onFinishedResponseAcknowledged?.(responseId);
  }

  private handleFailedResponse(
    responseUpdate: TResponseUpdate,
    isRecaptchaFailure?: boolean,
    errorCode?: TResponseErrorCodesEnum
  ) {
    this.isRequestInProgress = false;

    if (isRecaptchaFailure) {
      this.config.onResponseSendingFailed?.(responseUpdate, TResponseErrorCodesEnum.RecaptchaError);
      return;
    }

    this.config.onResponseSendingFailed?.(
      responseUpdate,
      errorCode ?? TResponseErrorCodesEnum.ResponseSendingError
    );
  }

  async sendResponse(
    responseUpdate: TResponseUpdate,
    state = this.surveyState,
    { acknowledgeFinished = true }: { acknowledgeFinished?: boolean } = {}
  ): Promise<Result<boolean | TQuotaFullResponse, SurveyApiError>> {
    try {
      let response;
      let { responseId } = state;
      let continueKey: string | undefined;
      let { finished } = responseUpdate;
      if (responseId !== null) {
        response = await this.api.updateResponse({
          ...responseUpdate,
          responseId,
          // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty value is sent as null
          pinAuthToken: state.pinAuthToken || null,
          inviteToken: state.inviteToken ?? undefined,
          distributionId: state.distributionId ?? undefined,
        });

        if (!response.ok) {
          return err(response.error);
        }
      } else {
        const createPayload = getResponseCreatePayload(responseUpdate, state);
        response = await this.api.createResponse({
          ...createPayload,
          surveyId: state.surveyId,
          // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty value is sent as null
          contactId: state.contactId || null,
          // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty value is sent as null
          userId: state.userId || null,
          // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty value is sent as null
          singleUseId: state.singleUseId || null,
          displayId: state.displayId,
          // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty value is sent as null
          pinAuthToken: state.pinAuthToken || null,
          inviteToken: state.inviteToken ?? undefined,
          distributionId: state.distributionId ?? undefined,
          requestContinueKey: state.requestContinueKey || undefined,
          continueSecret: state.continueSecret,
          recaptchaToken: this.responseRecaptchaToken ?? undefined,
        });

        if (!response.ok) {
          return err(response.error);
        }

        // A bootstrap create sends the accumulated `finished`, which can be true while this update's is false.
        finished = createPayload.finished;
        continueKey = response.data.continueKey;
        responseId = response.data.id;
        state.updateResponseId(responseId);
        // A response created for a page whose owner is unproven stays unproven for every later save.
        state.responseOwnerUnproven = !acknowledgeFinished;
        state.disableBootstrapResponseCreate();
        if (state === this.surveyState) {
          this.config.onResponseCreated?.(response.data.id, {
            ownerUnproven: state.responseOwnerUnproven,
            displayId: state.displayId,
          });
          this.config.setSurveyState?.(state);
          if (acknowledgeFinished && finished) this.acknowledgeFinishedResponse();
        }
      }

      this.reportSave(state, { responseId, finished, continueKey }, response.data);

      // Check for quota-full response
      if (response.ok && response.data.quotaFull) {
        return ok({
          quotaFull: true,
          quotaId: response.data.quota.id,
          action: response.data.quota.action,
          endingCardId: response.data.quota.endingCardId ?? "",
        });
      }

      return ok(true);
    } catch (error) {
      console.error("Formbricks: Error sending response", error);
      return err({
        code: "internal_server_error",
        message: "An error occurred while sending the response.",
        status: 500,
      });
    }
  }

  /** Tells the host a save of the live response was stored. Its own failure never makes the save look failed. */
  private reportSave(
    state: SurveyState,
    { responseId, finished, continueKey }: TSurveyResponseSave,
    saved: { quotaFull: false } | { quotaFull: true; quota: { action: TQuotaFullResponse["action"] } }
  ): void {
    if (state !== this.surveyState) return;
    const isEndedByQuota = saved.quotaFull && saved.quota.action === "endSurvey";
    try {
      this.config.onResponseSaved?.({
        responseId,
        ...(continueKey && { continueKey }),
        finished: finished || isEndedByQuota,
      });
    } catch (error) {
      console.error("Formbricks: onResponseSaved handler threw", error);
    }
  }

  // update surveyState
  updateSurveyState(surveyState: SurveyState) {
    this.surveyState = surveyState;
  }

  // get unsent response data from queue
  getUnsentData(): TResponseUpdate["data"] {
    return this.queue.reduce((acc, item) => ({ ...acc, ...item.data }), {});
  }
}

export { delay } from "./survey-rate-limit";
export { _syncLocks } from "./response-queue-state";
