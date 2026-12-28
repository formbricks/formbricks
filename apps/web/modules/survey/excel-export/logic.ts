import type { TFunction } from "i18next";
import { type TLinkedEmbeddedField, getSurveyEmbeddedFields } from "@formbricks/types/embedded-data-resolver";
import { formatFieldNameToTitleCase } from "@formbricks/types/safe-identifier";
import type {
  TActionCalculate,
  TSurveyBlock,
  TSurveyBlockLogicAction,
} from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import { getConditionFieldId } from "@formbricks/types/surveys/form-fields";
import type {
  TConditionGroup,
  TDynamicLogicFieldValue,
  TRightOperand,
  TSingleCondition,
  TSurveyLogicConditionsOperator,
} from "@formbricks/types/surveys/logic";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { cutText } from "@/lib/utils/cut-text";
import {
  type TFormulaReference,
  formatFormula,
  getFormulaReferences,
} from "@/modules/survey/editor/lib/expression-formula";
import { getFormFieldName } from "@/modules/survey/lib/form-field-name";
import { toReadableText } from "./cell-text";
import { EXCEL_EXPORT_LOGIC_QUESTION_LABEL_CHARS } from "./limits";

/**
 * A block's logic in plain words, for the Excel export's Logic column (ADR 0027): one sentence per rule
 * ("If question nps is less than 7, then jump to question why."), then the fallback ("Otherwise, jump
 * to …"). Written in the exporting user's locale; the values quoted from the survey (choice labels,
 * ending headlines) are its default-language texts, as the editor's logic panel shows them.
 *
 * Questions are named by their default-language headline, cut to 60 characters, so the sheet reads
 * without Formbricks. A question whose headline is empty, or reads the same as another's once cut, is
 * named by its id instead, which the sheet shows in its Question ID column, so a rule never names two
 * questions alike. Anything a rule names that the survey no longer has is shown by its stored id rather
 * than dropped.
 */

type TOperatorPhrase = (operands: { left: string; right: string }) => string;

/** Every condition operator as a phrase. A `Record`, so a new operator is a compile error until it has one. */
const getOperatorPhrases = (t: TFunction): Record<TSurveyLogicConditionsOperator, TOperatorPhrase> => ({
  equals: (o) => t("workspace.surveys.export.logic.equals", o),
  doesNotEqual: (o) => t("workspace.surveys.export.logic.does_not_equal", o),
  contains: (o) => t("workspace.surveys.export.logic.contains", o),
  doesNotContain: (o) => t("workspace.surveys.export.logic.does_not_contain", o),
  startsWith: (o) => t("workspace.surveys.export.logic.starts_with", o),
  doesNotStartWith: (o) => t("workspace.surveys.export.logic.does_not_start_with", o),
  endsWith: (o) => t("workspace.surveys.export.logic.ends_with", o),
  doesNotEndWith: (o) => t("workspace.surveys.export.logic.does_not_end_with", o),
  isSubmitted: (o) => t("workspace.surveys.export.logic.is_submitted", o),
  isSkipped: (o) => t("workspace.surveys.export.logic.is_skipped", o),
  isGreaterThan: (o) => t("workspace.surveys.export.logic.is_greater_than", o),
  isLessThan: (o) => t("workspace.surveys.export.logic.is_less_than", o),
  isGreaterThanOrEqual: (o) => t("workspace.surveys.export.logic.is_greater_than_or_equal", o),
  isLessThanOrEqual: (o) => t("workspace.surveys.export.logic.is_less_than_or_equal", o),
  equalsOneOf: (o) => t("workspace.surveys.export.logic.equals_one_of", o),
  includesAllOf: (o) => t("workspace.surveys.export.logic.includes_all_of", o),
  includesOneOf: (o) => t("workspace.surveys.export.logic.includes_one_of", o),
  doesNotIncludeOneOf: (o) => t("workspace.surveys.export.logic.does_not_include_one_of", o),
  doesNotIncludeAllOf: (o) => t("workspace.surveys.export.logic.does_not_include_all_of", o),
  isClicked: (o) => t("workspace.surveys.export.logic.is_clicked", o),
  isNotClicked: (o) => t("workspace.surveys.export.logic.is_not_clicked", o),
  isAccepted: (o) => t("workspace.surveys.export.logic.is_accepted", o),
  isBefore: (o) => t("workspace.surveys.export.logic.is_before", o),
  isAfter: (o) => t("workspace.surveys.export.logic.is_after", o),
  isBooked: (o) => t("workspace.surveys.export.logic.is_booked", o),
  isPartiallySubmitted: (o) => t("workspace.surveys.export.logic.is_partially_submitted", o),
  isCompletelySubmitted: (o) => t("workspace.surveys.export.logic.is_completely_submitted", o),
  isSet: (o) => t("workspace.surveys.export.logic.is_set", o),
  isNotSet: (o) => t("workspace.surveys.export.logic.is_not_set", o),
  isEmpty: (o) => t("workspace.surveys.export.logic.is_empty", o),
  isNotEmpty: (o) => t("workspace.surveys.export.logic.is_not_empty", o),
  isAnyOf: (o) => t("workspace.surveys.export.logic.is_any_of", o),
});

