import "server-only";
import { TFeedbackSourceFormbricksMapping } from "@formbricks/types/feedback-source";
import { TResponseDataValue } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import type {
  TSurveyElement,
  TSurveyElementChoice,
  TSurveyMatrixElement,
  TSurveyMatrixElementChoice,
  TSurveyMultipleChoiceElement,
  TSurveyRankingElement,
} from "@formbricks/types/surveys/elements";
import type { FeedbackRecordCreateParams } from "@/modules/hub";
import {
  BaseRecordFields,
  convertValueToHubFields,
  findChoiceByLabel,
  getChoiceLabel,
  getHeadlineFromElement,
} from "./record-fields";

export const getChoiceAnswerOrigin = (collectedId?: string | null): "unknown" | "write_in" | "choice" => {
  if (!collectedId) return "unknown";
  return collectedId === "other" ? "write_in" : "choice";
};

/** Unknown carried slots need separate upsert keys, without claiming a real option identity. */
const reserveUnknownSlot = (index: number, used: Set<string>): string => {
  let candidate = `unknown_${index}`;
  while (used.has(candidate)) {
    index += 1;
    candidate = `unknown_${index}`;
  }
  used.add(candidate);
  return candidate;
};

interface NormalizedChoiceValue {
  value: TResponseDataValue;
  /**
   * Collected identity takes precedence over today's labels. Historical label matching supplies
   * a chart grouping id when possible, without establishing input provenance. Multi-select
   * answers split upstream, so each selected option keeps its own identity.
   */
  valueId?: string;
}

/**
 * Normalize a single choice answer for storage.
 *
 * - value_text = the choice's DEFAULT-language label (canonical) for a selection that matched a
 *   known choice, so the same option reads and groups consistently regardless of the response
 *   language. Unmatched values ("other" free text, edited labels) are stored as submitted.
 * - value_id   = collected id when available, otherwise the historical label-matched grouping id.
 *
 * Multi-select answers are split into one record per option before they reach here
 * (expandMultiChoiceToRecords), so this helper only ever sees a single value.
 */
const normalizeChoiceValue = (
  choices: { id: string; label: TSurveyElementChoice["label"] }[] | undefined,
  value: TResponseDataValue,
  language: string,
  collectedId?: string | null
): NormalizedChoiceValue => {
  if (collectedId === null) return { value };
  if (collectedId) {
    const choice = choices?.find((candidate) => candidate.id === collectedId);
    return {
      value: collectedId !== "other" && choice ? getChoiceLabel(choice, "default") : value,
      valueId: collectedId,
    };
  }
  if (!choices?.length) return { value };

  if (typeof value === "string") {
    const choice = findChoiceByLabel(choices, value, language);
    // Canonicalize to the default-language label; value_id is the stable grouping key.
    return choice ? { value: getChoiceLabel(choice, "default"), valueId: choice.id } : { value };
  }

  return { value };
};

export const expandMatrixToRecords = (
  element: TSurveyMatrixElement,
  mapping: TFeedbackSourceFormbricksMapping,
  value: TResponseDataValue,
  baseFields: BaseRecordFields,
  lookupLanguage: string
): FeedbackRecordCreateParams[] => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];

  // Guard against malformed/legacy blocks where rows is absent (same class as ENG-1939): the
  // schema requires it, but stored survey.blocks JSON is not re-validated here. columns flows
  // through normalizeChoiceValue below, which already tolerates an absent array.
  const rows = element.rows ?? [];
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty custom label falls back to the headline
  const groupLabel = mapping.customFieldLabel || getHeadlineFromElement(element);
  const records: FeedbackRecordCreateParams[] = [];

  for (const [rowLabel, columnLabel] of Object.entries(value)) {
    if (columnLabel === undefined || columnLabel === null || columnLabel === "") continue;

    const row = findChoiceByLabel<TSurveyMatrixElementChoice>(rows, rowLabel, lookupLanguage);
    if (!row) continue;

    // Column labels are localized like the row labels — store the label as submitted and
    // attach the column id as stable cross-language identity (ENG-1673).
    const matchedColumn = normalizeChoiceValue(element.columns, columnLabel, lookupLanguage);
    const valueFields = convertValueToHubFields(matchedColumn.value, mapping.hubFieldType);

    records.push({
      ...baseFields,
      field_id: `${element.id}__${row.id}`,
      field_type: mapping.hubFieldType,
      field_label: getChoiceLabel(row, "default"),
      field_group_id: element.id,
      field_group_label: groupLabel,
      // Spread the shared response context first: this property overrides the one in ...baseFields,
      // so anything not re-stated here is dropped from the record.
      metadata: { ...baseFields.metadata, question_type: "matrix" },
      ...valueFields,
      ...(matchedColumn.valueId ? { value_id: matchedColumn.valueId } : {}),
    });
  }

  return records;
};

