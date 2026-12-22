import { beforeEach, describe, expect, test, vi } from "vitest";
import * as XLSX from "xlsx";
import { OperationNotAllowedError } from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { toEarlierExcelExport } from "@/modules/survey/excel-export/__fixtures__/earlier-export";
import { editExcelExport, rowOf } from "@/modules/survey/excel-export/__fixtures__/edit-sheet";
import { createIcuTranslate } from "@/modules/survey/excel-export/__fixtures__/translate";
import { writeExcelExport } from "@/modules/survey/excel-export/write";
import { openSurveyImportUploadInProcess } from "@/modules/survey/import/core/__fixtures__/in-process-upload";
import { SURVEY_IMPORT_SHEET_MAX_COLUMNS } from "@/modules/survey/import/limits";
import { EVERY_TEXT_SURVEY } from "@/modules/survey/lib/__fixtures__/every-text-survey";
import { writeTranslationsWorkbook } from "@/modules/survey/translations-excel/write";
import { streamSurveyImport } from "./operations";

/**
 * New survey › Import of an `.xlsx` (ENG-6809): the Excel export of a survey the user may update goes to
 * the Excel export lane and is matched with that survey; every other workbook goes to the document
 * import, as on any spreadsheet. The document lane is seen here by its AI gate, which the Excel export
 * lane never reaches.
 */

const mocks = vi.hoisted(() => ({
  getUserLocaleOrDefault: vi.fn(),
  requireV3WorkspaceAccess: vi.fn(),
  findUpdatableSurvey: vi.fn(),
  resolveV3SurveyResourceVisibility: vi.fn(),
  applyRateLimit: vi.fn(),
  assertOrganizationAIConfigured: vi.fn(),
  previewFormbricksFileImport: vi.fn(),
  exportFormbricksFile: vi.fn(),
  readFormbricksFile: vi.fn(),
  buildFormbricksFileMatch: vi.fn(),
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/app/api/v3/lib/auth", () => ({
  requireV3WorkspaceAccess: mocks.requireV3WorkspaceAccess,
  getV3AuthorizationActor: () => ({ type: "user", id: "user_1" }),
}));
vi.mock("@/app/api/v3/surveys/visibility-context", () => ({
  resolveV3SurveyResourceVisibility: mocks.resolveV3SurveyResourceVisibility,
}));
vi.mock("@/app/api/v3/surveys/lib/operations", () => ({
  getSessionUserId: (authentication: { user?: { id?: string } }) => authentication?.user?.id ?? null,
}));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/lib/ai/service", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertOrganizationAIConfigured: mocks.assertOrganizationAIConfigured,
}));
vi.mock("@/lib/user/locale", () => ({ getUserLocaleOrDefault: mocks.getUserLocaleOrDefault }));
// The app's `getTranslate` can't format ICU under Vitest; the real messages are read instead.
vi.mock("@/lingodotdev/server", () => ({
  getTranslate: async (locale: string) => createIcuTranslate(locale),
}));
// Vitest cannot start the app's worker, so the upload is read in this thread, across the same boundary.
vi.mock("@/modules/survey/import/core/upload-thread", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/survey/import/core/upload-thread")>()),
  openSurveyImportUpload: (bytes: Uint8Array) => openSurveyImportUploadInProcess(bytes),
}));
// What reads and writes the database is the integration suite's; the sheet's reader and merge run.
vi.mock("@/modules/survey/formbricks-file/import", () => ({
  previewFormbricksFileImport: mocks.previewFormbricksFileImport,
}));
vi.mock("@/modules/survey/formbricks-file/export", () => ({
  exportFormbricksFile: mocks.exportFormbricksFile,
}));
vi.mock("@/modules/survey/formbricks-file/read", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/survey/formbricks-file/read")>()),
  readFormbricksFile: mocks.readFormbricksFile,
}));
vi.mock("@/modules/survey/formbricks-file/update", () => ({
  buildFormbricksFileMatch: mocks.buildFormbricksFileMatch,
  findFormbricksFileMatch: vi.fn(),
  // The gate itself — workspace, archive, permission, the id's shape — runs against a real database in
  // `document-import.integration.test.ts`; here, what the route does with its answer.
  findUpdatableSurvey: mocks.findUpdatableSurvey,
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => mocks.log), error: vi.fn(), warn: vi.fn() },
}));

