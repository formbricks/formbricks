import type { TFunction } from "i18next";
import { RESERVED_FIELD_CATALOG, getSurveyEmbeddedFields } from "@formbricks/types/embedded-data-resolver";
import type { TSurveyBlockLogic, TSurveyBlockLogicAction } from "@formbricks/types/surveys/blocks";
import { type TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TExpression } from "@formbricks/types/surveys/expressions";
import { getConditionFieldId } from "@formbricks/types/surveys/form-fields";
import type { TConditionGroup, TLeftOperand, TSingleCondition } from "@formbricks/types/surveys/logic";
import {
  isMatrixRowCondition,
  resolveMatrixColumnValue,
  resolveMatrixRowIndex,
} from "@formbricks/types/surveys/matrix-conditions";
import { type TOptionListKey, getOptionList } from "@formbricks/types/surveys/show-if";
import type { TSurvey, TSurveyEnding } from "@formbricks/types/surveys/types";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { isConditionGroup } from "@/lib/surveyLogic/utils";
import { formatStoredDateValue } from "@/lib/utils/datetime";
import { getBlockDisplayName } from "@/modules/survey/editor/lib/blocks";
import {
  formatFormula,
  getFormulaReferences,
  segmentFormulaText,
} from "@/modules/survey/editor/lib/expression-formula";
import { getFlowElementName, getHeadlineText } from "@/modules/survey/editor/lib/flow-element-name";
import { CALCULATE_SYMBOLS } from "@/modules/survey/editor/lib/operator-symbols";
import {
  type TFlowTextPart,
  getFormulaSegmentChip,
  toPlainText,
} from "@/modules/survey/editor/lib/reference-chips";
import { getConditionOperatorOptions } from "@/modules/survey/editor/lib/utils";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";

/**
 * The one-line summaries the Flow tab shows on a collapsed rule row ("If “services” is empty →
 * End: …", "score + 1"). Read off the survey as it is, so a reference to something deleted still
 * reads instead of crashing the row. Kept apart from the outline model, which stays free of labels.
 */

const quote = (text: string) => `“${text}”`;

/** How dates read on a row (P65): the viewer's locale, and their time zone for a timestamp's time. */
export interface TFlowTextFormat {
  locale?: string;
  timeZone?: string;
}

/** A value of a date operand: in the app's date format when it is a stored date, else quoted text. */
const describeDateValue = (value: string, format: TFlowTextFormat): string =>
  formatStoredDateValue(value, format.locale ?? "en-US", format.timeZone) ?? quote(value);

/**
 * Summaries come in two forms (ENG-6969 T3, guardrail 4): the parts a row draws, references as chips,
 * and their plain text (`toPlainText`) that a tooltip, an `aria-label` and the tests read.
 */
const text = (value: string): TFlowTextPart => ({ kind: "text", text: value });

/** Joins groups of parts with a separator, leaving out the empty ones. */
const joinParts = (groups: TFlowTextPart[][], separator: string): TFlowTextPart[] =>
  groups
    .filter((group) => toPlainText(group) !== "")
    .flatMap((group, idx) => (idx === 0 ? group : [text(separator), ...group]));

const findElement = (survey: TSurvey, elementId: string): TSurveyElement | undefined =>
  getElementsFromBlocks(survey.blocks).find((element) => element.id === elementId);

const findField = (survey: TSurvey, storageKey: string) =>
  getSurveyEmbeddedFields(survey).find(({ link }) => link.storageKey === storageKey)?.field;

/** An Embedded Data field as a chip: green for a computed one, the hidden-field style for an ingested one. */
const fieldChip = (survey: TSurvey, storageKey: string, plainPrefix = ""): TFlowTextPart => {
  const field = findField(survey, storageKey);
  const label = field?.name ?? storageKey;
  return {
    kind: "reference",
    chip: {
      kind: plainPrefix === "@" || field?.source === "ingested" ? "hiddenField" : "field",
      label,
      ...(field ? {} : { missing: true }),
    },
    plain: `${plainPrefix}${label}`,
  };
};

