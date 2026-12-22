import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import {
  TIntegrationAirtable,
  TIntegrationAirtableConfig,
  TIntegrationAirtableConfigData,
  TIntegrationAirtableCredential,
} from "@formbricks/types/integration/airtable";
import {
  TIntegrationGoogleSheets,
  TIntegrationGoogleSheetsConfig,
  TIntegrationGoogleSheetsConfigData,
  TIntegrationGoogleSheetsCredential,
} from "@formbricks/types/integration/google-sheet";
import {
  TIntegrationNotion,
  TIntegrationNotionConfigData,
  TIntegrationNotionCredential,
} from "@formbricks/types/integration/notion";
import {
  TIntegrationSlack,
  TIntegrationSlackConfigData,
  TIntegrationSlackCredential,
} from "@formbricks/types/integration/slack";
import { TResponse, TResponseMeta } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveyQuestionTypeEnum } from "@formbricks/types/surveys/types";
import { writeData as airtableWriteData } from "@/lib/airtable/service";
import { writeData as googleSheetWriteData } from "@/lib/googleSheet/service";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { writeData as writeNotionData } from "@/lib/notion/service";
import { processResponseData } from "@/lib/responses";
import { writeDataToSlack } from "@/lib/slack/service";
import { getFormattedDateTimeString } from "@/lib/utils/datetime";
import { loggableError } from "@/lib/utils/loggable-error";
import { parseRecallInfo } from "@/lib/utils/recall";
import { truncateText } from "@/lib/utils/strings";
import { handleIntegrations } from "./handle-integrations";

// Mock dependencies
// The sinks handleIntegrations measured, in order.
const measuredSinks = vi.hoisted(() => [] as string[]);
vi.mock(import("./sink-metrics"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    measurePipelineSink: (sink, run, outcomeOf) => {
      measuredSinks.push(sink);
      return actual.measurePipelineSink(sink, run, outcomeOf);
    },
  };
});
vi.mock("@/lib/airtable/service");
vi.mock("@/lib/googleSheet/service");
vi.mock("@/lib/i18n/utils");
vi.mock("@/lib/notion/service");
vi.mock("@/lib/responses");
vi.mock("@/lib/slack/service");
vi.mock("@/lib/utils/datetime");
vi.mock("@/lib/utils/recall");
vi.mock("@/lib/utils/strings");
vi.mock("@formbricks/logger");
// Spied so a test can still see the raw error (and its cause) that the safe log line was built from.
vi.mock(import("@/lib/utils/loggable-error"), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, loggableError: vi.fn(actual.loggableError) };
});

// Mock data
const surveyId = "survey1";
const questionId1 = "q1";
const questionId2 = "q2";
const questionId3 = "q3_picture";
const hiddenFieldId = "hidden1";
const variableId = "var1";
type TIntegrationPipelineInput = Parameters<typeof handleIntegrations>[1];

const mockPipelineInput = {
  workspaceId: "env1",
  surveyId: surveyId,
  response: {
    id: "response1",
    createdAt: new Date("2024-01-01T12:00:00Z"),
    updatedAt: new Date("2024-01-01T12:00:00Z"),
    finished: true,
    surveyId: surveyId,
    data: {
      [questionId1]: "Answer 1",
      [questionId2]: ["Choice 1", "Choice 2"],
      [questionId3]: ["picChoice1"],
      [hiddenFieldId]: "Hidden Value",
    },
    meta: {
      url: "http://example.com",
      source: "web",
      userAgent: {
        browser: "Chrome",
        os: "Mac OS",
        device: "Desktop",
      },
      country: "USA",
      action: "Action Name",
      ipAddress: "203.0.113.7",
    } as TResponseMeta,
    contactAttributes: { plan: "pro", email: "person@example.com" },
    personAttributes: {},
    singleUseId: null,
    personId: "person1",
    tags: [],
    variables: {
      [variableId]: "Variable Value",
    },
    ttc: {},
  } as unknown as TResponse,
} as Parameters<typeof handleIntegrations>[1];

