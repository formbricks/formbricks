import { useCallback, useRef, useState } from "preact/hooks";
import { getContinuedLanguage } from "@formbricks/i18n-utils/survey-language-match";
import { applyIngestContract } from "@formbricks/types/embedded-data-ingest";
import {
  RESERVED_FIELD_CATALOG,
  dropShadowedReservedEntries,
  getIngestedEmbeddedFields,
  getSurveyEmbeddedFields,
  listShadowingNames,
  projectClientReservedValues,
} from "@formbricks/types/embedded-data-resolver";
import { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import type { TResponseData, TResponseVariables } from "@formbricks/types/responses";
import {
  type TWebSurveyMeta,
  createWebSurveyMetaSnapshot,
  readExplicitCountry,
  readExplicitLocation,
} from "@/lib/browser-context";
import { continueResponse } from "@/lib/continue-response";
import { INGEST_DROP_MESSAGES, logIngestResult } from "@/lib/ingest-logging";
import {
  type ProgressOwner,
  type SerializedSurveyState,
  patchSurveyProgressSnapshot,
} from "@/lib/offline-storage";
import { startSurvey } from "@/lib/start-survey";
import { type SurveyState } from "@/lib/survey-state";
import { findBlockByElementId, getDefaultLanguageCode, getElementsFromSurveyBlocks } from "@/lib/utils";
import { seedComputedVariables } from "./survey-state-helpers";

type TUseSurveyStartStateInputs = Readonly<{
  readonly appUrl: SurveyContainerProps["appUrl"];
  readonly surveyState: SurveyState | null;
  readonly isPreviewMode: Exclude<SurveyContainerProps["isPreviewMode"], undefined>;
  readonly survey: SurveyContainerProps["survey"];
  readonly languageCode: SurveyContainerProps["languageCode"];
  readonly startAtQuestionId: SurveyContainerProps["startAtQuestionId"];
  readonly hiddenFieldsRecord: SurveyContainerProps["hiddenFieldsRecord"];
  readonly previewPageUrl: SurveyContainerProps["previewPageUrl"];
  readonly action: SurveyContainerProps["action"];
  readonly visit: SurveyContainerProps["visit"];
  readonly continuedResponse: SurveyContainerProps["continuedResponse"];
  /** A new click's answers, which replace the continued response's (ADR 0124). */
  readonly replacingAnswers: SurveyContainerProps["prefillResponseData"];
  readonly isWebEnvironment: Exclude<SurveyContainerProps["isWebEnvironment"], undefined>;
  readonly offlineSupport: Exclude<SurveyContainerProps["offlineSupport"], undefined>;
  readonly workspaceId: string | undefined;
}>;

export function useSurveyStartState(inputs: TUseSurveyStartStateInputs) {
  const {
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
    continuedResponse,
    replacingAnswers,
    isWebEnvironment,
    offlineSupport,
    workspaceId,
  } = inputs;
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
      ? getContinuedLanguage(survey.languages, continuedResponse.language, languageCode)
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
              linkAnswers: replacingAnswers,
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
    async (snapshotPatch: Partial<SerializedSurveyState>, owner?: ProgressOwner) => {
      if (!offlinePersistEnabled || !surveyState) return;
      await patchSurveyProgressSnapshot(survey.id, surveyState, snapshotPatch, owner);
    },
    [offlinePersistEnabled, survey.id, surveyState]
  );
  return {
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
  };
}
