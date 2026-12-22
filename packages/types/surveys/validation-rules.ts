import { z } from "zod";
import { getSafeLinkUrlIssue } from "../common";

// Field types for field-specific validation (address and contact info elements)
export const ZAddressField = z.enum(["addressLine1", "addressLine2", "city", "state", "zip", "country"]);
export type TAddressField = z.infer<typeof ZAddressField>;

export const ZContactInfoField = z.enum(["firstName", "lastName", "email", "phone", "company"]);
export type TContactInfoField = z.infer<typeof ZContactInfoField>;

// Union type for all possible field types
export const ZValidationRuleField = z.union([ZAddressField, ZContactInfoField]);
export type TValidationRuleField = z.infer<typeof ZValidationRuleField>;

// Validation rule type enum - extensible for future rule types
export const ZValidationRuleType = z.enum([
  // Text/OpenText rules
  "minLength",
  "maxLength",
  "pattern",
  "email",
  "url",
  "phone",
  "equals",
  "doesNotEqual",
  "contains",
  "doesNotContain",

  // Numeric rules (for OpenText inputType=number)
  "minValue",
  "maxValue",
  "isGreaterThan",
  "isLessThan",

  // Selection rules (MultiSelect)
  "minSelections",
  "maxSelections",

  // Ranking rules
  "minRanked",
  "maxRanked",
  "rankAll",

  // Matrix rules
  "minRowsAnswered",
  "answerAllRows",

  // Date rules
  "isLaterThan",
  "isEarlierThan",
  "isBetween",
  "isNotBetween",

  // File upload rules
  "fileExtensionIs",
  "fileExtensionIsNot",
]);

export type TValidationRuleType = z.infer<typeof ZValidationRuleType>;

// Rule params - union for type-safe params per rule type (type is now at rule level)
export const ZValidationRuleParamsMinLength = z.object({
  min: z.number().min(0),
});

export const ZValidationRuleParamsMaxLength = z.object({
  max: z.number().min(1),
});

export const ZValidationRuleParamsPattern = z.object({
  pattern: z.string().min(1),
  flags: z.string().optional(),
});

// Use strict() to prevent these empty objects from matching any object in unions
// Without strict(), z.object({}) is non-strict and accepts extra properties, defeating union discrimination
export const ZValidationRuleParamsEmail = z.strictObject({});

export const ZValidationRuleParamsUrl = z.strictObject({});

export const ZValidationRuleParamsPhone = z.strictObject({});

export const ZValidationRuleParamsMinValue = z.object({
  min: z.number(),
});

export const ZValidationRuleParamsMaxValue = z.object({
  max: z.number(),
});

export const ZValidationRuleParamsMinSelections = z.object({
  min: z.number().min(1),
});

export const ZValidationRuleParamsMaxSelections = z.object({
  max: z.number().min(1),
});

export const ZValidationRuleParamsEquals = z.object({
  value: z.string(),
});

export const ZValidationRuleParamsDoesNotEqual = z.object({
  value: z.string(),
});

export const ZValidationRuleParamsContains = z.object({
  value: z.string(),
});

export const ZValidationRuleParamsDoesNotContain = z.object({
  value: z.string(),
});

export const ZValidationRuleParamsIsGreaterThan = z.object({
  min: z.number(),
});

export const ZValidationRuleParamsIsLessThan = z.object({
  max: z.number(),
});

// Relative date bounds - offsets counted from the date the survey is answered, so a rolling
// window ("no earlier than 3 days ago") stays correct without anyone editing the survey.
// Mirrors the {amount, unit} shape already used by segment relative-date filters.
export const ZRelativeDateUnit = z.enum(["calendarDays", "workingDays"]);
export type TRelativeDateUnit = z.infer<typeof ZRelativeDateUnit>;

export const ZRelativeDateDirection = z.enum(["before", "after"]);
export type TRelativeDateDirection = z.infer<typeof ZRelativeDateDirection>;

/**
 * Ten years. addWorkingDays steps one day at a time and these validators run on the server for
 * every response, so an unbounded amount from a typo or an API-created survey would block the
 * event loop. Exported so the editor's input caps at the same number the schema enforces, and so
 * the resolver can clamp params saved by paths that skip this schema (draft saves).
 */
