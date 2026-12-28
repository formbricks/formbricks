import type { Dispatch, StateUpdater } from "preact/hooks";
import { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import type { TResponseData, TResponseTtc } from "@formbricks/types/responses";
import { getNotShownElementIds } from "@formbricks/types/surveys/not-shown-record";
import { dropAnswers } from "@formbricks/types/surveys/show-if";
import { advanceFromBlock } from "@/lib/block-flow";
import { raiseLowQualityFlag } from "@/lib/low-quality-flag";
import {
  type TNotShownStep,
  appendNotShownStep,
  buildNotShownRecord,
  mergeSubmittedAnswers,
} from "@/lib/not-shown-record";
import { type SerializedSurveyState, saveSurveyProgress } from "@/lib/offline-storage";
import { type TPreselectionState, recordSubmit, undoSubmit } from "@/lib/preselection-state";
import { useResponseProvenance } from "@/lib/response-provenance";
import { ResponseQueue } from "@/lib/response-queue";
import { getPreviousBlockId, isFinishedBlockId } from "@/lib/survey-navigation";
import { SurveyState } from "@/lib/survey-state";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";
import type { useSurveyDisplayLifecycle } from "./survey-display-lifecycle";
import type { useSurveyDisplaySession } from "./survey-display-session";
import type { useSurveyFinishLifecycle } from "./survey-finish-lifecycle";
import type { useSurveyInteractionState } from "./survey-interaction-state";
import type { useSurveyQuestionConfiguration } from "./survey-question-configuration";
import type { useSurveyRecallValues } from "./survey-recall-values";
import type { useSurveyResponseActions } from "./survey-response-actions";
import type { MutableRef } from "./survey-runtime-types";
import type { useSurveyStartState } from "./survey-start-state";

/** What saved progress keeps of the state, including a response ID's unproven owner (ENG-6864). */
export const getProgressSnapshot = (
  surveyState: SurveyState | null | undefined,
  surveyId: string
): SerializedSurveyState => ({
  responseId: surveyState?.responseId ?? null,
  displayId: surveyState?.displayId ?? null,
  surveyId,
  singleUseId: surveyState?.singleUseId ?? null,
  userId: surveyState?.userId ?? null,
  contactId: surveyState?.contactId ?? null,
  responseAcc: surveyState?.responseAcc ?? { finished: false, data: {}, ttc: {}, variables: {} },
  ...(surveyState?.responseOwnerUnproven ? { ownerUnproven: true } : {}),
  ownerTracked: true,
});

type TCreateSurveyNavigationActionsInputs = Readonly<{
  readonly survey: SurveyContainerProps["survey"];
  readonly onRetry: SurveyContainerProps["onRetry"];
  readonly getRecaptchaToken: SurveyContainerProps["getRecaptchaToken"];
  readonly isSpamProtectionEnabled: SurveyContainerProps["isSpamProtectionEnabled"];
  readonly surveyState: SurveyState | null;
  readonly localSurvey: TJsWorkspaceStateSurvey;
  readonly startOutcome: ReturnType<typeof useSurveyStartState>["startOutcome"];
  readonly currentVariables: ReturnType<typeof useSurveyStartState>["currentVariables"];
  readonly offlinePersistEnabled: ReturnType<typeof useSurveyStartState>["offlinePersistEnabled"];
  readonly submissionGuard: ReturnType<typeof useSurveyDisplaySession>["submissionGuard"];
  readonly cardVisit: ReturnType<typeof useSurveyDisplaySession>["cardVisit"];
  readonly blockId: ReturnType<typeof useSurveyDisplaySession>["blockId"];
  readonly setBlockId: ReturnType<typeof useSurveyDisplaySession>["setBlockId"];
  readonly responseQueue: ResponseQueue | null;
  readonly recordRequiredChanges: ReturnType<typeof useSurveyQuestionConfiguration>["recordRequiredChanges"];
  readonly hasUserNavigatedRef: MutableRef<boolean>;
  readonly setErrorType: ReturnType<typeof useSurveyInteractionState>["setErrorType"];
  readonly setShowError: ReturnType<typeof useSurveyInteractionState>["setShowError"];
  readonly setIsRetrying: ReturnType<typeof useSurveyInteractionState>["setIsRetrying"];
  readonly setIsSurveyFinished: ReturnType<typeof useSurveyInteractionState>["setIsSurveyFinished"];
  readonly selectedLanguage: ReturnType<typeof useSurveyInteractionState>["selectedLanguage"];
  readonly setLoadingCardVisit: ReturnType<typeof useSurveyInteractionState>["setLoadingCardVisit"];
  readonly history: string[];
  readonly setHistory: Dispatch<StateUpdater<string[]>>;
  readonly notShownSteps: TNotShownStep[];
  readonly setNotShownSteps: Dispatch<StateUpdater<TNotShownStep[]>>;
  readonly entryNotShownStep: TNotShownStep | null;
  readonly isNavigatingBackRef: MutableRef<boolean>;
  readonly responseData: TResponseData;
  readonly setResponseData: Dispatch<StateUpdater<TResponseData>>;
  readonly responseProvenance: ReturnType<typeof useResponseProvenance>;
  readonly preselectionRef: MutableRef<TPreselectionState>;
  readonly ttc: TResponseTtc;
  readonly currentBlock: TJsWorkspaceStateSurvey["blocks"][number];
  readonly lowQualityFlagRef: ReturnType<typeof useSurveyDisplayLifecycle>["lowQualityFlagRef"];
  readonly onChangeVariables: ReturnType<typeof useSurveyResponseActions>["onChangeVariables"];
  readonly makeQuestionsRequired: ReturnType<typeof useSurveyResponseActions>["makeQuestionsRequired"];
  readonly revertRequiredChangesByQuestion: ReturnType<
    typeof useSurveyResponseActions
  >["revertRequiredChangesByQuestion"];
  readonly pushVariableState: ReturnType<typeof useSurveyResponseActions>["pushVariableState"];
  readonly popVariableState: ReturnType<typeof useSurveyResponseActions>["popVariableState"];
  readonly getWebSurveyMeta: ReturnType<typeof useSurveyResponseActions>["getWebSurveyMeta"];
  readonly onResponseCreateOrUpdate: ReturnType<typeof useSurveyResponseActions>["onResponseCreateOrUpdate"];
  readonly reservedValues: ReturnType<typeof useSurveyRecallValues>["reservedValues"];
  readonly blurOutgoingCard: ReturnType<typeof useSurveyFinishLifecycle>["blurOutgoingCard"];
}>;

export function createSurveyNavigationActions(inputs: TCreateSurveyNavigationActionsInputs) {
  const {
    survey,
    onRetry,
    getRecaptchaToken,
    isSpamProtectionEnabled,
    surveyState,
    localSurvey,
    startOutcome,
    currentVariables,
    offlinePersistEnabled,
    submissionGuard,
    cardVisit,
    blockId,
    setBlockId,
    responseQueue,
    recordRequiredChanges,
    hasUserNavigatedRef,
    setErrorType,
    setShowError,
    setIsRetrying,
    setIsSurveyFinished,
    selectedLanguage,
    setLoadingCardVisit,
    history,
    setHistory,
    notShownSteps,
    setNotShownSteps,
    entryNotShownStep,
    isNavigatingBackRef,
    responseData,
    setResponseData,
    responseProvenance,
    preselectionRef,
    ttc,
    currentBlock,
    lowQualityFlagRef,
    onChangeVariables,
    makeQuestionsRequired,
    revertRequiredChangesByQuestion,
    pushVariableState,
    popVariableState,
    getWebSurveyMeta,
    onResponseCreateOrUpdate,
    reservedValues,
    blurOutgoingCard,
  } = inputs;
  const submitResponse = async (surveyResponseData: TResponseData, responsettc: TResponseTtc) => {
    // The survey is already over — an ending card or the "end" sentinel is showing. Re-sending the
    // response would repeat `finished: true`, which the server rejects with a 400, and the error card
    // would then replace the ending. Nothing is left to record, so the submit is a no-op; returning
    // here also keeps the ending id out of `history`.
    if (isFinishedBlockId(localSurvey, blockId)) return;

    isNavigatingBackRef.current = false;
    hasUserNavigatedRef.current = true;
    blurOutgoingCard();

    // Get the first responded element ID for tracking
    const respondedElementIds = Object.keys(surveyResponseData);
    const firstRespondedElementId = respondedElementIds[0];

    setLoadingCardVisit(cardVisit);

    if (isSpamProtectionEnabled && !surveyState?.responseId && getRecaptchaToken) {
      const token = await getRecaptchaToken();
      if (!submissionGuard.isCurrent(cardVisit, blockId)) return;
      if (responseQueue && token) {
        responseQueue.setResponseRecaptchaToken(token);
      } else {
        setShowError(true);
        setErrorType(TResponseErrorCodesEnum.RecaptchaError);
        return;
      }
    }

    pushVariableState(firstRespondedElementId);

    const {
      nextCardId,
      finished,
      endingId,
      variables: calculatedVariables,
      requiredQuestionIds,
      submittedData,
      hiddenElementIds,
      optionsNotShown,
      markLowQuality,
      skippedBlockIds,
      preselections,
    } = advanceFromBlock({
      survey: localSurvey,
      blockId,
      responseData,
      submittedData: surveyResponseData,
      variables: currentVariables,
      selectedLanguage,
      reservedFieldValues: reservedValues,
      startBlockId: startOutcome.startBlockId,
    });

    if (requiredQuestionIds.length > 0) {
      if (currentBlock?.elements[0]) {
        recordRequiredChanges(currentBlock.elements[0].id, requiredQuestionIds);
      }
      makeQuestionsRequired(requiredQuestionIds);
    }

    setIsSurveyFinished(finished);

    // The not-shown record after this submit (ENG-6936): the steps of the cards still on the path,
    // then this one. Sent whole with the update; the server replaces the stored record with it.
    const nextNotShownSteps = appendNotShownStep(notShownSteps, history.length, {
      blockId,
      hiddenElementIds,
      skippedBlockIds,
      optionsNotShown,
    });
    setNotShownSteps(nextNotShownSteps);
    const notShown = buildNotShownRecord(
      localSurvey,
      entryNotShownStep ? [entryNotShownStep, ...nextNotShownSteps] : nextNotShownSteps
    );
    const notShownElementIds = getNotShownElementIds(notShown, localSurvey.blocks);

    // An answer typed into a question that show-if hid before the submit is dropped, not submitted
    // (ENG-6931), and so is an earlier answer to anything the record now lists, after Back or a changed
    // answer (ENG-6936): from the answers later conditions and recall read. The server removes it from
    // the response.
    const droppedElementIds = [...hiddenElementIds, ...notShownElementIds];
    responseProvenance.discard(droppedElementIds);
    setResponseData((prev) => mergeSubmittedAnswers(prev, submittedData, droppedElementIds));
    onChangeVariables(calculatedVariables);

    // A rule marked the response Low quality (ENG-6933): this submit's write carries the flag. The
    // respondent sees nothing.
    if (markLowQuality) lowQualityFlagRef.current = raiseLowQualityFlag(lowQualityFlagRef.current);
    // ENG-7437: the pages these questions are on open with them; this page's answers are now its own.
    preselectionRef.current = recordSubmit(
      preselectionRef.current,
      currentBlock?.elements.map((element) => element.id) ?? [],
      preselections
    );

    void onResponseCreateOrUpdate({
      data: submittedData,
      choiceIds: responseProvenance.forAnswers(submittedData),
      ttc: responsettc,
      finished,
      variables: calculatedVariables,
      language: selectedLanguage,
      endingId,
      notShown,
    });

    setBlockId(nextCardId);
    // add current block to history
    const newHistory = [...history, blockId];
    setHistory(newHistory);

    // --- Offline support: save progress on each submit ---
    if (offlinePersistEnabled) {
      void saveSurveyProgress({
        surveyId: survey.id,
        blockId: nextCardId,
        // The same answers the renderer keeps: without the ones the record now lists (ENG-6936).
        responseData: mergeSubmittedAnswers(responseData, submittedData, droppedElementIds),
        choiceIds: responseProvenance.forAnswers(
          mergeSubmittedAnswers(responseData, submittedData, droppedElementIds)
        ),
        ttc: { ...ttc, ...responsettc },
        currentVariables: calculatedVariables,
        history: newHistory,
        notShownSteps: nextNotShownSteps,
        lowQualitySent: lowQualityFlagRef.current.sent,
        preselections: preselectionRef.current,
        selectedLanguage,
        webSurveyMeta: getWebSurveyMeta(),
        surveyStateSnapshot: getProgressSnapshot(surveyState, survey.id),
        updatedAt: Date.now(),
      });
    }
  };

  const onSubmit = async (
    sourceBlockId: string,
    surveyResponseData: TResponseData,
    responsettc: TResponseTtc
  ) => {
    const release = submissionGuard.begin(cardVisit, sourceBlockId);
    if (!release) return;
    try {
      await submitResponse(surveyResponseData, responsettc);
    } finally {
      if (submissionGuard.isCurrent(cardVisit, sourceBlockId)) setLoadingCardVisit(null);
      release();
    }
  };

  const onBack = (sourceBlockId: string): void => {
    if (!submissionGuard.isCurrent(cardVisit, sourceBlockId)) return;
    const prevBlockId = getPreviousBlockId(localSurvey, blockId, history);

    // Nothing precedes the current card — the respondent is on the first block, or `blockId` is an
    // ending / a block that no longer exists and no history was saved. Back is a no-op rather than
    // a throw (ENG-2818), and nothing is consumed: neither the history nor the variable stack is
    // popped for a navigation that does not happen.
    if (!prevBlockId) return;

    isNavigatingBackRef.current = true;
    hasUserNavigatedRef.current = true;
    blurOutgoingCard();

    if (history.length > 0) {
      setHistory(history.slice(0, -1));
    }
    popVariableState();
    // ENG-7437: undo what the last submit pre-selected, unless the respondent made it their own.
    const undone = undoSubmit(preselectionRef.current, responseData);
    preselectionRef.current = undone.state;
    if (undone.dropElementIds.length > 0) {
      setResponseData((prev) => dropAnswers(prev, undone.dropElementIds));
    }

    // Revert required changes by the first element in the previous block
    const prevBlock = localSurvey.blocks.find((b) => b.id === prevBlockId);
    if (prevBlock?.elements[0]) {
      revertRequiredChangesByQuestion(prevBlock.elements[0].id);
    }

    setBlockId(prevBlockId);
  };

  const retryResponse = async () => {
    if (responseQueue) {
      setIsRetrying(true);
      const result = await responseQueue.processQueue();
      setIsRetrying(false);

      if (result.success) {
        setShowError(false);
        setErrorType(undefined);
      }
    } else {
      onRetry?.();
    }
  };
  return { onSubmit, onBack, retryResponse };
}
