import { VARIABLE_ID, blockWith, jumpToNext, onElement, render } from "./__mocks__/logic-fixtures";
import { createId } from "@paralleldrive/cuid2";
import { describe, expect, test } from "vitest";
import type { TSingleCondition, TSurveyLogicConditionsOperator } from "@formbricks/types/surveys/logic";

const renderCondition = (condition: Omit<TSingleCondition, "id">) =>
  render(
    blockWith([
      {
        conditions: { id: createId(), connector: "and", conditions: [{ id: createId(), ...condition }] },
        actions: [jumpToNext],
      },
    ])
  );

describe("createLogicRenderer: conditions", () => {
  test.each<[TSurveyLogicConditionsOperator, Omit<TSingleCondition, "id" | "operator">, string]>([
    [
      "equals",
      { leftOperand: onElement("fruit"), rightOperand: { type: "static", value: "apple" } },
      "question “Headline of fruit” equals “Apple”",
    ],
    [
      "doesNotEqual",
      { leftOperand: onElement("fruit"), rightOperand: { type: "static", value: "pear" } },
      "question “Headline of fruit” does not equal “Pear”",
    ],
    [
      "contains",
      { leftOperand: onElement("comment"), rightOperand: { type: "static", value: "bug" } },
      "question “Headline of comment” contains “bug”",
    ],
    [
      "doesNotContain",
      { leftOperand: onElement("comment"), rightOperand: { type: "static", value: "bug" } },
      "question “Headline of comment” does not contain “bug”",
    ],
    [
      "startsWith",
      { leftOperand: onElement("comment"), rightOperand: { type: "static", value: "Hi" } },
      "question “Headline of comment” starts with “Hi”",
    ],
    [
      "doesNotStartWith",
      { leftOperand: onElement("comment"), rightOperand: { type: "static", value: "Hi" } },
      "question “Headline of comment” does not start with “Hi”",
    ],
    [
      "endsWith",
      { leftOperand: onElement("comment"), rightOperand: { type: "static", value: "!" } },
      "question “Headline of comment” ends with “!”",
    ],
    [
      "doesNotEndWith",
      { leftOperand: onElement("comment"), rightOperand: { type: "static", value: "!" } },
      "question “Headline of comment” does not end with “!”",
    ],
    ["isSubmitted", { leftOperand: onElement("comment") }, "question “Headline of comment” is submitted"],
    ["isSkipped", { leftOperand: onElement("comment") }, "question “Headline of comment” is skipped"],
    [
      "isGreaterThan",
      { leftOperand: onElement("score"), rightOperand: { type: "static", value: 8 } },
      "question “Headline of score” is greater than 8",
    ],
    [
      "isLessThan",
      { leftOperand: onElement("score"), rightOperand: { type: "static", value: 7 } },
      "question “Headline of score” is less than 7",
    ],
    [
      "isGreaterThanOrEqual",
      { leftOperand: onElement("score"), rightOperand: { type: "static", value: 9 } },
      "question “Headline of score” is greater than or equal to 9",
    ],
    [
      "isLessThanOrEqual",
      { leftOperand: onElement("score"), rightOperand: { type: "static", value: 6 } },
      "question “Headline of score” is less than or equal to 6",
    ],
    [
      "equalsOneOf",
      { leftOperand: onElement("fruit"), rightOperand: { type: "static", value: ["apple", "pear"] } },
      "question “Headline of fruit” equals one of “Apple”, “Pear”",
    ],
    [
      "includesAllOf",
      { leftOperand: onElement("toppings"), rightOperand: { type: "static", value: ["nuts", "cream"] } },
      "question “Headline of toppings” includes all of “Nuts”, “Cream”",
    ],
    [
      "includesOneOf",
      { leftOperand: onElement("toppings"), rightOperand: { type: "static", value: ["fudge"] } },
      "question “Headline of toppings” includes one of “Fudge”",
    ],
    [
      "doesNotIncludeOneOf",
      { leftOperand: onElement("toppings"), rightOperand: { type: "static", value: ["nuts", "fudge"] } },
      "question “Headline of toppings” includes none of “Nuts”, “Fudge”",
    ],
    [
      "doesNotIncludeAllOf",
      { leftOperand: onElement("toppings"), rightOperand: { type: "static", value: ["nuts", "cream"] } },
      "question “Headline of toppings” does not include all of “Nuts”, “Cream”",
    ],
    ["isClicked", { leftOperand: onElement("guide") }, "question “Headline of guide” is clicked"],
    ["isNotClicked", { leftOperand: onElement("guide") }, "question “Headline of guide” is not clicked"],
    ["isAccepted", { leftOperand: onElement("terms") }, "question “Headline of terms” is accepted"],
    [
      "isBefore",
      { leftOperand: onElement("when"), rightOperand: { type: "static", value: "2026-12-24" } },
      "question “Headline of when” is before “2026-12-24”",
    ],
    [
      "isAfter",
      { leftOperand: onElement("when"), rightOperand: { type: "static", value: "2026-01-01" } },
      "question “Headline of when” is after “2026-01-01”",
    ],
    ["isBooked", { leftOperand: onElement("meeting") }, "question “Headline of meeting” is booked"],
    [
      "isPartiallySubmitted",
      { leftOperand: onElement("grid") },
      "question “Headline of grid” is partially submitted",
    ],
    [
      "isCompletelySubmitted",
      { leftOperand: onElement("grid") },
      "question “Headline of grid” is completely submitted",
    ],
    ["isSet", { leftOperand: { type: "reserved", value: "country" } }, "Country is set"],
    ["isNotSet", { leftOperand: { type: "hiddenField", value: "plan" } }, "passed-in field Plan is not set"],
    ["isEmpty", { leftOperand: { type: "variable", value: VARIABLE_ID } }, "variable Total score is empty"],
    [
      "isNotEmpty",
      { leftOperand: { type: "hiddenField", value: "plan" } },
      "passed-in field Plan is not empty",
    ],
    [
      "isAnyOf",
      {
        leftOperand: { type: "hiddenField", value: "plan" },
        rightOperand: { type: "static", value: ["pro", "team"] },
      },
      "passed-in field Plan is one of “pro”, “team”",
    ],
  ])("states %s in plain words", (operator, operands, phrase) => {
    expect(renderCondition({ operator, ...operands })).toBe(
      `If ${phrase}, then jump to question “Headline of followup”.`
    );
  });

  test("names a matrix row and its column by their labels, a picture by its position", () => {
    expect(
      renderCondition({
        leftOperand: onElement("grid", { row: "0" }),
        operator: "equals",
        rightOperand: { type: "static", value: "1" },
      })
    ).toBe(
      "If question “Headline of grid”, row “Price” equals “Good”, then jump to question “Headline of followup”."
    );
    expect(
      renderCondition({
        leftOperand: onElement("pics"),
        operator: "includesOneOf",
        rightOperand: { type: "static", value: ["pic-b"] },
      })
    ).toBe(
      "If question “Headline of pics” includes one of “Picture 2”, then jump to question “Headline of followup”."
    );
  });

  test("names a form field by its label, or by its place while it has none", () => {
    const onField = (fieldId: string) =>
      renderCondition({
        leftOperand: onElement("org", { fieldId }),
        operator: "contains",
        rightOperand: { type: "static", value: "acme" },
      });

    expect(onField("name")).toContain(
      "If question “Headline of org”, field “Organization name” contains “acme”"
    );
    expect(onField("site")).toContain("If question “Headline of org”, field “Field 2” contains “acme”");
    // A field the question does not have leaves the question's own name.
    expect(onField("gone")).toContain("If question “Headline of org” contains “acme”");
  });

  test("compares against another question or field when the right side is one", () => {
    expect(
      renderCondition({
        leftOperand: onElement("score"),
        operator: "isGreaterThan",
        rightOperand: { type: "variable", value: VARIABLE_ID },
      })
    ).toBe(
      "If question “Headline of score” is greater than variable Total score, then jump to question “Headline of followup”."
    );
    expect(
      renderCondition({
        leftOperand: onElement("comment"),
        operator: "equals",
        rightOperand: { type: "element", value: "fruit" },
      })
    ).toBe(
      "If question “Headline of comment” equals question “Headline of fruit”, then jump to question “Headline of followup”."
    );
  });

  test("shows what the survey no longer has by its stored id instead of dropping it", () => {
    expect(
      renderCondition({
        leftOperand: onElement("fruit"),
        operator: "equals",
        rightOperand: { type: "static", value: "banana" },
      })
    ).toBe("If question “Headline of fruit” equals “banana”, then jump to question “Headline of followup”.");
    expect(renderCondition({ leftOperand: onElement("deleted"), operator: "isSubmitted" })).toBe(
      "If question deleted is submitted, then jump to question “Headline of followup”."
    );
  });

  test("joins conditions with their connector and puts nested groups of several in parentheses", () => {
    const isSubmitted = (id: string): TSingleCondition => ({
      id: createId(),
      leftOperand: onElement(id),
      operator: "isSubmitted",
    });

    expect(
      render(
        blockWith([
          {
            conditions: {
              id: createId(),
              connector: "and",
              conditions: [
                isSubmitted("fruit"),
                {
                  id: createId(),
                  connector: "or",
                  conditions: [isSubmitted("score"), isSubmitted("comment")],
                },
                { id: createId(), connector: "or", conditions: [isSubmitted("when")] },
              ],
            },
            actions: [jumpToNext],
          },
        ])
      )
    ).toBe(
      "If question “Headline of fruit” is submitted and (question “Headline of score” is submitted or question “Headline of comment” is submitted) and question “Headline of when” is submitted, then jump to question “Headline of followup”."
    );
  });

  test("states a rule without conditions as always applying", () => {
    expect(
      render(
        blockWith([
          { conditions: { id: createId(), connector: "and", conditions: [] }, actions: [jumpToNext] },
        ])
      )
    ).toBe("Always jump to question “Headline of followup”.");
  });
});