export const MAX_RELATIVE_DATE_AMOUNT = 3650;

export const ZRelativeDateBound = z.object({
  amount: z.number().int().min(0).max(MAX_RELATIVE_DATE_AMOUNT),
  unit: ZRelativeDateUnit,
  direction: ZRelativeDateDirection,
});

export type TRelativeDateBound = z.infer<typeof ZRelativeDateBound>;

// Date rule params come in two shapes: a fixed calendar date (the original shape, unchanged so
// existing surveys keep parsing) or a bound relative to the response date.
export const ZValidationRuleParamsIsLaterThanFixed = z.object({
  date: z.string(), // YYYY-MM-DD format
});

export const ZValidationRuleParamsIsLaterThanRelative = z.object({
  relative: ZRelativeDateBound,
});

export const ZValidationRuleParamsIsLaterThan = z.union([
  ZValidationRuleParamsIsLaterThanFixed,
  ZValidationRuleParamsIsLaterThanRelative,
]);

export const ZValidationRuleParamsIsEarlierThanFixed = z.object({
  date: z.string(), // YYYY-MM-DD format
});

export const ZValidationRuleParamsIsEarlierThanRelative = z.object({
  relative: ZRelativeDateBound,
});

export const ZValidationRuleParamsIsEarlierThan = z.union([
  ZValidationRuleParamsIsEarlierThanFixed,
  ZValidationRuleParamsIsEarlierThanRelative,
]);

export const ZValidationRuleParamsIsBetweenFixed = z.object({
  startDate: z.string(), // YYYY-MM-DD format
  endDate: z.string(), // YYYY-MM-DD format
});

// Both bounds are relative or both are fixed - mixing the two in one rule is not supported.
export const ZValidationRuleParamsIsBetweenRelative = z.object({
  relativeStart: ZRelativeDateBound,
  relativeEnd: ZRelativeDateBound,
});

export const ZValidationRuleParamsIsBetween = z.union([
  ZValidationRuleParamsIsBetweenFixed,
  ZValidationRuleParamsIsBetweenRelative,
]);

export const ZValidationRuleParamsIsNotBetweenFixed = z.object({
  startDate: z.string(), // YYYY-MM-DD format
  endDate: z.string(), // YYYY-MM-DD format
});

export const ZValidationRuleParamsIsNotBetweenRelative = z.object({
  relativeStart: ZRelativeDateBound,
  relativeEnd: ZRelativeDateBound,
});

export const ZValidationRuleParamsIsNotBetween = z.union([
  ZValidationRuleParamsIsNotBetweenFixed,
  ZValidationRuleParamsIsNotBetweenRelative,
]);

export const ZValidationRuleParamsMinRanked = z.object({
  min: z.number().min(1),
});

// A cap on how many options a respondent ranks ("rank up to 3"). Whole numbers only: the respondent
// view blocks ranking once this many are ranked, and a fraction would never be reached exactly.
export const ZValidationRuleParamsMaxRanked = z.object({
  max: z.number().int().min(1),
});

export const ZValidationRuleParamsRankAll = z.strictObject({});
export const ZValidationRuleParamsAnswerAllRows = z.strictObject({});

export const ZValidationRuleParamsMinRowsAnswered = z.object({
  min: z.number().min(1),
});

// File upload rule params
export const ZValidationRuleParamsFileExtensionIs = z.object({
  extensions: z.array(z.string()).min(1),
});

export const ZValidationRuleParamsFileExtensionIsNot = z.object({
  extensions: z.array(z.string()).min(1),
});

