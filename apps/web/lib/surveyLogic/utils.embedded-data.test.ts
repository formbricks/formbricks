import "./__mocks__/utils-setup";
import { describe, expect, test } from "vitest";
import { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { TResponseData, TResponseVariables } from "@formbricks/types/responses";
import { TSurveyBlockLogicAction } from "@formbricks/types/surveys/blocks";
import { TConditionGroup, TSingleCondition } from "@formbricks/types/surveys/logic";
import { evaluateLogic, performActions } from "./utils";

/**
 * The server-side twin of `packages/surveys/src/lib/logic.ts`, exercised by quotas, the summary and
 * follow-up conditions — i.e. against ALREADY-STORED responses. ENG-1837 repointed the definition
 * lookup onto the EmbeddedData tables and deliberately left every value expression alone; these
 * tests pin both, and each one flips if a call site is later "simplified" onto `resolveEmbeddedValue`.
 */
describe("computed fields resolve through the inlined EmbeddedData rows", () => {
  const STORAGE_KEY = "cm9gptbhg0000192zceq9ayzz";

  const buildSurvey = (
    variables: TJsWorkspaceStateSurvey["variables"],
    embeddedFields?: TJsWorkspaceStateSurvey["embeddedFields"]
  ): TJsWorkspaceStateSurvey =>
    ({
      id: "cm9gptbhg0000192zceq9ayuc",
      name: "Survey",
      type: "link",
      status: "inProgress",
      welcomeCard: { enabled: false },
      questions: [],
      blocks: [{ id: "block1", name: "Block 1", elements: [] }],
      endings: [],
      variables,
      embeddedFields,
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
      languages: [],
      triggers: [],
      styling: null,
      segment: null,
      recaptcha: null,
      autoClose: null,
      delay: 0,
      displayLimit: null,
      displayOption: "displayOnce",
      displayPercentage: null,
      recontactDays: null,
      showLanguageSwitch: null,
      isBackButtonHidden: false,
      isAutoProgressingEnabled: false,
      workspaceOverwrites: null,
    }) as unknown as TJsWorkspaceStateSurvey;

  const computedRow = (dataType: "number" | "string", defaultValue: number | string) => [
    {
      field: { key: null, name: "score", source: "computed" as const, dataType, defaultValue, locked: false },
      link: { storageKey: STORAGE_KEY },
    },
  ];

  const equalsStatic = (value: number | string): TConditionGroup => ({
    id: "group1",
    connector: "and",
    conditions: [
      {
        id: "condition1",
        operator: "equals",
        leftOperand: { type: "variable", value: STORAGE_KEY },
        rightOperand: { type: "static", value },
      },
    ],
  });

  test("the row's dataType wins over the legacy column's", () => {
    const legacyTextVariable = [
      { id: STORAGE_KEY, name: "score", type: "text" as const, value: "" },
    ] as TJsWorkspaceStateSurvey["variables"];

    expect(
      evaluateLogic(
        buildSurvey(legacyTextVariable, computedRow("number", 0)),
        {},
        { [STORAGE_KEY]: "42" },
        equalsStatic(42),
        "default"
      )
    ).toBe(true);

    expect(
      evaluateLogic(buildSurvey(legacyTextVariable), {}, { [STORAGE_KEY]: "42" }, equalsStatic(42), "default")
    ).toBe(false);
  });

  test("an empty row list means the survey has no computed fields, whatever the legacy column says", () => {
    // ENG-2412 removed the fallback: the rows are the whole answer, so a condition naming a field the
    // rows do not carry no longer resolves off `survey.variables`. Deleting a survey's rows now makes
    // its fields disappear rather than reappear.
    const legacyNumberVariable = [
      { id: STORAGE_KEY, name: "score", type: "number" as const, value: 0 },
    ] as TJsWorkspaceStateSurvey["variables"];

    expect(
      evaluateLogic(
        buildSurvey(legacyNumberVariable, []),
        {},
        { [STORAGE_KEY]: "42" },
        equalsStatic(42),
        "default"
      )
    ).toBe(false);
  });

  test("delta (a): a non-numeric stored value is still 0, not the declared default", () => {
    expect(
      evaluateLogic(
        buildSurvey([], computedRow("number", 5)),
        {},
        { [STORAGE_KEY]: "abc" },
        equalsStatic(0),
        "default"
      )
    ).toBe(true);
  });

  test('delta (a): a string field holding 0 is still "", not "0"', () => {
    expect(
      evaluateLogic(
        buildSurvey([], computedRow("string", "fallback")),
        {},
        { [STORAGE_KEY]: 0 },
        equalsStatic(""),
        "default"
      )
    ).toBe(true);
  });

  test('delta (d): a response missing the key evaluates as 0 / "", not the declared default', () => {
    expect(evaluateLogic(buildSurvey([], computedRow("number", 5)), {}, {}, equalsStatic(0), "default")).toBe(
      true
    );
    expect(
      evaluateLogic(buildSurvey([], computedRow("string", "gold")), {}, {}, equalsStatic(""), "default")
    ).toBe(true);
  });

  test("a number field compared against a hidden field still coerces the right operand", () => {
    // The engines' twin in packages/surveys pins this too; it is the branch the guard below sits in
    // front of, so both directions are asserted in both engines.
    const condition: TConditionGroup = {
      id: "group1",
      connector: "and",
      conditions: [
        {
          id: "condition1",
          operator: "equals",
          leftOperand: { type: "variable", value: STORAGE_KEY },
          rightOperand: { type: "hiddenField", value: "plan" },
        },
      ],
    };

    expect(
      evaluateLogic(
        buildSurvey([], computedRow("number", 0)),
        { plan: "42" },
        { [STORAGE_KEY]: 42 },
        condition,
        "default"
      )
    ).toBe(true);
  });

  /**
   * A condition can outlive the field it names: the variable is renamed or deleted, the logic rule
   * keeps the old storage key. The `dataType` read that drives the number coercion runs BEFORE the
   * operator switch, so an unguarded `undefined` throws there — and `evaluateSingleCondition`'s
   * try/catch turns that into a silent `false` rather than a visible crash, which on this side of the
   * fence quietly changes a quota's or a summary's answer. These assert the evaluated RESULT, not the
   * absence of a throw, precisely because the catch would hide one.
   */
  describe("a condition naming a field the survey no longer declares", () => {
    const staleOperand = (operator: TSingleCondition["operator"]): TConditionGroup => ({
      id: "group1",
      connector: "and",
      conditions: [
        {
          id: "condition1",
          operator,
          leftOperand: { type: "variable", value: "storage_key_of_a_deleted_variable" },
          rightOperand: { type: "hiddenField", value: "plan" },
        },
      ],
    });

    test("evaluates on its own merits instead of collapsing to false", () => {
      expect(
        evaluateLogic(
          buildSurvey([], computedRow("number", 0)),
          { plan: "42" },
          {},
          staleOperand("isNotSet"),
          "default"
        )
      ).toBe(true);
    });

    test("does not coerce the right operand, since the left operand's type is unknown", () => {
      expect(
        evaluateLogic(
          buildSurvey([], computedRow("number", 0)),
          { plan: "42" },
          {},
          staleOperand("isSet"),
          "default"
        )
      ).toBe(false);
    });
  });

  test('performCalculation seeds from 0 / "" and skips an undeclared field', () => {
    const calculate = (
      survey: TJsWorkspaceStateSurvey,
      action: TSurveyBlockLogicAction,
      data: TResponseData,
      calculations: TResponseVariables
    ) => performActions(survey, [action], data, calculations).calculations;

    expect(
      calculate(
        buildSurvey([], computedRow("number", 5)),
        {
          id: "a1",
          objective: "calculate",
          variableId: STORAGE_KEY,
          operator: "add",
          value: { type: "static", value: 3 },
        },
        {},
        {}
      )
    ).toEqual({ [STORAGE_KEY]: 3 });

    expect(
      calculate(
        buildSurvey([], computedRow("number", 5)),
        {
          id: "a1",
          objective: "calculate",
          variableId: "unknown_key",
          operator: "add",
          value: { type: "static", value: 3 },
        },
        {},
        {}
      )
    ).toEqual({});
  });

  describe("Set value on a true/false field (ENG-6973)", () => {
    const booleanRow = (storageKey: string, source: "computed" | "ingested") => ({
      field: {
        key: null,
        name: storageKey,
        source,
        dataType: "boolean" as const,
        defaultValue: null,
        locked: false,
      },
      link: { storageKey },
    });
    const survey = buildSurvey(
      [],
      [
        booleanRow(STORAGE_KEY, "computed"),
        booleanRow("source_flag", "computed"),
        booleanRow("is_pro", "ingested"),
      ]
    );
    const assign = (value: unknown): TSurveyBlockLogicAction =>
      ({
        id: "a1",
        objective: "calculate",
        variableId: STORAGE_KEY,
        operator: "assign",
        value,
      }) as TSurveyBlockLogicAction;
    const run = (value: unknown, data: TResponseData = {}, calculations: TResponseVariables = {}) =>
      performActions(survey, [assign(value)], data, calculations).calculations;

    test("stores a static True or False as a real boolean", () => {
      expect(run({ type: "static", value: true })).toEqual({ [STORAGE_KEY]: true });
      expect(run({ type: "static", value: false }, {}, { [STORAGE_KEY]: true })).toEqual({
        [STORAGE_KEY]: false,
      });
    });

    test('copies a passed-in "true" as the boolean true', () => {
      expect(run({ type: "hiddenField", value: "is_pro" }, { is_pro: "true" })).toEqual({
        [STORAGE_KEY]: true,
      });
    });

    test("copies another calculated true/false field", () => {
      expect(run({ type: "variable", value: "source_flag" }, {}, { source_flag: false })).toEqual({
        source_flag: false,
        [STORAGE_KEY]: false,
      });
    });

    test("an unset source leaves the target unset", () => {
      expect(run({ type: "hiddenField", value: "is_pro" })).toEqual({});
      expect(run({ type: "variable", value: "source_flag" }, {}, { [STORAGE_KEY]: true })).toEqual({
        [STORAGE_KEY]: true,
      });
    });

    test("a condition reads the stored boolean as True or False", () => {
      const equals = (value: string): TConditionGroup => ({
        id: "group1",
        connector: "and",
        conditions: [
          {
            id: "condition1",
            operator: "equals",
            leftOperand: { type: "variable", value: STORAGE_KEY },
            rightOperand: { type: "static", value },
          },
        ],
      });

      expect(evaluateLogic(survey, {}, { [STORAGE_KEY]: true }, equals("true"), "default")).toBe(true);
      expect(evaluateLogic(survey, {}, { [STORAGE_KEY]: false }, equals("false"), "default")).toBe(true);
      expect(evaluateLogic(survey, {}, { [STORAGE_KEY]: false }, equals("true"), "default")).toBe(false);
    });

    // A field retyped from true/false to number keeps its stored boolean, as in the survey bundle.
    test("a stored true/false on a number field counts as 0, not NaN", () => {
      const add: TSurveyBlockLogicAction = {
        id: "a1",
        objective: "calculate",
        variableId: STORAGE_KEY,
        operator: "add",
        value: { type: "static", value: 3 },
      };
      for (const stored of [true, false]) {
        expect(
          performActions(buildSurvey([], computedRow("number", 0)), [add], {}, { [STORAGE_KEY]: stored })
            .calculations
        ).toEqual({ [STORAGE_KEY]: 3 });
      }
    });

    test("a stored true/false on a text field reads as its text", () => {
      const concat: TSurveyBlockLogicAction = {
        id: "a1",
        objective: "calculate",
        variableId: STORAGE_KEY,
        operator: "concat",
        value: { type: "static", value: "!" },
      };
      expect(
        performActions(buildSurvey([], computedRow("string", "")), [concat], {}, { [STORAGE_KEY]: true })
          .calculations
      ).toEqual({ [STORAGE_KEY]: "true!" });
    });
  });
});
