import { vi } from "vitest";
import {
  openSurveyImportUploadInProcess,
  openedUploads,
} from "@/modules/survey/import/core/__fixtures__/in-process-upload";
import type { TSurveyImportResult } from "@/modules/survey/import/core/lane";
import { type TRunQsfImportParams } from "@/modules/survey/import/qsf/pipeline";
import { streamSurveyImport } from "../operations";

const mocks = vi.hoisted(() => ({
  requireV3WorkspaceAccess: vi.fn(),
  applyRateLimit: vi.fn(),
  assertOrganizationAIConfigured: vi.fn(),
  runQsfImport: vi.fn(),
  prepareQsfImport: vi.fn(),
  readFormbricksFile: vi.fn(),
  previewFormbricksFileImport: vi.fn(),
  runDocumentImport: vi.fn(),
  findFormbricksFileMatch: vi.fn(),
  realPrepareQsfImport:
    undefined as unknown as typeof import("@/modules/survey/import/qsf/prepare").prepareQsfImport,
  realReadFormbricksFile:
    undefined as unknown as typeof import("@/modules/survey/formbricks-file/read").readFormbricksFile,
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const aiTimeoutEnv = vi.hoisted(() => ({ multiplier: 1 }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...original,
    env: {
      ...original.env,
      get AI_TIMEOUT_MULTIPLIER() {
        return aiTimeoutEnv.multiplier;
      },
    },
  };
});
vi.mock("@/app/api/v3/lib/auth", () => ({
  requireV3WorkspaceAccess: mocks.requireV3WorkspaceAccess,
  getV3AuthorizationActor: (authentication: { user?: { id?: string } }) =>
    authentication?.user?.id ? { type: "user", id: authentication.user.id } : null,
}));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/app/api/v3/surveys/lib/operations", () => ({
  getSessionUserId: (authentication: { user?: { id?: string } }) => authentication?.user?.id ?? null,
}));
vi.mock("@/lib/ai/service", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertOrganizationAIConfigured: mocks.assertOrganizationAIConfigured,
}));
// Vitest cannot start the app's worker, so the upload is read in this thread, across the same
// boundary (`upload-thread.test.ts` runs the real thread).
vi.mock("@/modules/survey/import/core/upload-thread", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/survey/import/core/upload-thread")>()),
  openSurveyImportUpload: (
    bytes: Uint8Array,
    options?: import("@/modules/survey/import/core/upload-thread").TOpenSurveyImportUploadOptions
  ) => openSurveyImportUploadInProcess(bytes, options),
}));
// The real readers run, behind spies a test can make fail; only the AI-backed part is replaced.
vi.mock("@/modules/survey/import/qsf/prepare", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/modules/survey/import/qsf/prepare")>();
  mocks.realPrepareQsfImport = original.prepareQsfImport;
  return { ...original, prepareQsfImport: mocks.prepareQsfImport };
});
vi.mock("@/modules/survey/formbricks-file/read", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/modules/survey/formbricks-file/read")>();
  mocks.realReadFormbricksFile = original.readFormbricksFile;
  return { ...original, readFormbricksFile: mocks.readFormbricksFile };
});
vi.mock("@/modules/survey/import/qsf/pipeline", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/survey/import/qsf/pipeline")>()),
  runQsfImport: mocks.runQsfImport,
}));
// The document lanes' readers run; their AI-backed part, and its naming against the database, is the
// integration suite's.
vi.mock("@/modules/survey/import/document/pipeline", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/survey/import/document/pipeline")>()),
  runDocumentImport: mocks.runDocumentImport,
}));
// The Formbricks file lane's preview reads the database; its seam is the integration suite.
vi.mock("@/modules/survey/formbricks-file/import", () => ({
  previewFormbricksFileImport: mocks.previewFormbricksFileImport,
}));
vi.mock("@/modules/survey/formbricks-file/update", () => ({
  findFormbricksFileMatch: mocks.findFormbricksFileMatch,
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => mocks.log), error: vi.fn(), warn: vi.fn() },
}));

export const INSTANCE = "/api/internal/surveys/import/stream";

/** A marker that must never reach a log line or an error event: it stands for the file's questions. */
export const FILE_CONTENT_MARKER = "Q1-secret-wording-from-the-file";

export const body = {
  workspaceId: "clxx1234567890123456789012",
  fileName: "onboarding.qsf",
  qsf: {
    SurveyEntry: { SurveyName: "Onboarding", SurveyLanguage: "EN" },
    SurveyElements: [
      {
        Element: "SQ",
        PrimaryAttribute: "QID1",
        Payload: { QuestionText: FILE_CONTENT_MARKER, QuestionType: "TE" },
      },
      { Element: "BL", Payload: [{ ID: "BL_1", BlockElements: [{ Type: "Question", QuestionID: "QID1" }] }] },
      { Element: "FL", Payload: { Flow: [{ Type: "Block", ID: "BL_1" }] } },
    ],
  },
};

export const importResult: TSurveyImportResult = {
  payload: { workspaceId: body.workspaceId, name: "Onboarding (imported)" } as never,
  report: {
    source: { kind: "qsf", fileName: "onboarding.qsf" },
    summary: {
      blocks: 1,
      questions: 1,
      languages: ["en-US"],
      logicRules: 0,
      importedLogicRules: 0,
      hiddenFields: 0,
    },
    issues: [],
  },
  usage: { inputTokens: 1200, outputTokens: 300 },
};

/** An uploaded file, as the route hands it over: a name and a part type the import never trusts. */
export const upload = (content: BlobPart, name = body.fileName, type = "application/octet-stream") =>
  new File([content], name, { type });

export const importFile = (file: File, signal?: AbortSignal) =>
  streamSurveyImport({
    req: new Request("http://localhost/api/internal/surveys/import/stream", { method: "POST", signal }),
    authentication: { user: { id: "user_1" } } as never,
    workspaceId: body.workspaceId,
    file,
    requestId: "req_1",
    instance: INSTANCE,
  });

export const call = (signal?: AbortSignal, qsf: Record<string, unknown> = body.qsf) =>
  importFile(upload(JSON.stringify(qsf)), signal);

export const readEvents = async (response: Response) =>
  (await response.text())
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { type: string; [key: string]: unknown });

/** Every argument any log call received, flattened, to search for leaked file content. */
export const allLogged = () =>
  JSON.stringify([...mocks.log.info.mock.calls, ...mocks.log.warn.mock.calls, ...mocks.log.error.mock.calls]);

export const resetOperationsMocks = () => {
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
  mocks.runQsfImport.mockImplementation(({ onProgress }: TRunQsfImportParams) => {
    onProgress("ai");
    onProgress("assembling");
    return Promise.resolve(importResult);
  });
};

export { aiTimeoutEnv, mocks };
