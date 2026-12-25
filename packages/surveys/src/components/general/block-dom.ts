import { type TResponseData } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { type TSurveyElement, type TSurveyRankingElement } from "@formbricks/types/surveys/elements";

const INVALID_CONTROL_SELECTOR = ["input", "textarea", "select"]
  .map((tag) => `${tag}[aria-invalid="true"]:not([tabindex="-1"]):not(:disabled)`)
  .join(", ");

const FOCUSABLE_CONTROL_SELECTOR = [
  'input:not([type="hidden"]):not([tabindex="-1"]):not(:disabled)',
  "textarea:not(:disabled)",
  "select:not(:disabled)",
  "button:not(:disabled)",
  '[tabindex="0"]:not(a)',
].join(", ");

export const focusFirstControl = (root: HTMLElement, preferInvalid = false): void => {
  const invalidTarget = preferInvalid ? root.querySelector<HTMLElement>(INVALID_CONTROL_SELECTOR) : null;
  const target = invalidTarget ?? root.querySelector<HTMLElement>(FOCUSABLE_CONTROL_SELECTOR);
  target?.focus({ preventScroll: true });
};

/**
 * Brings a question's first error into view and moves focus to it. A question with several labelled inputs
 * can be taller than the window, so it scrolls to the first invalid one, label included; any other question
 * scrolls to its input area, not the headline. Call it once `aria-invalid` is in the DOM.
 */
export const revealFirstError = (form: HTMLElement): void => {
  const invalidField = form.querySelector(INVALID_CONTROL_SELECTOR)?.closest("[data-form-field]");
  const target = invalidField ?? form.querySelector("[data-element-input]") ?? form;
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  focusFirstControl(form, true);
};

const validateRankingElement = (
  element: TSurveyRankingElement,
  response: unknown,
  form: HTMLFormElement
): boolean => {
  const isRequired = element.required;
  const isValueArray = Array.isArray(response);
  const atLeastOneRanked = isValueArray && response.length >= 1;

  // If required: at least 1 option must be ranked
  if (isRequired && (!isValueArray || !atLeastOneRanked)) {
    form.requestSubmit();
    return false;
  }

  // If not required: allow partial ranking (some items ranked, some not)
  // No validation needed - user can proceed with any number of ranked items (including 0)

  return true;
};

const isEmptyResponse = (response: unknown): boolean => {
  return (
    response === undefined ||
    response === null ||
    response === "" ||
    (Array.isArray(response) && response.length === 0) ||
    (typeof response === "object" && !Array.isArray(response) && Object.keys(response).length === 0)
  );
};

export const validateElementForm = (
  element: TSurveyElement,
  form: HTMLFormElement,
  answers: TResponseData
): boolean => {
  const response = answers[element.id];

  if (element.type !== TSurveyElementTypeEnum.CTA && !form.checkValidity()) {
    form.requestSubmit();
    return false;
  }

  if (
    element.type === TSurveyElementTypeEnum.Address ||
    element.type === TSurveyElementTypeEnum.ContactInfo ||
    // Checked field by field by the evaluator before this runs.
    element.type === TSurveyElementTypeEnum.FormFields
  ) {
    return true;
  }

  // Custom validation for ranking questions
  if (element.type === TSurveyElementTypeEnum.Ranking && !validateRankingElement(element, response, form)) {
    return false;
  }

  // Custom validation for matrix questions
  if (element.type === TSurveyElementTypeEnum.Matrix) {
    // Required means at least 1 row must be answered
    if (element.required && (!response || Object.keys(response).length === 0)) {
      form.requestSubmit();
      return false;
    }
  }

  // For other element types, check if required fields are empty
  // CTA elements should not block navigation even if marked required (as they are informational)
  if (element.type !== TSurveyElementTypeEnum.CTA) {
    if (element.required && isEmptyResponse(response)) {
      form.requestSubmit();
      return false;
    }
  }

  return true;
};