// Union of all params types
export const ZValidationRuleParams = z.union([
  ZValidationRuleParamsMinLength,
  ZValidationRuleParamsMaxLength,
  ZValidationRuleParamsPattern,
  ZValidationRuleParamsEmail,
  ZValidationRuleParamsUrl,
  ZValidationRuleParamsPhone,
  ZValidationRuleParamsEquals,
  ZValidationRuleParamsDoesNotEqual,
  ZValidationRuleParamsContains,
  ZValidationRuleParamsDoesNotContain,
  ZValidationRuleParamsMinValue,
  ZValidationRuleParamsMaxValue,
  ZValidationRuleParamsIsGreaterThan,
  ZValidationRuleParamsIsLessThan,
  ZValidationRuleParamsMinSelections,
  ZValidationRuleParamsMaxSelections,
  ZValidationRuleParamsIsLaterThanFixed,
  ZValidationRuleParamsIsLaterThanRelative,
  ZValidationRuleParamsIsEarlierThanFixed,
  ZValidationRuleParamsIsEarlierThanRelative,
  ZValidationRuleParamsIsBetweenFixed,
  ZValidationRuleParamsIsBetweenRelative,
  ZValidationRuleParamsIsNotBetweenFixed,
  ZValidationRuleParamsIsNotBetweenRelative,
  ZValidationRuleParamsMinRanked,
  ZValidationRuleParamsMaxRanked,
  ZValidationRuleParamsRankAll,
  ZValidationRuleParamsMinRowsAnswered,
  ZValidationRuleParamsAnswerAllRows,
  ZValidationRuleParamsFileExtensionIs,
  ZValidationRuleParamsFileExtensionIsNot,
]);

export type TValidationRuleParams = z.infer<typeof ZValidationRuleParams>;

// Extract specific param types for validators
export type TValidationRuleParamsMinLength = z.infer<typeof ZValidationRuleParamsMinLength>;
export type TValidationRuleParamsMaxLength = z.infer<typeof ZValidationRuleParamsMaxLength>;
export type TValidationRuleParamsPattern = z.infer<typeof ZValidationRuleParamsPattern>;
export type TValidationRuleParamsEmail = z.infer<typeof ZValidationRuleParamsEmail>;
export type TValidationRuleParamsUrl = z.infer<typeof ZValidationRuleParamsUrl>;
export type TValidationRuleParamsPhone = z.infer<typeof ZValidationRuleParamsPhone>;
export type TValidationRuleParamsMinValue = z.infer<typeof ZValidationRuleParamsMinValue>;
export type TValidationRuleParamsMaxValue = z.infer<typeof ZValidationRuleParamsMaxValue>;
export type TValidationRuleParamsMinSelections = z.infer<typeof ZValidationRuleParamsMinSelections>;
export type TValidationRuleParamsMaxSelections = z.infer<typeof ZValidationRuleParamsMaxSelections>;
export type TValidationRuleParamsEquals = z.infer<typeof ZValidationRuleParamsEquals>;
export type TValidationRuleParamsDoesNotEqual = z.infer<typeof ZValidationRuleParamsDoesNotEqual>;
export type TValidationRuleParamsContains = z.infer<typeof ZValidationRuleParamsContains>;
export type TValidationRuleParamsDoesNotContain = z.infer<typeof ZValidationRuleParamsDoesNotContain>;
export type TValidationRuleParamsIsGreaterThan = z.infer<typeof ZValidationRuleParamsIsGreaterThan>;
export type TValidationRuleParamsIsLessThan = z.infer<typeof ZValidationRuleParamsIsLessThan>;
export type TValidationRuleParamsIsLaterThanFixed = z.infer<typeof ZValidationRuleParamsIsLaterThanFixed>;
export type TValidationRuleParamsIsLaterThanRelative = z.infer<
  typeof ZValidationRuleParamsIsLaterThanRelative
>;
export type TValidationRuleParamsIsLaterThan = z.infer<typeof ZValidationRuleParamsIsLaterThan>;
export type TValidationRuleParamsIsEarlierThanFixed = z.infer<typeof ZValidationRuleParamsIsEarlierThanFixed>;
export type TValidationRuleParamsIsEarlierThanRelative = z.infer<
  typeof ZValidationRuleParamsIsEarlierThanRelative
>;
export type TValidationRuleParamsIsEarlierThan = z.infer<typeof ZValidationRuleParamsIsEarlierThan>;
export type TValidationRuleParamsIsBetweenFixed = z.infer<typeof ZValidationRuleParamsIsBetweenFixed>;
export type TValidationRuleParamsIsBetweenRelative = z.infer<typeof ZValidationRuleParamsIsBetweenRelative>;
export type TValidationRuleParamsIsBetween = z.infer<typeof ZValidationRuleParamsIsBetween>;
export type TValidationRuleParamsIsNotBetweenFixed = z.infer<typeof ZValidationRuleParamsIsNotBetweenFixed>;
export type TValidationRuleParamsIsNotBetweenRelative = z.infer<
  typeof ZValidationRuleParamsIsNotBetweenRelative
