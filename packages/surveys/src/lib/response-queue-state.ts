import { TQuotaFullResponse } from "@formbricks/types/quota";
import { TResponseUpdate } from "@formbricks/types/responses";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";
import type { PendingResponseEntry, SerializedSurveyState } from "./offline-storage";
import { SurveyState } from "./survey-state";

export interface QueueConfig {
  appUrl: string;
  workspaceId: string;
  retryAttempts: number;
  persistOffline?: boolean;
  surveyId?: string;
  /**
   * One per mounted survey display. The shared queue is keyed by it, so an answer that was never sent in an
   * earlier display of the same survey (`displayMultiple`) is not replayed into the next one. Queues built
   * for one display (a rebuild on a changed host callback) pass the same id and keep sharing.
   */
  displayKey?: string;
  onResponseCreated?: (responseId: string) => void;
  onResponseSendingFailed?: (responseUpdate: TResponseUpdate, errorCode?: TResponseErrorCodesEnum) => void;
  onResponseSendingFinished?: () => void;
  onQuotaFull?: (quotaInfo: TQuotaFullResponse) => void;
  setSurveyState?: (state: SurveyState) => void;
}

export const delay = (ms: number): Promise<void> => {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

// Module-level locks keyed by surveyId.
// Survive ResponseQueue instance recreation (e.g. React useMemo recomputation)
// so that only one sync/send runs at a time per survey, even across instances.
export const syncingBySurvey = new Map<string, boolean>();

export const requestInProgressBySurvey = new Map<string, boolean>();

export const processedDbIdsPendingRemovalBySurvey = new Map<string, Set<number>>();

// The answers waiting to be sent, and their IndexedDB ids, are shared the same way, but per display of the
// survey: a display that ends with an unsent answer must not hand it to the next one. The survey component
// rebuilds its queue when a host callback changes identity, so an answer can be added to a newer instance
// while an older one holds the send lock. If each instance kept its own list, the older one would finish
// with nothing left to send and the newer one would never be woken.
export const queueByDisplay = new Map<string, TResponseUpdate[]>();

export const pendingDbIdsByDisplay = new Map<string, Map<TResponseUpdate, number>>();

export const sharedFor = <T>(
  registry: Map<string, T>,
  surveyId: string | undefined,
  create: () => T,
  own: T
): T => {
  if (!surveyId) return own;
  let shared = registry.get(surveyId);
  if (!shared) {
    shared = create();
    registry.set(surveyId, shared);
  }
  return shared;
};

/** @internal Exposed for tests only. */
export const _syncLocks = {
  clear: () => {
    for (const registry of [
      syncingBySurvey,
      requestInProgressBySurvey,
      processedDbIdsPendingRemovalBySurvey,
      queueByDisplay,
      pendingDbIdsByDisplay,
    ]) {
      registry.clear();
    }
  },
  set: (surveyId: string, value: boolean) => syncingBySurvey.set(surveyId, value),
  get: (surveyId: string) => syncingBySurvey.get(surveyId) ?? false,
  setRequestInProgress: (surveyId: string, value: boolean) => requestInProgressBySurvey.set(surveyId, value),
  getRequestInProgress: (surveyId: string) => requestInProgressBySurvey.get(surveyId) ?? false,
};

export function removeProcessedQueueItemsByDbId(
  queue: TResponseUpdate[],
  pendingDbIds: Map<TResponseUpdate, number>,
  processedDbIds: Set<number>
) {
  if (processedDbIds.size === 0) return;

  for (let index = queue.length - 1; index >= 0; index--) {
    const item = queue[index];
    const pendingDbId = pendingDbIds.get(item);

    if (pendingDbId !== undefined && processedDbIds.has(pendingDbId)) {
      queue.splice(index, 1);
    }
  }

  for (const [item, pendingDbId] of pendingDbIds.entries()) {
    if (processedDbIds.has(pendingDbId)) {
      pendingDbIds.delete(item);
    }
  }
}

export function getProcessedDbIdsPendingRemoval(surveyId?: string): Set<number> {
  if (!surveyId) return new Set();

  const existingIds = processedDbIdsPendingRemovalBySurvey.get(surveyId);
  if (existingIds) return existingIds;

  const ids = new Set<number>();
  processedDbIdsPendingRemovalBySurvey.set(surveyId, ids);
  return ids;
}

export function removePendingDbId(pendingDbIds: Map<TResponseUpdate, number>, dbId: number) {
  for (const [responseUpdate, pendingDbId] of pendingDbIds.entries()) {
    if (pendingDbId === dbId) {
      pendingDbIds.delete(responseUpdate);
      return;
    }
  }
}

function belongsToLiveResponse(snapshot: SerializedSurveyState, live: SurveyState): boolean {
  if (snapshot.responseId && live.responseId) return snapshot.responseId === live.responseId;
  if (snapshot.displayId) return snapshot.displayId === live.displayId;
  // A restored form can have queued answers from before either id was assigned.
  return live.restoredFromProgress;
}

/** IndexedDB holds answers for the whole survey, while the live queue belongs to one display. */
export function createReplayStateSelector(live: SurveyState, pendingIds: Iterable<number>) {
  const liveIds = new Set(pendingIds);
  let replay: SurveyState | undefined;

  return (entry: PendingResponseEntry): SurveyState => {
    if (entry.id !== undefined && liveIds.has(entry.id)) return live;

    const snapshot = entry.surveyStateSnapshot;
    if (belongsToLiveResponse(snapshot, live)) return live;

    // Keep a newly created id for later pages of the same replay, never for the next respondent.
    if (!replay || replay.displayId !== snapshot.displayId) {
      replay = new SurveyState(live.surveyId, {
        userId: snapshot.userId,
        contactId: snapshot.contactId,
        singleUseId: snapshot.singleUseId,
        pinAuthToken: live.pinAuthToken,
      });
      replay.updateDisplayId(snapshot.displayId);
    }
    const state = replay;
    if (entry.responseUpdate.finished) replay = undefined;
    return state;
  };
}
