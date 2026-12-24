import { describe, expect, test } from "vitest";
import type { TConditionGroup } from "./logic";
import { evaluateConditionGroup, evaluateUnansweredCondition } from "./logic-evaluation";

const condition = (id: string) => ({
  id,
  leftOperand: { type: "element" as const, value: "q1" },
  operator: "isSubmitted" as const,
});

describe("evaluateConditionGroup", () => {
  test("an empty group is true whatever its connector: it reads and runs as 'Always'", () => {
    const never = () => false;

    expect(evaluateConditionGroup({ id: "g", connector: "and", conditions: [] }, never)).toBe(true);
    expect(evaluateConditionGroup({ id: "g", connector: "or", conditions: [] }, never)).toBe(true);
  });

  test("an 'any' group needs one true condition, an 'all' group every one", () => {
    const group = (connector: "and" | "or"): TConditionGroup => ({
      id: "g",
      connector,
      conditions: [condition("yes"), condition("no")],
    });
    const isYes = (item: { id: string }) => item.id === "yes";

    expect(evaluateConditionGroup(group("or"), isYes)).toBe(true);
    expect(evaluateConditionGroup(group("and"), isYes)).toBe(false);
  });
});

describe("evaluateUnansweredCondition on a form field", () => {
  const onField = (operator: "isSkipped" | "equals") => ({
    id: "c",
    leftOperand: { type: "element" as const, value: "form", meta: { fieldId: "name" } },
    operator,
  });
  const isPassed = () => true;

  test("a field left empty reads as unanswered although the form was filled in", () => {
    expect(evaluateUnansweredCondition(onField("isSkipped"), { form: { site: "x" } }, isPassed)).toBe(true);
    expect(evaluateUnansweredCondition(onField("equals"), { form: { site: "x" } }, isPassed)).toBe(false);
  });

  test("a filled field is left to the comparison", () => {
    expect(evaluateUnansweredCondition(onField("equals"), { form: { name: "x" } }, isPassed)).toBeUndefined();
  });
});