const INSTANCE = "/api/internal/surveys/import/stream";
const WORKSPACE_ID = "clworkspace00000000000001";
const t = createIcuTranslate("en-US");
const UPDATED_AT = new Date("2026-11-06T10:00:00.000Z");
const EDITED_LATER = new Date("2026-11-06T11:00:00.000Z");
const SURVEY = {
  ...EVERY_TEXT_SURVEY,
  workspaceId: WORKSPACE_ID,
  updatedAt: UPDATED_AT,
  archivedAt: null,
} as unknown as TSurvey;
const VISIBILITY = { access: "test-visibility" };
const DRAFT = { name: "Every text", blocks: [], languages: [] };
const MATCH = { surveyId: SURVEY.id, name: SURVEY.name, updateRefusal: [] };
/** What the AI gate answers in these tests: reaching it is what shows the document lane was taken. */
const AI_GATE_CODE = "ai_features_not_enabled";

const importFile = (file: File) =>
  streamSurveyImport({
    req: new Request(`http://localhost${INSTANCE}`, { method: "POST" }),
    authentication: { user: { id: "user_1" } } as never,
    workspaceId: WORKSPACE_ID,
    file,
    requestId: "req_1",
    instance: INSTANCE,
  });

const readEvents = async (response: Response) =>
  (await response.text())
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { type: string; [key: string]: unknown });

const sheetFile = (bytes: Uint8Array, name = "Every text.xlsx") => new File([new Uint8Array(bytes)], name);
const exportOf = (survey: TSurvey) => sheetFile(writeExcelExport({ survey, t, locale: "en-US" }));

const found = (survey: TSurvey, hasResponses = false) => ({ survey, hasResponses });

