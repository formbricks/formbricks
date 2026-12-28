import { beforeEach, describe, expect, test, vi } from "vitest";
import { createIcuTranslate } from "@/modules/survey/excel-export/__fixtures__/translate";
import { writeExcelExport } from "@/modules/survey/excel-export/write";
import { openSurveyImportUploadInProcess } from "@/modules/survey/import/core/__fixtures__/in-process-upload";
import { EVERY_TEXT_SURVEY } from "@/modules/survey/lib/__fixtures__/every-text-survey";
import { TRANSLATIONS_INFO_SHEET, TRANSLATIONS_SHEET } from "@/modules/survey/translations-excel/format";
import { writeTranslationsWorkbook } from "@/modules/survey/translations-excel/write";
import { previewTranslationsOperation } from "./operations";

const mocks = vi.hoisted(() => ({
  getAuthorizedV3Survey: vi.fn(),
  getExternalUrlsPermission: vi.fn(),
  openSurveyFileUpload: vi.fn(),
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/app/api/v3/surveys/authorization", () => ({
  getAuthorizedV3Survey: mocks.getAuthorizedV3Survey,
}));
vi.mock("@/modules/survey/lib/permission", () => ({
  getExternalUrlsPermission: mocks.getExternalUrlsPermission,
}));
vi.mock("@/lingodotdev/server", async () => {
  const { createIcuTranslate: createTranslator } =
    await import("@/modules/survey/excel-export/__fixtures__/translate");
  return { getTranslate: (locale: string) => Promise.resolve(createTranslator(locale)) };
});
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => mocks.log) },
}));
vi.mock("@/modules/survey/import/core/open-file-upload", () => ({
  openSurveyFileUpload: mocks.openSurveyFileUpload,
}));

const t = createIcuTranslate("en-US");
const SURVEY = EVERY_TEXT_SURVEY;
const AUTH = { user: { id: "user_1" } } as never;
const REQUEST = new Request("http://localhost/api/internal/surveys/survey/translations/preview", {
  method: "POST",
});

const fileOf = (bytes: Uint8Array) => new File([new Uint8Array(bytes)], "translations.xlsx");

const run = (file: File, surveyId = SURVEY.id) =>
  previewTranslationsOperation({
    req: REQUEST,
    surveyId,
    file,
    authentication: AUTH,
    requestId: "req_1",
    instance: "/api/internal/surveys/[surveyId]/translations/preview",
  });

const jsonOf = async (response: Response) => (await response.json()) as Record<string, unknown>;
const problemCode = async (response: Response) => (await jsonOf(response)).code;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAuthorizedV3Survey.mockResolvedValue({
    survey: SURVEY,
    authResult: { organizationId: "org_1", workspaceId: SURVEY.workspaceId },
    response: null,
    visibility: {},
  });
  mocks.getExternalUrlsPermission.mockResolvedValue(true);
  mocks.openSurveyFileUpload.mockImplementation(async (file: File) =>
    openSurveyImportUploadInProcess(new Uint8Array(await file.arrayBuffer()))
  );
});

