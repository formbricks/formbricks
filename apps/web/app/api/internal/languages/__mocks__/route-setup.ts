import { NextRequest } from "next/server";
import { beforeEach, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { DELETE, PATCH } from "../[languageId]/route";
import { GET as SURVEYS } from "../[languageId]/surveys/route";
import { POST as CREATE } from "../route";

const mocks = vi.hoisted(() => ({
  assertCan: vi.fn(),
  can: vi.fn(),
  getWorkspaceLanguages: vi.fn(),
  getSession: vi.fn(),
  resolveWorkspace: vi.fn(),
  getOrganizationIdFromWorkspaceId: vi.fn(),
  getWorkspaceIdFromLanguageId: vi.fn(),
  applyRateLimit: vi.fn(),
  queueAuditEvent: vi.fn<typeof import("@/modules/ee/audit-logs/lib/handler").queueAuditEvent>(),
  capturePostHogEvent: vi.fn(),
  getUserVisibleSurveyWhere: vi.fn(),
  language: {
    createLanguage: vi.fn(),
    deleteLanguage: vi.fn(),
    getLanguage: vi.fn(),
    getSurveysUsingGivenLanguage: vi.fn(),
    updateLanguage: vi.fn(),
  },
}));

vi.mock("@/lib/authorization", () => ({ assertCan: mocks.assertCan, can: mocks.can }));
vi.mock("@/modules/survey/editor/lib/workspace", () => ({
  getWorkspaceLanguages: mocks.getWorkspaceLanguages,
}));
vi.mock("@/app/api/v3/lib/workspace-context", () => ({ resolveV3WorkspaceContext: mocks.resolveWorkspace }));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: mocks.getOrganizationIdFromWorkspaceId,
  getWorkspaceIdFromLanguageId: mocks.getWorkspaceIdFromLanguageId,
}));
vi.mock("@/lib/language/service", () => mocks.language);
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: mocks.capturePostHogEvent }));
vi.mock("@/lib/survey/visibility/actor-context", () => ({
  getUserVisibleSurveyWhere: mocks.getUserVisibleSurveyWhere,
}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: vi.fn((action: string, targetType: string) => ({
    action,
    targetType,
    status: "failure",
  })),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

export const USER_ID = "cluser1111111111111111111";
export const WORKSPACE_ID = "clwork1111111111111111111";
export const OTHER_WORKSPACE_ID = "clwork2222222222222222222";
export const ORG_ID = "clorg11111111111111111111";
export const LANGUAGE_ID = "cllang1111111111111111111";
export const CREATED_AT = new Date("2026-10-01T10:00:00.000Z");
export const VISIBLE_SURVEY_WHERE = { OR: [{ visibility: "workspace" as const }, { ownerId: USER_ID }] };

export const row = (overrides: Record<string, unknown> = {}) => ({
  id: LANGUAGE_ID,
  code: "de-DE",
  alias: null,
  workspaceId: WORKSPACE_ID,
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
  ...overrides,
});

type TRequestOptions = { headers?: Record<string, string> };

const request = (method: string, url: string, body?: unknown, { headers }: TRequestOptions = {}) =>
  new NextRequest(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...SAME_ORIGIN_HEADERS,
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const base = "http://localhost/api/internal/languages";
const languageProps = (id = LANGUAGE_ID) => ({ params: Promise.resolve({ languageId: id }) }) as never;
const noProps = { params: Promise.resolve({}) } as never;

export const create = (body: unknown, workspaceId = WORKSPACE_ID, options?: TRequestOptions) =>
  CREATE(request("POST", `${base}?workspaceId=${workspaceId}`, body, options), noProps);
export const update = (body: unknown, id = LANGUAGE_ID, options?: TRequestOptions) =>
  PATCH(request("PATCH", `${base}/${id}`, body, options), languageProps(id));
export const remove = (id = LANGUAGE_ID, options?: TRequestOptions) =>
  DELETE(request("DELETE", `${base}/${id}`, undefined, options), languageProps(id));
export const surveys = (id = LANGUAGE_ID) =>
  SURVEYS(request("GET", `${base}/${id}/surveys`), languageProps(id));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.assertCan.mockResolvedValue(undefined);
  mocks.resolveWorkspace.mockImplementation((workspaceId: string) =>
    Promise.resolve({
      workspaceId,
      organizationId: ORG_ID,
    })
  );
  mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue(ORG_ID);
  mocks.getWorkspaceIdFromLanguageId.mockResolvedValue(WORKSPACE_ID);
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.getUserVisibleSurveyWhere.mockResolvedValue(VISIBLE_SURVEY_WHERE);
  mocks.language.createLanguage.mockResolvedValue(row());
  mocks.language.getLanguage.mockResolvedValue(row());
  mocks.language.updateLanguage.mockResolvedValue(row({ alias: "german" }));
  mocks.language.deleteLanguage.mockResolvedValue(row());
  mocks.language.getSurveysUsingGivenLanguage.mockResolvedValue(["Onboarding", "NPS"]);
});

export { mocks };
