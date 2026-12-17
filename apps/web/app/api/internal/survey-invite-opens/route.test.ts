import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { PRE_LOGIN_BODY_LIMIT_BYTES } from "@/app/api/internal/lib/limits";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { POST } from "./route";

/**
 * The invite page's call is made by a respondent who is not signed in, so the route takes no session, and
 * its body is bounded before the token reaches any read.
 */
const { mockOpen, mockGetSession, mockApplyRateLimit } = vi.hoisted(() => ({
  mockOpen: vi.fn(),
  mockGetSession: vi.fn(),
  mockApplyRateLimit: vi.fn(),
}));

vi.mock("./lib/operations", () => ({ openSurveyInviteOperation: mockOpen }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mockGetSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mockApplyRateLimit }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })) },
}));

const TOKEN = "abcdefghijklmnopqrstuv";
const open = (body: unknown) =>
  POST(
    new NextRequest("http://localhost/api/internal/survey-invite-opens", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { ...SAME_ORIGIN_HEADERS, "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({}) }
  );

describe("POST /api/internal/survey-invite-opens", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSession.mockResolvedValue(null);
    mockOpen.mockResolvedValue(Response.json({ data: {} }));
  });

  test("opens for a respondent who isn't signed in, unthrottled", async () => {
    expect((await open({ token: TOKEN })).status).toBe(200);
    expect(mockOpen).toHaveBeenCalledWith(expect.objectContaining({ body: { token: TOKEN } }));
    expect(mockGetSession).not.toHaveBeenCalled();
    expect(mockApplyRateLimit).not.toHaveBeenCalled();
  });

  test("refuses an unknown key, a missing token and a body over the pre-login limit before opening", async () => {
    expect((await open({ token: TOKEN, surveyId: "x" })).status).toBe(400);
    expect((await open({})).status).toBe(400);
    expect((await open(JSON.stringify({ token: "a".repeat(PRE_LOGIN_BODY_LIMIT_BYTES) }))).status).toBe(413);
    expect(mockOpen).not.toHaveBeenCalled();
  });
});
