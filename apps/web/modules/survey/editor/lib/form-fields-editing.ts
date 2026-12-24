import {
  TSurveyElementTypeEnum,
  type TSurveyFormField,
  type TSurveyFormFieldsElement,
} from "@formbricks/types/surveys/elements";
import { isFormRequired } from "@formbricks/types/surveys/form-fields";
import type { TValidationRuleType } from "@formbricks/types/surveys/validation-rules";
import { createRule } from "@/modules/survey/editor/lib/validation-rules-helpers";
import {
  filterRulesForInputType,
  getAvailableRuleTypes,
} from "@/modules/survey/editor/lib/validation-rules-utils";

/**
 * The attributes a change to a form's fields writes. A Form fields question is required when any of its
 * fields is, so its own `required` is set with them.
 */
export const setFormFields = (
  fields: TSurveyFormField[]
): Pick<TSurveyFormFieldsElement, "fields" | "required"> => ({ fields, required: isFormRequired(fields) });

export const updateFormField = (
  fields: readonly TSurveyFormField[],
  fieldId: string,
  attributes: Partial<TSurveyFormField>
): TSurveyFormField[] => fields.map((field) => (field.id === fieldId ? { ...field, ...attributes } : field));

/** Moves the field `activeId` to the place of `overId`; the same order when either is not a field. */
export const moveFormField = (
  fields: readonly TSurveyFormField[],
  activeId: string,
  overId: string
): TSurveyFormField[] => {
  const from = fields.findIndex((field) => field.id === activeId);
  const to = fields.findIndex((field) => field.id === overId);
  const next = [...fields];
  if (from === -1 || to === -1) return next;
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
};

/**
 * What picking an input type writes: only a text field can take a long answer, and a rule the new type has
 * no use for (a length on a number) goes, so it cannot refuse answers from out of sight.
 */
export const getInputTypeChange = (
  field: TSurveyFormField,
  inputType: TSurveyFormField["inputType"]
): Partial<TSurveyFormField> => ({
  inputType,
  ...(inputType !== "text" && { longAnswer: false }),
  ...(field.validation && {
    validation: { ...field.validation, rules: filterRulesForInputType(field.validation.rules, inputType) },
  }),
});

/** The rule types a field has no rule of yet. */
export const getRuleTypesToAdd = (field: TSurveyFormField): TValidationRuleType[] =>
  getAvailableRuleTypes(TSurveyElementTypeEnum.FormFields, field.validation?.rules ?? [], field.inputType);

/** Adds the first rule type the field has free, at `index`; the same fields when it has none left. */
export const addFormFieldRule = (
  fields: readonly TSurveyFormField[],
  fieldId: string,
  index: number
): TSurveyFormField[] =>
  fields.map((field) => {
    if (field.id !== fieldId) return field;
    const [ruleType] = getRuleTypesToAdd(field);
    if (!ruleType) return field;
    const { rules = [], logic = "and" } = field.validation ?? {};
    const nextRules = [...rules.slice(0, index), createRule(ruleType), ...rules.slice(index)];
    return { ...field, validation: { rules: nextRules, logic } };
  });

/**
 * Moves a rule to the end of another field's rules. A type the new field cannot take, or already has, makes
 * way for its first free one. The rule keeps its id, so its row stays the same row.
 */
export const moveFormFieldRule = (
  fields: readonly TSurveyFormField[],
  ruleId: string,
  toFieldId: string
): TSurveyFormField[] => {
  const from = fields.find((field) => field.validation?.rules.some(({ id }) => id === ruleId));
  const rule = from?.validation?.rules.find(({ id }) => id === ruleId);
  const to = fields.find((field) => field.id === toFieldId);
  if (!from || !rule || !to || from.id === to.id) return [...fields];

  const ruleTypes = getRuleTypesToAdd(to);
  if (ruleTypes.length === 0) return [...fields];
  const movedRule = ruleTypes.includes(rule.type) ? rule : { ...createRule(ruleTypes[0]), id: rule.id };

  return fields.map((field) => {
    const { rules = [], logic = "and" } = field.validation ?? {};
    if (field.id === from.id) {
      return { ...field, validation: { rules: rules.filter(({ id }) => id !== ruleId), logic } };
    }
    if (field.id === to.id) return { ...field, validation: { rules: [...rules, movedRule], logic } };
    return field;
  });
};
