import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AuthorizationError, DatabaseError } from "@formbricks/types/errors";
import { SAME_ORIGIN_HEADERS, readJson } from "@/app/api/v3/lib/test-utils";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  assertCan: vi.fn(),
  getSession: vi.fn(),
  resolveWorkspace: vi.fn(),
  getSurvey: vi.fn(),
  getOrganizationBilling: vi.fn(),
  getResponseFilterValues: vi.fn(),
  resolveFilterValueProperty: vi.fn(),
  applyRateLimit: vi.fn(),
  queueAuditEvent: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can, assertCan: mocks.assertCan }));
vi.mock("@/app/api/v3/lib/workspace-context", () => ({ resolveV3WorkspaceContext: mocks.resolveWorkspace }));
vi.mock("@/lib/survey/service", () => ({ getSurvey: mocks.getSurvey }));
vi.mock("@/lib/response/filter-values", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/response/filter-values")>()),
  getResponseFilterValues: mocks.getResponseFilterValues,
  resolveFilterValueProperty: mocks.resolveFilterValueProperty,
}));
vi.mock("@/modules/survey/lib/survey", () => ({ getOrganizationBilling: mocks.getOrganizationBilling }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@formbricks/database", () => ({ prisma: { $queryRaw: vi.fn() } }));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

const USER_ID = "cluser1111111111111111111";
const ORG_ID = "clorg11111111111111111111";
const WORKSPACE_ID = "clwork1111111111111111111";
const SURVEY_ID = "clsrv11111111111111111111";
const SURVEY = { id: SURVEY_ID, workspaceId: WORKSPACE_ID };
const PROPERTY = { id: "meta.country", source: { column: "meta", path: ["country"] } };
const PAGE = { values: ["Germany", "Georgia"], hasMore: true };

const actor = { type: "user", id: USER_ID };

const getValues = (query: string = `property=meta.country&search=ge&limit=2`, surveyId: string = SURVEY_ID) =>
  GET(
    new NextRequest(`http://localhost/api/internal/surveys/${surveyId}/responses/filter-values?${query}`, {
      headers: SAME_ORIGIN_HEADERS,
    }),
    { params: Promise.resolve({ surveyId }) }
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.assertCan.mockResolvedValue(undefined);
  mocks.resolveWorkspace.mockImplementation((workspaceId: string) =>
    Promise.resolve({ workspaceId, organizationId: ORG_ID })
  );
  mocks.getSurvey.mockResolvedValue(SURVEY);
  mocks.getOrganizationBilling.mockResolvedValue({ plan: "free" });
  mocks.resolveFilterValueProperty.mockReturnValue(PROPERTY);
  mocks.getResponseFilterValues.mockResolvedValue(PAGE);
  mocks.applyRateLimit.mockResolvedValue(undefined);
});

describe("GET /api/internal/surveys/{surveyId}/responses/filter-values", () => {
  test("returns one page of the one property asked for", async () => {
    const response = await getValues();

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await response.json()).data).toEqual(PAGE);
    expect(mocks.resolveFilterValueProperty).toHaveBeenCalledWith(SURVEY, "meta.country");
    expect(mocks.getResponseFilterValues).toHaveBeenCalledOnce();
    expect(mocks.getResponseFilterValues).toHaveBeenCalledWith(SURVEY_ID, PROPERTY, {
      search: "ge",
      limit: 2,
    });
  });

  test("without search or limit, reads the default page unsearched", async () => {
    await getValues(`property=meta.country`);

    expect(mocks.getResponseFilterValues).toHaveBeenCalledWith(SURVEY_ID, PROPERTY, {
      search: "",
      limit: 50,
    });
  });

  test("a property the survey lists no values for answers 422 and reads nothing", async () => {
    mocks.resolveFilterValueProperty.mockReturnValue(null);

    const response = await getValues(`property=status`);

    expect(response.status).toBe(422);
    expect((await readJson(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "property" }),
    ]);
    expect(mocks.getResponseFilterValues).not.toHaveBeenCalled();
  });

  test("asks for survey.response_read on the survey, then read on its workspace", async () => {
    await getValues();

    expect(mocks.can).toHaveBeenCalledWith(actor, "survey.response_read", { type: "survey", id: SURVEY_ID });
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "workspace.read", {
      type: "workspace",
      id: WORKSPACE_ID,
    });
  });

  test("spends the default API budget and writes no audit entry: it is a read", async () => {
    await getValues();

    expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.internal, USER_ID);
    expect(mocks.queueAuditEvent).not.toHaveBeenCalled();
  });

  test("refuses an unauthenticated caller with 401", async () => {
    mocks.getSession.mockResolvedValue(null);

    expect((await getValues()).status).toBe(401);
    expect(mocks.getResponseFilterValues).not.toHaveBeenCalled();
  });

  test("refuses a caller without survey.response_read with 403 and reads nothing", async () => {
    mocks.can.mockResolvedValue(false);

    expect((await getValues()).status).toBe(403);
    expect(mocks.getSurvey).not.toHaveBeenCalled();
    expect(mocks.getResponseFilterValues).not.toHaveBeenCalled();
  });

  test("refuses a caller who can't read the survey's workspace with 403", async () => {
    mocks.assertCan.mockRejectedValue(new AuthorizationError("Not authorized"));

    expect((await getValues()).status).toBe(403);
    expect(mocks.getResponseFilterValues).not.toHaveBeenCalled();
  });

  test("a missing survey answers the same 403 as a forbidden one", async () => {
    mocks.getSurvey.mockResolvedValue(null);

    expect((await getValues()).status).toBe(403);
    expect(mocks.getResponseFilterValues).not.toHaveBeenCalled();
  });

  test("an organization without billing answers 403, as the filter options route does", async () => {
    mocks.getOrganizationBilling.mockResolvedValue(null);

    expect((await getValues()).status).toBe(403);
    expect(mocks.getResponseFilterValues).not.toHaveBeenCalled();
  });

  test.each([
    ["a missing property", ""],
    ["an empty property", `property=`],
    ["a property past its cap", `property=${"a".repeat(301)}`],
    ["a search past its cap", `property=meta.country&search=${"a".repeat(201)}`],
    ["a NULL byte in the property", `property=attribute.%00`],
    ["a NULL byte in the search", `property=meta.country&search=a%00`],
    ["a limit of 0", `property=meta.country&limit=0`],
    ["a limit past the cap", `property=meta.country&limit=101`],
    ["a limit that is not an integer", `property=meta.country&limit=1.5`],
    ["an unknown query parameter", `property=meta.country&offset=10`],
  ])("rejects %s with 400 before any check", async (_name, query) => {
    expect((await getValues(query)).status).toBe(400);
    expect(mocks.can).not.toHaveBeenCalled();
  });

  test("rejects a survey id that is not an id with 400 before any check", async () => {
    expect((await getValues(undefined, "not-an-id")).status).toBe(400);
    expect(mocks.can).not.toHaveBeenCalled();
  });

  test("the caps themselves are accepted", async () => {
    const response = await getValues(`property=${"a".repeat(300)}&search=${"a".repeat(200)}&limit=100`);

    expect(response.status).toBe(200);
  });

  test("a failed read is mapped, not leaked", async () => {
    mocks.getResponseFilterValues.mockRejectedValue(new DatabaseError("connection reset"));

    const response = await getValues();

    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("connection reset");
  });
});