/** The response went through the document lane: it reached the AI gate, and no survey was matched. */
const expectDocumentLane = async (response: Response) => {
  expect(response.status).toBe(403);
  await expect(response.json()).resolves.toMatchObject({ code: AI_GATE_CODE });
  expect(mocks.assertOrganizationAIConfigured).toHaveBeenCalledTimes(1);
  expect(mocks.exportFormbricksFile).not.toHaveBeenCalled();
  expect(mocks.buildFormbricksFileMatch).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUserLocaleOrDefault.mockResolvedValue("en-US");
  mocks.requireV3WorkspaceAccess.mockResolvedValue({
    organizationId: "clorg000000000000000001",
    workspaceId: WORKSPACE_ID,
  });
  mocks.findUpdatableSurvey.mockResolvedValue(found(SURVEY));
  mocks.resolveV3SurveyResourceVisibility.mockResolvedValue(VISIBILITY);
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.assertOrganizationAIConfigured.mockRejectedValue(new OperationNotAllowedError(AI_GATE_CODE));
  mocks.exportFormbricksFile.mockResolvedValue({ formbricks: {}, survey: {}, references: {} });
  mocks.readFormbricksFile.mockReturnValue({
    content: { survey: {}, references: {} },
    issues: [],
    source: null,
  });
  mocks.previewFormbricksFileImport.mockResolvedValue({
    draft: DRAFT,
    references: { actionClasses: [], attributeKeys: [], embeddedFields: [], languages: [] },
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
  mocks.buildFormbricksFileMatch.mockResolvedValue(MATCH);
});

describe("streamSurveyImport: an Excel export of a survey the user may update", () => {
  test("is applied to that survey with no AI and offered as the Match, checked against the survey as exported", async () => {
    const bytes = editExcelExport(writeExcelExport({ survey: SURVEY, t, locale: "en-US" }), (rows) => {
      rows[rowOf(rows, "element.open.headline")][4] = "Was können wir besser machen?";
      return rows;
    });

    const response = await importFile(sheetFile(bytes));
    const events = await readEvents(response);

    expect(response.status).toBe(200);
    expect(mocks.assertOrganizationAIConfigured).not.toHaveBeenCalled();
    expect(mocks.findUpdatableSurvey).toHaveBeenCalledWith({
      surveyId: SURVEY.id,
      workspaceId: WORKSPACE_ID,
      actor: { type: "user", id: "user_1" },
    });
    // The survey the draft is written from has the sheet's text, and is written as the user sees it.
    const [{ survey: applied, visibility }] = mocks.exportFormbricksFile.mock.calls[0];
    expect(visibility).toBe(VISIBILITY);
    const open = (applied as TSurvey).blocks[0].elements[0] as unknown as { headline: unknown };
    expect(open.headline).toEqual({
      default: "What should we improve?",
      de: "Was können wir besser machen?",
    });
    expect(mocks.buildFormbricksFileMatch).toHaveBeenCalledWith(
      expect.objectContaining({ survey: SURVEY, exportedUpdatedAt: UPDATED_AT.toISOString() })
    );
    const done = events.find((event) => event.type === "done") as unknown as {
      match: unknown;
      report: { source: { kind: string }; issues: { code: string; params?: unknown }[] };
    };
    expect(done.match).toEqual(MATCH);
    expect(done.report.source.kind).toBe("excel_export");
    expect(done.report.issues[0]).toEqual({ code: "texts_updated", severity: "info", params: { count: 1 } });
  });

  test("is imported even where AI is off, since it needs none", async () => {
    const response = await importFile(exportOf(SURVEY));

    expect(response.status).toBe(200);
    expect(mocks.assertOrganizationAIConfigured).not.toHaveBeenCalled();
  });

  test("tells the Match the survey has responses, so the review lists what an Update would remove", async () => {
    mocks.findUpdatableSurvey.mockResolvedValue(found(SURVEY, true));

    await readEvents(await importFile(exportOf(SURVEY)));

    expect(mocks.buildFormbricksFileMatch).toHaveBeenCalledWith(
      expect.objectContaining({ hasResponses: true })
    );
  });

  test("of a survey changed since, is checked against the export time, so an Update asks before overwriting", async () => {
    const bytes = exportOf(SURVEY);
    mocks.findUpdatableSurvey.mockResolvedValue(found({ ...SURVEY, updatedAt: EDITED_LATER }));

    await readEvents(await importFile(bytes));

    expect(mocks.buildFormbricksFileMatch).toHaveBeenCalledWith(
      expect.objectContaining({ exportedUpdatedAt: UPDATED_AT.toISOString() })
    );
  });

  test("past the text cap is refused for its survey, without AI", async () => {
    const big = "x".repeat(32_000);
    const bytes = editExcelExport(writeExcelExport({ survey: SURVEY, t, locale: "en-US" }), (rows) => [
      ...rows,
      ...Array.from({ length: 200 }, (_, index) => ["", `q${index}`, "Free text", big]),
    ]);

    const response = await importFile(sheetFile(bytes));

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      invalid_params: [expect.objectContaining({ code: "document_limit_exceeded", identifier: "text_size" })],
    });
    expect(mocks.assertOrganizationAIConfigured).not.toHaveBeenCalled();
  });
});

describe("streamSurveyImport: a translations workbook", () => {
  test("is refused with a message pointing at the Language tab, before the AI gate", async () => {
    const bytes = writeTranslationsWorkbook({ survey: SURVEY, t, locale: "en-US" });

    const response = await importFile(sheetFile(bytes, "translations.xlsx"));

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      code: "translations_workbook_elsewhere",
      detail: "This is a translations file. Upload it from the survey editor's Language tab.",
    });
    expect(mocks.assertOrganizationAIConfigured).not.toHaveBeenCalled();
    expect(mocks.findUpdatableSurvey).not.toHaveBeenCalled();
  });
});

