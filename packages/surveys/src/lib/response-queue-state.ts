import type { Result } from "@formbricks/types/error-handlers";
import type { TSurveyResponseSave } from "@formbricks/types/formbricks-surveys";
import { TQuotaFullResponse } from "@formbricks/types/quota";
import { TResponseUpdate } from "@formbricks/types/responses";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";
import type { NextReplayPage, PendingResponseEntry, SerializedSurveyState } from "./offline-storage";
import type { ResponseQueue } from "./response-queue";
import { type SurveyApiError, retryRateLimited } from "./survey-rate-limit";
import { SurveyState, type TRespondent, isSameRespondent } from "./survey-state";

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
  onResponseSaved?: (save: TSurveyResponseSave) => void;
  /** Whether answers wait to be stored: true with each one added, false once the last of them is stored. */
  onUnsentChange?: (hasUnsent: boolean) => void;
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

// Module-level locks keyed by surveyId.
// Survive ResponseQueue instance recreation (e.g. React useMemo recomputation)
// so that only one sync/send runs at a time per survey, even across instances.
export const syncingBySurvey = new Map<string, boolean>();

// A rebuilt queue waiting for the last save shares the current request's server-directed pauses.
export const requestInProgressBySurvey = new Map<string, { retryWaitMs: number }>();

export function setRequestInProgress(surveyId: string, active: boolean) {
  if (active) requestInProgressBySurvey.set(surveyId, { retryWaitMs: 0 });
  else requestInProgressBySurvey.delete(surveyId);
}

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
  setRequestInProgress,
  getRequestInProgress: (surveyId: string) => requestInProgressBySurvey.has(surveyId),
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

/**
 * "id" when an id or a single-use link ties the entry to the live response; "restored" when only the
 * restored-form flag does (ENG-6864), which proves nothing about which run queued it.
 */
