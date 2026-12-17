import { describe, expect, test } from "vitest";
import type { TSurveyRankingElement } from "@formbricks/types/surveys/elements";
import type { TValidationRule } from "@formbricks/types/surveys/validation-rules";
import { getMaxRanked, selectionToRankingValue } from "./ranking";

const options = [
  { id: "a", label: "Price" },
  { id: "b", label: "Speed" },
  { id: "other", label: "Other" },
];

describe("selectionToRankingValue", () => {
  test("stores labels in rank order with the typed text in the Other slot", () => {
    expect(selectionToRankingValue(["b", "other", "a"], options, "other", "Integrations")).toEqual([
      "Speed",
      "Integrations",
      "Price",
    ]);
  });

  test("keeps an empty slot for a ranked Other with no text", () => {
    expect(selectionToRankingValue(["other"], options, "other", "")).toEqual([""]);
  });

  test("drops ids that match no option", () => {
    expect(selectionToRankingValue(["gone", "a"], options, "other", "")).toEqual(["Price"]);
  });
});

describe("getMaxRanked", () => {
  const ranking = (rules: TValidationRule[], logic: "and" | "or" = "and", optionCount = 4) =>
    ({
      id: "brands",
      type: "ranking",
      headline: { default: "Rank" },
      required: false,
      choices: Array.from({ length: optionCount }, (_, index) => ({
        id: `c${String(index)}`,
        label: { default: `Option ${String(index)}` },
      })),
      ...(rules.length ? { validation: { rules, logic } } : {}),
    }) as unknown as TSurveyRankingElement;
  const maxRule: TValidationRule = { id: "max", type: "maxRanked", params: { max: 3 } };
  const minRule: TValidationRule = { id: "min", type: "minRanked", params: { min: 1 } };

  test("is the Maximum ranked rule's max, whatever the rules' logic", () => {
    expect(getMaxRanked(ranking([maxRule]))).toBe(3);
    expect(getMaxRanked(ranking([minRule, maxRule], "and"))).toBe(3);
    expect(getMaxRanked(ranking([minRule, maxRule], "or"))).toBe(3);
  });

  test("is undefined without a Maximum ranked rule", () => {
    expect(getMaxRanked(ranking([]))).toBeUndefined();
    expect(getMaxRanked(ranking([minRule]))).toBeUndefined();
  });

  test("caps nothing when the survey schema would refuse the rule", () => {
    expect(getMaxRanked(ranking([{ id: "max", type: "maxRanked", params: { max: 1.5 } }]))).toBeUndefined();
    expect(getMaxRanked(ranking([maxRule], "and", 2))).toBeUndefined();
    expect(getMaxRanked(ranking([{ id: "all", type: "rankAll", params: {} }, maxRule]))).toBeUndefined();
  });
});