>;
export type TValidationRuleParamsIsNotBetween = z.infer<typeof ZValidationRuleParamsIsNotBetween>;
export type TValidationRuleParamsMinRanked = z.infer<typeof ZValidationRuleParamsMinRanked>;
export type TValidationRuleParamsMaxRanked = z.infer<typeof ZValidationRuleParamsMaxRanked>;
export type TValidationRuleParamsRankAll = z.infer<typeof ZValidationRuleParamsRankAll>;
export type TValidationRuleParamsMinRowsAnswered = z.infer<typeof ZValidationRuleParamsMinRowsAnswered>;
export type TValidationRuleParamsAnswerAllRows = z.infer<typeof ZValidationRuleParamsAnswerAllRows>;
export type TValidationRuleParamsFileExtensionIs = z.infer<typeof ZValidationRuleParamsFileExtensionIs>;
export type TValidationRuleParamsFileExtensionIsNot = z.infer<typeof ZValidationRuleParamsFileExtensionIsNot>;

// Validation rule stored on element - discriminated union with type at top level
// Field property is optional and used for address/contact info elements to target specific sub-fields
export const ZValidationRule = z.object({
  id: z.string(),
  type: ZValidationRuleType,
  params: ZValidationRuleParams,
  field: ZValidationRuleField.optional(),
});

export type TValidationRule = z.infer<typeof ZValidationRule>;

// Array of validation rules
export const ZValidationRules = z.array(ZValidationRule);
export type TValidationRules = z.infer<typeof ZValidationRules>;

// Applicable rules per element type - const arrays for type inference (must be defined before types)
const OPEN_TEXT_RULES = [
  "minLength",
  "maxLength",
  "pattern",
  "email",
  "url",
  "phone",
  "equals",
  "doesNotEqual",
  "contains",
  "doesNotContain",
  "minValue",
  "maxValue",
  "isGreaterThan",
  "isLessThan",
] as const;

const MULTIPLE_CHOICE_MULTI_RULES = ["minSelections", "maxSelections"] as const;
const PICTURE_SELECTION_RULES = ["minSelections", "maxSelections"] as const;
const DATE_RULES = ["isLaterThan", "isEarlierThan", "isBetween", "isNotBetween"] as const;
const MATRIX_RULES = ["minRowsAnswered", "answerAllRows"] as const;
const RANKING_RULES = ["minRanked", "maxRanked", "rankAll"] as const;
// Note: fileSizeAtLeast and fileSizeAtMost are not included because they cannot be validated
// from response URLs alone (responses only contain file URLs, not file metadata).
// File size validation happens client-side during upload via element.maxSizeInMB.
const FILE_UPLOAD_RULES = ["fileExtensionIs", "fileExtensionIsNot"] as const;
// Address and Contact Info can use text-based validation rules on specific fields
const ADDRESS_RULES = [
  "minLength",
  "maxLength",
  "pattern",
  "email",
  "url",
  "phone",
  "equals",
  "doesNotEqual",
  "contains",
  "doesNotContain",
] as const;
const CONTACT_INFO_RULES = [
  "minLength",
  "maxLength",
  "pattern",
  "email",
  "url",
  "phone",
  "equals",
  "doesNotEqual",
  "contains",
  "doesNotContain",
] as const;

// Applicable rules per element type
// Note: pictureSelection rules are handled dynamically in getAvailableRuleTypes based on allowMulti
export const APPLICABLE_RULES: Record<string, TValidationRuleType[]> = {
  openText: [...OPEN_TEXT_RULES],
  multipleChoiceMulti: [...MULTIPLE_CHOICE_MULTI_RULES],
  date: [...DATE_RULES],
  matrix: [...MATRIX_RULES],
  ranking: [...RANKING_RULES],
  fileUpload: [...FILE_UPLOAD_RULES],
  signature: [],
  pictureSelection: [...PICTURE_SELECTION_RULES],
  address: [...ADDRESS_RULES],
  contactInfo: [...CONTACT_INFO_RULES],
  // Per form field, narrowed by its input type as an open text question's rules are.
  formFields: [...OPEN_TEXT_RULES],
};

