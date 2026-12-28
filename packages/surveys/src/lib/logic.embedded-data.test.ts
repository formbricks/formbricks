import { STORAGE_KEY, buildSurvey } from "./__mocks__/logic-setup";
import { describe, expect, test } from "vitest";
import {
  RESERVED_FIELD_CATALOG,
  buildEmbeddedLookup,
  projectClientReservedValues,
} from "@formbricks/types/embedded-data-resolver";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { type TResponseData, type TResponseVariables } from "@formbricks/types/responses";
import { type TSurveyBlockLogicAction } from "@formbricks/types/surveys/blocks";
import { type TConditionGroup, type TSingleCondition } from "@formbricks/types/surveys/logic";
import { type TSurveyVariable } from "@formbricks/types/surveys/types";
import { evaluateLogic, performActions } from "./logic";

/**
 * ENG-1837 repointed the *definition* lookup for computed fields onto the EmbeddedData tables while
 * leaving every value expression alone. These tests pin both halves: that the inlined rows are what
 * the engine reads, and that the four deltas `resolveEmbeddedValue` documents are NOT inherited —
 * each case below flips if someone later "simplifies" a call site onto the resolver.
 */
describe("computed fields resolve through the inlined EmbeddedData rows", () => {
  const computedRow = (dataType: "number" | "string", defaultValue: number | string) => [
    {
      field: { name: "score", key: null, source: "computed" as const, dataType, defaultValue, locked: false },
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
    const legacyTextVariable: TSurveyVariable[] = [
      { id: STORAGE_KEY, name: "score", type: "text", value: "" },
    ];

    // Row says number: "42" is read as the number 42 and equals the static 42.
    expect(
      evaluateLogic(
        buildSurvey(legacyTextVariable, computedRow("number", 0)),
        {},
        { [STORAGE_KEY]: "42" },
        equalsStatic(42),
        "default"
      )
    ).toBe(true);

    // Same survey without the join: the legacy column's "text" applies and "42" stays a string.
    expect(
      evaluateLogic(buildSurvey(legacyTextVariable), {}, { [STORAGE_KEY]: "42" }, equalsStatic(42), "default")
    ).toBe(false);
  });

  test("an empty row list means the survey has no computed fields, whatever the column says", () => {
    // ENG-2412 removed the fallback, so a condition naming a field the rows do not carry no longer
    // resolves off `survey.variables`. At runtime the payload always inlines the rows, so this is
    // only reachable for a survey whose rows were deleted — and then the field really is gone.
    const legacyNumberVariable: TSurveyVariable[] = [
      { id: STORAGE_KEY, name: "score", type: "number", value: 0 },
    ];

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
    // resolveEmbeddedValue would fail coercion and fall back to defaultValue (5); logic must not.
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

  test("an operand pointing at no declared field resolves to undefined", () => {
    expect(
      evaluateLogic(
        buildSurvey([], computedRow("number", 0)),
        {},
        {},
        {
          id: "group1",
          connector: "and",
          conditions: [
            {
              id: "condition1",
              operator: "isSet",
              leftOperand: { type: "variable", value: "unknown_key" },
            },
          ],
        },
        "default"
      )
    ).toBe(false);
  });

  test("a number field compared against a hidden field still coerces the right operand", () => {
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
   * try/catch turns that into a silent `false` rather than a visible crash, quietly sending the
   * respondent down the wrong branch. These assert the evaluated RESULT, not the absence of a throw,
   * precisely because the catch would hide one.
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
      // The left operand resolves to no value, so `isNotSet` is genuinely true. Without the guard the
      // `.dataType` read throws first and the catch returns false.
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
      // `isSet` on an unresolvable left operand is false either way; the point is that it is false by
      // evaluating, not by throwing — paired with the case above, which would flip.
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

  describe("performCalculation", () => {
    const calculate = (
      survey: TJsWorkspaceStateSurvey,
      action: TSurveyBlockLogicAction,
      data: TResponseData,
      calculations: TResponseVariables
    ) => performActions(survey, [action], data, calculations).calculations;

    test('seeds an unset number field from 0 and a string field from ""', () => {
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
          buildSurvey([], computedRow("string", "gold")),
          {
            id: "a1",
            objective: "calculate",
            variableId: STORAGE_KEY,
            operator: "concat",
            value: { type: "static", value: "x" },
          },
          {},
          {}
        )
      ).toEqual({ [STORAGE_KEY]: "x" });
    });

    test("a stored true/false on a number field counts as 0, not NaN", () => {
      expect(
        calculate(
          buildSurvey([], computedRow("number", 0)),
          {
            id: "a1",
            objective: "calculate",
            variableId: STORAGE_KEY,
            operator: "add",
            value: { type: "static", value: 3 },
          },
          {},
          { [STORAGE_KEY]: false }
        )
      ).toEqual({ [STORAGE_KEY]: 3 });
    });

    test("a calculation on a field the survey does not declare is skipped", () => {
      expect(
        calculate(
          buildSurvey([], computedRow("number", 0)),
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

    describe("a number field reading an answer or hidden field (ENG-7378)", () => {
      const fromOperand = (
        operator: "assign" | "add",
        value: { type: "element" | "hiddenField"; value: string }
      ): TSurveyBlockLogicAction => ({
        id: "a1",
        objective: "calculate",
        variableId: STORAGE_KEY,
        operator,
        value,
      });

      test.each([
        ["an answer", { type: "element" as const, value: "q1" }, { q1: "42" }],
        ["a hidden field", { type: "hiddenField" as const, value: "plan" }, { plan: "42" }],
      ])("assign stores %s holding a numeric text as a number", (_label, operand, data) => {
        expect(
          calculate(buildSurvey([], computedRow("number", 0)), fromOperand("assign", operand), data, {})
        ).toEqual({ [STORAGE_KEY]: 42 });
      });

      test.each([
        ["an answer", { type: "element" as const, value: "q1" }, { q1: "2.5" }],
        ["a hidden field", { type: "hiddenField" as const, value: "plan" }, { plan: "2.5" }],
      ])("add sums %s holding a numeric text into the field", (_label, operand, data) => {
        expect(
          calculate(buildSurvey([], computedRow("number", 0)), fromOperand("add", operand), data, {
            [STORAGE_KEY]: 10,
          })
        ).toEqual({ [STORAGE_KEY]: 12.5 });
      });

      test("assign keeps a number answer a number", () => {
        expect(
          calculate(
            buildSurvey([], computedRow("number", 0)),
            fromOperand("assign", { type: "element", value: "q1" }),
            { q1: 7 },
            {}
          )
        ).toEqual({ [STORAGE_KEY]: 7 });
      });

      test("assign keeps a text that is not a number as text", () => {
        expect(
          calculate(
            buildSurvey([], computedRow("number", 0)),
            fromOperand("assign", { type: "hiddenField", value: "plan" }),
            { plan: "gold" },
            {}
          )
        ).toEqual({ [STORAGE_KEY]: "gold" });
      });

      // `Number("")` is 0, so a blank would read as a real 0 and an `isSkipped` condition would miss it.
      test.each(["", "   "])("assign keeps a blank hidden field (%j) blank", (blank) => {
        expect(
          calculate(
            buildSurvey([], computedRow("number", 5)),
            fromOperand("assign", { type: "hiddenField", value: "plan" }),
            { plan: blank },
            {}
          )
        ).toEqual({ [STORAGE_KEY]: blank });
      });

      test("a text field keeps a numeric text as text", () => {
        expect(
          calculate(
            buildSurvey([], computedRow("string", "")),
            fromOperand("assign", { type: "hiddenField", value: "plan" }),
            { plan: "42" },
            {}
          )
        ).toEqual({ [STORAGE_KEY]: "42" });
      });
    });

    // ENG-7431: the one-step shape the API accepts for "set to a metadata value". It used to write nothing,
    // so pages viewed stored 0 however many pages the visit had.
    describe("a reserved (metadata) operand", () => {
      const fromReserved = (operator: "assign" | "add", name: string): TSurveyBlockLogicAction => ({
        id: "a1",
        objective: "calculate",
        variableId: STORAGE_KEY,
        operator,
        value: { type: "reserved", value: name },
      });
      const run = (
        survey: TJsWorkspaceStateSurvey,
        action: TSurveyBlockLogicAction,
        calculations: TResponseVariables,
        embeddedValues: TResponseData
      ) => performActions(survey, [action], {}, calculations, { embeddedValues }).calculations;
      // The map the survey builds at runtime, from the catalog: a name the catalog does not use reads
      // as unset here, as it does for a respondent.
      const lookup = (survey: TJsWorkspaceStateSurvey, meta: Record<string, unknown>) =>
        buildEmbeddedLookup(
          survey,
          projectClientReservedValues(RESERVED_FIELD_CATALOG, {
            surveyId: "survey_1",
            language: null,
            data: {},
            variables: {},
            ttc: {},
            meta,
          }),
          {}
        );

      test("assign stores the pages a visit viewed", () => {
        const survey = buildSurvey([], computedRow("number", 0));
        expect(
          run(survey, fromReserved("assign", "visitPagesViewed"), {}, lookup(survey, { visitPagesViewed: 6 }))
        ).toEqual({ [STORAGE_KEY]: 6 });
      });

      test("add sums a numeric reserved field into a number field", () => {
        expect(
          run(
            buildSurvey([], computedRow("number", 0)),
            fromReserved("add", "visitPagesViewed"),
            { [STORAGE_KEY]: 1 },
            { visitPagesViewed: "4" }
          )
        ).toEqual({ [STORAGE_KEY]: 5 });
      });

      test("a text field keeps the text", () => {
        const survey = buildSurvey([], computedRow("string", ""));
        expect(
          run(survey, fromReserved("assign", "pagePath"), {}, lookup(survey, { pagePath: "/pricing" }))
        ).toEqual({ [STORAGE_KEY]: "/pricing" });
      });

      // `"https://…" + 1` would be NaN, which a response cannot store.
      test("a number field ignores a text reserved field", () => {
        const survey = buildSurvey([], computedRow("number", 3));
        expect(
          run(
            survey,
            fromReserved("add", "url"),
            { [STORAGE_KEY]: 3 },
            lookup(survey, { url: "https://example.com" })
          )
        ).toEqual({ [STORAGE_KEY]: 3 });
      });

      // A server-derived name (country, …) and a name the catalog does not use (a lowercased one) are
      // not in the map: the field keeps its value rather than gaining a manufactured 0 or "".
      test.each(["country", "visitpagesviewed"])("%s writes nothing", (name) => {
        const survey = buildSurvey([], computedRow("number", 3));
        expect(
          run(survey, fromReserved("assign", name), {}, lookup(survey, { visitPagesViewed: 6 }))
        ).toEqual({});
      });
    });

    test('a legacy "question" operand stays unresolved', () => {
      expect(
        calculate(
          buildSurvey([], computedRow("number", 0)),
          {
            id: "a1",
            objective: "calculate",
            variableId: STORAGE_KEY,
            operator: "add",
            // Admitted at the type level by ZDynamicLogicFieldValueDeprecated; normalized to
            // "element" at the API boundary, so the engines deliberately leave it unresolved.
            value: { type: "question", value: "q1" },
          } as unknown as TSurveyBlockLogicAction,
          { q1: 3 },
          {}
        )
      ).toEqual({});
    });
  });
});
