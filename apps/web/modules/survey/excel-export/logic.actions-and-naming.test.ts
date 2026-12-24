import {
  BASE_BLOCK,
  BOOLEAN_VARIABLE_ID,
  EMPTY_BLOCK_ID,
  REDIRECT_ENDING_ID,
  SURVEY,
  THANKS_ENDING_ID,
  UNTITLED_ENDING_ID,
  VARIABLE_ID,
  blockWith,
  element,
  jumpToNext,
  onElement,
  render,
  t,
} from "./__mocks__/logic-fixtures";
import { createId } from "@paralleldrive/cuid2";
import { describe, expect, test } from "vitest";
import type { TSurveyBlock, TSurveyBlockLogicAction } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import type { TConditionGroup } from "@formbricks/types/surveys/logic";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { createLogicRenderer } from "./logic";

describe("createLogicRenderer: actions and fallback", () => {
  const always: TConditionGroup = {
    id: createId(),
    connector: "and",
    conditions: [{ id: createId(), leftOperand: onElement("score"), operator: "isSubmitted" }],
  };

  test.each([
    [{ objective: "sendEmail" }, "Unhandled logic action"],
    [
      { objective: "calculate", operator: "power", value: { type: "static", value: 2 } },
      "Unhandled calculation operator",
    ],
    [
      { objective: "calculate", operator: "assign", value: { type: "response", value: "score" } },
      "Unhandled logic operand",
    ],
  ] as const)("refuses to export unsupported logic %j", (input, error) => {
    const action = {
      id: createId(),
      variableId: VARIABLE_ID,
      ...input,
    } as unknown as TSurveyBlockLogicAction;
    const block = blockWith([{ conditions: always, actions: [action] }]);
    expect(() => render(block)).toThrow(error);
  });

  // ENG-7437: the options by their labels in the default language, or the value as typed.
  test("states a Pre-select answer with its options' labels, or its value", () => {
    expect(
      render(
        blockWith([
          {
            conditions: always,
            actions: [
              {
                id: createId(),
                objective: "preselectAnswer",
                target: "toppings",
                value: { type: "choices", choiceIds: ["nuts", "cream"] },
              },
              {
                id: createId(),
                objective: "preselectAnswer",
                target: "comment",
                value: { type: "static", value: "none" },
              },
            ],
          },
        ])
      )
    ).toBe(
      "If question “Headline of score” is submitted, then pre-select “Nuts”, “Cream” in question “Headline of toppings” and pre-select “none” in question “Headline of comment”."
    );
  });

  test("states every action of a rule, joined as a list", () => {
    expect(
      render(
        blockWith([
          {
            conditions: always,
            actions: [
              { id: createId(), objective: "requireAnswer", target: "comment" },
              {
                id: createId(),
                objective: "calculate",
                variableId: VARIABLE_ID,
                operator: "add",
                value: { type: "static", value: 10 },
              },
              jumpToNext,
            ],
          },
        ])
      )
    ).toBe(
      "If question “Headline of score” is submitted, then require an answer to question “Headline of comment”, add 10 to Total score, and jump to question “Headline of followup”."
    );
  });

  test.each<[string, TSurveyBlockLogicAction, string]>([
    [
      "assign",
      {
        id: "a",
        objective: "calculate",
        variableId: VARIABLE_ID,
        operator: "assign",
        value: { type: "element", value: "score" },
      },
      "set Total score to question “Headline of score”",
    ],
    [
      "concat",
      {
        id: "a",
        objective: "calculate",
        variableId: VARIABLE_ID,
        operator: "concat",
        value: { type: "static", value: "!" },
      },
      "append “!” to Total score",
    ],
    [
      "subtract",
      {
        id: "a",
        objective: "calculate",
        variableId: VARIABLE_ID,
        operator: "subtract",
        value: { type: "static", value: 1 },
      },
      "subtract 1 from Total score",
    ],
    [
      "multiply",
      {
        id: "a",
        objective: "calculate",
        variableId: VARIABLE_ID,
        operator: "multiply",
        value: { type: "static", value: 2 },
      },
      "multiply Total score by 2",
    ],
    [
      "divide",
      {
        id: "a",
        objective: "calculate",
        variableId: VARIABLE_ID,
        operator: "divide",
        value: { type: "hiddenField", value: "plan" },
      },
      "divide Total score by passed-in field Plan",
    ],
    [
      "True on a true/false field (ENG-6973)",
      {
        id: "a",
        objective: "calculate",
        variableId: BOOLEAN_VARIABLE_ID,
        operator: "assign",
        value: { type: "static", value: true },
      },
      "set Qualified to True",
    ],
    [
      "a jump to an ending",
      { id: "a", objective: "jumpToBlock", target: THANKS_ENDING_ID },
      "jump to the ending “Thanks!”",
    ],
    [
      "a jump to a redirect",
      { id: "a", objective: "jumpToBlock", target: REDIRECT_ENDING_ID },
      "jump to the ending “Website”",
    ],
    [
      "a jump to an untitled ending",
      { id: "a", objective: "jumpToBlock", target: UNTITLED_ENDING_ID },
      "jump to ending 3",
    ],
    [
      "a jump to a block without questions",
      { id: "a", objective: "jumpToBlock", target: EMPTY_BLOCK_ID },
      "jump to block “Empty block”",
    ],
  ])("states %s", (_case, action, phrase) => {
    expect(render(blockWith([{ conditions: always, actions: [action] }]))).toBe(
      `If question “Headline of score” is submitted, then ${phrase}.`
    );
  });

  test("puts one rule on each line, then the fallback", () => {
    expect(
      render(
        blockWith(
          [
            { conditions: always, actions: [jumpToNext] },
            {
              conditions: always,
              actions: [{ id: createId(), objective: "jumpToBlock", target: THANKS_ENDING_ID }],
            },
          ],
          THANKS_ENDING_ID
        )
      )
    ).toBe(
      [
        "If question “Headline of score” is submitted, then jump to question “Headline of followup”.",
        "If question “Headline of score” is submitted, then jump to the ending “Thanks!”.",
        "Otherwise, jump to the ending “Thanks!”.",
      ].join("\n")
    );
  });

  test("is empty for a block without logic", () => {
    expect(render({ ...BASE_BLOCK } as unknown as TSurveyBlock)).toBe("");
  });

  test("lists a rule's actions the way the exporting user's locale lists things", () => {
    // The sentences come from `t`, already the user's; the list of actions is joined in their locale.
    const sentence = createLogicRenderer({ survey: SURVEY, t, locale: "de-DE" })(
      blockWith([
        {
          conditions: always,
          actions: [{ id: createId(), objective: "requireAnswer", target: "comment" }, jumpToNext],
        },
      ])
    );

    expect(sentence).toBe(
      "If question “Headline of score” is submitted, then require an answer to question “Headline of comment” und jump to question “Headline of followup”."
    );
  });
});

