import { type TSummaryResponse, asSummaryOf } from "./__mocks__/surveySummary-setup";
import { describe, expect, test, vi } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveySummary } from "@formbricks/types/surveys/types";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { getElementSummary } from "./surveySummary";

describe("Matrix question type tests", () => {
  test("getQuestionSummary correctly processes Matrix question with valid responses", async () => {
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
        { id: "col-4", label: { default: "Excellent" } },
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
            Speed: "Good",
            Quality: "Excellent",
            Price: "Average",
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {
          "matrix-q1": {
            Speed: "Average",
            Quality: "Good",
            Price: "Poor",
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
      { elementId: "matrix-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(2);

    // Verify Speed row
    const speedRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Speed"
    );
    expect(speedRow?.totalResponsesForRow).toBe(2);
    expect(speedRow?.columnPercentages).toHaveLength(4); // 4 columns
    expect(
      speedRow?.columnPercentages.find((col: { column: string; percentage: number }) => col.column === "Good")
        ?.percentage
    ).toBe(50);
    expect(
      speedRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Average"
      )?.percentage
    ).toBe(50);

    // Verify Quality row
    const qualityRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Quality"
    );
    expect(qualityRow?.totalResponsesForRow).toBe(2);
    expect(
      qualityRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Excellent"
      )?.percentage
    ).toBe(50);
    expect(
      qualityRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Good"
      )?.percentage
    ).toBe(50);

    // Verify Price row
    const priceRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Price"
    );
    expect(priceRow?.totalResponsesForRow).toBe(2);
    expect(
      priceRow?.columnPercentages.find((col: { column: string; percentage: number }) => col.column === "Poor")
        ?.percentage
    ).toBe(50);
    expect(
      priceRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Average"
      )?.percentage
    ).toBe(50);
  });

  // The schema lets two rows (or columns) share an id: each keeps its own count.
  test("getQuestionSummary counts rows and columns that share an id separately", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects" },
      required: true,
      rows: [
        { id: "x", label: { default: "A" } },
        { id: "x", label: { default: "B" } },
      ],
      columns: [
        { id: "y", label: { default: "Yes" } },
        { id: "y", label: { default: "No" } },
      ],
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
        data: { "matrix-q1": { A: "Yes", B: "No" } },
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

    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.data.map((row) => [row.rowLabel, row.totalResponsesForRow, row.columnPercentages])).toEqual([
      [
        "A",
        1,
        [
          { column: "Yes", percentage: 100 },
          { column: "No", percentage: 0 },
        ],
      ],
      [
        "B",
        1,
        [
          { column: "Yes", percentage: 0 },
          { column: "No", percentage: 100 },
        ],
      ],
    ]);
  });

  test("getQuestionSummary correctly processes Matrix question with non-default language responses", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects", es: "Califica estos aspectos" },
      required: true,
      rows: [
        { id: "row-1", label: { default: "Speed", es: "Velocidad" } },
        { id: "row-2", label: { default: "Quality", es: "Calidad" } },
        { id: "row-3", label: { default: "Price", es: "Precio" } },
      ],
      columns: [
        { id: "col-1", label: { default: "Poor", es: "Malo" } },
        { id: "col-2", label: { default: "Average", es: "Promedio" } },
        { id: "col-3", label: { default: "Good", es: "Bueno" } },
        { id: "col-4", label: { default: "Excellent", es: "Excelente" } },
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
        data: {
          "matrix-q1": {
            Velocidad: "Bueno",
            Calidad: "Excelente",
            Precio: "Promedio",
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: "es",
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "matrix-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    // Mock getLocalizedValue for this test
    const getLocalizedValueOriginal = getLocalizedValue;
    vi.mocked(getLocalizedValue).mockImplementation((obj, langCode) => {
      if (!obj) return "";

      if (langCode === "es" && typeof obj === "object" && "es" in obj) {
        return obj.es;
      }

      if (typeof obj === "object" && "default" in obj) {
        return obj.default;
      }

      return "";
    });

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    // Reset the mock after test
    vi.mocked(getLocalizedValue).mockImplementation(getLocalizedValueOriginal);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(1);

    // Verify Speed row with localized values mapped to default language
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

    // Verify Quality row
    const qualityRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Quality"
    );
    expect(qualityRow?.totalResponsesForRow).toBe(1);
    expect(
      qualityRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Excellent"
      )?.percentage
    ).toBe(100);

    // Verify Price row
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

  test("getQuestionSummary handles missing or invalid data for Matrix questions", async () => {
    const question = {
      id: "matrix-q1",
      type: TSurveyElementTypeEnum.Matrix,
      headline: { default: "Rate these aspects" },
      required: false,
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

    const responses: TSummaryResponse[] = [
      {
        id: "response-1",
        data: {}, // No matrix data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {
          "matrix-q1": "Not an object", // Invalid format - not an object
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-3",
        data: {
          "matrix-q1": {}, // Empty object
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-4",
        data: {
          "matrix-q1": {
            Speed: "Invalid", // Value not in columns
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
      { elementId: "matrix-q1", impressions: 4, dropOffCount: 4, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(3); // Count is 3 because responses 2, 3, and 4 have the "matrix-q1" property

    // All rows should have zero responses for all columns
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

  test("getQuestionSummary handles partial and incomplete matrix responses", async () => {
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
            Speed: "Good",
            // Quality is missing
            Price: "Average",
          },
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {
          "matrix-q1": {
            Speed: "Average",
            Quality: "Good",
            Price: "Poor",
            ExtraRow: "Poor", // Row not in question definition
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
      { elementId: "matrix-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Matrix);
    expect(entry.responseCount).toBe(2);

    // Verify Speed row - both responses provided data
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
    ).toBe(50);
    expect(
      speedRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Average"
      )?.percentage
    ).toBe(50);

    // Verify Quality row - only one response provided data
    const qualityRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Quality"
    );
    expect(qualityRow?.totalResponsesForRow).toBe(1);
    expect(
      qualityRow?.columnPercentages.find(
        (col: { column: string; percentage: number }) => col.column === "Good"
      )?.percentage
    ).toBe(100);

    // Verify Price row - both responses provided data
    const priceRow = entry.data.find(
      (row: {
        rowLabel: string;
        totalResponsesForRow: number;
        columnPercentages: { column: string; percentage: number }[];
      }) => row.rowLabel === "Price"
    );
    expect(priceRow?.totalResponsesForRow).toBe(2);

    // ExtraRow should not appear in the summary
    expect(
      entry.data.find(
        (row: {
          rowLabel: string;
          totalResponsesForRow: number;
          columnPercentages: { column: string; percentage: number }[];
        }) => row.rowLabel === "ExtraRow"
      )
    ).toBeUndefined();
  });
});
