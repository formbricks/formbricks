/**
 * Form fields elements (GLOSSARY "Form fields element", "Form field", "Field code", ADR 0112).
 *
 * The answer to a Form fields element is a record from form field id to the text typed into that field,
 * so reordering or relabelling a field never moves an answer. Everything that reads one form field on its
 * own (logic, recall, filters, exports, webhooks, workflows, prefill) names it the same way:
 *
 * - a **path**, `<element id>.<field id>`, wherever one string is needed (a recall token, a picker value);
 *   neither id can hold a dot, so a path splits one way only;
 * - `leftOperand.meta.fieldId` in a condition, next to the element id in `value`.
 *
 * Pure and Zod-free: the survey bundle reads this file.
 */

/** How many form fields one element may have. */
export const MAX_FORM_FIELDS = 20;
/** How many form fields a new element starts with. */
export const DEFAULT_FORM_FIELD_COUNT = 2;

/** What an id of a form field may be made of: the characters an element id may have, so no dot. */
export const FORM_FIELD_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

/**
 * The number a default field code ends in: `2` of `q5_2`. At most four digits, so a code the author typed
 * with a long number stays theirs, and counting on from one never passes the field code's length limit.
 */
export const DEFAULT_FIELD_CODE_NUMBER_PATTERN = /^\d{1,4}$/;
/** The largest number that pattern takes: numbering starts over at 1 after it. */
export const MAX_DEFAULT_FIELD_CODE_NUMBER = 9999;

/** The `type` of a Form fields element, for the modules that read raw blocks. */
export const FORM_FIELDS_ELEMENT_TYPE = "formFields";

type TRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is TRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export interface TFormFieldPath {
  elementId: string;
  fieldId: string;
}

/** `<element id>.<field id>`: one form field as a single string. */
export const toFormFieldPath = (elementId: string, fieldId: string): string => `${elementId}.${fieldId}`;

/** The parts of a form field path, or `null` for any other string (a plain element id, for one). */
export const parseFormFieldPath = (path: string): TFormFieldPath | null => {
  const dot = path.indexOf(".");
  if (dot <= 0 || dot === path.length - 1) return null;
  const fieldId = path.slice(dot + 1);
  return FORM_FIELD_ID_PATTERN.test(fieldId) ? { elementId: path.slice(0, dot), fieldId } : null;
};

/**
 * The id in a recall token respondents see, `#recall:<id>/fallback:<text>#`: an element or Embedded Data id,
 * or one form field's path. The survey renderer and the check for external links both read it, so a token
 * the renderer resolves is always one the check saw.
 */
export const SURVEY_RECALL_ID_SOURCE = String.raw`[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?`;

/** The text typed into one form field, `undefined` when it was left empty or the answer is not a form's. */
export const getFormFieldAnswer = (answer: unknown, fieldId: string): string | undefined => {
  if (!isRecord(answer) || !Object.keys(answer).includes(fieldId)) return undefined;
  const value = answer[fieldId];
  if (typeof value === "number") return String(value);
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
};

/** The answer a form field path names in response data, `undefined` when there is none. */
export const getAnswerByFormFieldPath = (
  data: Readonly<Record<string, unknown>>,
  path: string
): string | undefined => {
  const parsed = parseFormFieldPath(path);
  if (!parsed || !Object.keys(data).includes(parsed.elementId)) return undefined;
  return getFormFieldAnswer(data[parsed.elementId], parsed.fieldId);
};

/** Each form field with its answer, in the order the creator gave them; `value` is absent when left empty. */
export const listFormFieldAnswers = <TField extends { id: string }>(
  element: { fields: readonly TField[] },
  answer: unknown
): { field: TField; value: string | undefined }[] =>
  element.fields.map((field) => ({ field, value: getFormFieldAnswer(answer, field.id) }));

/** Whether the respondent filled in at least one field. */
export const hasFormFieldAnswer = (answer: unknown): boolean =>
  isRecord(answer) &&
  Object.keys(answer).some((fieldId) => getFormFieldAnswer(answer, fieldId) !== undefined);

/** A Form fields element is required when any of its fields is: there is no switch for the whole question. */
export const isFormRequired = (fields: readonly { required: boolean }[]): boolean =>
  fields.some((field) => field.required);

/**
 * Blocks with `required` of every Form fields element set from its fields, whatever a client sent. Every
 * survey write path runs it with the code fill; blocks nothing changed in keep their identity.
 */
export const withFormRequiredInBlocks = <TBlock>(blocks: readonly TBlock[]): TBlock[] =>
  blocks.map((block) => {
    const raw: unknown = block;
    if (!isRecord(raw) || !Array.isArray(raw.elements)) return block;
    const original = raw.elements as unknown[];
    const elements = original.map((element) => {
      if (!isRecord(element) || element.type !== FORM_FIELDS_ELEMENT_TYPE || !Array.isArray(element.fields)) {
        return element;
      }
      const required = (element.fields as unknown[]).some(
        (field) => isRecord(field) && field.required === true
      );
      return element.required === required ? element : { ...element, required };
    });
    return elements.every((element, index) => element === original[index])
      ? block
      : ({ ...raw, elements } as TBlock);
  });

/** The form field a condition's left operand names, `undefined` when the condition is about the whole element. */
export const getConditionFieldId = (meta: Readonly<Record<string, string>> | undefined): string | undefined =>
  meta?.fieldId;
