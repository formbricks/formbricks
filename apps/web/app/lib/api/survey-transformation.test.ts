import { describe, expect, test } from "vitest";
import { InvalidInputError } from "@formbricks/types/errors";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyCTAElement } from "@formbricks/types/surveys/elements";
import { TSurveyQuestion, TSurveyQuestionTypeEnum } from "@formbricks/types/surveys/types";
import { transformQuestionsToBlocks, validateSurveyInput } from "./survey-transformation";

describe("validateSurveyInput", () => {
  test("should return error when both questions and blocks are provided", () => {
    const result = validateSurveyInput({
      questions: [{ id: "q1", type: TSurveyQuestionTypeEnum.OpenText }] as unknown as TSurveyQuestion[],
      blocks: [{ id: "b1", name: "Block 1", elements: [] }],
    });
    expect(result).toMatchObject({ ok: false, error: expect.any(InvalidInputError) });
  });

  test("should return error when neither questions nor blocks are provided", () => {
    const result = validateSurveyInput({
      questions: [],
      blocks: [],
    });
    expect(result).toMatchObject({ ok: false, error: expect.any(InvalidInputError) });
  });

  test("should return ok when only questions are provided", () => {
    const result = validateSurveyInput({
      questions: [{ id: "q1", type: TSurveyQuestionTypeEnum.OpenText }] as unknown as TSurveyQuestion[],
      blocks: [],
    });
    expect(result.ok).toBe(true);
  });

  test("should return ok when only blocks are provided", () => {
    const result = validateSurveyInput({
      questions: [],
      blocks: [
        {
          id: "b1",
          name: "Block 1",
          elements: [{ id: "e1", type: TSurveyQuestionTypeEnum.OpenText }],
        } as unknown as TSurveyBlock,
      ],
    });
    expect(result.ok).toBe(true);
  });
});

describe("transformQuestionsToBlocks", () => {
  test("should return empty array for empty questions", () => {
    const blocks = transformQuestionsToBlocks([], []);
    expect(blocks).toEqual([]);
  });

  test("should convert a single question to a block with one element", () => {
    const questions = [
      {
        id: "q1",
        type: TSurveyQuestionTypeEnum.OpenText,
        headline: { default: "What is your name?" },
        required: false,
        inputType: "text",
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(questions, []);

    expect(blocks).toHaveLength(1);
    expect(blocks[0].name).toBe("Block 1");
    expect(blocks[0].elements).toHaveLength(1);
    expect(blocks[0].elements[0].id).toBe("q1");
    expect(blocks[0].elements[0].type).toBe("openText");
  });

  test("should convert multiple questions to multiple blocks", () => {
    const questions = [
      {
        id: "q1",
        type: TSurveyQuestionTypeEnum.OpenText,
        headline: { default: "Question 1" },
      },
      {
        id: "q2",
        type: TSurveyQuestionTypeEnum.MultipleChoiceSingle,
        headline: { default: "Question 2" },
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(questions, []);

    expect(blocks).toHaveLength(2);
    expect(blocks[0].name).toBe("Block 1");
    expect(blocks[1].name).toBe("Block 2");
  });

  test("codes the converted questions and answer options, skipping the names it is given (ENG-6782)", () => {
    const questions = [
      { id: "a", type: TSurveyQuestionTypeEnum.OpenText, headline: { default: "A" } },
      {
        id: "b",
        type: TSurveyQuestionTypeEnum.MultipleChoiceSingle,
        headline: { default: "B" },
        choices: [
          { id: "x", label: { default: "X" } },
          { id: "y", label: { default: "Y" } },
        ],
      },
      { id: "c", type: TSurveyQuestionTypeEnum.OpenText, headline: { default: "C" }, code: "mine" },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(questions, [], ["Q1"]);

    const [a, b, c] = blocks.map((block) => block.elements[0]) as unknown as {
      code: string;
      choices?: { code: string }[];
    }[];
    expect([a.code, b.code, c.code]).toEqual(["q2", "q3", "mine"]);
    expect(b.choices?.map((choice) => choice.code)).toEqual(["1", "2"]);
  });

  test("should migrate CTA question with external button", () => {
    const questions = [
      {
        id: "cta1",
        type: TSurveyQuestionTypeEnum.CTA,
        headline: { default: "Click me" },
        buttonLabel: { default: "Click" },
        buttonUrl: "https://example.com",
        buttonExternal: true,
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(questions, []);

    const ctaElement = blocks[0].elements[0] as TSurveyCTAElement;

    expect(ctaElement.ctaButtonLabel).toEqual({ default: "Click" });
    expect(ctaElement.buttonExternal).toBe(true);
    expect(ctaElement.buttonUrl).toBe("https://example.com");
    expect(ctaElement).not.toHaveProperty("buttonLabel");
  });

  test("should migrate CTA question without external button", () => {
    const questions = [
      {
        id: "cta1",
        type: TSurveyQuestionTypeEnum.CTA,
        headline: { default: "Continue" },
        buttonLabel: { default: "Next" },
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(questions, []);

    const ctaElement = blocks[0].elements[0] as TSurveyCTAElement;

    expect(ctaElement.buttonExternal).toBeUndefined();
    expect(ctaElement.buttonUrl).toBeUndefined();
    expect(ctaElement).not.toHaveProperty("buttonLabel");
  });

  test("should convert jumpToQuestion actions to jumpToBlock", () => {
    const questions = [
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

    const blocks = transformQuestionsToBlocks(questions, []);

    const action = blocks[0].logic![0].actions[0];
    expect(action).toMatchObject({ objective: "jumpToBlock", target: blocks[1].id });
  });

  test("should convert question type to element type in logic conditions", () => {
    const questions = [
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
                  rightOperand: { type: "question", value: "q2" },
                },
              ],
            },
            actions: [],
          },
        ],
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(questions, []);

    const condition = blocks[0].logic![0].conditions.conditions[0] as {
      leftOperand: { type: string };
      rightOperand: { type: string };
    };
    expect(condition.leftOperand.type).toBe("element");
    expect(condition.rightOperand.type).toBe("element");
  });

  test("should move question-level buttonLabel and backButtonLabel to block level", () => {
    const questions = [
      {
        id: "q1",
        type: "text",
        headline: { default: "Question" },
        required: false,
        inputType: "text",
        buttonLabel: { default: "Next" },
        backButtonLabel: { default: "Back" },
      },
    ] as unknown as TSurveyQuestion[];

    const blocks = transformQuestionsToBlocks(questions, []);

    expect(blocks[0].buttonLabel).toEqual({ default: "Next" });
    expect(blocks[0].backButtonLabel).toEqual({ default: "Back" });
    const element = blocks[0].elements[0] as Record<string, unknown>;
    expect(element.buttonLabel).toBeUndefined();
    expect(element.backButtonLabel).toBeUndefined();
  });

  test("should clean CTA logic for CTA without external button", () => {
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

    expect(blocks[1].logic).toBeUndefined();
  });

  test("should preserve isClicked logic for CTA with external button", () => {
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

    expect(blocks[1].logic).toBeDefined();
    expect(blocks[1].logic![0].conditions.conditions[0]).toBeDefined();
  });
});
