import {
  addToScore,
  advance,
  always,
  block,
  hiddenFieldIsSet,
  makeSurvey,
  rule,
} from "./__mocks__/block-flow-setup";
import { describe, expect, test } from "vitest";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { type TSurveyBlockLogic } from "@formbricks/types/surveys/blocks";
import { enterBlock } from "./block-flow";
import { type TStartSurveyInput, startSurvey } from "./start-survey";

describe("startSurvey: rules before the first question (ENG-6932)", () => {
  const fieldIs = (fieldId: string, value: string) => ({
    id: `cond-${fieldId}`,
    connector: "and" as const,
    conditions: [
      {
        id: `c-${fieldId}`,
        operator: "equals" as const,
        leftOperand: { type: "hiddenField" as const, value: fieldId },
        rightOperand: { type: "static" as const, value },
      },
    ],
  });

  const startRule = (
    id: string,
    fieldId: string,
    value: string,
    actions: TSurveyBlockLogic["actions"]
  ): TSurveyBlockLogic => ({ id, conditions: fieldIs(fieldId, value), actions });

  const jumpTo = (target: string) => ({ id: `jump-${target}`, objective: "jumpToBlock" as const, target });
  const setScore = (value: number) => ({
    id: `set-${String(value)}`,
    objective: "calculate" as const,
    variableId: "score",
    operator: "assign" as const,
    value: { type: "static" as const, value },
  });

  const withStart = (
    startLogic: TSurveyBlockLogic[] | null | undefined,
    { welcome = false }: { welcome?: boolean } = {}
  ): TJsWorkspaceStateSurvey => {
    const survey = makeSurvey([block("b1"), block("b2"), block("b3")]);
    return { ...survey, startLogic, welcomeCard: { ...survey.welcomeCard, enabled: welcome } };
  };

  const start = (survey: TJsWorkspaceStateSurvey, overrides: Partial<TStartSurveyInput> = {}) =>
    startSurvey({
      survey,
      responseData: {},
      variables: { score: 0 },
      selectedLanguage: "default",
      reservedFieldValues: {},
      ...overrides,
    });

  const screener = [
    startRule("screen-out", "panel", "none", [jumpTo("end2")]),
    startRule("heavy", "seg", "heavy", [setScore(10), jumpTo("b3")]),
  ];

  test("without rules, the survey starts as it always did", () => {
    expect(start(withStart(undefined))).toMatchObject({ firstCardId: "b1", finished: false });
    expect(start(withStart(null, { welcome: true }))).toMatchObject({
      firstCardId: "start",
      startBlockId: undefined,
      finished: false,
    });
    expect(start(withStart([]), { startAtBlockId: "b2" })).toMatchObject({ firstCardId: "b2" });
  });

  // ENG-7431: a one-step Set value from a reserved (metadata) field, before the first question.
  test("a start rule's one-step Set value reads a reserved field", () => {
    const fromPagesViewed = {
      id: "set-pages",
      objective: "calculate" as const,
      variableId: "score",
      operator: "assign" as const,
      value: { type: "reserved" as const, value: "visitPagesViewed" },
    };
    const result = start(withStart([startRule("pages", "seg", "heavy", [fromPagesViewed])]), {
      responseData: { seg: "heavy" },
      reservedFieldValues: { visitPagesViewed: 6 },
    });

    expect(result.variables).toEqual({ score: 6 });
  });

  test("falls through to the first block when no rule matches", () => {
    const result = start(withStart(screener), { responseData: { panel: "p1", seg: "light" } });

    expect(result).toEqual({
      firstCardId: "b1",
      startBlockId: undefined,
      finished: false,
      endingId: undefined,
      variables: { score: 0 },
      markLowQuality: false,
      preselections: {},
    });
  });

  test("a screen-out shows only the ending, before the welcome card", () => {
    const result = start(withStart(screener, { welcome: true }), { responseData: { panel: "none" } });

    expect(result).toMatchObject({ firstCardId: "end2", finished: true, endingId: "end2" });
  });

  test("a screen-out also applies on a start-at link, so screening can't be skipped", () => {
    const result = start(withStart(screener), { responseData: { panel: "none" }, startAtBlockId: "b2" });

    expect(result).toMatchObject({ firstCardId: "end2", finished: true, endingId: "end2" });
  });

  test("a jump to a block goes there, and the welcome card still shows first and leads there", () => {
    const noWelcome = start(withStart(screener), { responseData: { seg: "heavy" } });
    const welcome = start(withStart(screener, { welcome: true }), { responseData: { seg: "heavy" } });

    expect(noWelcome).toMatchObject({ firstCardId: "b3", startBlockId: "b3", finished: false });
    expect(welcome).toMatchObject({ firstCardId: "start", startBlockId: "b3", finished: false });
  });

  test("a jump wins over a start-at link; without one, the start-at block is kept", () => {
    expect(
      start(withStart(screener), { responseData: { seg: "heavy" }, startAtBlockId: "b2" })
    ).toMatchObject({ firstCardId: "b3" });
    expect(
      start(withStart(screener), { responseData: { seg: "light" }, startAtBlockId: "b2" })
    ).toMatchObject({ firstCardId: "b2" });
  });

  test("a set value is carried into the first page's submit", () => {
    const survey = withStart([startRule("tag", "seg", "heavy", [setScore(10)])]);
    const started = start(survey, { responseData: { seg: "heavy" } });

    expect(started).toMatchObject({ firstCardId: "b1", variables: { score: 10 } });

    const firstPage = advance(survey, { variables: started.variables, responseData: { seg: "heavy" } });
    expect(firstPage.variables).toEqual({ score: 10 });
  });

  test("the first jump wins, and every matching rule's calculations run", () => {
    const survey = withStart([
      startRule("first", "seg", "heavy", [setScore(1), jumpTo("b2")]),
      startRule("second", "seg", "heavy", [
        { ...setScore(5), id: "add", operator: "add" as const },
        jumpTo("end1"),
      ]),
    ]);

    expect(start(survey, { responseData: { seg: "heavy" } })).toMatchObject({
      firstCardId: "b2",
      finished: false,
      variables: { score: 6 },
    });
  });

  test("a jump to a deleted block or ending counts as no jump", () => {
    const survey = withStart([startRule("stale", "seg", "heavy", [jumpTo("gone")])]);

    expect(start(survey, { responseData: { seg: "heavy" } })).toMatchObject({
      firstCardId: "b1",
      finished: false,
    });
  });

  test("rules read reserved fields too", () => {
    const survey = withStart([
      {
        id: "lang",
        conditions: {
          id: "g",
          connector: "and",
          conditions: [
            {
              id: "c",
              operator: "equals",
              leftOperand: { type: "reserved", value: "language" },
              rightOperand: { type: "static", value: "de" },
            },
          ],
        },
        actions: [jumpTo("end1")],
      },
    ]);

    expect(start(survey, { reservedFieldValues: { language: "de" } })).toMatchObject({
      firstCardId: "end1",
      finished: true,
    });
  });

  describe("Mark as low quality before the first question (ENG-6952)", () => {
    const markLowQuality = { id: "lq", objective: "markLowQuality" as const };

    test("a rule on a URL parameter asks for Low quality, and the respondent carries on", () => {
      const survey = withStart([startRule("panel", "source", "bad-panel", [markLowQuality])], {
        welcome: true,
      });

      expect(start(survey, { responseData: { source: "bad-panel" } })).toMatchObject({
        firstCardId: "start",
        finished: false,
        markLowQuality: true,
      });
      expect(start(survey, { responseData: { source: "good-panel" } }).markLowQuality).toBe(false);
    });

    test("runs alongside a jump and a set value: the respondent goes there with the value set", () => {
      const survey = withStart([
        startRule("panel", "source", "bad-panel", [markLowQuality, setScore(7), jumpTo("b2")]),
      ]);

      expect(start(survey, { responseData: { source: "bad-panel" } })).toMatchObject({
        firstCardId: "b2",
        variables: { score: 7 },
        markLowQuality: true,
      });
    });

    test("a rule that marks it counts even when another rule screens the respondent out", () => {
      const survey = withStart([
        startRule("screen-out", "panel", "none", [jumpTo("end2")]),
        startRule("bad", "source", "bad-panel", [markLowQuality]),
      ]);

      expect(start(survey, { responseData: { panel: "none", source: "bad-panel" } })).toMatchObject({
        firstCardId: "end2",
        finished: true,
        endingId: "end2",
        markLowQuality: true,
      });
    });
  });

  test("a jump to a block that is not shown passes over it, as entering any block does (ENG-6931)", () => {
    const survey = withStart([startRule("heavy", "seg", "heavy", [jumpTo("b2")])]);
    const hiddenB2: TJsWorkspaceStateSurvey = {
      ...survey,
      blocks: survey.blocks.map((item) =>
        item.id === "b2"
          ? {
              ...item,
              showIf: {
                id: "g-b2",
                connector: "and",
                conditions: [
                  {
                    id: "c-b2",
                    operator: "isSet",
                    leftOperand: { type: "hiddenField", value: "panel" },
                  },
                ],
              },
            }
          : item
      ),
    };
    const started = start(hiddenB2, { responseData: { seg: "heavy" } });

    expect(started.firstCardId).toBe("b2");
    expect(
      enterBlock({
        survey: hiddenB2,
        blockId: started.firstCardId,
        responseData: { seg: "heavy" },
        variables: started.variables,
        selectedLanguage: "default",
        reservedFieldValues: {},
      })
    ).toMatchObject({ nextCardId: "b3", skippedBlockIds: ["b2"] });
  });
});