describe("streamSurveyImport: a broken translations workbook", () => {
  test("is still refused as translations when its Info sheet identifies it", async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Question", "Answer"]]), "Sheet1");
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ["Locator", "English (en)"],
        ["survey > welcomeCard > headline", "Welcome"],
      ]),
      "Translations"
    );
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["kind", "translations"]]), "Info");
    const bytes = new Uint8Array(
      XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true, compression: true })
    );

    const response = await importFile(sheetFile(bytes, "broken-translations.xlsx"));

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({ code: "translations_workbook_elsewhere" });
    expect(mocks.assertOrganizationAIConfigured).not.toHaveBeenCalled();
  });
});

describe("streamSurveyImport: an Excel export 6.2 wrote, of a survey the user may update (ENG-7065)", () => {
  const earlierOf = (bytes: Uint8Array) =>
    sheetFile(toEarlierExcelExport(bytes, { surveyId: SURVEY.id, updatedAt: UPDATED_AT.toISOString() }));

  test("is applied to that survey with no AI, every question kept, and checked against the survey as exported", async () => {
    const bytes = editExcelExport(writeExcelExport({ survey: SURVEY, t, locale: "en-US" }), (rows) => {
      rows[rowOf(rows, "element.open.headline")][4] = "Was können wir besser machen?";
      return rows;
    });

    const response = await importFile(earlierOf(bytes));
    const events = await readEvents(response);

    expect(response.status).toBe(200);
    expect(mocks.assertOrganizationAIConfigured).not.toHaveBeenCalled();
    expect(mocks.findUpdatableSurvey).toHaveBeenCalledWith(expect.objectContaining({ surveyId: SURVEY.id }));
    const [{ survey: applied }] = mocks.exportFormbricksFile.mock.calls[0];
    const elementIds = (survey: TSurvey) =>
      survey.blocks.flatMap((block) => block.elements.map(({ id }) => id));
    expect(elementIds(applied as TSurvey)).toEqual(elementIds(SURVEY));
    expect((applied as TSurvey).blocks[0].elements[0]).toMatchObject({
      headline: { default: "What should we improve?", de: "Was können wir besser machen?" },
    });
    expect(mocks.buildFormbricksFileMatch).toHaveBeenCalledWith(
      expect.objectContaining({ survey: SURVEY, exportedUpdatedAt: UPDATED_AT.toISOString() })
    );
    const done = events.find((event) => event.type === "done") as unknown as {
      report: { source: { kind: string } };
    };
    expect(done.report.source.kind).toBe("excel_export");
  });

  test("reads an added row's Type in the language its default marker names, whoever imports it", async () => {
    mocks.getUserLocaleOrDefault.mockResolvedValue("en-US");
    const germanT = createIcuTranslate("de-DE");
    const bytes = editExcelExport(
      writeExcelExport({ survey: SURVEY, t: germanT, locale: "de-DE" }),
      (rows) => [...rows, ["", "new_q", "Freitext", "New?", "Neu?", ""]]
    );

    await readEvents(await importFile(earlierOf(bytes)));

    const [{ survey: applied }] = mocks.exportFormbricksFile.mock.calls[0];
    const added = (applied as TSurvey).blocks
      .flatMap((block) => block.elements)
      .find((element) => "code" in element && element.code === "new_q");
    expect(added).toMatchObject({ type: "openText", headline: { default: "New?", de: "Neu?" } });
  });

  test("reads the Type of a survey without languages in each locale whose Text header it has", async () => {
    // "Text" is the header 6.2 wrote in de-DE, en-US, ro-RO and sv-SE: an en-US importer still reads German.
    mocks.getUserLocaleOrDefault.mockResolvedValue("en-US");
    const germanT = createIcuTranslate("de-DE");
    const plain = { ...SURVEY, languages: [] };
    mocks.findUpdatableSurvey.mockResolvedValue(found(plain));
    const bytes = editExcelExport(
      writeExcelExport({ survey: plain, t: germanT, locale: "de-DE" }),
      (rows) => [...rows, ["", "new_q", "Freitext", "Neu?", ""]]
    );

    await readEvents(await importFile(earlierOf(bytes)));

    const [{ survey: applied }] = mocks.exportFormbricksFile.mock.calls[0];
    const added = (applied as TSurvey).blocks
      .flatMap((block) => block.elements)
      .find((element) => "code" in element && element.code === "new_q");
    expect(added).toMatchObject({ type: "openText", headline: { default: "Neu?" } });
  });
});

