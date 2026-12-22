import {
  aiTimeoutEnv,
  body,
  call,
  importFile,
  importResult,
  mocks,
  readEvents,
  upload,
} from "./__mocks__/operations-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as XLSX from "xlsx";
import { TooManyRequestsError } from "@formbricks/types/errors";
import {
  V3_REQUEST_ARRAY_MAX_ITEMS,
  V3_REQUEST_ARRAY_MAX_TOTAL_ELEMENTS,
  V3_REQUEST_MAX_DEPTH,
} from "@/app/api/v3/lib/array-budget";
import { problemForbidden } from "@/app/api/v3/lib/response";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { openedUploads } from "@/modules/survey/import/core/__fixtures__/in-process-upload";
import { zipOf } from "@/modules/survey/import/core/__fixtures__/zip-builders";
import { docx, p } from "@/modules/survey/import/document/__fixtures__/docx-builders";
import {
  SURVEY_IMPORT_MAX_FILE_BYTES,
  SURVEY_IMPORT_SHEET_MAX_COLUMNS,
  SURVEY_IMPORT_WORD_MAX_TABLES,
  SURVEY_IMPORT_ZIP_MAX_ENTRIES,
} from "@/modules/survey/import/limits";
import type { TRunQsfImportParams } from "@/modules/survey/import/qsf/pipeline";

/** A one-sheet workbook of text rows, as Excel would save it. */
const xlsxOf = (rows: string[][]): Uint8Array<ArrayBuffer> => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "Sheet1");
  return new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
};

