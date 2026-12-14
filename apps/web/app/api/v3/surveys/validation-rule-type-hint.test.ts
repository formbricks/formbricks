import { describe, expect, test } from "vitest";
import { APPLICABLE_RULES } from "@formbricks/types/surveys/validation-rules";
import { unknownValidationRuleTypeReason } from "./validation-rule-type-hint";

describe("unknownValidationRuleTypeReason (ENG-7264)", () => {
  test("leaves a known rule type, and anything that is not a rule, to the schema", () => {
    expect(unknownValidationRuleTypeReason({ type: "minLength" }, "openText")).toBeUndefined();
    expect(unknownValidationRuleTypeReason("minLength", "openText")).toBeUndefined();
    expect(unknownValidationRuleTypeReason({ type: 3 }, "openText")).toBeUndefined();
  });

  test("names the rules the element type takes", () => {
    expect(unknownValidationRuleTypeReason({ type: "maxRanks" }, "ranking")).toBe(
      `Unknown validation rule type 'maxRanks'. A ranking element takes: ${APPLICABLE_RULES.ranking.join(", ")}`
    );
  });

  test("lists every rule type when the element type is unknown", () => {
    expect(unknownValidationRuleTypeReason({ type: "nope" }, "notAType")).toMatch(
      /^Unknown validation rule type 'nope'\. Rule types: .*minLength/
    );
  });

  test("says when the element type takes no rules", () => {
    const none = Object.entries(APPLICABLE_RULES).find(([, rules]) => rules.length === 0)?.[0];
    expect(none).toBeDefined();
    if (!none) return;
    expect(unknownValidationRuleTypeReason({ type: "nope" }, none)).toBe(
      `Unknown validation rule type 'nope'. A ${none} element takes no validation rules`
    );
  });

  test("cuts a long type in the echo", () => {
    const reason = unknownValidationRuleTypeReason({ type: "x".repeat(500) }, "openText");
    expect(reason).toContain(`'${"x".repeat(64)}…'`);
    expect(reason).not.toContain("x".repeat(65));
  });
});
