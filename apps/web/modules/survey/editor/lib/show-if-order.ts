import type { TConditionGroup } from "@formbricks/types/surveys/logic";
import { getOptionLists } from "@formbricks/types/surveys/show-if";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { isConditionGroup } from "@formbricks/types/surveys/validation";

/**
 * The editor's move guard for show-if (ENG-2439). Save-time validation (`validateShowIf` in
 * `packages/types/surveys/types.ts`) refuses a show-if that uses anything not above it:
 *
 * - a block's show-if may use earlier blocks only;
 * - a question's show-if, and its options', may use earlier blocks and questions above it on the page.
 *
 * The condition editor only offers what is above, but moving a block or question afterwards can put a
 * referenced question below the show-if that reads it. This reports those references so the editor can
 * refuse the move instead of letting the survey fail on save.
 */

type TPosition = { block: number; element: number };

const collectElementOperands = (group: TConditionGroup, into: string[]): string[] => {
  for (const condition of group.conditions) {
    if (isConditionGroup(condition)) {
      collectElementOperands(condition, into);
      continue;
    }
    for (const operand of [condition.leftOperand, condition.rightOperand]) {
      if (operand?.type === "element") into.push(operand.value);
    }
  }
  return into;
};

/**
 * Every show-if reference that is not above its owner, as `owner->elementId` keys. A reference to a
 * question that no longer exists is left to the save-time operand checks.
 */
export const getShowIfOrderViolations = (survey: TSurvey): Set<string> => {
  const positions = new Map<string, TPosition>();
  survey.blocks.forEach((block, blockIndex) => {
    block.elements.forEach((element, elementIndex) => {
      positions.set(element.id, { block: blockIndex, element: elementIndex });
    });
  });

  const violations = new Set<string>();
  const check = (
    owner: string,
    group: TConditionGroup | undefined,
    canUse: (target: TPosition) => boolean
  ): void => {
    if (!group) return;
    for (const elementId of collectElementOperands(group, [])) {
      const target = positions.get(elementId);
      if (target && !canUse(target)) violations.add(`${owner}->${elementId}`);
    }
  };

  survey.blocks.forEach((block, blockIndex) => {
    check(`block:${block.id}`, block.showIf, (target) => target.block < blockIndex);
    block.elements.forEach((element, elementIndex) => {
      const isAbove = (target: TPosition) =>
        target.block < blockIndex || (target.block === blockIndex && target.element < elementIndex);
      check(`element:${element.id}`, element.showIf, isAbove);
      for (const { listKey, items } of getOptionLists(element)) {
        for (const item of items) {
          check(`option:${element.id}:${listKey}:${item.id}`, item.showIf, isAbove);
        }
      }
    });
  });
  return violations;
};

/**
 * Whether `after` has a show-if reference to something not above it that `before` did not have. Only
 * new violations count, so a survey that already broke the rule (written through the API before it
 * was enforced) can still be rearranged to fix it.
 */
export const breaksShowIfOrder = (before: TSurvey, after: TSurvey): boolean => {
  const existing = getShowIfOrderViolations(before);
  for (const violation of getShowIfOrderViolations(after)) {
    if (!existing.has(violation)) return true;
  }
  return false;
};
