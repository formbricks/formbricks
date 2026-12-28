import { condition, field, survey, t } from "./__mocks__/utils-fixtures";
import { describe, expect, test } from "vitest";
import type { TSingleCondition } from "@formbricks/types/surveys/logic";
import {
  SURVEY_FLOW_FIXTURE_IDS,
  surveyFlowFixture,
} from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  START_LOGIC_USE_INDEX,
  findHiddenFieldUse,
  findReservedFieldUse,
  findVariableUse,
} from "@/modules/survey/lib/field-use";
import {
  findBlockUsedInLogic,
  findElementUse,
  findElementUsedInLogic,
  findEndingCardUsedInLogic,
  findHiddenFieldUsedInLogic,
  findOptionUse,
  findOptionUsedInLogic,
  findVariableUsedInLogic,
  getActionObjectiveOptions,
  getConditionOperatorOptions,
  getConditionValueOptions,
  getFormatLeftOperandValue,
  getFormatRightOperandValue,
  getMatchValueProps,
  getNextPreselectChoiceIds,
  getPreselectChoiceOptions,
  getPreselectTargetOptions,
} from "./utils";

describe("operators that take no right-hand side", () => {
  const typed = survey([field({ storageKey: "plan", name: "Plan" })]);

  // Twelve operators share this rule and only `isSet` was pinned, so dropping any of the other
  // eleven left the editor drawing a value input for an operator the evaluator ignores.
  test.each([
    "isSet",
    "isNotSet",
    "isSkipped",
    "isSubmitted",
    "isAccepted",
    "isBooked",
    "isClicked",
    "isPartiallySubmitted",
  ] as const)("%s asks for nothing", (operator) => {
    expect(getMatchValueProps(condition({ type: "hiddenField", value: "plan" }, operator), typed, t)).toEqual(
      { show: false, options: [] }
    );
  });
});

describe("a rule before the first question counts as a use, so deleting what it names warns", () => {
  const ids = SURVEY_FLOW_FIXTURE_IDS;
  /** The fixture with only its rules before the first question: no block rule or fallback is a use. */
  const startRulesOnly = (): TSurvey => {
    const flowSurvey = structuredClone(surveyFlowFixture);
    flowSurvey.blocks = flowSurvey.blocks.map(({ logicFallback: _fallback, ...block }) => ({
      ...block,
      logic: [],
    }));
    return flowSurvey;
  };
  const withoutStartRules = (): TSurvey => ({ ...startRulesOnly(), startLogic: null });

  test("an ending a start rule screens out to", () => {
    expect(findEndingCardUsedInLogic(startRulesOnly(), ids.endings.notForYou)).toBe(START_LOGIC_USE_INDEX);
    expect(findEndingCardUsedInLogic(withoutStartRules(), ids.endings.notForYou)).toBe(-1);
  });

  test("a block a start rule jumps to", () => {
    expect(findBlockUsedInLogic(startRulesOnly(), ids.blocks.heavyUsers)).toBe(START_LOGIC_USE_INDEX);
  });

  test("an Embedded Data field a start rule reads or sets", () => {
    expect(findHiddenFieldUse(startRulesOnly(), ids.hiddenFields.panelId)).toEqual({
      kind: "startLogic",
      elementIndex: START_LOGIC_USE_INDEX,
    });
    expect(findVariableUse(startRulesOnly(), ids.variables.segment)?.kind).toBe("startLogic");
    expect(findVariableUse(withoutStartRules(), ids.variables.segment)?.kind).not.toBe("startLogic");
  });

  // The editor preview offers the page address as a test value only when something reads `url`.
  test("a reserved field a start rule reads, by its catalog name", () => {
    expect(findReservedFieldUse(startRulesOnly(), "url")?.kind).toBe("startLogic");
    expect(findReservedFieldUse(withoutStartRules(), "url")).toBeNull();
    expect(findReservedFieldUse(startRulesOnly(), "userAgent")).toBeNull();
  });
});

