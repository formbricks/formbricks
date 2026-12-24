import { type TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { type TSurveyQuota } from "@formbricks/types/quota";
import {
  type TSurveyElement,
  TSurveyElementTypeEnum,
  type TSurveyFormField,
} from "@formbricks/types/surveys/elements";
import { toFormFieldPath } from "@formbricks/types/surveys/form-fields";
import { type TSurvey } from "@formbricks/types/surveys/types";
import { isUsedInQuota } from "@/modules/survey/editor/lib/utils";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";
import {
  type TUse,
  findFormFieldUse,
  findHiddenFieldUse,
  findVariableUse,
  isFormFieldCondition,
  isUsedInRecall,
} from "@/modules/survey/lib/field-use";

/**
 * Whether anything in the survey still points at a field, and what.
 *
 * Dropping a field that logic, a recall token, a quota or a follow-up still references leaves a
 * reference to nothing — a condition that can never match, a `#recall:…#` token rendered as raw
 * text — so the card refuses the removal and says where to go instead.
 *
 * **One function for both sources**, which is the whole reason it exists: the Variables card and the
 * Hidden Fields card each carried their own copy of this cascade, in the same order, differing only
 * in which `findUsedInLogic` they called and which of two parallel sets of strings they raised. The
 * merged card cannot afford either copy, and neither could be unit-tested where it sat.
 *
 * Returns a **descriptor rather than a sentence**: `t()` calls have to be statically resolvable for
 * the key scanner, so the copy stays in the component and only the branch is decided here.
 */
export type TEmbeddedFieldBlocker =
  | { reason: "logic"; elementIndex: number }
  /** A rule before the first question (ENG-6932), which belongs to no question. */
  | { reason: "startLogic" }
  | { reason: "showIf"; elementIndex: number }
  | { reason: "recallWelcome" }
  | { reason: "recallEnding" }
  | { reason: "recall"; elementIndex: number }
  | { reason: "quota"; quotaName: string }
  | { reason: "followUp" };

/**
 * A field is addressed by its **storage key** everywhere a reference can exist — recall tokens,
 * logic operands, quota criteria, follow-up targets — for a computed field as much as an ingested
 * one, so that is what every lookup below is given rather than the display name.
 */
export const findEmbeddedFieldRemovalBlocker = (
  survey: TSurvey,
  quotas: TSurveyQuota[],
  { field, link }: TLinkedEmbeddedField
): TEmbeddedFieldBlocker | null => {
  const isComputed = field.source === "computed";
  const storageKey = link.storageKey;

  const quota = quotas.find((candidate) =>
    isUsedInQuota(candidate, isComputed ? { variableId: storageKey } : { hiddenFieldId: storageKey })
  );
  return describeRemovalBlocker(survey, storageKey, {
    use: isComputed ? findVariableUse(survey, storageKey) : findHiddenFieldUse(survey, storageKey),
    quota,
  });
};

/**
 * The same question for one form field of a Form fields element. Everything outside a condition names a
 * form field by its path (`<element id>.<field id>`).
 */
export const findFormFieldRemovalBlocker = (
  survey: TSurvey,
  quotas: readonly TSurveyQuota[],
  elementId: string,
  fieldId: string
): TEmbeddedFieldBlocker | null =>
  describeRemovalBlocker(survey, toFormFieldPath(elementId, fieldId), {
    use: findFormFieldUse(survey, elementId, fieldId),
    quota: quotas.find((candidate) =>
      candidate.logic.conditions.some((condition) => isFormFieldCondition(condition, elementId, fieldId))
    ),
  });

/**
 * The first form field that keeps a question from changing its type, since the change drops every field.
 * The rules of the question's own block do not count: the change clears them, after its own warning.
 */
export const findTypeChangeBlocker = (
  survey: TSurvey,
  quotas: readonly TSurveyQuota[],
  element: TSurveyElement
): { blocker: TEmbeddedFieldBlocker; field: TSurveyFormField; fieldIdx: number } | null => {
  if (element.type !== TSurveyElementTypeEnum.FormFields) return null;
  const surveyAfter = {
    ...survey,
    blocks: survey.blocks.map((block) =>
      block.elements.some(({ id }) => id === element.id) ? { ...block, logic: undefined } : block
    ),
  };
  for (const [fieldIdx, field] of element.fields.entries()) {
    const blocker = findFormFieldRemovalBlocker(surveyAfter, quotas, element.id, field.id);
    if (blocker) return { blocker, field, fieldIdx };
  }
  return null;
};

/** The first thing that still points at `key`: a condition, then recall, a quota, a follow-up's recipient. */
const describeRemovalBlocker = (
  survey: TSurvey,
  key: string,
  { use, quota }: { use: TUse | null; quota: TSurveyQuota | undefined }
): TEmbeddedFieldBlocker | null => {
  if (use?.kind === "startLogic") return { reason: "startLogic" };
  if (use) return { reason: use.kind === "showIf" ? "showIf" : "logic", elementIndex: use.elementIndex };

  // `isUsedInRecall` answers with three sentinels and an index: -2 is the welcome card, the element
  // count is the ending card, -1 is "nowhere", and anything else is that element's position.
  const recallElementIndex = isUsedInRecall(survey, key);
  if (recallElementIndex === -2) return { reason: "recallWelcome" };
  if (recallElementIndex === getElementsFromBlocks(survey.blocks).length) return { reason: "recallEnding" };
  if (recallElementIndex !== -1) return { reason: "recall", elementIndex: recallElementIndex };

  if (quota) return { reason: "quota", quotaName: quota.name };

  // Only ingested and form fields can be a follow-up's recipient — the `to` of an email action is a field the
  // survey was *given* an address in, never one it calculated.
  const isUsedInFollowUp = survey.followUps
    .filter((followUp) => !followUp.deleted)
    .some((followUp) => followUp.action.properties.to === key);
  if (isUsedInFollowUp) return { reason: "followUp" };

  return null;
};
