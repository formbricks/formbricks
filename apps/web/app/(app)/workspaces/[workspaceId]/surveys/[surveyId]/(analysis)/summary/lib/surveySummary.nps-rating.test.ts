import { type TSummaryResponse, asSummaryOf, malformedResponses } from "./__mocks__/surveySummary-setup";
import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveySummary } from "@formbricks/types/surveys/types";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { getElementSummary } from "./surveySummary";

describe("NPS question type tests", () => {
  test("getQuestionSummary correctly processes NPS question with valid responses", async () => {
    const question = {
      id: "nps-q1",
      type: TSurveyElementTypeEnum.NPS,
      headline: { default: "How likely are you to recommend us?" },
      required: true,
      lowerLabel: { default: "Not likely" },
      upperLabel: { default: "Very likely" },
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
        data: { "nps-q1": 10 }, // Promoter (9-10)
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "nps-q1": 7 }, // Passive (7-8)
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-3",
        data: { "nps-q1": 3 }, // Detractor (0-6)
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-4",
        data: { "nps-q1": 9 }, // Promoter (9-10)
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "nps-q1", impressions: 4, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.NPS);
    expect(entry.responseCount).toBe(4);

    // NPS score = (promoters - detractors) / total * 100
    // Promoters: 2, Detractors: 1, Total: 4
    // (2 - 1) / 4 * 100 = 25
    expect(entry.score).toBe(25);

    // Verify promoters
    expect(entry.promoters.count).toBe(2);
    expect(entry.promoters.percentage).toBe(50); // 2/4 * 100

    // Verify passives
    expect(entry.passives.count).toBe(1);
    expect(entry.passives.percentage).toBe(25); // 1/4 * 100

    // Verify detractors
    expect(entry.detractors.count).toBe(1);
    expect(entry.detractors.percentage).toBe(25); // 1/4 * 100

    // Verify dismissed (none in this test)
    expect(entry.dismissed.count).toBe(0);
    expect(entry.dismissed.percentage).toBe(0);
  });

  test("getQuestionSummary handles NPS question with dismissed responses", async () => {
    const question = {
      id: "nps-q1",
      type: TSurveyElementTypeEnum.NPS,
      headline: { default: "How likely are you to recommend us?" },
      required: false,
      lowerLabel: { default: "Not likely" },
      upperLabel: { default: "Very likely" },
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
        data: { "nps-q1": 10 }, // Promoter
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "nps-q1": 5 },
        finished: true,
      },
      {
        id: "response-2",
        data: {}, // No answer but has time tracking
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "nps-q1": 3 },
        finished: true,
      },
      {
        id: "response-3",
        data: {}, // No answer but has time tracking
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "nps-q1": 2 },
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "nps-q1", impressions: 3, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.NPS);
    expect(entry.responseCount).toBe(3);

    // NPS score = (promoters - detractors) / total * 100
    // Promoters: 1, Detractors: 0, Total: 3
    // (1 - 0) / 3 * 100 = 33.33
    expect(entry.score).toBe(33.33);

    // Verify promoters
    expect(entry.promoters.count).toBe(1);
    expect(entry.promoters.percentage).toBe(33.33); // 1/3 * 100

    // Verify dismissed
    expect(entry.dismissed.count).toBe(2);
    expect(entry.dismissed.percentage).toBe(66.67); // 2/3 * 100
  });

  test("getQuestionSummary handles NPS question with no responses", async () => {
    const question = {
      id: "nps-q1",
      type: TSurveyElementTypeEnum.NPS,
      headline: { default: "How likely are you to recommend us?" },
      required: true,
      lowerLabel: { default: "Not likely" },
      upperLabel: { default: "Very likely" },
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

    // No responses with NPS data
    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "other-q": "value" }, // No NPS data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "nps-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.NPS);
    expect(entry.responseCount).toBe(0);
    expect(entry.score).toBe(0);

    expect(entry.promoters.count).toBe(0);
    expect(entry.promoters.percentage).toBe(0);

    expect(entry.passives.count).toBe(0);
    expect(entry.passives.percentage).toBe(0);

    expect(entry.detractors.count).toBe(0);
    expect(entry.detractors.percentage).toBe(0);

    expect(entry.dismissed.count).toBe(0);
    expect(entry.dismissed.percentage).toBe(0);
  });

  test("getQuestionSummary handles NPS question with invalid values", async () => {
    const question = {
      id: "nps-q1",
      type: TSurveyElementTypeEnum.NPS,
      headline: { default: "How likely are you to recommend us?" },
      required: true,
      lowerLabel: { default: "Not likely" },
      upperLabel: { default: "Very likely" },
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

    const responses = malformedResponses([
      {
        id: "response-1",
        data: { "nps-q1": "invalid" }, // String instead of number
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "nps-q1": null }, // Null value
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-3",
        data: { "nps-q1": 5 }, // Valid detractor
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ]);

    const dropOff = [
      { elementId: "nps-q1", impressions: 3, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.NPS);
    expect(entry.responseCount).toBe(1); // Only one valid response

    // Only one valid response is a detractor
    expect(entry.detractors.count).toBe(1);
    expect(entry.detractors.percentage).toBe(100);

    // Score should be -100 since all valid responses are detractors
    expect(entry.score).toBe(-100);
  });
});

