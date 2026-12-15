import { describe, expect, test } from "vitest";
import {
  MUTUALLY_EXCLUSIVE_RULE_TYPES,
  type TValidationRule,
  getMaxRankedCap,
  getMaxRankedIssues,
  getSurveyCtaUrlIssues,
  getSurveyMaxRankedIssues,
} from "./validation-rules";

const min = (value: number): TValidationRule => ({ id: "min", type: "minRanked", params: { min: value } });
const max = (value: number, id = "max"): TValidationRule => ({
  id,
  type: "maxRanked",
  params: { max: value },
});
const rankAll: TValidationRule = { id: "all", type: "rankAll", params: {} };

describe("getMaxRankedIssues (ENG-7428)", () => {
  test("accepts a Maximum ranked between Minimum ranked and the number of options", () => {
    expect(getMaxRankedIssues([min(1), max(3)], 8)).toEqual([]);
    expect(getMaxRankedIssues([min(3), max(3)], 3)).toEqual([]);
  });

  test("names each refused rule by its index, with the minimum it fell below", () => {
    expect(getMaxRankedIssues([min(3), max(2)], 8)).toEqual([
      { ruleIndex: 1, issue: "belowMinRanked", min: 3 },
    ]);
    expect(getMaxRankedIssues([max(9)], 8)).toEqual([{ ruleIndex: 0, issue: "aboveOptionCount" }]);
    expect(getMaxRankedIssues([rankAll, max(3)], 8)).toEqual([{ ruleIndex: 1, issue: "withRankAll" }]);
  });

  test("refuses a Maximum ranked that is missing, fractional or below 1", () => {
    const missing: TValidationRule = { id: "max", type: "maxRanked", params: {} };
    for (const rule of [missing, max(1.5), max(0)]) {
      expect(getMaxRankedIssues([rule], 8)).toEqual([{ ruleIndex: 0, issue: "notWholeNumber" }]);
    }
  });

  test("checks Maximum ranked against the largest of several Minimum ranked rules", () => {
    const secondMin: TValidationRule = { id: "min2", type: "minRanked", params: { min: 4 } };
    expect(getMaxRankedIssues([min(1), secondMin, max(3)], 8)).toEqual([
      { ruleIndex: 2, issue: "belowMinRanked", min: 4 },
    ]);
    expect(getMaxRankedCap([min(1), secondMin, max(3)], 8)).toBeUndefined();
  });

  test("refuses a second Maximum ranked rule on one question", () => {
    expect(getMaxRankedIssues([max(3), max(1, "max2")], 8)).toEqual([{ ruleIndex: 1, issue: "duplicate" }]);
  });

  test("ignores questions without a Maximum ranked rule", () => {
    expect(getMaxRankedIssues([min(9), rankAll], 2)).toEqual([]);
  });

  test("keeps Maximum ranked and Rank all exclusive in both directions", () => {
    expect(MUTUALLY_EXCLUSIVE_RULE_TYPES.maxRanked).toBe("rankAll");
    expect(MUTUALLY_EXCLUSIVE_RULE_TYPES.rankAll).toBe("maxRanked");
  });
});

describe("getMaxRankedCap", () => {
  test("is the max of a valid Maximum ranked rule", () => {
    expect(getMaxRankedCap([min(1), max(3)], 8)).toBe(3);
  });

  test("is undefined without a rule, or when the schema would refuse it", () => {
    expect(getMaxRankedCap([min(1)], 8)).toBeUndefined();
    expect(getMaxRankedCap([max(9)], 8)).toBeUndefined();
    expect(getMaxRankedCap([rankAll, max(3)], 8)).toBeUndefined();
  });
});

describe("getSurveyMaxRankedIssues", () => {
  const choices = (count: number) => Array.from({ length: count }, (_, index) => ({ id: String(index) }));

  test("reports each refused rule at the path of its max, across blocks", () => {
    const blocks = [
      { elements: [{ type: "openText" }] },
      {
        elements: [
          { type: "ranking", choices: choices(4), validation: { rules: [min(1), max(3)] } },
          { type: "ranking", choices: choices(4), validation: { rules: [min(3), max(2)] } },
        ],
      },
    ];

    expect(getSurveyMaxRankedIssues(blocks)).toEqual([
      {
        path: ["blocks", 1, "elements", 1, "validation", "rules", 1, "params", "max"],
        message: "Maximum options ranked must be at least Minimum options ranked",
      },
    ]);
  });

  test("skips rankings without validation and other question types", () => {
    const blocks = [
      {
        elements: [
          { type: "ranking", choices: choices(2) },
          { type: "multipleChoiceMulti", choices: choices(2), validation: { rules: [max(9)] } },
        ],
      },
    ];
    expect(getSurveyMaxRankedIssues(blocks)).toEqual([]);
  });
});

describe("getSurveyCtaUrlIssues (ENG-2586)", () => {
  test("reports a malformed external CTA button URL at its path, across blocks", () => {
    const blocks = [
      { elements: [{ type: "openText" }] },
      {
        elements: [
          { type: "cta", buttonExternal: false, buttonUrl: "tel:call-us" },
          { type: "cta", buttonExternal: true, buttonUrl: "https://example.com" },
          { type: "cta", buttonExternal: true, buttonUrl: "tel:call-us" },
        ],
      },
    ];

    expect(getSurveyCtaUrlIssues(blocks)).toEqual([
      {
        path: ["blocks", 1, "elements", 2, "buttonUrl"],
        message: "tel: link must include a valid phone number",
      },
    ]);
  });

  test("skips internal CTAs and those whose required URL is still empty", () => {
    const blocks = [
      {
        elements: [
          { type: "cta", buttonExternal: true },
          { type: "cta", buttonExternal: true, buttonUrl: "   " },
        ],
      },
    ];
    expect(getSurveyCtaUrlIssues(blocks)).toEqual([]);
  });

  test("refuses recall tokens in CTA URLs, which the runtime never resolves", () => {
    const blocks = [
      {
        elements: [
          {
            type: "cta",
            buttonExternal: true,
            buttonUrl: "https://example.com/?name=#recall:name/fallback:JohnnbspDoe#",
          },
          { type: "cta", buttonExternal: true, buttonUrl: "mailto:#recall:email/fallback:hi@example.com#" },
          {
            type: "cta",
            buttonExternal: true,
            buttonUrl: "mailto:%23recall:email/fallback:hi@example.com%23",
          },
          { type: "cta", buttonExternal: true, buttonUrl: "tel:#recall:phone/fallback:+15551234567#" },
          { type: "cta", buttonExternal: true, buttonUrl: "https://#recall:url/fallback:example.com#" },
        ],
      },
    ];
    expect(getSurveyCtaUrlIssues(blocks)).toEqual(
      [0, 1, 2, 3, 4].map((index) => ({
        path: ["blocks", 0, "elements", index, "buttonUrl"],
        message: "URL must not contain a recall value",
      }))
    );
  });
});