describe("createLogicRenderer: how a rule names a question", () => {
  const ruleOn = (elementId: string): TSurveyBlock =>
    ({
      id: createId(),
      name: "Block",
      elements: [],
      logic: [
        {
          id: createId(),
          conditions: {
            id: createId(),
            connector: "and",
            conditions: [
              {
                id: createId(),
                leftOperand: { type: "element", value: elementId },
                operator: "isSubmitted",
              },
            ],
          },
          actions: [{ id: createId(), objective: "requireAnswer", target: elementId }],
        },
      ],
    }) as unknown as TSurveyBlock;

  const renderWith = (headlines: Record<string, string>, elementId: string) => {
    const survey = {
      ...SURVEY,
      blocks: [
        {
          id: createId(),
          name: "Block",
          elements: Object.entries(headlines).map(([id, headline]) =>
            element(id, TSurveyElementTypeEnum.OpenText, { headline: { default: headline } })
          ),
        },
      ],
    } as unknown as TSurvey;
    return createLogicRenderer({ survey, t, locale: "en-US" })(ruleOn(elementId));
  };

  test("by its headline as the reader sees it: markup gone, on one line", () => {
    expect(renderWith({ q1: "<p>How did you\n  hear <b>about</b> us?</p>" }, "q1")).toBe(
      "If question “How did you hear about us?” is submitted, then require an answer to question “How did you hear about us?”."
    );
  });

  test("a matrix row of a question named by its id stays named by its id", () => {
    const survey = {
      ...SURVEY,
      blocks: [
        {
          id: createId(),
          name: "Block",
          elements: [
            element("m", TSurveyElementTypeEnum.Matrix, {
              headline: { default: "" },
              rows: [{ id: "r", label: { default: "Price" } }],
              columns: [{ id: "c", label: { default: "Good" } }],
            }),
          ],
        },
      ],
    } as unknown as TSurvey;
    const block = {
      id: createId(),
      name: "Block",
      elements: [],
      logic: [
        {
          id: createId(),
          conditions: {
            id: createId(),
            connector: "and",
            conditions: [
              {
                id: createId(),
                leftOperand: { type: "element", value: "m", meta: { row: "0" } },
                operator: "isSubmitted",
              },
            ],
          },
          actions: [{ id: createId(), objective: "requireAnswer", target: "m" }],
        },
      ],
    } as unknown as TSurveyBlock;

    expect(createLogicRenderer({ survey, t, locale: "en-US" })(block)).toBe(
      "If question m, row “Price” is submitted, then require an answer to question m."
    );
  });

  test("cut after a word, the ellipsis not after a space", () => {
    // The 59th character is a space: the label ends on the word before it.
    const headline = `${"c".repeat(58)} ${"d".repeat(20)}`;

    expect(renderWith({ q1: headline }, "q1")).toContain(`question “${"c".repeat(58)}…”`);
  });

  test("cut to 60 characters, with an ellipsis", () => {
    const headline = `${"a".repeat(70)} end`;

    expect(renderWith({ q1: headline }, "q1")).toContain(`question “${"a".repeat(59)}…”`);
  });

  test.each([
    ["is empty", { q1: "<p> </p>", q2: "Other" }],
    ["reads the same as another's", { q1: "Why?", q2: "Why?" }],
    [
      "reads the same as another's once cut",
      { q1: `${"b".repeat(60)} first`, q2: `${"b".repeat(60)} second` },
    ],
  ])("by its id when its headline %s, so no two questions read alike", (_case, headlines) => {
    expect(renderWith(headlines, "q1")).toBe(
      "If question q1 is submitted, then require an answer to question q1."
    );
  });
});
