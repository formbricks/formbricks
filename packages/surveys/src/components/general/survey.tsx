import { type JSX } from "preact";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { useTranslation } from "react-i18next";
import { applyIngestContract } from "@formbricks/types/embedded-data-ingest";
import {
  RESERVED_FIELD_CATALOG,
  buildEmbeddedLookup,
  coerceToEmbeddedDataType,
  dropShadowedReservedEntries,
  getComputedEmbeddedFields,
  getIngestedEmbeddedFields,
  getSurveyEmbeddedFields,
  listShadowingNames,
  projectClientReservedValues,
  projectEndingReservedValues,
} from "@formbricks/types/embedded-data-resolver";
import { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { TJsFileUploadParams, type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import type {
  TResponseData,
  TResponseTtc,
  TResponseUpdate,
  TResponseVariables,
} from "@formbricks/types/responses";
import { TUploadFileConfig } from "@formbricks/types/storage";
import { getLinkSurveyCardMaxWidth } from "@formbricks/types/styling";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElement } from "@formbricks/types/surveys/elements";
import { getNotShownElementIds } from "@formbricks/types/surveys/not-shown";
import { getPipedOtherText, withPipedOtherOption } from "@formbricks/types/surveys/other-text-piping";
import { dropAnswers, withOptionsShown } from "@formbricks/types/surveys/show-if";
import { BlockConditional } from "@/components/general/block-conditional";
import { CardLogo } from "@/components/general/card-logo";
import { EndingCard } from "@/components/general/ending-card";
import { ErrorComponent } from "@/components/general/error-component";
import { FormbricksBranding } from "@/components/general/formbricks-branding";
import { LanguageSwitch } from "@/components/general/language-switch";
import { ProgressBar } from "@/components/general/progress-bar";
import { RecaptchaBranding } from "@/components/general/recaptcha-branding";
import { ResponseErrorComponent } from "@/components/general/response-error-component";
import { Subheader } from "@/components/general/subheader";
import {
  SURVEY_CLOSE_BUTTON_HEADLINE_CLEARANCE_CLASS_NAME,
  SURVEY_CLOSE_BUTTON_ROW_CLASS_NAME,
  SURVEY_CLOSE_BUTTON_SCROLL_FADE_CLASS_NAME,
  SurveyCloseButton,
} from "@/components/general/survey-close-button";
import { WelcomeCard } from "@/components/general/welcome-card";
import { AutoCloseWrapper } from "@/components/wrappers/auto-close-wrapper";
import { CardlessSurveyLayout } from "@/components/wrappers/cardless-survey-layout";
import { StackedCardsContainer } from "@/components/wrappers/stacked-cards-container";
import { ApiClient } from "@/lib/api-client";
import { advanceFromBlock, enterBlock, getPageAnswers, getPageVisibility } from "@/lib/block-flow";
import {
  type TWebSurveyMeta,
  createWebSurveyMetaSnapshot,
  readExplicitCountry,
  readExplicitLocation,
} from "@/lib/browser-context";
import { getCardStartsWithMedia } from "@/lib/card-header";
import { continueResponse, getContinuedLanguage } from "@/lib/continue-response";
import { type TFinishOnLoad, getFinishOnLoadToSend, prepareResponseCreate } from "@/lib/finish-on-load";
import { getLocalizedValue } from "@/lib/i18n";
import { applySurveyLanguageToLabels, getI18nLanguage } from "@/lib/i18n-utils";
import { INGEST_DROP_MESSAGES, logIngestResult } from "@/lib/ingest-logging";
import {
  type TLowQualityFlag,
  raiseLowQualityFlag,
  resumeLowQualityFlag,
  startLowQualityFlag,
  takeLowQualityFlag,
} from "@/lib/low-quality-flag";
import {
  type TNotShownStep,
  appendNotShownStep,
  buildNotShownRecord,
  getRestorableNotShownSteps,
  mergeSubmittedAnswers,
} from "@/lib/not-shown-record";
import {
  type SerializedSurveyState,
  clearSurveyProgress,
  getSurveyProgress,
  patchSurveyProgressSnapshot,
  saveSurveyProgress,
} from "@/lib/offline-storage";
import {
  type TPreselectionState,
  addPreselections,
  createPreselectionState,
  openPage,
  recordSubmit,
  undoSubmit,
} from "@/lib/preselection-state";
import { parseRecallInformation, replaceRecallInfo } from "@/lib/recall";
import { ResponseQueue } from "@/lib/response-queue";
import { clearSignatureDrafts, createSignatureDraftStore } from "@/lib/signature-answer";
import { startSurvey } from "@/lib/start-survey";
import {
  getEntryBlockId,
  getPreviousBlockId,
  getRestorableHistory,
  isFinishedBlockId,
} from "@/lib/survey-navigation";
import { SURVEY_INSTRUCTIONS_ID, getSurveyPagePosition, hasSurveyInstructions } from "@/lib/survey-page";
import { SurveyState } from "@/lib/survey-state";
import { createSurveySubmissionGuard } from "@/lib/survey-submission";
import { useOnlineStatus } from "@/lib/use-online-status";
import { cn, findBlockByElementId, getDefaultLanguageCode, getElementsFromSurveyBlocks } from "@/lib/utils";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";

const restoreSurveyStateFromSnapshot = (
  surveyState: SurveyState,
  snapshot: SerializedSurveyState,
  progress: {
    responseData: TResponseData;
    ttc: TResponseTtc;
    currentVariables: TResponseVariables;
  }
): void => {
  if (snapshot.responseId) surveyState.updateResponseId(snapshot.responseId);
  if (snapshot.displayId) surveyState.updateDisplayId(snapshot.displayId);
  if (snapshot.userId) surveyState.updateUserId(snapshot.userId);
  if (snapshot.contactId) surveyState.updateContactId(snapshot.contactId);
  if (snapshot.singleUseId) surveyState.singleUseId = snapshot.singleUseId;
  surveyState.disableBootstrapResponseCreate();
  surveyState.responseAcc = {
    ...snapshot.responseAcc,
    data: progress.responseData,
    ttc: progress.ttc,
    variables: progress.currentVariables,
    displayId: snapshot.displayId ?? snapshot.responseAcc.displayId,
  };
};

type TSurveyProgress = NonNullable<Awaited<ReturnType<typeof getSurveyProgress>>>;

/** Saved progress older than this (24 hours) is stale and discarded. */
const PROGRESS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Whether saved progress belongs to a session that is already over: on an ending card, or with its
 * response finished. The "end" sentinel counts as an ending card here: a survey with no endings
 * defined finishes on it, so restoring onto it would resume a session that is already over.
 */
const isFinishedProgress = (localSurvey: TJsWorkspaceStateSurvey, progress: TSurveyProgress): boolean =>
  isFinishedBlockId(localSurvey, progress.blockId) ||
  progress.surveyStateSnapshot?.responseAcc?.finished === true;

/** Whether the saved blockId still exists in the current survey. */
const progressBlockExists = (localSurvey: TJsWorkspaceStateSurvey, blockId: string): boolean =>
  blockId === "start" ||
  blockId === "end" ||
  localSurvey.blocks.some((b) => b.id === blockId) ||
  localSurvey.endings.some((e) => e.id === blockId);

/**
 * For a resumed display with no response id: finds the response the display already created, or
 * lets the next write create one.
 */
const recoverResponseIdFromDisplay = async (
  surveyState: SurveyState,
  displayId: string | null | undefined,
  apiClient: ApiClient | null,
  persistSurveyStateSnapshot: (snapshotPatch: Partial<SerializedSurveyState>) => Promise<void>
): Promise<void> => {
  if (!displayId || !apiClient) {
    surveyState.enableBootstrapResponseCreate();
    return;
  }

  const responseLookup = await apiClient.getResponseIdByDisplayId(displayId);

  if (responseLookup.ok && responseLookup.data.responseId) {
    surveyState.updateResponseId(responseLookup.data.responseId);
    await persistSurveyStateSnapshot({ responseId: responseLookup.data.responseId });
  } else if (responseLookup.ok) {
    surveyState.enableBootstrapResponseCreate();
  } else if (responseLookup.error.status === 404) {
    surveyState.updateDisplayId(null);
    surveyState.enableBootstrapResponseCreate();
    await persistSurveyStateSnapshot({ displayId: null });
  } else {
    console.error("Formbricks: Failed to recover responseId from displayId", {
      displayId,
      error: responseLookup.error,
    });
    surveyState.enableBootstrapResponseCreate();
  }
};

interface VariableStackEntry {
  questionId: string;
  variables: TResponseVariables;
}

// Close-button and language-switch hover tint. Read through a variable so the dark palette can
// replace it; light mode resolves to the same literal as before (ENG-2939).
const getHoverColor = (styling: SurveyContainerProps["styling"]) =>
  `var(--fb-hover-bg-color, ${styling.inputBgColor?.light ?? "#f8fafc"})`;

/**
 * The computed fields seeded from their definitions in the EmbeddedData tables (ENG-1837).
 *
 * Provably the variable's declared value for every field derived from the legacy shape:
 * ZSurveyVariable pins a number variable to a number and a text one to a string, and both are
 * pass-throughs here (see the seeding test in embedded-data-mapping.test.ts). A true/false field
 * (ENG-6973) is seeded with its boolean default; a date's default is its ISO string.
 */
const seedComputedVariables = (
  embeddedFields: TJsWorkspaceStateSurvey["embeddedFields"]
): TResponseVariables =>
  getComputedEmbeddedFields({ embeddedFields }).reduce<TResponseVariables>((acc, { field, link }) => {
    const seed = coerceToEmbeddedDataType(field.defaultValue, field.dataType);
    if (seed !== undefined) acc[link.storageKey] = seed;
    return acc;
  }, {});

// Counts the displays mounted in this page, see `displayKey` in the response queue config.
let displayCounter = 0;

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
  continuedResponse,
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
        });
      }

      return new SurveyState(survey.id, {
        responseId: continuedResponse?.id ?? null,
        userId,
        contactId,
        pinAuthToken,
        inviteToken,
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
  ]);

  // Update the responseQueue to use the stored responseId

  const [hasInteracted, setHasInteracted] = useState(false);

  const [localSurvey, setlocalSurvey] = useState<TJsWorkspaceStateSurvey>(survey);

  /**
   * The browser-runtime context, snapshotted **once on this survey's first render** and frozen for
   * the rest of its life. `onResponseCreateOrUpdate` runs on every submit, so reading the runtime
   * there — as this did before — meant a respondent who rotated their phone or resized the window
   * mid-survey silently rewrote the viewport the finished response reports.
   *
   * Lazy `useRef` initialisation is what makes "first render" the capture point. A survey with a
   * `delay` is not mounted until the widget actually renders it, so render time is the only moment
   * this component can reach — and it is the right one anyway: it is when the respondent first sees
   * the survey, not when some earlier action queued it.
   */
  const webSurveyMetaRef = useRef<(() => TWebSurveyMeta) | null>(null);
  webSurveyMetaRef.current ??= (() => {
    const hostValueSources = {
      hiddenFieldsRecord,
      isLinkSurvey: survey.type === "link",
      shadowingNames: listShadowingNames(
        getSurveyEmbeddedFields(survey),
        getElementsFromSurveyBlocks(survey.blocks).map((element) => element.id)
      ),
    };
    const snapshot = createWebSurveyMetaSnapshot(
      isWebEnvironment,
      visit,
      readExplicitCountry(hostValueSources),
      readExplicitLocation(hostValueSources)
    );
    // The editor preview's Test values can stand in for the page address (`previewPageUrl`); a live
    // survey always reports the page it is shown on.
    return isPreviewMode && previewPageUrl ? () => ({ ...snapshot(), url: previewPageUrl }) : snapshot;
  })();

  /**
   * The Embedded Data ingest contract (ENG-1845) applied to whatever the host handed us — URL params
   * for a link survey, `track({ hiddenFields })` or `setEmbeddedData` for an app one. Every caller
   * passes a raw bag and this is the one place it is filtered and coerced, so the SDKs stay dumb
   * pipes and the four mobile ones inherit the rules without shipping a copy (ENG-2472).
   *
   * In a lazy initialiser because it belongs to the display-time snapshot: the bag is read once, at
   * mount, like the browser-runtime context beside it. The values it produces are the ones the
   * respondent's logic and recall see, so they must not change under them mid-survey.
   *
   * Client-side enforcement is for immediate correctness and developer feedback only — the server
   * re-runs the same contract on ingest and recomputes the flags, because it cannot trust this.
   */
  const [ingestedFieldsRecord] = useState<TResponseData>(() => {
    const elementIds = getElementsFromSurveyBlocks(survey.blocks).map((element) => element.id);
    const result = applyIngestContract({
      incoming: hiddenFieldsRecord ?? {},
      ingestedFields: getIngestedEmbeddedFields(survey),
      elementIds,
      // This record is what the queue sends, so cutting here would hand the server a value that
      // already fits — and the server's re-run is what produces the persisted flags, so the
      // `truncated` verdict would be lost on the only path the feature actually ships on. The flag is
      // still raised below for the console; the server does the cutting.
      enforceSizeLimit: false,
    });
    logIngestResult(result);

    // The contract passes question answers through because at a server boundary `incoming` IS
    // `response.data`. Here it is only the host's bag, so a key naming a question is not an answer —
    // and keeping it would be worse than useless: `ResponseQueue` merges this record OVER `data` on
    // every submit, so a hidden field named after a question id would re-apply its display-time
    // value on top of whatever the respondent actually answered. Prefilling has its own prop.
    const elementIdSet = new Set(elementIds);
    return Object.fromEntries(
      Object.entries(result.data).filter(([key]) => {
        if (!elementIdSet.has(key)) return true;
        console.warn(
          `Formbricks: "${key}" ${INGEST_DROP_MESSAGES.element_id_collision}, so the value was ignored.`
        );
        return false;
      })
    );
  });

  /**
   * How the survey starts (ENG-6932): the rules before the first question run once, as soon as the
   * survey loads — before the welcome card, and on start-at links too. They read what the survey
   * loaded with (the ingested hidden fields and URL parameters, the seeded computed fields and the
   * reserved fields this browser knows), so this lives in a lazy initialiser like the ingest record
   * above: the decision belongs to the display, and later renders must not re-run it.
   *
   * Continuing an unfinished response (ADR 0090) is decided here too, before anything is drawn: in the
   * language the response was started in, the survey replays itself from the start over the earlier
   * answers (`continueResponse`) and opens where they stop. A start-at link is then ignored.
   */
  const [{ startOutcome, startLanguage, continued }] = useState(() => {
    const language = continuedResponse
      ? getContinuedLanguage(survey, continuedResponse.language, languageCode)
      : languageCode;
    const elementIds = getElementsFromSurveyBlocks(survey.blocks).map((element) => element.id);
    const variables = seedComputedVariables(survey.embeddedFields);
    const reservedFieldValues = projectClientReservedValues(
      dropShadowedReservedEntries(
        RESERVED_FIELD_CATALOG,
        listShadowingNames(getSurveyEmbeddedFields(survey), elementIds)
      ),
      {
        surveyId: survey.id,
        language: language === "default" ? (getDefaultLanguageCode(survey) ?? null) : language,
        data: ingestedFieldsRecord,
        variables,
        ttc: {},
        meta: { ...webSurveyMetaRef.current?.(), action },
      }
    );
    // A start-at link skips the welcome card; an unknown question id opens the first block, as before.
    const startAtBlockId =
      startAtQuestionId && !continuedResponse
        ? (findBlockByElementId(survey.blocks, startAtQuestionId)?.id ?? survey.blocks[0]?.id)
        : undefined;

    const outcome = startSurvey({
      survey,
      startAtBlockId,
      responseData: ingestedFieldsRecord,
      variables,
      selectedLanguage: language,
      reservedFieldValues,
    });
    return {
      startOutcome: outcome,
      startLanguage: language,
      continued:
        continuedResponse && !outcome.finished
          ? continueResponse({
              survey,
              continued: continuedResponse,
              responseData: ingestedFieldsRecord,
              variables: outcome.variables,
              selectedLanguage: language,
              reservedFieldValues,
              startBlockId: outcome.startBlockId,
              preselections: outcome.preselections,
            })
          : null,
    };
  });
  /**
   * The card the survey opens on. A continued response opens where the replay stopped, or, when no
   * block is shown now, on the first block as a survey without a welcome card does (the entry check
   * below then finishes it).
   */
  const firstCardId =
    continued?.blockId ??
    (continuedResponse && !startOutcome.finished
      ? (startOutcome.startBlockId ?? survey.blocks[0]?.id ?? startOutcome.firstCardId)
      : startOutcome.firstCardId);
  const [currentVariables, setCurrentVariables] = useState<TResponseVariables>(
    continued?.variables ?? startOutcome.variables
  );

  const isLinkSurvey = survey.type === "link";
  const offlinePersistEnabled = offlineSupport && isLinkSurvey && !isPreviewMode && !!appUrl && !!workspaceId;

  const persistSurveyStateSnapshot = useCallback(
    async (snapshotPatch: Partial<SerializedSurveyState>) => {
      if (!offlinePersistEnabled) return;
      await patchSurveyProgressSnapshot(survey.id, snapshotPatch);
    },
    [offlinePersistEnabled, survey.id]
  );

  // `onResponseCreateOrUpdate` runs on every question submit, but a response is only *created* on the
  // first submit — later submits update it. `onResponseCreated` must therefore fire once, not per
  // question, otherwise a 5-question survey triggers 5 downstream `/user` refreshes in js-core.
  //
  // Fired from the queue's server-ack seam below (not at enqueue time) so it can carry the persisted
  // `responseId` — the id is minted by the server, so an event that carries it can only fire after
  // the ack (ENG-1846). Same post-ack semantics as `onDisplayCreated`, which fires after
  // createDisplay. Preview mode never reaches the queue and fires this without an id at submit time.
  const responseCreatedRef = useRef(false);
  // Signature drawings, kept here (not in the card) so Back and the card window do not lose them.
  const signatureDraftsRef = useRef(createSignatureDraftStore());
  const signatureDrafts = signatureDraftsRef.current;
  // Dropped when the survey finishes and when it unmounts: a drawing or typed name does not outlive its response.
  useEffect(() => {
    const drafts = signatureDraftsRef.current;
    return () => {
      clearSignatureDrafts(drafts);
    };
  }, []);
  const triggerResponseCreatedOnce = useCallback(
    (responseId?: string) => {
      if (responseCreatedRef.current) return;
      responseCreatedRef.current = true;
      void onResponseCreated?.(responseId);
    },
    [onResponseCreated]
  );

  // One per mounted display, so the queue shared by this display's ResponseQueue instances is not the
  // one an earlier display of the same survey left behind.
  const displayKeyRef = useRef<string | null>(null);
  displayKeyRef.current ??= String(++displayCounter);

  // Block-based navigation: track current block ID instead of question ID
  // The welcome card, a start-at block, or wherever the rules before the first question sent the
  // respondent — an ending for a screen-out (see `startOutcome`).
  const [submissionGuard] = useState(() => createSurveySubmissionGuard(firstCardId));
  const [cardVisit, setCardVisit] = useState(submissionGuard.current);
  const blockId = cardVisit.blockId;
  // Invalidate outgoing handlers synchronously, before Preact renders the next card. Every navigation
  // (including Back, preview resets and offline restoration) starts a fresh visit, even to the same id.
  const setBlockId = useCallback(
    (nextBlockId: string) => setCardVisit(submissionGuard.navigate(nextBlockId)),
    [submissionGuard]
  );

  /**
   * The response ID the server acknowledged for this run, which endings may recall (ENG-6864). Kept
   * with the `SurveyState` it was acknowledged for, so a state the memo rebuilds starts without one,
   * and per mount, so a restarted survey never shows the previous run's ID. Preview never reaches
   * the queue, so it never has one and endings show the fallback.
   */
  const [acknowledgedResponse, setAcknowledgedResponse] = useState<{
    surveyState: SurveyState;
    responseId: string;
  } | null>(null);
  const acknowledgedResponseId =
    acknowledgedResponse?.surveyState === surveyState ? acknowledgedResponse.responseId : null;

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
          onResponseSendingFinished: () => {
            // Covers an ID this mount did not create (a continued or single-use response, an offline
            // resume): once the server has taken the update, the ID on the state is acknowledged.
            const { responseId } = surveyState;
            if (responseId) setAcknowledgedResponse({ surveyState, responseId });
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
          onResponseCreated: (responseId) => {
            // Every time, not once: after a 404 the queue creates the response again under a new ID.
            setAcknowledgedResponse({ surveyState, responseId });
            void persistSurveyStateSnapshot({ responseId });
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
    setBlockId,
    survey.id,
  ]);

  const questions = useMemo(() => getElementsFromSurveyBlocks(localSurvey.blocks), [localSurvey.blocks]);

  const originalQuestionRequiredStates = useMemo(() => {
    return questions.reduce<Record<string, boolean>>((acc, question) => {
      acc[question.id] = question.required;
      return acc;
    }, {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Only recompute when blocks structure changes
  }, [survey.blocks]);

  // state to keep track of the questions that were made required by each specific question's logic
  const questionRequiredByMap = useRef<Record<string, string[]>>(continued?.requiredQuestionIdsBy ?? {});

  // Update localSurvey when the survey prop changes (it changes in case of survey editor)
  useEffect(() => {
    setlocalSurvey(survey);
  }, [survey]);

  // ENG-1837: computed fields are seeded from their definitions in the EmbeddedData tables. The
  // first seed is `startOutcome`'s, with what the rules before the first question set on top
  // (ENG-6932); this re-seeds only when the definitions change afterwards (the editor's preview).
  const seededEmbeddedFieldsRef = useRef(survey.embeddedFields);
  useEffect(() => {
    if (survey.embeddedFields === seededEmbeddedFieldsRef.current) return;
    seededEmbeddedFieldsRef.current = survey.embeddedFields;
    setCurrentVariables(seedComputedVariables(survey.embeddedFields));
  }, [survey.embeddedFields]);

  const autoFocusEnabled = autoFocus ?? window.self === window.top;

  // True once the user navigated between cards (Next/Back/auto-progress). Moving focus into
  // the new card is then a response to a user action (safe under WCAG 3.2.x), unlike the
  // initial render of an embedded survey, where stealing focus from the host page is not.
  const hasUserNavigatedRef = useRef(false);

  const [errorType, setErrorType] = useState<TResponseErrorCodesEnum | undefined>(undefined);
  const [showError, setShowError] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);
  const [isResponseSendingFinished, setIsResponseSendingFinished] = useState(
    !getSetIsResponseSendingFinished
  );
  const [isSurveyFinished, setIsSurveyFinished] = useState(false);
  useEffect(() => {
    if (isSurveyFinished) clearSignatureDrafts(signatureDraftsRef.current);
  }, [isSurveyFinished]);
  const [selectedLanguage, setSelectedLanguage] = useState(startLanguage);
  // A continued response opens in the language it was started in (ADR 0090), which can differ from the
  // one the page passed, for instance a link with another `lang`. The labels follow it too, once, as if
  // the respondent had picked it in the language switch, which owns the labels from then on.
  const continuedLanguageAppliedRef = useRef(false);
  useEffect(() => {
    if (continuedLanguageAppliedRef.current || startLanguage === languageCode) return;
    continuedLanguageAppliedRef.current = true;
    void applySurveyLanguageToLabels(startLanguage, localSurvey.languages);
  }, [startLanguage, languageCode, localSurvey.languages]);
  const [loadingCardVisit, setLoadingCardVisit] = useState<typeof cardVisit | null>(null);
  const loadingElement = loadingCardVisit === cardVisit;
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
    if (localSurvey.type === "link") {
      return styling.cardArrangement?.linkSurveys ?? "straight";
    }
    return styling.cardArrangement?.appSurveys ?? "straight";
  }, [localSurvey.type, styling.cardArrangement?.linkSurveys, styling.cardArrangement?.appSurveys]);
  const isCardless = cardArrangement === "cardless";
  const linkSurveyCardMaxWidth =
    localSurvey.type === "link" ? getLinkSurveyCardMaxWidth(styling.linkSurveyCardWidth) : undefined;

  // Current block tracking (replaces currentQuestionIndex)
  const currentBlockIndex = localSurvey.blocks.findIndex((b) => b.id === blockId);
  const currentBlock = localSurvey.blocks[currentBlockIndex];

  const contentRef = useRef<HTMLDivElement | null>(null);
  const showProgressBar = !styling.hideProgressBar;
  const getShowSurveyCloseButton = (offset: number) => {
    return offset === 0 && localSurvey.type !== "link";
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

  const createDisplay = useCallback(async () => {
    // Skip display creation in preview mode but still trigger the onDisplayCreated callback
    if (isPreviewMode) {
      // Fire and forget, as before: a preview has no display to wait for.
      void onDisplayCreated?.();
      void onDisplay?.();
      return;
    }

    if (apiClient && surveyState && responseQueue) {
      try {
        const display = await apiClient.createDisplay({
          surveyId: survey.id,
          ...(userId && { userId }),
          ...(contactId && { contactId }),
          ...(creativeId && { creativeId }),
        });

        if (!display.ok) {
          // @ts-expect-error -- display.error is of type ApiErrorResponse
          throw new Error(display.error);
        }

        surveyState.updateDisplayId(display.data.id);
        responseQueue.updateSurveyState(surveyState);
        await persistSurveyStateSnapshot({ displayId: display.data.id });

        if (onDisplayCreated) {
          void onDisplayCreated();
        }
      } catch (err) {
        console.error("error creating display: ", err);
      }
    }
  }, [
    apiClient,
    surveyState,
    responseQueue,
    survey.id,
    userId,
    contactId,
    creativeId,
    onDisplayCreated,
    isPreviewMode,
    onDisplay,
    persistSurveyStateSnapshot,
  ]);

  // Create display on mount. When offline persistence is enabled, wait for progress
  // restoration so we can skip creating a new display if a session was restored.
  const displayCreatedRef = useRef(false);
  // Set once the display exists (or never will, outside a real deployment), so a screen-out before
  // the first question creates its response against that display (ENG-6932).
  const [isDisplaySettled, setIsDisplaySettled] = useState(false);
  // A finish on load (a screen-out, or every block hidden) is sent at most once, and never for a
  // session resumed from offline progress.
  const screenOutHandledRef = useRef(false);
  // Every block was passed over by show-if as the survey opened (ENG-6931): the finish to send once
  // the display has settled.
  const [allHiddenFinish, setAllHiddenFinish] = useState<TFinishOnLoad | null>(null);
  // A rule marked the response Low quality (ENG-6933): the next write carries `markLowQuality: true`,
  // once per response (see `low-quality-flag.ts`). Saved with offline progress, so a resumed session
  // does not send it again. A rule before the first question raises it as the survey loads
  // (ENG-6952), so it rides on the first write, or on a screen-out's finished response.
  const lowQualityFlagRef = useRef<TLowQualityFlag>(
    startLowQualityFlag(startOutcome.markLowQuality || continued?.markLowQuality === true)
  );

  useEffect(() => {
    if (offlinePersistEnabled && !progressRestored) return;

    // If we restored a session that already has a displayId, skip creating a new one.
    if (offlinePersistEnabled && surveyState?.displayId) {
      displayCreatedRef.current = true;
      return;
    }

    if (displayCreatedRef.current) return;
    displayCreatedRef.current = true;

    if (appUrl && workspaceId) {
      void createDisplay().finally(() => setIsDisplaySettled(true));
    } else {
      void onDisplay?.();
      setIsDisplaySettled(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, or once after restore for offline
  }, [progressRestored]);

  useEffect(() => {
    if (getSetIsError) {
      getSetIsError((value: boolean) => {
        setShowError(value);
      });
    }
  }, [getSetIsError]);

  useEffect(() => {
    if (getSetBlockId) {
      getSetBlockId((value: string) => {
        setBlockId(value);
      });
    }
  }, [getSetBlockId, setBlockId]);

  useEffect(() => {
    if (getSetResponseData) {
      getSetResponseData((value: TResponseData) => {
        setResponseData(value);
      });
    }
  }, [getSetResponseData]);

  useEffect(() => {
    if (getSetIsResponseSendingFinished) {
      getSetIsResponseSendingFinished((value: boolean) => {
        setIsResponseSendingFinished(value);
      });
    }
  }, [getSetIsResponseSendingFinished]);

  // Follows a changed `languageCode` (the editor's preview). Not on mount: a continued response opens in
  // the language it was started in, not the one the page names (ADR 0090).
  const followedLanguageCodeRef = useRef(languageCode);
  useEffect(() => {
    if (followedLanguageCodeRef.current === languageCode) return;
    followedLanguageCodeRef.current = languageCode;
    setSelectedLanguage(languageCode);
  }, [languageCode]);

  // Report the active language (initial value + every switch) so a link-survey
  // host can keep the page lang/dir in sync (WCAG 3.1.1). Embedded widgets pass
  // no callback, so the host page is never touched.
  useEffect(() => {
    onLanguageChange?.(selectedLanguage);
  }, [selectedLanguage, onLanguageChange]);

  // Report the respondent's position (initial card + every navigation) so a link-survey host can
  // title the document per step (WCAG 2.4.2). The label is localized HERE rather than by the host:
  // the survey knows its own active language, while the host's i18n is in the viewer's UI locale,
  // so a title assembled there would mix the two. Embedded widgets pass no callback.
  useEffect(() => {
    if (!onPageChange) return;
    const { index, total } = getSurveyPagePosition(localSurvey, blockId);
    onPageChange({
      index,
      total,
      label: t("common.page_x_of_y", { current: index, total }),
    });
  }, [blockId, localSurvey, onPageChange, t]);

  // --- Offline support: restore progress from IndexedDB on mount ---
  useEffect(() => {
    if (!offlinePersistEnabled) return;

    let cancelled = false;

    const resumeProgress = async (progress: TSurveyProgress, pendingCount: number) => {
      // Resuming where the respondent was: the rules before the first question already let them in.
      screenOutHandledRef.current = true;
      setBlockId(progress.blockId);
      setResponseData(progress.responseData);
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
      if (Date.now() - progress.updatedAt > PROGRESS_MAX_AGE_MS) {
        await clearSurveyProgress(survey.id);
        setProgressRestored(true);
        return;
      }

      // Check pending responses first — this determines whether the survey is truly complete.
      const pendingCount = responseQueue ? await responseQueue.loadPersistedQueue() : 0;

      // If the survey is fully complete (no pending responses + finished), discard stale
      // progress and start fresh instead of restoring to the ending card.
      if (pendingCount === 0 && isFinishedProgress(localSurvey, progress)) {
        await clearSurveyProgress(survey.id);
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
        await clearSurveyProgress(survey.id);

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

        // Clean up IndexedDB and mark sending as finished after successful sync
        // Individual entries are already removed from IndexedDB inside syncPersistedResponses.
        // Don't use clearPendingResponses here — it would wipe entries added during the async sync.
        if (result.success) {
          await clearSurveyProgress(survey.id);

          if (result.syncedCount > 0) {
            setIsResponseSendingFinished(true);
          }
        }
      } finally {
        isSyncingRef.current = false;
      }
    };

    void syncPending();
  }, [isOnline, offlinePersistEnabled, responseQueue, progressRestored, survey.id]);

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

  // Merges into the latest answers, not this render's copy: a file upload calls this when it
  // finishes, seconds after the render it started in, and other answers may have changed since.
  const onChange = (responseDataUpdate: TResponseData) => {
    setResponseData((prev) => ({ ...prev, ...responseDataUpdate }));
  };

  const onChangeVariables = (variables: TResponseVariables) => {
    const updatedVariables = { ...currentVariables, ...variables };
    setCurrentVariables(updatedVariables);
  };

  const makeQuestionsRequired = (requiredQuestionIds: string[]): void => {
    const updateElementIfRequired = (element: TSurveyElement) => {
      if (requiredQuestionIds.includes(element.id)) {
        return { ...element, required: true };
      }
      return element;
    };

    const updateBlockElements = (block: TSurveyBlock) => ({
      ...block,
      elements: block.elements.map(updateElementIfRequired),
    });

    setlocalSurvey((prevSurvey) => ({
      ...prevSurvey,
      blocks: prevSurvey.blocks.map(updateBlockElements),
    }));
  };

  const revertRequiredChangesByQuestion = (questionId: string): void => {
    const questionsToRevert = questionRequiredByMap.current[questionId] || [];

    if (questionsToRevert.length > 0) {
      const revertElementIfNeeded = (element: TSurveyElement) => {
        if (questionsToRevert.includes(element.id)) {
          return {
            ...element,
            required: originalQuestionRequiredStates[element.id] ?? element.required,
          };
        }
        return element;
      };

      const updateBlockElements = (block: TSurveyBlock) => ({
        ...block,
        elements: block.elements.map(revertElementIfNeeded),
      });

      setlocalSurvey((prevSurvey) => ({
        ...prevSurvey,
        blocks: prevSurvey.blocks.map(updateBlockElements),
      }));

      // remove the question from the map
      delete questionRequiredByMap.current[questionId];
    }
  };

  const pushVariableState = (currentQuestionId: string) => {
    setVariableStack((prevStack) => [
      ...prevStack,
      { questionId: currentQuestionId, variables: { ...currentVariables } },
    ]);
  };

  const popVariableState = () => {
    setVariableStack((prevStack) => {
      const newStack = [...prevStack];
      const poppedState = newStack.pop();
      if (poppedState) {
        setCurrentVariables(poppedState.variables);
      }
      return newStack;
    });
  };

  const getWebSurveyMeta = useCallback((): TWebSurveyMeta => webSurveyMetaRef.current?.() ?? {}, []);

  const onResponseCreateOrUpdate = useCallback(
    async (responseUpdate: TResponseUpdate) => {
      // Always trigger the onResponse callback even in preview mode
      if (!appUrl || !workspaceId) {
        onResponse?.({
          data: responseUpdate.data,
          ttc: responseUpdate.ttc,
          finished: responseUpdate.finished,
          variables: responseUpdate.variables,
          language: responseUpdate.language,
          endingId: responseUpdate.endingId,
        });
        return;
      }

      // Skip response creation in preview mode but still trigger the onResponseCreated callback (once)
      if (isPreviewMode) {
        triggerResponseCreatedOnce();

        // When in preview mode, set isResponseSendingFinished to true if the response is finished
        if (responseUpdate.finished) {
          setIsResponseSendingFinished(true);
        }
        return;
      }

      if (surveyState && responseQueue) {
        if (contactId) {
          surveyState.updateContactId(contactId);
        }

        if (userId) {
          surveyState.updateUserId(userId);
        }

        responseQueue.updateSurveyState(surveyState);
        const { send: markLowQuality, next: lowQualityFlag } = takeLowQualityFlag(lowQualityFlagRef.current);
        lowQualityFlagRef.current = lowQualityFlag;
        responseQueue.add({
          ...(markLowQuality && { markLowQuality: true }),
          data: responseUpdate.data,
          ttc: responseUpdate.ttc,
          finished: responseUpdate.finished,
          language:
            responseUpdate.language === "default" ? getDefaultLanguageCode(survey) : responseUpdate.language,
          meta: {
            ...getWebSurveyMeta(),
            action,
            // Meta is written on create only, so the id rides on every write to be on the first.
            ...(creativeId && { openedByCreativeId: creativeId }),
          },
          variables: responseUpdate.variables,
          displayId: surveyState.displayId,
          endingId: responseUpdate.endingId,
          notShown: responseUpdate.notShown,
          // The filtered record, not the raw prop: `ResponseQueue` merges `hiddenFields` over `data`
          // on every submit, so sending the raw bag here would put the dropped and uncoerced values
          // straight back.
          hiddenFields: ingestedFieldsRecord,
        });
        // No trigger here: the queue's onResponseCreated ack fires it with the persisted responseId.
      }
    },
    [
      appUrl,
      workspaceId,
      isPreviewMode,
      surveyState,
      responseQueue,
      onResponse,
      triggerResponseCreatedOnce,
      contactId,
      userId,
      survey,
      action,
      creativeId,
      ingestedFieldsRecord,
      getWebSurveyMeta,
    ]
  );

  /**
   * The catalog entries this survey may resolve at all — everything the survey does not declare
   * itself (ENG-2538).
   *
   * Without this filter the projection below carried a reserved value for every name in the catalog,
   * and `mergeReservedValues`'s spread was the only thing keeping a declared field ahead of
   * it. A spread only wins for keys that exist, so a survey declaring an optional `url` rendered the
   * page's own address — an internal `/edit` URL in the editor's preview, the respondent's own link
   * in production — wherever the respondent had not supplied the field. That is the normal case for
   * a hidden field, and it reached respondent-facing copy.
   *
   * Element ids count as declarations here, which is why `questions` is in the list: a question with
   * id `url` is absent from `responseData` until it is answered, so the reserved read would win for
   * exactly as long as the respondent had not reached it.
   */
  const readableReservedEntries = useMemo(
    () =>
      dropShadowedReservedEntries(
        RESERVED_FIELD_CATALOG,
        listShadowingNames(
          getSurveyEmbeddedFields(localSurvey),
          questions.map((question) => question.id)
        )
      ),
    [localSurvey, questions]
  );

  /**
   * Reserved-field values this renderer can resolve *right now* (ENG-1840).
   *
   * `projectClientReservedValues` drops every `server` catalog entry, so the map holds only what a
   * browser mid-survey actually knows (url, source, action, language today; the SDK-captured entries
   * light up automatically once they land in the catalog). A recall token or logic operand naming a
   * server-derived field — country, durationSeconds, browser — finds no key and reads as unset,
   * which is the correct answer rather than a fabricated empty string.
   *
   * The meta slice is the same expression the response queue persists, so what recall shows and what
   * ingest stores cannot drift apart. `language` is resolved the same way too: `"default"` is a
   * renderer-internal sentinel, and `#recall:language#` must render the real language code.
   */
  const reservedResponse = useMemo(
    () => ({
      surveyId: localSurvey.id,
      language: selectedLanguage === "default" ? (getDefaultLanguageCode(survey) ?? null) : selectedLanguage,
      data: responseData,
      variables: currentVariables,
      ttc,
      meta: { ...getWebSurveyMeta(), action },
    }),
    [localSurvey.id, selectedLanguage, survey, responseData, currentVariables, ttc, getWebSurveyMeta, action]
  );
  const reservedValues = useMemo(
    () => projectClientReservedValues(readableReservedEntries, reservedResponse),
    [readableReservedEntries, reservedResponse]
  );

  /**
   * Recall's lookup map. The reserved side is already shadow-filtered, so a declared field owns its
   * name whether or not it has a value; the merge order is what still protects a stored `""` or `0`.
   *
   * Ingested defaults go underneath both, because they are the answer of last resort: a field the
   * respondent supplied nothing usable for falls back to what the survey declared. They are kept out
   * of `responseData` on purpose — that record is what the queue submits, and ingest does not write
   * defaults (see `projectIngestedDefaults`).
   */
  const recallValues = useMemo(
    () => buildEmbeddedLookup(localSurvey, reservedValues, responseData),
    [localSurvey, reservedValues, responseData]
  );

  /**
   * Recall's lookup map for endings only: `recallValues` plus the acknowledged response ID
   * (ENG-6864). Blocks, the welcome card and logic keep `recallValues`, because the ID can arrive
   * after the next block renders. Until it arrives there is no `responseId` key, so the ending copy
   * and redirect URL use the author's fallback rather than waiting.
   */
  const endingRecallValues = useMemo(
    () =>
      buildEmbeddedLookup(
        localSurvey,
        projectEndingReservedValues(readableReservedEntries, reservedResponse, acknowledgedResponseId),
        responseData
      ),
    [localSurvey, readableReservedEntries, reservedResponse, acknowledgedResponseId, responseData]
  );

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
  }, [offlinePersistEnabled, isOnline, isSurveyFinished, isResponseSendingFinished]);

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
        questionRequiredByMap.current[currentBlock.elements[0].id] = requiredQuestionIds;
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
        ttc: { ...ttc, ...responsettc },
        currentVariables: calculatedVariables,
        history: newHistory,
        notShownSteps: nextNotShownSteps,
        lowQualitySent: lowQualityFlagRef.current.sent,
        preselections: preselectionRef.current,
        selectedLanguage,
        webSurveyMeta: getWebSurveyMeta(),
        surveyStateSnapshot: {
          responseId: surveyState?.responseId ?? null,
          displayId: surveyState?.displayId ?? null,
          surveyId: survey.id,
          singleUseId: surveyState?.singleUseId ?? null,
          userId: surveyState?.userId ?? null,
          contactId: surveyState?.contactId ?? null,
          responseAcc: surveyState?.responseAcc ?? { finished: false, data: {}, ttc: {}, variables: {} },
        },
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

  // The close button row an error card shows outside link surveys.
  const renderErrorCloseRow = (): JSX.Element | null =>
    localSurvey.type !== "link" ? (
      <div className="bg-survey-bg relative w-full">
        <div className={cn("flex w-full items-center justify-end", SURVEY_CLOSE_BUTTON_ROW_CLASS_NAME)}>
          <SurveyCloseButton
            onClose={onClose}
            hoverColor={getHoverColor(styling)}
            borderRadius={styling.roundness ?? 8}
          />
        </div>
      </div>
    ) : null;

  // The card a response error replaces the page with, or undefined for an error type with none.
  const renderErrorCard = (): JSX.Element | undefined => {
    switch (errorType) {
      case TResponseErrorCodesEnum.ResponseSendingError:
        return (
          <>
            {renderErrorCloseRow()}
            <ResponseErrorComponent
              responseData={responseQueue?.getUnsentData() ?? responseData}
              questions={questions}
              onRetry={retryResponse}
              isRetrying={isRetrying}
            />
          </>
        );
      case TResponseErrorCodesEnum.RecaptchaError:
      case TResponseErrorCodesEnum.InvalidDeviceError:
      case TResponseErrorCodesEnum.ResponseAlreadyCompleted:
      case TResponseErrorCodesEnum.ResponseSendingErrorPermanent:
        return (
          <>
            {renderErrorCloseRow()}
            <ErrorComponent errorType={errorType} />
          </>
        );
    }
    return undefined;
  };

  const dayFirstLocale = getI18nLanguage(selectedLanguage, localSurvey.languages);

  // The welcome card, the ending card or the block a card shows.
  const renderCardBody = (blockIdx: number, offset: number) => {
    if (blockIdx === -1) {
      return (
        <WelcomeCard
          key="start"
          headline={localSurvey.welcomeCard.headline}
          subheader={localSurvey.welcomeCard.subheader}
          fileUrl={localSurvey.welcomeCard.fileUrl}
          videoUrl={localSurvey.welcomeCard.videoUrl}
          buttonLabel={localSurvey.welcomeCard.buttonLabel}
          onSubmit={(data, ttc) => onSubmit("start", data, ttc)}
          survey={localSurvey}
          languageCode={selectedLanguage}
          responseCount={responseCount}
          autoFocusEnabled={autoFocusEnabled || hasUserNavigatedRef.current}
          isCurrent={offset === 0}
          responseData={recallValues}
          variablesData={currentVariables}
          isPreviewMode={isPreviewMode}
          fullSizeCards={fullSizeCards}
          isCardless={isCardless}
        />
      );
    } else if (blockIdx >= localSurvey.blocks.length) {
      const endingCard = localSurvey.endings.find((ending) => {
        return ending.id === blockId;
      });
      if (endingCard) {
        return (
          <EndingCard
            survey={localSurvey}
            endingCard={endingCard}
            isRedirectDisabled={isRedirectDisabled}
            autoFocusEnabled={autoFocusEnabled || hasUserNavigatedRef.current}
            isCurrent={offset === 0}
            languageCode={selectedLanguage}
            isResponseSendingFinished={isResponseSendingFinished}
            responseData={endingRecallValues}
            variablesData={currentVariables}
            onOpenExternalURL={onOpenExternalURL}
            isPreviewMode={isPreviewMode}
            fullSizeCards={fullSizeCards}
            isCardless={isCardless}
            isOfflineWithPending={offlinePersistEnabled && !isOnline && isSurveyFinished}
          />
        );
      }
    } else {
      const block = localSurvey.blocks[blockIdx];
      // Re-evaluated on every render, so a question appears or hides as the answers above it change,
      // and its options are filtered live (ENG-6937).
      const pageVisibility = getPageVisibility({
        survey: localSurvey,
        blockId: block?.id ?? "",
        responseData,
        variables: currentVariables,
        selectedLanguage,
        reservedFieldValues: reservedValues,
      });
      const { visibleElementIds, optionsNotShown } = pageVisibility;
      // The page shows its answers as rewritten (options no longer offered dropped, piped Other text
      // brought up to date); recall on the page reads the same answers, so it never shows the stale one.
      const pageAnswers = getPageAnswers(responseData, pageVisibility);
      const pageRecallValues =
        pageAnswers === responseData
          ? recallValues
          : buildEmbeddedLookup(localSurvey, reservedValues, pageAnswers);
      return (
        Boolean(block) && (
          <BlockConditional
            surveyLanguages={localSurvey.languages}
            key={block.id}
            surveyId={localSurvey.id}
            block={{
              ...block,
              elements: block.elements.map((element) => {
                const shown = withOptionsShown(
                  parseRecallInformation(
                    element,
                    selectedLanguage,
                    pageRecallValues,
                    currentVariables,
                    dayFirstLocale
                  ),
                  optionsNotShown[element.id]
                );
                // ENG-7427: "Other" shows the text typed into an earlier question's "Other", ready to pick.
                // The text is checked against every option, hidden ones included, so it never stands in
                // for an authored option.
                if (!("choices" in shown)) return shown;
                return withPipedOtherOption(
                  shown,
                  getPipedOtherText(localSurvey.blocks, element, pageVisibility.data, selectedLanguage)
                );
              }),
            }}
            value={pageAnswers}
            onChange={onChange}
            onSubmit={(data, ttc) => onSubmit(block.id, data, ttc)}
            onBack={() => onBack(block.id)}
            ttc={ttc}
            setTtc={setTtc}
            onFileUpload={onFileUpload}
            isFirstBlock={
              block.id === localSurvey.blocks[0]?.id || (history.length === 0 && block.id === entryBlockId)
            }
            visibleElementIds={visibleElementIds}
            // A continued response ignores the link's prefill: the replay decides (ADR 0090).
            skipPrefilled={skipPrefilled && !isNavigatingBackRef.current && !continuedResponse}
            prefilledResponseData={offset === 0 && !continuedResponse ? prefillResponseData : undefined}
            isLastBlock={block.id === localSurvey.blocks[localSurvey.blocks.length - 1].id}
            languageCode={selectedLanguage}
            autoFocusEnabled={autoFocusEnabled}
            shouldFocusOnMount={offset === 0 && (autoFocusEnabled || hasUserNavigatedRef.current)}
            isBackButtonHidden={localSurvey.isBackButtonHidden}
            isAutoProgressingEnabled={localSurvey.isAutoProgressingEnabled}
            onOpenExternalURL={onOpenExternalURL}
            dir={dir}
            fullSizeCards={fullSizeCards}
            isCardless={isCardless}
            signatureDrafts={signatureDrafts}
          />
        )
      );
    }
  };

  // The progress bar, language switch and close button above a card's content.
  const renderCardTopBar = (
    isLanguageSwitchVisible: boolean | null,
    isCloseButtonVisible: boolean,
    isCloseButtonBesideContent: boolean
  ): JSX.Element | null => {
    if (!((!isCardless && showProgressBar) || isLanguageSwitchVisible || isCloseButtonVisible)) return null;
    return (
      <div className="flex w-full flex-col items-end">
        {!isCardless && showProgressBar ? <ProgressBar survey={localSurvey} blockId={blockId} /> : null}

        {isCloseButtonVisible || isLanguageSwitchVisible ? (
          <div
            className={cn(
              isCloseButtonBesideContent ? "absolute end-0 w-fit" : "relative w-full",
              // Below the progress bar (h-2) when there is one.
              isCloseButtonBesideContent && !isCardless && showProgressBar && "top-2",
              isCloseButtonBesideContent && (isCardless || !showProgressBar) && "top-0"
            )}>
            <div
              className={cn(
                "flex w-full items-center justify-end",
                isCloseButtonVisible ? SURVEY_CLOSE_BUTTON_ROW_CLASS_NAME : "h-8"
              )}>
              {isLanguageSwitchVisible && (
                <LanguageSwitch
                  survey={localSurvey}
                  surveyLanguages={localSurvey.languages}
                  selectedLanguageCode={selectedLanguage}
                  setSelectedLanguageCode={setSelectedLanguage}
                  hoverColor={getHoverColor(styling)}
                  borderRadius={styling.roundness ?? 8}
                  setDir={setDir}
                  dir={dir}
                />
              )}
              {isLanguageSwitchVisible && isCloseButtonVisible && (
                <div aria-hidden="true" className="z-1001 h-5 w-px bg-slate-200" />
              )}

              {isCloseButtonVisible && (
                <SurveyCloseButton
                  onClose={onClose}
                  hoverColor={getHoverColor(styling)}
                  borderRadius={styling.roundness ?? 8}
                />
              )}
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  const getCardContent = (blockIdx: number, offset: number): JSX.Element | undefined => {
    if (showError) {
      const errorCard = renderErrorCard();
      if (errorCard) return errorCard;
    }

    const isLanguageSwitchVisible = getShowLanguageSwitch(offset);
    const isCloseButtonVisible = getShowSurveyCloseButton(offset);
    // The close button floats in the corner beside the question instead of taking a row of its own.
    // It keeps the row when the language switch shares it (the switch's width follows the language
    // name) and when the card opens with media it would cover.
    const isCloseButtonBesideContent =
      isCloseButtonVisible && !isLanguageSwitchVisible && !getCardStartsWithMedia(localSurvey, blockId);

    return (
      <AutoCloseWrapper
        survey={localSurvey}
        onClose={onClose}
        questionIdx={blockIdx} // Now tracks block index, not question index
        hasInteracted={hasInteracted}
        setHasInteracted={setHasInteracted}>
        <div
          // No background of its own: the card wrapper around it (the `card` styling hook) already
          // paints bg-survey-bg, and a second fill here would cover a background set on that hook.
          className={cn(
            "no-scrollbar flex w-full flex-col justify-between transition-opacity duration-1000 ease-in-out",
            isCardless ? "" : "h-full overflow-hidden",
            offset === 0 || cardArrangement === "simple" || isCardless ? "opacity-100" : "opacity-0"
          )}>
          <div className={cn("relative")}>
            {renderCardTopBar(isLanguageSwitchVisible, isCloseButtonVisible, isCloseButtonBesideContent)}
            {offset === 0 && !isCardless && cardLogo?.url ? <CardLogo logo={cardLogo} /> : null}
            <div
              ref={contentRef}
              className={cn(
                loadingElement ? "animate-pulse opacity-60" : "",
                fullSizeCards ? "" : "my-auto",
                isCloseButtonBesideContent && SURVEY_CLOSE_BUTTON_HEADLINE_CLEARANCE_CLASS_NAME,
                isCloseButtonBesideContent && SURVEY_CLOSE_BUTTON_SCROLL_FADE_CLASS_NAME
              )}>
              {renderCardBody(blockIdx, offset)}
            </div>

            <div
              className={cn(
                "flex flex-col justify-center gap-2",
                isCloseButtonVisible || isLanguageSwitchVisible ? "p-2" : "p-3"
              )}>
              {isBrandingEnabled ? <FormbricksBranding /> : null}
              {isSpamProtectionEnabled ? <RecaptchaBranding /> : null}
            </div>
          </div>
        </div>
      </AutoCloseWrapper>
    );
  };

  // Survey instructions, available on every page. They live on the welcome card, which the
  // respondent leaves after one click and can never get back to — so the text that explains what the
  // survey is for was gone for the rest of it (the second half of the 2.4.2 VPAT finding).
  //
  // Rendered once here rather than inside getCardContent, which runs per card and would emit a
  // duplicate id for every peeking card in the stacked layout. Visually hidden: the card designs
  // have no room for a persistent block, and a sighted respondent has already read it on the
  // welcome card. SurveyContainer points the form's aria-describedby at this id, so a screen reader
  // announces it on entry to each page.
  const instructions = hasSurveyInstructions(localSurvey) ? (
    <div id={SURVEY_INSTRUCTIONS_ID} className="sr-only">
      <Subheader
        subheader={replaceRecallInfo(
          getLocalizedValue(localSurvey.welcomeCard.subheader, selectedLanguage),
          // The same lookup the visible welcome card recalls from, so a reserved token like
          // `#recall:url#` resolves here too instead of staying literal.
          recallValues,
          currentVariables,
          selectedLanguage,
          "rich",
          dayFirstLocale
        )}
      />
    </div>
  ) : null;

  const stackedCardsContainer = (
    <StackedCardsContainer
      cardArrangement={cardArrangement}
      currentBlockId={blockId}
      getCardContent={getCardContent}
      survey={localSurvey}
      styling={styling}
      setBlockId={setBlockId}
      shouldResetBlockId={shouldResetQuestionId}
      fullSizeCards={fullSizeCards}
      placement={placement}
      hasError={showError}
    />
  );

  if (isCardless) {
    return (
      <CardlessSurveyLayout
        survey={localSurvey}
        blockId={blockId}
        styling={styling}
        showProgressBar={showProgressBar}
        isPreviewMode={isPreviewMode}
        showCardlessPreviewLogoSlot={showCardlessPreviewLogoSlot}
        linkSurveyCardMaxWidth={linkSurveyCardMaxWidth}>
        <>
          {instructions}
          {stackedCardsContainer}
        </>
      </CardlessSurveyLayout>
    );
  }

  return (
    <>
      {instructions}
      {stackedCardsContainer}
    </>
  );
}
