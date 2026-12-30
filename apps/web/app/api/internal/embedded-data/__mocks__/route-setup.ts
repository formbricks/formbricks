import { NextRequest } from "next/server";
import { beforeEach, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { type TEmbeddedDataUsage } from "@/modules/embedded-data/types";
import { POST as PROMOTE } from "../[embeddedDataId]/promotion/route";
import { DELETE, PATCH } from "../[embeddedDataId]/route";
import { POST as CREATE } from "../route";

const mocks = vi.hoisted(() => ({
  assertCan: vi.fn(),
  can: vi.fn(),
  getSession: vi.fn(),
  resolveWorkspace: vi.fn(),
  getOrganizationId: vi.fn(),
  applyRateLimit: vi.fn(),
  queueAuditEvent: vi.fn<typeof import("@/modules/ee/audit-logs/lib/handler").queueAuditEvent>(),
  getUserVisibleSurveyWhere: vi.fn(),
  library: {
    getSharedEmbeddedData: vi.fn(),
    getEmbeddedDataUsage: vi.fn(),
    getSharedEmbeddedDataWithUsage: vi.fn(),
    getSurveyEmbeddedField: vi.fn(),
    getEmbeddedDataWorkspaceId: vi.fn(),
    getSharedEmbeddedDataById: vi.fn(),
    getLocalEmbeddedDataById: vi.fn(),
    createSharedEmbeddedData: vi.fn(),
    updateSharedEmbeddedData: vi.fn(),
    deleteSharedEmbeddedData: vi.fn(),
    promoteEmbeddedDataToShared: vi.fn(),
  },
}));

vi.mock("@/lib/authorization", () => ({ assertCan: mocks.assertCan, can: mocks.can }));
vi.mock("@/app/api/v3/lib/workspace-context", () => ({ resolveV3WorkspaceContext: mocks.resolveWorkspace }));
vi.mock("@/lib/utils/helper", () => ({ getOrganizationIdFromWorkspaceId: mocks.getOrganizationId }));
vi.mock("@/modules/embedded-data/lib/library", () => mocks.library);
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
export const FIELD_ID = "clfield111111111111111111";
export const CREATED_AT = new Date("2026-10-01T10:00:00.000Z");

export const row = (overrides: Record<string, unknown> = {}) => ({
  id: FIELD_ID,
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
  key: "plan_tier",
  name: "Plan tier",
  description: null,
  source: "ingested",
  dataType: "string",
  defaultValue: null,
  locked: false,
  surveyId: null,
  workspaceId: WORKSPACE_ID,
  ...overrides,
});

export const USAGE_ITEMS: TEmbeddedDataUsage = {
  surveys: [{ id: "clsurv1111111111111111111", name: "Onboarding", status: "inProgress" }],
  hiddenSurveyCount: 1,
};
export const VISIBLE_SURVEY_WHERE = { OR: [{ visibility: "workspace" }] };

type TRequestOptions = { headers?: Record<string, string> };

export const request = (method: string, url: string, body?: unknown, { headers }: TRequestOptions = {}) =>
  new NextRequest(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...SAME_ORIGIN_HEADERS,
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

export const base = "http://localhost/api/internal/embedded-data";
export const fieldProps = (id = FIELD_ID) => ({ params: Promise.resolve({ embeddedDataId: id }) }) as never;
export const noProps = { params: Promise.resolve({}) } as never;
export const create = (body: unknown, workspaceId = WORKSPACE_ID, options?: TRequestOptions) =>
  CREATE(request("POST", `${base}?workspaceId=${workspaceId}`, body, options), noProps);
export const update = (body: unknown, id = FIELD_ID) =>
  PATCH(request("PATCH", `${base}/${id}`, body), fieldProps(id));
export const remove = (id = FIELD_ID, options?: TRequestOptions) =>
  DELETE(request("DELETE", `${base}/${id}`, undefined, options), fieldProps(id));
export const promote = (body: unknown, id = FIELD_ID) =>
  PROMOTE(request("POST", `${base}/${id}/promotion`, body), fieldProps(id));
export const lastAudit = () => mocks.queueAuditEvent.mock.calls.at(-1)?.[0];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.assertCan.mockResolvedValue(undefined);
  mocks.can.mockResolvedValue(true);
  mocks.resolveWorkspace.mockImplementation((workspaceId: string) =>
    Promise.resolve({
      workspaceId,
      organizationId: ORG_ID,
    })
  );
  mocks.getOrganizationId.mockResolvedValue(ORG_ID);
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.library.getEmbeddedDataWorkspaceId.mockResolvedValue(WORKSPACE_ID);
  mocks.library.getSharedEmbeddedData.mockResolvedValue([{ ...row(), surveyCount: 2 }]);
  mocks.library.getEmbeddedDataUsage.mockResolvedValue(USAGE_ITEMS);
  mocks.getUserVisibleSurveyWhere.mockResolvedValue(VISIBLE_SURVEY_WHERE);
  mocks.library.getSharedEmbeddedDataById.mockResolvedValue(row());
  mocks.library.getLocalEmbeddedDataById.mockResolvedValue(
    row({ key: null, surveyId: "clsurv1111111111111111111" })
  );
  mocks.library.createSharedEmbeddedData.mockResolvedValue(row());
  mocks.library.updateSharedEmbeddedData.mockResolvedValue(row({ name: "Renamed" }));
  mocks.library.deleteSharedEmbeddedData.mockResolvedValue(row());
  mocks.library.promoteEmbeddedDataToShared.mockResolvedValue(row());
});

export { mocks };
