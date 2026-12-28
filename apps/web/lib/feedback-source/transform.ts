import "server-only";
import type { TEmbeddedFieldsSurvey } from "@formbricks/types/embedded-data-resolver";
import { TFeedbackSourceFormbricksMapping } from "@formbricks/types/feedback-source";
import { getResponseChoiceIds } from "@formbricks/types/response-provenance";
import { TResponse, TResponseData, TResponseDataValue } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import { getFormFieldAnswer } from "@formbricks/types/surveys/form-fields";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getLanguageCode } from "@/lib/i18n/utils";
import { findFormFieldByPath, getFormFieldLabel } from "@/lib/response/form-fields";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import type { FeedbackRecordCreateParams } from "@/modules/hub";
import {
  expandMatrixToRecords,
  expandMultiChoiceToRecords,
  expandRankingToRecords,
  getChoiceAnswerOrigin,
  normalizeElementValue,
} from "./choice-records";
import { BaseRecordFields, convertValueToHubFields, getHeadlineFromElement } from "./record-fields";
import { type TRecordMetadata, buildEmbeddedDataMetadata, buildResponseMetadata } from "./response-metadata";

/**
 * The survey slice this module reads. `embeddedFields` is inlined by `withInlinedEmbeddedFields`
 * and rides along on the object every caller already loads.
 *
 * Naming it here documents the expectation; it does not enforce it. The property is optional —
 * `TEmbeddedFieldsSurvey` has to be, because the same shape serves surveys loaded through narrower
 * selects — so a caller whose select drops the join still type-checks and simply publishes no
 * Embedded Data. All three call sites carry it today.
 */
export type TFeedbackRecordSurvey = Pick<TSurvey, "id" | "name" | "type" | "blocks" | "languages"> &
  TEmbeddedFieldsSurvey;

const toIsoTimestamp = (value: unknown): string | null => {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }

  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  return null;
};

const getCollectedAt = (response: TResponse): string => {
  return toIsoTimestamp(response.createdAt) ?? toIsoTimestamp(response.updatedAt) ?? new Date().toISOString();
};

function extractResponseValue(responseData: TResponseData, elementId: string): TResponseDataValue {
  if (!responseData || typeof responseData !== "object") return undefined;
  return responseData[elementId];
}

/**
 * The response's language as a real language code. Responses in the survey's default language are
 * stored as "default"; the Hub only translates a record that names its source language, so that
 * placeholder is resolved to the survey's default language code. A survey with no default language
 * has nothing to resolve it to, and the field is left out.
 */
const resolveRecordLanguage = (
  responseLanguage: string | null | undefined,
  surveyLanguages: TSurvey["languages"] | undefined
): string | undefined => {
  if (!responseLanguage) return undefined;
  if (responseLanguage !== "default") return responseLanguage;
  return surveyLanguages?.find((surveyLanguage) => surveyLanguage.default)?.language.code;
};

const buildBaseFields = (
  response: TResponse,
  survey: Pick<TSurvey, "id" | "name" | "type" | "languages"> & TEmbeddedFieldsSurvey,
  tenantId: string
): BaseRecordFields => {
  const language = resolveRecordLanguage(response.language, survey.languages);
  // Both built once per response and shared by every record of the submission (ENG-1554, ENG-3290).
  const embeddedData = buildEmbeddedDataMetadata(response, survey);
  const metadata: TRecordMetadata = {
    ...buildResponseMetadata(response, survey),
    // Omitted rather than sent as {} for the same reason the whole object is, below.
    ...(Object.keys(embeddedData).length > 0 ? { embedded_data: embeddedData } : {}),
  };

  return {
    collected_at: getCollectedAt(response),
    source_type: "formbricks_survey",
    submission_id: response.id,
    tenant_id: tenantId,
    source_id: survey.id,
    source_name: survey.name,
    ...(language ? { language } : {}),
    ...(response.contact?.userId ? { user_id: response.contact.userId } : {}),
    // Omitted rather than sent as {}: Hub stores metadata nullable and compares it byte-wise, so an
    // empty object on a record that has none would count as a change and fire a pointless
    // feedback_record.updated webhook.
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
  };
};

const buildElementRecord = (
  element: TSurveyElement,
  mapping: TFeedbackSourceFormbricksMapping,
  value: TResponseDataValue,
  baseFields: BaseRecordFields,
  lookupLanguage: string,
  collectedIds?: (string | null)[]
): FeedbackRecordCreateParams => {
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty custom label falls back to the headline
  const fieldLabel = mapping.customFieldLabel || getHeadlineFromElement(element);

  const collectedId = collectedIds?.[0];
  const normalized = normalizeElementValue(element, value, lookupLanguage, collectedId);
  const valueFields = convertValueToHubFields(normalized.value, mapping.hubFieldType);
  const metadata: TRecordMetadata = { ...baseFields.metadata, question_type: element.type };
  if (element.type === TSurveyElementTypeEnum.OpenText) metadata.answer_origin = "open_text";
  else if (
    element.type === TSurveyElementTypeEnum.MultipleChoiceSingle ||
    element.type === TSurveyElementTypeEnum.MultipleChoiceMulti
  )
    metadata.answer_origin = getChoiceAnswerOrigin(collectedId);
  else metadata.answer_origin = "unknown";

  return {
    ...baseFields,
    field_id: mapping.elementId,
    field_type: mapping.hubFieldType,
    field_label: fieldLabel,
    metadata,
    ...valueFields,
    ...(normalized.valueId ? { value_id: normalized.valueId } : {}),
  };
};

