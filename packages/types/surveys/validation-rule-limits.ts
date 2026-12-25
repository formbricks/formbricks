import type { TValidationRule, TValidationRuleType } from "./validation-rules";

/**
 * The limits on relative date and ranking rules.
 *
 * Split from `./validation-rules`, which re-exports everything here, so the survey renderer can
 * import them without bundling zod (ENG-7995). Keep it zod-free.
 */

/**
 * Ten years. addWorkingDays steps one day at a time and these validators run on the server for
 * every response, so an unbounded amount from a typo or an API-created survey would block the
 * event loop. Exported so the editor's input caps at the same number the schema enforces, and so
 * the resolver can clamp params saved by paths that skip this schema (draft saves).
 */
export const MAX_RELATIVE_DATE_AMOUNT = 3650;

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
