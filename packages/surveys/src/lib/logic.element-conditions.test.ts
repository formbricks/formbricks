import { mockData, mockSurvey, mockVariablesData } from "./__mocks__/logic-setup";
import { describe, expect, test } from "vitest";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { type TResponseData } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { type TConditionGroup, type TSingleCondition } from "@formbricks/types/surveys/logic";
import { evaluateLogic } from "./logic";

describe("Survey Logic", () => {
  // Additional tests for complex condition evaluations
  describe("Condition Evaluations", () => {
    test("evaluates isClicked and isNotClicked operators for CTA elements", () => {
      // Create a survey with a CTA element
      const ctaSurvey: TJsWorkspaceStateSurvey = {
        ...mockSurvey,
        blocks: [
          ...mockSurvey.blocks,
          {
            id: "ctaBlock",
            name: "CTA Block",
            elements: [
              {
                id: "ctaQuestion",
                type: TSurveyElementTypeEnum.CTA,
                headline: { default: "CTA Question" },
                subheader: { default: "Click the button" },
                required: false,
                buttonExternal: true,
                buttonUrl: "https://example.com",
                ctaButtonLabel: { default: "Click Me" },
              },
            ],
          },
        ],
      };

      // Test isClicked with "clicked" response
      const clickedData: TResponseData = {
        ctaQuestion: "clicked",
      };
      const isClickedCondition: TConditionGroup = {
        id: "group1",
        connector: "and",
        conditions: [
          {
            id: "condition1",
            operator: "isClicked",
            leftOperand: { type: "element", value: "ctaQuestion" },
          },
        ],
      };
      expect(evaluateLogic(ctaSurvey, clickedData, mockVariablesData, isClickedCondition, "default")).toBe(
        true
      );

      // Test isClicked with "skipped" response (should be false)
      const skippedData: TResponseData = {
        ctaQuestion: "skipped",
      };
      expect(evaluateLogic(ctaSurvey, skippedData, mockVariablesData, isClickedCondition, "default")).toBe(
        false
      );

      // Test isNotClicked with "clicked" response (should be false)
      const isNotClickedCondition: TConditionGroup = {
        id: "group2",
        connector: "and",
        conditions: [
          {
            id: "condition2",
            operator: "isNotClicked",
            leftOperand: { type: "element", value: "ctaQuestion" },
          },
        ],
      };
      expect(evaluateLogic(ctaSurvey, clickedData, mockVariablesData, isNotClickedCondition, "default")).toBe(
        false
      );

      // Test isNotClicked with "skipped" response (should be true)
      expect(evaluateLogic(ctaSurvey, skippedData, mockVariablesData, isNotClickedCondition, "default")).toBe(
        true
      );

      // Test isNotClicked with undefined response (should be true)
      const undefinedData: TResponseData = {};
      expect(
        evaluateLogic(ctaSurvey, undefinedData, mockVariablesData, isNotClickedCondition, "default")
      ).toBe(true);
    });

    test("evaluates matrix questions", () => {
      const matrixCondition: TConditionGroup = {
        id: "group1",
        connector: "and",
        conditions: [
          {
            id: "condition1",
            operator: "equals",
            leftOperand: {
              type: "element",
              value: "q8",
              meta: { row: "0" },
            },
            rightOperand: { type: "static", value: "0" },
          },
        ],
      };
      expect(evaluateLogic(mockSurvey, mockData, mockVariablesData, matrixCondition, "default")).toBe(true);
    });

    describe("matrix conditions by id (ENG-6934)", () => {
      // mockData answers Row 1 → Column 1 and Row 2 → Column 2.
      const matrixRow = (
        meta: Record<string, string>,
        rightOperand: TSingleCondition["rightOperand"],
        operator: TSingleCondition["operator"] = "equals"
      ): TConditionGroup => ({
        id: "group1",
        connector: "and",
        conditions: [
          { id: "condition1", operator, leftOperand: { type: "element", value: "q8", meta }, rightOperand },
        ],
      });

      test("the row and column ids win over positions that disagree (a reorder since the save)", () => {
        // Positions alone read "Row 1 is Column 2", which is false; the ids read "Row 2 is Column 2".
        const condition = matrixRow(
          { row: "0", rowId: "row2" },
          { type: "static", value: "1", columnId: "col2" }
        );

        expect(evaluateLogic(mockSurvey, mockData, mockVariablesData, condition, "default")).toBe(true);
      });

      test("ids match in the respondent's language", () => {
        const spanish: TResponseData = { q8: { "Fila 1": "Columna 2" } };
        const condition = matrixRow(
          { row: "1", rowId: "row1" },
          { type: "static", value: "0", columnId: "col2" }
        );

        expect(evaluateLogic(mockSurvey, spanish, mockVariablesData, condition, "es")).toBe(true);
      });

      test("an isAnyOf reads its column ids", () => {
        const condition = matrixRow(
          { row: "1", rowId: "row1" },
          { type: "static", value: ["1"], columnIds: ["col1"] },
          "isAnyOf"
        );

        expect(evaluateLogic(mockSurvey, mockData, mockVariablesData, condition, "default")).toBe(true);
      });

      test("a column id the matrix doesn't have never matches, whatever the position says", () => {
        const condition = matrixRow(
          { row: "0", rowId: "row1" },
          { type: "static", value: "0", columnId: "gone" }
        );

        expect(evaluateLogic(mockSurvey, mockData, mockVariablesData, condition, "default")).toBe(false);
      });

      test("a row id the matrix doesn't have reads as no answer", () => {
        const condition = matrixRow({ row: "0", rowId: "gone" }, undefined, "isNotEmpty");

        expect(evaluateLogic(mockSurvey, mockData, mockVariablesData, condition, "default")).toBe(false);
      });

      test("an unknown row or column id never matches a negated operator either (P48)", () => {
        const notEqualsGone = matrixRow(
          { row: "0", rowId: "row1" },
          { type: "static", value: "0", columnId: "gone" },
          "doesNotEqual"
        );
        const goneRowSkipped = matrixRow({ row: "0", rowId: "gone" }, undefined, "isSkipped");

        expect(evaluateLogic(mockSurvey, mockData, mockVariablesData, notEqualsGone, "default")).toBe(false);
        expect(evaluateLogic(mockSurvey, mockData, mockVariablesData, goneRowSkipped, "default")).toBe(false);
      });
    });

    test("evaluates file upload questions", () => {
      const fileUploadCondition: TConditionGroup = {
        id: "group1",
        connector: "and",
        conditions: [
          {
            id: "condition1",
            operator: "isSubmitted",
            leftOperand: { type: "element", value: "q6" },
          },
        ],
      };
      expect(evaluateLogic(mockSurvey, mockData, mockVariablesData, fileUploadCondition, "default")).toBe(
        true
      );

      const skippedUploadCondition: TConditionGroup = {
        id: "group2",
        connector: "and",
        conditions: [
          {
            id: "condition2",
            operator: "isSkipped",
            leftOperand: { type: "element", value: "skippedUpload" },
          },
        ],
      };
      expect(evaluateLogic(mockSurvey, mockData, mockVariablesData, skippedUploadCondition, "default")).toBe(
        true
      );
    });

    describe("Signature element (a single URL string answer)", () => {
      const signatureUrl = "/storage/ws1/private/surveys/survey1/elements/sig1/signature--fid--abc.png";
      const surveyWithSignature: TJsWorkspaceStateSurvey = {
        ...mockSurvey,
        blocks: [
          ...mockSurvey.blocks,
          {
            id: "signatureBlock",
            name: "Signature block",
            elements: [
              {
                id: "sig1",
                type: TSurveyElementTypeEnum.Signature,
                headline: { default: "Sign here" },
                required: false,
                allowTypedSignature: true,
              },
            ],
          },
        ],
      };
      const signatureCondition = (operator: "isSubmitted" | "isSkipped"): TConditionGroup => ({
        id: "group",
        connector: "and",
        conditions: [{ id: "condition", operator, leftOperand: { type: "element", value: "sig1" } }],
      });
      const evaluate = (data: TResponseData, operator: "isSubmitted" | "isSkipped") =>
        evaluateLogic(surveyWithSignature, data, mockVariablesData, signatureCondition(operator), "default");

      test("is signed when the answer is a stored URL", () => {
        expect(evaluate({ sig1: signatureUrl }, "isSubmitted")).toBe(true);
        expect(evaluate({ sig1: signatureUrl }, "isSkipped")).toBe(false);
      });

      test.each([
        ["an empty string", { sig1: "" }],
        ["a missing answer", {}],
      ])("is not signed for %s", (_label, data) => {
        expect(evaluate(data, "isSubmitted")).toBe(false);
        expect(evaluate(data, "isSkipped")).toBe(true);
      });
    });

    test("evaluates partially submitted matrix question", () => {
      const partialMatrixData: TResponseData = {
        q8: { "Row 1": "Column 1", "Row 2": "" },
      };

      const partiallySubmittedCondition: TConditionGroup = {
        id: "group1",
        connector: "and",
        conditions: [
          {
            id: "condition1",
            operator: "isPartiallySubmitted",
            leftOperand: { type: "element", value: "q8" },
          },
        ],
      };
      expect(
        evaluateLogic(
          mockSurvey,
          partialMatrixData,
          mockVariablesData,
          partiallySubmittedCondition,
          "default"
        )
      ).toBe(true);

      const completeMatrixData: TResponseData = {
        q8: { row1: "col1", row2: "col2" },
      };

      const completelySubmittedCondition: TConditionGroup = {
        id: "group2",
        connector: "and",
        conditions: [
          {
            id: "condition2",
            operator: "isCompletelySubmitted",
            leftOperand: { type: "element", value: "q8" },
          },
        ],
      };
      expect(
        evaluateLogic(
          mockSurvey,
          completeMatrixData,
          mockVariablesData,
          completelySubmittedCondition,
          "default"
        )
      ).toBe(true);
    });

    test("handles invalid or error conditions gracefully", () => {
      // Test with an invalid operator that would cause an error
      const invalidCondition: TConditionGroup = {
        id: "group1",
        connector: "and",
        conditions: [
          {
            id: "condition1",
            // @ts-ignore - intentionally using invalid operator for test
            operator: "invalidOperator",
            leftOperand: { type: "element", value: "q1" },
            rightOperand: { type: "static", value: "test" },
          },
        ],
      };
      expect(evaluateLogic(mockSurvey, mockData, mockVariablesData, invalidCondition, "default")).toBe(false);

      // Test with a non-existent question
      const nonExistentCondition: TConditionGroup = {
        id: "group2",
        connector: "and",
        conditions: [
          {
            id: "condition2",
            operator: "equals",
            leftOperand: { type: "element", value: "nonExistentId" },
            rightOperand: { type: "static", value: "test" },
          },
        ],
      };
      expect(evaluateLogic(mockSurvey, mockData, mockVariablesData, nonExistentCondition, "default")).toBe(
        false
      );
    });
  });
});