describe("Mark as low quality (ENG-6933)", () => {
  const markLowQuality = (id: string) => ({ id, objective: "markLowQuality" as const });

  test("a firing rule asks for Low quality, and the respondent carries on to the next block", () => {
    const survey = makeSurvey([
      block("b1", { logic: [rule("r1", "a", [markLowQuality("lq")])] }),
      block("b2"),
    ]);

    const result = advance(survey, { submittedData: { "b1-q": "a" } });

    expect(result).toMatchObject({ markLowQuality: true, nextCardId: "b2", finished: false });
  });

  test("a rule that does not fire doesn't ask for it", () => {
    const survey = makeSurvey([
      block("b1", { logic: [rule("r1", "a", [markLowQuality("lq")])] }),
      block("b2"),
    ]);

    expect(advance(survey, { submittedData: { "b1-q": "b" } }).markLowQuality).toBe(false);
    expect(advance(makeSurvey([block("b1"), block("b2")])).markLowQuality).toBe(false);
  });

  test("runs alongside the rule's other actions: its jump and its calculations still apply", () => {
    const survey = makeSurvey([
      block("b1", {
        logic: [
          rule("r1", "a", [
            markLowQuality("lq"),
            addToScore("s", 3),
            { id: "j", objective: "jumpToBlock", target: "end2" },
          ]),
        ],
      }),
      block("b2"),
    ]);

    expect(advance(survey, { variables: { score: 1 } })).toMatchObject({
      markLowQuality: true,
      finished: true,
      endingId: "end2",
      variables: { score: 4 },
    });
  });

  test("a later rule that marks it counts even when an earlier rule already jumped", () => {
    const survey = makeSurvey([
      block("b1", {
        logic: [
          rule("r1", "a", [{ id: "j", objective: "jumpToBlock", target: "b3" }]),
          rule("r2", "a", [markLowQuality("lq")]),
        ],
      }),
      block("b2"),
      block("b3"),
    ]);

    expect(advance(survey)).toMatchObject({ markLowQuality: true, nextCardId: "b3" });
  });

  test("a block passed over by show-if marks it when its logic does, as if submitted with no answers", () => {
    const survey = makeSurvey([
      block("b1"),
      block("b2", { showIf: hiddenFieldIsSet("panel_id"), logic: [always("r2", [markLowQuality("lq")])] }),
      block("b3"),
    ]);

    expect(advance(survey)).toMatchObject({
      markLowQuality: true,
      nextCardId: "b3",
      skippedBlockIds: ["b2"],
    });
    expect(
      enterBlock({
        survey,
        blockId: "b2",
        responseData: {},
        variables: {},
        selectedLanguage: "default",
        reservedFieldValues: {},
      })
    ).toMatchObject({ markLowQuality: true, nextCardId: "b3" });
  });
});