type TLogicContext = {
  t: TFunction;
  operatorPhrases: Record<TSurveyLogicConditionsOperator, TOperatorPhrase>;
  elements: Map<string, TSurveyElement>;
  /** Each question's name in a rule, by id: its headline, cut; none when that names no single question. */
  questionLabels: Map<string, string>;
  blocks: Map<string, TSurveyBlock>;
  endings: TSurvey["endings"];
  embeddedFields: TLinkedEmbeddedField[];
  conjunction: Intl.ListFormat;
  /** How a Set value expression names questions and fields, as the editor's expression box does. */
  formulaReferences: TFormulaReference[];
};

const plain = (text: string | undefined): string => (text ? getTextContent(text) : "");

const quote = (ctx: TLogicContext, value: string): string =>
  ctx.t("workspace.surveys.export.logic.quoted", { value });

const fieldName = (ctx: TLogicContext, storageKey: string, source: "computed" | "ingested"): string => {
  const linked = ctx.embeddedFields.find(
    ({ field, link }) => link.storageKey === storageKey && field.source === source
  );
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- A blank field name falls back to its storage key.
  return linked?.field.name.trim() || storageKey;
};

/**
 * Each question's headline as a rule names it: as the sheet shows it (rich text flattened, recall as
 * `@Label`), on one line, cut. A headline that is empty, or that reads the same as another question's
 * once cut, is left out, so that question is named by its id.
 */
const buildQuestionLabels = (survey: TSurvey, elements: Iterable<TSurveyElement>): Map<string, string> => {
  const labels = new Map<string, string>();
  const uses = new Map<string, number>();
  for (const element of elements) {
    const headline = element.headline.default ?? "";
    const text = toReadableText({ text: headline, isRichText: true, survey, languageCode: "default" })
      .replaceAll(/\s+/gu, " ")
      .trim();
    if (!text) continue;
    // Cut, the ellipsis follows the last word, not a space.
    const cut = cutText(text, EXCEL_EXPORT_LOGIC_QUESTION_LABEL_CHARS, "…");
    const label = cut === text ? text : `${cut.slice(0, -1).trimEnd()}…`;
    labels.set(element.id, label);
    uses.set(label, (uses.get(label) ?? 0) + 1);
  }
  for (const [id, label] of labels) if ((uses.get(label) ?? 0) > 1) labels.delete(id);
  return labels;
};

const questionPhrase = (ctx: TLogicContext, elementId: string): string => {
  const name = ctx.questionLabels.get(elementId);
  return name
    ? ctx.t("workspace.surveys.export.logic.question_named", { name })
    : ctx.t("workspace.surveys.export.logic.question", { id: elementId });
};

/** One form field of a Form fields question, when the operand names one the question has. */
const formFieldPhrase = (
  ctx: TLogicContext,
  element: TSurveyElement | undefined,
  operand: Extract<TDynamicLogicFieldValue, { type: "element" }>
): string | null => {
  if (element?.type !== TSurveyElementTypeEnum.FormFields) return null;
  const fieldId = getConditionFieldId(operand.meta);
  const index = element.fields.findIndex(({ id }) => id === fieldId);
  if (index === -1) return null;
  const field = getFormFieldName(element.fields[index], index, ctx.t);
  const name = ctx.questionLabels.get(element.id);
  return name
    ? ctx.t("workspace.surveys.export.logic.question_field_named", { name, field })
    : ctx.t("workspace.surveys.export.logic.question_field", { id: element.id, field });
};

