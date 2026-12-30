import { RESPONSE_LINK_ANSWERS_MAX_LENGTH, TResponseData } from "@formbricks/types/responses";
import { findElementByIdOrCode } from "@formbricks/types/surveys/element-lookup";
import {
  type TSurveyElement,
  TSurveyElementTypeEnum,
  type TSurveyFormField,
  type TSurveyFormFieldsElement,
} from "@formbricks/types/surveys/elements";
import { toFormFieldPath } from "@formbricks/types/surveys/form-fields";
import { FORBIDDEN_IDS, LINK_SURVEY_SYSTEM_PARAM_KEYS } from "@formbricks/types/surveys/link-survey-params";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";
import { parseNumber } from "./parsers";
import { transformElement } from "./transformers";
import { validateElement } from "./validators";

/** The form field a parameter names: by its path (`<question id>.<field id>`), else by its field code. */
const findFormFieldByPathOrCode = (
  elements: TSurveyElement[],
  name: string
): { element: TSurveyFormFieldsElement; field: TSurveyFormField; isPath: boolean } | undefined => {
  const forms = elements.filter((element) => element.type === TSurveyElementTypeEnum.FormFields);
  const fields = forms.flatMap((element) => element.fields.map((field) => ({ element, field })));
  const byPath = fields.find(({ element, field }) => toFormFieldPath(element.id, field.id) === name);
  if (byPath) return { ...byPath, isPath: true };
  const byCode = fields.find(({ field }) => field.code === name);
  return byCode && { ...byCode, isPath: false };
};

/**
 * Fills the one form field a parameter names. A field code never overwrites a value given by the path. A
 * number field takes a number only: its input shows any other text as empty and then refuses it.
 */
const prefillFormField = (
  prefillData: TResponseData,
  filledById: Set<string>,
  elements: TSurveyElement[],
  { name, value }: { name: string; value: string }
): void => {
  const match = findFormFieldByPathOrCode(elements, name);
  if (!match || value.trim() === "") return;
  const { element, field, isPath } = match;
  if (field.inputType === "number" && parseNumber(value) === null) return;
  const path = toFormFieldPath(element.id, field.id);
  if (!isPath && filledById.has(path)) return;
  const filledFields = prefillData[element.id] as Record<string, string> | undefined;
  prefillData[element.id] = { ...filledFields, [field.id]: value };
  if (isPath) filledById.add(path);
};

/**
 * Extract prefilled values from URL search parameters
 *
 * Supports prefilling for all survey element types with the following features:
 * - Single and multi-select values are an option ID, the option label or the answer code, looked up in
 *   that order (see `matchOption`), so ID and label links keep their meaning
 * - Comma-separated values for multi-select
 * - Picture selection takes 1-based image indices
 * - A Form fields question is filled one field at a time, by the field's path or its field code
 *
 * @param survey - The survey object containing blocks and elements
 * @param searchParams - URL search parameters (e.g., from useSearchParams() or new URLSearchParams())
 * @param languageId - Current language code for label matching
 * Each parameter name is a Question ID or, failing that, a question code (`?age=34`).
 *
 * @returns Object with element IDs as keys and prefilled values, or undefined if no valid prefills
 *
 * @example
 * // Single select with option ID
 * ?questionId=option-abc123
 *
 * // Single select with the answer code of an option, on a question coded `hello`
 * ?hello=2
 *
 * // Multi-select with labels
 * ?questionId=Option1,Option2,Option3
 *
 * // Multi-select with answer codes
 * ?questionId=1,2
 *
 * // NPS question
 * ?npsId=9
 *
 * // One form field, by its path or its field code
 * ?questionId.fieldId=Ada&q5_2=ada@example.com
 *
 * // Multiple questions
 * ?q1=answer1&q2=10&q3=option-xyz
 */
export const getPrefillValue = (
  survey: TSurvey,
  searchParams: URLSearchParams,
  languageId: string
): TResponseData | undefined => {
  const prefillData: TResponseData = {};
  const elements = getElementsFromBlocks(survey.blocks);
  // Elements filled through their Question ID param: a question-code param for the same question must
  // not overwrite them, whatever the order of the query string.
  const filledById = new Set<string>();

  searchParams.forEach((value, key) => {
    try {
      // Skip reserved parameter names
      if (FORBIDDEN_IDS.includes(key)) {
        return;
      }

      // Find matching element
      // The name is a Question ID first, then a question code (ADR 0021). A code never captures a
      // link system param such as `?lang=`.
      const isId = elements.some((el) => el.id === key);
      if (!isId && LINK_SURVEY_SYSTEM_PARAM_KEYS.has(key)) {
        return;
      }
      const element = findElementByIdOrCode(elements, key);
      if (!element) {
        prefillFormField(prefillData, filledById, elements, { name: key, value });
        return;
      }
      if (!isId && filledById.has(element.id)) {
        return;
      }

      // Validate the value for this element type (returns match data)
      const validationResult = validateElement(element, value, languageId);
      if (!validationResult.isValid) {
        return;
      }

      // Transform the value using pre-matched data from validation
      const transformedValue = transformElement(validationResult, value, languageId);
      prefillData[element.id] = transformedValue;
      if (isId) {
        filledById.add(element.id);
      }
    } catch (error) {
      // Catch any errors to prevent one bad prefill from breaking all prefills
      console.error(`[Prefill] Error processing prefill for ${key}:`, error);
    }
  });
  return Object.keys(prefillData).length > 0 ? prefillData : undefined;
};

const isQuestionParam = (elements: TSurveyElement[], name: string): boolean => {
  if (FORBIDDEN_IDS.includes(name)) return false;
  if (elements.some(({ id }) => id === name)) return true;
  if (LINK_SURVEY_SYSTEM_PARAM_KEYS.has(name)) return false;
  return Boolean(findElementByIdOrCode(elements, name) ?? findFormFieldByPathOrCode(elements, name));
};

/** The parameters that fill in an answer, submit it or choose the first page: for a link's first opening only. */
export const getFirstOpeningParams = (survey: TSurvey, searchParams: URLSearchParams): string[] => {
  const elements = getElementsFromBlocks(survey.blocks);
  return [
    ...[...searchParams.keys()].filter((name) => isQuestionParam(elements, name)),
    "skipPrefilled",
    "startAt",
  ];
};

/**
 * The parameters of the link that name a question, as the link spells them and in one order, or undefined when
 * none does. It tells a new click in an email embed from a reload of the same link (ADR 0124). Whether a value
 * fits its question is not checked: that depends on the page's language and on options the creator can rename.
 */
export const getLinkAnswers = (survey: TSurvey, searchParams: URLSearchParams): string | undefined => {
  const elements = getElementsFromBlocks(survey.blocks);
  const answers = new URLSearchParams(
    [...searchParams].filter(([name, value]) => value.trim() !== "" && isQuestionParam(elements, name))
  );
  answers.sort();
  return answers.toString().slice(0, RESPONSE_LINK_ANSWERS_MAX_LENGTH) || undefined;
};