function matchLiveResponse(snapshot: SerializedSurveyState, live: SurveyState): "id" | "restored" | false {
  if (snapshot.responseId && live.responseId) return snapshot.responseId === live.responseId && "id";
  // A single-use link has one response, whichever display its pages were answered in. Opened for another
  // user, it stays separate: the live state would send these answers as that user's.
  if (live.singleUseId) return isSameRespondent(snapshot, live) && "id";
  if (snapshot.displayId) return snapshot.displayId === live.displayId && "id";
  // A restored form can have queued answers from before either id was assigned.
  return live.restoredFromProgress && isSameRespondent(snapshot, live) && "restored";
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

/** The response an older entry without a response id belongs to. */
const getIsolatedChainKey = ({ singleUseId, displayId, contactId, userId }: SerializedSurveyState): string =>
  JSON.stringify([singleUseId ?? null, singleUseId ? null : displayId, contactId, userId]);

/** A single-use link has one response, whoever opens it: the server hands it to every display of the link. */
const isSameSingleUseLink = (a: TRespondent, b: TRespondent): boolean =>
  Boolean(a.singleUseId) && a.singleUseId === b.singleUseId;

/**
 * The response an older entry without a response id already has, as far as this browser knows. Creating it
 * again would be rejected and the queued answers dropped. Updates send no user, so the response keeps its own.
 */
const findKnownResponseId = (
  snapshot: SerializedSurveyState,
  live: SurveyState,
  savedProgress?: SerializedSurveyState
): string | null => {
  if (isSameSingleUseLink(snapshot, live) && live.responseId) return live.responseId;
  if (!savedProgress) return null;
  const isSavedResponse = snapshot.singleUseId
    ? isSameSingleUseLink(savedProgress, snapshot)
    : snapshot.displayId && getIsolatedChainKey(savedProgress) === getIsolatedChainKey(snapshot);
  return isSavedResponse ? savedProgress.responseId : null;
};

/** After the server accepted a page, the other states of its single-use link continue the same response. */
export const shareLinkResponse = (accepted: SurveyState, others: SurveyState[]): void => {
  for (const other of others) {
    if (isSameSingleUseLink(accepted, other)) other.responseId = accepted.responseId;
  }
};

/** IndexedDB holds answers for the whole survey, while the live queue belongs to one display. */
export function prepareReplay(
  entries: PendingResponseEntry[],
  live: SurveyState,
  pendingIds: Iterable<number>,
  savedProgress?: SerializedSurveyState
): ReplayEntry[] {
  const liveIds = new Set(pendingIds);
  // Pages of several responses can be interleaved: the live one, older ones, other respondents'.
  const unfinished = new Map<string, SurveyState>();
  const lastPages = new Map<string, ReplayEntry>();
  let lastChain: string | undefined;

  return entries.map((entry) => {
    const snapshot = entry.surveyStateSnapshot;
    const queuedHere = entry.id !== undefined && liveIds.has(entry.id);
    const liveMatch = queuedHere || matchLiveResponse(snapshot, live);
    const chain = liveMatch ? "live" : getIsolatedChainKey(snapshot);
    // Without any id, only pages queued back to back can be taken for one response.
    if (!snapshot.singleUseId && !snapshot.displayId && chain !== "live" && chain !== lastChain) {
      unfinished.delete(chain);
      lastPages.delete(chain);
    }
    if (chain !== "live") lastChain = chain;

    let state = chain === "live" ? live : unfinished.get(chain);
    if (!state) {
      state = new SurveyState(live.surveyId, {
        userId: snapshot.userId,
        contactId: snapshot.contactId,
        singleUseId: snapshot.singleUseId,
        responseId: findKnownResponseId(snapshot, live, savedProgress),
        pinAuthToken: live.pinAuthToken,
        distributionId: live.distributionId,
      });
      state.updateDisplayId(snapshot.displayId);
    }

    // Hands the response id on, so a retry still has it. A single-use link has one response for all its users.
    const responseKey = snapshot.singleUseId ? `link:${snapshot.singleUseId}` : chain;
    const previousPage = lastPages.get(responseKey);
    if (previousPage && !snapshot.responseId) previousPage.nextPageId = entry.id;
    // A response id an unproven page created and handed on is no proof of ownership either.
    const ownerUnproven = liveMatch === "restored" || (chain === "live" && snapshot.ownerUnproven === true);
    const page: ReplayEntry = { entry, state, ownerUnproven };
    if (entry.responseUpdate.finished) {
      unfinished.delete(chain);
      lastPages.delete(responseKey);
    } else {
      unfinished.set(chain, state);
      lastPages.set(responseKey, page);
    }
    return page;
  });
}

/**
 * Sends one persisted entry. Only restores responseId from the snapshot when it was set at capture
 * time; otherwise the responseId from the previous sendResponse carries forward (i.e., a create
 * response in the previous iteration sets the responseId for updates).
 */
export async function sendPersistedEntry(
  queue: Pick<ResponseQueue, "sendResponse">,
  entry: PendingResponseEntry,
  state: SurveyState,
  acknowledgeFinished = true
): Promise<Result<boolean | TQuotaFullResponse, SurveyApiError>> {
  if (entry.surveyStateSnapshot.responseId) {
    state.updateResponseId(entry.surveyStateSnapshot.responseId);
    // ENG-6864: a response ID from a page whose run is unproven never reaches the ending.
    if (!acknowledgeFinished || entry.surveyStateSnapshot.ownerUnproven) state.responseOwnerUnproven = true;
  }

  // An update and its 404 fallback share the same retry. A failed create must still offer
  // Retry if the update used the rate-limit wait.
  return retryRateLimited(async () => {
    const send = () => queue.sendResponse(entry.responseUpdate, state, { acknowledgeFinished });
    const result = await send();
    if (result.ok || result.error?.status !== 404 || state.responseId === null) return result;

    // The original create likely never reached the server.
    state.responseId = null;
    if (entry.surveyStateSnapshot.displayId) {
      state.updateDisplayId(entry.surveyStateSnapshot.displayId);
    }
    return send();
  });
}
