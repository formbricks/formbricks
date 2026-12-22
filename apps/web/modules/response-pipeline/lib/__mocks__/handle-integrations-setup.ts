import { vi } from "vitest";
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
import { getLocalizedValue } from "@/lib/i18n/utils";
import { processResponseData } from "@/lib/responses";
import { getFormattedDateTimeString } from "@/lib/utils/datetime";
import { parseRecallInfo } from "@/lib/utils/recall";
import { truncateText } from "@/lib/utils/strings";
import { handleIntegrations } from "../handle-integrations";

// Mock dependencies
// The sinks handleIntegrations measured, in order.
export const measuredSinks: string[] = [];
vi.mock(import("../sink-metrics"), async (importOriginal) => {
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
export const questionId1 = "q1";
export const questionId2 = "q2";
export const questionId3 = "q3_picture";
export const hiddenFieldId = "hidden1";
export const variableId = "var1";

export const mockPipelineInput = {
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

export const mockSurvey = {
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

export const mockAirtableIntegration: TIntegrationAirtable = {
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

export const mockGoogleSheetsIntegration: TIntegrationGoogleSheets = {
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

export const mockSlackIntegration: TIntegrationSlack = {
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

export const mockNotionIntegration: TIntegrationNotion = {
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

export const resetHandleIntegrationsMocks = () => {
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
};
