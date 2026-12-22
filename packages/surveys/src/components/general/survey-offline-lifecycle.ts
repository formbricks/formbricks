import { useEffect, useRef } from "preact/hooks";
import type { Dispatch, StateUpdater } from "preact/hooks";
import { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import type { TResponseData, TResponseTtc } from "@formbricks/types/responses";
import { ApiClient } from "@/lib/api-client";
import { resumeLowQualityFlag } from "@/lib/low-quality-flag";
import { type TNotShownStep, getRestorableNotShownSteps } from "@/lib/not-shown-record";
import { clearSurveyProgress, getSurveyProgress } from "@/lib/offline-storage";
import { type TPreselectionState, createPreselectionState } from "@/lib/preselection-state";
import { useResponseProvenance } from "@/lib/response-provenance";
import { ResponseQueue } from "@/lib/response-queue";
import { getRestorableHistory } from "@/lib/survey-navigation";
import { SurveyState, isSameRespondent } from "@/lib/survey-state";
import type { useSurveyDisplayLifecycle } from "./survey-display-lifecycle";
import type { useSurveyDisplaySession } from "./survey-display-session";
import type { useSurveyInteractionState } from "./survey-interaction-state";
import type { MutableRef } from "./survey-runtime-types";
import type { useSurveyStartState } from "./survey-start-state";
import {
  PROGRESS_MAX_AGE_MS,
  type TSurveyProgress,
  isFinishedProgress,
  progressBlockExists,
  recoverResponseIdFromDisplay,
  restoreSurveyStateFromSnapshot,
} from "./survey-state-helpers";

type TUseSurveyOfflineLifecycleInputs = Readonly<{
  readonly survey: SurveyContainerProps["survey"];
  readonly apiClient: ApiClient | null;
  readonly surveyState: SurveyState | null;
  readonly localSurvey: TJsWorkspaceStateSurvey;
  readonly webSurveyMetaRef: ReturnType<typeof useSurveyStartState>["webSurveyMetaRef"];
  readonly setCurrentVariables: ReturnType<typeof useSurveyStartState>["setCurrentVariables"];
  readonly offlinePersistEnabled: ReturnType<typeof useSurveyStartState>["offlinePersistEnabled"];
  readonly persistSurveyStateSnapshot: ReturnType<typeof useSurveyStartState>["persistSurveyStateSnapshot"];
  readonly setBlockId: ReturnType<typeof useSurveyDisplaySession>["setBlockId"];
  readonly responseQueue: ResponseQueue | null;
  readonly setIsResponseSendingFinished: ReturnType<
    typeof useSurveyInteractionState
  >["setIsResponseSendingFinished"];
  readonly isSurveyFinished: ReturnType<typeof useSurveyInteractionState>["isSurveyFinished"];
  readonly setSelectedLanguage: ReturnType<typeof useSurveyInteractionState>["setSelectedLanguage"];
  readonly history: string[];
  readonly setHistory: Dispatch<StateUpdater<string[]>>;
  readonly setNotShownSteps: Dispatch<StateUpdater<TNotShownStep[]>>;
  readonly setResponseData: Dispatch<StateUpdater<TResponseData>>;
  readonly responseProvenance: ReturnType<typeof useResponseProvenance>;
  readonly preselectionRef: MutableRef<TPreselectionState>;
  readonly setTtc: Dispatch<StateUpdater<TResponseTtc>>;
  readonly isOnline: boolean;
  readonly setIsSyncing: Dispatch<StateUpdater<boolean>>;
  readonly pendingSyncCount: number;
  readonly setPendingSyncCount: Dispatch<StateUpdater<number>>;
  readonly progressRestored: boolean;
  readonly setProgressRestored: Dispatch<StateUpdater<boolean>>;
  readonly screenOutHandledRef: ReturnType<typeof useSurveyDisplayLifecycle>["screenOutHandledRef"];
  readonly lowQualityFlagRef: ReturnType<typeof useSurveyDisplayLifecycle>["lowQualityFlagRef"];
}>;

export function useSurveyOfflineLifecycle(inputs: TUseSurveyOfflineLifecycleInputs) {
  const {
    survey,
    apiClient,
    surveyState,
    localSurvey,
    webSurveyMetaRef,
    setCurrentVariables,
    offlinePersistEnabled,
    persistSurveyStateSnapshot,
    setBlockId,
    responseQueue,
    setIsResponseSendingFinished,
    isSurveyFinished,
    setSelectedLanguage,
    history,
    setHistory,
    setNotShownSteps,
    setResponseData,
    responseProvenance,
    preselectionRef,
    setTtc,
    isOnline,
    setIsSyncing,
    pendingSyncCount,
    setPendingSyncCount,
    progressRestored,
    setProgressRestored,
    screenOutHandledRef,
    lowQualityFlagRef,
  } = inputs;
  // --- Offline support: restore progress from IndexedDB on mount ---
  useEffect(() => {
    if (!offlinePersistEnabled) return undefined;

    let cancelled = false;

    const resumeProgress = async (progress: TSurveyProgress, pendingCount: number) => {
      // Resuming where the respondent was: the rules before the first question already let them in.
      screenOutHandledRef.current = true;
      setBlockId(progress.blockId);
      setResponseData(progress.responseData);
      responseProvenance.restore(progress.responseData, progress.choiceIds);
      setTtc(progress.ttc);
      setCurrentVariables(progress.currentVariables);
      setHistory(getRestorableHistory(localSurvey, progress.history));
      setNotShownSteps(getRestorableNotShownSteps(localSurvey, progress.notShownSteps ?? []));
      lowQualityFlagRef.current = resumeLowQualityFlag(progress.lowQualitySent);
      // An entry written before pre-selections were stored restores with none, as its bundle had none.
      preselectionRef.current = progress.preselections ?? createPreselectionState();
      setSelectedLanguage(progress.selectedLanguage);

      // Restore survey state from snapshot
      if (!surveyState || !progress.surveyStateSnapshot) return;
      restoreSurveyStateFromSnapshot(surveyState, progress.surveyStateSnapshot, progress);

      if (pendingCount === 0 && !progress.surveyStateSnapshot.responseId) {
        await recoverResponseIdFromDisplay(
          surveyState,
          progress.surveyStateSnapshot.displayId,
          apiClient,
          persistSurveyStateSnapshot
        );
      }

      responseQueue?.updateSurveyState(surveyState);
    };

    const restore = async () => {
      const progress = await getSurveyProgress(survey.id);

      if (cancelled || !progress) {
        setProgressRestored(true);
        return;
      }

      // Discard stale progress (older than 24 hours)
      const isExpired = (entry: TSurveyProgress) => Date.now() - entry.updatedAt > PROGRESS_MAX_AGE_MS;
      if (isExpired(progress)) {
        await clearSurveyProgress(survey.id, isExpired);
        setProgressRestored(true);
        return;
      }

      // Another link of this survey was used in this browser: start empty instead of showing, and
      // writing to, that respondent's answers. Their queued answers are still sent (`prepareReplay`).
      if (
        surveyState &&
        progress.surveyStateSnapshot &&
        !isSameRespondent(progress.surveyStateSnapshot, surveyState)
      ) {
        setProgressRestored(true);
        return;
      }

      // Check pending responses first — this determines whether the survey is truly complete.
      const pendingCount = responseQueue ? await responseQueue.loadPersistedQueue() : 0;

      // If the survey is fully complete (no pending responses + finished), discard stale
      // progress and start fresh instead of restoring to the ending card.
      const isFinished = (entry: TSurveyProgress) => isFinishedProgress(localSurvey, entry);
      if (pendingCount === 0 && isFinished(progress)) {
        await clearSurveyProgress(survey.id, isFinished);
        setProgressRestored(true);
        return;
      }

      if (pendingCount > 0) {
        setPendingSyncCount(pendingCount);
      }

      /*
       * Reinstate the browser context this response was first displayed with. Past this point the
       * entry is being resumed, so the writes that follow go to the response `surveyStateSnapshot`
       * already identifies — and the meta they carry has to keep describing the original display.
       * Lazy `useRef` init has already measured the *current* page by now (a reload can land on a
       * different URL, referrer or viewport), so the persisted snapshot replaces it rather than
       * merging with it: a partial merge would report a context that never existed.
       *
       * Entries written before this field existed carry no meta and keep the freshly measured
       * snapshot, which is exactly the behaviour they had.
       */
      if (progress.webSurveyMeta) {
        const restoredMeta = progress.webSurveyMeta;
        webSurveyMetaRef.current = () => restoredMeta;
      }

      // Validate that the saved blockId still exists in the current survey
      if (progressBlockExists(localSurvey, progress.blockId)) {
        await resumeProgress(progress, pendingCount);
      } else {
        // Block no longer exists (survey structure changed) — discard UI progress
        // but still restore survey state and sync pending responses below.
        await clearSurveyProgress(survey.id, (entry) => !progressBlockExists(localSurvey, entry.blockId));

        if (surveyState && progress.surveyStateSnapshot) {
          restoreSurveyStateFromSnapshot(surveyState, progress.surveyStateSnapshot, progress);
          responseQueue?.updateSurveyState(surveyState);
        }
      }

      setProgressRestored(true);
    };

    void restore();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- should only run on mount
  }, []);

  // --- Offline support: save progress to IndexedDB on submit (see onSubmit) ---

  // --- Offline support: sync pending responses when coming back online ---
  const isSyncingRef = useRef(false);

  useEffect(() => {
    if (!offlinePersistEnabled || !responseQueue || !progressRestored) return;

    // Reset the guard when going offline so a new sync can start next time we're online
    if (!isOnline) {
      isSyncingRef.current = false;
      return;
    }

    // Prevent duplicate syncs from re-renders while a sync is already in progress
    if (isSyncingRef.current) return;
    isSyncingRef.current = true;

    const syncPending = async () => {
      try {
        const count = await responseQueue.getPendingCount();
        if (count === 0) return;

        setIsSyncing(true);
        setPendingSyncCount(count);

        const result = await responseQueue.syncPersistedResponses((synced, total) => {
          setPendingSyncCount(total - synced);
        });

        setIsSyncing(false);
        setPendingSyncCount(0);

        if (result.syncedCount > 0) {
          console.log(`Formbricks: Synced ${result.syncedCount} offline response(s)`);
        }

        if (result.success) {
          // A replay can finish while the respondent is still answering. Keep their current
          // position and answers for the next reload, just as we do on mount.
          await clearSurveyProgress(survey.id, (progress) => isFinishedProgress(localSurvey, progress));

          if (result.syncedCount > 0) {
            setIsResponseSendingFinished(true);
          }
        }
      } finally {
        isSyncingRef.current = false;
      }
    };

    void syncPending();
  }, [
    isOnline,
    offlinePersistEnabled,
    responseQueue,
    progressRestored,
    localSurvey,
    survey.id,
    setIsSyncing,
    setIsResponseSendingFinished,
    setPendingSyncCount,
  ]);

  // --- Warn before leaving mid-survey or with unsent offline responses ---
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      // Warn if user has started answering but hasn't finished the survey (only when offline support is active)
      if (offlinePersistEnabled && history.length > 0 && !isSurveyFinished) {
        e.preventDefault();
        return;
      }
      // Warn if there are unsent offline responses
      if (
        offlinePersistEnabled &&
        responseQueue &&
        (responseQueue.queue.length > 0 || pendingSyncCount > 0)
      ) {
        e.preventDefault();
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [history.length, isSurveyFinished, offlinePersistEnabled, responseQueue, pendingSyncCount]);
}