describe("a reference inside a Set value expression counts as used in logic (ENG-6935)", () => {
  // `signup_date` and `signed_up_at` appear in the fixture only inside the tenure step's formula.
  test("an ingested and a computed field read by a formula", () => {
    expect(
      findHiddenFieldUsedInLogic(surveyFlowFixture, SURVEY_FLOW_FIXTURE_IDS.hiddenFields.signupDate)
    ).not.toBe(-1);
    expect(findVariableUsedInLogic(surveyFlowFixture, SURVEY_FLOW_FIXTURE_IDS.variables.signedUpAt)).not.toBe(
      -1
    );
  });

  test("a question read by a formula", () => {
    // Only the score step left, so nothing else (a jump into csat's block) can count as a use.
    const flowSurvey = structuredClone(surveyFlowFixture);
    flowSurvey.blocks = flowSurvey.blocks.map((block) => ({
      ...block,
      logic: (block.logic ?? []).filter((rule) => rule.id === SURVEY_FLOW_FIXTURE_IDS.setValue.scoreRule),
    }));
    expect(findElementUsedInLogic(flowSurvey, "csat")).toBe(-1);

    const scoreStep = flowSurvey.blocks[1].logic![0];
    scoreStep.actions[0] = {
      ...scoreStep.actions[0],
      value: {
        type: "expression",
        value: { type: "call", fn: "abs", args: [{ type: "element", value: "csat" }] },
      },
    } as (typeof scoreStep.actions)[number];

    expect(findElementUsedInLogic(flowSurvey, "csat")).not.toBe(-1);
  });
});

