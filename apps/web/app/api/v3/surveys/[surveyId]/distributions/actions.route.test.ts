import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { POST as archive } from "./[distributionId]/archive/route";
import { POST as pause } from "./[distributionId]/pause/route";
import { POST as publish } from "./[distributionId]/publish/route";
import { POST as resume } from "./[distributionId]/resume/route";
import { POST as unarchive } from "./[distributionId]/unarchive/route";

const { mockMove, mockAuthenticateRequest } = vi.hoisted(() => ({
  mockMove: vi.fn(),
  mockAuthenticateRequest: vi.fn(),
}));

vi.mock("./lib/operations", () => ({ moveV3SurveyDistribution: mockMove }));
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
const DISTRIBUTION_ID = "cldistribution0000000000a";

const call = (handler: typeof publish, action: string, distributionId = DISTRIBUTION_ID, query = "") =>
  handler(
    new NextRequest(
      `http://localhost/api/v3/surveys/${SURVEY_ID}/distributions/${distributionId}/${action}${query}`,
      { method: "POST", headers: { "x-api-key": "fbk_test" } }
    ),
    { params: Promise.resolve({ surveyId: SURVEY_ID, distributionId }) }
  );

describe("POST /api/v3/surveys/{surveyId}/distributions/{distributionId}/{action}", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthenticateRequest.mockResolvedValue({ apiKeyId: "key_1", workspacePermissions: [] });
    mockMove.mockResolvedValue(Response.json({ data: {} }));
  });

  // Publish, pause and resume change a status and are audited as updates; unarchive restores.
  test.each([
    [publish, "publish", "updated"],
    [pause, "pause", "updated"],
    [resume, "resume", "updated"],
    [archive, "archive", "archived"],
    [unarchive, "unarchive", "restored"],
  ] as const)("the %s route runs its own move with its audit action", async (handler, action, audit) => {
    expect((await call(handler, action)).status).toBe(200);
    expect(mockMove).toHaveBeenCalledWith(
      expect.objectContaining({
        surveyId: SURVEY_ID,
        distributionId: DISTRIBUTION_ID,
        action,
        auditLog: expect.objectContaining({ action: audit, targetType: "distribution" }),
      })
    );
  });

  test("a malformed id or a query parameter is a 400 before the move runs", async () => {
    expect((await call(publish, "publish", "not-a-cuid")).status).toBe(400);
    expect((await call(publish, "publish", DISTRIBUTION_ID, "?force=true")).status).toBe(400);
    expect(mockMove).not.toHaveBeenCalled();
  });
});