/** A question as a chip with its type icon and code (a CTA's headline); plain, that name in quotes. */
const questionChip = (survey: TSurvey, elementId: string): TFlowTextPart => {
  const element = findElement(survey, elementId);
  const label = element ? getFlowElementName(element, survey) : elementId;
  return {
    kind: "reference",
    chip: { kind: "question", label, ...(element ? { elementType: element.type } : { missing: true }) },
    plain: quote(label),
  };
};

const isDateField = (survey: TSurvey, storageKey: string): boolean =>
  getSurveyEmbeddedFields(survey).find(({ link }) => link.storageKey === storageKey)?.field.dataType ===
  "date";

/** Whether a condition's left side holds a date, so a fixed value compared with it is one too. */
const isDateOperand = (operand: TLeftOperand, survey: TSurvey): boolean => {
  switch (operand.type) {
    case "element":
      return findElement(survey, operand.value)?.type === TSurveyElementTypeEnum.Date;
    case "variable":
    case "hiddenField":
      return isDateField(survey, operand.value);
    default:
      return (
        RESERVED_FIELD_CATALOG.find((entry) => entry.name === (operand as { value?: unknown }).value)
          ?.dataType === "date"
      );
  }
};

type TOptionItem = { id: string; label?: Record<string, string> };

const getOptionItems = (element: TSurveyElement | undefined, key: TOptionListKey): readonly TOptionItem[] =>
  getOptionList<TOptionItem>(element, key);

const getOptionLabel = (item: TOptionItem | undefined): string | undefined =>
  item?.label ? getTextContent(getLocalizedValue(item.label, "default")) : undefined;

/**
 * An operand: a question by code, a field by name (`@` for ingested ones in the plain text), a reserved
 * field by name; each a chip.
 */
const describeOperandParts = (operand: TLeftOperand, survey: TSurvey): TFlowTextPart[] => {
  switch (operand.type) {
    case "element": {
      const element = findElement(survey, operand.value);
      const name = questionChip(survey, operand.value);
      const meta = "meta" in operand ? operand.meta : undefined;
      const fieldId = getConditionFieldId(meta);
      if (fieldId !== undefined) {
        const fields = element?.type === TSurveyElementTypeEnum.FormFields ? element.fields : [];
        return [name, text(` ${getOptionLabel(fields.find(({ id }) => id === fieldId)) ?? fieldId}`)];
      }
      if (!isMatrixRowCondition(meta)) return [name];
      // Ids first (ADR 0032): a row reordered since the condition was written still reads as its row.
      const rows = getOptionItems(element, "rows");
      const rowIndex = resolveMatrixRowIndex({ rows, columns: [] }, meta);
      const rowLabel = rowIndex === undefined ? undefined : getOptionLabel(rows[rowIndex]);
      return [name, text(` ${rowLabel ?? meta?.rowId ?? meta?.row}`)];
    }
    case "variable":
      return [fieldChip(survey, operand.value)];
    case "hiddenField":
      return [fieldChip(survey, operand.value, "@")];
    default: {
      // A reserved field reads by its name ("language"), as people type it in a URL or a formula.
      const value = (operand as { value?: unknown }).value;
      const name = typeof value === "string" ? value : "";
      return [{ kind: "reference", chip: { kind: "reserved", label: name }, plain: name }];
    }
  }
};

/** A fixed right-hand value: option ids read as their labels, a matrix column index as its column. */
const describeStaticValue = (
  condition: TSingleCondition,
  survey: TSurvey,
  format: TFlowTextFormat
): string => {
  const value = condition.rightOperand?.value;
  const element =
    condition.leftOperand.type === "element" ? findElement(survey, condition.leftOperand.value) : undefined;

  if (
    element?.type === TSurveyElementTypeEnum.Matrix &&
    condition.rightOperand?.type === "static" &&
    condition.leftOperand.type === "element"
  ) {
    // Ids first (ADR 0032): the column ids resolve to positions, which name the columns as they are now.
    const resolved = resolveMatrixColumnValue(element, condition.rightOperand);
    const columns = getOptionItems(element, "columns");
    const toColumnLabel = (position: string | number) =>
      getOptionLabel(columns[Number(position)]) ?? String(position);
    return Array.isArray(resolved) ? resolved.map(toColumnLabel).join(", ") : toColumnLabel(resolved);
  }

  if (isDateOperand(condition.leftOperand, survey)) {
    if (typeof value === "string") return describeDateValue(value, format);
    if (Array.isArray(value)) return value.map((item) => describeDateValue(item, format)).join(", ");
  }

  const choices = getOptionItems(element, "choices");
  const toLabel = (id: string) => getOptionLabel(choices.find((choice) => choice.id === id)) ?? id;
  if (Array.isArray(value)) return value.map(toLabel).join(", ");
  if (typeof value === "number") return String(value);
  if (typeof value === "string") {
    return choices.some((choice) => choice.id === value) ? toLabel(value) : quote(value);
  }
  return "";
};

