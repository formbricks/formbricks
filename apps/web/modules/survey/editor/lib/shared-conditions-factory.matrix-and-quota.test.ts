import {
  defaultCallbacks,
  defaultParams,
  mockConditionsChange,
} from "./__mocks__/shared-conditions-factory-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TSurveyQuotaLogic } from "@formbricks/types/quota";
import { TConditionGroup } from "@formbricks/types/surveys/logic";
import {
  TQuotaConditionGroup,
  createSharedConditionsFactory,
  genericConditionsToQuota,
  quotaConditionsToGeneric,
} from "./shared-conditions-factory";

describe("shared-conditions-factory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("matrix question handling", () => {
    test("should handle matrix question update with row selection", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const resourceId = "condition1";
      const updates = {
        leftOperand: {
          value: "matrix-question.row1",
          type: "element" as const,
          meta: {
            type: "element" as const,
          },
        },
      };

      result.callbacks.onUpdateCondition(resourceId, updates);

      expect(mockConditionsChange).toHaveBeenCalledWith(expect.any(Function));
      const updater = mockConditionsChange.mock.calls[0][0] as (c: TConditionGroup) => TConditionGroup;
      const initial: TConditionGroup = {
        id: "root",
        connector: "and",
        conditions: [
          {
            id: "condition1",
            leftOperand: { value: "matrix-question", type: "element" },
            operator: "equals",
            rightOperand: { value: "x", type: "static" },
          },
        ],
      };
      const updated = updater(structuredClone(initial));
      expect(updated.conditions[0]).toMatchObject({
        operator: "isEmpty",
        leftOperand: { value: "matrix-question", type: "element", meta: { row: "row1" } },
        rightOperand: undefined,
      });
    });

    // ENG-6934: the editor writes the row and column ids next to the positions it picks by.
    test("picking a row writes its id next to its position", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);

      result.callbacks.onUpdateCondition("condition1", {
        leftOperand: { value: "matrix-question.1", type: "element" },
      });

      const updater = mockConditionsChange.mock.calls[0][0] as (c: TConditionGroup) => TConditionGroup;
      const updated = updater({
        id: "root",
        connector: "and",
        conditions: [
          { id: "condition1", leftOperand: { value: "question1", type: "element" }, operator: "equals" },
        ],
      });
      expect(updated.conditions[0]).toMatchObject({
        leftOperand: { value: "matrix-question", type: "element", meta: { row: "1", rowId: "row2" } },
      });
    });

    test("picking a column writes its id next to its position, replacing the previous one", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);

      result.callbacks.onUpdateCondition("condition1", { rightOperand: { type: "static", value: "0" } });

      const updater = mockConditionsChange.mock.calls[0][0] as (c: TConditionGroup) => TConditionGroup;
      const updated = updater({
        id: "root",
        connector: "and",
        conditions: [
          {
            id: "condition1",
            leftOperand: { value: "matrix-question", type: "element", meta: { row: "1", rowId: "row2" } },
            operator: "equals",
            rightOperand: { type: "static", value: "1", columnId: "col2" },
          },
        ],
      });
      expect(updated.conditions[0]).toMatchObject({
        rightOperand: { type: "static", value: "0", columnId: "col1" },
      });
    });

    test("picking several columns for isAnyOf writes their ids", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);

      result.callbacks.onUpdateCondition("condition1", {
        rightOperand: { type: "static", value: ["1", "0"] },
      });

      const updater = mockConditionsChange.mock.calls[0][0] as (c: TConditionGroup) => TConditionGroup;
      const updated = updater({
        id: "root",
        connector: "and",
        conditions: [
          {
            id: "condition1",
            leftOperand: { value: "matrix-question", type: "element", meta: { row: "0", rowId: "row1" } },
            operator: "isAnyOf",
          },
        ],
      });
      expect(updated.conditions[0]).toMatchObject({
        rightOperand: { type: "static", value: ["1", "0"], columnIds: ["col2", "col1"] },
      });
    });

    test("should not handle non-matrix question update", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const resourceId = "condition1";
      const updates = {
        leftOperand: {
          value: "question1",
          type: "element" as const,
          meta: {
            type: "element" as const,
          },
        },
      };

      result.callbacks.onUpdateCondition(resourceId, updates);

      expect(mockConditionsChange).toHaveBeenCalledWith(expect.any(Function));
    });

    test("should not handle matrix question without row", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);
      const resourceId = "condition1";
      const updates = {
        leftOperand: {
          value: "matrix-question",
          type: "element" as const,
          meta: {
            type: "element" as const,
          },
        },
      };

      result.callbacks.onUpdateCondition(resourceId, updates);

      expect(mockConditionsChange).toHaveBeenCalledWith(expect.any(Function));
    });
  });

  describe("quotaConditionsToGeneric", () => {
    test("should convert quota conditions to generic format", () => {
      const quotaConditions: TSurveyQuotaLogic = {
        connector: "and",
        conditions: [
          {
            id: "condition1",
            leftOperand: { value: "question1", type: "element" },
            operator: "equals",
            rightOperand: { value: "test", type: "static" },
          },
          {
            id: "condition2",
            leftOperand: { value: "question2", type: "element" },
            operator: "doesNotEqual",
            rightOperand: { value: "test2", type: "static" },
          },
        ],
      };

      const result = quotaConditionsToGeneric(quotaConditions);

      expect(result).toEqual({
        id: "root",
        connector: "and",
        conditions: quotaConditions.conditions,
      });
    });

    test("should handle empty criteria", () => {
      const quotaConditions: TSurveyQuotaLogic = {
        connector: "or",
        conditions: [],
      };

      const result = quotaConditionsToGeneric(quotaConditions);

      expect(result).toEqual({
        id: "root",
        connector: "or",
        conditions: [],
      });
    });
  });

  describe("genericConditionsToQuota", () => {
    test("should convert generic conditions to quota format", () => {
      const genericConditions: TQuotaConditionGroup = {
        id: "root",
        connector: "and",
        conditions: [
          {
            id: "condition1",
            leftOperand: { value: "question1", type: "element" },
            operator: "equals",
            rightOperand: { value: "test", type: "static" },
          },
          {
            id: "condition2",
            leftOperand: {
              value: "matrix-question",
              type: "element",
              meta: { row: "row1" },
            },
            operator: "isEmpty",
          },
        ],
      };

      const result = genericConditionsToQuota(genericConditions);

      expect(result).toEqual({
        connector: "and",
        conditions: [
          {
            id: "condition1",
            leftOperand: { value: "question1", type: "element" },
            operator: "equals",
            rightOperand: { value: "test", type: "static" },
          },
          {
            id: "condition2",
            leftOperand: {
              value: "matrix-question",
              type: "element",
              meta: { row: "row1" },
            },
            operator: "isEmpty",
          },
        ],
      });
    });

    test("should handle conditions without meta", () => {
      const genericConditions: TQuotaConditionGroup = {
        id: "root",
        connector: "or",
        conditions: [
          {
            id: "condition1",
            leftOperand: { value: "variable1", type: "variable" },
            operator: "equals",
            rightOperand: { value: "test", type: "static" },
          },
        ],
      };

      const result = genericConditionsToQuota(genericConditions);

      expect(result).toEqual({
        connector: "or",
        conditions: [
          {
            id: "condition1",
            leftOperand: { value: "variable1", type: "variable" },
            operator: "equals",
            rightOperand: { value: "test", type: "static" },
          },
        ],
      });
    });

    test("should handle empty conditions", () => {
      const genericConditions: TQuotaConditionGroup = {
        id: "root",
        connector: "and",
        conditions: [],
      };

      const result = genericConditionsToQuota(genericConditions);

      expect(result).toEqual({
        connector: "and",
        conditions: [],
      });
    });

    test("should preserve meta for element type conditions", () => {
      const genericConditions: TQuotaConditionGroup = {
        id: "root",
        connector: "and",
        conditions: [
          {
            id: "condition1",
            leftOperand: {
              value: "question1",
              type: "element" as const,
              meta: { row: "row1", column: "col1" },
            },
            operator: "equals",
            rightOperand: { value: "test", type: "static" },
          },
        ],
      };

      const result = genericConditionsToQuota(genericConditions);

      const operand = result.conditions[0].leftOperand;
      expect(operand.type).toBe("element");
      expect(operand).toHaveProperty("meta", { row: "row1", column: "col1" });
    });
  });

  describe("integration tests", () => {
    test("should handle complete workflow", () => {
      const result = createSharedConditionsFactory(defaultParams, defaultCallbacks);

      // Test adding a condition
      result.callbacks.onAddConditionBelow("condition1");
      expect(mockConditionsChange).toHaveBeenCalled();

      // Test updating a condition
      result.callbacks.onUpdateCondition("condition1", {
        operator: "doesNotEqual",
      });
      expect(mockConditionsChange).toHaveBeenCalledTimes(2);

      // Test duplicating a condition
      result.callbacks.onDuplicateCondition("condition1");
      expect(mockConditionsChange).toHaveBeenCalledTimes(3);

      // Test removing a condition
      result.callbacks.onRemoveCondition("condition1");
      expect(mockConditionsChange).toHaveBeenCalledTimes(4);
    });

    test("should handle quota conditions round-trip conversion", () => {
      const originalQuota: TSurveyQuotaLogic = {
        connector: "and",
        conditions: [
          {
            id: "condition1",
            leftOperand: { value: "question1", type: "element" },
            operator: "equals",
            rightOperand: { value: "test", type: "static" },
          },
        ],
      };

      const generic = quotaConditionsToGeneric(originalQuota);
      const converted = genericConditionsToQuota(generic);

      expect(converted).toEqual(originalQuota);
    });
  });
});