/**
 * One form field as its own text record, grouped under its question like a matrix row. Null when the mapping
 * names no form field of the survey, or the respondent left the field empty.
 */
const buildFormFieldRecord = (
  elements: TSurveyElement[],
  mapping: TFeedbackSourceFormbricksMapping,
  responseData: TResponseData,
  baseFields: BaseRecordFields
): FeedbackRecordCreateParams | null => {
  const found = findFormFieldByPath(elements, mapping.elementId);
  if (!found) return null;
  const { element, field } = found;
  const value = getFormFieldAnswer(responseData[element.id], field.id);
  if (value === undefined) return null;

  return {
    ...baseFields,
    field_id: mapping.elementId,
    field_type: mapping.hubFieldType,
    // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty custom label falls back to the field's label
    field_label: mapping.customFieldLabel || getFormFieldLabel(field),
    field_group_id: element.id,
    field_group_label: getHeadlineFromElement(element),
    metadata: { ...baseFields.metadata, question_type: element.type, answer_origin: "open_text" },
    ...convertValueToHubFields(value, mapping.hubFieldType),
  };
};

/**
 * Transform a Formbricks survey response into FeedbackRecord payloads.
 * Called from the pipeline handler when a response is created/finished.
 *
 * Matrix, ranking, and multi-select questions expand into one record per row/item/option,
 * sharing a field_group_id so Hub analytics can aggregate across them.
 */
export function transformResponseToFeedbackRecords(
  response: TResponse,
  survey: TFeedbackRecordSurvey,
  mappings: TFeedbackSourceFormbricksMapping[],
  tenantId: string
): FeedbackRecordCreateParams[] {
  const responseData = response.data;
  if (!responseData) return [];

  const surveyMappings = mappings.filter((m) => m.surveyId === survey.id);
  const elements = getElementsFromBlocks(survey.blocks);
  const elementMap = new Map(elements.map((el) => [el.id, el]));
  const baseFields = buildBaseFields(response, survey, tenantId);
  // Responses in the survey's default language may carry its concrete code (e.g. "en-US")
  // while choice labels store that language under the "default" key — resolve the code to
  // the label key so choice matching for value_id (ENG-1673) works.
  const lookupLanguage = getLanguageCode(survey.languages ?? [], response.language ?? null);
  const feedbackRecords: FeedbackRecordCreateParams[] = [];

  for (const mapping of surveyMappings) {
    const formFieldRecord = buildFormFieldRecord(elements, mapping, responseData, baseFields);
    if (formFieldRecord) {
      feedbackRecords.push(formFieldRecord);
      continue;
    }

    const value = extractResponseValue(responseData, mapping.elementId);
    if (value === undefined || value === null || value === "") continue;

    const element = elementMap.get(mapping.elementId);

    // ENG-2064: a mapping whose element is gone from the survey must not publish. Every branch below
    // tolerates `element === undefined` — the type checks are optional-chained and the generic path
    // falls through to `getHeadlineFromElement(undefined)` — so without this the row published a
    // record labelled "Untitled" against a question that no longer exists, and
    // `importHistoricalResponses` replayed every historical response through the same loop.
    //
    // This is also what makes reconciliation's hold-back honest: `resolveDeletions` keeps orphaned
    // rows when removing them would leave a survey with none, on the stated grounds that they are
    // inert. They were not inert until this guard existed.
    // A form is only ever sent field by field, so a mapping that names the whole form is inert as well.
    if (!element || element.type === TSurveyElementTypeEnum.FormFields) continue;
    const collectedIds = getResponseChoiceIds(response.meta?.choiceIds, element.id, value);

    if (element.type === TSurveyElementTypeEnum.Matrix) {
      feedbackRecords.push(...expandMatrixToRecords(element, mapping, value, baseFields, lookupLanguage));
      continue;
    }

    if (element.type === TSurveyElementTypeEnum.Ranking) {
      feedbackRecords.push(
        ...expandRankingToRecords(element, mapping, value, baseFields, lookupLanguage, collectedIds)
      );
      continue;
    }

    // Multi-select splits into one record per selected option so each keeps its own stable
    // value_id (ENG-1702). A single string answer falls through to the generic path below.
    if (element.type === TSurveyElementTypeEnum.MultipleChoiceMulti && Array.isArray(value)) {
      feedbackRecords.push(
        ...expandMultiChoiceToRecords(element, mapping, value, baseFields, lookupLanguage, collectedIds)
      );
      continue;
    }

    feedbackRecords.push(
      buildElementRecord(element, mapping, value, baseFields, lookupLanguage, collectedIds)
    );
  }

  return feedbackRecords;
}