const describeOperator = (condition: TSingleCondition, survey: TSurvey, t: TFunction): string => {
  const label = getConditionOperatorOptions(condition, survey, t).find(
    (option) => option.value === condition.operator
  )?.label;
  if (typeof label !== "string" || label.length === 0) return condition.operator;
  return label.charAt(0).toLowerCase() + label.slice(1);
};

const describeConditionParts = (
  condition: TSingleCondition,
  survey: TSurvey,
  t: TFunction,
  format: TFlowTextFormat
): TFlowTextPart[] => {
  const groups = [
    describeOperandParts(condition.leftOperand, survey),
    [text(describeOperator(condition, survey, t))],
  ];
  const right = condition.rightOperand;
  if (right) {
    groups.push(
      right.type === "static"
        ? [text(describeStaticValue(condition, survey, format))]
        : describeOperandParts(right, survey)
    );
  }
  return joinParts(groups, " ");
};

/** A condition group as parts: references as chips, typed values in quotes, option labels plain. */
export const describeConditionGroupParts = (
  group: TConditionGroup,
  survey: TSurvey,
  t: TFunction,
  format: TFlowTextFormat = {}
): TFlowTextPart[] => {
  if (group.conditions.length === 0) return [text(t("workspace.surveys.edit.flow.always"))];
  const connector =
    group.connector === "or" ? t("workspace.surveys.edit.flow.or") : t("workspace.surveys.edit.flow.and");
  return group.conditions.flatMap((item, idx) => [
    ...(idx === 0 ? [] : [text(` ${connector} `)]),
    ...(isConditionGroup(item)
      ? [text("("), ...describeConditionGroupParts(item, survey, t, format), text(")")]
      : describeConditionParts(item, survey, t, format)),
  ]);
};

export const describeConditionGroup = (
  group: TConditionGroup,
  survey: TSurvey,
  t: TFunction,
  format: TFlowTextFormat = {}
): string => toPlainText(describeConditionGroupParts(group, survey, t, format));

export const getEndingLabel = (ending: TSurveyEnding, survey: TSurvey, t: TFunction): string => {
  if (ending.type === "redirectToUrl") {
    // eslint-disable-next-line typescript/prefer-nullish-coalescing -- Skip empty redirect labels and URLs in the outline.
    return ending.label || ending.url || t("workspace.surveys.edit.redirect_thank_you_card");
  }
  return getHeadlineText(ending.headline, survey) || t("workspace.surveys.edit.end_screen_card");
};

export type TFlowActionText =
  | { kind: "jump"; target: "block" | "missing"; label: string }
  | { kind: "jump"; target: "ending"; label: string }
  | { kind: "requireAnswer"; label: string }
  | { kind: "calculate"; label: string }
  /** ENG-6933: names nothing, so the row reads "Mark as low quality". */
  | { kind: "markLowQuality"; label: string }
  /** ENG-7437: `label` is the question, `answer` what it opens with. */
  | { kind: "preselectAnswer"; label: string; answer: string }
  | { kind: "unknown"; label: string };

