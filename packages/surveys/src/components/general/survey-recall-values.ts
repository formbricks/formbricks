import { useMemo } from "preact/hooks";
import {
  RESERVED_FIELD_CATALOG,
  buildEmbeddedLookup,
  dropShadowedReservedEntries,
  getSurveyEmbeddedFields,
  listShadowingNames,
  projectClientReservedValues,
  projectEndingReservedValues,
} from "@formbricks/types/embedded-data-resolver";
import { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import type { TResponseData, TResponseTtc } from "@formbricks/types/responses";
import { getDefaultLanguageCode } from "@/lib/utils";
import type { useSurveyInteractionState } from "./survey-interaction-state";
import type { useSurveyQuestionConfiguration } from "./survey-question-configuration";
import type { useSurveyResponseAcknowledgement } from "./survey-response-acknowledgement";
import type { useSurveyResponseActions } from "./survey-response-actions";
import type { useSurveyStartState } from "./survey-start-state";

type TUseSurveyRecallValuesInputs = Readonly<{
  readonly survey: SurveyContainerProps["survey"];
  readonly action: SurveyContainerProps["action"];
  readonly localSurvey: TJsWorkspaceStateSurvey;
  readonly currentVariables: ReturnType<typeof useSurveyStartState>["currentVariables"];
  readonly questions: ReturnType<typeof useSurveyQuestionConfiguration>["questions"];
  readonly selectedLanguage: ReturnType<typeof useSurveyInteractionState>["selectedLanguage"];
  readonly responseData: TResponseData;
  readonly ttc: TResponseTtc;
  readonly getWebSurveyMeta: ReturnType<typeof useSurveyResponseActions>["getWebSurveyMeta"];
  readonly acknowledgedResponseId: ReturnType<
    typeof useSurveyResponseAcknowledgement
  >["acknowledgedResponseId"];
}>;

export function useSurveyRecallValues(inputs: TUseSurveyRecallValuesInputs) {
  const {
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
  } = inputs;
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
  return { reservedValues, recallValues, endingRecallValues };
}
