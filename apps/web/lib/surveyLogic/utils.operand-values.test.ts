import { TWO_VARIABLES, mockSurvey } from "./__mocks__/utils-setup";
import { describe, expect, test } from "vitest";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { TResponseData, TResponseVariables } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TConditionGroup, TSingleCondition } from "@formbricks/types/surveys/logic";
import { TSurveyLogicAction } from "@formbricks/types/surveys/types";
import { createGroupFromResource, evaluateLogic, performActions } from "./utils";

describe("surveyLogic", () => {
  describe("matrix conditions by id (ENG-6934)", () => {
    // The rows and columns were reordered after the conditions were saved: the positions they stored
    // now point at Disney+ / Poor, the ids still at Netflix / Good.
    const reordered: TJsWorkspaceStateSurvey = {
      ...mockSurvey,
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "grid",
              type: TSurveyElementTypeEnum.Matrix,
              headline: { default: "Rate each service" },
              required: false,
              rows: [
                { id: "row_disney", label: { default: "Disney+" } },
                { id: "row_netflix", label: { default: "Netflix" } },
              ],
              columns: [
                { id: "col_good", label: { default: "Good" } },
                { id: "col_poor", label: { default: "Poor" } },
              ],
              shuffleOption: "none",
            },
          ],
        },
      ],
    };
    const data: TResponseData = { grid: { Netflix: "Good", "Disney+": "Poor" } };
    const netflixIsGood: TSingleCondition = {
      id: "netflixGood",
      leftOperand: { type: "element", value: "grid", meta: { row: "0", rowId: "row_netflix" } },
      operator: "equals",
      rightOperand: { type: "static", value: "1", columnId: "col_good" },
    };

    test("block logic reads the ids, which win over the stale positions", () => {
      expect(
        evaluateLogic(
          reordered,
          data,
          {},
          { id: "g", connector: "and", conditions: [netflixIsGood] },
          "default"
        )
      ).toBe(true);
    });

    test("a quota condition, evaluated as the quota evaluator builds it, reads the ids too", () => {
      const quotaLogic = { connector: "and" as const, conditions: [netflixIsGood] };

      expect(evaluateLogic(reordered, data, {}, { id: "quota", ...quotaLogic }, "default")).toBe(true);
    });

    test("an isAnyOf reads its column ids, and an unknown column id never matches", () => {
      const anyOf: TSingleCondition = {
        ...netflixIsGood,
        operator: "isAnyOf",
        rightOperand: { type: "static", value: ["1"], columnIds: ["col_good"] },
      };
      const unknown: TSingleCondition = {
        ...netflixIsGood,
        rightOperand: { type: "static", value: "0", columnId: "col_gone" },
      };

      expect(
        evaluateLogic(reordered, data, {}, { id: "g", connector: "and", conditions: [anyOf] }, "default")
      ).toBe(true);
      expect(
        evaluateLogic(reordered, data, {}, { id: "g", connector: "and", conditions: [unknown] }, "default")
      ).toBe(false);
    });

    test("an unknown row or column id never matches a negated operator either (P48)", () => {
      const notEqualsGone: TSingleCondition = {
        ...netflixIsGood,
        operator: "doesNotEqual",
        rightOperand: { type: "static", value: "0", columnId: "col_gone" },
      };
      const goneRowSkipped: TSingleCondition = {
        ...netflixIsGood,
        leftOperand: { type: "element", value: "grid", meta: { row: "0", rowId: "row_gone" } },
        operator: "isSkipped",
        rightOperand: undefined,
      };

      for (const condition of [notEqualsGone, goneRowSkipped]) {
        expect(
          evaluateLogic(
            reordered,
            data,
            {},
            { id: "g", connector: "and", conditions: [condition] },
            "default"
          )
        ).toBe(false);
      }
    });

    test("without ids, the positions are read as before", () => {
      const positionsOnly: TSingleCondition = {
        ...netflixIsGood,
        leftOperand: { type: "element", value: "grid", meta: { row: "0" } },
        rightOperand: { type: "static", value: "1" },
      };

      // Row 0 is now Disney+, answered Poor (column 1).
      expect(
        evaluateLogic(
          reordered,
          data,
          {},
          { id: "g", connector: "and", conditions: [positionsOnly] },
          "default"
        )
      ).toBe(true);
    });
  });

  test("getRightOperandValue handles different data types and sources", () => {
    const surveyWithVars: TJsWorkspaceStateSurvey = {
      ...mockSurvey,
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            ...mockSurvey.blocks[0].elements,
            {
              id: "question1",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "Question 1" },
              required: true,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ],
        },
      ],
      questions: [],
      variables: TWO_VARIABLES,
      embeddedFields: embeddedFieldsFromLegacyInput({ variables: TWO_VARIABLES }),
    };

    const vars: TResponseVariables = {
      numVar: 10,
      textVar: "world",
    };

    // Test with different rightOperand types
    const staticCondition: TSingleCondition = {
      id: "staticCond",
      leftOperand: { type: "hiddenField", value: "f" },
      operator: "equals",
      rightOperand: { type: "static", value: "test" },
    };

    const questionCondition: TSingleCondition = {
      id: "questionCond",
      leftOperand: { type: "hiddenField", value: "f" },
      operator: "equals",
      rightOperand: { type: "element", value: "question1" },
    };

    const variableCondition: TSingleCondition = {
      id: "varCond",
      leftOperand: { type: "hiddenField", value: "f" },
      operator: "equals",
      rightOperand: { type: "variable", value: "textVar" },
    };

    const hiddenFieldCondition: TSingleCondition = {
      id: "hiddenFieldCond",
      leftOperand: { type: "hiddenField", value: "f" },
      operator: "equals",
      rightOperand: { type: "hiddenField", value: "hiddenField1" },
    };

    const unknownTypeCondition: TSingleCondition = {
      id: "unknownCond",
      leftOperand: { type: "hiddenField", value: "f" },
      operator: "equals",
      rightOperand: { type: "unknown" as unknown as "hiddenField", value: "x" },
    };

    expect(
      evaluateLogic(
        surveyWithVars,
        { f: "test" },
        vars,
        { id: "g", connector: "and", conditions: [staticCondition] },
        "en"
      )
    ).toBe(true);
    expect(
      evaluateLogic(
        surveyWithVars,
        { f: "response1", question1: "response1" },
        vars,
        { id: "g", connector: "and", conditions: [questionCondition] },
        "en"
      )
    ).toBe(true);
    expect(
      evaluateLogic(
        surveyWithVars,
        { f: "world" },
        vars,
        { id: "g", connector: "and", conditions: [variableCondition] },
        "en"
      )
    ).toBe(true);
    expect(
      evaluateLogic(
        surveyWithVars,
        { f: "hidden1", hiddenField1: "hidden1" },
        vars,
        { id: "g", connector: "and", conditions: [hiddenFieldCondition] },
        "en"
      )
    ).toBe(true);
    expect(
      evaluateLogic(
        surveyWithVars,
        { f: "x" },
        vars,
        { id: "g", connector: "and", conditions: [unknownTypeCondition] },
        "en"
      )
    ).toBe(false);
  });

  test("performCalculation handles different variable types and operations", () => {
    const surveyWithVars: TJsWorkspaceStateSurvey = {
      ...mockSurvey,
      variables: TWO_VARIABLES,
      embeddedFields: embeddedFieldsFromLegacyInput({ variables: TWO_VARIABLES }),
    };

    const data: TResponseData = {
      questionNum: 20,
      questionText: "world",
      hiddenNum: 30,
    };

    // Test with variable value from another variable
    const varValueAction: TSurveyLogicAction = {
      id: "a1",
      objective: "calculate",
      variableId: "numVar",
      operator: "add",
      value: { type: "variable", value: "numVar" },
    };

    // Test with question value
    const questionValueAction: TSurveyLogicAction = {
      id: "a2",
      objective: "calculate",
      variableId: "numVar",
      operator: "add",
      value: { type: "element", value: "questionNum" },
    };

    // Test with hidden field value
    const hiddenFieldValueAction: TSurveyLogicAction = {
      id: "a3",
      objective: "calculate",
      variableId: "numVar",
      operator: "add",
      value: { type: "hiddenField", value: "hiddenNum" },
    };

    // Test with text variable for concat
    const textVarAction: TSurveyLogicAction = {
      id: "a4",
      objective: "calculate",
      variableId: "textVar",
      operator: "concat",
      value: { type: "element", value: "questionText" },
    };

    // Test with missing variable
    const missingVarAction: TSurveyLogicAction = {
      id: "a5",
      objective: "calculate",
      variableId: "nonExistentVar",
      operator: "add",
      value: { type: "static", value: 10 },
    };

    // Test with invalid value type (null)
    const invalidValueAction: TSurveyLogicAction = {
      id: "a6",
      objective: "calculate",
      variableId: "numVar",
      operator: "add",
      value: { type: "element", value: "nonExistentQuestion" },
    };

    // Test with other math operations
    const multiplyAction: TSurveyLogicAction = {
      id: "a7",
      objective: "calculate",
      variableId: "numVar",
      operator: "multiply",
      value: { type: "static", value: 2 },
    };

    const subtractAction: TSurveyLogicAction = {
      id: "a8",
      objective: "calculate",
      variableId: "numVar",
      operator: "subtract",
      value: { type: "static", value: 3 },
    };

    let result = performActions(surveyWithVars, [varValueAction], data, { numVar: 5 });
    expect(result.calculations.numVar).toBe(10); // 5 + 5

    result = performActions(surveyWithVars, [questionValueAction], data, { numVar: 5 });
    expect(result.calculations.numVar).toBe(25); // 5 + 20

    result = performActions(surveyWithVars, [hiddenFieldValueAction], data, { numVar: 5 });
    expect(result.calculations.numVar).toBe(35); // 5 + 30

    result = performActions(surveyWithVars, [textVarAction], data, { textVar: "hello" });
    expect(result.calculations.textVar).toBe("helloworld");

    result = performActions(surveyWithVars, [missingVarAction], data, {});
    expect(result.calculations.nonExistentVar).toBeUndefined();

    result = performActions(surveyWithVars, [invalidValueAction], data, { numVar: 5 });
    expect(result.calculations.numVar).toBe(5); // Unchanged

    result = performActions(surveyWithVars, [multiplyAction], data, { numVar: 5 });
    expect(result.calculations.numVar).toBe(10); // 5 * 2

    result = performActions(surveyWithVars, [subtractAction], data, { numVar: 5 });
    expect(result.calculations.numVar).toBe(2); // 5 - 3
  });

  test("evaluateLogic handles more complex nested condition groups", () => {
    const nestedGroup: TConditionGroup = {
      id: "nestedGroup",
      connector: "or",
      conditions: [
        {
          id: "c1",
          leftOperand: { type: "hiddenField", value: "f1" },
          operator: "equals",
          rightOperand: { type: "static", value: "v1" },
        },
        {
          id: "c2",
          leftOperand: { type: "hiddenField", value: "f2" },
          operator: "equals",
          rightOperand: { type: "static", value: "v2" },
        },
      ],
    };

    const deeplyNestedGroup: TConditionGroup = {
      id: "deepGroup",
      connector: "and",
      conditions: [
        {
          id: "d1",
          leftOperand: { type: "hiddenField", value: "f3" },
          operator: "equals",
          rightOperand: { type: "static", value: "v3" },
        },
        nestedGroup,
      ],
    };

    const rootGroup: TConditionGroup = {
      id: "rootGroup",
      connector: "and",
      conditions: [
        {
          id: "r1",
          leftOperand: { type: "hiddenField", value: "f4" },
          operator: "equals",
          rightOperand: { type: "static", value: "v4" },
        },
        deeplyNestedGroup,
      ],
    };

    // All conditions met
    expect(evaluateLogic(mockSurvey, { f1: "v1", f2: "v2", f3: "v3", f4: "v4" }, {}, rootGroup, "en")).toBe(
      true
    );

    // One condition in OR fails but group still passes
    expect(
      evaluateLogic(mockSurvey, { f1: "v1", f2: "wrong", f3: "v3", f4: "v4" }, {}, rootGroup, "en")
    ).toBe(true);

    // Both conditions in OR fail, causing AND to fail
    expect(
      evaluateLogic(mockSurvey, { f1: "wrong", f2: "wrong", f3: "v3", f4: "v4" }, {}, rootGroup, "en")
    ).toBe(false);

    // Top level condition fails
    expect(
      evaluateLogic(mockSurvey, { f1: "v1", f2: "v2", f3: "v3", f4: "wrong" }, {}, rootGroup, "en")
    ).toBe(false);
  });

  test("missing connector in group defaults to 'and'", () => {
    const group: TConditionGroup = {
      id: "g1",
      conditions: [
        {
          id: "c1",
          leftOperand: { type: "hiddenField", value: "f1" },
          operator: "equals",
          rightOperand: { type: "static", value: "v1" },
        },
        {
          id: "c2",
          leftOperand: { type: "hiddenField", value: "f2" },
          operator: "equals",
          rightOperand: { type: "static", value: "v2" },
        },
      ],
    } as TConditionGroup; // Intentionally missing connector

    createGroupFromResource(group, "c1");
    expect(group.connector).toBe("and");
  });

  test("getLeftOperandValue handles number input type with non-number value", () => {
    const surveyWithNumberInput: TJsWorkspaceStateSurvey = {
      ...mockSurvey,
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "numQuestion",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "Number question" },
              required: true,
              inputType: "number",
              placeholder: { default: "Enter a number" },
              charLimit: { enabled: false },
            },
          ],
        },
      ],
      questions: [],
    };

    const condition: TSingleCondition = {
      id: "numCond",
      leftOperand: { type: "element", value: "numQuestion" },
      operator: "equals",
      rightOperand: { type: "static", value: 0 },
    };

    // Test with non-numeric string
    expect(
      evaluateLogic(
        surveyWithNumberInput,
        { numQuestion: "not-a-number" },
        {},
        { id: "g", connector: "and", conditions: [condition] },
        "en"
      )
    ).toBe(false);

    // Test with empty string
    expect(
      evaluateLogic(
        surveyWithNumberInput,
        { numQuestion: "" },
        {},
        { id: "g", connector: "and", conditions: [condition] },
        "en"
      )
    ).toBe(false);
  });
});

describe("a number form field compared with a number question", () => {
  const survey = {
    blocks: [
      {
        id: "b",
        elements: [
          { id: "org", type: "formFields", fields: [{ id: "seats", inputType: "number" }] },
          { id: "hours", type: "openText", inputType: "number" },
        ],
      },
    ],
    embeddedFields: [],
  } as unknown as TJsWorkspaceStateSurvey;
  const evaluate = (operator: string, hours?: string) =>
    evaluateLogic(
      survey,
      { org: { seats: "12" }, ...(hours !== undefined && { hours }) },
      {},
      {
        id: "g",
        connector: "and",
        conditions: [
          {
            id: "c",
            leftOperand: { type: "element", value: "org", meta: { fieldId: "seats" } },
            operator,
            rightOperand: { type: "element", value: "hours" },
          },
        ],
      } as TConditionGroup,
      "default"
    );

  test("both sides are compared as numbers", () => {
    expect(evaluate("equals", "12")).toBe(true);
    expect(evaluate("doesNotEqual", "12")).toBe(false);
    expect(evaluate("equals", "13")).toBe(false);
    expect(evaluate("equals")).toBe(false);
  });
});