// Type helper to filter validation rules by allowed types
export type TValidationRuleForElementType<T extends TValidationRuleType> = Extract<
  TValidationRule,
  { type: T }
>;

// Type helper to get validation rules array for specific element type
export type TValidationRulesForElementType<T extends readonly TValidationRuleType[]> =
  TValidationRuleForElementType<T[number]>[];

// Specific validation rule types for each element type
export type TValidationRulesForOpenText = TValidationRulesForElementType<typeof OPEN_TEXT_RULES>;
export type TValidationRulesForMultipleChoiceMulti = TValidationRulesForElementType<
  typeof MULTIPLE_CHOICE_MULTI_RULES
>;
export type TValidationRulesForDate = TValidationRulesForElementType<typeof DATE_RULES>;
export type TValidationRulesForMatrix = TValidationRulesForElementType<typeof MATRIX_RULES>;
export type TValidationRulesForRanking = TValidationRulesForElementType<typeof RANKING_RULES>;
export type TValidationRulesForFileUpload = TValidationRulesForElementType<typeof FILE_UPLOAD_RULES>;
export type TValidationRulesForAddress = TValidationRulesForElementType<typeof ADDRESS_RULES>;
export type TValidationRulesForContactInfo = TValidationRulesForElementType<typeof CONTACT_INFO_RULES>;

// Validation error returned by evaluator
export interface TValidationError {
  ruleId: string;
  ruleType: TValidationRuleType;
  message: string;
  /** The form field the error is about, shown next to that field. Only on a Form fields element. */
  fieldId?: string;
}

// Validation result for a single element
export interface TValidationResult {
  valid: boolean;
  errors: TValidationError[];
}

// Error map for block-level validation (keyed by elementId)
export type TValidationErrorMap = Record<string, TValidationError[]>;

/**
 * Result of a validator check
 */
export interface TValidatorCheckResult {
  valid: boolean;
}

/**
 * Rule types that can't sit on one question together. Maximum ranked caps how many options are
 * ranked, which contradicts ranking them all. The editor stops offering one once the other is there,
 * and getMaxRankedIssues refuses the pair from any other source.
 */
export const MUTUALLY_EXCLUSIVE_RULE_TYPES: Partial<Record<TValidationRuleType, TValidationRuleType>> = {
  maxRanked: "rankAll",
  rankAll: "maxRanked",
};

/** Why a ranking question's Maximum ranked rule cannot be saved. */
export type TMaxRankedIssue =
  | "duplicate"
  | "notWholeNumber"
  | "withRankAll"
  | "belowMinRanked"
  | "aboveOptionCount";

/** One refused Maximum ranked rule: its index in the rules, why, and the minimum it fell below. */
interface TMaxRankedRuleIssue {
  ruleIndex: number;
  issue: TMaxRankedIssue;
  min?: number;
}

/**
 * The checks a Maximum ranked rule needs against the rest of its question: it caps how many options
 * are ranked, so it contradicts Rank all, must leave room for Minimum ranked, and must be reachable
 * with the options offered. Shared by the survey schema (create, PATCH, block routes, MCP), the
 * editor's inline message and the respondent view's cap, so all of them agree on a valid rule.
 */
export const getMaxRankedIssues = (rules: TValidationRule[], optionCount: number): TMaxRankedRuleIssue[] => {
  const ruleTypes = new Set(rules.map((rule) => rule.type));
  // The largest minimum: a question saved through the API may carry more than one Minimum ranked rule.
  const mins = rules.flatMap((rule) =>
    rule.type === "minRanked" && "min" in rule.params ? [rule.params.min] : []
  );
  const min = mins.length ? Math.max(...mins) : undefined;
  // One cap per question: the respondent view reads the first, so a second would be enforced only on submit.
  const firstMaxIndex = rules.findIndex((rule) => rule.type === "maxRanked");

  return rules.flatMap((rule, ruleIndex): TMaxRankedRuleIssue[] => {
    if (rule.type !== "maxRanked") return [];
    if (ruleIndex !== firstMaxIndex) return [{ ruleIndex, issue: "duplicate" }];
    const max = "max" in rule.params ? rule.params.max : undefined;
    const excluded = MUTUALLY_EXCLUSIVE_RULE_TYPES.maxRanked;

    if (max === undefined || !Number.isInteger(max) || max < 1)
      return [{ ruleIndex, issue: "notWholeNumber" }];
    if (excluded && ruleTypes.has(excluded)) return [{ ruleIndex, issue: "withRankAll" }];
    if (min !== undefined && max < min) return [{ ruleIndex, issue: "belowMinRanked", min }];
    if (max > optionCount) return [{ ruleIndex, issue: "aboveOptionCount" }];
    return [];
  });
};

