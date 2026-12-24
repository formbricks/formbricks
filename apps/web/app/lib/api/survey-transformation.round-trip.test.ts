import { describe, expect, test } from "vitest";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyCTAElement } from "@formbricks/types/surveys/elements";
import { TSurveyQuestion, TSurveyQuestionTypeEnum } from "@formbricks/types/surveys/types";
import {
  transformBlocksToQuestions,
  transformQuestionsToBlocks,
  withoutInternalSurveyProjections,
} from "./survey-transformation";

type TCoded = {
  code: string;
  choices: { code: string }[];
  rows: { code: string }[];
  columns: { code: string }[];
};

describe("Logic Fallback Transformation", () => {
  test("should convert logicFallback question ID to block ID", () => {
    const questions = [
      {
        id: "q1",
        type: "text",
        headline: { default: "Question 1" },
        required: false,
        inputType: "text",
        logicFallback: "q2",
      },
      {
        id: "q2",
        type: "text",
        headline: { default: "Question 2" },
        required: false,
        inputType: "text",
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(questions, []);

    expect(blocks[0].logicFallback).toBeDefined();
    expect(blocks[0].logicFallback).toBe(blocks[1].id);
  });

  test("should handle logicFallback pointing to ending", () => {
    const endings = [{ id: "end1", type: "endScreen" as const, headline: { default: "Thank you" } }];
    const questions = [
      {
        id: "q1",
        type: "text",
        headline: { default: "Question 1" },
        required: false,
        inputType: "text",
        logicFallback: "end1",
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(questions, endings);

    expect(blocks[0].logicFallback).toBe("end1");
  });

  test("should convert block logicFallback to question ID", () => {
    const blocks = [
      {
        id: "b1",
        name: "Block 1",
        elements: [
          {
            id: "q1",
            type: "text",
            headline: { default: "Question 1" },
            required: false,
            inputType: "text",
          },
        ],
        logicFallback: "b2",
      },
      {
        id: "b2",
        name: "Block 2",
        elements: [
          {
            id: "q2",
            type: "text",
            headline: { default: "Question 2" },
            required: false,
            inputType: "text",
          },
        ],
      },
    ] as unknown as TSurveyBlock[];

    const questions = transformBlocksToQuestions(blocks, []);

    expect(questions[0].logicFallback).toBe("q2");
  });

  test("should handle block logicFallback pointing to ending", () => {
    const endings = [{ id: "end1", type: "endScreen" as const, headline: { default: "Thank you" } }];
    const blocks = [
      {
        id: "b1",
        name: "Block 1",
        elements: [
          {
            id: "q1",
            type: "text",
            headline: { default: "Question 1" },
            required: false,
            inputType: "text",
          },
        ],
        logicFallback: "end1",
      },
    ] as unknown as TSurveyBlock[];

    const questions = transformBlocksToQuestions(blocks, endings);

    expect(questions[0].logicFallback).toBe("end1");
  });
});

describe("Edge Cases", () => {
  test("should handle questions with empty logic array", () => {
    const questions = [
      {
        id: "q1",
        type: "text",
        headline: { default: "Question" },
        required: false,
        inputType: "text",
        logic: [],
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(questions, []);

    expect(blocks[0].logic).toEqual([]);
  });

  test("should handle blocks with empty logic array", () => {
    const blocks = [
      {
        id: "b1",
        name: "Block 1",
        elements: [
          {
            id: "q1",
            type: "text",
            headline: { default: "Question" },
            required: false,
            inputType: "text",
          },
        ],
        logic: [],
      },
    ] as unknown as TSurveyBlock[];

    const questions = transformBlocksToQuestions(blocks, []);

    // Empty logic arrays are not copied (become undefined)
    expect(questions[0].logic).toBeUndefined();
  });

  test("should handle CTA without buttonUrl but with buttonExternal=true", () => {
    const questions = [
      {
        id: "cta1",
        type: "cta",
        headline: { default: "CTA" },
        buttonLabel: { default: "Click" },
        buttonExternal: true,
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(questions, []);

    const ctaElement = blocks[0].elements[0] as TSurveyCTAElement;
    expect(ctaElement.buttonExternal).toBeUndefined();
    expect(ctaElement.buttonUrl).toBeUndefined();
  });

  test("should handle jump to ending in logic actions", () => {
    const endings = [{ id: "end1", type: "endScreen" as const, headline: { default: "Thank you" } }];
    const questions = [
      {
        id: "q1",
        type: "text",
        headline: { default: "Question" },
        required: false,
        inputType: "text",
        logic: [
          {
            id: "l1",
            conditions: {
              id: "cg1",
              connector: "and" as const,
              conditions: [
                {
                  id: "c1",
                  leftOperand: { value: "q1", type: "question" },
                  operator: "equals",
                  rightOperand: { type: "static", value: "yes" },
                },
              ],
            },
            actions: [
              {
                id: "a1",
                objective: "jumpToQuestion",
                target: "end1",
              },
            ],
          },
        ],
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(questions, endings);

    const action = blocks[0].logic![0].actions[0];
    expect(action).toMatchObject({ objective: "jumpToBlock", target: "end1" });
  });

  test("should handle jump to ending in reverse transformation", () => {
    const endings = [{ id: "end1", type: "endScreen" as const, headline: { default: "Thank you" } }];
    const blocks = [
      {
        id: "b1",
        name: "Block 1",
        elements: [
          {
            id: "q1",
            type: "text",
            headline: { default: "Question" },
            required: false,
            inputType: "text",
          },
        ],
        logic: [
          {
            id: "l1",
            conditions: {
              id: "cg1",
              connector: "and" as const,
              conditions: [
                {
                  id: "c1",
                  leftOperand: { value: "q1", type: "element" },
                  operator: "equals",
                  rightOperand: { type: "static", value: "yes" },
                },
              ],
            },
            actions: [
              {
                id: "a1",
                objective: "jumpToBlock",
                target: "end1",
              },
            ],
          },
        ],
      },
    ] as unknown as TSurveyBlock[];

    const questions = transformBlocksToQuestions(blocks, endings);

    const action = questions[0].logic![0].actions[0];
    expect(action).toMatchObject({ objective: "jumpToQuestion", target: "end1" });
  });

  test("should handle non-jumpToQuestion/jumpToBlock actions", () => {
    const questions = [
      {
        id: "q1",
        type: "text",
        headline: { default: "Question" },
        required: false,
        inputType: "text",
        logic: [
          {
            id: "l1",
            conditions: {
              id: "cg1",
              connector: "and" as const,
              conditions: [
                {
                  id: "c1",
                  leftOperand: { value: "q1", type: "question" },
                  operator: "equals",
                  rightOperand: { type: "static", value: "yes" },
                },
              ],
            },
            actions: [
              {
                id: "a1",
                objective: "calculate",
                variableId: "var1",
                value: { type: "static", value: 10 },
              },
            ],
          },
        ],
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(questions, []);

    const action = blocks[0].logic![0].actions[0];
    expect(action.objective).toBe("calculate");
  });

  test("should handle blocks with no logic", () => {
    const blocks = [
      {
        id: "b1",
        name: "Block 1",
        elements: [
          {
            id: "q1",
            type: "text",
            headline: { default: "Question" },
            required: false,
            inputType: "text",
          },
        ],
      },
    ] as unknown as TSurveyBlock[];

    const questions = transformBlocksToQuestions(blocks, []);

    expect(questions[0].logic).toBeUndefined();
  });

  test("should handle jump to unknown target in logic actions", () => {
    const questions = [
      {
        id: "q1",
        type: "text",
        headline: { default: "Question" },
        required: false,
        inputType: "text",
        logic: [
          {
            id: "l1",
            conditions: {
              id: "cg1",
              connector: "and" as const,
              conditions: [
                {
                  id: "c1",
                  leftOperand: { value: "q1", type: "question" },
                  operator: "equals",
                  rightOperand: { type: "static", value: "yes" },
                },
              ],
            },
            actions: [
              {
                id: "a1",
                objective: "jumpToQuestion",
                target: "unknown-target",
              },
            ],
          },
        ],
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(questions, []);

    // Should still convert to jumpToBlock even if target is unknown
    const action = blocks[0].logic![0].actions[0];
    expect(action).toMatchObject({ objective: "jumpToBlock", target: "unknown-target" });
  });

  test("should handle unknown logicFallback target", () => {
    const questions = [
      {
        id: "q1",
        type: "text",
        headline: { default: "Question" },
        required: false,
        inputType: "text",
        logicFallback: "unknown-target",
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(questions, []);

    // Should return undefined for unknown target
    expect(blocks[0].logicFallback).toBeUndefined();
  });
});

describe("round-trip transformation", () => {
  test("should maintain question structure through round-trip transformation", () => {
    const originalQuestions = [
      {
        id: "q1",
        type: "text",
        headline: { default: "What is your name?" },
        required: false,
        inputType: "text",
        buttonLabel: { default: "Next" },
      },
      {
        id: "q2",
        type: "multipleChoiceSingle",
        headline: { default: "Choose one" },
        required: false,
        choices: [
          { id: "c1", label: { default: "Option 1" } },
          { id: "c2", label: { default: "Option 2" } },
        ],
        shuffleOption: "none",
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(originalQuestions, []);
    const transformedQuestions = transformBlocksToQuestions(blocks, []);

    expect(transformedQuestions).toHaveLength(2);
    expect(transformedQuestions[0].type).toBe("text");
    expect(transformedQuestions[0].headline).toEqual({ default: "What is your name?" });
    expect(transformedQuestions[0].buttonLabel).toEqual({ default: "Next" });
    expect(transformedQuestions[1].type).toBe("multipleChoiceSingle");
  });

  test("carries question, answer, row and column codes both ways (ENG-6778)", () => {
    const originalQuestions = [
      {
        id: "q2",
        code: "age",
        type: "multipleChoiceSingle",
        headline: { default: "Choose one" },
        required: false,
        choices: [
          { id: "c1", code: "1", label: { default: "Option 1" } },
          { id: "c2", code: "2", label: { default: "Option 2" } },
        ],
        shuffleOption: "none",
      },
      {
        id: "q3",
        code: "grid",
        type: "matrix",
        headline: { default: "Grid" },
        required: false,
        rows: [{ id: "r1", code: "1", label: { default: "Row" } }],
        columns: [{ id: "k1", code: "9", label: { default: "Col" } }],
        shuffleOption: "none",
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(originalQuestions, []);
    expect(blocks[0].elements[0]).toMatchObject({ code: "age" });

    const questions = transformBlocksToQuestions(blocks, []) as unknown as TCoded[];
    expect(questions[0].code).toBe("age");
    expect(questions[0].choices.map((choice: { code: string }) => choice.code)).toEqual(["1", "2"]);
    expect(questions[1].rows[0].code).toBe("1");
    expect(questions[1].columns[0].code).toBe("9");
  });

  test("should maintain logic through round-trip transformation", () => {
    const originalQuestions = [
      {
        id: "q1",
        type: "text",
        headline: { default: "Question 1" },
        required: false,
        inputType: "text",
        logic: [
          {
            id: "l1",
            conditions: {
              id: "cg1",
              connector: "and" as const,
              conditions: [
                {
                  id: "c1",
                  leftOperand: { value: "q1", type: "question" },
                  operator: "equals",
                  rightOperand: { type: "static", value: "test" },
                },
              ],
            },
            actions: [
              {
                id: "a1",
                objective: "jumpToQuestion",
                target: "q2",
              },
            ],
          },
        ],
      },
      {
        id: "q2",
        type: "text",
        headline: { default: "Question 2" },
        required: false,
        inputType: "text",
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(originalQuestions, []);
    const transformedQuestions = transformBlocksToQuestions(blocks, []);

    expect(transformedQuestions[0].logic).toBeDefined();
    const action = transformedQuestions[0].logic![0].actions[0];
    expect(action).toMatchObject({ objective: "jumpToQuestion", target: "q2" });
  });
});

describe("signature questions", () => {
  const signatureQuestion = {
    id: "sig1",
    type: TSurveyQuestionTypeEnum.Signature,
    headline: { default: "Sign here" },
    required: true,
    allowTypedSignature: false,
    buttonLabel: { default: "Next" },
  } as unknown as TSurveyQuestion;

  test("should carry a legacy signature question into a one-element block and back", () => {
    const blocks = transformQuestionsToBlocks([signatureQuestion], []);

    expect(blocks).toHaveLength(1);
    expect(blocks[0].elements[0]).toMatchObject({
      id: "sig1",
      type: "signature",
      allowTypedSignature: false,
    });
    expect(blocks[0].buttonLabel).toEqual({ default: "Next" });

    const [roundTripped] = transformBlocksToQuestions(blocks, []);
    expect(roundTripped).toMatchObject({
      id: "sig1",
      type: TSurveyQuestionTypeEnum.Signature,
      headline: { default: "Sign here" },
      allowTypedSignature: false,
      buttonLabel: { default: "Next" },
    });
  });

  test("should keep an is-signed logic condition on a signature through the round trip", () => {
    const questions = [
      {
        ...signatureQuestion,
        logic: [
          {
            id: "rule1",
            conditions: {
              id: "group1",
              connector: "and",
              conditions: [
                {
                  id: "cond1",
                  leftOperand: { type: "question", value: "sig1" },
                  operator: "isSubmitted",
                },
              ],
            },
            actions: [{ id: "action1", objective: "jumpToQuestion", target: "q2" }],
          },
        ],
      },
      { id: "q2", type: "openText", headline: { default: "Thanks" }, required: false },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(questions, []);
    expect(blocks[0].logic?.[0].conditions.conditions[0]).toMatchObject({
      leftOperand: { type: "element", value: "sig1" },
      operator: "isSubmitted",
    });

    const [first] = transformBlocksToQuestions(blocks, []) as unknown as {
      logic: { conditions: { conditions: unknown[] } }[];
    }[];
    expect(first.logic[0].conditions.conditions[0]).toMatchObject({
      leftOperand: { type: "question", value: "sig1" },
      operator: "isSubmitted",
    });
  });
});

describe("withoutInternalSurveyProjections", () => {
  test("keeps stored custom CSS out of the legacy v1 contract (ENG-2949)", () => {
    const survey = {
      id: "s1",
      name: "Survey",
      customCss: { light: { source: "a{}", compiled: "x" }, dark: null, processorVersion: 1 },
    };

    expect(withoutInternalSurveyProjections(survey)).toEqual({ id: "s1", name: "Survey" });
  });
});
