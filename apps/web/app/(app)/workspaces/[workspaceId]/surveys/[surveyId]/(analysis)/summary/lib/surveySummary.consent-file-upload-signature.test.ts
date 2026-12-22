import { type TSummaryResponse, asSummaryOf } from "./__mocks__/surveySummary-setup";
import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveyElementSummarySignature, TSurveySummary } from "@formbricks/types/surveys/types";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { getElementSummary } from "./surveySummary";

describe("Consent question type tests", () => {
  test("getQuestionSummary correctly processes Consent with valid responses", async () => {
    const question = {
      id: "consent-q1",
      type: TSurveyElementTypeEnum.Consent,
      headline: { default: "Do you consent to our terms?" },
      required: true,
      label: { default: "I agree to the terms" },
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
        data: { "consent-q1": "accepted" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: {}, // Nothing, but time was spent so it's dismissed
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "consent-q1": 5 },
        finished: true,
      },
      {
        id: "response-3",
        data: { "consent-q1": "accepted" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "consent-q1", impressions: 3, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Consent);
    expect(entry.responseCount).toBe(3);

    // 2 accepted / 3 total = 66.67%
    expect(entry.accepted.count).toBe(2);
    expect(entry.accepted.percentage).toBe(66.67);

    // 1 dismissed / 3 total = 33.33%
    expect(entry.dismissed.count).toBe(1);
    expect(entry.dismissed.percentage).toBe(33.33);
  });

  test("getQuestionSummary handles Consent with no responses", async () => {
    const question = {
      id: "consent-q1",
      type: TSurveyElementTypeEnum.Consent,
      headline: { default: "Do you consent to our terms?" },
      required: false,
      label: { default: "I agree to the terms" },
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
        data: { "other-q": "value" }, // No consent data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "consent-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Consent);
    expect(entry.responseCount).toBe(0);
    expect(entry.accepted.count).toBe(0);
    expect(entry.accepted.percentage).toBe(0);
    expect(entry.dismissed.count).toBe(0);
    expect(entry.dismissed.percentage).toBe(0);
  });

  test("getQuestionSummary handles Consent with invalid values", async () => {
    const question = {
      id: "consent-q1",
      type: TSurveyElementTypeEnum.Consent,
      headline: { default: "Do you consent to our terms?" },
      required: true,
      label: { default: "I agree to the terms" },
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
        data: { "consent-q1": "invalid-value" }, // Invalid value
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: { "consent-q1": 3 },
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "consent-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Consent);
    expect(entry.responseCount).toBe(1); // Counted as response due to ttc
    expect(entry.accepted.count).toBe(0); // Not accepted
    expect(entry.dismissed.count).toBe(1); // Counted as dismissed
  });
});

describe("Date question type tests", () => {
  test("getQuestionSummary correctly processes Date question with valid responses", async () => {
    const question = {
      id: "date-q1",
      type: TSurveyElementTypeEnum.Date,
      headline: { default: "When is your birthday?" },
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
        data: { "date-q1": "2023-01-15" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "date-q1": "1990-05-20" },
        updatedAt: new Date(),
        contact: { id: "contact-1", userId: "user-1" },
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "date-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Date);
    expect(entry.responseCount).toBe(2);
    expect(entry.samples).toHaveLength(2);

    // Check sample values
    expect(entry.samples[0].value).toBe("2023-01-15");
    expect(entry.samples[1].value).toBe("1990-05-20");

    // Check contact information is preserved
    expect(entry.samples[1].contact).toEqual({ id: "contact-1", userId: "user-1" });
  });

  test("getQuestionSummary handles Date question with no responses", async () => {
    const question = {
      id: "date-q1",
      type: TSurveyElementTypeEnum.Date,
      headline: { default: "When is your birthday?" },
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
        data: {}, // No date data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "date-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Date);
    expect(entry.responseCount).toBe(0);
    expect(entry.samples).toHaveLength(0);
  });

  test("getQuestionSummary applies VALUES_LIMIT correctly for Date question", async () => {
    const question = {
      id: "date-q1",
      type: TSurveyElementTypeEnum.Date,
      headline: { default: "When is your birthday?" },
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

    // Create 100 responses (more than VALUES_LIMIT which is 50)
    const responses = Array.from({ length: 100 }, (_, i) => ({
      id: `response-${i}`,
      data: { "date-q1": `2023-01-${(i % 28) + 1}` },
      updatedAt: new Date(),
      contact: null,
      contactAttributes: {},
      language: null,
      ttc: {},
      finished: true,
    }));

    const dropOff = [
      { elementId: "date-q1", impressions: 100, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Date);
    expect(entry.responseCount).toBe(100);
    expect(entry.samples).toHaveLength(50); // Limited to VALUES_LIMIT (50)
  });
});

describe("FileUpload question type tests", () => {
  test("getQuestionSummary correctly processes FileUpload question with valid responses", async () => {
    const question = {
      id: "file-q1",
      type: TSurveyElementTypeEnum.FileUpload,
      headline: { default: "Upload your documents" },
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
        data: {
          "file-q1": ["https://example.com/file1.pdf", "https://example.com/file2.jpg"],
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
          "file-q1": ["https://example.com/file3.docx"],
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
      { elementId: "file-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.FileUpload);
    expect(entry.responseCount).toBe(2);
    expect(entry.files).toHaveLength(2);

    // Check file values
    expect(entry.files[0].value).toEqual(["https://example.com/file1.pdf", "https://example.com/file2.jpg"]);
    expect(entry.files[1].value).toEqual(["https://example.com/file3.docx"]);
  });

  test("getQuestionSummary handles FileUpload question with no responses", async () => {
    const question = {
      id: "file-q1",
      type: TSurveyElementTypeEnum.FileUpload,
      headline: { default: "Upload your documents" },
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
        data: {}, // No file data
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "file-q1", impressions: 1, dropOffCount: 1, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.FileUpload);
    expect(entry.responseCount).toBe(0);
    expect(entry.files).toHaveLength(0);
  });
});

describe("Signature question type tests", () => {
  test("getElementSummary counts signed and skipped answers and lists the signed ones", async () => {
    const element = {
      id: "sig-q1",
      type: TSurveyElementTypeEnum.Signature,
      headline: { default: "Sign here" },
      required: false,
      allowTypedSignature: true,
    };
    const survey = {
      id: "survey-1",
      blocks: [{ id: "block1", name: "Block 1", elements: [element] }],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;
    const url = "/storage/ws/private/surveys/survey-1/elements/sig-q1/signature--fid--abc.png";
    const base = {
      updatedAt: new Date(),
      contact: null,
      contactAttributes: {},
      language: null,
      finished: true,
    };
    const responses: TSummaryResponse[] = [
      { ...base, id: "r1", data: { "sig-q1": url }, ttc: {} },
      { ...base, id: "r2", data: { "sig-q1": "" }, ttc: {} },
      { ...base, id: "r3", data: {}, ttc: {} },
    ];

    const summary = (await getElementSummary(
      survey,
      getElementsFromBlocks(survey.blocks),
      responses,
      []
    )) as TSurveyElementSummarySignature[];

    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({
      type: TSurveyElementTypeEnum.Signature,
      signedCount: 1,
      skippedCount: 1,
      responseCount: 2,
    });
    expect(summary[0].signatures).toEqual([expect.objectContaining({ id: "r1", value: url })]);
  });
});
