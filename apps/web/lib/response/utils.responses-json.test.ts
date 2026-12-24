import { asRead, ingestedRow } from "./__mocks__/utils-fixtures";
import { describe, expect, test } from "vitest";
import * as xlsx from "xlsx";
import { TResponse } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import { convertToCsv } from "@/lib/utils/file-conversion";
import { standardFile } from "./__fixtures__/standard-file";
import { extractSurveyDetails, getResponsesJson } from "./utils";

describe("Response Utils", () => {
  describe("getResponsesJson", () => {
    const mockSurvey: Partial<TSurvey> = asRead({
      id: "survey1",
      name: "Test Survey",
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "q1",
              type: TSurveyElementTypeEnum.MultipleChoiceSingle,
              headline: { default: "Question 1" },
              required: true,
              choices: [
                { id: "1", label: { default: "Option 1" } },
                { id: "2", label: { default: "Option 2" } },
              ],
              shuffleOption: "none",
              isDraft: false,
            },
          ],
        },
      ],
      questions: [],
      type: "app",
      hiddenFields: { enabled: true, fieldIds: [] },
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "env1",
      createdBy: "user1",
      status: "draft",
    });

    const mockResponses: Partial<TResponse>[] = [
      {
        id: "response1",
        surveyId: "survey1",
        data: { q1: "answer1" },
        meta: { userAgent: { browser: "Chrome" } },
        contactAttributes: { email: "test@example.com" },
        finished: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        tags: [],
      },
    ];

    test("should generate correct JSON data", () => {
      const questionsHeadlines = [["1. Question 1"]];
      const userAttributes = ["email"];
      const result = getResponsesJson(
        mockSurvey as TSurvey,
        mockResponses as TResponse[],
        questionsHeadlines,
        userAttributes,
        false
      );
      expect(result[0]["Response ID"]).toBe("response1");
      expect(result[0]["Browser"]).toBe("Chrome");
      expect(result[0]["1. Question 1"]).toBe("answer1");
      expect(result[0]["person.email"]).toBe("test@example.com");
    });

    test("gives each form field its own column, named by its field code", () => {
      const formSurvey = asRead({
        ...mockSurvey,
        blocks: [
          {
            id: "block1",
            name: "Block 1",
            elements: [
              {
                id: "form",
                code: "q1",
                type: TSurveyElementTypeEnum.FormFields,
                headline: { default: "About you" },
                required: false,
                fields: [
                  {
                    id: "f1",
                    code: "q1_1",
                    label: { default: "2024 goal" },
                    required: true,
                    inputType: "text",
                  },
                  {
                    id: "f2",
                    code: "seats",
                    label: { default: "Seats" },
                    required: false,
                    inputType: "number",
                  },
                ],
              },
            ],
          },
        ],
      });
      const { elements } = extractSurveyDetails(formSurvey, []);
      expect(elements).toEqual([["q1_1", "seats"]]);

      const [filled, partly, skipped] = getResponsesJson(
        formSurvey,
        [{ form: { f2: "12", f1: "Grow" } }, { form: { f1: "Stay" } }, {}].map(
          (data) => ({ ...mockResponses[0], data }) as TResponse
        ),
        elements,
        [],
        false
      );
      expect(filled).toMatchObject({ q1_1: "Grow", seats: "12" });
      expect(partly).toMatchObject({ q1_1: "Stay", seats: "" });
      expect(skipped).toMatchObject({ q1_1: "", seats: "" });
    });

    describe("matrix rows in two languages (ENG-6779)", () => {
      const matrixSurvey = asRead({
        id: "survey1",
        languages: [
          { default: true, enabled: true, language: { code: "en" } },
          { default: false, enabled: true, language: { code: "ar" } },
        ],
        blocks: [
          {
            id: "block1",
            name: "Block 1",
            elements: [
              {
                id: "qm",
                type: TSurveyElementTypeEnum.Matrix,
                headline: { default: "Rate us" },
                required: false,
                rows: [
                  { id: "r1", label: { default: "Speed", ar: "السرعة" } },
                  { id: "r2", label: { default: "Quality", ar: "الجودة" } },
                ],
                columns: [{ id: "c1", label: { default: "Good", ar: "جيد" } }],
              },
            ],
          },
        ],
        hiddenFields: { enabled: false, fieldIds: [] },
      } as unknown as Partial<TSurvey>);
      const headlines = [["1. Rate us - Speed", "1. Rate us - Quality"]];
      const exportRow = (language: string | null, data: Record<string, string>) =>
        getResponsesJson(
          matrixSurvey,
          [
            {
              id: "r",
              surveyId: "survey1",
              data: { qm: data },
              language,
              meta: {},
              contactAttributes: {},
              variables: {},
              finished: true,
              createdAt: new Date(),
              updatedAt: new Date(),
              tags: [],
            } as unknown as TResponse,
          ],
          headlines,
          []
        )[0];

      test("reads rows by the default label for a default-language response", () => {
        const row = exportRow("default", { Speed: "Good", Quality: "Good" });
        expect(row["1. Rate us - Speed"]).toBe("Good");
        expect(row["1. Rate us - Quality"]).toBe("Good");
      });

      test("reads rows by the respondent-language label for an Arabic response", () => {
        const row = exportRow("ar", { السرعة: "جيد", الجودة: "جيد" });
        expect(row["1. Rate us - Speed"]).toBe("جيد");
        expect(row["1. Rate us - Quality"]).toBe("جيد");
      });

      test("still reads default-label keys for a response in another language", () => {
        const row = exportRow("ar", { Speed: "Good" });
        expect(row["1. Rate us - Speed"]).toBe("Good");
        expect(row["1. Rate us - Quality"]).toBe("");
      });
    });

    test("a calculated true/false field is written true / false (ENG-6973)", () => {
      const booleanSurvey = {
        ...mockSurvey,
        blocks: [],
        embeddedFields: [
          {
            field: {
              key: null,
              name: "qualified",
              source: "computed",
              dataType: "boolean",
              defaultValue: null,
              locked: false,
            },
            link: { storageKey: "v_qualified" },
          },
        ],
      } as unknown as TSurvey;
      const exportOf = (value: boolean) =>
        getResponsesJson(
          booleanSurvey,
          [{ ...mockResponses[0], variables: { v_qualified: value } } as TResponse],
          [],
          [],
          false
        )[0];

      expect(exportOf(true)["qualified"]).toBe("true");
      expect(exportOf(false)["qualified"]).toBe("false");
    });

    test("a computed field named `__proto__` keeps its value, and reaches both writers", async () => {
      // `ZEmbeddedDataName` is a non-blank string, so `__proto__` is a legal variable name. On an
      // ordinary row object, assigning that key runs Object.prototype's inherited setter instead of
      // creating an own property, and the cell is silently lost. Asserted through the writers too,
      // because that is where the loss shows: `{}` in CSV, no cell in XLSX.
      //
      // Question headlines cannot reach this — they are exported as "1. <headline>" — and neither can
      // `person.<attribute>` or the reserved catalog. A display name used verbatim as a key is the
      // whole exposure.
      const protoSurvey = asRead({
        ...mockSurvey,
        blocks: [],
        variables: [{ id: "v1", name: "__proto__", type: "text", value: "" }],
      });
      const protoResponse = { ...mockResponses[0], variables: { v1: "kept" } } as TResponse;

      const result = getResponsesJson(protoSurvey, [protoResponse], [], [], false);

      expect(Object.keys(result[0])).toContain("__proto__");
      expect(result[0]["__proto__"]).toBe("kept");

      const headers = ["Response ID", "__proto__"];
      const csv = await convertToCsv(headers, result);
      expect(csv).toContain("kept");
      expect(csv).not.toContain("{}");

      // Read the cell rather than `sheet_to_json`, whose rows are ordinary objects and so cannot hold
      // a `__proto__` key either — that would test the assertion helper, not the writer.
      const sheet = xlsx.read(await standardFile("xlsx", headers, result), { type: "buffer" });
      const cells = sheet.Sheets[sheet.SheetNames[0]];
      expect(cells.B1.v).toBe("__proto__");
      expect(cells.B2.v).toBe("kept");
    });

    test("reserved values are typed and projected: duration numeric, finishedAt ISO, url query redacted, absent empty", () => {
      const finishedAtDate = new Date("2026-08-30T10:00:00.000Z");
      const richResponse = {
        ...mockResponses[0],
        updatedAt: finishedAtDate,
        ttc: { _total: 12500 },
        meta: {
          ...mockResponses[0].meta,
          url: "https://example.com/pricing?email=leak@example.com",
        },
      } as unknown as TResponse;

      const result = getResponsesJson(
        mockSurvey as TSurvey,
        [richResponse] as TResponse[],
        [["1. Question 1"]],
        [],
        false
      );

      // number cell, seconds not milliseconds — real numeric in XLSX, not text
      expect(result[0]["Duration Seconds"]).toBe(13);
      expect(result[0]["Finished At"]).toBe("2026-08-30T10:00:00.000Z");
      // redactQuery is honoured on the export projection like every other projection
      expect(result[0]["Url"]).toBe("https://example.com/pricing");
      expect(String(result[0]["Url"])).not.toContain("leak@example.com");
      // a column whose value this response never captured is an empty cell, not a missing key
      expect(result[0]["Utm Source"]).toBe("");
    });

    test("an anonymized survey exports the privacy-drop columns: older values kept, anonymized rows empty", () => {
      // ENG-2892: the toggle acts at ingest, so a response collected before it still holds its country
      // while one captured afterwards never did. Both rows get the cell; only its content differs.
      const anonymizedSurvey = { ...(mockSurvey as TSurvey), isAnonymizeResponsesEnabled: true } as TSurvey;
      const olderResponse = {
        ...mockResponses[0],
        meta: { country: "DE", userAgent: { browser: "Chrome", os: "macOS", device: "desktop" } },
      } as TResponse;
      const anonymizedResponse = { ...mockResponses[0], id: "response2", meta: {} } as TResponse;

      const result = getResponsesJson(
        anonymizedSurvey,
        [olderResponse, anonymizedResponse],
        [["1. Question 1"]],
        [],
        false
      );

      expect(result[0]["Country"]).toBe("DE");
      expect(result[0]["Device Type"]).toBe("desktop");
      expect(result[1]["Country"]).toBe("");
      expect(result[1]["Device Type"]).toBe("");
    });

    test("an ingested number stays a number in the cell", () => {
      const surveyWithNumberField = asRead({
        ...mockSurvey,
        hiddenFields: { enabled: true, fieldIds: ["seats"] },
      });
      const response = {
        ...mockResponses[0],
        data: { ...mockResponses[0].data, seats: 12 },
      } as unknown as TResponse;

      const result = getResponsesJson(surveyWithNumberField, [response], [], [], false);

      expect(result[0]["seats"]).toBe(12);
    });

    test("an ingested cell is written under the field's name and read from its storage key", () => {
      // ENG-3233: the column header and the cell key are the same string, so this moves with
      // `extractSurveyDetails` or the row lands under a header the sheet does not have. Red on main,
      // which keyed the cell by `utm_campaign`.
      const renamed = {
        ...(mockSurvey as TSurvey),
        embeddedFields: [ingestedRow("Campaign", "utm_campaign")],
      } as TSurvey;
      const response = {
        ...mockResponses[0],
        data: { ...mockResponses[0].data, utm_campaign: "spring_sale" },
      } as unknown as TResponse;

      const result = getResponsesJson(renamed, [response], [], [], false);

      expect(result[0]["Campaign"]).toBe("spring_sale");
      expect(result[0]).not.toHaveProperty("utm_campaign");
    });

    test("an ingested field named like a fixed column does not take that column's cell", () => {
      // The `extractSurveyDetails` counterpart of this pins the header row; this pins the cells.
      // Both call sites need the same seed and neither guards the other: a row is one flat object
      // keyed by label, so an unseeded `Response ID` here would write the field's value over the
      // response's own id — under a header the sheet still has, holding the wrong value.
      const shadowing = {
        ...(mockSurvey as TSurvey),
        embeddedFields: [ingestedRow("Response ID", "resp_id")],
      } as TSurvey;
      const response = {
        ...mockResponses[0],
        data: { ...mockResponses[0].data, resp_id: "spring_sale" },
      } as unknown as TResponse;

      const result = getResponsesJson(shadowing, [response], [], [], false);

      expect(result[0]["Response ID"]).toBe("response1");
      expect(result[0]["Response ID (resp_id)"]).toBe("spring_sale");
    });

    test("a computed field the response never captured leaves an empty cell", () => {
      // resolveEmbeddedValue would substitute the declared default here — i.e. display a value the
      // respondent's run never produced. The export deliberately reads the raw slot instead.
      const surveyWithVariables = asRead({
        ...mockSurvey,
        variables: [{ id: "clx0000000000000000000v1", name: "score", type: "number", value: 5 }],
      });

      const result = getResponsesJson(
        surveyWithVariables,
        [{ ...mockResponses[0], variables: {} }] as TResponse[],
        [["1. Question 1"]],
        [],
        false
      );

      expect(result[0]).toHaveProperty("score");
      expect(result[0].score).toBeUndefined();
    });

    test("writes a captured computed value under the field's name, keyed by its storage key", () => {
      const surveyWithVariables = asRead({
        ...mockSurvey,
        variables: [{ id: "clx0000000000000000000v1", name: "score", type: "number", value: 5 }],
      });

      const result = getResponsesJson(
        surveyWithVariables,
        [{ ...mockResponses[0], variables: { clx0000000000000000000v1: 12 } }] as TResponse[],
        [["1. Question 1"]],
        [],
        false
      );

      expect(result[0].score).toBe(12);
    });

    test("should namespace person attributes for link surveys too", () => {
      const linkSurvey = { ...mockSurvey, type: "link" } as TSurvey;
      const responsesWithContact = [
        { ...mockResponses[0], contactAttributes: { plan: "pro", email: "linked@example.com" } },
      ] as TResponse[];
      const result = getResponsesJson(
        linkSurvey,
        responsesWithContact,
        [["1. Question 1"]],
        ["plan", "email"],
        false
      );
      expect(result[0]["person.plan"]).toBe("pro");
      expect(result[0]["person.email"]).toBe("linked@example.com");
    });

    test("should format the Timestamp in UTC when no time zone is provided", () => {
      const responsesWithFixedDate = [
        { ...mockResponses[0], createdAt: new Date("2026-01-01T20:00:00.000Z") },
      ] as TResponse[];
      const result = getResponsesJson(
        mockSurvey as TSurvey,
        responsesWithFixedDate,
        [["1. Question 1"]],
        [],
        false
      );
      expect(result[0]["Timestamp"]).toBe("2026-01-01 20:00:00 UTC");
    });

    test("should format the Timestamp in the configured time zone", () => {
      const responsesWithFixedDate = [
        { ...mockResponses[0], createdAt: new Date("2026-01-01T20:00:00.000Z") },
      ] as TResponse[];
      const result = getResponsesJson(
        mockSurvey as TSurvey,
        responsesWithFixedDate,
        [["1. Question 1"]],
        [],
        false,
        "Asia/Manila"
      );
      expect(result[0]["Timestamp"]).toBe("2026-01-02 04:00:00 GMT+8");
    });
  });
});