describe("removal guards also see show-if (ENG-6931)", () => {
  // Without block logic, the fixture's only uses of "services" and its "prime" option are the show-if
  // of the Heavy users block (block 2, question "hours").
  const withoutLogic = (): TSurvey => {
    const flowSurvey = structuredClone(surveyFlowFixture);
    flowSurvey.blocks = flowSurvey.blocks.map((block) => ({ ...block, logic: [], logicFallback: undefined }));
    return flowSurvey;
  };
  const flatIndexOf = (targetSurvey: TSurvey, elementId: string) =>
    targetSurvey.blocks.flatMap((block) => block.elements).findIndex((element) => element.id === elementId);

  test("a question a block's show-if depends on is reported as used", () => {
    const flowSurvey = withoutLogic();
    // "recommend" copies "services", which a removal guard names first (ENG-6938); unlinked here.
    delete (flowSurvey.blocks[5].elements[12] as { optionsCopiedFrom?: string }).optionsCopiedFrom;

    expect(findElementUsedInLogic(flowSurvey, "services")).toBe(flatIndexOf(flowSurvey, "hours"));
  });

  test("a question another question's show-if depends on is reported as used", () => {
    const flowSurvey = withoutLogic();

    // "apple_reason" is shown only if "fav" is Apple TV+.
    expect(findElementUsedInLogic(flowSurvey, "fav")).toBe(flatIndexOf(flowSurvey, "apple_reason"));
  });

  // ENG-7437: removing a question or option a Pre-select answer step fills in would leave it dangling.
  test("a question and an option a Pre-select answer step targets are reported as used", () => {
    const preselect = {
      id: "preselectrule00000000001",
      conditions: { id: "preselectgroup0000000001", connector: "and" as const, conditions: [] },
      actions: [
        {
          id: "preselectaction000000001",
          objective: "preselectAnswer" as const,
          target: "bundle",
          value: { type: "choices" as const, choiceIds: ["no_bundle"] },
        },
      ],
    };
    const inBlock = withoutLogic();
    inBlock.blocks[3].logic = [preselect];
    const inStart: TSurvey = { ...withoutLogic(), startLogic: [preselect] };

    expect(findElementUsedInLogic(inBlock, "bundle")).toBe(flatIndexOf(inBlock, "concept"));
    expect(findOptionUsedInLogic(inBlock, "bundle", "no_bundle")).toBe(flatIndexOf(inBlock, "concept"));
    expect(findOptionUsedInLogic(inBlock, "bundle", "netflix_prime")).toBe(-1);
    expect(findElementUse(inStart, "bundle")).toEqual({
      kind: "startLogic",
      elementIndex: START_LOGIC_USE_INDEX,
    });
    expect(findOptionUse(inStart, "bundle", "no_bundle")).toEqual({
      kind: "startLogic",
      elementIndex: START_LOGIC_USE_INDEX,
    });
  });

  test("an option a show-if compares against is reported as used", () => {
    const flowSurvey = withoutLogic();

    expect(findOptionUsedInLogic(flowSurvey, "services", "prime")).toBe(flatIndexOf(flowSurvey, "hours"));
    // ENG-6937: "Apple TV+" in "fav" is offered only if "services" includes Apple TV+.
    expect(findOptionUsedInLogic(flowSurvey, "services", "apple")).toBe(flatIndexOf(flowSurvey, "fav"));
  });

  test("says which kind of use stops a removal, so the guard can word it (show-if, not logic)", () => {
    const flowSurvey = withoutLogic();

    expect(findElementUse(flowSurvey, "fav")).toEqual({
      kind: "showIf",
      elementIndex: flatIndexOf(flowSurvey, "apple_reason"),
    });
    expect(findOptionUse(flowSurvey, "services", "apple")).toEqual({
      kind: "showIf",
      elementIndex: flatIndexOf(flowSurvey, "fav"),
    });
    // With the fixture's logic back, a rule is what the guard names first.
    expect(findElementUse(surveyFlowFixture, "bundle")?.kind).toBe("logic");
  });

  test("a question an option's show-if depends on is reported as used (ENG-6937)", () => {
    const flowSurvey = withoutLogic();

    // Poster B in "ad_pick" is offered only once "brand_rank" is answered.
    expect(findElementUsedInLogic(flowSurvey, "brand_rank")).toBe(flatIndexOf(flowSurvey, "ad_pick"));
  });

  test("a hidden field a show-if reads is reported as used", () => {
    const flowSurvey = withoutLogic();
    const signupDate = SURVEY_FLOW_FIXTURE_IDS.hiddenFields.signupDate;
    expect(findHiddenFieldUsedInLogic(flowSurvey, signupDate)).toBe(-1);

    flowSurvey.blocks[4].elements[3].showIf = {
      id: "showifgroup0000000000010",
      connector: "and",
      conditions: [
        {
          id: "showifcond00000000000010",
          leftOperand: { type: "hiddenField", value: signupDate },
          operator: "isSet",
        },
      ],
    };

    expect(findHiddenFieldUsedInLogic(flowSurvey, signupDate)).toBe(flatIndexOf(flowSurvey, "email"));
  });

  test("a question whose options another question copies is reported as used (ENG-6938)", () => {
    const flowSurvey = withoutLogic();
    // Only the link left: no show-if anywhere reads "brand_rank".
    const adPick = flowSurvey.blocks[5].elements[4] as unknown as { choices: { showIf?: unknown }[] };
    adPick.choices.forEach((choice) => delete choice.showIf);
    expect(findElementUsedInLogic(flowSurvey, "brand_rank")).toBe(-1);

    const recommend = flowSurvey.blocks[5].elements[12] as unknown as Record<string, unknown>;
    recommend.optionsCopiedFrom = "brand_rank";

    expect(findElementUsedInLogic(flowSurvey, "brand_rank")).toBe(flatIndexOf(flowSurvey, "recommend"));
  });

  test("a real copy reports its source as copied, not as a show-if, though its options' show-ifs read it", () => {
    const flowSurvey = withoutLogic();
    // Every show-if of the survey's own goes; the ones a copy writes on its options stay: "recommend"
    // copies "services", each option shown only if it was picked there.
    flowSurvey.blocks.forEach((block) => {
      delete block.showIf;
      block.elements.forEach((element) => {
        delete element.showIf;
        if (element.id === "recommend") return;
        const choices = (element as { choices?: { showIf?: unknown }[] }).choices ?? [];
        choices.forEach((choice) => delete choice.showIf);
      });
    });
    const recommend = flowSurvey.blocks[5].elements[12] as unknown as { choices: { showIf?: unknown }[] };
    expect(recommend.choices.filter((choice) => choice.showIf)).toHaveLength(4);

    expect(findElementUse(flowSurvey, "services")).toEqual({
      kind: "copiedOptions",
      elementIndex: flatIndexOf(flowSurvey, "recommend"),
    });
  });
});