const mockSurvey = {
  id: surveyId,
  name: "Test Survey",
  blocks: [
    {
      id: "block1",
      name: "Block 1",
      elements: [
        {
          id: questionId1,
          type: TSurveyElementTypeEnum.OpenText,
          headline: { default: "Question 1 {{recall:q2}}" },
          required: true,
          inputType: "text",
          charLimit: 1000,
          subheader: { default: "" },
          placeholder: { default: "" },
        },
        {
          id: questionId2,
          type: TSurveyElementTypeEnum.MultipleChoiceMulti,
          headline: { default: "Question 2" },
          required: true,
          choices: [
            { id: "choice1", label: { default: "Choice 1" } },
            { id: "choice2", label: { default: "Choice 2" } },
          ],
          shuffleOption: "none",
          subheader: { default: "" },
        },
        {
          id: questionId3,
          type: TSurveyElementTypeEnum.PictureSelection,
          headline: { default: "Question 3" },
          required: true,
          choices: [
            { id: "picChoice1", imageUrl: "http://image.com/1" },
            { id: "picChoice2", imageUrl: "http://image.com/2" },
          ],
          allowMultiple: false,
          subheader: { default: "" },
        },
      ],
    },
  ],
  hiddenFields: {
    enabled: true,
    fieldIds: [hiddenFieldId],
  },
  variables: [{ id: variableId, name: "Variable 1" } as unknown as TSurvey["variables"][0]],
  // The rows are what the accessors read since ENG-2412; a real survey read carries both.
  embeddedFields: embeddedFieldsFromLegacyInput({
    variables: [{ id: variableId, name: "Variable 1", type: "text", value: "" }],
    hiddenFields: { enabled: true, fieldIds: [hiddenFieldId] },
  }),
  autoClose: null,
  triggers: [],
  status: "inProgress",
  type: "app",
  languages: [],
  styling: {},
  segment: null,
  recontactDays: null,
  autoComplete: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  displayOption: "displayOnce",
  displayPercentage: null,
  workspaceId: "env1",
  singleUse: null,
  surveyClosedMessage: null,
  pin: null,
} as unknown as TSurvey;

const mockAirtableIntegration: TIntegrationAirtable = {
  id: "int_airtable",
  type: "airtable",
  workspaceId: "env1",
  config: {
    key: { access_token: "airtable_key" } as TIntegrationAirtableCredential,
    data: [
      {
        surveyId: surveyId,
        elementIds: [questionId1, questionId2],
        baseId: "base1",
        tableId: "table1",
        createdAt: new Date(),
        includeHiddenFields: true,
        includeMetadata: true,
        includeCreatedAt: true,
        includeVariables: true,
      } as TIntegrationAirtableConfigData,
    ],
  } as TIntegrationAirtableConfig,
};

const mockGoogleSheetsIntegration: TIntegrationGoogleSheets = {
  id: "int_gsheets",
  type: "googleSheets",
  workspaceId: "env1",
  config: {
    key: { refresh_token: "gsheet_key" } as TIntegrationGoogleSheetsCredential,
    data: [
      {
        surveyId: surveyId,
        spreadsheetId: "sheet1",
        spreadsheetName: "Sheet Name",
        elementIds: [questionId1],
        elements: "What is Q1?",
        createdAt: new Date("2024-01-01T00:00:00.000Z"),
        includeHiddenFields: false,
        includeMetadata: false,
        includeCreatedAt: false,
        includeVariables: false,
      } as TIntegrationGoogleSheetsConfigData,
    ],
  } as TIntegrationGoogleSheetsConfig,
};

const mockSlackIntegration: TIntegrationSlack = {
  id: "int_slack",
  type: "slack",
  workspaceId: "env1",
  config: {
    key: { access_token: "slack_key", app_id: "A1" } as TIntegrationSlackCredential,
    data: [
      {
        surveyId: surveyId,
        channelId: "channel1",
        channelName: "Channel 1",
        elementIds: [questionId1, questionId2, questionId3],
        elements: "Q1, Q2, Q3",
        createdAt: new Date(),
        includeHiddenFields: true,
        includeMetadata: true,
        includeCreatedAt: true,
        includeVariables: true,
      } as TIntegrationSlackConfigData,
    ],
  },
};

