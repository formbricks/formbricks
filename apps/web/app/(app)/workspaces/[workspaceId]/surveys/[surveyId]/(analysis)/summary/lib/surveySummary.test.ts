import {
  type TSummaryResponse,
  mockBaseSurvey,
  mockQuotas,
  mockResponses,
} from "./__mocks__/surveySummary-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { getSurveySummaryDropOff, getSurveySummaryMeta } from "./surveySummary";
// Ensure this path is correct
import { convertFloatTo2Decimal } from "./utils";

describe("getSurveySummaryMeta", () => {
  beforeEach(() => {
    vi.mocked(convertFloatTo2Decimal).mockImplementation((num) =>
      num !== undefined && num !== null ? parseFloat(num.toFixed(2)) : 0
    );
  });

  test("calculates meta correctly", () => {
    const meta = getSurveySummaryMeta(mockBaseSurvey, mockResponses, 10, mockQuotas);
    expect(meta.displayCount).toBe(10);
    expect(meta.totalResponses).toBe(3);
    expect(meta.startsPercentage).toBe(30);
    expect(meta.completedResponses).toBe(2);
    expect(meta.completedPercentage).toBe(20);
    expect(meta.dropOffCount).toBe(1);
    expect(meta.dropOffPercentage).toBe(33.33); // (1/3)*100
    expect(meta.ttcAverage).toBe(125); // (100+150)/2
    expect(meta.quotasCompleted).toBe(0);
    expect(meta.quotasCompletedPercentage).toBe(0);
  });

  test("handles zero display count", () => {
    const meta = getSurveySummaryMeta(mockBaseSurvey, mockResponses, 0, mockQuotas);
    expect(meta.startsPercentage).toBe(0);
    expect(meta.completedPercentage).toBe(0);
  });

  test("handles zero responses", () => {
    const meta = getSurveySummaryMeta(mockBaseSurvey, [], 10, mockQuotas);
    expect(meta.totalResponses).toBe(0);
    expect(meta.completedResponses).toBe(0);
    expect(meta.dropOffCount).toBe(0);
    expect(meta.dropOffPercentage).toBe(0);
    expect(meta.ttcAverage).toBe(0);
  });
});

