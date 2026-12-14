import { useEffect, useRef } from "preact/hooks";
import type { Dispatch, StateUpdater } from "preact/hooks";
import { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import type { TResponseData } from "@formbricks/types/responses";
import { enterBlock } from "@/lib/block-flow";
import { getFinishOnLoadToSend, prepareResponseCreate } from "@/lib/finish-on-load";
import { raiseLowQualityFlag } from "@/lib/low-quality-flag";
import { type TNotShownStep, buildNotShownRecord } from "@/lib/not-shown-record";
import { type TPreselectionState, addPreselections } from "@/lib/preselection-state";
import { ResponseQueue } from "@/lib/response-queue";
import { getEntryBlockId } from "@/lib/survey-navigation";
import { SurveyState } from "@/lib/survey-state";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";
import type { useSurveyDisplayLifecycle } from "./survey-display-lifecycle";
import type { useSurveyDisplaySession } from "./survey-display-session";
import type { useSurveyInteractionState } from "./survey-interaction-state";
import type { useSurveyRecallValues } from "./survey-recall-values";
import type { useSurveyResponseActions } from "./survey-response-actions";
import type { MutableRef } from "./survey-runtime-types";
import type { useSurveyStartState } from "./survey-start-state";

type TUseSurveyFinishLifecycleInputs = Readonly<{
  readonly isPreviewMode: Exclude<SurveyContainerProps["isPreviewMode"], undefined>;
  readonly survey: SurveyContainerProps["survey"];
  readonly onFinished: SurveyContainerProps["onFinished"];
  readonly getRecaptchaToken: SurveyContainerProps["getRecaptchaToken"];
  readonly isSpamProtectionEnabled: SurveyContainerProps["isSpamProtectionEnabled"];
  readonly surveyState: SurveyState | null;
  readonly localSurvey: TJsWorkspaceStateSurvey;
  readonly startOutcome: ReturnType<typeof useSurveyStartState>["startOutcome"];
  readonly continued: ReturnType<typeof useSurveyStartState>["continued"];
  readonly currentVariables: ReturnType<typeof useSurveyStartState>["currentVariables"];
  readonly setCurrentVariables: ReturnType<typeof useSurveyStartState>["setCurrentVariables"];
  readonly offlinePersistEnabled: ReturnType<typeof useSurveyStartState>["offlinePersistEnabled"];
  readonly blockId: ReturnType<typeof useSurveyDisplaySession>["blockId"];
  readonly setBlockId: ReturnType<typeof useSurveyDisplaySession>["setBlockId"];
  readonly responseQueue: ResponseQueue | null;
  readonly setErrorType: ReturnType<typeof useSurveyInteractionState>["setErrorType"];
  readonly setShowError: ReturnType<typeof useSurveyInteractionState>["setShowError"];
  readonly isResponseSendingFinished: ReturnType<
    typeof useSurveyInteractionState
  >["isResponseSendingFinished"];
  readonly setIsResponseSendingFinished: ReturnType<
    typeof useSurveyInteractionState
  >["setIsResponseSendingFinished"];
  readonly isSurveyFinished: ReturnType<typeof useSurveyInteractionState>["isSurveyFinished"];
  readonly setIsSurveyFinished: ReturnType<typeof useSurveyInteractionState>["setIsSurveyFinished"];
  readonly selectedLanguage: ReturnType<typeof useSurveyInteractionState>["selectedLanguage"];
  readonly setEntryBlockId: Dispatch<StateUpdater<string | undefined>>;
  readonly setEntryNotShownStep: Dispatch<StateUpdater<TNotShownStep | null>>;
  readonly responseData: TResponseData;
  readonly preselectionRef: MutableRef<TPreselectionState>;
  readonly isOnline: boolean;
  readonly isDisplaySettled: ReturnType<typeof useSurveyDisplayLifecycle>["isDisplaySettled"];
  readonly screenOutHandledRef: ReturnType<typeof useSurveyDisplayLifecycle>["screenOutHandledRef"];
  readonly allHiddenFinish: ReturnType<typeof useSurveyDisplayLifecycle>["allHiddenFinish"];
  readonly setAllHiddenFinish: ReturnType<typeof useSurveyDisplayLifecycle>["setAllHiddenFinish"];
  readonly lowQualityFlagRef: ReturnType<typeof useSurveyDisplayLifecycle>["lowQualityFlagRef"];
  readonly makeQuestionsRequired: ReturnType<typeof useSurveyResponseActions>["makeQuestionsRequired"];
  readonly onResponseCreateOrUpdate: ReturnType<typeof useSurveyResponseActions>["onResponseCreateOrUpdate"];
  readonly reservedValues: ReturnType<typeof useSurveyRecallValues>["reservedValues"];
}>;

export function useSurveyFinishLifecycle(inputs: TUseSurveyFinishLifecycleInputs) {
  const {
    isPreviewMode,
    survey,
    onFinished,
    getRecaptchaToken,
    isSpamProtectionEnabled,
    surveyState,
    localSurvey,
    startOutcome,
    continued,
    currentVariables,
    setCurrentVariables,
    offlinePersistEnabled,
    blockId,
    setBlockId,
    responseQueue,
    setErrorType,
    setShowError,
    isResponseSendingFinished,
    setIsResponseSendingFinished,
    isSurveyFinished,
    setIsSurveyFinished,
    selectedLanguage,
    setEntryBlockId,
    setEntryNotShownStep,
    responseData,
    preselectionRef,
    isOnline,
    isDisplaySettled,
    screenOutHandledRef,
    allHiddenFinish,
    setAllHiddenFinish,
    lowQualityFlagRef,
    makeQuestionsRequired,
    onResponseCreateOrUpdate,
    reservedValues,
  } = inputs;
  /**
   * Show-if (ENG-6931): a survey that opens straight onto a block (no welcome card, or a start-at
   * link) passes over it when it is not shown, running its logic, exactly as the welcome card's
   * Next does. Values it sets travel with the first page's submit; when every block is passed over,
   * the survey finishes on the ending at once.
   */
  const entryCheckedRef = useRef(false);

  useEffect(() => {
    if (entryCheckedRef.current) return;
    entryCheckedRef.current = true;
    // A continued response was entered by its replay, which passed over the blocks not shown and kept
    // what their rules decided; only the questions rules made required on the way are left to apply.
    if (continued) {
      if (continued.requiredQuestionIds.length > 0) makeQuestionsRequired(continued.requiredQuestionIds);
      return;
    }
    if (!localSurvey.blocks.some((block) => block.id === blockId)) return;

    const entry = enterBlock({
      survey: localSurvey,
      blockId,
      responseData,
      variables: currentVariables,
      selectedLanguage,
      reservedFieldValues: reservedValues,
    });
    // Back hides on the block the survey opened on when a start-logic jump opened it, or when blocks
    // before it were passed over (ENG-6932, ENG-6931): the respondent saw no page before it.
    setEntryBlockId(
      getEntryBlockId({
        openedBlockId: blockId,
        startBlockId: startOutcome.startBlockId,
        nextCardId: entry.nextCardId,
        skippedBlockIds: entry.skippedBlockIds,
      })
    );
    if (entry.skippedBlockIds.length === 0) return;

    const entryStep: TNotShownStep = {
      blockId: "",
      hiddenElementIds: [],
      skippedBlockIds: entry.skippedBlockIds,
    };
    setEntryNotShownStep(entryStep);
    setCurrentVariables(entry.variables);
    if (entry.requiredQuestionIds.length > 0) makeQuestionsRequired(entry.requiredQuestionIds);
    // Travels with the first write, like the values the passed-over blocks set.
    if (entry.markLowQuality) lowQualityFlagRef.current = raiseLowQualityFlag(lowQualityFlagRef.current);
    preselectionRef.current = addPreselections(preselectionRef.current, entry.preselections);
    // Sent by the finish-on-load effect below, once the display has settled.
    if (entry.finished) {
      setAllHiddenFinish({
        variables: entry.variables,
        endingId: entry.endingId,
        notShown: buildNotShownRecord(localSurvey, [entryStep]),
      });
    }
    setBlockId(entry.nextCardId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on the card the survey opened on
  }, []);

  useEffect(() => {
    if (isPreviewMode || !survey.recaptcha?.enabled) return;

    if (!isSpamProtectionEnabled) {
      setShowError(true);
      setErrorType(TResponseErrorCodesEnum.InvalidDeviceError);
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps -- this is a one-time effect
  }, []);

  // When offline with persistence, the response is safely stored in IndexedDB.
  // Mark it as "sending finished" for the UI (ending card) without triggering cleanup.
  useEffect(() => {
    if (offlinePersistEnabled && !isOnline && isSurveyFinished && !isResponseSendingFinished) {
      setIsResponseSendingFinished(true);
    }
  }, [
    offlinePersistEnabled,
    isOnline,
    isSurveyFinished,
    isResponseSendingFinished,
    setIsResponseSendingFinished,
  ]);

  useEffect(() => {
    if (isResponseSendingFinished && isSurveyFinished) {
      // Post a message to the parent window indicating that the survey is completed.
      window.parent.postMessage("formbricksSurveyCompleted", "*"); // NOSONAR typescript:S2819 // We can't check the targetOrigin here because we don't know the parent window's origin.
      // Gated on isResponseSendingFinished, so outside preview/offline the ack has landed and the
      // queue has stamped the persisted responseId onto surveyState (ENG-1846).
      onFinished?.(surveyState?.responseId ?? undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fires once per finish: the queue writes responseId onto surveyState in place, so it is read here rather than tracked, and depending on surveyState would report the finish again whenever the memo rebuilds it
  }, [isResponseSendingFinished, isSurveyFinished, onFinished]);

  /**
   * A survey that finishes as it loads: a screen-out before the first question (ENG-6932, T17), or
   * every block passed over by show-if (ENG-6931). The ending is already on screen. Once the display
   * has settled, the survey creates the finished response through the create endpoint every first
   * submit uses: the ending, the hidden fields and URL parameters (the queue merges them into `data`),
   * the values the rules set and, for passed-over blocks, the not-shown record. With spam protection
   * on, it fetches a reCAPTCHA token first, as the first submit does.
   */
  useEffect(() => {
    const finish = getFinishOnLoadToSend({
      isDisplaySettled,
      alreadyHandled: screenOutHandledRef.current,
      screenOut: startOutcome.finished
        ? { variables: startOutcome.variables, endingId: startOutcome.endingId }
        : null,
      allHidden: allHiddenFinish,
    });
    if (!finish) return;
    screenOutHandledRef.current = true;

    const submitFinishOnLoad = async () => {
      const mayCreate = await prepareResponseCreate({
        isSpamProtectionEnabled: !!isSpamProtectionEnabled,
        hasResponseId: !!surveyState?.responseId,
        getRecaptchaToken,
        setRecaptchaToken: responseQueue
          ? (token) => responseQueue.setResponseRecaptchaToken(token)
          : undefined,
      });
      if (!mayCreate) {
        setShowError(true);
        setErrorType(TResponseErrorCodesEnum.RecaptchaError);
        return;
      }

      setIsSurveyFinished(true);
      await onResponseCreateOrUpdate({
        data: {},
        ttc: {},
        finished: true,
        variables: finish.variables,
        language: selectedLanguage,
        endingId: finish.endingId,
        ...(finish.notShown && { notShown: finish.notShown }),
      });
    };

    submitFinishOnLoad().catch((error: unknown) => {
      console.error("Formbricks: Failed to send the finished response", error);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, when the display has settled
  }, [isDisplaySettled, allHiddenFinish]);

  // The outgoing card stays visible while the card transition cross-fades, so a
  // control that kept focus would show its focus ring hanging mid-fade before
  // vanishing with the card. Drop focus when navigation starts; the incoming
  // card focuses its first control on mount.
  const blurOutgoingCard = (): void => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  };
  return { blurOutgoingCard };
}
