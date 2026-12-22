import { mockValidateFileUploads } from "../__mocks__/storage-utils";
import { beforeEach, vi } from "vitest";

// Exercise response writes with an authorized actor; denial behavior is covered in visibility.test.ts.
vi.mock("@/lib/authzed/scope-readiness", () => ({
  isSurveyVisibilityReady: vi.fn(() => Promise.resolve(false)),
}));
vi.mock("@/lib/authorization", () => ({ can: vi.fn(() => Promise.resolve(true)) }));
vi.mock("server-only", () => ({}));
vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

const {
  mockRequireAccess,
  mockGetSurveyForWrite,
  mockCreate,
  mockUpdate,
  mockReadback,
  mockDispatch,
  mockGetWorkspaceId,
  mockGetScoped,
  mockValidateResponseData,
  mockToResource,
} = vi.hoisted(() => ({
  mockRequireAccess: vi.fn(),
  mockGetSurveyForWrite: vi.fn(),
  mockCreate: vi.fn(),
  mockUpdate: vi.fn(),
  mockReadback: vi.fn(),
  mockDispatch: vi.fn(),
  mockGetWorkspaceId: vi.fn(),
  mockGetScoped: vi.fn(),
  mockValidateResponseData: vi.fn(),
  mockToResource: vi.fn(),
}));

vi.mock("@/app/api/v3/lib/auth", () => ({
  requireV3WorkspaceAccess: mockRequireAccess,
  getV3AuthorizationActor: () => ({ type: "apiKey", id: "key" }),
}));
vi.mock("@/modules/api/lib/validation", () => ({ validateResponseData: mockValidateResponseData }));
vi.mock("@/lib/workspace/service", () => ({ getWorkspaceLegacyStoragePrefixes: () => Promise.resolve([]) }));
vi.mock("../serializers", () => ({
  createV3ResponseSerializer: () => ({ toResource: mockToResource, toListItem: vi.fn() }),
}));
vi.mock("../service", () => ({
  getResponseWorkspaceId: mockGetWorkspaceId,
  getScopedV3Response: mockGetScoped,
  deleteScopedResponse: vi.fn(),
  deleteScopedResponses: vi.fn(),
  listV3ResponseKeysetPage: vi.fn(),
  hydrateV3Responses: vi.fn(),
  countV3Responses: vi.fn(),
  getV3ResponseSurveys: vi.fn(),
}));
vi.mock("../write-service", () => ({
  getSurveyForV3Write: mockGetSurveyForWrite,
  createScopedResponse: mockCreate,
  updateScopedResponse: mockUpdate,
  readbackV3Response: mockReadback,
  dispatchV3ResponsePipeline: mockDispatch,
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }) },
}));

export const WORKSPACE_ID = "clws000000000000000000001";
export const SURVEY_ID = "clsv000000000000000000001";
export const RESPONSE_ID = "clrs000000000000000000001";

export const survey = (over: Record<string, unknown> = {}) => ({
  id: SURVEY_ID,
  name: "NPS",
  workspaceId: WORKSPACE_ID,
  updatedAt: new Date("2026-09-01T10:00:00.000Z"),
  blocks: [
    { id: "blk", name: "Block", elements: [{ id: "q1", type: "openText", headline: { default: "Q1" } }] },
  ],
  questions: [],
  endings: [{ id: "cmp1" }],
  languages: [{ default: true, enabled: true, language: { code: "en" } }],
  embeddedDataLinks: [],
  embeddedFields: [],
  isAnonymizeResponsesEnabled: false,
  ...over,
});

export const row = (over: Record<string, unknown> = {}) => ({
  id: RESPONSE_ID,
  surveyId: SURVEY_ID,
  finished: false,
  data: {},
  variables: {},
  language: null,
  ...over,
});

export const params = {
  authentication: { apiKeyId: "key", workspacePermissions: [] } as never,
  requestId: "req-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireAccess.mockResolvedValue({ workspaceId: WORKSPACE_ID, organizationId: "org-1" });
  mockGetSurveyForWrite.mockResolvedValue(survey());
  mockValidateResponseData.mockReturnValue(null);
  mockValidateFileUploads.mockReturnValue(true);
  mockToResource.mockReturnValue({ id: RESPONSE_ID });
  mockCreate.mockResolvedValue({ ok: true, responseId: RESPONSE_ID });
  mockUpdate.mockResolvedValue({ ok: true, responseId: RESPONSE_ID });
  mockReadback.mockResolvedValue(row());
  mockGetWorkspaceId.mockResolvedValue(WORKSPACE_ID);
  mockGetScoped.mockResolvedValue(row());
});

export {
  mockCreate,
  mockDispatch,
  mockGetScoped,
  mockGetSurveyForWrite,
  mockGetWorkspaceId,
  mockReadback,
  mockRequireAccess,
  mockUpdate,
  mockValidateResponseData,
};