/** A field a condition reads or a calculation uses: a question, a variable, a hidden field or a reserved field. */
const fieldPhrase = (ctx: TLogicContext, operand: TDynamicLogicFieldValue): string => {
  switch (operand.type) {
    case "element": {
      const element = ctx.elements.get(operand.value);
      const rowIndex = operand.meta?.row === undefined ? Number.NaN : Number(operand.meta.row);
      const row = element?.type === TSurveyElementTypeEnum.Matrix ? element.rows[rowIndex] : undefined;
      if (row) {
        const name = ctx.questionLabels.get(operand.value);
        const rowLabel = plain(row.label.default);
        return name
          ? ctx.t("workspace.surveys.export.logic.question_row_named", { name, row: rowLabel })
          : ctx.t("workspace.surveys.export.logic.question_row", { id: operand.value, row: rowLabel });
      }
      return formFieldPhrase(ctx, element, operand) ?? questionPhrase(ctx, operand.value);
    }
    case "variable":
      return ctx.t("workspace.surveys.export.logic.variable", {
        name: fieldName(ctx, operand.value, "computed"),
      });
    case "hiddenField":
      return ctx.t("workspace.surveys.export.logic.hidden_field", {
        name: fieldName(ctx, operand.value, "ingested"),
      });
    case "reserved":
      return formatFieldNameToTitleCase(operand.value);
  }
  throw new Error("Unhandled logic operand", { cause: operand satisfies never });
};

/**
 * A stored value as its question shows it: a choice by its label, a picture by its position, a matrix
 * column by its label. Anything else, or a choice the question no longer has, as stored.
 */
const staticValueText = (ctx: TLogicContext, value: string, left: TDynamicLogicFieldValue): string => {
  const element = left.type === "element" ? ctx.elements.get(left.value) : undefined;
  switch (element?.type) {
    case TSurveyElementTypeEnum.MultipleChoiceSingle:
    case TSurveyElementTypeEnum.MultipleChoiceMulti:
    case TSurveyElementTypeEnum.Ranking: {
      const choice = element.choices.find((candidate) => candidate.id === value);
      return choice ? plain(choice.label.default) : value;
    }
    case TSurveyElementTypeEnum.PictureSelection: {
      const index = element.choices.findIndex((candidate) => candidate.id === value);
      return index === -1 ? value : `${ctx.t("common.picture")} ${index + 1}`;
    }
    case TSurveyElementTypeEnum.Matrix: {
      const column = element.columns[Number(value)];
      return column ? plain(column.label.default) : value;
    }
    default:
      return value;
  }
};

const rightOperandPhrase = (ctx: TLogicContext, condition: TSingleCondition): string => {
  const right: TRightOperand | undefined = condition.rightOperand;
  if (!right) return "";
  if (right.type !== "static") return fieldPhrase(ctx, right);

  const { value } = right;
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return quote(ctx, staticValueText(ctx, value, condition.leftOperand));

  // A plain list: the operator's phrase already says whether it means all of the values or one of them.
  return value.map((item) => quote(ctx, staticValueText(ctx, item, condition.leftOperand))).join(", ");
};

const conditionPhrase = (ctx: TLogicContext, condition: TSingleCondition): string =>
  ctx.operatorPhrases[condition.operator]({
    left: fieldPhrase(ctx, condition.leftOperand),
    right: rightOperandPhrase(ctx, condition),
  });

const isConditionGroup = (condition: TSingleCondition | TConditionGroup): condition is TConditionGroup =>
  "connector" in condition;

/** A condition group; a nested group of more than one condition is put in parentheses. */
const groupPhrase = (ctx: TLogicContext, group: TConditionGroup): string => {
  const connector =
    group.connector === "and"
      ? ctx.t("workspace.surveys.export.logic.and")
      : ctx.t("workspace.surveys.export.logic.or");

  return group.conditions
    .map((condition) => {
      if (!isConditionGroup(condition)) return conditionPhrase(ctx, condition);
      const inner = groupPhrase(ctx, condition);
      return condition.conditions.length > 1 ? `(${inner})` : inner;
    })
    .filter((phrase) => phrase !== "")
    .join(` ${connector} `);
};

/** Where a jump lands: a block by its first question, or an ending by its headline. */
const jumpTargetPhrase = (ctx: TLogicContext, targetId: string): string => {
  const block = ctx.blocks.get(targetId);
  if (block) {
    const [firstElement] = block.elements;
    return firstElement
      ? questionPhrase(ctx, firstElement.id)
      : ctx.t("workspace.surveys.export.logic.block", { name: block.name });
  }

  const endingIndex = ctx.endings.findIndex((ending) => ending.id === targetId);
  if (endingIndex !== -1) {
    const ending = ctx.endings[endingIndex];
    const name = ending.type === "endScreen" ? plain(ending.headline?.default) : (ending.label ?? "");
    return name
      ? ctx.t("workspace.surveys.export.logic.ending_named", { name })
      : ctx.t("workspace.surveys.export.logic.ending_n", { n: endingIndex + 1 });
  }

  return targetId;
};