/**
 * How many options a respondent may rank, or undefined when nothing caps it. A rule the survey schema
 * would refuse (see getMaxRankedIssues) caps nothing, so a malformed rule can't lock the question.
 */
export const getMaxRankedCap = (rules: TValidationRule[], optionCount: number): number | undefined => {
  const ruleIndex = rules.findIndex((rule) => rule.type === "maxRanked");
  if (ruleIndex === -1) return undefined;
  if (getMaxRankedIssues(rules, optionCount).some((entry) => entry.ruleIndex === ruleIndex)) return undefined;
  const { params } = rules[ruleIndex];
  return "max" in params ? params.max : undefined;
};

// Worded with the editor's labels, so API and MCP callers read the same rule names authors see.
export const MAX_RANKED_ISSUE_MESSAGES: Record<TMaxRankedIssue, string> = {
  duplicate: "A question can have only one Maximum options ranked rule",
  notWholeNumber: "Maximum options ranked must be a whole number of at least 1",
  withRankAll: "Maximum options ranked cannot be combined with Rank all options",
  belowMinRanked: "Maximum options ranked must be at least Minimum options ranked",
  aboveOptionCount: "Maximum options ranked cannot be more than the number of options",
};

interface TMaxRankedBlock {
  elements: { type: string; choices?: unknown[]; validation?: { rules: TValidationRule[] } }[];
}

/**
 * getMaxRankedIssues for every ranking question of a survey, at the path of the offending `max`. For the
 * write paths that skip `surveyRefinement` (v3 PATCH, the block routes, MCP), so they refuse the same
 * rules the editor and create do.
 */
export const getSurveyMaxRankedIssues = (
  blocks: readonly TMaxRankedBlock[]
): { path: (string | number)[]; message: string }[] =>
  blocks.flatMap((block, blockIndex) =>
    block.elements.flatMap((element, elementIndex) => {
      if (element.type !== "ranking" || !element.validation) return [];
      return getMaxRankedIssues(element.validation.rules, element.choices?.length ?? 0).map(
        ({ ruleIndex, issue }) => ({
          path: [
            "blocks",
            blockIndex,
            "elements",
            elementIndex,
            "validation",
            "rules",
            ruleIndex,
            "params",
            "max",
          ],
          message: MAX_RANKED_ISSUE_MESSAGES[issue],
        })
      );
    })
  );

interface TCtaUrlBlock {
  elements: { type: string; buttonExternal?: boolean; buttonUrl?: string }[];
}

/**
 * A malformed CTA button URL for every external CTA button, at the path of its `buttonUrl`. Same check
 * as the `getZSafeUrl` refinement the survey schema runs, for the write paths that skip `surveyRefinement`
 * (v3 PATCH, the block routes, MCP), so every path refuses the same links. The required-but-empty case
 * stays with the element schema and `surveyRefinement`.
 */
export const getSurveyCtaUrlIssues = (
  blocks: readonly TCtaUrlBlock[]
): { path: (string | number)[]; message: string }[] =>
  blocks.flatMap((block, blockIndex) =>
    block.elements.flatMap((element, elementIndex) => {
      if (element.type !== "cta" || !element.buttonExternal || !element.buttonUrl?.trim()) return [];
      const message = getSafeLinkUrlIssue(element.buttonUrl);
      return message
        ? [{ path: ["blocks", blockIndex, "elements", elementIndex, "buttonUrl"], message }]
        : [];
    })
  );