/** A formula in the formula box's text form, its references as chips (ENG-6950). */
const describeFormulaParts = (tree: TExpression, survey: TSurvey): TFlowTextPart[] => {
  // A step just added has an empty formula until one is typed.
  if (tree.type === "static" && tree.value === "") return [text("…")];
  const references = getFormulaReferences(survey);
  return segmentFormulaText(formatFormula(tree, references), references).map((segment) =>
    segment.kind === "text"
      ? text(segment.text)
      : { kind: "reference", chip: getFormulaSegmentChip(segment, survey), plain: segment.text }
  );
};

const describeCalculateParts = (
  action: Extract<TSurveyBlockLogicAction, { objective: "calculate" }>,
  survey: TSurvey,
  t: TFunction,
  format: TFlowTextFormat
): TFlowTextPart[] => {
  // No field picked yet: the row says what is missing rather than ` = “”`.
  if (!action.variableId) return [text(t("workspace.surveys.edit.flow.no_field_to_set"))];
  const target = fieldChip(survey, action.variableId);
  // ENG-6935: a Set value step reads as its formula, in the formula box's own text form.
  if (action.value.type === "expression") {
    const tree = action.value.value;
    // A date picked with the date picker reads as the picker shows it ("Nov 18, 2026"), not as the
    // quoted ISO text the formula box holds.
    if (
      tree.type === "static" &&
      typeof tree.value === "string" &&
      tree.value !== "" &&
      isDateField(survey, action.variableId)
    ) {
      return [target, text(" = "), text(describeDateValue(tree.value, format))];
    }
    return [target, text(" = "), ...describeFormulaParts(tree, survey)];
  }
  let value: TFlowTextPart[];
  if (action.value.type !== "static") value = describeOperandParts(action.value, survey);
  // A step just added has no value until one is picked or typed, as an empty formula reads.
  else if (action.value.value === "") value = [text("…")];
  else if (typeof action.value.value === "number") value = [text(String(action.value.value))];
  // ENG-6973: a true/false field reads True or False, as its Set value row shows it.
  else if (typeof action.value.value === "boolean") {
    value = [text(t(action.value.value ? "common.true" : "common.false"))];
  } else if (isDateField(survey, action.variableId)) {
    value = [text(describeDateValue(action.value.value, format))];
  } else value = [text(quote(action.value.value))];
  // Appending text reads as words: a "+" would read as adding numbers (review of ENG-6969).
  if (action.operator === "concat") {
    return fillSentence(
      t("workspace.surveys.edit.flow.append_value_to_field", { value: VALUE_SLOT, field: SLOT }),
      [target],
      value
    );
  }
  const symbol = CALCULATE_SYMBOLS[action.operator] ?? action.operator;
  return [target, text(` ${symbol} `), ...value];
};

/**
 * What a Pre-select answer action puts in its question (ENG-7437), as the creator wrote it: the
 * options' labels in the survey's default language, or the value. "…" while nothing is picked.
 */
const describePreselectedAnswer = (
  action: Extract<TSurveyBlockLogicAction, { objective: "preselectAnswer" }>,
  survey: TSurvey
): string => {
  if (action.value.type === "static") return action.value.value === "" ? "…" : quote(action.value.value);
  const element = findElement(survey, action.target);
  const choices = element && "choices" in element ? (element.choices ?? []) : [];
  const labels = action.value.choiceIds.map((choiceId) => {
    const choice = choices.find((item) => item.id === choiceId);
    const label = choice && "label" in choice ? getLocalizedValue(choice.label, "default") : "";
    return quote(getTextContent(label) || choiceId);
  });
  return labels.length > 0 ? labels.join(", ") : "…";
};

/**
 * Splits a sentence around the placeholders its translation holds, for chips in their place: `SLOT`
 * for `fill`, and `VALUE_SLOT` for `valueFill` when the sentence has a second one.
 */
const SLOT = "\u0000";
const VALUE_SLOT = "\u0001";
const fillSentence = (
  sentence: string,
  fill: TFlowTextPart[],
  valueFill: TFlowTextPart[] = []
): TFlowTextPart[] =>
  sentence
    .split(new RegExp(`(${SLOT}|${VALUE_SLOT})`))
    .flatMap((piece): TFlowTextPart[] => {
      if (piece === SLOT) return fill;
      if (piece === VALUE_SLOT) return valueFill;
      return [text(piece)];
    })
    .filter((part) => part.kind !== "text" || part.text !== "");