describe("Rating question type tests", () => {
  test("getQuestionSummary correctly processes Rating question with valid responses", async () => {
    const question = {
      id: "rating-q1",
      type: TSurveyElementTypeEnum.Rating,
      headline: { default: "How would you rate our service?" },
      required: true,
      scale: "number",
      range: 5, // 1-5 rating
      lowerLabel: { default: "Poor" },
      upperLabel: { default: "Excellent" },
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
        data: { "rating-q1": 5 }, // Highest rating
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "rating-q1": 4 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-3",
        data: { "rating-q1": 3 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-4",
        data: { "rating-q1": 5 }, // Another highest rating
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "rating-q1", impressions: 4, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Rating);
    expect(entry.responseCount).toBe(4);

    // Average rating = (5 + 4 + 3 + 5) / 4 = 4.25
    expect(entry.average).toBe(4.25);

    // Verify each rating option count and percentage
    const rating5 = entry.choices.find(
      (c: { rating: number; count: number; percentage: number }) => c.rating === 5
    );
    expect(rating5?.count).toBe(2);
    expect(rating5?.percentage).toBe(50); // 2/4 * 100

    const rating4 = entry.choices.find(
      (c: { rating: number; count: number; percentage: number }) => c.rating === 4
    );
    expect(rating4?.count).toBe(1);
    expect(rating4?.percentage).toBe(25); // 1/4 * 100

    const rating3 = entry.choices.find(
      (c: { rating: number; count: number; percentage: number }) => c.rating === 3
    );
    expect(rating3?.count).toBe(1);
    expect(rating3?.percentage).toBe(25); // 1/4 * 100

    const rating2 = entry.choices.find(
      (c: { rating: number; count: number; percentage: number }) => c.rating === 2
    );
    expect(rating2?.count).toBe(0);
    expect(rating2?.percentage).toBe(0);

    const rating1 = entry.choices.find(
      (c: { rating: number; count: number; percentage: number }) => c.rating === 1
    );
    expect(rating1?.count).toBe(0);
    expect(rating1?.percentage).toBe(0);

    // Verify dismissed (none in this test)
    expect(entry.dismissed.count).toBe(0);
  });

  test("getQuestionSummary handles Rating question with dismissed responses", async () => {
    const question = {
      id: "rating-q1",
      type: TSurveyElementTypeEnum.Rating,
      headline: { default: "How would you rate our service?" },
      required: false,
      scale: "number",
      range: 5,
      lowerLabel: { default: "Poor" },
      upperLabel: { default: "Excellent" },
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
        data: { "rating-q1": 5 }, // Valid rating
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "rating-q1": 3 },
        finished: true,
      },
      {
        id: "response-2",
        data: {}, // No answer, but has time tracking
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "rating-q1": 2 },
        finished: true,
      },
      {
        id: "response-3",
        data: {}, // No answer, but has time tracking
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "rating-q1": 4 },
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "rating-q1", impressions: 3, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Rating);
    expect(entry.responseCount).toBe(1); // Only one valid rating
    expect(entry.average).toBe(5); // Average of the one valid rating

    // Verify dismissed count
    expect(entry.dismissed.count).toBe(2);
  });

  test("getQuestionSummary handles Rating question with no responses", async () => {
    const question = {
      id: "rating-q1",
      type: TSurveyElementTypeEnum.Rating,
      headline: { default: "How would you rate our service?" },
      required: true,
      scale: "number",
      range: 5,
      lowerLabel: { default: "Poor" },
      upperLabel: { default: "Excellent" },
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

    // No responses with rating data
    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "other-q": "value" }, // No rating data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "rating-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Rating);
    expect(entry.responseCount).toBe(0);
    expect(entry.average).toBe(0);

    // Verify all ratings have 0 count and percentage
    entry.choices.forEach(
      (choice: { value?: string; count: number; avgRanking?: number; percentage?: number }) => {
        expect(choice.count).toBe(0);
        expect(choice.percentage).toBe(0);
      }
    );

    // Verify dismissed is 0
    expect(entry.dismissed.count).toBe(0);
  });
});
