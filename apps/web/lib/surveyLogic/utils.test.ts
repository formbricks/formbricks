import { mockSurvey, simpleGroup } from "./__mocks__/utils-setup";
import { describe, expect, test } from "vitest";
import { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { TResponseData, TResponseVariables } from "@formbricks/types/responses";
import { TSurveyBlockLogic, TSurveyBlockLogicAction } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TConditionGroup, TSingleCondition } from "@formbricks/types/surveys/logic";
import {
  addConditionBelow,
  createEmptySetValueAction,
  createGroupFromResource,
  deleteEmptyGroups,
  duplicateCondition,
  duplicateLogicItem,
  evaluateLogic,
  getUpdatedActionBody,
  performActions,
  removeCondition,
  toggleGroupConnector,
  updateCondition,
} from "./utils";

describe("surveyLogic", () => {
  test("duplicateLogicItem duplicates IDs recursively", () => {
    const logic: TSurveyBlockLogic = {
      id: "L1",
      conditions: simpleGroup(),
      actions: [{ id: "A1", objective: "requireAnswer", target: "q1" }],
    };
    const dup = duplicateLogicItem(logic);
    expect(dup.id).toBe("fixed-id");
    expect(dup.conditions.id).toBe("fixed-id");
    expect(dup.actions[0].id).toBe("fixed-id");
  });

  test("addConditionBelow inserts after matched id", () => {
    const group = simpleGroup();
    const newCond: TSingleCondition = {
      id: "new",
      leftOperand: { type: "hiddenField", value: "x" },
      operator: "equals",
      rightOperand: { type: "static", value: "y" },
    };
    addConditionBelow(group, "c1", newCond);
    expect(group.conditions[1]).toEqual(newCond);
  });

  test("toggleGroupConnector flips connector", () => {
    const g = simpleGroup();
    toggleGroupConnector(g, "g1");
    expect(g.connector).toBe("or");
    toggleGroupConnector(g, "g1");
    expect(g.connector).toBe("and");
  });

  test("removeCondition deletes the condition and cleans empty groups", () => {
    const group: TConditionGroup = {
      id: "root",
      connector: "and",
      conditions: [
        {
          id: "c",
          leftOperand: { type: "hiddenField", value: "f" },
          operator: "equals",
          rightOperand: { type: "static", value: "" },
        },
      ],
    };
    const result = removeCondition(group, "c");
    expect(result).toBe(true);
    expect(group.conditions).toHaveLength(0);
  });

  test("duplicateCondition clones a condition in place", () => {
    const group = simpleGroup();
    duplicateCondition(group, "c1");
    expect(group.conditions[1].id).toBe("fixed-id");
  });

  test("deleteEmptyGroups removes nested empty groups", () => {
    const nested: TConditionGroup = { id: "n", connector: "and", conditions: [] };
    const root: TConditionGroup = { id: "r", connector: "and", conditions: [nested] };
    deleteEmptyGroups(root);
    expect(root.conditions).toHaveLength(0);
  });

  test("createGroupFromResource wraps item in new group", () => {
    const group = simpleGroup();
    createGroupFromResource(group, "c1");
    const g = group.conditions[0] as TConditionGroup;
    expect(g.conditions[0].id).toBe("c1");
    expect(g.connector).toBe("and");
  });

  test("updateCondition merges in partial changes", () => {
    const group = simpleGroup();
    updateCondition(group, "c1", { operator: "contains", rightOperand: { type: "static", value: "z" } });
    const updated = group.conditions.find((c) => c.id === "c1") as TSingleCondition;
    expect(updated?.operator).toBe("contains");
    expect(updated?.rightOperand?.value).toBe("z");
  });

  test("getUpdatedActionBody returns new action bodies correctly", () => {
    const base: TSurveyBlockLogicAction = { id: "A", objective: "requireAnswer", target: "q" };
    const calc = getUpdatedActionBody(base, "calculate");
    expect(calc.objective).toBe("calculate");
    // Switching an action to Set value starts on Assign with an empty value, exactly as a new Set
    // value rule from the Add logic menu does (rule-list `createRule`; ENG-6969 review, supersedes P73).
    expect(calc).toEqual(createEmptySetValueAction("A"));
    expect(calc).toMatchObject({ operator: "assign", value: { type: "static", value: "" } });
    const req = getUpdatedActionBody(calc, "requireAnswer");
    expect(req.objective).toBe("requireAnswer");
    const jump = getUpdatedActionBody(req, "jumpToBlock");
    expect(jump.objective).toBe("jumpToBlock");
    // ENG-6933: takes no target, so none is left behind from the action it replaces.
    expect(getUpdatedActionBody(jump, "markLowQuality")).toEqual({ id: "A", objective: "markLowQuality" });
    expect(getUpdatedActionBody({ id: "A", objective: "markLowQuality" }, "jumpToBlock")).toEqual({
      id: "A",
      objective: "jumpToBlock",
      target: "",
    });
  });

  // An operator outside the enum was false under the old switch; a prototype key must not read as one.
  test.each(["constructor", "toString", "hasOwnProperty"])(
    "evaluateLogic: unknown operator %s is false",
    (operator) => {
      const group = {
        id: "g",
        connector: "and",
        conditions: [
          {
            id: "c1",
            leftOperand: { type: "hiddenField", value: "f1" },
            operator,
            rightOperand: { type: "static", value: "v1" },
          },
        ],
      } as unknown as TConditionGroup;
      expect(evaluateLogic(mockSurvey, { f1: "v1" }, {}, group, "en")).toBe(false);
    }
  );

  test("evaluateLogic handles AND/OR groups and single conditions", () => {
    const data: TResponseData = { f1: "v1", f2: "x" };
    const vars: TResponseVariables = {};
    const group: TConditionGroup = {
      id: "g",
      connector: "and",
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
    expect(evaluateLogic(mockSurvey, data, vars, group, "en")).toBe(false);
    group.connector = "or";
    expect(evaluateLogic(mockSurvey, data, vars, group, "en")).toBe(true);
  });

  test("evaluateLogic treats doesNotEqual as the inverse of equals for single-selection answers", () => {
    const multiSurvey: TJsWorkspaceStateSurvey = {
      ...mockSurvey,
      blocks: [
        ...mockSurvey.blocks,
        {
          id: "multiBlock",
          name: "Multi Choice Block",
          elements: [
            {
              id: "multiQ",
              type: TSurveyElementTypeEnum.MultipleChoiceMulti,
              headline: { default: "Multiple Choice" },
              required: true,
              choices: [
                { id: "opt1", label: { default: "Option 1" } },
                { id: "opt2", label: { default: "Option 2" } },
              ],
            },
          ],
        },
      ],
    };
    // answer labels resolve to choice ids, so a single selection of "Option 1" becomes ["opt1"]
    const data: TResponseData = { multiQ: ["Option 1"] };
    const vars: TResponseVariables = {};

    const condition = (operator: "equals" | "doesNotEqual", value: string): TConditionGroup => ({
      id: "g",
      connector: "and",
      conditions: [
        {
          id: "c1",
          operator,
          leftOperand: { type: "element", value: "multiQ" },
          rightOperand: { type: "static", value },
        },
      ],
    });

    // the selection matches the condition value: equals is true, so doesNotEqual must be false
    expect(evaluateLogic(multiSurvey, data, vars, condition("equals", "opt1"), "en")).toBe(true);
    expect(evaluateLogic(multiSurvey, data, vars, condition("doesNotEqual", "opt1"), "en")).toBe(false);

    // the selection does not match: equals is false, doesNotEqual is true
    expect(evaluateLogic(multiSurvey, data, vars, condition("equals", "opt2"), "en")).toBe(false);
    expect(evaluateLogic(multiSurvey, data, vars, condition("doesNotEqual", "opt2"), "en")).toBe(true);
  });

  test("evaluateLogic treats doesNotIncludeAllOf as the inverse of includesAllOf", () => {
    const vars: TResponseVariables = {};
    const evaluate = (
      operator: "includesAllOf" | "doesNotIncludeAllOf" | "doesNotIncludeOneOf",
      right: string[]
    ) =>
      evaluateLogic(
        mockSurvey,
        { farr: ["foo", "bar"] },
        vars,
        {
          id: "g",
          connector: "and",
          conditions: [
            {
              id: "c",
              leftOperand: { type: "hiddenField", value: "farr" },
              operator,
              rightOperand: { type: "static", value: right },
            },
          ],
        },
        "en"
      );

    // One of the values is missing, so the answer does not include all of them — but it does include one.
    expect(evaluate("includesAllOf", ["foo", "baz"])).toBe(false);
    expect(evaluate("doesNotIncludeAllOf", ["foo", "baz"])).toBe(true);
    expect(evaluate("doesNotIncludeOneOf", ["foo", "baz"])).toBe(false);
    // Every value is present.
    expect(evaluate("includesAllOf", ["foo", "bar"])).toBe(true);
    expect(evaluate("doesNotIncludeAllOf", ["foo", "bar"])).toBe(false);
  });

  test("performActions calculates, requires, and jumps correctly", () => {
    const data: TResponseData = { q: "5" };
    const initialVars: TResponseVariables = {};
    const actions: TSurveyBlockLogicAction[] = [
      {
        id: "a1",
        objective: "calculate",
        variableId: "v",
        operator: "add",
        value: { type: "static", value: 3 },
      },
      { id: "a2", objective: "requireAnswer", target: "q2" },
      { id: "a3", objective: "jumpToBlock", target: "q3" },
    ];
    const result = performActions(mockSurvey, actions, data, initialVars);
    expect(result.calculations.v).toBe(3);
    expect(result.requiredElementIds).toContain("q2");
    expect(result.jumpTarget).toBe("q3");
  });

  test("performActions keeps the value for an operator the schema doesn't know", () => {
    const actions = [
      {
        id: "a1",
        objective: "calculate",
        variableId: "v",
        operator: "modulo",
        value: { type: "static", value: 3 },
      },
    ] as unknown as TSurveyBlockLogicAction[];
    const result = performActions(mockSurvey, actions, {}, { v: 7 });
    expect(result.calculations.v).toBe(7);
  });

  test("evaluateLogic reads a Signature answer (one URL string) as signed, and empty or missing as not signed", () => {
    // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
    const surveyWithSignature = {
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
    } as TJsWorkspaceStateSurvey;
    const group = (operator: "isSubmitted" | "isSkipped"): TConditionGroup => ({
      id: "g",
      connector: "and",
      conditions: [{ id: "c", operator, leftOperand: { type: "element", value: "sig1" } }],
    });
    const url = "/storage/ws1/private/surveys/survey1/elements/sig1/signature--fid--abc.png";

    expect(evaluateLogic(surveyWithSignature, { sig1: url }, {}, group("isSubmitted"), "en")).toBe(true);
    expect(evaluateLogic(surveyWithSignature, { sig1: url }, {}, group("isSkipped"), "en")).toBe(false);
    expect(evaluateLogic(surveyWithSignature, { sig1: "" }, {}, group("isSubmitted"), "en")).toBe(false);
    expect(evaluateLogic(surveyWithSignature, { sig1: "" }, {}, group("isSkipped"), "en")).toBe(true);
    expect(evaluateLogic(surveyWithSignature, {}, {}, group("isSubmitted"), "en")).toBe(false);
    expect(evaluateLogic(surveyWithSignature, {}, {}, group("isSkipped"), "en")).toBe(true);
  });
});
