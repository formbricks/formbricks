import {
  hiddenFieldId,
  measuredSinks,
  mockAirtableIntegration,
  mockGoogleSheetsIntegration,
  mockNotionIntegration,
  mockPipelineInput,
  mockSlackIntegration,
  mockSurvey,
  questionId1,
  resetHandleIntegrationsMocks,
  variableId,
} from "./__mocks__/handle-integrations-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { TIntegrationAirtable } from "@formbricks/types/integration/airtable";
import { TIntegrationNotion } from "@formbricks/types/integration/notion";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveyQuestionTypeEnum } from "@formbricks/types/surveys/types";
import { writeData as airtableWriteData } from "@/lib/airtable/service";
import { writeData as googleSheetWriteData } from "@/lib/googleSheet/service";
import { writeData as writeNotionData } from "@/lib/notion/service";
import { writeDataToSlack } from "@/lib/slack/service";
import { getFormattedDateTimeString } from "@/lib/utils/datetime";
import { loggableError } from "@/lib/utils/loggable-error";
import { handleIntegrations } from "./handle-integrations";

describe("handleIntegrations", () => {
  beforeEach(resetHandleIntegrationsMocks);

  afterEach(() => {
    vi.clearAllMocks();
    measuredSinks.length = 0;
  });

  test("should call correct handlers for each integration type", async () => {
    const integrations = [
      mockAirtableIntegration,
      mockGoogleSheetsIntegration,
      mockSlackIntegration,
      mockNotionIntegration,
    ];
    vi.mocked(airtableWriteData).mockResolvedValue(undefined);
    vi.mocked(googleSheetWriteData).mockResolvedValue(undefined);
    vi.mocked(writeDataToSlack).mockResolvedValue(undefined);
    vi.mocked(writeNotionData).mockResolvedValue(undefined);

    await handleIntegrations(integrations, mockPipelineInput, mockSurvey);

    expect(airtableWriteData).toHaveBeenCalledTimes(1);
    expect(googleSheetWriteData).toHaveBeenCalledTimes(1);
    expect(writeDataToSlack).toHaveBeenCalledTimes(1);
    expect(writeNotionData).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  // ENG-3765: a provider that hangs (until its own deadline) must not hold the other integrations.
  test("writes to the other integrations while one is still in flight", async () => {
    let releaseAirtable: (() => void) | undefined;
    vi.mocked(airtableWriteData).mockReturnValue(
      new Promise<void>((resolve) => {
        releaseAirtable = resolve;
      })
    );
    vi.mocked(googleSheetWriteData).mockResolvedValue(undefined);
    vi.mocked(writeDataToSlack).mockResolvedValue(undefined);
    vi.mocked(writeNotionData).mockResolvedValue(undefined);

    let settled = false;
    const run = handleIntegrations(
      [mockAirtableIntegration, mockGoogleSheetsIntegration, mockSlackIntegration, mockNotionIntegration],
      mockPipelineInput,
      mockSurvey
    ).then(() => {
      settled = true;
    });

    await vi.waitFor(() => {
      expect(googleSheetWriteData).toHaveBeenCalledTimes(1);
      expect(writeDataToSlack).toHaveBeenCalledTimes(1);
      expect(writeNotionData).toHaveBeenCalledTimes(1);
    });
    expect(settled).toBe(false);

    releaseAirtable?.();
    await run;
    expect(settled).toBe(true);
  });

  // A destination that rejects the write fails the integration without starving the survey's other destinations.
  test.each([
    ["airtable", () => mockAirtableIntegration, () => vi.mocked(airtableWriteData)],
    ["notion", () => mockNotionIntegration, () => vi.mocked(writeNotionData)],
    ["googleSheets", () => mockGoogleSheetsIntegration, () => vi.mocked(googleSheetWriteData)],
    ["slack", () => mockSlackIntegration, () => vi.mocked(writeDataToSlack)],
  ] as const)(
    "writes the other %s destinations after one rejects",
    async (_type, getIntegration, getWrite) => {
      const integration = getIntegration();
      const twoDestinations = {
        ...integration,
        config: { ...integration.config, data: [integration.config.data[0], integration.config.data[0]] },
      } as typeof integration;
      getWrite().mockRejectedValueOnce(new Error("rejected")).mockResolvedValueOnce(undefined);

      await handleIntegrations([twoDestinations], mockPipelineInput, mockSurvey);

      expect(getWrite()).toHaveBeenCalledTimes(2);
      expect(logger.error).toHaveBeenCalledTimes(1);
    }
  );

  // ENG-3765: an integration set up only for other surveys is not a delivery, so it is not measured either.
  test("skips an integration with no mapping for this survey", async () => {
    const otherSurveyOnly: TIntegrationAirtable = {
      ...mockAirtableIntegration,
      config: {
        ...mockAirtableIntegration.config,
        data: [{ ...mockAirtableIntegration.config.data[0], surveyId: "other-survey" }],
      },
    };

    await handleIntegrations([otherSurveyOnly], mockPipelineInput, mockSurvey);

    expect(airtableWriteData).not.toHaveBeenCalled();
    expect(measuredSinks).toEqual([]);
  });

  test("should log errors when integration handlers fail", async () => {
    const integrations = [mockAirtableIntegration, mockSlackIntegration];
    const airtableError = new Error("Airtable failed");
    const slackError = new Error("Slack failed");
    vi.mocked(airtableWriteData).mockRejectedValue(airtableError);
    vi.mocked(writeDataToSlack).mockRejectedValue(slackError);

    await handleIntegrations(integrations, mockPipelineInput, mockSurvey);

    expect(airtableWriteData).toHaveBeenCalledTimes(1);
    expect(writeDataToSlack).toHaveBeenCalledTimes(1);
    expect(loggableError).toHaveBeenCalledWith(airtableError);
    expect(logger.error).toHaveBeenCalledWith(
      { err: { errName: "Error", errStack: expect.any(String) } },
      "Error in airtable integration"
    );
    expect(loggableError).toHaveBeenCalledWith(slackError);
    expect(logger.error).toHaveBeenCalledWith(
      { err: { errName: "Error", errStack: expect.any(String) } },
      "Error in slack integration"
    );
  });

  test("should handle empty integrations array", async () => {
    await handleIntegrations([], mockPipelineInput, mockSurvey);
    expect(airtableWriteData).not.toHaveBeenCalled();
    expect(googleSheetWriteData).not.toHaveBeenCalled();
    expect(writeDataToSlack).not.toHaveBeenCalled();
    expect(writeNotionData).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  // Test individual handlers by calling the main function with a single integration
  describe("Airtable Integration", () => {
    test("should call airtableWriteData with correct parameters", async () => {
      vi.mocked(airtableWriteData).mockResolvedValue(undefined);
      await handleIntegrations([mockAirtableIntegration], mockPipelineInput, mockSurvey);

      expect(airtableWriteData).toHaveBeenCalledTimes(1);
      // Adjust expectations for metadata and recalled question
      const expectedMetadataString =
        "Source: web\nURL: http://example.com\nBrowser: Chrome\nOS: Mac OS\nDevice: Desktop\nCountry: USA\nAction: Action Name\nIP Address: 203.0.113.7";
      expect(airtableWriteData).toHaveBeenCalledWith(
        mockAirtableIntegration.config.key,
        mockAirtableIntegration.config.data[0],
        [
          "Answer 1",
          "Choice 1, Choice 2",
          "Hidden Value",
          expectedMetadataString,
          "Variable Value",
          "2024-01-01 12:00",
        ], // responses + hidden + meta + var + created
        ["Question 1 {{recall:q2}}", "Question 2", hiddenFieldId, "Metadata", "Variable 1", "Created At"], // elements (raw headline for Airtable) + hidden + meta + var + created
        ["Question 1 {{recall:q2}}", "Question 2", hiddenFieldId, "Metadata", "Variable 1", "Created At"] // legacy labels: plain-text headlines read the same
      );
    });

    test("should format Created At in the provided display time zone", async () => {
      vi.mocked(airtableWriteData).mockResolvedValue(undefined);
      await handleIntegrations([mockAirtableIntegration], mockPipelineInput, mockSurvey, "Asia/Manila");

      expect(getFormattedDateTimeString).toHaveBeenCalledWith(
        new Date("2024-01-01T12:00:00Z"),
        "Asia/Manila"
      );
    });

    test("should format Created At in UTC when no display time zone is provided", async () => {
      vi.mocked(airtableWriteData).mockResolvedValue(undefined);
      await handleIntegrations([mockAirtableIntegration], mockPipelineInput, mockSurvey);

      expect(getFormattedDateTimeString).toHaveBeenCalledWith(new Date("2024-01-01T12:00:00Z"), "UTC");
    });

    test("should not call airtableWriteData if surveyId does not match", async () => {
      const differentSurveyInput = { ...mockPipelineInput, surveyId: "otherSurvey" };
      await handleIntegrations([mockAirtableIntegration], differentSurveyInput, mockSurvey);

      expect(airtableWriteData).not.toHaveBeenCalled();
    });

    test("should return error result on failure", async () => {
      const error = new Error("Airtable API error");
      vi.mocked(airtableWriteData).mockRejectedValue(error);
      await handleIntegrations([mockAirtableIntegration], mockPipelineInput, mockSurvey);

      // Verify error was logged, remove checks on the return value
      expect(loggableError).toHaveBeenCalledWith(error);
      expect(logger.error).toHaveBeenCalledWith(
        { err: { errName: "Error", errStack: expect.any(String) } },
        "Error in airtable integration"
      );
    });
  });

  describe("Airtable Integration labels", () => {
    // ENG-3682: see the Google Sheets case below; Airtable gets the same pair of labels.
    test("passes the spaced label and the legacy glued label for a multi-paragraph headline", async () => {
      vi.mocked(airtableWriteData).mockResolvedValue(undefined);
      const survey = structuredClone(mockSurvey);
      survey.blocks[0].elements[0].headline = { default: "<ul><li>one</li><li>two</li></ul>" };
      const integration = structuredClone(mockAirtableIntegration);
      integration.config.data[0].elementIds = ["q1"];
      integration.config.data[0].includeMetadata = false;
      integration.config.data[0].includeVariables = false;
      integration.config.data[0].includeHiddenFields = false;
      integration.config.data[0].includeCreatedAt = false;

      await handleIntegrations([integration], mockPipelineInput, survey);

      const [, , , elements, legacyElements] = vi.mocked(airtableWriteData).mock.calls[0];
      expect(elements).toEqual(["one two"]);
      expect(legacyElements).toEqual(["onetwo"]);
    });
  });

  describe("Google Sheets Integration", () => {
    test("should call googleSheetWriteData with correct parameters", async () => {
      vi.mocked(googleSheetWriteData).mockResolvedValue(undefined);
      await handleIntegrations([mockGoogleSheetsIntegration], mockPipelineInput, mockSurvey);

      expect(googleSheetWriteData).toHaveBeenCalledTimes(1);
      // Check that createdAt is converted to Date object
      const expectedIntegrationData = structuredClone(mockGoogleSheetsIntegration);
      expectedIntegrationData.config.data[0].createdAt = new Date(
        mockGoogleSheetsIntegration.config.data[0].createdAt
      );
      expect(googleSheetWriteData).toHaveBeenCalledWith(
        expectedIntegrationData,
        mockGoogleSheetsIntegration.config.data[0].spreadsheetId,
        ["Answer 1"], // responses
        ["Question 1 {{recall:q2}}"], // elements (raw headline for Google Sheets)
        ["Question 1 {{recall:q2}}"] // legacy labels: a plain-text headline reads the same
      );
    });

    // ENG-3682: a multi-paragraph headline is labelled with a space between the paragraphs, and its
    // pre-fix glued label rides along so the writer can keep filling an existing column.
    test("passes the spaced label and the legacy glued label for a multi-paragraph headline", async () => {
      vi.mocked(googleSheetWriteData).mockResolvedValue(undefined);
      const survey = structuredClone(mockSurvey);
      survey.blocks[0].elements[0].headline = { default: "<p>First line</p><p>Second line</p>" };
      const integration = structuredClone(mockGoogleSheetsIntegration);
      integration.config.data[0].includeMetadata = true;

      await handleIntegrations([integration], mockPipelineInput, survey);

      const [, , , elements, legacyElements] = vi.mocked(googleSheetWriteData).mock.calls[0];
      expect(elements).toEqual(["First line Second line", "Metadata"]);
      expect(legacyElements).toEqual(["First lineSecond line", "Metadata"]);
    });

    // ENG-3682: a computed field named like a question's spaced label shares that name only on the
    // responses that carry its value. The question keeps its glued label on every response, so it does
    // not move into the computed field's column on a response without the value.
    test.each([
      ["with", { [variableId]: "Computed" }],
      ["without", {}],
    ])(
      "keeps the glued label when a computed field takes the spaced one, %s its value",
      async (_, values) => {
        vi.mocked(googleSheetWriteData).mockResolvedValue(undefined);
        const survey = structuredClone(mockSurvey);
        survey.blocks[0].elements[0].headline = { default: "<p>First</p><p>Second</p>" };
        survey.embeddedFields = embeddedFieldsFromLegacyInput({
          variables: [{ id: variableId, name: "First Second", type: "text", value: "" }],
          hiddenFields: { enabled: true, fieldIds: [hiddenFieldId] },
        });
        const integration = structuredClone(mockGoogleSheetsIntegration);
        integration.config.data[0].includeVariables = true;
        const input = structuredClone(mockPipelineInput);
        input.response.variables = values;

        await handleIntegrations([integration], input, survey);

        const [, , , elements, legacyElements] = vi.mocked(googleSheetWriteData).mock.calls[0];
        expect(elements[0]).toBe("FirstSecond");
        expect(legacyElements?.[0]).toBe("FirstSecond");
      }
    );

    test("writes a Signature answer as one absolute URL", async () => {
      vi.mocked(googleSheetWriteData).mockResolvedValue(undefined);
      const signatureSurvey = {
        ...mockSurvey,
        blocks: [
          {
            id: "block2",
            name: "Block 2",
            elements: [
              {
                id: "sig1",
                type: TSurveyElementTypeEnum.Signature,
                headline: { default: "Sign here" },
                required: false,
                allowTypedSignature: true,
              },
            ],
          },
        ],
      } as unknown as TSurvey;
      const integration = structuredClone(mockGoogleSheetsIntegration);
      integration.config.data[0].elementIds = ["sig1"];
      const input = structuredClone(mockPipelineInput);
      const relativeUrl = "/storage/env1/private/surveys/survey1/elements/sig1/signature--fid--abc.png";
      (input.response.data as Record<string, unknown>).sig1 = relativeUrl;

      await handleIntegrations([integration], input, signatureSurvey);

      const [, , responses] = vi.mocked(googleSheetWriteData).mock.calls[0];
      expect(responses).toHaveLength(1);
      expect(responses[0]).toMatch(
        /^https?:\/\/.+\/storage\/env1\/private\/surveys\/survey1\/elements\/sig1\//
      );
      expect(responses[0]).toContain(relativeUrl);
    });

    // ENG-4050: an unanswered first CTA still owns column A as an empty cell, so every later answer
    // stays under its own header instead of shifting left.
    test("maps an unanswered first CTA to an empty first cell, keeping later columns aligned", async () => {
      vi.mocked(googleSheetWriteData).mockResolvedValue(undefined);
      const ctaFirstSurvey = {
        ...mockSurvey,
        blocks: [
          {
            id: "block0",
            name: "Block 0",
            elements: [
              {
                id: "cta1",
                type: TSurveyElementTypeEnum.CTA,
                headline: { default: "Welcome" },
                required: false,
                buttonExternal: false,
              },
            ],
          },
          ...mockSurvey.blocks,
        ],
      } as unknown as TSurvey;
      const integration = structuredClone(mockGoogleSheetsIntegration);
      integration.config.data[0].elementIds = ["cta1", questionId1];

      await handleIntegrations([integration], mockPipelineInput, ctaFirstSurvey);
      await handleIntegrations([integration], mockPipelineInput, ctaFirstSurvey);

      expect(googleSheetWriteData).toHaveBeenCalledTimes(2);
      for (const [, , responses, elements] of vi.mocked(googleSheetWriteData).mock.calls) {
        expect(elements).toEqual(["Welcome", "Question 1 {{recall:q2}}"]);
        expect(responses).toEqual(["", "Answer 1"]);
      }
    });

    test("should not call googleSheetWriteData if surveyId does not match", async () => {
      const differentSurveyInput = { ...mockPipelineInput, surveyId: "otherSurvey" };
      await handleIntegrations([mockGoogleSheetsIntegration], differentSurveyInput, mockSurvey);

      expect(googleSheetWriteData).not.toHaveBeenCalled();
    });

    test("should return error result on failure", async () => {
      const error = new Error("Google Sheets API error");
      vi.mocked(googleSheetWriteData).mockRejectedValue(error);
      await handleIntegrations([mockGoogleSheetsIntegration], mockPipelineInput, mockSurvey);

      // Verify error was logged, remove checks on the return value
      expect(loggableError).toHaveBeenCalledWith(error);
      expect(logger.error).toHaveBeenCalledWith(
        { err: { errName: "Error", errStack: expect.any(String) } },
        "Error in google sheets integration"
      );
    });
  });

  describe("Slack Integration", () => {
    test("should not call writeDataToSlack if surveyId does not match", async () => {
      const differentSurveyInput = { ...mockPipelineInput, surveyId: "otherSurvey" };
      await handleIntegrations([mockSlackIntegration], differentSurveyInput, mockSurvey);

      expect(writeDataToSlack).not.toHaveBeenCalled();
    });

    test("should return error result on failure", async () => {
      const error = new Error("Slack API error");
      vi.mocked(writeDataToSlack).mockRejectedValue(error);
      await handleIntegrations([mockSlackIntegration], mockPipelineInput, mockSurvey);

      // Verify error was logged, remove checks on the return value
      expect(loggableError).toHaveBeenCalledWith(error);
      expect(logger.error).toHaveBeenCalledWith(
        { err: { errName: "Error", errStack: expect.any(String) } },
        "Error in slack integration"
      );
    });
  });
});

describe("form fields (one property or column per field)", () => {
  const formSurvey = {
    ...mockSurvey,
    blocks: [
      {
        id: "block1",
        name: "Block 1",
        elements: [
          {
            id: "form",
            type: TSurveyElementTypeEnum.FormFields,
            code: "q5",
            headline: { default: "About you" },
            required: false,
            fields: [
              {
                id: "company",
                code: "q5_1",
                label: { default: "Company" },
                required: true,
                inputType: "text",
              },
              {
                id: "seats",
                code: "q5_2",
                label: { default: "Seats" },
                required: false,
                inputType: "number",
              },
            ],
          },
        ],
      },
    ],
  } as unknown as TSurvey;
  const input = {
    ...mockPipelineInput,
    response: { ...mockPipelineInput.response, data: { form: { company: "Acme" } } },
  } as typeof mockPipelineInput;
  const pickForm = <T extends { config: { data: object[] } }>(integration: T): T => ({
    ...integration,
    config: {
      ...integration.config,
      data: [
        {
          ...integration.config.data[0],
          elementIds: ["form"],
          includeHiddenFields: false,
          includeMetadata: false,
          includeCreatedAt: false,
          includeVariables: false,
        },
      ],
    },
  });

  beforeEach(resetHandleIntegrationsMocks);

  test("Sheets and Airtable get every field under its field code", async () => {
    await handleIntegrations(
      [pickForm(mockGoogleSheetsIntegration), pickForm(mockAirtableIntegration)],
      input,
      formSurvey
    );

    for (const write of [googleSheetWriteData, airtableWriteData]) {
      expect(write).toHaveBeenCalledTimes(1);
      const args = JSON.stringify(vi.mocked(write).mock.calls[0]);
      expect(args).toContain('["Acme",""]');
      expect(args).toContain('["q5_1","q5_2"]');
    }
  });

  test("Slack gets the form as one entry, its filled fields by their labels", async () => {
    await handleIntegrations([pickForm(mockSlackIntegration)], input, formSurvey);

    const [, , responses, elements] = vi.mocked(writeDataToSlack).mock.calls[0];
    expect(responses).toEqual(["Company: Acme"]);
    expect(elements).toEqual(["About you"]);
  });

  const mapToNotion = async (survey: TSurvey, response: object, elementId: string, type: string) => {
    const [data] = mockNotionIntegration.config.data;
    const mapping = [
      {
        element: { id: elementId, name: "Mapped", type: TSurveyQuestionTypeEnum.OpenText },
        column: { id: "c1", name: "Mapped", type },
      },
    ];
    const integration = {
      ...mockNotionIntegration,
      config: { ...mockNotionIntegration.config, data: [{ ...data, mapping }] },
    } as TIntegrationNotion;
    await handleIntegrations(
      [integration],
      { ...input, response: { ...input.response, ...response } },
      survey
    );
    return JSON.stringify(vi.mocked(writeNotionData).mock.calls[0]);
  };

  test("Notion writes the field a property is mapped to", async () => {
    expect(await mapToNotion(formSurvey, {}, "form.company", "rich_text")).toContain('"content":"Acme"');
  });

  test.each([
    ["0", '"number":0'],
    ["12", '"number":12'],
    [undefined, '"number":null'],
  ])("Notion gets a number field holding %s as %s", async (seats, written) => {
    const data = { form: { company: "Acme", ...(seats !== undefined && { seats }) } };
    expect(await mapToNotion(formSurvey, { data }, "form.seats", "number")).toContain(written);
  });

  test("a form whose id is `person` leaves the contact attributes to Notion", async () => {
    const personForm = structuredClone(formSurvey);
    personForm.blocks[0].elements[0].id = "person";
    const response = { data: { person: { company: "Acme" } }, contactAttributes: { plan: "pro" } };
    expect(await mapToNotion(personForm, response, "person.plan", "rich_text")).toContain('"content":"pro"');
  });
});
