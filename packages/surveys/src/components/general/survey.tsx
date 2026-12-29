import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { useTranslation } from "react-i18next";
import { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { TJsFileUploadParams, type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { getLinkSurveyCardMaxWidth } from "@formbricks/types/link-survey-card-width";
import type { TResponseData, TResponseTtc } from "@formbricks/types/responses";
import { TUploadFileConfig } from "@formbricks/types/storage";
import { ApiClient } from "@/lib/api-client";
import { getPageVisibility } from "@/lib/block-flow";
import { hasEarlierAnswers } from "@/lib/continue-response";
import { type TNotShownStep } from "@/lib/not-shown-record";
import { type TPreselectionState, createPreselectionState, openPage } from "@/lib/preselection-state";
import { useResponseProvenance } from "@/lib/response-provenance";
import { ResponseQueue } from "@/lib/response-queue";
import { SurveyState } from "@/lib/survey-state";
import { useOnlineStatus } from "@/lib/use-online-status";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";
import { renderSurveyCards } from "./survey-card-rendering";
import { useSurveyDisplayLifecycle } from "./survey-display-lifecycle";
import { useSurveyDisplaySession } from "./survey-display-session";
import { useSurveyFinishLifecycle } from "./survey-finish-lifecycle";
import { useSurveyHostCallbacks } from "./survey-host-callbacks";
import { useSurveyInteractionState } from "./survey-interaction-state";
import { getKeptChoiceIds, useSurveyLinkAnswers } from "./survey-link-answers";
import { createSurveyNavigationActions } from "./survey-navigation-actions";
import { useSurveyOfflineLifecycle } from "./survey-offline-lifecycle";
import { useSurveyQuestionConfiguration } from "./survey-question-configuration";
import { useSurveyRecallValues } from "./survey-recall-values";
import { useSurveyResponseAcknowledgement } from "./survey-response-acknowledgement";
import { useSurveyResponseActions } from "./survey-response-actions";
import { useSurveyStartState } from "./survey-start-state";
import { type VariableStackEntry } from "./survey-state-helpers";

// Counts the displays mounted in this page, see `displayKey` in the response queue config.

export function Survey({
  appUrl,
  workspaceId: workspaceIdProp,
  // Legacy SDKs (e.g. Android ≤ v1.2.0) pass `environmentId` instead of
  // `workspaceId`. Accept it as a fallback so their response submission works.
  environmentId,
  isPreviewMode = false,
  userId,
  contactId,
  mode,
  survey,
  styling,
  isBrandingEnabled,
  onDisplay,
  onResponse,
  onClose,
  onFinished,
  onRetry,
  onDisplayCreated,
  onResponseCreated,
  onResponseSaved,
  onOpenExternalURL,
  isRedirectDisabled = false,
  prefillResponseData,
  skipPrefilled,
  languageCode,
  getSetIsError,
  getSetIsResponseSendingFinished,
  getSetBlockId,
  getSetResponseData,
  responseCount,
  startAtQuestionId,
  hiddenFieldsRecord,
  previewPageUrl,
  shouldResetQuestionId,
  fullSizeCards = false,
  autoFocus,
  action,
  creativeId,
  visit,
  singleUseId,
  singleUseResponseId,
  pinAuthToken,
  inviteToken,
  distributionId,
  requestContinueKey,
  continueSecret,
  linkAnswers,
  applyLinkAnswers = false,
  continuedResponse,
  isProgressSaved = false,
  onRestart,
  isWebEnvironment = true,
  getRecaptchaToken,
  isSpamProtectionEnabled,
  dir = "auto",
  setDir,
  onLanguageChange,
  onPageChange,
  placement,
  offlineSupport = false,
  onOfflineStatusChange,
  showCardlessPreviewLogoSlot = false,
  cardLogo,
  embedded = false,
}: Readonly<SurveyContainerProps>) {
  const { t } = useTranslation();
  const workspaceId = workspaceIdProp ?? environmentId;
  let apiClient: ApiClient | null = null;

  if (appUrl && workspaceId) {
    apiClient = new ApiClient({
      appUrl,
      workspaceId,
    });
  }

  const surveyState = useMemo(() => {
    if (appUrl && workspaceId) {
      // A continued response (ADR 0090) is updated, never created again.
      if (mode === "inline") {
        return new SurveyState(survey.id, {
          singleUseId,
          responseId: continuedResponse?.id ?? singleUseResponseId,
          userId,
          contactId,
          pinAuthToken,
          inviteToken,
          distributionId,
          requestContinueKey,
          continueSecret,
        });
      }

      return new SurveyState(survey.id, {
        responseId: continuedResponse?.id ?? null,
        userId,
        contactId,
        pinAuthToken,
        inviteToken,
        distributionId,
        requestContinueKey,
        continueSecret,
      });
    }
    return null;
  }, [
    continuedResponse?.id,
    appUrl,
    workspaceId,
    mode,
    survey.id,
    userId,
    singleUseId,
    singleUseResponseId,
    contactId,
    pinAuthToken,
    inviteToken,
    distributionId,
    requestContinueKey,
    continueSecret,
  ]);

  // An invite's Restart empties its response (ADR 0122): that one opens like a new survey, though its answers
  // go into the same response and it needs no new Display.
  const earlierAnswers =
    continuedResponse && hasEarlierAnswers(continuedResponse) ? continuedResponse : undefined;

  // Update the responseQueue to use the stored responseId

  const [hasInteracted, setHasInteracted] = useState(false);

  const [localSurvey, setlocalSurvey] = useState<TJsWorkspaceStateSurvey>(survey);
  const {
    webSurveyMetaRef,
    ingestedFieldsRecord,
    startOutcome,
    startLanguage,
    continued,
    firstCardId,
    currentVariables,
    setCurrentVariables,
    offlinePersistEnabled,
    persistSurveyStateSnapshot,
  } = useSurveyStartState({
    appUrl,
    surveyState,
    isPreviewMode,
    survey,
    languageCode,
    startAtQuestionId,
    hiddenFieldsRecord,
    previewPageUrl,
    action,
    visit,
    continuedResponse: earlierAnswers,
    replacingAnswers: applyLinkAnswers ? prefillResponseData : undefined,
    isWebEnvironment,
    offlineSupport,
    workspaceId,
  });
  const {
    signatureDraftsRef,
    signatureDrafts,
    triggerResponseCreatedOnce,
    displayKeyRef,
    submissionGuard,
    cardVisit,
    blockId,
    setBlockId,
  } = useSurveyDisplaySession({ onResponseCreated, firstCardId });

  const {
    questions,
    originalQuestionRequiredStates,
    questionRequiredByMap,
    recordRequiredChanges,
    clearRequiredChangesForQuestion,
  } = useSurveyQuestionConfiguration({ survey, localSurvey, setlocalSurvey, continued, setCurrentVariables });

  const autoFocusEnabled = autoFocus ?? window.self === window.top;

  // True once the user navigated between cards (Next/Back/auto-progress). Moving focus into
  // the new card is then a response to a user action (safe under WCAG 3.2.x), unlike the
  // initial render of an embedded survey, where stealing focus from the host page is not.
  const hasUserNavigatedRef = useRef(false);
  const {
    errorType,
    setErrorType,
    showError,
    setShowError,
    isRetrying,
    setIsRetrying,
    isResponseSendingFinished,
    setIsResponseSendingFinished,
    isSurveyFinished,
    setIsSurveyFinished,
    selectedLanguage,
    setSelectedLanguage,
    setLoadingCardVisit,
    loadingElement,
  } = useSurveyInteractionState({
    languageCode,
    getSetIsResponseSendingFinished,
    localSurvey,
    startLanguage,
    signatureDraftsRef,
    cardVisit,
  });
  const { acknowledgedResponseId, acknowledgeResponse } = useSurveyResponseAcknowledgement({ surveyState });
  const [hasUnsentAnswers, setHasUnsentAnswers] = useState(false);
  const responseQueue = useMemo(() => {
    if (appUrl && workspaceId && surveyState) {
      return new ResponseQueue(
        {
          appUrl,
          workspaceId,
          retryAttempts: 4,
          persistOffline: offlinePersistEnabled,
          surveyId: survey.id,
          displayKey: displayKeyRef.current ?? undefined,
          onResponseSendingFailed: (_, errorCode?: TResponseErrorCodesEnum) => {
            setShowError(true);
            setErrorType(errorCode);

            if (getSetIsError) {
              getSetIsError((_prev) => {});
            }
          },
          onFinishedResponseAcknowledged: (responseId) => {
            acknowledgeResponse(surveyState, responseId);
          },
          onResponseSendingFinished: () => {
            setIsResponseSendingFinished(true);
            setShowError(false);
            setErrorType(undefined);

            if (getSetIsResponseSendingFinished) {
              getSetIsResponseSendingFinished((_prev) => {});
            }
          },
          onQuotaFull: (quotaInfo) => {
            if (quotaInfo.action === "endSurvey") {
              setIsResponseSendingFinished(true);
              setIsSurveyFinished(true);
              setBlockId(quotaInfo.endingCardId);
            }
          },
          onResponseCreated: (responseId, { ownerUnproven, displayId }) => {
            // Saved progress keeps the ID's unproven owner with it, or a reload would trust the ID, and
            // only the creating run's progress takes the ID: another tab may have saved over it.
            void persistSurveyStateSnapshot(
              { responseId, ...(ownerUnproven ? { ownerUnproven: true } : {}) },
              { displayId }
            );
            try {
              triggerResponseCreatedOnce(responseId);
            } catch (error) {
              // This runs inside ResponseQueue.sendResponse's try block, and the callback reaches
              // host-supplied code (js-core's event bus → the host page). A throw here would be
              // caught as a SEND failure — the respondent shown an error and a retry for a response
              // the server already created. Never let a host page do that.
              console.error("Formbricks: onResponseCreated handler threw", error);
            }
          },
          onResponseSaved: (save) => void onResponseSaved?.(save),
          onUnsentChange: setHasUnsentAnswers,
        },
        surveyState
      );
    }

    return null;
  }, [
    appUrl,
    workspaceId,
    getSetIsError,
    getSetIsResponseSendingFinished,
    surveyState,
    offlinePersistEnabled,
    persistSurveyStateSnapshot,
    triggerResponseCreatedOnce,
    onResponseSaved,
    acknowledgeResponse,
    setBlockId,
    survey.id,
    displayKeyRef,
    setIsResponseSendingFinished,
    setShowError,
    setIsSurveyFinished,
    setErrorType,
  ]);
  const [history, setHistory] = useState<string[]>(continued?.history ?? []);
  // The block the survey opened on after passing over blocks hidden by show-if (ENG-6931), or that a
  // start-logic jump opened (ENG-6932). Nothing precedes it, so it shows no Back button, like the
  // first block. See `getEntryBlockId`.
  const [entryBlockId, setEntryBlockId] = useState<string | undefined>(continued?.entryBlockId);
  /**
   * What the survey kept from the respondent, one step per submitted card, next to `history` (ENG-6936).
   * The record every update sends is folded from them; see `not-shown-record.ts`. The entry step holds
   * the blocks passed over when the survey opened straight onto a block.
   */
  const [notShownSteps, setNotShownSteps] = useState<TNotShownStep[]>(continued?.notShownSteps ?? []);
  const [entryNotShownStep, setEntryNotShownStep] = useState<TNotShownStep | null>(
    continued?.entryNotShownStep ?? null
  );
  const isNavigatingBackRef = useRef(false);
  const [responseData, setResponseData] = useState<TResponseData>(
    continued?.responseData ?? ingestedFieldsRecord
  );
  const responseProvenance = useResponseProvenance(
    continued?.responseData,
    continued ? getKeptChoiceIds(continued, earlierAnswers?.choiceIds) : undefined
  );
  /**
   * Pre-select answer (ENG-7437): what rules pre-selected that no page opened with yet, what pages
   * opened with that is not submitted yet, and one step per submit so Back undoes it
   * (`preselection-state.ts`).
   */
  const preselectionRef = useRef<TPreselectionState>(
    continued?.preselectionState ?? createPreselectionState(startOutcome.preselections)
  );
  // A layout effect, so the page paints with its pre-selections; it runs before the page's own mount
  // effect, whose URL prefill therefore wins, and it only fills questions without an answer.
  useLayoutEffect(() => {
    const block = localSurvey.blocks.find((candidate) => candidate.id === cardVisit.blockId);
    if (!block) return;
    // A block show-if hides is passed over unseen (the entry check below, on first mount): its
    // pre-selections stay pending, so they never reach `responseData` or the rules after it.
    const shown = getPageVisibility({
      survey: localSurvey,
      blockId: block.id,
      responseData,
      variables: currentVariables,
      selectedLanguage,
      reservedFieldValues: reservedValues,
    }).shown;
    if (!shown) return;
    const opened = openPage(preselectionRef.current, block, responseData, selectedLanguage);
    preselectionRef.current = opened.state;
    if (Object.keys(opened.data).length > 0) setResponseData((prev) => ({ ...prev, ...opened.data }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per card visit, with the answers and language it opens with
  }, [cardVisit]);
  const [_variableStack, setVariableStack] = useState<VariableStackEntry[]>(continued?.variableStack ?? []);

  // A continued response restores its time per question, so a revisited question adds to it (ADR 0090).
  const [ttc, setTtc] = useState<TResponseTtc>(continued?.ttc ?? {});
  const isOnline = useOnlineStatus();
  const [isSyncing, setIsSyncing] = useState(false);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [progressRestored, setProgressRestored] = useState(!offlinePersistEnabled);

  // Notify parent of offline status changes (for rendering alert in the React layer)
  useEffect(() => {
    onOfflineStatusChange?.({ isOnline, isSyncing, pendingSyncCount });
  }, [isOnline, isSyncing, pendingSyncCount, onOfflineStatusChange]);

  const cardArrangement = useMemo(() => {
    // One card at a time, never stacked and never the link surveys' cardless layout: the caller's frame
    // is the card (ADR 0107).
    if (embedded) return "simple";
    if (localSurvey.type === "link") {
      return styling.cardArrangement?.linkSurveys ?? "straight";
    }
    return styling.cardArrangement?.appSurveys ?? "straight";
  }, [embedded, localSurvey.type, styling.cardArrangement?.linkSurveys, styling.cardArrangement?.appSurveys]);
  const isCardless = cardArrangement === "cardless";
  const linkSurveyCardMaxWidth =
    localSurvey.type === "link" ? getLinkSurveyCardMaxWidth(styling.linkSurveyCardWidth) : undefined;

  // Current block tracking (replaces currentQuestionIndex)
  const currentBlockIndex = localSurvey.blocks.findIndex((b) => b.id === blockId);
  const currentBlock = localSurvey.blocks[currentBlockIndex];

  const contentRef = useRef<HTMLDivElement | null>(null);
  const showProgressBar = !styling.hideProgressBar;
  const getShowSurveyCloseButton = (offset: number) => {
    // An embedded survey's caller owns the close button.
    return offset === 0 && localSurvey.type !== "link" && !embedded;
  };
  const enabledLanguages = localSurvey.languages.filter((lang) => lang.enabled);
  const getShowLanguageSwitch = (offset: number) => {
    return localSurvey.showLanguageSwitch && enabledLanguages.length > 1 && offset <= 0;
  };

  const onFileUpload = async (file: TJsFileUploadParams["file"], params?: TUploadFileConfig) => {
    if (isPreviewMode) {
      // return mock url since an url is required for the preview
      return `https://example.com/${file.name}`;
    }

    if (!apiClient) {
      throw new Error("apiClient not initialized");
    }

    const response = await apiClient.uploadFile(
      {
        type: file.type,
        name: file.name,
        base64: file.base64,
      },
      {
        ...params,
        pinAuthToken: surveyState?.pinAuthToken,
        inviteToken: surveyState?.inviteToken,
        distributionId: surveyState?.distributionId,
        singleUseId: surveyState?.singleUseId,
        url: getWebSurveyMeta().url,
      }
    );

    return response;
  };

  useEffect(() => {
    // scroll to top when block changes
    if (contentRef.current) {
      contentRef.current.scrollTop = 0;
    }
  }, [blockId]);
  const { isDisplaySettled, screenOutHandledRef, allHiddenFinish, setAllHiddenFinish, lowQualityFlagRef } =
    useSurveyDisplayLifecycle({
      appUrl,
      isPreviewMode,
      userId,
      contactId,
      survey,
      onDisplay,
      onDisplayCreated,
      creativeId,
      workspaceId,
      apiClient,
      surveyState,
      startOutcome,
      continued,
      isContinuing: Boolean(continuedResponse),
      offlinePersistEnabled,
      persistSurveyStateSnapshot,
      responseQueue,
      progressRestored,
    });
  useSurveyHostCallbacks({
    languageCode,
    getSetIsError,
    getSetIsResponseSendingFinished,
    getSetBlockId,
    getSetResponseData,
    onLanguageChange,
    onPageChange,
    t,
    localSurvey,
    blockId,
    setBlockId,
    setShowError,
    setIsResponseSendingFinished,
    selectedLanguage,
    setSelectedLanguage,
    setResponseData,
  });
  useSurveyOfflineLifecycle({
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
  });
  const {
    onChange,
    onChangeVariables,
    makeQuestionsRequired,
    revertRequiredChangesByQuestion,
    pushVariableState,
    popVariableState,
    getWebSurveyMeta,
    onResponseCreateOrUpdate,
  } = useSurveyResponseActions({
    appUrl,
    isPreviewMode,
    userId,
    contactId,
    survey,
    onResponse,
    prefillResponseData,
    linkAnswers,
    action,
    creativeId,
    workspaceId,
    surveyState,
    setlocalSurvey,
    webSurveyMetaRef,
    ingestedFieldsRecord,
    currentVariables,
    setCurrentVariables,
    triggerResponseCreatedOnce,
    responseQueue,
    originalQuestionRequiredStates,
    questionRequiredByMap,
    clearRequiredChangesForQuestion,
    setIsResponseSendingFinished,
    setResponseData,
    responseProvenance,
    setVariableStack,
    lowQualityFlagRef,
  });
  useSurveyLinkAnswers({ survey, continued, startLanguage, responseProvenance, onResponseCreateOrUpdate });
  const { reservedValues, recallValues, endingRecallValues } = useSurveyRecallValues({
    survey,
    action,
    localSurvey,
    currentVariables,
    questions,
    selectedLanguage,
    responseData,
    ttc,
    getWebSurveyMeta,
    acknowledgedResponseId,
  });
  const { blurOutgoingCard } = useSurveyFinishLifecycle({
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
  });
  const { onSubmit, onBack, retryResponse } = createSurveyNavigationActions({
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
  });
  const [isRestarting, setIsRestarting] = useState(false);
  const restart = async () => {
    setIsRestarting(true);
    try {
      await responseQueue?.waitUntilSent();
      await onRestart?.();
    } finally {
      setIsRestarting(false);
    }
  };
  return renderSurveyCards({
    isPreviewMode,
    styling,
    isBrandingEnabled,
    onClose,
    onOpenExternalURL,
    isRedirectDisabled,
    // The replay decides a continued response's pages (ADR 0090); only a new click's answers are left to apply.
    prefillResponseData: earlierAnswers ? continued?.openLinkAnswers : prefillResponseData,
    skipPrefilled,
    responseCount,
    shouldResetQuestionId,
    fullSizeCards,
    restart: isProgressSaved && onRestart && !isPreviewMode ? restart : undefined,
    restartDeletesAnswers: Boolean(inviteToken),
    isRestarting,
    hasUnsentAnswers,
    isSpamProtectionEnabled,
    dir,
    setDir,
    placement,
    showCardlessPreviewLogoSlot,
    cardLogo,
    embedded,
    hasInteracted,
    setHasInteracted,
    localSurvey,
    currentVariables,
    offlinePersistEnabled,
    signatureDrafts,
    blockId,
    setBlockId,
    responseQueue,
    questions,
    autoFocusEnabled,
    hasUserNavigatedRef,
    errorType,
    showError,
    isRetrying,
    isResponseSendingFinished,
    isSurveyFinished,
    selectedLanguage,
    setSelectedLanguage,
    loadingElement,
    history,
    entryBlockId,
    isNavigatingBackRef,
    responseData,
    responseProvenance,
    ttc,
    setTtc,
    isOnline,
    cardArrangement,
    isCardless,
    linkSurveyCardMaxWidth,
    contentRef,
    showProgressBar,
    getShowSurveyCloseButton,
    getShowLanguageSwitch,
    onFileUpload,
    onChange,
    reservedValues,
    recallValues,
    endingRecallValues,
    onSubmit,
    onBack,
    retryResponse,
  });
}