export const expandRankingToRecords = (
  element: TSurveyRankingElement,
  mapping: TFeedbackSourceFormbricksMapping,
  value: TResponseDataValue,
  baseFields: BaseRecordFields,
  lookupLanguage: string,
  collectedIds?: (string | null)[]
): FeedbackRecordCreateParams[] => {
  if (!Array.isArray(value) || value.length === 0) return [];

  // Guard against malformed/legacy blocks where choices is absent (same class as ENG-1939): the
  // schema requires it, but stored survey.blocks JSON is not re-validated here.
  const choices = element.choices ?? [];
  const otherChoice = choices.find((choice) => choice.id === "other");
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty custom label falls back to the headline
  const groupLabel = mapping.customFieldLabel || getHeadlineFromElement(element);
  const records: FeedbackRecordCreateParams[] = [];
  const usedIds = new Set(collectedIds?.filter((id): id is string => id !== null));

  value.forEach((itemLabel, index) => {
    if (typeof itemLabel !== "string" || itemLabel === "") return;

    const collectedId = collectedIds?.[index];
    const unresolved = collectedId === null;
    const matched = collectedId
      ? choices.find((choice) => choice.id === collectedId)
      : findChoiceByLabel<TSurveyElementChoice>(choices, itemLabel, lookupLanguage);
    // Collected Other keeps its text independently of current choices. The legacy unmatched-label
    // fallback retains chart behavior, but answer_origin stays unknown without collected identity.
    const isOtherText = collectedId
      ? collectedId === "other"
      : otherChoice !== undefined && (!matched || matched.id === "other");
    const choice = isOtherText ? otherChoice : matched;
    const choiceId = unresolved ? reserveUnknownSlot(index, usedIds) : (collectedId ?? choice?.id);
    if (!choiceId) return;
    const fallbackLabel = choiceId === "other" ? "Other" : itemLabel;
    const resolvedLabel = choice ? getChoiceLabel(choice, "default") : fallbackLabel;

    records.push({
      ...baseFields,
      field_id: `${element.id}__${choiceId}`,
      field_type: "number",
      field_label: unresolved ? itemLabel : resolvedLabel,
      field_group_id: element.id,
      field_group_label: groupLabel,
      metadata: {
        ...baseFields.metadata,
        question_type: "ranking",
        answer_origin: getChoiceAnswerOrigin(collectedId),
        total_items: value.length,
        ...(isOtherText && { other_text: itemLabel }),
      },
      value_number: index + 1,
    });
  });

  return records;
};

/**
 * Split a multi-select answer into one record per selected option (ENG-1702, building on the
 * ENG-1673 stable-identity work). A single value_id column cannot hold multiple option ids, so —
 * like matrix and ranking — the answer expands into one record per selection, each carrying its
 * own value_id. Every record shares field_group_id (the element id) so analytics can aggregate
 * across the set, and inherits submission_id via baseFields to stay tied to the respondent.
 *
 * value_text = the choice's DEFAULT-language label (canonical) for matched selections; unmatched
 * entries keep the submitted text. Collected ids survive renames/deletions. Without collected
 * identity, the historical unmatched-label fallback may group under "other" for charts, while
 * input provenance remains unknown. Empty selections produce no records.
 */
