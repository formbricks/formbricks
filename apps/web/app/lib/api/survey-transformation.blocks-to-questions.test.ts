import { describe, expect, test } from "vitest";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyQuestion, ZSurveyLogicAction } from "@formbricks/types/surveys/types";
import { transformBlocksToQuestions, transformQuestionsToBlocks } from "./survey-transformation";

describe("transformBlocksToQuestions", () => {
  test("should return empty array for empty blocks", () => {
    const questions = transformBlocksToQuestions([], []);
    expect(questions).toEqual([]);
  });

  test("should skip blocks with no elements", () => {
    const blocks = [
      {
        id: "b1",
        name: "Empty Block",
        elements: [],
      },
    ];

    const questions = transformBlocksToQuestions(blocks, []);
    expect(questions).toEqual([]);
  });

  test("should convert a single block to a question", () => {
    const blocks = [
      {
        id: "b1",
        name: "Block 1",
        elements: [
          {
            id: "q1",
            type: "text",
            headline: { default: "What is your name?" },
            required: false,
            inputType: "text",
          },
        ],
      },
    ] as unknown as TSurveyBlock[];

    const questions = transformBlocksToQuestions(blocks, []);

    expect(questions).toHaveLength(1);
    expect(questions[0].id).toBe("q1");
    expect(questions[0].type).toBe("text");
  });

  test("should convert CTA element with ctaButtonLabel to question with buttonLabel", () => {
    const blocks = [
      {
        id: "b1",
        name: "Block 1",
        elements: [
          {
            id: "cta1",
            type: "cta",
            headline: { default: "Click me" },
            required: false,
            ctaButtonLabel: { default: "Click" },
            buttonUrl: "https://example.com",
            buttonExternal: true,
          },
        ],
      },
    ] as unknown as TSurveyBlock[];

    const questions = transformBlocksToQuestions(blocks, []);

    const ctaQuestion = questions[0] as Record<string, unknown>;
    expect(ctaQuestion.buttonLabel).toEqual({ default: "Click" });
    expect(ctaQuestion.buttonExternal).toBe(true);
    expect(ctaQuestion.buttonUrl).toBe("https://example.com");
  });

  test("should convert jumpToBlock actions to jumpToQuestion", () => {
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
                  rightOperand: { type: "static", value: "test" },
                },
              ],
            },
            actions: [
              {
                id: "a1",
                objective: "jumpToBlock",
                target: "b2",
              },
            ],
          },
        ],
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

    const action = questions[0].logic![0].actions[0];
    expect(action).toMatchObject({ objective: "jumpToQuestion", target: "q2" });
  });

  test("keeps a Mark as low quality action, so the v1 questions view round-trips it (ENG-6933)", () => {
    const blocks = [
      {
        id: "b1",
        name: "Block 1",
        elements: [
          {
            id: "q1",
            type: "openText",
            headline: { default: "Hours?" },
            required: false,
            inputType: "number",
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
                  operator: "isGreaterThan",
                  rightOperand: { type: "static", value: 112 },
                },
              ],
            },
            actions: [{ id: "a1", objective: "markLowQuality" }],
          },
        ],
      },
    ] as unknown as TSurveyBlock[];

    const questions = transformBlocksToQuestions(blocks, []);

    expect(questions[0].logic?.[0].actions).toEqual([{ id: "a1", objective: "markLowQuality" }]);
    expect(
      ZSurveyLogicAction.safeParse({ id: "clact123456789012345678901", objective: "markLowQuality" }).success
    ).toBe(true);
    expect(transformQuestionsToBlocks(questions)[0].logic?.[0].actions).toEqual([
      { id: "a1", objective: "markLowQuality" },
    ]);
  });

  test("should convert element type to question type in logic conditions", () => {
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
                  rightOperand: { type: "element", value: "q2" },
                },
              ],
            },
            actions: [],
          },
        ],
      },
    ] as unknown as TSurveyBlock[];

    const questions = transformBlocksToQuestions(blocks, []);

    const condition = questions[0].logic![0].conditions.conditions[0] as {
      leftOperand: { type: string };
      rightOperand: { type: string };
    };
    expect(condition.leftOperand.type).toBe("question");
    expect(condition.rightOperand.type).toBe("question");
  });

  test("should move block-level buttonLabel and backButtonLabel to question level", () => {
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
        buttonLabel: { default: "Next" },
        backButtonLabel: { default: "Back" },
      },
    ] as unknown as TSurveyBlock[];

    const questions = transformBlocksToQuestions(blocks, []);

    expect(questions[0].buttonLabel).toEqual({ default: "Next" });
    expect(questions[0].backButtonLabel).toEqual({ default: "Back" });
  });

  test("should flatten blocks with multiple elements into one question per element", () => {
    const blocks = [
      {
        id: "b1",
        name: "Block 1",
        elements: [
          {
            id: "q1",
            type: "text",
            headline: { default: "First element" },
            required: false,
            inputType: "text",
          },
          {
            id: "q2",
            type: "text",
            headline: { default: "Second element" },
            required: false,
            inputType: "text",
          },
        ],
      },
    ] as unknown as TSurveyBlock[];

    const questions = transformBlocksToQuestions(blocks, []);

    expect(questions).toHaveLength(2);
    expect(questions[0].id).toBe("q1");
    expect(questions[1].id).toBe("q2");
  });

  test("should resolve CTA buttonLabel for a non-last element in a multi-element block", () => {
    const blocks = [
      {
        id: "b1",
        name: "Block 1",
        buttonLabel: { default: "Block next" },
        elements: [
          {
            id: "q1",
            type: "cta",
            headline: { default: "CTA element" },
            required: false,
            ctaButtonLabel: { default: "Click me" },
          },
          {
            id: "q2",
            type: "text",
            headline: { default: "Last element" },
            required: false,
            inputType: "text",
          },
        ],
      },
    ] as unknown as TSurveyBlock[];

    const questions = transformBlocksToQuestions(blocks, []);

    expect(questions).toHaveLength(2);
    // Non-last CTA element keeps its own button label (block attrs are not applied to it)
    expect(questions[0].id).toBe("q1");
    expect(questions[0].buttonLabel).toEqual({ default: "Click me" });
    // Block-level button label applies to the last element only
    expect(questions[1].id).toBe("q2");
    expect(questions[1].buttonLabel).toEqual({ default: "Block next" });
  });
});

