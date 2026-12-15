import { createId } from "@paralleldrive/cuid2";
import { type TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { type TConditionGroup, ZConditionGroup } from "@formbricks/types/surveys/logic";
import { type TOptionListKey, getOptionList } from "@formbricks/types/surveys/show-if";
import type { TSurvey } from "@formbricks/types/surveys/types";

/**
 * Show-if editing on the Flow tab (ENG-6931): which answers a show-if may use, how a new one starts,
 * and how it is written back. Pure, so the popovers only render what these return.
 */

/**
 * What carries the show-if: a block, one element of a block, or one option, matrix row or matrix
 * column of an element (ENG-6937), named by id so a reorder doesn't move the edit to another option.
 */
export type TShowIfTarget =
  | { type: "block"; blockIdx: number }
  | { type: "element"; blockIdx: number; elementIdx: number }
  | { type: "option"; blockIdx: number; elementIdx: number; listKey: TOptionListKey; optionId: string };

type TOptionItem = { id: string; showIf?: TConditionGroup; hidden?: boolean };

/**
 * The survey as the target's conditions editor sees it, with `blockIdx` for the shared conditions
 * factory, which offers the elements of `blocks[0..blockIdx]`.
 *
 * The reference rule (json-shapes §1) is narrower than block logic's "this block and earlier", so the
 * survey is cut down to what the rule allows: a block's show-if sees the earlier blocks; an element's
 * show-if sees the earlier blocks plus the elements above it on its block, and so does the show-if of
 * one of its options. Fields and variables are kept, as they may be used anywhere.
 */
export const getShowIfScope = (
  survey: TSurvey,
  target: TShowIfTarget
): { survey: TSurvey; blockIdx: number } => {
  const earlierBlocks = survey.blocks.slice(0, target.blockIdx);
  const ownBlock = survey.blocks[target.blockIdx];
  const blocks =
    target.type !== "block" && ownBlock && target.elementIdx > 0
      ? [...earlierBlocks, { ...ownBlock, elements: ownBlock.elements.slice(0, target.elementIdx) }]
      : earlierBlocks;

  return { survey: { ...survey, blocks }, blockIdx: blocks.length - 1 };
};

/** A CTA without an external button records no answer, so the validator refuses it in conditions. */
const isUsableInConditions = (element: TSurveyElement): boolean =>
  // oxlint-disable-next-line typescript/no-unnecessary-type-conversion -- survey JSON: a stored CTA may lack buttonExternal
  element.type !== TSurveyElementTypeEnum.CTA || Boolean(element.buttonExternal);

/**
 * Whether the target can get a show-if: something before it to depend on, the nearest question it may
 * use (a CTA without an external button records no answer) or, with none in reach, a hidden field.
 */
export const canAddShowIf = (survey: TSurvey, target: TShowIfTarget): boolean => {
  const inScope = getShowIfScope(survey, target).survey.blocks.flatMap((block) => block.elements);
  return inScope.some(isUsableInConditions) || (survey.hiddenFields.fieldIds?.length ?? 0) > 0;
};

/**
 * What a show-if popover opens on (ENG-6969 T1, T6): one condition with no field picked yet, so the
 * first selector reads "Choose a question or field". It lives only in the popover's draft: a condition
 * can't be stored without a field (`leftOperand` is required), and `isShowIfComplete` keeps Done
 * disabled until one is picked.
 */
export const createDraftShowIf = (): TConditionGroup => ({
  id: createId(),
  connector: "and",
  conditions: [{ id: createId(), leftOperand: { type: "element", value: "" }, operator: "isSet" }],
});

const getOptionItems = (
  element: TSurveyElement | undefined,
  listKey: TOptionListKey
): readonly TOptionItem[] => getOptionList<TOptionItem>(element, listKey);

/** The option a target names; `undefined` for a block or element target, or an option gone since. */
export const getTargetOption = (survey: TSurvey, target: TShowIfTarget): TOptionItem | undefined => {
  if (target.type !== "option") return undefined;
  const element = survey.blocks[target.blockIdx]?.elements[target.elementIdx];
  return getOptionItems(element, target.listKey).find((item) => item.id === target.optionId);
};

export const getShowIf = (survey: TSurvey, target: TShowIfTarget): TConditionGroup | undefined => {
  const block = survey.blocks[target.blockIdx];
  if (!block) return undefined;
  if (target.type === "block") return block.showIf;
  if (target.type === "option") return getTargetOption(survey, target)?.showIf;
  return block.elements[target.elementIdx]?.showIf;
};

const withShowIf = <T extends { showIf?: TConditionGroup }>(
  item: T,
  showIf: TConditionGroup | undefined
): T => {
  // Removed key and all, so a survey whose show-if is added and removed again compares equal to the
  // saved one (the editor's dirty check is a deep equality).
  const { showIf: _removed, ...rest } = item;
  return showIf ? ({ ...rest, showIf } as T) : (rest as T);
};

/**
 * Changes the target's show-if. A show-if left with no condition is removed: an empty group already
 * means "always shown", and the editor has no row left to add one back from.
 */
export const updateShowIf = (
  survey: TSurvey,
  target: TShowIfTarget,
  updater: (showIf: TConditionGroup) => TConditionGroup | undefined
): TSurvey => {
  const current = getShowIf(survey, target);
  const updated = current ? updater(structuredClone(current)) : updater(createEmptyGroup());
  const next = updated && updated.conditions.length > 0 ? updated : undefined;

  if (target.type === "option") return updateOption(survey, target, (option) => withShowIf(option, next));

  return {
    ...survey,
    blocks: survey.blocks.map((block, blockIdx) => {
      if (blockIdx !== target.blockIdx) return block;
      if (target.type === "block") return withShowIf(block, next);
      return {
        ...block,
        elements: block.elements.map((element, elementIdx) =>
          elementIdx === target.elementIdx ? withShowIf(element, next) : element
        ),
      };
    }),
  };
};

type TOptionTarget = Extract<TShowIfTarget, { type: "option" }>;

/** The survey with one option, row or column replaced by `update(option)`. */
const updateOption = (
  survey: TSurvey,
  target: TOptionTarget,
  update: (option: TOptionItem) => TOptionItem
): TSurvey => ({
  ...survey,
  blocks: survey.blocks.map((block, blockIdx) => {
    if (blockIdx !== target.blockIdx) return block;
    return {
      ...block,
      elements: block.elements.map((element, elementIdx) => {
        const items = elementIdx === target.elementIdx ? getOptionItems(element, target.listKey) : [];
        if (items.length === 0) return element;
        return {
          ...element,
          [target.listKey]: items.map((item) => (item.id === target.optionId ? update(item) : item)),
        };
      }),
    };
  }),
});

/**
 * Hides an option, matrix row or matrix column for good, or shows it again (ENG-6937). Showing it
 * again drops the key, so a survey hidden and shown again compares equal to the saved one.
 */
export const setOptionHidden = (survey: TSurvey, target: TOptionTarget, hidden: boolean): TSurvey =>
  updateOption(survey, target, (option) => {
    const { hidden: _removed, ...rest } = option;
    return hidden ? { ...rest, hidden: true } : rest;
  });

const createEmptyGroup = (): TConditionGroup => ({ id: createId(), connector: "and", conditions: [] });

/**
 * Whether a show-if being drafted in a popover can be saved: at least one condition, each with what
 * its operator needs. Done stays disabled until then, so an incomplete draft never reaches the survey.
 */
export const isShowIfComplete = (showIf: TConditionGroup): boolean =>
  showIf.conditions.length > 0 && ZConditionGroup.safeParse(showIf).success;

/**
 * What the show-if popover does after an edit to its draft: keep editing it, or close. Deleting the
 * last condition of a saved show-if keeps the empty draft open, so Done removes the show-if and
 * Escape, a click outside or Cancel keep it; a new one emptied that way had nothing to keep, so the
 * popover just closes.
 */
export const editShowIfDraft = (
  next: TConditionGroup,
  isNew: boolean
): { type: "keep"; draft: TConditionGroup } | { type: "close" } =>
  isNew && next.conditions.length === 0 ? { type: "close" } : { type: "keep", draft: next };

/** Whether the show-if popover's Done is enabled: a complete draft, or a saved one emptied (removes it). */
export const canFinishShowIfDraft = (draft: TConditionGroup, isNew: boolean): boolean =>
  (!isNew && draft.conditions.length === 0) || isShowIfComplete(draft);

/**
 * Writes what the "Options shown if" popover drafted for one question into the survey: each option's,
 * row's or column's show-if and Hidden flag, matched by id. Options added or removed meanwhile are
 * left as they are, as is everything else about the question.
 */
export const applyOptionsShowIfDraft = (
  survey: TSurvey,
  draft: TSurvey,
  blockIdx: number,
  elementIdx: number,
  listKeys: readonly TOptionListKey[]
): TSurvey => {
  const draftElement = draft.blocks[blockIdx]?.elements[elementIdx];
  let next = survey;
  for (const listKey of listKeys) {
    for (const item of getOptionItems(draftElement, listKey)) {
      const target: TOptionTarget = { type: "option", blockIdx, elementIdx, listKey, optionId: item.id };
      next = updateShowIf(next, target, () => item.showIf);
      next = setOptionHidden(next, target, item.hidden === true);
    }
  }
  return next;
};

/**
 * Whether a drafted show-if still has a condition whose field isn't chosen ("Choose a question or
 * field"), as opposed to one that only lacks a value. Read anywhere in nested groups.
 */
export const hasUnchosenField = (group: TConditionGroup): boolean =>
  group.conditions.some((item) =>
    "conditions" in item ? hasUnchosenField(item) : item.leftOperand.value === ""
  );
