import { type TSummaryResponse, asSummaryOf, malformedResponses } from "./__mocks__/surveySummary-setup";
import { describe, expect, test, vi } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveySummary } from "@formbricks/types/surveys/types";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { getElementSummary } from "./surveySummary";

describe("Matrix question type tests", () => {
  test("getQuestionSummary handles zero responses for Matrix question correctly", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects" },
      required: true,
      rows: [{ default: "Speed" }, { default: "Quality" }],
      columns: [{ default: "Poor" }, { default: "Good" }],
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

    // No responses with matrix data
    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: { "other-question": "value" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "matrix-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(0);

    // All rows should have proper structure but zero counts
    expect(entry.data).toHaveLength(2); // 2 rows

    entry.data.forEach(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => {
        expect(row.columnPercentages).toHaveLength(2); // 2 columns
        expect(row.totalResponsesForRow).toBe(0);
        expect(row.columnPercentages[0].percentage).toBe(0);
        expect(row.columnPercentages[1].percentage).toBe(0);
      }
    );
  });

  test("getQuestionSummary handles Matrix question with mixed valid and invalid column values", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects" },
      required: true,
      rows: [
        { id: "row-1", label: { default: "Speed" } },
        { id: "row-2", label: { default: "Quality" } },
        { id: "row-3", label: { default: "Price" } },
      ],
      columns: [
        { id: "col-1", label: { default: "Poor" } },
        { id: "col-2", label: { default: "Average" } },
        { id: "col-3", label: { default: "Good" } },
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
        data: {
          "matrix-q1": {
            Speed: "Good", // Valid
            Quality: "Invalid Column", // Invalid
            Price: "Average", // Valid
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "matrix-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(1);

    // Speed row should have a valid response
    const speedRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Speed"
    );
    expect(speedRow?.totalResponsesForRow).toBe(1);
    expect(
      speedRow?.columnPercentages.find((col: { column: string; percentage: number }) => col.column === "Good")
        ?.percentage
    ).toBe(100);

    // Quality row should have no valid responses
    const qualityRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Quality"
    );
    expect(qualityRow?.totalResponsesForRow).toBe(0);
    qualityRow?.columnPercentages.forEach((col: { column: string; percentage: number }) => {
      expect(col.percentage).toBe(0);
    });

    // Price row should have a valid response
    const priceRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Price"
    );
    expect(priceRow?.totalResponsesForRow).toBe(1);
    expect(
      priceRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Average"
      )?.percentage
    ).toBe(100);
  });

  test("getQuestionSummary handles Matrix question with invalid row labels", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects" },
      required: true,
      rows: [
        { id: "row-1", label: { default: "Speed" } },
        { id: "row-2", label: { default: "Quality" } },
      ],
      columns: [
        { id: "col-1", label: { default: "Poor" } },
        { id: "col-2", label: { default: "Good" } },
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
        data: {
          "matrix-q1": {
            Speed: "Good", // Valid
            InvalidRow: "Poor", // Invalid row
            AnotherInvalidRow: "Good", // Invalid row
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "matrix-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(1);

    // There should only be rows for the defined question rows
    expect(entry.data).toHaveLength(2); // 2 rows

    // Speed row should have a valid response
    const speedRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Speed"
    );
    expect(speedRow?.totalResponsesForRow).toBe(1);
    expect(
      speedRow?.columnPercentages.find((col: { column: string; percentage: number }) => col.column === "Good")
        ?.percentage
    ).toBe(100);

    // Quality row should have no responses
    const qualityRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Quality"
    );
    expect(qualityRow?.totalResponsesForRow).toBe(0);

    // Invalid rows should not appear in the summary
    expect(
      entry.data.find(
        (row: {
          rowLabel: string;
          totalResponsesForRow: number;
          columnPercentages: { column: string; percentage: number }[];
        }) => row.rowLabel === "InvalidRow"
      )
    ).toBeUndefined();
    expect(
      entry.data.find(
        (row: {
          rowLabel: string;
          totalResponsesForRow: number;
          columnPercentages: { column: string; percentage: number }[];
        }) => row.rowLabel === "AnotherInvalidRow"
      )
    ).toBeUndefined();
  });

  test("getQuestionSummary handles Matrix question with mixed language responses", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects", fr: "Évaluez ces aspects" },
      required: true,
      rows: [
        { id: "row-1", label: { default: "Speed", fr: "Vitesse" } },
        { id: "row-2", label: { default: "Quality", fr: "Qualité" } },
      ],
      columns: [
        { id: "col-1", label: { default: "Poor", fr: "Médiocre" } },
        { id: "col-2", label: { default: "Good", fr: "Bon" } },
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
      languages: [
        { language: { code: "en" }, default: true },
        { language: { code: "fr" }, default: false },
      ],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: {
          "matrix-q1": {
            Speed: "Good", // English
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: "en",
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {
          "matrix-q1": {
            Vitesse: "Bon", // French
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: "fr",
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "matrix-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    // Mock getLocalizedValue to handle our specific test case
    const originalGetLocalizedValue = getLocalizedValue;
    vi.mocked(getLocalizedValue).mockImplementation((obj, langCode) => {
      if (!obj) return "";

      if (langCode === "fr" && typeof obj === "object" && "fr" in obj) {
        return obj.fr;
      }

      if (typeof obj === "object" && "default" in obj) {
        return obj.default;
      }

      return "";
    });

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    // Reset mock
    vi.mocked(getLocalizedValue).mockImplementation(originalGetLocalizedValue);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(2);

    // Speed row should have both responses
    const speedRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Speed"
    );
    expect(speedRow?.totalResponsesForRow).toBe(2);
    expect(
      speedRow?.columnPercentages.find((col: { column: string; percentage: number }) => col.column === "Good")
        ?.percentage
    ).toBe(100);

    // Quality row should have no responses
    const qualityRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Quality"
    );
    expect(qualityRow?.totalResponsesForRow).toBe(0);
  });

  test("getQuestionSummary handles Matrix question with null response data", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects" },
      required: true,
      rows: [{ default: "Speed" }, { default: "Quality" }],
      columns: [{ default: "Poor" }, { default: "Good" }],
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
        data: {
          "matrix-q1": null, // Null response data
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ]);

    const dropOff = [
      { elementId: "matrix-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(0); // Counts as response even with null data

    // Both rows should have zero responses
    entry.data.forEach(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => {
        expect(row.totalResponsesForRow).toBe(0);
        row.columnPercentages.forEach((col: { column: string; percentage: number }) => {
          expect(col.percentage).toBe(0);
        });
      }
    );
  });
});
