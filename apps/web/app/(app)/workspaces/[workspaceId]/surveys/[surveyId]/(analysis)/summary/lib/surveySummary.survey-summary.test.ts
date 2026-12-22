import {
  type TSummaryResponse,
  asSummaryOf,
  mockBaseSurvey,
  mockQuotas,
  mockResponses,
  mockSurveyId,
} from "./__mocks__/surveySummary-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { TResponseFilterCriteria } from "@formbricks/types/responses";
import { TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveySummary } from "@formbricks/types/surveys/types";
import { getQuotasSummary } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/survey";
import { getDisplayCountBySurveyId } from "@/lib/display/service";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { getResponseCountBySurveyId } from "@/lib/response/service";
import { getSurvey } from "@/lib/survey/service";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { getElementSummary, getSurveySummary } from "./surveySummary";
// Ensure this path is correct
import { convertFloatTo2Decimal } from "./utils";

describe("getQuestionSummary", () => {
  beforeEach(() => {
    vi.mocked(getLocalizedValue).mockImplementation((val, _) => val?.default || "");
    vi.mocked(convertFloatTo2Decimal).mockImplementation((num) =>
      num !== undefined && num !== null ? parseFloat(num.toFixed(2)) : 0
    );
    // React cache is already mocked globally - no need to mock it again
  });

  describe("Ranking question type tests", () => {
    test("getQuestionSummary correctly processes ranking question with non-default language responses", async () => {
      const question = {
        id: "ranking-q1",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank these items", es: "Clasifica estos elementos" },
        required: true,
        choices: [
          { id: "item1", label: { default: "Item 1", es: "Elemento 1" } },
          { id: "item2", label: { default: "Item 2", es: "Elemento 2" } },
          { id: "item3", label: { default: "Item 3", es: "Elemento 3" } },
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
        languages: [{ language: { code: "es" }, default: false }],
        welcomeCard: { enabled: false },
      } as unknown as TSurvey;

      // Spanish response with Spanish labels
      const responses: TSummaryResponse[] = [
        {
          id: "response-1",
          data: { "ranking-q1": ["Elemento 2", "Elemento 1", "Elemento 3"] },
          updatedAt: new Date(),
          contact: null,
          contactAttributes: {},
          language: "es",
          ttc: {},
          finished: true,
        },
      ];

      const dropOff = [
        { elementId: "ranking-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
      ] as unknown as TSurveySummary["dropOff"];

      const summary = await getElementSummary(
        survey,
        getElementsFromBlocks(survey.blocks),
        responses,
        dropOff
      );

      expect(summary).toHaveLength(1);
      const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Ranking);
      expect(entry.responseCount).toBe(1);

      // Item 1 is in position 2, so avg ranking should be 2
      const item1 = entry.choices.find(
        (c: { value: string; count: number; avgRanking: number }) => c.value === "Item 1"
      );
      expect(item1?.count).toBe(1);
      expect(item1?.avgRanking).toBe(2);

      // Item 2 is in position 1, so avg ranking should be 1
      const item2 = entry.choices.find(
        (c: { value: string; count: number; avgRanking: number }) => c.value === "Item 2"
      );
      expect(item2?.count).toBe(1);
      expect(item2?.avgRanking).toBe(1);

      // Item 3 is in position 3, so avg ranking should be 3
      const item3 = entry.choices.find(
        (c: { value: string; count: number; avgRanking: number }) => c.value === "Item 3"
      );
      expect(item3?.count).toBe(1);
      expect(item3?.avgRanking).toBe(3);
    });

    test("getQuestionSummary handles ranking question with no ranking data in responses", async () => {
      const question = {
        id: "ranking-q1",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank these items" },
        required: false,
        choices: [
          { id: "item1", label: { default: "Item 1" } },
          { id: "item2", label: { default: "Item 2" } },
          { id: "item3", label: { default: "Item 3" } },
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

      // Responses without any ranking data
      const responses: TSummaryResponse[] = [
        {
          id: "response-1",
          data: {}, // No ranking data
          updatedAt: new Date(),
          contact: null,
          contactAttributes: {},
          language: null,
          ttc: {},
          finished: true,
        },
        {
          id: "response-2",
          data: { "other-q": "some value" }, // No ranking data
          updatedAt: new Date(),
          contact: null,
          contactAttributes: {},
          language: null,
          ttc: {},
          finished: true,
        },
      ];

      const dropOff = [
        { elementId: "ranking-q1", impressions: 2, dropOffCount: 2, dropOffPercentage: 100 },
      ] as unknown as TSurveySummary["dropOff"];

      const summary = await getElementSummary(
        survey,
        getElementsFromBlocks(survey.blocks),
        responses,
        dropOff
      );

      expect(summary).toHaveLength(1);
      const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Ranking);
      expect(entry.responseCount).toBe(0);
      expect(entry.choices).toHaveLength(3);

      // All items should have count 0 and avgRanking 0
      entry.choices.forEach(
        (choice: { value?: string; count: number; avgRanking?: number; percentage?: number }) => {
          expect(choice.count).toBe(0);
          expect(choice.avgRanking).toBe(0);
        }
      );
    });

    test("getQuestionSummary handles ranking question with non-array answers", async () => {
      const question = {
        id: "ranking-q1",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank these items" },
        required: true,
        choices: [
          { id: "item1", label: { default: "Item 1" } },
          { id: "item2", label: { default: "Item 2" } },
          { id: "item3", label: { default: "Item 3" } },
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

      // Responses with invalid ranking data (not an array)
      const responses: TSummaryResponse[] = [
        {
          id: "response-1",
          data: { "ranking-q1": "Item 1" }, // Not an array
          updatedAt: new Date(),
          contact: null,
          contactAttributes: {},
          language: null,
          ttc: {},
          finished: true,
        },
      ];

      const dropOff = [
        { elementId: "ranking-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
      ] as unknown as TSurveySummary["dropOff"];

      const summary = await getElementSummary(
        survey,
        getElementsFromBlocks(survey.blocks),
        responses,
        dropOff
      );

      expect(summary).toHaveLength(1);
      const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Ranking);
      expect(entry.responseCount).toBe(0); // No valid responses
      expect(entry.choices).toHaveLength(3);

      // All items should have count 0 and avgRanking 0 since we had no valid ranking data
      entry.choices.forEach(
        (choice: { value?: string; count: number; avgRanking?: number; percentage?: number }) => {
          expect(choice.count).toBe(0);
          expect(choice.avgRanking).toBe(0);
        }
      );
    });

    test("getQuestionSummary handles ranking question with values not in choices", async () => {
      const question = {
        id: "ranking-q1",
        type: TSurveyElementTypeEnum.Ranking,
        headline: { default: "Rank these items" },
        required: true,
        choices: [
          { id: "item1", label: { default: "Item 1" } },
          { id: "item2", label: { default: "Item 2" } },
          { id: "item3", label: { default: "Item 3" } },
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

      // Response with some values not in choices
      const responses: TSummaryResponse[] = [
        {
          id: "response-1",
          data: { "ranking-q1": ["Item 1", "Unknown Item", "Item 3"] }, // "Unknown Item" is not in choices
          updatedAt: new Date(),
          contact: null,
          contactAttributes: {},
          language: null,
          ttc: {},
          finished: true,
        },
      ];

      const dropOff = [
        { elementId: "ranking-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
      ] as unknown as TSurveySummary["dropOff"];

      const summary = await getElementSummary(
        survey,
        getElementsFromBlocks(survey.blocks),
        responses,
        dropOff
      );

      expect(summary).toHaveLength(1);
      const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Ranking);
      expect(entry.responseCount).toBe(1);
      expect(entry.choices).toHaveLength(3);

      // Item 1 is in position 1, so avg ranking should be 1
      const item1 = entry.choices.find(
        (c: { value: string; count: number; avgRanking: number }) => c.value === "Item 1"
      );
      expect(item1?.count).toBe(1);
      expect(item1?.avgRanking).toBe(1);

      // Item 2 was not ranked, so should have count 0 and avgRanking 0
      const item2 = entry.choices.find(
        (c: { value: string; count: number; avgRanking: number }) => c.value === "Item 2"
      );
      expect(item2?.count).toBe(0);
      expect(item2?.avgRanking).toBe(0);

      // Item 3 is in position 3, so avg ranking should be 3
      const item3 = entry.choices.find(
        (c: { value: string; count: number; avgRanking: number }) => c.value === "Item 3"
      );
      expect(item3?.count).toBe(1);
      expect(item3?.avgRanking).toBe(3);
    });
  });
});

describe("getSurveySummary", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // Default mocks for services
    vi.mocked(getSurvey).mockResolvedValue(mockBaseSurvey);
    vi.mocked(getResponseCountBySurveyId).mockResolvedValue(mockResponses.length);
    vi.mocked(getQuotasSummary).mockResolvedValue(mockQuotas);
    // For getResponsesForSummary mock, we need to ensure it's correctly used by getSurveySummary
    // Since getSurveySummary calls getResponsesForSummary internally, we'll mock prisma.response.findMany
    // which is used by the actual implementation of getResponsesForSummary.
    vi.mocked(prisma.response.findMany, { partial: true, deep: true }).mockResolvedValue(
      mockResponses.map((r) => ({
        ...r,
        contactId: null,
        personAttributes: {},
      }))
    );
    vi.mocked(getDisplayCountBySurveyId).mockResolvedValue(10);

    // Mock internal function calls if they are complex, otherwise let them run with mocked data
    // For simplicity, we can assume getSurveySummaryDropOff and getQuestionSummary are tested independently
    // and will work correctly if their inputs (survey, responses, displayCount) are correct.
    // Or, provide simplified mocks for them if needed.
    vi.mocked(getLocalizedValue).mockImplementation((val, _) => val?.default || "");
    vi.mocked(convertFloatTo2Decimal).mockImplementation((num) =>
      num !== undefined && num !== null ? parseFloat(num.toFixed(2)) : 0
    );
    // React cache is already mocked globally - no need to mock it again
  });

  test("returns survey summary successfully", async () => {
    const summary = await getSurveySummary(mockSurveyId);
    expect(summary.meta.totalResponses).toBe(mockResponses.length);
    expect(summary.meta.displayCount).toBe(10);
    expect(summary.dropOff).toBeDefined();
    expect(summary.summary).toBeDefined();
    expect(getSurvey).toHaveBeenCalledWith(mockSurveyId);
    expect(prisma.response.findMany).toHaveBeenCalled(); // Check if getResponsesForSummary was effectively called
    expect(getDisplayCountBySurveyId).toHaveBeenCalled();
  });

  // A draft or migrated block can be stored without `elements` (ENG-2497).
  test("summarizes a survey that has a block with no elements array", async () => {
    const openText = {
      id: "q1",
      type: TSurveyElementTypeEnum.OpenText,
      headline: { default: "Tell us more" },
      required: false,
      inputType: "text",
      charLimit: { enabled: false },
    } as unknown as TSurveyElement;
    vi.mocked(getSurvey).mockResolvedValue({
      ...mockBaseSurvey,
      blocks: [
        { id: "legacy", name: "Legacy block" },
        { id: "blk", name: "Block", elements: [openText] },
      ] as unknown as TSurvey["blocks"],
    });

    const summary = await getSurveySummary(mockSurveyId);

    expect(summary.dropOff.map((entry) => entry.elementId)).toEqual(["q1"]);
    expect(summary.summary).toHaveLength(1);
    expect(summary.summary[0]).toMatchObject({ element: { id: "q1" } });
  });

  test("throws ResourceNotFoundError if survey not found", async () => {
    vi.mocked(getSurvey).mockResolvedValue(null);
    await expect(getSurveySummary(mockSurveyId)).rejects.toThrow(ResourceNotFoundError);
  });

  test("handles filterCriteria", async () => {
    const filterCriteria: TResponseFilterCriteria = { finished: true };
    const finishedResponses = mockResponses
      .filter((r) => r.finished)
      .map((r) => ({ ...r, contactId: null, personAttributes: {} }));
    vi.mocked(prisma.response.findMany, { partial: true, deep: true }).mockResolvedValue(finishedResponses);

    await getSurveySummary(mockSurveyId, filterCriteria);

    expect(prisma.response.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ surveyId: mockSurveyId }), // buildWhereClause is mocked
      })
    );
    expect(getDisplayCountBySurveyId).toHaveBeenCalledWith(
      mockSurveyId,
      expect.objectContaining({ responseIds: expect.any(Array) })
    );
  });

  test("does not pass responseIds for date-only filterCriteria", async () => {
    const filterCriteria: TResponseFilterCriteria = {
      createdAt: {
        min: new Date("2024-01-01T00:00:00.000Z"),
        max: new Date("2024-01-31T23:59:59.999Z"),
      },
    };

    await getSurveySummary(mockSurveyId, filterCriteria);

    expect(getDisplayCountBySurveyId).toHaveBeenCalledWith(mockSurveyId, {
      createdAt: filterCriteria.createdAt,
    });
  });
});