describe("getActionObjectiveOptions", () => {
  test("the action that writes a field is called Set value, as in the glossary and Add logic", () => {
    expect(getActionObjectiveOptions(t).find((option) => option.value === "calculate")?.label).toBe(
      "workspace.surveys.edit.flow.set_value"
    );
  });

  test("Pre-select answer offers the select and free text questions after the rule's block, never Other (ENG-7437)", () => {
    const after = (scope: number) =>
      getPreselectTargetOptions(surveyFlowFixture, scope, t).map((option) => option.value);

    // After the Concept block (index 3): the Overall block's questions, then the Profile block's.
    expect(after(3)).toEqual(["fav", "apple_reason", "bundle", "email", "recommend"]);
    // Before the first question every block comes later, the first one included.
    expect(after(-1)[0]).toBe("services");
    expect(after(-1)).toContain("hours");
    expect(after(5)).toEqual([]);

    const fav = surveyFlowFixture.blocks[4].elements[0];
    const withOther = {
      ...fav,
      choices: [
        ...("choices" in fav ? fav.choices : []),
        { id: "other", label: { default: "Other" }, code: "9" },
        { id: "retired", label: { default: "Retired" }, code: "8", hidden: true },
      ],
    };
    const offered = getPreselectChoiceOptions(withOther as typeof fav).map((option) => option.value);
    expect(offered).not.toContain("other");
    // A hidden (retired) option is never shown, so it is not offered either.
    expect(offered).not.toContain("retired");
    expect(getPreselectChoiceOptions(undefined)).toEqual([]);
  });

  test('a multi select\'s "None of these" is picked alone: it clears the others, and another pick clears it', () => {
    expect(getNextPreselectChoiceIds(["a", "b"], ["a", "b", "none"])).toEqual(["none"]);
    expect(getNextPreselectChoiceIds(["none"], ["none", "a"])).toEqual(["a"]);
    expect(getNextPreselectChoiceIds(["a"], ["a", "b"])).toEqual(["a", "b"]);
    // Removing a pick changes nothing else.
    expect(getNextPreselectChoiceIds(["a", "b"], ["b"])).toEqual(["b"]);
  });

  test("lists the rule types in Add logic's order, each with its own icon", () => {
    const options = getActionObjectiveOptions(t);

    expect(options.map((option) => [option.value, option.label])).toEqual([
      ["jumpToBlock", "workspace.surveys.edit.flow.jump_to"],
      ["calculate", "workspace.surveys.edit.flow.set_value"],
      ["preselectAnswer", "workspace.surveys.edit.flow.preselect_answer"],
      ["requireAnswer", "workspace.surveys.edit.require_answer"],
      ["markLowQuality", "workspace.surveys.edit.mark_as_low_quality"],
    ]);
    expect(new Set(options.map((option) => option.icon)).size).toBe(5);
    expect(options.every((option) => option.icon)).toBe(true);
  });
});