describe("getSurveySummaryDropOff", () => {
  const surveyWithBlocks: TSurvey = {
    ...mockBaseSurvey,
    blocks: [
      {
        id: "block1",
        name: "Block 1",
        elements: [
          {
            id: "q1",
            type: TSurveyElementTypeEnum.OpenText,
            headline: { default: "Q1" },
            required: true,
            inputType: "text",
            charLimit: { enabled: false },
          },
          {
            id: "q2",
            type: TSurveyElementTypeEnum.OpenText,
            headline: { default: "Q2" },
            required: true,
            inputType: "text",
            charLimit: { enabled: false },
          },
        ],
      },
    ],
    questions: [],
  };

  beforeEach(() => {
    vi.mocked(getLocalizedValue).mockImplementation((val, _) => val?.default || "");
    vi.mocked(convertFloatTo2Decimal).mockImplementation((num) =>
      num !== undefined && num !== null ? parseFloat(num.toFixed(2)) : 0
    );
  });

  test("calculates dropOff correctly with welcome card disabled", () => {
    const responses: TSummaryResponse[] = [
      {
        id: "r1",
        data: { q1: "a" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: "en",
        ttc: { q1: 10, q2: 5 }, // Saw q2 but didn't answer it
        finished: false,
      }, // Dropped at q2
      {
        id: "r2",
        data: { q1: "b", q2: "c" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: "en",
        ttc: { q1: 10, q2: 10 },
        finished: true,
      }, // Completed
    ];
    const displayCount = 5; // 5 displays
    const dropOff = getSurveySummaryDropOff(
      surveyWithBlocks,
      getElementsFromBlocks(surveyWithBlocks.blocks),
      responses,
      displayCount
    );

    expect(dropOff).toHaveLength(2);
    // Q1: welcome card disabled so impressions = displayCount
    expect(dropOff[0].elementId).toBe("q1");
    expect(dropOff[0].impressions).toBe(displayCount);
    expect(dropOff[0].dropOffCount).toBe(displayCount - responses.length); // 5 displays - 2 started = 3 dropped before q1
    expect(dropOff[0].dropOffPercentage).toBe(60); // (3/5)*100
    expect(dropOff[0].ttc).toBe(10);

    // Q2: both responses saw q2 (r1 has ttc for q2, r2 answered q2)
    expect(dropOff[1].elementId).toBe("q2");
    expect(dropOff[1].impressions).toBe(2);
    expect(dropOff[1].dropOffCount).toBe(1); // r1 dropped at q2 (last seen element)
    expect(dropOff[1].dropOffPercentage).toBe(50); // (1/2)*100
    expect(dropOff[1].ttc).toBe(10); // block-level TTC uses max block time per response
  });

  const leftAfterFirst: TSummaryResponse = {
    id: "r1",
    data: { q1: "a" },
    updatedAt: new Date(),
    contact: null,
    contactAttributes: {},
    language: "en",
    ttc: { q1: 10 },
    finished: false,
  };

  const completed: TSummaryResponse = {
    ...leftAfterFirst,
    id: "r2",
    data: { q1: "b", q2: "Free" },
    ttc: { q1: 10, q2: 5 },
    finished: true,
  };

  const getTwoQuestionDropOff = (
    isWelcomeCardEnabled: boolean,
    responses: TSummaryResponse[],
    displayCount: number
  ) => {
    const survey: TSurvey = {
      ...mockBaseSurvey,
      welcomeCard: { ...mockBaseSurvey.welcomeCard, enabled: isWelcomeCardEnabled },
      blocks: [
        { id: "block1", name: "Block 1", elements: [surveyWithBlocks.blocks[0].elements[0]] },
        {
          id: "block2",
          name: "Block 2",
          elements: [
            {
              id: "q2",
              type: TSurveyElementTypeEnum.MultipleChoiceSingle,
              headline: { default: "Which plan do you use?" },
              required: true,
              choices: [
                { id: "free", label: { default: "Free" } },
                { id: "pro", label: { default: "Pro" } },
              ],
              shuffleOption: "none",
            },
          ],
        },
      ],
    };

    return getSurveySummaryDropOff(survey, getElementsFromBlocks(survey.blocks), responses, displayCount);
  };

  test.each([
    { isWelcomeCardEnabled: false, displayCount: 1 },
    { isWelcomeCardEnabled: true, displayCount: 1 },
    { isWelcomeCardEnabled: false, displayCount: 0 },
  ])(
    "counts an exit after Q1 with welcome card enabled=$isWelcomeCardEnabled and $displayCount displays",
    ({ isWelcomeCardEnabled, displayCount }) => {
      expect(getTwoQuestionDropOff(isWelcomeCardEnabled, [leftAfterFirst], displayCount)).toMatchObject([
        { elementId: "q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
        { elementId: "q2", impressions: 0, dropOffCount: 0, dropOffPercentage: 0 },
      ]);
    }
  );

  test.each([
    { isWelcomeCardEnabled: false, impressions: 4, dropOffCount: 3, dropOffPercentage: 75 },
    { isWelcomeCardEnabled: true, impressions: 2, dropOffCount: 1, dropOffPercentage: 50 },
  ])(
    "counts two unstarted displays, a Q1 exit and a completion with welcome card enabled=$isWelcomeCardEnabled",
    ({ isWelcomeCardEnabled, impressions, dropOffCount, dropOffPercentage }) => {
      expect(getTwoQuestionDropOff(isWelcomeCardEnabled, [leftAfterFirst, completed], 4)).toMatchObject([
        { elementId: "q1", impressions, dropOffCount, dropOffPercentage },
        { elementId: "q2", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
      ]);
    }
  );

  test("excludes a display where Q1 was not shown from first-question impressions and drop-offs", () => {
    const hiddenFirst: TSummaryResponse = {
      ...completed,
      id: "r3",
      data: { q2: "Pro" },
      ttc: { q2: 5 },
      notShown: { elements: ["q1"] },
    };

    const dropOff = getTwoQuestionDropOff(false, [leftAfterFirst, completed, hiddenFirst], 3);

    expect(dropOff[0]).toMatchObject({
      impressions: 2,
      dropOffCount: 1,
      dropOffPercentage: 50,
      notShownCount: 1,
    });
  });

  test("handles logic jumps — impressions based on actual ttc/data, not logic replay", () => {
    // Survey with 4 questions across 4 blocks, logic on block2 jumps q2->q4 (skipping q3)
    const surveyWithLogic: TSurvey = {
      ...mockBaseSurvey,
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "q1",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "Q1" },
              required: true,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ] as TSurveyElement[],
        },
        {
          id: "block2",
          name: "Block 2",
          elements: [
            {
              id: "q2",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "Q2" },
              required: true,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ] as TSurveyElement[],
        },
        {
          id: "block3",
          name: "Block 3",
          elements: [
            {
              id: "q3",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "Q3" },
              required: true,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ] as TSurveyElement[],
        },
        {
          id: "block4",
          name: "Block 4",
          elements: [
            {
              id: "q4",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "Q4" },
              required: true,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ] as TSurveyElement[],
        },
      ],
      questions: [],
    };

    // Response where user answered q1, q2, then logic jumped to q4 (skipping q3).
    // The ttc/data reflects exactly what elements were shown — no logic replay needed.
    const responses: TSummaryResponse[] = [
      {
        id: "r1",
        data: { q1: "a", q2: "b", q4: "d" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: "en",
        ttc: { q1: 10, q2: 10, q4: 10 }, // q3 has no ttc entry — was skipped by logic
        finished: false,
      },
    ];

    const dropOff = getSurveySummaryDropOff(
      surveyWithLogic,
      getElementsFromBlocks(surveyWithLogic.blocks),
      responses,
      1
    );

    expect(dropOff[0].impressions).toBe(1); // q1: seen
    expect(dropOff[1].impressions).toBe(1); // q2: seen
    expect(dropOff[2].impressions).toBe(0); // q3: skipped by logic (no ttc, no data)
    expect(dropOff[3].impressions).toBe(1); // q4: jumped to, seen
    expect(dropOff[3].dropOffCount).toBe(1); // Dropped at q4 (last seen element, not finished)
  });
});
