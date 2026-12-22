import { type TSummaryResponse, asSummaryOf } from "./__mocks__/surveySummary-setup";
import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveySummary } from "@formbricks/types/surveys/types";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { getElementSummary } from "./surveySummary";

describe("Cal question type tests", () => {
  test("getQuestionSummary correctly processes Cal with valid responses", async () => {
    const question = {
      id: "cal-q1",
      type: TSurveyElementTypeEnum.Cal,
      headline: { default: "Book a meeting with us" },
      required: true,
      calUserName: "test-user",
      calEventSlug: "15min",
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
        data: { "cal-q1": "booked" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {}, // Skipped but spent time
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "cal-q1": 10 },
        finished: true,
      },
      {
        id: "response-3",
        data: { "cal-q1": "booked" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "cal-q1", impressions: 3, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Cal);
    expect(entry.responseCount).toBe(3);

    // 2 booked / 3 total = 66.67%
    expect(entry.booked.count).toBe(2);
    expect(entry.booked.percentage).toBe(66.67);

    // 1 skipped / 3 total = 33.33%
    expect(entry.skipped.count).toBe(1);
    expect(entry.skipped.percentage).toBe(33.33);
  });

  test("getQuestionSummary handles Cal with no responses", async () => {
    const element = {
      id: "cal-q1",
      type: TSurveyElementTypeEnum.Cal,
      headline: { default: "Book a meeting with us" },
      required: false,
      calUserName: "test-user",
      calEventSlug: "15min",
    };

    const survey = {
      id: "survey-1",
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [element],
        },
      ],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "other-q": "value" }, // No Cal data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "cal-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Cal);
    expect(entry.responseCount).toBe(0);
    expect(entry.booked.count).toBe(0);
    expect(entry.booked.percentage).toBe(0);
    expect(entry.skipped.count).toBe(0);
    expect(entry.skipped.percentage).toBe(0);
  });

  test("getQuestionSummary handles Cal with invalid values", async () => {
    const question = {
      id: "cal-q1",
      type: TSurveyElementTypeEnum.Cal,
      headline: { default: "Book a meeting with us" },
      required: true,
      calUserName: "test-user",
      calEventSlug: "15min",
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
        data: { "cal-q1": "invalid-value" }, // Invalid value
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "cal-q1": 5 },
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "cal-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Cal);
    expect(entry.responseCount).toBe(1); // Counted as response due to ttc
    expect(entry.booked.count).toBe(0);
    expect(entry.skipped.count).toBe(1); // Counted as skipped
  });
});

describe("CSAT question type tests", () => {
  test("getElementSummary correctly processes CSAT question with valid responses", async () => {
    const question = {
      id: "csat-q1",
      type: TSurveyElementTypeEnum.CSAT,
      headline: { default: "How satisfied are you?" },
      required: true,
      scale: "smiley",
      range: 5,
      lowerLabel: { default: "Very unsatisfied" },
      upperLabel: { default: "Very satisfied" },
    };

    const survey = {
      id: "survey-1",
      blocks: [{ id: "block1", name: "Block 1", elements: [question] }],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "csat-q1": 5 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "csat-q1": 4 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-3",
        data: { "csat-q1": 2 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-4",
        data: { "csat-q1": 1 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "csat-q1", impressions: 4, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.CSAT);
    expect(entry.responseCount).toBe(4);

    // Average = (5 + 4 + 2 + 1) / 4 = 3.0
    expect(entry.average).toBe(3);

    // CSAT: satisfied = ratings 4 + 5 = 2 out of 4
    expect(entry.csat.satisfiedCount).toBe(2);
    expect(entry.csat.satisfiedPercentage).toBe(50);

    // Verify choice distribution
    const rating5 = entry.choices.find((c) => c.rating === 5);
    expect(rating5?.count).toBe(1);
    expect(rating5?.percentage).toBe(25);

    const rating4 = entry.choices.find((c) => c.rating === 4);
    expect(rating4?.count).toBe(1);
    expect(rating4?.percentage).toBe(25);

    const rating2 = entry.choices.find((c) => c.rating === 2);
    expect(rating2?.count).toBe(1);
    expect(rating2?.percentage).toBe(25);

    const rating1 = entry.choices.find((c) => c.rating === 1);
    expect(rating1?.count).toBe(1);
    expect(rating1?.percentage).toBe(25);

    expect(entry.dismissed.count).toBe(0);
  });

  test("getElementSummary handles CSAT question with dismissed responses", async () => {
    const question = {
      id: "csat-q1",
      type: TSurveyElementTypeEnum.CSAT,
      headline: { default: "How satisfied are you?" },
      required: false,
      scale: "smiley",
      range: 5,
      lowerLabel: { default: "Very unsatisfied" },
      upperLabel: { default: "Very satisfied" },
    };

    const survey = {
      id: "survey-1",
      blocks: [{ id: "block1", name: "Block 1", elements: [question] }],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "csat-q1": 5 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "csat-q1": 3 },
        finished: true,
      },
      {
        id: "response-2",
        data: {},
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "csat-q1": 2 },
        finished: true,
      },
      {
        id: "response-3",
        data: {},
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "csat-q1": 4 },
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "csat-q1", impressions: 3, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.CSAT);
    expect(entry.responseCount).toBe(1);
    expect(entry.average).toBe(5);
    expect(entry.dismissed.count).toBe(2);
    expect(entry.csat.satisfiedCount).toBe(1);
    expect(entry.csat.satisfiedPercentage).toBe(100);
  });

  test("getElementSummary handles CSAT question with no valid responses", async () => {
    const question = {
      id: "csat-q1",
      type: TSurveyElementTypeEnum.CSAT,
      headline: { default: "How satisfied are you?" },
      required: true,
      scale: "smiley",
      range: 5,
    };

    const survey = {
      id: "survey-1",
      blocks: [{ id: "block1", name: "Block 1", elements: [question] }],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "other-q": "value" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "csat-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.CSAT);
    expect(entry.responseCount).toBe(0);
    expect(entry.average).toBe(0);
    expect(entry.csat.satisfiedCount).toBe(0);
    expect(entry.csat.satisfiedPercentage).toBe(0);
    expect(entry.choices.every((c) => c.count === 0)).toBe(true);
  });

  test("getElementSummary CSAT correctly identifies satisfied ratings (4 and 5 only)", async () => {
    const question = {
      id: "csat-q1",
      type: TSurveyElementTypeEnum.CSAT,
      headline: { default: "How satisfied are you?" },
      required: true,
      scale: "smiley",
      range: 5,
    };

    const survey = {
      id: "survey-1",
      blocks: [{ id: "block1", name: "Block 1", elements: [question] }],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    // 3 satisfied (4,5,5), 2 not satisfied (1,3)
    const responses: TSummaryResponse[] = [
      {
        id: "r1",
        data: { "csat-q1": 5 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "r2",
        data: { "csat-q1": 4 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "r3",
        data: { "csat-q1": 3 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "r4",
        data: { "csat-q1": 1 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "r5",
        data: { "csat-q1": 5 },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "csat-q1", impressions: 5, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.CSAT);

    // satisfied = ratings 4 and 5 = 3 out of 5
    expect(entry.csat.satisfiedCount).toBe(3);
    expect(entry.csat.satisfiedPercentage).toBe(60);
  });
});
