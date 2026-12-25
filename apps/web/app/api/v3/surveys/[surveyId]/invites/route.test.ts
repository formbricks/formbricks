import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { GET, POST } from "./route";

/**
 * The route files are configuration, and each line is a decision the operation tests can't see because
 * they call past the wrapper: API keys are accepted, the survey id is validated before any read, the list's
 * bracketed filters reach the operation's own parser, and the create is charged by the operation's own
 * budgets rather than the wrapper's v3 limit.
 */
const { mockList, mockCreate, mockGetSession, mockAuthenticateRequest, mockApplyRateLimit } = vi.hoisted(
  () => ({
    mockList: vi.fn(),
    mockCreate: vi.fn(),
    mockGetSession: vi.fn(),
    mockAuthenticateRequest: vi.fn(),
    mockApplyRateLimit: vi.fn(),
  })
);

vi.mock("./lib/operations", () => ({ listV3SurveyInvites: mockList, createV3SurveyInvites: mockCreate }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mockGetSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: mockAuthenticateRequest }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mockApplyRateLimit }));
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
const url = (surveyId = SURVEY_ID, query = "") =>
  `http://localhost/api/v3/surveys/${surveyId}/invites${query}`;
const ctx = (surveyId = SURVEY_ID) => ({ params: Promise.resolve({ surveyId }) }) as never;

const LINK_ID = "cllink0000000000000000000";

const post = (body: unknown, surveyId = SURVEY_ID) =>
  POST(
    new NextRequest(url(surveyId), {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "x-api-key": "fbk_test", "Content-Type": "application/json" },
    }),
    ctx(surveyId)
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockGetSession.mockResolvedValue(null);
  mockAuthenticateRequest.mockResolvedValue({ apiKeyId: "key_1", workspacePermissions: [] });
  mockApplyRateLimit.mockResolvedValue(undefined);
  mockList.mockResolvedValue(Response.json({ data: [], meta: {} }));
  mockCreate.mockResolvedValue(Response.json({ data: [] }, { status: 201 }));
});

describe("GET /api/v3/surveys/{surveyId}/invites", () => {
  test("hands the raw query, repeated filters included, to the operation for an API key", async () => {
    const query =
      "?filter[status][in]=opened&filter[externalReference][in]=a,b&filter[externalReference][in]=c";

    const response = await GET(new NextRequest(url(SURVEY_ID, query)), ctx());

    expect(response.status).toBe(200);
    const { surveyId, searchParams }: { surveyId: string; searchParams: URLSearchParams } =
      mockList.mock.calls[0][0];
    expect(surveyId).toBe(SURVEY_ID);
    expect(searchParams.getAll("filter[externalReference][in]")).toEqual(["a,b", "c"]);
  });

  test("rejects a malformed survey id with 400 before the operation runs", async () => {
    const response = await GET(new NextRequest(url("not-a-cuid")), ctx("not-a-cuid"));

    expect(response.status).toBe(400);
    expect(mockList).not.toHaveBeenCalled();
  });

  test("refuses an unauthenticated caller", async () => {
    mockAuthenticateRequest.mockResolvedValue(null);

    const response = await GET(new NextRequest(url(), { headers: SAME_ORIGIN_HEADERS }), ctx());

    expect(response.status).toBe(401);
    expect(mockList).not.toHaveBeenCalled();
  });
});

describe("POST /api/v3/surveys/{surveyId}/invites", () => {
  test("passes the validated body and an audit entry to the operation, uncharged by the v3 call limit", async () => {
    const response = await post({ distributionId: LINK_ID, invites: [{ externalReference: "crm-1" }] });

    expect(response.status).toBe(201);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        surveyId: SURVEY_ID,
        body: expect.objectContaining({ distributionId: LINK_ID, invites: [{ externalReference: "crm-1" }] }),
        auditLog: expect.objectContaining({ action: "created", targetType: "surveyInvite" }),
      })
    );
    expect(mockApplyRateLimit).not.toHaveBeenCalled();
  });

  test("rejects a NULL byte anywhere in the body, a missing distribution, an unknown body key and a query parameter with 400", async () => {
    expect(
      (await post({ distributionId: LINK_ID, invites: [{ externalReference: "crm\u0000" }] })).status
    ).toBe(400);
    expect((await post({ invites: [{ externalReference: "crm-1" }] })).status).toBe(400);
    expect((await post({ invites: [], extra: true })).status).toBe(400);
    const withQuery = await POST(
      new NextRequest(url(SURVEY_ID, "?dryRun=true"), {
        method: "POST",
        body: JSON.stringify({ invites: [{}] }),
        headers: { "x-api-key": "fbk_test", "Content-Type": "application/json" },
      }),
      ctx()
    );
    expect(withQuery.status).toBe(400);
    expect(mockCreate).not.toHaveBeenCalled();
  });
});
