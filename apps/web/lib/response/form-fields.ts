import type { TI18nString } from "@formbricks/types/i18n";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import type {
  TSurveyElement,
  TSurveyFormField,
  TSurveyFormFieldsElement,
} from "@formbricks/types/surveys/elements";
import {
  DEFAULT_FIELD_CODE_NUMBER_PATTERN,
  listFormFieldAnswers,
  parseFormFieldPath,
} from "@formbricks/types/surveys/form-fields";
import { getTextContent } from "@formbricks/types/surveys/validation";

/**
 * How the answers to a Form fields element are named wherever they are read (ADR 0111): by the field's
 * label for people, by its field code as a column or key.
 */

const labelText = (label: TI18nString, languageCode: string): string =>
  getTextContent(label[languageCode] ?? "").trim() || getTextContent(label.default ?? "").trim();

/** A form field's label as plain text, in `languageCode` or the default language; its id when it has none. */
export const getFormFieldLabel = (
  field: Pick<TSurveyFormField, "id" | "label">,
  languageCode: string = "default"
): string => labelText(field.label, languageCode) || field.id;

/** The form field a form field path names, `null` when the survey has none there. */
export const findFormFieldByPath = (
  elements: readonly TSurveyElement[],
  path: string
): { element: TSurveyFormFieldsElement; field: TSurveyFormField } | null => {
  const parsed = parseFormFieldPath(path);
  const element = parsed ? elements.find(({ id }) => id === parsed.elementId) : undefined;
  if (element?.type !== TSurveyElementTypeEnum.FormFields) return null;
  const field = element.fields.find(({ id }) => id === parsed?.fieldId);
  return field ? { element, field } : null;
};

/** The column of one form field: its field code, or a name from its position while it has none. */
export const getFormFieldColumnName = (
  element: Pick<TSurveyFormFieldsElement, "id" | "code" | "fields">,
  index: number
): string => element.fields[index].code ?? `${element.code ?? element.id}_${String(index + 1)}`;

/**
 * How a field code reads in front of a label on screen: `q5.1` for the default code `q5_1`, and a code the
 * author typed as it is. Never for a file, a key or a parameter: those use the code itself.
 */
export const getFormFieldDisplayCode = (
  element: Pick<TSurveyFormFieldsElement, "id" | "code" | "fields">,
  index: number
): string => {
  const columnName = getFormFieldColumnName(element, index);
  const questionCode = element.code ?? element.id;
  const position = columnName.slice(questionCode.length + 1);
  return columnName === `${questionCode}_${position}` && DEFAULT_FIELD_CODE_NUMBER_PATTERN.test(position)
    ? `${questionCode}.${position}`
    : columnName;
};

/** The filled fields of a form as `Label: value`, one line each. */
const listFormAnswerLines = (
  element: Pick<TSurveyFormFieldsElement, "fields">,
  answer: unknown,
  languageCode?: string
): string[] =>
  listFormFieldAnswers(element, answer).flatMap(({ field, value }) =>
    value === undefined ? [] : [`${getFormFieldLabel(field, languageCode)}: ${value}`]
  );

/** A form's answer as one text, for a place that shows it whole. */
export const formatFormAnswer = (...args: Parameters<typeof listFormAnswerLines>): string =>
  listFormAnswerLines(...args).join("\n");
