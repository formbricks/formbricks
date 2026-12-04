/**
 * ReDoS-safe checks for the formats an open text question can ask for (email, URL, phone). One
 * source for the survey renderer (`packages/surveys` validation) and the Pre-select answer value check
 * (`preselect-answer.ts`), so a value the check accepts is one the respondent can submit.
 * They avoid Zod to keep the surveys bundle lightweight.
 */

/**
 * Validate email address using a ReDoS-safe regex
 * Matches Zod's/HTML5's permissive behavior while avoiding nested quantifiers
 */
export const validateEmail = (email: string): boolean => {
  // ReDoS-safe email validation regex that closely matches Zod's/HTML5's permissive behavior.
  // This avoids "super-linear runtime" warnings by sticking to specific allowed characters
  // rather than negated character classes where possible, and avoiding nested quantifiers.
  const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
  return emailRegex.test(email);
};

/**
 * Validate URL using the URL constructor
 */
export const validateUrl = (url: string): boolean => {
  try {
    // Use URL constructor for validation
    new URL(url);
    return true;
  } catch {
    return false;
  }
};

/**
 * Validate phone number using a ReDoS-safe regex
 * Matches the pattern: must start with digit or +, end with digit
 */
export const validatePhone = (phone: string): boolean => {
  // Match the same pattern: must start with digit or +, end with digit
  // ReDoS safe: Avoids nested repetition.
  const phoneRegex = /^[\d+][\d+\- ]*\d$/;
  return phoneRegex.test(phone);
};