const mockNotionIntegration: TIntegrationNotion = {
  id: "int_notion",
  type: "notion",
  workspaceId: "env1",
  config: {
    key: {
      access_token: "notion_key",
      workspace_name: "ws",
      workspace_icon: "",
      workspace_id: "w1",
    } as TIntegrationNotionCredential,
    data: [
      {
        surveyId: surveyId,
        databaseId: "db1",
        databaseName: "DB 1",
        mapping: [
          {
            element: { id: questionId1, name: "Question 1", type: TSurveyQuestionTypeEnum.OpenText },
            column: { id: "col1", name: "Column 1", type: "rich_text" },
          },
          {
            element: { id: questionId3, name: "Question 3", type: TSurveyQuestionTypeEnum.PictureSelection },
            column: { id: "col3", name: "Column 3", type: "url" },
          },
          {
            element: { id: "metadata", name: "Metadata", type: "metadata" },
            column: { id: "col_meta", name: "Metadata Col", type: "rich_text" },
          },
          {
            element: { id: "createdAt", name: "Created At", type: "createdAt" },
            column: { id: "col_created", name: "Created Col", type: "date" },
          },
        ],
        createdAt: new Date(),
      } as TIntegrationNotionConfigData,
    ],
  },
};

describe("handleIntegrations", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // Refine mock to explicitly handle string inputs
    vi.mocked(processResponseData).mockImplementation((data) => {
      if (typeof data === "string") {
        return data; // Directly return string inputs
      }
      // Handle arrays and null/undefined as before
      if (Array.isArray(data)) return data.join(", ");
      return typeof data === "number" ? data.toString() : "";
    });
    vi.mocked(getLocalizedValue).mockImplementation((value, _) => value?.default || "");
    vi.mocked(parseRecallInfo).mockImplementation((text, _, __) => text || "");
    vi.mocked(getFormattedDateTimeString).mockReturnValue("2024-01-01 12:00");
    vi.mocked(truncateText).mockImplementation((text, limit) => text.slice(0, limit));
  });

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

  describe("Notion Integration", () => {
    test("should not call writeNotionData if surveyId does not match", async () => {
      const differentSurveyInput = { ...mockPipelineInput, surveyId: "otherSurvey" };
      await handleIntegrations([mockNotionIntegration], differentSurveyInput, mockSurvey);

      expect(writeNotionData).not.toHaveBeenCalled();
    });

    test("maps picture selection URLs without mutating the shared response payload", async () => {
      vi.mocked(writeNotionData).mockResolvedValue(undefined);
      const pipelineInput = structuredClone<TIntegrationPipelineInput>(mockPipelineInput);

      await handleIntegrations([mockNotionIntegration], pipelineInput, mockSurvey);

      expect(writeNotionData).toHaveBeenCalledWith(
        "db1",
        expect.objectContaining({
          "Column 3": {
            url: "http://image.com/1",
          },
        }),
        mockNotionIntegration.config
      );
      expect(pipelineInput.response.data[questionId3]).toEqual(["picChoice1"]);
    });

    test("writes a Signature answer to a Notion url column as one absolute URL", async () => {
      vi.mocked(writeNotionData).mockResolvedValue(undefined);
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
      const pipelineInput = structuredClone<TIntegrationPipelineInput>(mockPipelineInput);
      const relativeUrl = "/storage/env1/private/surveys/survey1/elements/sig1/signature--fid--abc.png";
      (pipelineInput.response.data as Record<string, unknown>).sig1 = relativeUrl;
      const notionIntegration = structuredClone(mockNotionIntegration);
      notionIntegration.config.data[0].mapping = [
        {
          element: { id: "sig1", name: "Sign here", type: TSurveyElementTypeEnum.Signature },
          column: { id: "col_sig", name: "Signature", type: "url" },
        },
      ] as TIntegrationNotionConfigData["mapping"];

      await handleIntegrations([notionIntegration], pipelineInput, signatureSurvey);

      const properties = vi.mocked(writeNotionData).mock.calls[0][1] as Record<string, { url: string }>;
      expect(properties.Signature.url).toMatch(/^https?:\/\/.+\/storage\/env1\/private\//);
      expect(properties.Signature.url).toContain(relativeUrl);
      expect(pipelineInput.response.data.sig1).toBe(relativeUrl);
    });

    test("coerces non-string Notion text values and avoids invalid multi-url payloads", async () => {
      vi.mocked(writeNotionData).mockResolvedValue(undefined);
      const pipelineInput = structuredClone<TIntegrationPipelineInput>(mockPipelineInput);
      const pipelineResponseData = pipelineInput.response.data as Record<string, unknown>;
      pipelineResponseData[questionId1] = 42;
      pipelineResponseData.objectField = { foo: "bar" };
      pipelineResponseData.manyUrls = ["https://example.com/a", "https://example.com/b"];

      const notionIntegration = structuredClone(mockNotionIntegration);
      notionIntegration.config.data[0].mapping = [
        {
          element: { id: questionId1, name: "Question 1", type: TSurveyQuestionTypeEnum.OpenText },
          column: { id: "col_title", name: "Title", type: "title" },
        },
        {
          element: { id: "objectField", name: "Object Field", type: TSurveyQuestionTypeEnum.OpenText },
          column: { id: "col_rich", name: "Rich", type: "rich_text" },
        },
        {
          element: { id: "manyUrls", name: "Many Urls", type: TSurveyQuestionTypeEnum.OpenText },
          column: { id: "col_url", name: "Url", type: "url" },
        },
      ] as TIntegrationNotionConfigData["mapping"];

      await handleIntegrations([notionIntegration], pipelineInput, mockSurvey);

      expect(writeNotionData).toHaveBeenCalledWith(
        "db1",
        expect.objectContaining({
          Rich: {
            rich_text: [
              {
                text: {
                  content: JSON.stringify({ foo: "bar" }),
                },
              },
            ],
          },
          Title: {
            title: [
              {
                text: {
                  content: "42",
                },
              },
            ],
          },
          Url: {
            url: null,
          },
        }),
        notionIntegration.config
      );
    });

    test("sanitizes mixed Notion multi-select values and preserves numeric precision", async () => {
      vi.mocked(writeNotionData).mockResolvedValue(undefined);
      const pipelineInput = structuredClone<TIntegrationPipelineInput>(mockPipelineInput);
      const pipelineResponseData = pipelineInput.response.data as Record<string, unknown>;
      pipelineResponseData[questionId2] = ["Choice 1", { name: "Choice, 3" }, 42] as unknown;
      pipelineResponseData.numericField = 3.5;

      const notionIntegration = structuredClone(mockNotionIntegration);
      notionIntegration.config.data[0].mapping = [
        {
          element: { id: questionId2, name: "Question 2", type: TSurveyQuestionTypeEnum.MultipleChoiceMulti },
          column: { id: "col_multi", name: "Multi", type: "multi_select" },
        },
        {
          element: { id: "numericField", name: "Numeric Field", type: TSurveyQuestionTypeEnum.OpenText },
          column: { id: "col_number", name: "Number", type: "number" },
        },
      ] as TIntegrationNotionConfigData["mapping"];

      await handleIntegrations([notionIntegration], pipelineInput, mockSurvey);

      expect(writeNotionData).toHaveBeenCalledWith(
        "db1",
        expect.objectContaining({
          Multi: {
            multi_select: [{ name: "Choice 1" }, { name: "Choice 3" }],
          },
          Number: {
            number: 3.5,
          },
        }),
        notionIntegration.config
      );
    });

    test("keeps the cause when a Notion value cannot be built", async () => {
      const pipelineInput = structuredClone<TIntegrationPipelineInput>(mockPipelineInput);
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      (pipelineInput.response.data as Record<string, unknown>).circularField = circular;

      const notionIntegration = structuredClone(mockNotionIntegration);
      notionIntegration.config.data[0].mapping = [
        {
          element: { id: "circularField", name: "Circular", type: TSurveyQuestionTypeEnum.OpenText },
          column: { id: "col_rich", name: "Rich", type: "rich_text" },
        },
      ] as TIntegrationNotionConfigData["mapping"];

      await handleIntegrations([notionIntegration], pipelineInput, mockSurvey);

      expect(logger.error).toHaveBeenCalledWith(expect.anything(), "Error in notion integration");
      const logged = vi.mocked(loggableError).mock.calls[0]?.[0];
      expect(logged).toBeInstanceOf(Error);
      expect((logged as Error).message).toBe("Payload build failed!");
      expect((logged as Error).cause).toBeInstanceOf(TypeError);
      expect(writeNotionData).not.toHaveBeenCalled();
    });

    test("should return error result on failure", async () => {
      const error = new Error("Notion API error");
      vi.mocked(writeNotionData).mockRejectedValue(error);
      await handleIntegrations([mockNotionIntegration], mockPipelineInput, mockSurvey);

      // Verify error was logged, remove checks on the return value
      expect(loggableError).toHaveBeenCalledWith(error);
      expect(logger.error).toHaveBeenCalledWith(
        { err: { errName: "Error", errStack: expect.any(String) } },
        "Error in notion integration"
      );
    });
  });

  describe("Person attributes (includeContactAttributes)", () => {
    test("Airtable: appends person.* columns when includeContactAttributes is true", async () => {
      vi.mocked(airtableWriteData).mockResolvedValue(undefined);
      const integration: TIntegrationAirtable = structuredClone(mockAirtableIntegration);
      integration.config.data[0].includeContactAttributes = true;
      // Drop hidden/meta/var/created toggles to keep the assertion focused.
      integration.config.data[0].includeHiddenFields = false;
      integration.config.data[0].includeMetadata = false;
      integration.config.data[0].includeVariables = false;
      integration.config.data[0].includeCreatedAt = false;

      await handleIntegrations([integration], mockPipelineInput, mockSurvey);

      const [, , responses, elements] = vi.mocked(airtableWriteData).mock.calls[0];
      expect(elements).toContain("person.plan");
      expect(elements).toContain("person.email");
      expect(responses[elements.indexOf("person.plan")]).toBe("pro");
      expect(responses[elements.indexOf("person.email")]).toBe("person@example.com");
    });

    test("Google Sheets: omits person.* columns when toggle is off (default)", async () => {
      vi.mocked(googleSheetWriteData).mockResolvedValue(undefined);
      // mockGoogleSheetsIntegration has includeContactAttributes unset → off.
      await handleIntegrations([mockGoogleSheetsIntegration], mockPipelineInput, mockSurvey);

      const [, , , elements] = vi.mocked(googleSheetWriteData).mock.calls[0];
      expect(elements.every((e) => !e.startsWith("person."))).toBe(true);
    });

    test("Slack: appends person.* columns when toggle is on", async () => {
      vi.mocked(writeDataToSlack).mockResolvedValue(undefined);
      const integration: TIntegrationSlack = structuredClone(mockSlackIntegration);
      integration.config.data[0].includeContactAttributes = true;

      await handleIntegrations([integration], mockPipelineInput, mockSurvey);

      const [, , responses, elements] = vi.mocked(writeDataToSlack).mock.calls[0];
      expect(elements).toContain("person.plan");
      expect(elements).toContain("person.email");
      expect(responses[elements.indexOf("person.plan")]).toBe("pro");
    });

    test("Notion: maps person.<key> mapping entries to the matching contact attribute", async () => {
      vi.mocked(writeNotionData).mockResolvedValue(undefined);
      const integration: TIntegrationNotion = structuredClone(mockNotionIntegration);
      integration.config.data[0].mapping.push({
        element: { id: "person.plan", name: "Person: Plan", type: TSurveyElementTypeEnum.OpenText },
        column: { id: "col_plan", name: "Plan Col", type: "rich_text" },
      });

      await handleIntegrations([integration], mockPipelineInput, mockSurvey);

      const [, properties] = vi.mocked(writeNotionData).mock.calls[0] as unknown as [
        string,
        Record<string, Record<string, unknown>>,
      ];
      expect(properties["Plan Col"]).toBeDefined();
      expect(properties["Plan Col"].rich_text).not.toBeNull();
    });

    test("emits no person.* columns when contactAttributes is null even if toggle is on", async () => {
      vi.mocked(airtableWriteData).mockResolvedValue(undefined);
      const integration: TIntegrationAirtable = structuredClone(mockAirtableIntegration);
      integration.config.data[0].includeContactAttributes = true;
      const input = structuredClone(mockPipelineInput);
      (input.response as unknown as { contactAttributes: null }).contactAttributes = null;

      await handleIntegrations([integration], input, mockSurvey);

      const [, , , elements] = vi.mocked(airtableWriteData).mock.calls[0];
      expect(elements.every((e) => !e.startsWith("person."))).toBe(true);
    });

    test("Notion person.<key> renders null when response has no contactAttributes", async () => {
      vi.mocked(writeNotionData).mockResolvedValue(undefined);
      const integration: TIntegrationNotion = structuredClone(mockNotionIntegration);
      integration.config.data[0].mapping.push({
        element: { id: "person.plan", name: "Person: Plan", type: TSurveyElementTypeEnum.OpenText },
        column: { id: "col_plan", name: "Plan Col", type: "rich_text" },
      });
      const input = structuredClone(mockPipelineInput);
      (input.response as unknown as { contactAttributes: null }).contactAttributes = null;

      await handleIntegrations([integration], input, mockSurvey);

      const [, properties] = vi.mocked(writeNotionData).mock.calls[0] as unknown as [
        string,
        Record<string, Record<string, unknown>>,
      ];
      expect(properties["Plan Col"].rich_text).toBeNull();
    });

    test("Notion: gracefully handles person.<key> when the attribute is missing", async () => {
      vi.mocked(writeNotionData).mockResolvedValue(undefined);
      const integration: TIntegrationNotion = structuredClone(mockNotionIntegration);
      integration.config.data[0].mapping.push({
        element: {
          id: "person.does_not_exist",
          name: "Person: Missing",
          type: TSurveyElementTypeEnum.OpenText,
        },
        column: { id: "col_missing", name: "Missing Col", type: "rich_text" },
      });

      await handleIntegrations([integration], mockPipelineInput, mockSurvey);

      const [, properties] = vi.mocked(writeNotionData).mock.calls[0] as unknown as [
        string,
        Record<string, Record<string, unknown>>,
      ];
      expect(properties["Missing Col"].rich_text).toBeNull();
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

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getLocalizedValue).mockImplementation((value, _) => value?.default || "");
    vi.mocked(parseRecallInfo).mockImplementation((text, _, __) => text || "");
    vi.mocked(processResponseData).mockImplementation((data) => (typeof data === "string" ? data : ""));
    vi.mocked(truncateText).mockImplementation((text, limit) => text.slice(0, limit));
  });

  test("Sheets, Airtable and Slack get every field under its field code", async () => {
    await handleIntegrations(
      [
        pickForm(mockGoogleSheetsIntegration),
        pickForm(mockAirtableIntegration),
        pickForm(mockSlackIntegration),
      ],
      input,
      formSurvey
    );

    for (const write of [googleSheetWriteData, airtableWriteData, writeDataToSlack]) {
      expect(write).toHaveBeenCalledTimes(1);
      const args = JSON.stringify(vi.mocked(write).mock.calls[0]);
      expect(args).toContain('["Acme",""]');
      expect(args).toContain('["q5_1","q5_2"]');
    }
  });

  test("Notion writes the field a property is mapped to", async () => {
    const integration = {
      ...mockNotionIntegration,
      config: {
        ...mockNotionIntegration.config,
        data: [
          {
            ...mockNotionIntegration.config.data[0],
            mapping: [
              {
                element: { id: "form.company", name: "Company", type: TSurveyQuestionTypeEnum.OpenText },
                column: { id: "c1", name: "Company", type: "rich_text" },
              },
            ],
          },
        ],
      },
    } as TIntegrationNotion;

    await handleIntegrations([integration], input, formSurvey);

    expect(JSON.stringify(vi.mocked(writeNotionData).mock.calls[0])).toContain('"content":"Acme"');
  });
});
