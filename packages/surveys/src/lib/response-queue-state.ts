import { TQuotaFullResponse } from "@formbricks/types/quota";
import { TResponseUpdate } from "@formbricks/types/responses";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";
import type { NextReplayPage, PendingResponseEntry, SerializedSurveyState } from "./offline-storage";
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
  /**
   * `ownerUnproven`: the response holds a replayed page nothing tied to this display (ENG-6864).
   * `displayId`: the display of the run that created it, so saved progress is patched only if it is that run's.
   */
  onResponseCreated?: (
    responseId: string,
    details: { ownerUnproven: boolean; displayId: string | null }
  ) => void;
  onResponseSendingFailed?: (responseUpdate: TResponseUpdate, errorCode?: TResponseErrorCodesEnum) => void;
  onResponseSendingFinished?: () => void;
  /**
   * The server accepted a write that finishes this queue's live response, under the ID it names: a
   * finishing update, or a create carrying `finished: true`. Also fired when a reconnect sync replays
   * that write, but never for an older response the replay sends on its own state (ENG-6864).
   */
  onFinishedResponseAcknowledged?: (responseId: string) => void;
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

// A failed delete must retry the same transaction, including any response id written to the next page.
type PendingRemovals = Map<number, NextReplayPage | undefined>;
export const processedDbIdsPendingRemovalBySurvey = new Map<string, PendingRemovals>();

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

export function getProcessedDbIdsPendingRemoval(surveyId?: string): PendingRemovals {
  if (!surveyId) return new Map();

  const existingIds = processedDbIdsPendingRemovalBySurvey.get(surveyId);
  if (existingIds) return existingIds;

  const ids: PendingRemovals = new Map();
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

/** "id" when an id ties the entry to the live display; "restored" when only the restored-form flag does. */
function matchLiveResponse(snapshot: SerializedSurveyState, live: SurveyState): "id" | "restored" | false {
  if (snapshot.responseId && live.responseId) return snapshot.responseId === live.responseId && "id";
  if (snapshot.displayId) return snapshot.displayId === live.displayId && "id";
  // A restored form can have queued answers from before either id was assigned.
  return live.restoredFromProgress && "restored";
}

export interface ReplayEntry {
  entry: PendingResponseEntry;
  state: SurveyState;
  nextPageId?: number;
  /**
   * Replayed on the live state although nothing proves it is the live display's: another offline run
   * of this survey could have queued it before either had an id. Its response ID must not reach the
   * mounted ending (ENG-6864).
   */
  ownerUnproven?: boolean;
}

/** IndexedDB holds answers for the whole survey, while the live queue belongs to one display. */
export function prepareReplay(
  entries: PendingResponseEntry[],
  live: SurveyState,
  pendingIds: Iterable<number>
): ReplayEntry[] {
  const liveIds = new Set(pendingIds);
  // Pages from the current display can be interleaved with an older replay.
  const unfinished: { live?: ReplayEntry; isolated?: ReplayEntry } = {};

  return entries.map((entry) => {
    const snapshot = entry.surveyStateSnapshot;
    const queuedHere = entry.id !== undefined && liveIds.has(entry.id);
    const liveMatch = queuedHere || matchLiveResponse(snapshot, live);
    const chain = liveMatch ? "live" : "isolated";
    const previous = unfinished[chain];

    let state: SurveyState;
    if (chain === "live") {
      state = live;
    } else if (previous && previous.state.displayId === snapshot.displayId) {
      state = previous.state;
    } else {
      state = new SurveyState(live.surveyId, {
        userId: snapshot.userId,
        contactId: snapshot.contactId,
        singleUseId: snapshot.singleUseId,
        pinAuthToken: live.pinAuthToken,
      });
      state.updateDisplayId(snapshot.displayId);
    }

    if (previous?.state === state && !snapshot.responseId) previous.nextPageId = entry.id;
    // A response id an unproven page created and handed on is no proof of ownership either.
    const ownerUnproven = liveMatch === "restored" || (chain === "live" && snapshot.ownerUnproven === true);
    const page: ReplayEntry = { entry, state, ownerUnproven };
    unfinished[chain] = entry.responseUpdate.finished ? undefined : page;
    return page;
  });
}