export const expandMultiChoiceToRecords = (
  element: TSurveyMultipleChoiceElement,
  mapping: TFeedbackSourceFormbricksMapping,
  value: TResponseDataValue,
  baseFields: BaseRecordFields,
  lookupLanguage: string,
  collectedIds?: (string | null)[]
): FeedbackRecordCreateParams[] => {
  if (!Array.isArray(value) || value.length === 0) return [];

  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty custom label falls back to the headline
  const fieldLabel = mapping.customFieldLabel || getHeadlineFromElement(element);
  const choices = element.choices ?? [];
  const hasOtherOption =
    element.otherOptionPlaceholder !== undefined || choices.some((choice) => choice.id === "other");
  const records: FeedbackRecordCreateParams[] = [];
  const usedIds = new Set(collectedIds?.filter((id): id is string => id !== null));

  value.forEach((entry, index) => {
    if (typeof entry !== "string" || entry === "") return;

    const collectedId = collectedIds?.[index];
    const unresolved = collectedId === null;
    const normalized = normalizeChoiceValue(choices, entry, lookupLanguage, collectedId);
    // Prefer collected identity; current label matching and the Other chart bucket are legacy
    // fallbacks only. Neither fallback establishes respondent-authored text.
    const fallbackId = !unresolved && hasOtherOption ? "other" : undefined;
    const valueId = normalized.valueId ?? fallbackId;
    const slot = unresolved ? reserveUnknownSlot(index, usedIds) : (valueId ?? entry);
    const valueFields = convertValueToHubFields(normalized.value, mapping.hubFieldType);

    records.push({
      ...baseFields,
      field_id: `${element.id}__${slot}`,
      field_type: mapping.hubFieldType,
      field_label: fieldLabel,
      field_group_id: element.id,
      field_group_label: fieldLabel,
      metadata: {
        ...baseFields.metadata,
        question_type: "multipleChoiceMulti",
        answer_origin: getChoiceAnswerOrigin(collectedId),
      },
      ...valueFields,
      ...(valueId ? { value_id: valueId } : {}),
    });
  });

  return records;
};

/**
 * Normalize an element's answer for storage. Choice elements canonicalize labels and resolve
 * value_id via normalizeChoiceValue; every other element type stores the value as submitted.
 *
 * Collected identity distinguishes write-ins even when they equal a canned label. The historical
 * label fallback keeps existing chart grouping, but cannot establish respondent-input provenance.
 * Only the separately recorded choice id can establish a write-in for classification.
 */
export const normalizeElementValue = (
  element: TSurveyElement | undefined,
  value: TResponseDataValue,
  lookupLanguage: string,
  collectedId?: string | null
): NormalizedChoiceValue => {
  const isChoiceElement =
    element &&
    (element.type === TSurveyElementTypeEnum.MultipleChoiceSingle ||
      element.type === TSurveyElementTypeEnum.MultipleChoiceMulti);
  if (!isChoiceElement) return { value };

  // Elements come from stored survey.blocks JSON that is not re-validated here, so choices may be
  // absent at runtime even though the schema requires it (min(2)). Fall back like the siblings
  // (normalizeChoiceValue, expandMultiChoiceToRecords) instead of dereferencing it raw.
  const choices = element.choices ?? [];
  const normalized = normalizeChoiceValue(choices, value, lookupLanguage, collectedId);

  if (
    !normalized.valueId &&
    collectedId === undefined &&
    typeof value === "string" &&
    (element.otherOptionPlaceholder !== undefined || choices.some((c) => c.id === "other"))
  ) {
    normalized.valueId = "other";
  }

  return normalized;
};
