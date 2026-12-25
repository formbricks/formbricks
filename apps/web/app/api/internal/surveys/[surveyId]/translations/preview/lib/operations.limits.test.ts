import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as XLSX from "xlsx";
import { openSurveyImportUploadInProcess } from "@/modules/survey/import/core/__fixtures__/in-process-upload";
import { EVERY_TEXT_SURVEY } from "@/modules/survey/lib/__fixtures__/every-text-survey";
import { TRANSLATIONS_SHEET } from "@/modules/survey/translations-excel/format";
import { previewTranslationsOperation } from "./operations";

const mocks = vi.hoisted(() => ({
  getAuthorizedV3Survey: vi.fn(),
  getExternalUrlsPermission: vi.fn(),
  openSurveyFileUpload: vi.fn(),
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  /** Set once the first cell is sanitized: the clock then reads past any deadline. */
  clock: { expired: false },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/app/api/v3/surveys/authorization", () => ({
  getAuthorizedV3Survey: mocks.getAuthorizedV3Survey,
}));
vi.mock("@/modules/survey/lib/permission", () => ({
  getExternalUrlsPermission: mocks.getExternalUrlsPermission,
}));
vi.mock("@/lingodotdev/server", async () => {
  const { createIcuTranslate } = await import("@/modules/survey/excel-export/__fixtures__/translate");
  return { getTranslate: (locale: string) => Promise.resolve(createIcuTranslate(locale)) };
});
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => mocks.log) },
}));
vi.mock("@/modules/survey/import/core/open-file-upload", () => ({
  openSurveyFileUpload: mocks.openSurveyFileUpload,
}));
// The real cap takes 20,000 warnings to reach; three is the same boundary on a small sheet.
vi.mock("@/modules/survey/translations-excel/format", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/survey/translations-excel/format")>()),
  TRANSLATIONS_MAX_REPORTED_ISSUES: 3,
}));
vi.mock("@/modules/survey/translations-excel/sanitize", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/survey/translations-excel/sanitize")>();
  return {
    ...actual,
    sanitizeTranslationCell: (...args: Parameters<typeof actual.sanitizeTranslationCell>) => {
      const result = actual.sanitizeTranslationCell(...args);
      mocks.clock.expired = true;
      return result;
    },
  };
});

const SURVEY = EVERY_TEXT_SURVEY;
const HEADER = ["Locator", "English (en) — default", "German (de)"];

const run = (rows: string[][]) => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), TRANSLATIONS_SHEET);
  const bytes = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx", bookSST: true }));
  return previewTranslationsOperation({
    req: new Request("http://localhost/api/internal/surveys/survey/translations/preview", { method: "POST" }),
    surveyId: SURVEY.id,
    file: new File([bytes], "translations.xlsx"),
    authentication: { user: { id: "user_1" } } as never,
    requestId: "req_1",
    instance: "/api/internal/surveys/[surveyId]/translations/preview",
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.clock.expired = false;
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

afterEach(() => {
  vi.restoreAllMocks();
});

describe("previewTranslationsOperation: the preview's limits", () => {
  test("stops reporting warnings at the cap, and still returns every row", async () => {
    // Five rich cells, each past the tag budget: five warnings to report, three allowed.
    const tooManyTags = "<i>".repeat(501);
    const rich = [
      "survey > welcomeCard > headline",
      "survey > welcomeCard > subheader",
      "survey > elements[open] > headline",
      "survey > elements[open] > subheader",
      "survey > endings[end] > headline",
    ];
    const response = await run([HEADER, ...rich.map((locator) => [locator, "Hi", tooManyTags])]);

    expect(response.status).toBe(200);
    const data = ((await response.json()) as { data: { rows: unknown[]; issues: { code: string }[] } }).data;
    expect(data.rows).toHaveLength(5);
    expect(data.issues).toHaveLength(3);
    expect(data.issues.every(({ code }) => code === "cell_too_long")).toBe(true);
  });

  test("refuses a row whose cells run past the deadline, without waiting for the next row", async () => {
    // One row, two cells: a deadline checked only between rows would let it through.
    const now = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => (mocks.clock.expired ? now() + 1e9 : now()));

    const response = await run([HEADER, ["survey > welcomeCard > headline", "Welcome", "Willkommen"]]);

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      invalid_params: [expect.objectContaining({ identifier: "text_size" })],
    });
  });
});