describe("previewTranslationsOperation", () => {
  test("parses and returns the workbook's languages, rows, Info and issues", async () => {
    const response = await run(fileOf(writeTranslationsWorkbook({ survey: SURVEY, t, locale: "en-US" })));

    expect(response.status).toBe(200);
    const data = (await jsonOf(response)).data as {
      languages: { code: string; isDefault: boolean }[];
      rows: { locator: string; cells: Record<string, { raw: string; value?: string }> }[];
      info: { surveyId: string; defaultCode: string };
    };
    expect(data.languages).toEqual([
      { code: "en", canonicalCode: "en-US", header: "English (en) — default", column: 1, isDefault: true },
      { code: "de", canonicalCode: "de-DE", header: "German (de)", column: 2, isDefault: false },
    ]);
    expect(data.info).toMatchObject({ surveyId: SURVEY.id, defaultCode: "en" });
    expect(
      data.rows.find((row) => row.locator === "survey > elements[open] > headline")?.cells
    ).toMatchObject({
      en: { raw: "What should we improve?" },
      de: { raw: "Was sollen wir verbessern?" },
    });
  });

  test("raises no warning for empty cells, in rich-text rows or in a new language column", async () => {
    const XLSX = await import("xlsx");
    const book = XLSX.read(writeTranslationsWorkbook({ survey: SURVEY, t, locale: "en-US" }), {
      type: "array",
    });
    const rows = XLSX.utils.sheet_to_json<string[]>(book.Sheets[TRANSLATIONS_SHEET], {
      header: 1,
      raw: false,
      defval: "",
    });
    const headerIndex = rows.findIndex((cells) => cells[0] === "Locator");
    const de = rows[headerIndex].findIndex((cell) => cell.includes("German"));
    // Every German cell empty, and an empty French column added: nothing in either is formatting.
    rows.forEach((cells, index) => {
      if (index <= headerIndex) return;
      cells[de] = "";
      cells.push("");
    });
    rows[headerIndex].push("French (fr-FR)");
    book.Sheets[TRANSLATIONS_SHEET] = XLSX.utils.aoa_to_sheet(rows);
    const edited = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true }));

    const response = await run(fileOf(edited));

    expect(response.status).toBe(200);
    const data = (await jsonOf(response)).data as {
      issues: { code: string }[];
      rows: { cells: Record<string, { raw: string; value?: string }> }[];
    };
    expect(data.issues.map(({ code }) => code)).not.toContain("formatting_stripped");
    expect(data.rows.every((row) => row.cells.de?.raw === "" && row.cells.de.value === undefined)).toBe(true);
  });

  test("sanitizes a rich cell and returns both the file's raw text and the stored value", async () => {
    const bytes = writeTranslationsWorkbook({ survey: SURVEY, t, locale: "en-US" });
    const book = (await import("xlsx")).read(bytes, { type: "array" });
    const rows = (await import("xlsx")).utils.sheet_to_json<string[]>(book.Sheets[TRANSLATIONS_SHEET], {
      header: 1,
      raw: false,
      defval: "",
    });
    const header = rows[0] ?? [];
    const de = header.findIndex((cell) => cell.includes("German"));
    const open = rows.findIndex((row) => row[0] === "survey > welcomeCard > subheader");
    if (open < 0 || de < 0) throw new Error("fixture row missing");
    rows[open][de] = "<p>Schön <script>alert(1)</script><b>da</b></p>";
    book.Sheets[TRANSLATIONS_SHEET] = (await import("xlsx")).utils.aoa_to_sheet(rows);
    const edited = new Uint8Array(
      (await import("xlsx")).write(book, { type: "array", bookType: "xlsx", bookSST: true })
    );

    const response = await run(fileOf(edited));
    expect(response.status).toBe(200);
    const data = (await jsonOf(response)).data as {
      rows: { locator: string; cells: Record<string, { raw: string; value?: string }> }[];
      issues: { code: string; locator?: string }[];
    };
    const cell = data.rows.find((row) => row.locator === "survey > welcomeCard > subheader")?.cells.de;
    expect(cell?.raw).toContain("<script>");
    expect(cell?.value).not.toContain("<script>");
    expect(data.issues).toContainEqual(
      expect.objectContaining({ code: "script_stripped", locator: "survey > welcomeCard > subheader" })
    );
  });

  test("keeps the survey allow-list's formatting and mail links, and strips only what it refuses", async () => {
    const bytes = writeTranslationsWorkbook({ survey: SURVEY, t, locale: "en-US" });
    const book = (await import("xlsx")).read(bytes, { type: "array" });
    const rows = (await import("xlsx")).utils.sheet_to_json<string[]>(book.Sheets[TRANSLATIONS_SHEET], {
      header: 1,
      raw: false,
      defval: "",
    });
    const header = rows[0] ?? [];
    const de = header.findIndex((cell) => cell.includes("German"));
    const open = rows.findIndex((row) => row[0] === "survey > welcomeCard > subheader");
    if (open < 0 || de < 0) throw new Error("fixture row missing");
    rows[open][de] = '<p>Lies die <u>Bedingungen</u> <a href="mailto:hi@example.com">Mail</a></p>';
    book.Sheets[TRANSLATIONS_SHEET] = (await import("xlsx")).utils.aoa_to_sheet(rows);
    const edited = new Uint8Array(
      (await import("xlsx")).write(book, { type: "array", bookType: "xlsx", bookSST: true })
    );

    const response = await run(fileOf(edited));
    expect(response.status).toBe(200);
    const data = (await jsonOf(response)).data as {
      rows: { locator: string; cells: Record<string, { raw: string; value?: string }> }[];
      issues: { code: string; locator?: string }[];
    };
    const cell = data.rows.find((row) => row.locator === "survey > welcomeCard > subheader")?.cells.de;
    const value = cell?.value ?? cell?.raw ?? "";
    expect(value).toContain("<u>");
    expect(value).toContain("mailto:hi@example.com");
    expect(data.issues).not.toContainEqual(
      expect.objectContaining({ code: "formatting_stripped", locator: "survey > welcomeCard > subheader" })
    );
  });

  test("clips a long locator in warnings but keeps it whole on the row", async () => {
    const bytes = writeTranslationsWorkbook({ survey: SURVEY, t, locale: "en-US" });
    const book = (await import("xlsx")).read(bytes, { type: "array" });
    const rows = (await import("xlsx")).utils.sheet_to_json<string[]>(book.Sheets[TRANSLATIONS_SHEET], {
      header: 1,
      raw: false,
      defval: "",
    });
    const header = rows[0] ?? [];
    const de = header.findIndex((cell) => cell.includes("German"));
    const open = rows.findIndex((row) => row[0] === "survey > welcomeCard > subheader");
    if (open < 0 || de < 0) throw new Error("fixture row missing");
    const longLocator = `survey > elements[${"a".repeat(2000)}] > subheader`;
    rows[open][0] = longLocator;
    rows[open][de] = "<div>x</div>";
    book.Sheets[TRANSLATIONS_SHEET] = (await import("xlsx")).utils.aoa_to_sheet(rows);
    const edited = new Uint8Array(
      (await import("xlsx")).write(book, { type: "array", bookType: "xlsx", bookSST: true })
    );

    const response = await run(fileOf(edited));
    expect(response.status).toBe(200);
    const data = (await jsonOf(response)).data as {
      rows: { locator: string }[];
      issues: { code: string; language?: string; locator?: string }[];
    };
    expect(data.rows.find(({ locator }) => locator === longLocator)?.locator).toBe(longLocator);
    const issue = data.issues.find(
      ({ code, language }) => code === "formatting_stripped" && language === "de"
    );
    expect(issue?.locator).toHaveLength(201);
    expect(issue?.locator?.endsWith("…")).toBe(true);
  });

  test("skips a rich cell past the import's tag budget instead of failing the request", async () => {
    const bytes = writeTranslationsWorkbook({ survey: SURVEY, t, locale: "en-US" });
    const book = (await import("xlsx")).read(bytes, { type: "array" });
    const rows = (await import("xlsx")).utils.sheet_to_json<string[]>(book.Sheets[TRANSLATIONS_SHEET], {
      header: 1,
      raw: false,
      defval: "",
    });
    const header = rows[0] ?? [];
    const de = header.findIndex((cell) => cell.includes("German"));
    const open = rows.findIndex((row) => row[0] === "survey > welcomeCard > subheader");
    if (open < 0 || de < 0) throw new Error("fixture row missing");
    rows[open][de] = "<i>".repeat(501);
    book.Sheets[TRANSLATIONS_SHEET] = (await import("xlsx")).utils.aoa_to_sheet(rows);
    const edited = new Uint8Array(
      (await import("xlsx")).write(book, { type: "array", bookType: "xlsx", bookSST: true })
    );

    const response = await run(fileOf(edited));
    expect(response.status).toBe(200);
    const data = (await jsonOf(response)).data as {
      rows: { locator: string; cells: Record<string, unknown> }[];
      issues: { code: string; language?: string }[];
    };
    expect(data.issues).toContainEqual(expect.objectContaining({ code: "cell_too_long", language: "de" }));
    const subheader = data.rows.find((row) => row.locator === "survey > welcomeCard > subheader");
    expect(subheader?.cells).not.toHaveProperty("de");
    expect(subheader?.cells).toHaveProperty("en");
  });

  test("strips links when the plan disallows external URLs but keeps the other formatting", async () => {
    mocks.getExternalUrlsPermission.mockResolvedValue(false);
    const bytes = writeTranslationsWorkbook({ survey: SURVEY, t, locale: "en-US" });
    const book = (await import("xlsx")).read(bytes, { type: "array" });
    const rows = (await import("xlsx")).utils.sheet_to_json<string[]>(book.Sheets[TRANSLATIONS_SHEET], {
      header: 1,
      raw: false,
      defval: "",
    });
    const header = rows[0] ?? [];
    const de = header.findIndex((cell) => cell.includes("German"));
    const open = rows.findIndex((row) => row[0] === "survey > welcomeCard > subheader");
    if (open < 0 || de < 0) throw new Error("fixture row missing");
    rows[open][de] = '<p><u>Bold</u> <a href="https://example.com">link</a></p>';
    book.Sheets[TRANSLATIONS_SHEET] = (await import("xlsx")).utils.aoa_to_sheet(rows);
    const edited = new Uint8Array(
      (await import("xlsx")).write(book, { type: "array", bookType: "xlsx", bookSST: true })
    );

    const response = await run(fileOf(edited));
    expect(response.status).toBe(200);
    const data = (await jsonOf(response)).data as {
      rows: { locator: string; cells: Record<string, { raw: string; value?: string }> }[];
      issues: { code: string; locator?: string; severity?: string }[];
    };
    const cell = data.rows.find((row) => row.locator === "survey > welcomeCard > subheader")?.cells.de;
    expect(cell?.value).toContain("<u>");
    expect(cell?.value).not.toContain("<a");
    expect(data.issues).toContainEqual(
      expect.objectContaining({
        code: "link_stripped",
        severity: "warning",
        locator: "survey > welcomeCard > subheader",
      })
    );
  });

  test("neutralizes markup in a plain field and flags it", async () => {
    const bytes = writeTranslationsWorkbook({ survey: SURVEY, t, locale: "en-US" });
    const book = (await import("xlsx")).read(bytes, { type: "array" });
    const rows = (await import("xlsx")).utils.sheet_to_json<string[]>(book.Sheets[TRANSLATIONS_SHEET], {
      header: 1,
      raw: false,
      defval: "",
    });
    const header = rows[0] ?? [];
    const de = header.findIndex((cell) => cell.includes("German"));
    const open = rows.findIndex((row) => row[0] === "survey > elements[open] > placeholder");
    if (open < 0 || de < 0) throw new Error("fixture row missing");
    rows[open][de] = 'Type <img src=x onerror="alert(1)">';
    book.Sheets[TRANSLATIONS_SHEET] = (await import("xlsx")).utils.aoa_to_sheet(rows);
    const edited = new Uint8Array(
      (await import("xlsx")).write(book, { type: "array", bookType: "xlsx", bookSST: true })
    );

    const response = await run(fileOf(edited));
    expect(response.status).toBe(200);
    const data = (await jsonOf(response)).data as {
      rows: { locator: string; cells: Record<string, { raw: string; value?: string }> }[];
      issues: { code: string; locator?: string }[];
    };
    const cell = data.rows.find((row) => row.locator === "survey > elements[open] > placeholder")?.cells.de;
    expect(cell?.value).toBe("Type");
    expect(data.issues).toContainEqual(
      expect.objectContaining({
        code: "formatting_stripped",
        severity: "warning",
        locator: "survey > elements[open] > placeholder",
      })
    );
  });

  test("refuses a survey Excel export with a specific message", async () => {
    const response = await run(fileOf(writeExcelExport({ survey: SURVEY, t, locale: "en-US" })));

    expect(response.status).toBe(422);
    const body = await jsonOf(response);
    expect(body.code).toBe("translations_file_is_survey_export");
    expect(body.detail).toBe("This is a survey Excel export, not a translations file.");
  });

  test("refuses a translations file that names another survey", async () => {
    const bytes = writeTranslationsWorkbook({ survey: SURVEY, t, locale: "en-US" });
    const book = (await import("xlsx")).read(bytes, { type: "array" });
    const infoRows = (await import("xlsx")).utils.sheet_to_json<string[]>(
      book.Sheets[TRANSLATIONS_INFO_SHEET],
      {
        header: 1,
        raw: false,
        defval: "",
      }
    );
    const row = infoRows.find(([label]) => label === "surveyId");
    if (row) row[1] = "clothersurvey0000000000000";
    book.Sheets[TRANSLATIONS_INFO_SHEET] = (await import("xlsx")).utils.aoa_to_sheet(infoRows);
    const edited = new Uint8Array(
      (await import("xlsx")).write(book, { type: "array", bookType: "xlsx", bookSST: true })
    );

    const response = await run(fileOf(edited));

    expect(response.status).toBe(422);
    expect(await problemCode(response)).toBe("translations_file_from_another_survey");
  });

  test("refuses a file with no default marker with a clean invalid-file error", async () => {
    const bytes = writeTranslationsWorkbook({ survey: SURVEY, t, locale: "en-US" });
    const book = (await import("xlsx")).read(bytes, { type: "array" });
    const rows = (await import("xlsx")).utils.sheet_to_json<string[]>(book.Sheets[TRANSLATIONS_SHEET], {
      header: 1,
      raw: false,
      defval: "",
    });
    if (rows[0]?.[1]) rows[0][1] = "English (en)";
    book.Sheets[TRANSLATIONS_SHEET] = (await import("xlsx")).utils.aoa_to_sheet(rows);
    const edited = new Uint8Array(
      (await import("xlsx")).write(book, { type: "array", bookType: "xlsx", bookSST: true })
    );

    const response = await run(fileOf(edited));

    expect(response.status).toBe(422);
    expect(await problemCode(response)).toBe("translations_file_invalid");
  });

  test("refuses a file that is not an xlsx with 415", async () => {
    const response = await run(new File([new TextEncoder().encode("a,b,c\n1,2,3")], "notes.csv"));

    expect(response.status).toBe(415);
  });

  test("returns the authorization response as it is", async () => {
    mocks.getAuthorizedV3Survey.mockResolvedValue({
      survey: null,
      authResult: null,
      response: new Response(null, { status: 403 }),
    });

    expect(
      (await run(fileOf(writeTranslationsWorkbook({ survey: SURVEY, t, locale: "en-US" })))).status
    ).toBe(403);
    expect(mocks.getAuthorizedV3Survey).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId: SURVEY.id, access: "readWrite" })
    );
    expect(mocks.openSurveyFileUpload).not.toHaveBeenCalled();
  });
});
