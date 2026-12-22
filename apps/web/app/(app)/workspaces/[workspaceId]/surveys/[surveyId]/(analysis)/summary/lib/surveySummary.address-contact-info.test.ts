import { type TSummaryResponse, asSummaryOf, malformedResponses } from "./__mocks__/surveySummary-setup";
import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveySummary } from "@formbricks/types/surveys/types";
import { getElementsFromBlocks } from "@/lib/survey/utils";
import { getElementSummary } from "./surveySummary";

describe("Address and ContactInfo question types", () => {
  test("getQuestionSummary correctly processes Address question with valid responses", async () => {
    const question = {
      id: "address-q1",
      type: TSurveyElementTypeEnum.Address,
      headline: { default: "What's your address?" },
      required: true,
      fields: ["line1", "line2", "city", "state", "zip", "country"],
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
          "address-q1": [
            { type: "line1", value: "123 Main St" },
            { type: "city", value: "San Francisco" },
            { type: "state", value: "CA" },
          ],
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
          "address-q1": [
            { type: "line1", value: "456 Oak Ave" },
            { type: "city", value: "Seattle" },
            { type: "state", value: "WA" },
          ],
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
      { elementId: "address-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Address);
    expect(entry.responseCount).toBe(2);
    expect(entry.samples).toHaveLength(2);
    expect(entry.samples[0].value).toEqual(responses[0].data["address-q1"]);
    expect(entry.samples[1].value).toEqual(responses[1].data["address-q1"]);
  });

  test("getQuestionSummary correctly processes ContactInfo question with valid responses", async () => {
    const question = {
      id: "contact-q1",
      type: TSurveyElementTypeEnum.ContactInfo,
      headline: { default: "Your contact information" },
      required: true,
      fields: ["firstName", "lastName", "email", "phone"],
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
          "contact-q1": [
            { type: "firstName", value: "John" },
            { type: "lastName", value: "Doe" },
            { type: "email", value: "john@example.com" },
          ],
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
          "contact-q1": [
            { type: "firstName", value: "Jane" },
            { type: "lastName", value: "Smith" },
            { type: "email", value: "jane@example.com" },
          ],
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
      { elementId: "contact-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.ContactInfo);
    expect(entry.responseCount).toBe(2);
    expect(entry.samples).toHaveLength(2);
    expect(entry.samples[0].value).toEqual(responses[0].data["contact-q1"]);
    expect(entry.samples[1].value).toEqual(responses[1].data["contact-q1"]);
  });

  test("a form counts the responses with at least one filled field", async () => {
    const survey = {
      id: "survey-1",
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "form",
              type: TSurveyElementTypeEnum.FormFields,
              headline: { default: "About you" },
              required: false,
              fields: [{ id: "company", label: { default: "Company" }, required: false, inputType: "text" }],
            },
          ],
        },
      ],
      questions: [],
      languages: [],
      welcomeCard: { enabled: false },
    } as unknown as TSurvey;
    const responses = malformedResponses(
      [{ company: "Acme" }, { company: "" }, {}, "text", undefined].map((form, index) => ({
        id: `response-${String(index)}`,
        data: { form },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      }))
    );

    const [summary] = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, []);

    const entry = asSummaryOf(summary, TSurveyElementTypeEnum.FormFields);
    expect(entry.responseCount).toBe(1);
    expect(entry.samples.map(({ value }) => value)).toEqual([{ company: "Acme" }]);
  });

  test("getQuestionSummary handles empty array answers for Address type", async () => {
    const question = {
      id: "address-q1",
      type: TSurveyElementTypeEnum.Address,
      headline: { default: "What's your address?" },
      required: false,
      fields: ["line1", "line2", "city", "state", "zip", "country"],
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
        data: { "address-q1": [] }, // Empty array
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "address-q1", impressions: 1, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Address);
    expect(entry.responseCount).toBe(0); // Should be 0 as empty array doesn't count as response
    expect(entry.samples).toHaveLength(0);
  });

  test("getQuestionSummary handles non-array answers for ContactInfo type", async () => {
    const question = {
      id: "contact-q1",
      type: TSurveyElementTypeEnum.ContactInfo,
      headline: { default: "Your contact information" },
      required: true,
      fields: ["firstName", "lastName", "email", "phone"],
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
        data: { "contact-q1": "Not an array" }, // String instead of array
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-2",
        data: { "contact-q1": { name: "John" } }, // Object instead of array
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
      {
        id: "response-3",
        data: {}, // No data for this question
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ];

    const dropOff = [
      { elementId: "contact-q1", impressions: 3, dropOffCount: 3, dropOffPercentage: 100 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.ContactInfo);
    expect(entry.responseCount).toBe(0); // Should be 0 as no valid responses
    expect(entry.samples).toHaveLength(0);
  });

  test("getQuestionSummary handles mix of valid and invalid responses for Address type", async () => {
    const question = {
      id: "address-q1",
      type: TSurveyElementTypeEnum.Address,
      headline: { default: "What's your address?" },
      required: true,
      fields: ["line1", "line2", "city", "state", "zip", "country"],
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

    // One valid response, one invalid
    const responses = malformedResponses([
      {
        id: "response-1",
        data: {
          "address-q1": [
            { type: "line1", value: "123 Main St" },
            { type: "city", value: "San Francisco" },
          ],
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
        data: { "address-q1": "Invalid format" },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      },
    ]);

    const dropOff = [
      { elementId: "address-q1", impressions: 2, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.Address);
    expect(entry.responseCount).toBe(1); // Should be 1 as only one valid response
    expect(entry.samples).toHaveLength(1);
    expect(entry.samples[0].value).toEqual(responses[0].data["address-q1"]);
  });

  test("getQuestionSummary applies VALUES_LIMIT correctly for ContactInfo type", async () => {
    const question = {
      id: "contact-q1",
      type: TSurveyElementTypeEnum.ContactInfo,
      headline: { default: "Your contact information" },
      required: true,
      fields: ["firstName", "lastName", "email"],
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
    const responses = malformedResponses(
      Array.from({ length: 100 }, (_, i) => ({
        id: `response-${i}`,
        data: {
          "contact-q1": [
            { type: "firstName", value: `First${i}` },
            { type: "lastName", value: `Last${i}` },
            { type: "email", value: `user${i}@example.com` },
          ],
        },
        updatedAt: new Date(),
        contact: null,
        contactAttributes: {},
        language: null,
        ttc: {},
        finished: true,
      }))
    );

    const dropOff = [
      { elementId: "contact-q1", impressions: 100, dropOffCount: 0, dropOffPercentage: 0 },
    ] as unknown as TSurveySummary["dropOff"];

    const summary = await getElementSummary(survey, getElementsFromBlocks(survey.blocks), responses, dropOff);

    expect(summary).toHaveLength(1);
    const entry = asSummaryOf(summary[0], TSurveyElementTypeEnum.ContactInfo);
    expect(entry.responseCount).toBe(100); // All responses are valid
    expect(entry.samples).toHaveLength(50); // Limited to VALUES_LIMIT (50)
  });
});