describe("streamSurveyImport", () => {
  beforeEach(() => {
    aiTimeoutEnv.multiplier = 1;
    vi.clearAllMocks();
    openedUploads.length = 0;
    mocks.requireV3WorkspaceAccess.mockResolvedValue({
      organizationId: "org_1",
      workspaceId: body.workspaceId,
    });
    mocks.assertOrganizationAIConfigured.mockResolvedValue({ isInstanceConfigured: true });
    mocks.applyRateLimit.mockResolvedValue(undefined);
    mocks.prepareQsfImport.mockImplementation(mocks.realPrepareQsfImport);
    mocks.readFormbricksFile.mockImplementation(mocks.realReadFormbricksFile);
    mocks.runQsfImport.mockImplementation(async ({ onProgress }: TRunQsfImportParams) => {
      onProgress("ai");
      onProgress("assembling");
      return importResult;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("the upload", () => {
    type TProblem = { status: number; detail: string; invalid_params: Record<string, string>[] };
    const problemOf = async (response: Response) => (await response.json()) as TProblem;

    test("reads the type from the bytes, not from the file's name or part type", async () => {
      const disguised = upload(
        JSON.stringify(body.qsf),
        "questionnaire.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      );

      const response = await importFile(disguised);

      expect(response.status).toBe(200);
      const events = await readEvents(response);
      expect(events.at(-1)).toMatchObject({ type: "done" });
      // The name is display text: it reaches the report as it came, and decides nothing.
      expect(mocks.runQsfImport).toHaveBeenCalledWith(
        expect.objectContaining({ prepared: expect.objectContaining({ fileName: "questionnaire.docx" }) })
      );
    });

    test("hands the report a name without the controls and bidirectional marks that disguise it", async () => {
      const response = await importFile(
        upload(JSON.stringify(body.qsf), " invoice\u202Egpj.exe\u0007\t(2) ")
      );

      expect(response.status).toBe(200);
      await readEvents(response);
      expect(mocks.runQsfImport).toHaveBeenCalledWith(
        expect.objectContaining({ prepared: expect.objectContaining({ fileName: "invoicegpj.exe (2)" }) })
      );
    });

    test("charges a Qualtrics import to Create with AI's bucket, and stops at its 429 before any AI", async () => {
      await (await call()).text();
      expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3SurveyGenerate, "user_1");

      mocks.applyRateLimit.mockRejectedValueOnce(new TooManyRequestsError("Rate limit exceeded", 30));
      const limited = await call();

      expect(limited.status).toBe(429);
      expect(limited.headers.get("Retry-After")).toBe("30");
      expect(mocks.assertOrganizationAIConfigured).toHaveBeenCalledTimes(1);
      expect(mocks.runQsfImport).toHaveBeenCalledTimes(1);
    });

    test("checks the workspace before reading the file", async () => {
      mocks.requireV3WorkspaceAccess.mockResolvedValue(problemForbidden("req_1", "Forbidden"));

      const response = await importFile(
        upload(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))
      );

      expect(response.status).toBe(403);
    });

    test(`takes a file of ${SURVEY_IMPORT_MAX_FILE_BYTES} bytes and refuses one more with a 413 naming the limit`, async () => {
      // Text of exactly the limit passes the size check and reaches the CSV reader, which refuses its one
      // cell as past the sheet's own limit.
      const overLimit = await importFile(upload("x".repeat(SURVEY_IMPORT_MAX_FILE_BYTES + 1)));
      // Refused before anything else: not even the upload's type, so no lane's budget is charged.
      expect(mocks.applyRateLimit).not.toHaveBeenCalled();
      const atLimit = await importFile(upload("x".repeat(SURVEY_IMPORT_MAX_FILE_BYTES)));

      expect(atLimit.status).toBe(422);
      expect((await problemOf(atLimit)).invalid_params).toEqual([
        expect.objectContaining({ code: "document_limit_exceeded", identifier: "cell_size" }),
      ]);
      expect(overLimit.status).toBe(413);
      const problem = await problemOf(overLimit);
      expect(problem.detail).toBe(`The file must not exceed ${SURVEY_IMPORT_MAX_FILE_BYTES} bytes`);
      expect(problem.invalid_params).toEqual([
        expect.objectContaining({ name: "file", code: "file_limit_exceeded", identifier: "file_size" }),
      ]);
      // Two 15 MiB bodies through the streaming route; the default 5 s is a per-test budget for
      // ordinary fixtures and the CI runner under coverage takes longer than that.
    }, 30_000);

    test("refuses a .doc or .xls with a 415 that says to save it as .docx or .xlsx, before any AI", async () => {
      const legacy = new Uint8Array(512);
      legacy.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

      const response = await importFile(upload(legacy, "questionnaire.doc", "application/msword"));

      expect(response.status).toBe(415);
      expect(response.headers.get("Content-Type")).toContain("application/problem+json");
      const problem = await problemOf(response);
      expect(problem).toMatchObject({ detail: "Save the file as .docx or .xlsx" });
      expect(problem.invalid_params).toEqual([
        expect.objectContaining({ code: "file_type_unsupported", identifier: "legacy_office" }),
      ]);
      expect(mocks.applyRateLimit).not.toHaveBeenCalled();
      expect(mocks.assertOrganizationAIConfigured).not.toHaveBeenCalled();
    });

    test("reads a .docx into the Word lane, charged to Create with AI's bucket behind the AI gate", async () => {
      mocks.runDocumentImport.mockResolvedValue({
        ...importResult,
        report: { ...importResult.report, source: { kind: "docx", fileName: "questionnaire.docx" } },
        references: { actionClasses: [], attributeKeys: [], embeddedFields: [] },
      });

      const response = await importFile(
        upload(docx({ body: p("Visitor survey") + p("1. How satisfied are you?") }), "questionnaire.docx")
      );

      expect(response.status).toBe(200);
      expect((await readEvents(response)).at(-1)).toMatchObject({ type: "done" });
      expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3SurveyGenerate, "user_1");
      expect(mocks.assertOrganizationAIConfigured).toHaveBeenCalledTimes(1);
      const [{ prepared }] = mocks.runDocumentImport.mock.calls[0] as [
        { prepared: { fileName: string; model: { kind: string; cells: Map<string, string> } } },
      ];
      expect(prepared.fileName).toBe("questionnaire.docx");
      expect(prepared.model.kind).toBe("docx");
      expect(prepared.model.cells.get("P2")).toBe("1. How satisfied are you?");
    });

    test("answers a .docx past the Word limits with a 422 naming the limit, before any AI", async () => {
      const tables = "<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>".repeat(
        SURVEY_IMPORT_WORD_MAX_TABLES + 1
      );

      const response = await importFile(
        upload(docx({ body: p("Q1") + tables, stored: true }), "questionnaire.docx")
      );

      expect(response.status).toBe(422);
      expect((await problemOf(response)).invalid_params).toEqual([
        expect.objectContaining({ code: "document_limit_exceeded", identifier: "tables" }),
      ]);
      expect(mocks.runDocumentImport).not.toHaveBeenCalled();
    });

    test.each([
      [
        "a .xlsx",
        () =>
          xlsxOf([
            ["ID", "Question"],
            ["Q1", "How satisfied are you?"],
          ]),
        "xlsx",
      ],
      ["a CSV", () => "ID;Question\nQ1;How satisfied are you?\n", "csv"],
    ])(
      "reads %s into its document lane, charged to Create with AI's bucket behind the AI gate",
      async (_label, content, kind) => {
        mocks.runDocumentImport.mockResolvedValue({
          ...importResult,
          report: { ...importResult.report, source: { kind, fileName: "list" } },
          references: { actionClasses: [], attributeKeys: [], embeddedFields: [] },
        });

        const response = await importFile(upload(content(), "list"));

        expect(response.status).toBe(200);
        expect((await readEvents(response)).at(-1)).toMatchObject({ type: "done" });
        expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3SurveyGenerate, "user_1");
        expect(mocks.assertOrganizationAIConfigured).toHaveBeenCalledTimes(1);
        const [{ prepared }] = mocks.runDocumentImport.mock.calls[0] as [
          { prepared: { model: { kind: string; cells: Map<string, string> } } },
        ];
        expect(prepared.model.kind).toBe(kind);
        expect(prepared.model.cells.get("B2")).toBe("How satisfied are you?");
      }
    );

    test("answers a sheet past the sheet limits with a 422 naming the limit, before any AI", async () => {
      const wide = xlsxOf([
        Array.from({ length: SURVEY_IMPORT_SHEET_MAX_COLUMNS + 1 }, (_, index) => `c${index}`),
      ]);

      const response = await importFile(upload(wide, "wide.xlsx"));

      expect(response.status).toBe(422);
      expect((await problemOf(response)).invalid_params).toEqual([
        expect.objectContaining({ code: "document_limit_exceeded", identifier: "columns" }),
      ]);
      expect(mocks.runDocumentImport).not.toHaveBeenCalled();
    });

    test("answers a .docx past the zip limits with a 413 naming the limit", async () => {
      const entries = Object.fromEntries(
        Array.from({ length: SURVEY_IMPORT_ZIP_MAX_ENTRIES + 1 }, (_, index) => [
          `word/part-${index}.xml`,
          "",
        ])
      );

      const response = await importFile(upload(zipOf(entries), "questionnaire.docx"));

      expect(response.status).toBe(413);
      const problem = await problemOf(response);
      expect(problem.detail).toBe(`The archive has more than ${SURVEY_IMPORT_ZIP_MAX_ENTRIES} entries`);
      expect(problem.invalid_params).toEqual([
        expect.objectContaining({ code: "file_limit_exceeded", identifier: "zip_entries" }),
      ]);
    });

    test("answers a Qualtrics export past the JSON budget with a 422 naming the array, before any AI", async () => {
      const elements = Array.from({ length: V3_REQUEST_ARRAY_MAX_ITEMS + 1 }, () => ({ Element: "SQ" }));

      const response = await call(undefined, { ...body.qsf, SurveyElements: elements });

      expect(response.status).toBe(422);
      const problem = await problemOf(response);
      expect(problem.invalid_params).toEqual([
        expect.objectContaining({
          name: "file.SurveyElements",
          code: "file_limit_exceeded",
          identifier: "array_items",
        }),
      ]);
      expect(mocks.applyRateLimit).not.toHaveBeenCalled();
    });

    describe("holds a Formbricks file to the JSON budget, at each limit and one past it", () => {
      // The budget is the sniffer's, held before the file is read; what reads it is the reader's test.
      const previewOk = () => {
        mocks.readFormbricksFile.mockReturnValue({ content: {}, source: null, issues: [] });
        mocks.previewFormbricksFileImport.mockResolvedValue({
          draft: { workspaceId: body.workspaceId, name: "x", status: "draft", blocks: [] },
          references: { actionClasses: [], attributeKeys: [], embeddedFields: [] },
          issues: [],
          source: null,
          plan: {
            actionClasses: new Map(),
            attributeKeysToCreate: [],
            attributeKeyDirectoryId: null,
            languagesToCreate: [],
            issues: [],
          },
        });
        mocks.findFormbricksFileMatch.mockResolvedValue(null);
      };
      const formbricksFileWith = (survey: Record<string, unknown>) =>
        upload(JSON.stringify({ formbricks: { format: 1 }, survey }), "survey.formbricks.json");
      /** `count` arrays, one inside the next. Under the file's root and its survey, `count + 2` deep. */
      const arraysDeep = (count: number): unknown =>
        Array.from({ length: count - 1 }).reduce<unknown>((inner) => [inner], []);
      const items = (count: number) => Array.from({ length: count }, () => 0);

      test.each([
        [
          "an array",
          { hiddenFields: { fieldIds: items(V3_REQUEST_ARRAY_MAX_ITEMS) } },
          "array_items",
          { hiddenFields: { fieldIds: items(V3_REQUEST_ARRAY_MAX_ITEMS + 1) } },
        ],
        [
          "the arrays in all",
          { lists: Array.from({ length: 50 }, () => items(V3_REQUEST_ARRAY_MAX_TOTAL_ELEMENTS / 50 - 1)) },
          "array_elements",
          { lists: Array.from({ length: 50 }, () => items(V3_REQUEST_ARRAY_MAX_TOTAL_ELEMENTS / 50)) },
        ],
        [
          "the nesting",
          { metadata: arraysDeep(V3_REQUEST_MAX_DEPTH - 2) },
          "nesting_depth",
          { metadata: arraysDeep(V3_REQUEST_MAX_DEPTH - 1) },
        ],
      ])("%s", async (_label, atLimit, limit, pastLimit) => {
        previewOk();

        const read = await importFile(formbricksFileWith(atLimit));
        expect(read.status).toBe(200);

        const refused = await importFile(formbricksFileWith(pastLimit));
        expect(refused.status).toBe(422);
        expect((await problemOf(refused)).invalid_params).toEqual([
          expect.objectContaining({ code: "file_limit_exceeded", identifier: limit }),
        ]);
      });
    });

    test("answers an empty file and a file of other content with a 422 and a 415", async () => {
      const empty = await importFile(upload(""));
      const pdf = await importFile(upload(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0xff, 0x00])));

      expect(empty.status).toBe(422);
      expect((await problemOf(empty)).invalid_params).toEqual([
        expect.objectContaining({ code: "file_unreadable" }),
      ]);
      expect(pdf.status).toBe(415);
      expect((await problemOf(pdf)).invalid_params[0].identifier).toBeUndefined();
    });
  });
});
