import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { POST } from "./route";

const { mockRevoke, mockAuthenticateRequest } = vi.hoisted(() => ({
  mockRevoke: vi.fn(),
  mockAuthenticateRequest: vi.fn(),
}));

vi.mock("../../lib/operations", () => ({ revokeV3SurveyInvite: mockRevoke }));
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
const revoke = (inviteId = INVITE_ID, query = "") =>
  POST(
    new NextRequest(`http://localhost/api/v3/surveys/${SURVEY_ID}/invites/${inviteId}/revoke${query}`, {
      method: "POST",
      headers: { "x-api-key": "fbk_test" },
    }),
    { params: Promise.resolve({ surveyId: SURVEY_ID, inviteId }) }
  );

describe("POST /api/v3/surveys/{surveyId}/invites/{inviteId}/revoke", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthenticateRequest.mockResolvedValue({ apiKeyId: "key_1", workspacePermissions: [] });
    mockRevoke.mockResolvedValue(Response.json({ data: {} }));
  });

  test("passes both ids and a `revoked` audit entry to the operation for an API key", async () => {
    expect((await revoke()).status).toBe(200);
    expect(mockRevoke).toHaveBeenCalledWith(
      expect.objectContaining({
        surveyId: SURVEY_ID,
        inviteId: INVITE_ID,
        auditLog: expect.objectContaining({ action: "revoked", targetType: "surveyInvite" }),
      })
    );
  });

  test("a malformed invite id or a query parameter is a 400 before the operation runs", async () => {
    expect((await revoke("not-a-cuid")).status).toBe(400);
    expect((await revoke(INVITE_ID, "?reason=spam")).status).toBe(400);
    expect(mockRevoke).not.toHaveBeenCalled();
  });
});
