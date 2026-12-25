import { beforeEach, vi } from "vitest";
import { OperationNotAllowedError } from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { createIcuTranslate } from "@/modules/survey/excel-export/__fixtures__/translate";
import { writeExcelExport } from "@/modules/survey/excel-export/write";
import { openSurveyImportUploadInProcess } from "@/modules/survey/import/core/__fixtures__/in-process-upload";
import { EVERY_TEXT_SURVEY } from "@/modules/survey/lib/__fixtures__/every-text-survey";
import { streamSurveyImport } from "../operations";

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
  getTranslate: (locale: string) => Promise.resolve(createIcuTranslate(locale)),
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
export const WORKSPACE_ID = "clworkspace00000000000001";
export const t = createIcuTranslate("en-US");
export const UPDATED_AT = new Date("2026-11-06T10:00:00.000Z");
export const SURVEY = {
  ...EVERY_TEXT_SURVEY,
  workspaceId: WORKSPACE_ID,
  updatedAt: UPDATED_AT,
  archivedAt: null,
} as unknown as TSurvey;
export const VISIBILITY = { access: "test-visibility" };
const DRAFT = { name: "Every text", blocks: [], languages: [] };
export const MATCH = { surveyId: SURVEY.id, name: SURVEY.name, updateRefusal: [] };
/** What the AI gate answers in these tests: reaching it is what shows the document lane was taken. */
export const AI_GATE_CODE = "ai_features_not_enabled";

export const importFile = (file: File) =>
  streamSurveyImport({
    req: new Request(`http://localhost${INSTANCE}`, { method: "POST" }),
    authentication: { user: { id: "user_1" } } as never,
    workspaceId: WORKSPACE_ID,
    file,
    requestId: "req_1",
    instance: INSTANCE,
  });

export const sheetFile = (bytes: Uint8Array, name = "Every text.xlsx") =>
  new File([new Uint8Array(bytes)], name);
export const exportOf = (survey: TSurvey) => sheetFile(writeExcelExport({ survey, t, locale: "en-US" }));

export const found = (survey: TSurvey, hasResponses = false) => ({ survey, hasResponses });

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

export { mocks };