describe("streamSurveyImport: any other workbook goes to the document import", () => {
  test("a sheet that is merely named Translations is read as a document", async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Question", "Answer"]]), "Sheet1");
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([["Language", "German (de) — default"]]),
      "Translations"
    );
    const bytes = new Uint8Array(
      XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true, compression: true })
    );

    await expectDocumentLane(await importFile(sheetFile(bytes)));
  });

  test("an export of a survey the user may not update, the same as one of a survey that never existed", async () => {
    mocks.findUpdatableSurvey.mockResolvedValue(null);

    await expectDocumentLane(await importFile(exportOf(SURVEY)));
    expect(mocks.resolveV3SurveyResourceVisibility).not.toHaveBeenCalled();
  });

  test("an export 6.2 wrote, of a survey the user may not update, as this version's is", async () => {
    mocks.findUpdatableSurvey.mockResolvedValue(null);
    const bytes = toEarlierExcelExport(writeExcelExport({ survey: SURVEY, t, locale: "en-US" }), {
      surveyId: SURVEY.id,
      updatedAt: UPDATED_AT.toISOString(),
    });

    await expectDocumentLane(await importFile(sheetFile(bytes)));
    expect(mocks.findUpdatableSurvey).toHaveBeenCalledWith(expect.objectContaining({ surveyId: SURVEY.id }));
    expect(mocks.resolveV3SurveyResourceVisibility).not.toHaveBeenCalled();
  });

  test("an export past the text cap, of a survey the user may not update", async () => {
    mocks.findUpdatableSurvey.mockResolvedValue(null);
    const big = "x".repeat(32_000);
    const bytes = editExcelExport(writeExcelExport({ survey: SURVEY, t, locale: "en-US" }), (rows) => [
      ...rows,
      ...Array.from({ length: 200 }, (_, index) => ["", `q${index}`, "Free text", big]),
    ]);

    await expectDocumentLane(await importFile(sheetFile(bytes)));
  });

  test("an export this version can't read back, its key column cleared, without looking it up", async () => {
    const bytes = editExcelExport(writeExcelExport({ survey: SURVEY, t, locale: "en-US" }), (rows) =>
      rows.map(([, ...rest]) => ["", ...rest])
    );

    await expectDocumentLane(await importFile(sheetFile(bytes)));

    expect(mocks.findUpdatableSurvey).not.toHaveBeenCalled();
  });

  test("a workbook with no export sheet, without looking anything up", async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ["Question", "Type"],
        ["Q1?", "Text"],
      ]),
      "Sheet1"
    );
    const bytes = new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);

    await expectDocumentLane(await importFile(sheetFile(bytes, "questions.xlsx")));

    expect(mocks.findUpdatableSurvey).not.toHaveBeenCalled();
  });

  test("a workbook the document import refuses is refused after the AI gate, as on any spreadsheet", async () => {
    const book = XLSX.utils.book_new();
    const wide = Array.from({ length: SURVEY_IMPORT_SHEET_MAX_COLUMNS + 1 }, (_, column) => `C${column}`);
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([wide, wide]), "Sheet1");
    const bytes = new Uint8Array(XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);

    // With AI off, the gate answers first.
    await expectDocumentLane(await importFile(sheetFile(bytes, "wide.xlsx")));

    mocks.assertOrganizationAIConfigured.mockResolvedValue({ isInstanceConfigured: true });
    const response = await importFile(sheetFile(bytes, "wide.xlsx"));

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      invalid_params: [expect.objectContaining({ code: "document_limit_exceeded" })],
    });
  });
});
