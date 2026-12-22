import { getIngestedEmbeddedFields } from "@formbricks/types/embedded-data-fields";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { TI18nString } from "@formbricks/types/i18n";
import { TSurveyBlock, TSurveyBlockLogic, TSurveyBlockLogicAction } from "@formbricks/types/surveys/blocks";
import { TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { expressionReferences } from "@formbricks/types/surveys/expressions";
import { getConditionFieldId } from "@formbricks/types/surveys/form-fields";
import {
  TConditionGroup,
  TLeftOperand,
  TRightOperand,
  TSingleCondition,
} from "@formbricks/types/surveys/logic";
import { getOptionLists } from "@formbricks/types/surveys/show-if";
import { TSurvey, TSurveyEndings, TSurveyWelcomeCard } from "@formbricks/types/surveys/types";
import { isConditionGroup } from "@/lib/surveyLogic/utils";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";

/**
 * Where a survey uses a field: in a rule, a rule before the first question, a show-if, or recall. Plain
 * code without UI imports, so the survey editor's guards and warnings and the server share it: the
 * server decides from it which of an invite's Embedded Data reaches the browser (ADR 0095), and the
 * editor warns an author about the same fields.
 */

/** The block an element sits in, or undefined. */
const blockOfElement = (survey: Pick<TSurvey, "blocks">, elementId: string): TSurveyBlock | undefined =>
  survey.blocks.find((block) => block.elements.some((element) => element.id === elementId));

export const isUsedInLeftOperand = (
  leftOperand: TLeftOperand,
  type: "element" | "hiddenField" | "variable" | "reserved",
  id: string
): boolean => leftOperand.type === type && leftOperand.value === id;

export const isUsedInRightOperand = (
  rightOperand: TRightOperand,
  type: "element" | "hiddenField" | "variable" | "reserved",
  id: string
): boolean => rightOperand.type === type && rightOperand.value === id;

/** Whether a condition tests this form field of this Form fields element. */
export const isFormFieldCondition = (
  { leftOperand }: TSingleCondition,
  elementId: string,
  fieldId: string
): boolean =>
  leftOperand.type === "element" &&
  leftOperand.value === elementId &&
  getConditionFieldId(leftOperand.meta) === fieldId;

/**
 * The first element whose show-if, or whose block's show-if, matches `isUsedInGroup`, or -1
 * (ENG-6931). The removal guards below fall back to it, so removing a question, an option or a field a
 * show-if depends on is stopped like removing one a rule depends on. `skipElementId` leaves out the
 * element being removed: its own show-if goes with it.
 */
export const findElementIndexByShowIf = (
  survey: TSurvey,
  isUsedInGroup: (group: TConditionGroup) => boolean,
  skipElementId?: string,
  skipOption?: (element: TSurveyElement, item: { id: string; showIf?: TConditionGroup }) => boolean
): number =>
  getElementsFromBlocks(survey.blocks).findIndex((element) => {
    if (element.id === skipElementId) return false;
    if (element.showIf && isUsedInGroup(element.showIf)) return true;
    // ENG-6937: an option, matrix row or matrix column show-if depends on things the same way.
    const usedByOption = getOptionLists(element).some(({ items }) =>
      items.some((item) => item.showIf && !skipOption?.(element, item) && isUsedInGroup(item.showIf))
    );
    if (usedByOption) return true;
    const block = blockOfElement(survey, element.id);
    return Boolean(block?.showIf && isUsedInGroup(block.showIf));
  });

/**
 * Where something a removal would break is used: in a rule (`logic`), in a show-if (`showIf`), or as
 * the source of another question's copied options (`copiedOptions`), with the first element that uses
 * it. The guards name the right place in their message (show-if uses read "shown only if", not logic).
 */
export type TUseKind = "logic" | "startLogic" | "showIf" | "copiedOptions";
export interface TUse {
  kind: TUseKind;
  /**
   * The first element (in survey order) whose rule, show-if or copy link uses it; for a rule before
   * the first question, which belongs to no element, {@link START_LOGIC_USE_INDEX}.
   */
  elementIndex: number;
}

/**
 * The index a finder returns when only a rule before the first question (ENG-6932) uses what it
 * looks for: not -1 ("unused"), and no element's position.
 */
export const START_LOGIC_USE_INDEX = -2;

/** Whether a rule before the first question matches. */
export const isUsedInStartLogic = (
  survey: TSurvey,
  isUsedInRule: (rule: TSurveyBlockLogic) => boolean
): boolean => (survey.startLogic ?? []).some(isUsedInRule);

export const startLogicUse = (
  survey: TSurvey,
  isUsedInRule: (rule: TSurveyBlockLogic) => boolean
): TUse | null =>
  isUsedInStartLogic(survey, isUsedInRule)
    ? { kind: "startLogic", elementIndex: START_LOGIC_USE_INDEX }
    : null;

/** The logic hit first, else the next kind's hit: each stops a removal, and logic is what it always named. */
export const firstUse = (first: TUse | null, next: () => TUse | null): TUse | null => first ?? next();

export const usageAt = (kind: TUseKind, elementIndex: number): TUse | null =>
  elementIndex === -1 ? null : { kind, elementIndex };

/** The index-only form the older callers read: -1 when unused. */
export const indexOfUse = (use: TUse | null): number => use?.elementIndex ?? -1;

const checkTextForRecallPattern = (textObject: TI18nString | undefined, recallPattern: string): boolean => {
  return textObject ? Object.values(textObject).some((text: string) => text.includes(recallPattern)) : false;
};

const checkWelcomeCardForRecall = (welcomeCard: TSurveyWelcomeCard, recallPattern: string): boolean => {
  if (!welcomeCard.enabled) return false;

  return (
    checkTextForRecallPattern(welcomeCard.headline, recallPattern) ||
    checkTextForRecallPattern(welcomeCard.subheader, recallPattern)
  );
};

const checkElementForRecall = (element: TSurveyElement, recallPattern: string): boolean => {
  // Check headline
  if (Object.values(element.headline).some((text) => text.includes(recallPattern))) {
    return true;
  }

  // Check subheader
  if (checkTextForRecallPattern(element.subheader, recallPattern)) {
    return true;
  }

  return false;
};

/**
 * Recall anywhere on an ending card, including the two plain-string fields.
 *
 * `headline` and `subheader` are `TI18nString`s, so they go through `checkTextForRecallPattern`. The
 * other two are bare strings and need their own check: an end screen's button link
 * (`end-screen-form.tsx`) and a redirect ending's URL (`redirect-url-form.tsx`) are both authored
 * through a `RecallWrapper`, so a token can be sitting in either. Missing them let a field be
 * removed out from under a redirect, leaving a dangling `#recall:…/fallback:…#` in the URL a
 * respondent is then sent to.
 */
const checkEndingCardsForRecall = (endings: TSurveyEndings | undefined, recallPattern: string): boolean => {
  if (!endings) return false;

  return endings.some((ending) => {
    if (ending.type === "endScreen") {
      return (
        checkTextForRecallPattern(ending.headline, recallPattern) ||
        checkTextForRecallPattern(ending.subheader, recallPattern) ||
        (ending.buttonLink?.includes(recallPattern) ?? false)
      );
    }
    return ending.url?.includes(recallPattern) ?? false;
  });
};

/** Where the text of a question, a form field path or an Embedded Data field is recalled. */
export const isUsedInRecall = (survey: TSurvey, id: string): number => {
  const inId = findRecallPattern(survey, `#recall:${id}/fallback:`);
  // A form is recalled one field at a time (`<element id>.<field id>`), so its own id is looked up as a prefix.
  const isForm = getElementsFromBlocks(survey.blocks).some(
    (element) => element.id === id && element.type === TSurveyElementTypeEnum.FormFields
  );
  return inId === -1 && isForm ? findRecallPattern(survey, `#recall:${id}.`) : inId;
};

const findRecallPattern = (survey: TSurvey, recallPattern: string): number => {
  // Check welcome card
  if (checkWelcomeCardForRecall(survey.welcomeCard, recallPattern)) {
    return -2; // Special index for welcome card
  }

  const elements = getElementsFromBlocks(survey.blocks);

  const elementIndex = elements.findIndex((element) => checkElementForRecall(element, recallPattern));
  if (elementIndex !== -1) {
    return elementIndex;
  }

  // Check ending cards
  if (checkEndingCardsForRecall(survey.endings, recallPattern)) {
    return elements.length; // Special index for ending cards
  }

  return -1; // Not found
};

/**
 * The index of the first element whose block carries a logic rule the predicate matches, or -1.
 *
 * The "find the element, then look at its block's logic" walk was written out identically in every
 * `find*UsedInLogic` below; only the predicate differs.
 */
export const findElementIndexByBlockLogic = (
  survey: TSurvey,
  isUsedInLogicRule: (logicRule: TSurveyBlockLogic) => boolean
): number =>
  getElementsFromBlocks(survey.blocks).findIndex((element) => {
    const block = blockOfElement(survey, element.id);
    return Boolean(block?.logic?.some(isUsedInLogicRule));
  });

/**
 * The first element whose block logic still names this variable or hidden field, or -1.
 *
 * A calculate action **reads** an operand as well as writing one: `variableId` is where the result
 * is stored, `value` is what the calculation consumes, and either side can name a field the author
 * is about to remove. Searching only the conditions — or, for a hidden field, only the conditions of
 * a rule whose action reads it — reports the field as unused and leaves the action pointing at
 * nothing. The element finder already searches both sides; this is the same search, for the two
 * operand types the Embedded Data card removes.
 */
const findFieldUse = (
  survey: TSurvey,
  type: "hiddenField" | "variable" | "reserved",
  id: string
): TUse | null => {
  const isUsedInCondition = (condition: TSingleCondition | TConditionGroup): boolean => {
    if (isConditionGroup(condition)) {
      return condition.conditions.some(isUsedInCondition);
    }

    return (
      (condition.rightOperand && isUsedInRightOperand(condition.rightOperand, type, id)) ||
      isUsedInLeftOperand(condition.leftOperand, type, id)
    );
  };

  const isUsedInAction = (action: TSurveyBlockLogicAction): boolean => {
    if (action.objective !== "calculate") return false;

    // Only a variable can be a calculation's target; both types can be its input, also inside a
    // Set value formula (ENG-6935).
    return (
      (type === "variable" && action.variableId === id) ||
      (action.value.type === "expression"
        ? expressionReferences(action.value.value, type, id)
        : action.value.type === type && action.value.value === id)
    );
  };

  const isUsedInLogicRule = (logicRule: TSurveyBlockLogic): boolean => {
    return isUsedInCondition(logicRule.conditions) || logicRule.actions.some(isUsedInAction);
  };

  return firstUse(
    firstUse(usageAt("logic", findElementIndexByBlockLogic(survey, isUsedInLogicRule)), () =>
      startLogicUse(survey, isUsedInLogicRule)
    ),
    () =>
      usageAt(
        "showIf",
        findElementIndexByShowIf(survey, (group) => isUsedInCondition(group))
      )
  );
};

/** Where a rule, a rule before the first question or a show-if tests one form field. */
export const findFormFieldUse = (survey: TSurvey, elementId: string, fieldId: string): TUse | null => {
  const isUsedInCondition = (condition: TSingleCondition | TConditionGroup): boolean =>
    isConditionGroup(condition)
      ? condition.conditions.some(isUsedInCondition)
      : isFormFieldCondition(condition, elementId, fieldId);
  const isUsedInRule = (rule: TSurveyBlockLogic): boolean => isUsedInCondition(rule.conditions);

  return firstUse(
    firstUse(usageAt("logic", findElementIndexByBlockLogic(survey, isUsedInRule)), () =>
      startLogicUse(survey, isUsedInRule)
    ),
    () => usageAt("showIf", findElementIndexByShowIf(survey, isUsedInCondition))
  );
};

export const findVariableUse = (survey: TSurvey, variableId: string): TUse | null =>
  findFieldUse(survey, "variable", variableId);

export const findHiddenFieldUse = (survey: TSurvey, hiddenFieldId: string): TUse | null =>
  findFieldUse(survey, "hiddenField", hiddenFieldId);

/**
 * Where a rule, a rule before the first question or a show-if reads a reserved field (`url`, …), by
 * its catalog name. The editor preview offers the page address as a test value only when one does.
 */
export const findReservedFieldUse = (survey: TSurvey, name: string): TUse | null =>
  findFieldUse(survey, "reserved", name);

/**
 * Where the respondent's browser reads an Embedded Data field (ADR 0095): the first of a rule's
 * condition or Set value input (`logic`, also a Pre-select answer whose text recalls it), a rule before
 * the first question (`startLogic`), a show-if (`showIf`), and recall in any text the page shows. Only
 * the browser's reads: a quota and a follow-up's recipient are evaluated on the server.
 */
export type TBrowserFieldUse =
  | { kind: "logic"; elementIndex: number }
  | { kind: "startLogic" }
  | { kind: "showIf"; elementIndex: number }
  | { kind: "recall"; elementIndex: number }
  | { kind: "recallWelcome" }
  | { kind: "recallEnding" };

/** Whether a recall token for `storageKey` sits anywhere in `value` (any text, any language). */
const holdsRecall = (value: unknown, storageKey: string): boolean =>
  value !== undefined && JSON.stringify(value).includes(`#recall:${storageKey}/fallback:`);

/**
 * Recall anywhere the page can show it. Searched as JSON rather than field by field, so a text added to
 * a question, a block or an ending later is covered without a change here: a token in a text the page
 * doesn't show only sends a value the page didn't need, never hides one it does.
 */
const findBrowserRecallUse = (survey: TSurvey, storageKey: string): TBrowserFieldUse | null => {
  if (survey.welcomeCard.enabled && holdsRecall(survey.welcomeCard, storageKey)) {
    return { kind: "recallWelcome" };
  }
  if (holdsRecall(survey.startLogic, storageKey)) return { kind: "startLogic" };

  let elementIndex = 0;
  for (const block of survey.blocks) {
    const { elements, logic, ...blockText } = block;
    // A Pre-select answer's text sits in the block's rules, so it reads as the rule's use.
    if (holdsRecall(logic, storageKey)) return { kind: "logic", elementIndex };
    const inElement = elements.findIndex((element) => holdsRecall(element, storageKey));
    if (inElement !== -1) return { kind: "recall", elementIndex: elementIndex + inElement };
    if (holdsRecall(blockText, storageKey)) return { kind: "recall", elementIndex };
    elementIndex += elements.length;
  }

  return holdsRecall(survey.endings, storageKey) ? { kind: "recallEnding" } : null;
};

/**
 * Where the browser reads this field, or null when it never does. Only an ingested field is a value the
 * browser can be sent; a computed field is the browser's own and a reserved one is Survey info. The
 * server sends an invite's value for a field only when this answers (ADR 0095), and the editor's "Public
 * value" warning uses it too, so the two can't disagree.
 */
export const findBrowserFieldUse = (
  survey: TSurvey,
  entry: TLinkedEmbeddedField
): TBrowserFieldUse | null => {
  if (entry.field.source !== "ingested") return null;
  const storageKey = entry.link.storageKey;

  const use = findHiddenFieldUse(survey, storageKey);
  if (use?.kind === "startLogic") return { kind: "startLogic" };
  if (use) return { kind: use.kind === "showIf" ? "showIf" : "logic", elementIndex: use.elementIndex };

  return findBrowserRecallUse(survey, storageKey);
};

/** The storage keys of the survey's ingested fields the browser reads: what an invite may send it. */
export const getBrowserReadStorageKeys = (survey: TSurvey): Set<string> =>
  new Set(
    getIngestedEmbeddedFields(survey)
      .filter((entry) => findBrowserFieldUse(survey, entry) !== null)
      .map((entry) => entry.link.storageKey)
  );