/**
 * The first step of a collapsed rule row: the first action that isn't a jump, which trails as a pill
 * (ENG-6969 T2); the same one `summarizeRuleActions` puts first.
 */
const getFirstStep = (actions: TSurveyBlockLogicAction[]): TSurveyBlockLogicAction | undefined =>
  actions.find((action) => action.objective !== "jumpToBlock");

/**
 * The first step of a collapsed rule row as the parts the row draws (ENG-6969 T3): its questions and
 * fields as chips. `toPlainText` of these is what `getActionPlainText` says for the same step.
 */
export const describeFirstStepParts = (
  actions: TSurveyBlockLogicAction[],
  survey: TSurvey,
  t: TFunction,
  format: TFlowTextFormat = {}
): TFlowTextPart[] => {
  const action = getFirstStep(actions);
  if (!action) return [];
  switch (action.objective) {
    case "requireAnswer":
      return fillSentence(t("workspace.surveys.edit.flow.require_answer_to", { question: SLOT }), [
        questionChip(survey, action.target),
      ]);
    case "calculate":
      return describeCalculateParts(action, survey, t, format);
    case "preselectAnswer":
      return fillSentence(
        t("workspace.surveys.edit.flow.preselect_answer_in", { answer: VALUE_SLOT, question: SLOT }),
        [questionChip(survey, action.target)],
        [text(describePreselectedAnswer(action, survey))]
      );
    default:
      return [text(getActionPlainText(describeAction(action, survey, t, format), t))];
  }
};

export const describeAction = (
  action: TSurveyBlockLogicAction,
  survey: TSurvey,
  t: TFunction,
  format: TFlowTextFormat = {}
): TFlowActionText => {
  switch (action.objective) {
    case "jumpToBlock": {
      const blockIdx = survey.blocks.findIndex((block) => block.id === action.target);
      if (blockIdx !== -1) {
        return {
          kind: "jump",
          target: "block",
          label: getBlockDisplayName(survey.blocks[blockIdx], blockIdx, t),
        };
      }
      const ending = survey.endings.find((item) => item.id === action.target);
      if (ending) {
        return {
          kind: "jump",
          target: "ending",
          label: getEndingLabel(ending, survey, t),
        };
      }
      return { kind: "jump", target: "missing", label: "" };
    }
    case "requireAnswer":
      return { kind: "requireAnswer", label: toPlainText([questionChip(survey, action.target)]) };
    case "calculate":
      return { kind: "calculate", label: toPlainText(describeCalculateParts(action, survey, t, format)) };
    case "markLowQuality":
      return { kind: "markLowQuality", label: "" };
    case "preselectAnswer":
      return {
        kind: "preselectAnswer",
        label: toPlainText([questionChip(survey, action.target)]),
        answer: describePreselectedAnswer(action, survey),
      };
    default: {
      // An objective this editor doesn't know yet, from a newer survey: named as it is stored.
      const { objective } = action as { objective?: unknown };
      return { kind: "unknown", label: typeof objective === "string" ? objective : "" };
    }
  }
};

type TFlowJumpText = Extract<TFlowActionText, { kind: "jump" }>;

/**
 * A collapsed rule row's actions on one line (ENG-6969 T2): the first action in full, how many more
 * the row folds into "+N", and the destination as a trailing pill. The jump comes last whatever its
 * position in the list: every other action runs before the respondent moves on. The open row lists
 * every action.
 */
export interface TFlowRuleActionSummary {
  first?: TFlowActionText;
  moreCount: number;
  jump?: TFlowJumpText;
}

export const summarizeRuleActions = (
  actions: TSurveyBlockLogicAction[],
  survey: TSurvey,
  t: TFunction,
  format: TFlowTextFormat = {}
): TFlowRuleActionSummary => {
  const described = actions.map((action) => describeAction(action, survey, t, format));
  const jumps = described.filter((action): action is TFlowJumpText => action.kind === "jump");
  const others = described.filter((action) => action.kind !== "jump");
  // A second jump can only come through the API; it is counted rather than dropped.
  const moreCount = Math.max(others.length - 1, 0) + Math.max(jumps.length - 1, 0);
  return {
    ...(others[0] ? { first: others[0] } : {}),
    moreCount,
    ...(jumps[0] ? { jump: jumps[0] } : {}),
  };
};

