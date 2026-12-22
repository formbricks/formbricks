import { type TSummaryResponse, asSummaryOf } from "./__mocks__/surveySummary-setup";
import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveySummary } from "@formbricks/types/surveys/types";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { getElementSummary } from "./surveySummary";

describe("PictureSelection question type tests", () => {
  test("getQuestionSummary correctly processes PictureSelection with valid responses", async () => {
    const question = {
      id: "picture-q1",
      type: TSurveyElementTypeEnum.PictureSelection,
      headline: { default: "Select the images you like" },
      required: true,
      choices: [
        { id: "img1", imageUrl: "https://example.com/img1.jpg" },
        { id: "img2", imageUrl: "https://example.com/img2.jpg" },
        { id: "img3", imageUrl: "https://example.com/img3.jpg" },
      ],
    };

    const survey = {
      id: "survey-1",
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [question],
        },
      ],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "picture-q1": ["img1", "img3"] },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "picture-q1": ["img2"] },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "picture-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.PictureSelection);
    expect(entry.responseCount).toBe(2);
    expect(entry.selectionCount).toBe(3); // Total selections: img1, img2, img3

    // Check individual choice counts
    const img1 = entry.choices.find(
      (c: { id: string; count: number; percentage: number }) => c.id === "img1"
    );
    expect(img1?.count).toBe(1);
    expect(img1?.percentage).toBe(50);

    const img2 = entry.choices.find(
      (c: { id: string; count: number; percentage: number }) => c.id === "img2"
    );
    expect(img2?.count).toBe(1);
    expect(img2?.percentage).toBe(50);

    const img3 = entry.choices.find(
      (c: { id: string; count: number; percentage: number }) => c.id === "img3"
    );
    expect(img3?.count).toBe(1);
    expect(img3?.percentage).toBe(50);
  });

  test("getQuestionSummary handles PictureSelection with no valid responses", async () => {
    const question = {
      id: "picture-q1",
      type: TSurveyElementTypeEnum.PictureSelection,
      headline: { default: "Select the images you like" },
      required: true,
      choices: [
        { id: "img1", imageUrl: "https://example.com/img1.jpg" },
        { id: "img2", imageUrl: "https://example.com/img2.jpg" },
      ],
    };

    const survey = {
      id: "survey-1",
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [question],
        },
      ],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "picture-q1": "not-an-array" }, // Invalid format
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {}, // No data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "picture-q1", impressions: 2, dropOffCount: 2, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.PictureSelection);
    expect(entry.responseCount).toBe(0);
    expect(entry.selectionCount).toBe(0);

    // All choices should have zero count
    entry.choices.forEach(
      (choice: { value?: string; count: number; avgRanking?: number; percentage?: number }) => {
        expect(choice.count).toBe(0);
        expect(choice.percentage).toBe(0);
      }
    );
  });

  test("getQuestionSummary handles PictureSelection with invalid choice ids", async () => {
    const question = {
      id: "picture-q1",
      type: TSurveyElementTypeEnum.PictureSelection,
      headline: { default: "Select the images you like" },
      required: true,
      choices: [
        { id: "img1", imageUrl: "https://example.com/img1.jpg" },
        { id: "img2", imageUrl: "https://example.com/img2.jpg" },
      ],
    };

    const survey = {
      id: "survey-1",
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [question],
        },
      ],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "picture-q1": ["invalid-id", "img1"] }, // One valid, one invalid ID
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "picture-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.PictureSelection);
    expect(entry.responseCount).toBe(1);
    expect(entry.selectionCount).toBe(2); // Total selections including invalid one

    // img1 should be counted
    const img1 = entry.choices.find(
      (c: { id: string; count: number; percentage: number }) => c.id === "img1"
    );
    expect(img1?.count).toBe(1);
    expect(img1?.percentage).toBe(100);

    // img2 should not be counted
    const img2 = entry.choices.find(
      (c: { id: string; count: number; percentage: number }) => c.id === "img2"
    );
    expect(img2?.count).toBe(0);
    expect(img2?.percentage).toBe(0);

    // Invalid ID should not appear in choices
    expect(
      entry.choices.find((c: { id: string; count: number; percentage: number }) => c.id === "invalid-id")
    ).toBeUndefined();
  });
});

describe("CTA question type tests", () => {
  test("getQuestionSummary correctly processes CTA with valid responses", async () => {
    const question = {
      id: "cta-q1",
      type: TSurveyElementTypeEnum.CTA,
      headline: { default: "Would you like to try our product?" },
      buttonLabel: { default: "Try Now" },
      buttonExternal: true,
      buttonUrl: "https://example.com",
      required: true,
    };

    const survey = {
      id: "survey-1",
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [question],
        },
      ],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "cta-q1": "clicked" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "cta-q1": "dismissed" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-3",
        data: { "cta-q1": "clicked" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      {
        elementId: "cta-q1",
        impressions: 5, // 5 total impressions (including 2 that didn't respond)
        dropOffCount: 0,
        dropOffPercentage: 0,
      },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.CTA);
    expect(entry.responseCount).toBe(3);
    expect(entry.impressionCount).toBe(5);
    expect(entry.clickCount).toBe(2);
    expect(entry.skipCount).toBe(1);

    // CTR calculation: clicks / impressions * 100
    expect(entry.ctr.count).toBe(2);
    expect(entry.ctr.percentage).toBe(40); // (2/5)*100 = 40%
  });

  test("getQuestionSummary handles CTA with no responses", async () => {
    const question = {
      id: "cta-q1",
      type: TSurveyElementTypeEnum.CTA,
      headline: { default: "Would you like to try our product?" },
      buttonLabel: { default: "Try Now" },
      buttonExternal: true,
      buttonUrl: "https://example.com",
      required: false,
    };

    const survey = {
      id: "survey-1",
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [question],
        },
      ],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: {}, // No data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      {
        elementId: "cta-q1",
        impressions: 3, // 3 total impressions
        dropOffCount: 3,
        dropOffPercentage: 100,
      },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.CTA);
    expect(entry.responseCount).toBe(0);
    expect(entry.impressionCount).toBe(3);
    expect(entry.clickCount).toBe(0);
    expect(entry.skipCount).toBe(0);

    expect(entry.ctr.count).toBe(0);
    expect(entry.ctr.percentage).toBe(0);
  });

  test("getQuestionSummary skips CTA summary when buttonExternal is false", async () => {
    const question = {
      id: "cta-q1",
      type: TSurveyElementTypeEnum.CTA,
      headline: { default: "Internal CTA" },
      buttonLabel: { default: "Continue" },
      buttonExternal: false, // Internal button - no CTR tracking
      required: false,
    };

    const survey = {
      id: "survey-1",
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [question],
        },
      ],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "cta-q1": "clicked" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      {
        elementId: "cta-q1",
        impressions: 1,
        dropOffCount: 0,
        dropOffPercentage: 0,
      },
    ] as unknown as TSurveySummary["dropOff"];

    const summary: unknown = await getElementSummary(
      survey,
      getElementsFromBlocks(survey.blocks),
      responses,
      dropOff
    );

    // CTA with buttonExternal: false should not generate a summary
    expect(summary).toHaveLength(0);
  });
});
