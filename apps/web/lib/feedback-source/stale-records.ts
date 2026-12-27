import "server-only";
import type { TFeedbackSourceFormbricksMapping } from "@formbricks/types/feedback-source";
import type { TResponseData, TResponseDataValue } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { findFormFieldByPath } from "@/lib/response/form-fields";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import type { FeedbackRecordData } from "@/modules/hub/types";
import type { TFeedbackRecordSurvey } from "./transform";

type TFieldKey = Pick<FeedbackRecordData, "field_id" | "field_group_id">;

/** How many records an answer should come to: one per filled matrix row or picked option, else one. */
const countAnswerParts = (answer: TResponseDataValue): number => {
  if (answer === undefined || answer === null || answer === "") return 0;
  if (typeof answer !== "object") return 1;
  return Object.values(answer).filter((part) => part !== undefined && part !== null && part !== "").length;
};

/**
 * Tells which of a response's records in the Hub no longer match an answer: the response was corrected and
 * the answer (or one option of it) is gone, so upserting `published` alone would leave the old record counted.
 *
 * Only records of a question that is mapped and still in the survey qualify. Anything else is absent from
 * `published` for a reason other than the answer, and a correction must not delete it. The same goes for a
 * question with a part the transform could not place, such as a matrix row label in another language or one
 * the survey no longer has: any of its records may belong to that part, so all of them are kept.
 *
 * `mappings` and `published` cover every source that writes to the same Hub tenant: judged one source at a
 * time, each would find the other's records stale.
 */
export const createStaleRecordCheck = (
  survey: Pick<TFeedbackRecordSurvey, "id" | "blocks">,
  data: TResponseData,
  mappings: readonly TFeedbackSourceFormbricksMapping[],
  published: readonly TFieldKey[]
): ((record: TFieldKey) => boolean) => {
  const elements = getElementsFromBlocks(survey.blocks);
  const publishedIds = new Set(published.map((record) => record.field_id));
  const mappedIds = new Set(
    mappings.filter((mapping) => mapping.surveyId === survey.id).map((mapping) => mapping.elementId)
  );
  const isFullyPublished = (elementId: string): boolean => {
    // Distinct ids: two sources that map the same question publish each of its parts twice.
    const parts = new Set(
      published
        .filter((record) => record.field_id === elementId || record.field_group_id === elementId)
        .map((record) => record.field_id)
    );
    return parts.size >= countAnswerParts(data[elementId]);
  };

  return ({ field_id: fieldId, field_group_id: groupId }) => {
    if (publishedIds.has(fieldId)) return false;
    // A form's records are mapped field by field, by their own path, never through their group.
    if (findFormFieldByPath(elements, fieldId)) return mappedIds.has(fieldId);
    const element = elements.find(({ id }) => id === fieldId || id === groupId);
    if (!element || !mappedIds.has(element.id) || element.type === TSurveyElementTypeEnum.FormFields) {
      return false;
    }
    return isFullyPublished(element.id);
  };
};
