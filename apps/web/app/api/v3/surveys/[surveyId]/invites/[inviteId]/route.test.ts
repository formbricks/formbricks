import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { DELETE, GET, PATCH } from "./route";

/**
 * The wiring the operation tests call past: API keys are accepted, both ids are validated before any read,
 * a query parameter is a 400, and each write carries the audit entry its operation fills in.
 */
const { mockGet, mockUpdate, mockDelete, mockAuthenticateRequest } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockUpdate: vi.fn(),
  mockDelete: vi.fn(),
  mockAuthenticateRequest: vi.fn(),
}));

vi.mock("../lib/operations", () => ({
  getV3SurveyInvite: mockGet,
  updateV3SurveyInvite: mockUpdate,
  deleteV3SurveyInvite: mockDelete,
}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: vi.fn().mockResolvedValue(null) }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: mockAuthenticateRequest }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: vi.fn((action: string, targetType: string) => ({ action, targetType })),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })) },
}));

const SURVEY_ID = "clsurvey0000000000000000a";
const INVITE_ID = "clinvite00000000000000000";
const url = (inviteId = INVITE_ID, query = "") =>
  `http://localhost/api/v3/surveys/${SURVEY_ID}/invites/${inviteId}${query}`;
const ctx = (inviteId = INVITE_ID) =>
  ({ params: Promise.resolve({ surveyId: SURVEY_ID, inviteId }) }) as never;
const request = (method: string, { inviteId = INVITE_ID, query = "", body }: Record<string, unknown> = {}) =>
  new NextRequest(url(inviteId as string, query as string), {
    method,
    headers: { "x-api-key": "fbk_test", "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mockAuthenticateRequest.mockResolvedValue({ apiKeyId: "key_1", workspacePermissions: [] });
  mockGet.mockResolvedValue(Response.json({ data: {} }));
  mockUpdate.mockResolvedValue(Response.json({ data: {} }));
  mockDelete.mockResolvedValue(new Response(null, { status: 204 }));
});

describe("/api/v3/surveys/{surveyId}/invites/{inviteId}", () => {
  test("GET passes both ids to the operation for an API key", async () => {
    expect((await GET(request("GET"), ctx())).status).toBe(200);
    expect(mockGet).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId: SURVEY_ID, inviteId: INVITE_ID })
    );
  });

  test("PATCH passes the body and an `updated` audit entry", async () => {
    const response = await PATCH(request("PATCH", { body: { expiresAt: null } }), ctx());

    expect(response.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        inviteId: INVITE_ID,
        body: { expiresAt: null },
        auditLog: expect.objectContaining({ action: "updated", targetType: "surveyInvite" }),
      })
    );
  });

  test("DELETE passes a `deleted` audit entry", async () => {
    expect((await DELETE(request("DELETE"), ctx())).status).toBe(204);
    expect(mockDelete).toHaveBeenCalledWith(
      expect.objectContaining({ auditLog: expect.objectContaining({ action: "deleted" }) })
    );
  });

  test("a malformed invite id, a query parameter or a NULL byte in the body is a 400 before any operation", async () => {
    expect((await GET(request("GET", { inviteId: "not-a-cuid" }), ctx("not-a-cuid"))).status).toBe(400);
    expect((await GET(request("GET", { query: "?expand=survey" }), ctx())).status).toBe(400);
    expect((await DELETE(request("DELETE", { query: "?force=true" }), ctx())).status).toBe(400);
    expect(
      (await PATCH(request("PATCH", { body: { embeddedData: { plan: "pro\u0000" } } }), ctx())).status
    ).toBe(400);
    expect(mockGet).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });
});