describe("ranking conditions in the editor (T21, ENG-6937)", () => {
  const rankedCondition: TSingleCondition = {
    id: "rankedcondition000000001",
    leftOperand: { type: "element", value: "brand_rank" },
    operator: "includesOneOf",
    rightOperand: { type: "static", value: [] },
  };

  test("a ranking offers 'includes one of' and its options, by id", () => {
    const operators = getConditionOperatorOptions(rankedCondition, surveyFlowFixture, t).map(
      (option) => option.value
    );
    expect(operators).toEqual(expect.arrayContaining(["includesOneOf", "includesAllOf"]));

    const props = getMatchValueProps(rankedCondition, surveyFlowFixture, t);
    const values = props.options.flatMap((group) => group.options.map((option) => option.value));
    expect(values).toEqual(["netflix", "disney", "prime"]);
  });
});

/**
 * ENG-6934: the editor shows a matrix condition's row and column the way the engines read them, by id,
 * so a row or column reordered in this session does not show the condition on another cell until the
 * save rewrites the positions.
 */
describe("matrix conditions by id in the editor", () => {
  const PROFILE = 5;
  const reordered = (): TSurvey => {
    const flowSurvey = structuredClone(surveyFlowFixture);
    const grid = flowSurvey.blocks
      .flatMap((block) => block.elements)
      .find((element) => element.id === "brand_grid") as { rows: unknown[]; columns: unknown[] };
    grid.rows.reverse();
    grid.columns.reverse();
    return flowSurvey;
  };
  const matrixCondition = (matrixSurvey: TSurvey): TSingleCondition =>
    matrixSurvey.blocks[PROFILE].logic![0].conditions.conditions[0] as TSingleCondition;

  test("the row picker shows the row the id names, after a reorder", () => {
    const reorderedSurvey = reordered();

    // Netflix (row_netflix) was row 0 and is now row 1.
    expect(getFormatLeftOperandValue(matrixCondition(reorderedSurvey), reorderedSurvey)).toBe("brand_grid.1");
  });

  test("the column picker shows the column the id names, after a reorder", () => {
    const reorderedSurvey = reordered();

    // Good (col_good) was column 1 and is now column 0.
    expect(getFormatRightOperandValue(matrixCondition(reorderedSurvey), reorderedSurvey)).toBe("0");
  });

  test("other conditions show their stored value", () => {
    const dateSurvey = structuredClone(surveyFlowFixture);
    const dateCondition = dateSurvey.blocks[PROFILE].logic![0].conditions.conditions[1] as TSingleCondition;

    expect(getFormatRightOperandValue(dateCondition, dateSurvey)).toBe("2026-01-01");
  });

  test("a row condition written in the id form alone gets the row operators", () => {
    const matrixSurvey = structuredClone(surveyFlowFixture);
    const rowCondition = matrixCondition(matrixSurvey);
    if (rowCondition.leftOperand.type === "element") rowCondition.leftOperand.meta = { rowId: "row_disney" };

    const operators = getConditionOperatorOptions(rowCondition, matrixSurvey, t).map(
      (option) => option.value
    );
    expect(operators).toContain("isAnyOf");
  });
});

/**
 * jobenjada review #27: a matrix in the condition picker says it is a Matrix, so its code isn't read
 * as its type, and its whole-question choice reads "Any row (…)" next to rows that read "Editor (…)".
 */
describe("a matrix in the condition picker", () => {
  const matrixOption = () =>
    getConditionValueOptions(surveyFlowFixture, t)
      .flatMap((group) => group.options)
      .find((option) => option.value === "brand_grid");

  test("carries a Matrix hint", () => {
    expect(matrixOption()?.meta?.badge).toBe("workspace.surveys.edit.matrix_badge");
  });

  test("offers its rows, then any row, each naming the question", () => {
    const [rows, anyRow] = matrixOption()?.children ?? [];
    const question = matrixOption()?.label;

    expect(rows.children?.map((row) => [row.value, row.label])).toEqual([
      ["brand_grid.0", `Netflix (${question})`],
      ["brand_grid.1", `Disney+ (${question})`],
    ]);
    expect([anyRow.value, anyRow.label]).toEqual([
      "brand_grid",
      `workspace.surveys.edit.matrix_all_fields (${question})`,
    ]);
  });
});
