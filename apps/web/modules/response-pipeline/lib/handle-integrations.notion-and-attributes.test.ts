import {
  mockAirtableIntegration,
  mockGoogleSheetsIntegration,
  mockNotionIntegration,
  mockPipelineInput,
  mockSlackIntegration,
  mockSurvey,
  questionId1,
  questionId2,
  questionId3,
} from "./__mocks__/handle-integrations-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { TIntegrationAirtable } from "@formbricks/types/integration/airtable";
import { TIntegrationNotion, TIntegrationNotionConfigData } from "@formbricks/types/integration/notion";
import { TIntegrationSlack } from "@formbricks/types/integration/slack";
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

type TIntegrationPipelineInput = Parameters<typeof handleIntegrations>[1];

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