describe("CTA Logic Cleaning", () => {
  test("should remove isSkipped logic from CTA with external button", () => {
    const questions = [
      {
        id: "cta1",
        type: "cta",
        headline: { default: "CTA" },
        required: false,
        buttonLabel: { default: "Click" },
        buttonUrl: "https://example.com",
        buttonExternal: true,
      },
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
                  leftOperand: { value: "cta1", type: "question" },
                  operator: "isSkipped",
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

    const blocks = transformQuestionsToBlocks(questions, []);

    // Logic should be removed because isSkipped was the only condition
    expect(blocks[1].logic).toBeUndefined();
  });

  test("should clean nested condition groups with CTA logic", () => {
    const questions = [
      {
        id: "cta1",
        type: "cta",
        headline: { default: "CTA" },
        required: false,
        buttonExternal: false,
      },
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
              connector: "or" as const,
              conditions: [
                {
                  id: "cg2",
                  connector: "and" as const,
                  conditions: [
                    {
                      id: "c1",
                      leftOperand: { value: "cta1", type: "question" },
                      operator: "isClicked",
                    },
                  ],
                },
                {
                  id: "c2",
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

    const blocks = transformQuestionsToBlocks(questions, []);

    // Should keep only the non-CTA condition
    expect(blocks[1].logic).toBeDefined();
    expect(blocks[1].logic![0].conditions.conditions).toHaveLength(1);
  });

  test("should preserve non-CTA conditions while removing CTA conditions", () => {
    const questions = [
      {
        id: "cta1",
        type: "cta",
        headline: { default: "CTA" },
        required: false,
        buttonExternal: false,
      },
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
                  leftOperand: { value: "cta1", type: "question" },
                  operator: "isClicked",
                },
                {
                  id: "c2",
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

    const blocks = transformQuestionsToBlocks(questions, []);

    // Should keep the non-CTA condition
    expect(blocks[1].logic).toBeDefined();
    expect(blocks[1].logic![0].conditions.conditions).toHaveLength(1);
    const condition = blocks[1].logic![0].conditions.conditions[0] as {
      leftOperand: { value: string };
    };
    expect(condition.leftOperand.value).toBe("q1");
  });

  test("should handle multiple CTA questions in logic", () => {
    const questions = [
      {
        id: "cta1",
        type: "cta",
        headline: { default: "CTA 1" },
        required: false,
        buttonExternal: false,
      },
      {
        id: "cta2",
        type: "cta",
        headline: { default: "CTA 2" },
        required: false,
        buttonLabel: { default: "Click" },
        buttonUrl: "https://example.com",
        buttonExternal: true,
      },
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
              connector: "or" as const,
              conditions: [
                {
                  id: "c1",
                  leftOperand: { value: "cta1", type: "question" },
                  operator: "isClicked",
                },
                {
                  id: "c2",
                  leftOperand: { value: "cta2", type: "question" },
                  operator: "isClicked",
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

    const blocks = transformQuestionsToBlocks(questions, []);

    // Should keep only cta2's isClicked (external button)
    expect(blocks[2].logic).toBeDefined();
    expect(blocks[2].logic![0].conditions.conditions).toHaveLength(1);
  });
});