/** An action as plain words: what its row shows, spelled out where the row uses a pill or an icon. */
export const getActionPlainText = (action: TFlowActionText, t: TFunction): string => {
  switch (action.kind) {
    case "jump":
      return action.target === "missing" ? t("workspace.surveys.edit.flow.no_destination") : action.label;
    case "requireAnswer":
      return t("workspace.surveys.edit.flow.require_answer_to", { question: action.label });
    case "markLowQuality":
      return t("workspace.surveys.edit.mark_as_low_quality");
    case "preselectAnswer":
      return t("workspace.surveys.edit.flow.preselect_answer_in", {
        answer: action.answer,
        question: action.label,
      });
    default:
      return action.label;
  }
};

/**
 * A condition group after "If", as parts: how a rule's row starts, and an option's "Shown when" cell
 * (ENG-6969 T3).
 */
export const describeIfConditionParts = (
  group: TConditionGroup,
  survey: TSurvey,
  t: TFunction,
  format: TFlowTextFormat = {}
): TFlowTextPart[] => [
  text(`${t("workspace.surveys.edit.flow.if")} `),
  ...describeConditionGroupParts(group, survey, t, format),
];

/**
 * A block's show-if chip as parts: "Show block if …", its questions and fields as chips (ENG-6969 T3).
 * Its plain text is the chip's sentence, for the `aria-label`.
 */
export const describeBlockShowIfParts = (
  group: TConditionGroup,
  survey: TSurvey,
  t: TFunction,
  format: TFlowTextFormat = {}
): TFlowTextPart[] =>
  fillSentence(
    t("workspace.surveys.edit.flow.show_block_if_chip", { conditions: SLOT }),
    describeConditionGroupParts(group, survey, t, format)
  );

/** A rule's condition as its row starts, as parts: "If …", or "Always" for a rule without conditions. */
export const describeRuleConditionParts = (
  rule: TSurveyBlockLogic,
  survey: TSurvey,
  t: TFunction,
  format: TFlowTextFormat = {}
): TFlowTextPart[] =>
  rule.conditions.conditions.length === 0
    ? [text(t("workspace.surveys.edit.flow.always_runs"))]
    : describeIfConditionParts(rule.conditions, survey, t, format);

/** A rule's condition as its row starts, as plain text. */
export const describeRuleCondition = (
  rule: TSurveyBlockLogic,
  survey: TSurvey,
  t: TFunction,
  format: TFlowTextFormat = {}
): string => toPlainText(describeRuleConditionParts(rule, survey, t, format));

/**
 * A rule as one plain sentence with every action ("If … → a · b → Destination"): the tooltip of a
 * truncated row and the row's accessible name (ENG-6969 T2, guardrail 4).
 */
export const describeRuleSummary = (
  rule: TSurveyBlockLogic,
  survey: TSurvey,
  t: TFunction,
  format: TFlowTextFormat = {}
): string => {
  const described = rule.actions.map((action) => describeAction(action, survey, t, format));
  const steps = [
    described
      .filter((action) => action.kind !== "jump")
      .map((action) => getActionPlainText(action, t))
      .join(" · "),
    ...described.filter((action) => action.kind === "jump").map((action) => getActionPlainText(action, t)),
  ].filter((step) => step !== "");
  return [describeRuleCondition(rule, survey, t, format), ...steps].join(" → ");
};

/** A block header's counts: its questions, and its rules once it has any (ENG-6969 T15). */
export const describeBlockCounts = (
  block: { elementCount: number; ruleCount: number },
  t: TFunction
): string =>
  [
    t("common.count_questions", { count: block.elementCount }),
    ...(block.ruleCount > 0
      ? [t("workspace.surveys.edit.flow.count_rules", { count: block.ruleCount })]
      : []),
  ].join(" · ");