const calculationPhrase = (ctx: TLogicContext, action: TActionCalculate): string => {
  const variable = fieldName(ctx, action.variableId, "computed");
  const { value: operand } = action;
  // ENG-6935: an expression reads as the editor's expression box writes it, and only ever assigns.
  if (operand.type === "expression") {
    return ctx.t("workspace.surveys.export.logic.calculate_assign", {
      variable,
      value: formatFormula(operand.value, ctx.formulaReferences),
    });
  }
  let value: string;
  if (operand.type !== "static") value = fieldPhrase(ctx, operand);
  else if (typeof operand.value === "number") value = String(operand.value);
  // ENG-6973: a true/false field is set to True or False.
  else if (typeof operand.value === "boolean") value = ctx.t(operand.value ? "common.true" : "common.false");
  else value = quote(ctx, operand.value);
  const operands = { variable, value };

  switch (action.operator) {
    case "assign":
      return ctx.t("workspace.surveys.export.logic.calculate_assign", operands);
    case "concat":
      return ctx.t("workspace.surveys.export.logic.calculate_concat", operands);
    case "add":
      return ctx.t("workspace.surveys.export.logic.calculate_add", operands);
    case "subtract":
      return ctx.t("workspace.surveys.export.logic.calculate_subtract", operands);
    case "multiply":
      return ctx.t("workspace.surveys.export.logic.calculate_multiply", operands);
    case "divide":
      return ctx.t("workspace.surveys.export.logic.calculate_divide", operands);
  }
  throw new Error("Unhandled calculation operator", { cause: action satisfies never });
};

const actionPhrase = (ctx: TLogicContext, action: TSurveyBlockLogicAction): string => {
  switch (action.objective) {
    case "jumpToBlock":
      return ctx.t("workspace.surveys.export.logic.jump_to", {
        target: jumpTargetPhrase(ctx, action.target),
      });
    case "requireAnswer":
      return ctx.t("workspace.surveys.export.logic.require_answer", {
        question: questionPhrase(ctx, action.target),
      });
    case "calculate":
      return calculationPhrase(ctx, action);
    case "markLowQuality":
      return ctx.t("workspace.surveys.export.logic.mark_low_quality");
    case "preselectAnswer": {
      // ENG-7437: the options by their labels, as a condition names them, or the value as typed.
      const target: TDynamicLogicFieldValue = { type: "element", value: action.target };
      const answers =
        action.value.type === "static"
          ? [action.value.value]
          : action.value.choiceIds.map((choiceId) => staticValueText(ctx, choiceId, target));
      return ctx.t("workspace.surveys.export.logic.preselect_answer", {
        answer: answers.map((answer) => quote(ctx, answer)).join(", "),
        question: questionPhrase(ctx, action.target),
      });
    }
  }
  throw new Error("Unhandled logic action", { cause: action satisfies never });
};

/** Reads a survey's logic in plain words; build it once per export, then call it for each block. */
export const createLogicRenderer = ({
  survey,
  t,
  locale,
}: {
  survey: TSurvey;
  t: TFunction;
  locale: string;
}): ((block: TSurveyBlock) => string) => {
  const elements = new Map(
    survey.blocks.flatMap((block) => block.elements.map((element) => [element.id, element]))
  );
  const ctx: TLogicContext = {
    t,
    operatorPhrases: getOperatorPhrases(t),
    elements,
    questionLabels: buildQuestionLabels(survey, elements.values()),
    blocks: new Map(survey.blocks.map((block) => [block.id, block])),
    endings: survey.endings,
    embeddedFields: getSurveyEmbeddedFields(survey),
    conjunction: new Intl.ListFormat(locale, { type: "conjunction" }),
    formulaReferences: getFormulaReferences(survey),
  };

  return (block) => {
    const lines = (block.logic ?? []).map((rule) => {
      const actions = ctx.conjunction.format(rule.actions.map((action) => actionPhrase(ctx, action)));
      const conditions = groupPhrase(ctx, rule.conditions);
      return conditions
        ? t("workspace.surveys.export.logic.rule", { conditions, actions })
        : t("workspace.surveys.export.logic.rule_always", { actions });
    });

    if (block.logicFallback) {
      lines.push(
        t("workspace.surveys.export.logic.fallback", { target: jumpTargetPhrase(ctx, block.logicFallback) })
      );
    }

    return lines.join("\n");
  };
};
