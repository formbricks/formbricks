import {
  defaultCallbacks,
  defaultParams,
  mockConditionsChange,
  mockGetDefaultOperator,
  mockSurvey,
  mockT,
} from "./__mocks__/shared-conditions-factory-setup";
import { createId } from "@paralleldrive/cuid2";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  TConditionGroup,
  TSingleCondition,
  TSurveyLogicConditionsOperator,
} from "@formbricks/types/surveys/logic";
import { createSharedConditionsFactory } from "./shared-conditions-factory";

describe("shared-conditions-factory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("createSharedConditionsFactory", () => {
    test("should include onCreateGroup callback when includeCreateGroup is true", () => {
      const paramsWithCreateGroup = {
        ...defaultParams,
        includeCreateGroup: true,
      };
      const result = createSharedConditionsFactory(paramsWithCreateGroup, defaultCallbacks);

      expect(result.callbacks).toHaveProperty("onCreateGroup");
      expect(typeof result.callbacks.onCreateGroup).toBe("function");
    });

    test("should not include onCreateGroup callback when includeCreateGroup is false", () => {
      const paramsWithoutCreateGroup = {
        ...defaultParams,
        includeCreateGroup: false,
      };
      const result = createSharedConditionsFactory(paramsWithoutCreateGroup, defaultCallbacks);

      expect(result.callbacks).not.toHaveProperty("onCreateGroup");
    });

    test("should not include onCreateGroup callback by default", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);

      expect(result.callbacks).not.toHaveProperty("onCreateGroup");
    });
  });

  describe("config object", () => {
    test("should call getConditionValueOptions without questionIdx", async () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);

      result.config.getLeftOperandOptions();

      const { getConditionValueOptions } = await import("@/modules/survey/editor/lib/utils");
      // Reserved fields default to OFF: this factory also drives the quota condition builder, whose
      // evaluator projects no reserved values (ENG-1840).
      expect(getConditionValueOptions).toHaveBeenCalledWith(mockSurvey, mockT, undefined, false);
    });

    test("should call getConditionValueOptions with questionIdx", async () => {
      const paramsWithBlockIdx = {
        ...defaultParams,
        blockIdx: 0,
      };
      const result = createSharedConditionsFactory(paramsWithBlockIdx, defaultCallbacks);

      result.config.getLeftOperandOptions();

      const { getConditionValueOptions } = await import("@/modules/survey/editor/lib/utils");
      expect(getConditionValueOptions).toHaveBeenCalledWith(mockSurvey, mockT, 0, false);
    });

    test("should forward includeReservedFields when the caller opts in", async () => {
      const result = createSharedConditionsFactory(
        { ...defaultParams, includeReservedFields: true },
        defaultCallbacks
      );

      result.config.getLeftOperandOptions();

      const { getConditionValueOptions } = await import("@/modules/survey/editor/lib/utils");
      expect(getConditionValueOptions).toHaveBeenCalledWith(mockSurvey, mockT, undefined, true);
    });

    test("should call getMatchValueProps without questionIdx", async () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const mockCondition: TSingleCondition = {
        id: "condition1",
        leftOperand: { value: "question1", type: "element" },
        operator: "equals",
      };

      result.config.getValueProps(mockCondition);

      const { getMatchValueProps } = await import("@/modules/survey/editor/lib/utils");
      expect(getMatchValueProps).toHaveBeenCalledWith(mockCondition, mockSurvey, mockT, undefined);
    });

    test("should call getMatchValueProps with questionIdx", async () => {
      const paramsWithBlockIdx = {
        ...defaultParams,
        blockIdx: 0,
      };
      const result = createSharedConditionsFactory(paramsWithBlockIdx, defaultCallbacks);
      const mockCondition: TSingleCondition = {
        id: "condition1",
        leftOperand: { value: "question1", type: "element" },
        operator: "equals",
      };

      result.config.getValueProps(mockCondition);

      const { getMatchValueProps } = await import("@/modules/survey/editor/lib/utils");
      expect(getMatchValueProps).toHaveBeenCalledWith(mockCondition, mockSurvey, mockT, 0);
    });

    test("should return default operator", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);

      const operator = result.config.getDefaultOperator();

      expect(operator).toBe("equals");
      expect(mockGetDefaultOperator).toHaveBeenCalled();
    });

    test("should get operator options for condition", async () => {
      const { getConditionOperatorOptions } = await import("@/modules/survey/editor/lib/utils");
      const mockGetConditionOperatorOptions = vi.mocked(getConditionOperatorOptions);
      mockGetConditionOperatorOptions.mockReturnValue([
        { value: "equals", label: "equals" },
        { value: "doesNotEqual", label: "does not equal" },
      ]);

      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const mockCondition: TSingleCondition = {
        id: "condition1",
        leftOperand: { value: "question1", type: "element" },
        operator: "equals",
      };

      const operators = result.config.getOperatorOptions(mockCondition);

      expect(mockGetConditionOperatorOptions).toHaveBeenCalledWith(mockCondition, mockSurvey, mockT);
      expect(operators).toEqual([
        { value: "equals", label: "equals" },
        { value: "doesNotEqual", label: "does not equal" },
      ]);
    });

    test("should format left operand value", async () => {
      const { getFormatLeftOperandValue } = await import("@/modules/survey/editor/lib/utils");
      const mockGetFormatLeftOperandValue = vi.mocked(getFormatLeftOperandValue);
      mockGetFormatLeftOperandValue.mockReturnValue("Formatted value");

      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const mockCondition: TSingleCondition = {
        id: "condition1",
        leftOperand: { value: "question1", type: "element" },
        operator: "equals",
      };

      const formatted = result.config.formatLeftOperandValue(mockCondition);

      expect(mockGetFormatLeftOperandValue).toHaveBeenCalledWith(mockCondition, mockSurvey);
      expect(formatted).toBe("Formatted value");
    });
  });

  describe("callback functions", () => {
    test("onAddConditionBelow should add new condition", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const resourceId = "condition1";

      result.callbacks.onAddConditionBelow(resourceId);

      expect(mockConditionsChange).toHaveBeenCalledWith(expect.any(Function));
      expect(createId).toHaveBeenCalled();
    });

    test("onRemoveCondition should remove condition", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const resourceId = "condition1";

      result.callbacks.onRemoveCondition(resourceId);

      expect(mockConditionsChange).toHaveBeenCalledWith(expect.any(Function));
    });

    test("onDuplicateCondition should duplicate condition", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const resourceId = "condition1";

      result.callbacks.onDuplicateCondition(resourceId);

      expect(mockConditionsChange).toHaveBeenCalledWith(expect.any(Function));
    });

    test("onUpdateCondition should update condition normally", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const resourceId = "condition1";
      const updates = {
        operator: "doesNotEqual" as TSurveyLogicConditionsOperator,
      };

      result.callbacks.onUpdateCondition(resourceId, updates);

      expect(mockConditionsChange).toHaveBeenCalledWith(expect.any(Function));
    });

    test("onUpdateCondition should correct invalid operator for element type", async () => {
      const { getElementOperatorOptions } = await import("@/modules/survey/editor/lib/utils");
      const mockGetElementOperatorOptions = vi.mocked(getElementOperatorOptions);

      // Mock to return limited operators (e.g., only isEmpty and isNotEmpty)
      mockGetElementOperatorOptions.mockReturnValue([
        { value: "isEmpty", label: "is empty" },
        { value: "isNotEmpty", label: "is not empty" },
      ]);

      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const resourceId = "condition1";
      const updates = {
        leftOperand: {
          value: "question1",
          type: "element" as const,
        },
        operator: "equals" as TSurveyLogicConditionsOperator, // Invalid operator for this element
      };

      result.callbacks.onUpdateCondition(resourceId, updates);

      expect(mockConditionsChange).toHaveBeenCalledWith(expect.any(Function));

      // Get the updater function that was called
      const updater = mockConditionsChange.mock.calls[0][0] as (c: TConditionGroup) => TConditionGroup;
      const mockConditions: TConditionGroup = {
        id: "root",
        connector: "and",
        conditions: [
          {
            id: "condition1",
            leftOperand: { value: "oldQuestion", type: "element" },
            operator: "equals",
          },
        ],
      };

      updater(structuredClone(mockConditions));

      // Verify the operator was validated
      expect(mockGetElementOperatorOptions).toHaveBeenCalled();
    });

    test("onUpdateCondition should handle update with valid operator", async () => {
      const { getElementOperatorOptions } = await import("@/modules/survey/editor/lib/utils");
      const mockGetElementOperatorOptions = vi.mocked(getElementOperatorOptions);

      // Mock to return operators that include the one being set
      mockGetElementOperatorOptions.mockReturnValue([
        { value: "equals", label: "equals" },
        { value: "doesNotEqual", label: "does not equal" },
      ]);

      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const resourceId = "condition1";
      const updates = {
        leftOperand: {
          value: "question1",
          type: "element" as const,
        },
        operator: "equals" as TSurveyLogicConditionsOperator, // Valid operator
      };

      result.callbacks.onUpdateCondition(resourceId, updates);

      expect(mockConditionsChange).toHaveBeenCalledWith(expect.any(Function));
    });

    test("onUpdateCondition should handle update without leftOperand", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const resourceId = "condition1";
      const updates = {
        operator: "equals" as TSurveyLogicConditionsOperator,
      };

      result.callbacks.onUpdateCondition(resourceId, updates);

      expect(mockConditionsChange).toHaveBeenCalledWith(expect.any(Function));
    });

    test("onUpdateCondition should handle update without operator", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const resourceId = "condition1";
      const updates = {
        leftOperand: {
          value: "question1",
          type: "element" as const,
        },
      };

      result.callbacks.onUpdateCondition(resourceId, updates);

      expect(mockConditionsChange).toHaveBeenCalledWith(expect.any(Function));
    });

    test("onUpdateCondition should handle non-question leftOperand type", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const resourceId = "condition1";
      const updates = {
        leftOperand: {
          value: "variable1",
          type: "variable" as const,
        },
        operator: "equals" as TSurveyLogicConditionsOperator,
      };

      result.callbacks.onUpdateCondition(resourceId, updates);

      expect(mockConditionsChange).toHaveBeenCalledWith(expect.any(Function));
    });

    test("onUpdateCondition should handle element not found", async () => {
      const { getElementOperatorOptions } = await import("@/modules/survey/editor/lib/utils");
      const mockGetElementOperatorOptions = vi.mocked(getElementOperatorOptions);

      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const resourceId = "condition1";
      const updates = {
        leftOperand: {
          value: "non-existent-question",
          type: "element" as const,
        },
        operator: "equals" as TSurveyLogicConditionsOperator,
      };

      result.callbacks.onUpdateCondition(resourceId, updates);

      expect(mockConditionsChange).toHaveBeenCalledWith(expect.any(Function));
      // Should not call getElementOperatorOptions if element not found
      expect(mockGetElementOperatorOptions).not.toHaveBeenCalled();
    });

    test("onToggleGroupConnector should toggle group connector", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const groupId = "group1";

      result.callbacks.onToggleGroupConnector(groupId);

      expect(mockConditionsChange).toHaveBeenCalledWith(expect.any(Function));

      // Execute the updater function to ensure it runs properly
      const updater = mockConditionsChange.mock.calls[0][0] as (c: TConditionGroup) => TConditionGroup;
      const mockConditions: TConditionGroup = {
        id: "root",
        connector: "and",
        conditions: [
          {
            id: "group1",
            connector: "and",
            conditions: [],
          },
        ],
      };
      updater(mockConditions);
    });

    test("onCreateGroup should create group when includeCreateGroup is true", () => {
      const paramsWithCreateGroup = {
        ...defaultParams,
        includeCreateGroup: true,
      };
      const result = createSharedConditionsFactory(paramsWithCreateGroup, defaultCallbacks);
      const resourceId = "condition1";

      result.callbacks.onCreateGroup!(resourceId);

      expect(mockConditionsChange).toHaveBeenCalledWith(expect.any(Function));

      // Execute the updater function to ensure it runs properly
      const updater = mockConditionsChange.mock.calls[0][0] as (c: TConditionGroup) => TConditionGroup;
      const mockConditions: TConditionGroup = {
        id: "root",
        connector: "and",
        conditions: [
          {
            id: "condition1",
            leftOperand: { value: "question1", type: "element" },
            operator: "equals",
          },
        ],
      };
      updater(mockConditions);
    });
  });
});
