import type { TSurveyFormField, TSurveyFormFieldsElement } from "@formbricks/types/surveys/elements";
import { isFormRequired } from "@formbricks/types/surveys/form-fields";
import { filterRulesForInputType } from "@/modules/survey/editor/lib/validation-rules-utils";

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
