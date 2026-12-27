import "server-only";
import type { TFeedbackSourceFormbricksMapping } from "@formbricks/types/feedback-source";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import { findFormFieldByPath } from "@/lib/response/form-fields";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import type { FeedbackRecordCreateParams } from "@/modules/hub";
import type { FeedbackRecordData } from "@/modules/hub/types";
import type { TFeedbackRecordSurvey } from "./transform";

/**
 * Whether the record belongs to a matrix row or ranked option the survey no longer has. The transform skips
 * those even while the response still answers them, so their absence does not mean the answer was dropped.
 */
const isOfRemovedOption = (element: TSurveyElement, fieldId: string): boolean => {
  const optionId = fieldId.slice(`${element.id}__`.length);
  if (element.type === TSurveyElementTypeEnum.Matrix) {
    return !(element.rows ?? []).some(({ id }) => id === optionId);
  }
  if (element.type === TSurveyElementTypeEnum.Ranking) {
    return !(element.choices ?? []).some(({ id }) => id === optionId);
  }
  return false;
};

/**
 * Tells which of a response's records in the Hub no longer match an answer: the response was corrected and
 * the answer (or one option of it) is gone, so upserting `published` alone would leave the old record counted.
 *
 * Only records of a question that is mapped and still in the survey qualify. Anything else is absent from
 * `published` for a reason other than the answer, and a correction must not delete it.
 *
 * `mappings` and `published` cover every source that writes to the same Hub tenant: judged one source at a
 * time, each would find the other's records stale.
 */
export const createStaleRecordCheck = (
  survey: Pick<TFeedbackRecordSurvey, "id" | "blocks">,
  mappings: readonly TFeedbackSourceFormbricksMapping[],
  published: readonly Pick<FeedbackRecordCreateParams, "field_id">[]
): ((record: Pick<FeedbackRecordData, "field_id" | "field_group_id">) => boolean) => {
  const elements = getElementsFromBlocks(survey.blocks);
  const publishedIds = new Set(published.map((record) => record.field_id));
  const mappedIds = new Set(
    mappings.filter((mapping) => mapping.surveyId === survey.id).map((mapping) => mapping.elementId)
  );

  return ({ field_id: fieldId, field_group_id: groupId }) => {
    if (publishedIds.has(fieldId)) return false;
    if (mappedIds.has(fieldId)) {
      return elements.some(({ id }) => id === fieldId) || findFormFieldByPath(elements, fieldId) !== null;
    }
    // A form's records are mapped field by field, by their own path above, never through their group.
    const element = elements.find(({ id }) => id === groupId);
    if (!element || !mappedIds.has(element.id) || element.type === TSurveyElementTypeEnum.FormFields) {
      return false;
    }
    return !isOfRemovedOption(element, fieldId);
  };
};
