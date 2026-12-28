import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { GET as getShares } from "../../response-shares/route";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getSession: vi.fn(),
  applyRateLimit: vi.fn(),
  getDistributionSurvey: vi.fn(),
  getDistribution: vi.fn(),
  getDistributionTimeSeries: vi.fn(),
  getDistributionResponseShares: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can, assertCan: vi.fn() }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: vi.fn() }));
vi.mock("@/modules/distributions/lib/service", () => ({
  getDistributionSurvey: mocks.getDistributionSurvey,
  getDistribution: mocks.getDistribution,
}));
vi.mock("@/modules/distributions/lib/stats", () => ({
  getDistributionTimeSeries: mocks.getDistributionTimeSeries,
  getDistributionResponseShares: mocks.getDistributionResponseShares,
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

const USER_ID = "cluser1111111111111111111";
const SURVEY_ID = "clsurvey11111111111111111";
const DISTRIBUTION_ID = "cldistribution11111111111";
const survey = { id: SURVEY_ID, type: "link" };
const distribution = { id: DISTRIBUTION_ID, isSurveyLink: false, type: "social_post" };
const series = { totals: { opens: 0, responses: 0, completedResponses: 0, completionRate: null }, days: [] };

const readStats = (query = "from=2026-12-01&to=2026-12-07") =>
  GET(
    new NextRequest(
      `http://localhost/api/internal/surveys/${SURVEY_ID}/distributions/${DISTRIBUTION_ID}/stats?${query}`,
      { headers: SAME_ORIGIN_HEADERS }
    ),
    { params: Promise.resolve({ surveyId: SURVEY_ID, distributionId: DISTRIBUTION_ID }) }
  );

const readShares = () =>
  getShares(
    new NextRequest(`http://localhost/api/internal/surveys/${SURVEY_ID}/distributions/response-shares`, {
      headers: SAME_ORIGIN_HEADERS,
    }),
    { params: Promise.resolve({ surveyId: SURVEY_ID }) }
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.getDistributionSurvey.mockResolvedValue(survey);
  mocks.getDistribution.mockResolvedValue(distribution);
  mocks.getDistributionTimeSeries.mockResolvedValue({ ...series, networks: null });
  mocks.getDistributionResponseShares.mockResolvedValue(new Map([[DISTRIBUTION_ID, 100]]));
});

describe("GET /api/internal/surveys/{surveyId}/distributions/{distributionId}/stats", () => {
  test("reads the distribution's numbers for the asked UTC days", async () => {
    const response = await readStats();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      from: "2026-12-01",
      to: "2026-12-07",
      ...series,
      networks: null,
    });
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "survey.read", {
      type: "survey",
      id: SURVEY_ID,
    });
    expect(mocks.getDistributionTimeSeries).toHaveBeenCalledWith({
      survey,
      distribution,
      range: { from: "2026-12-01", to: "2026-12-07" },
    });
  });

  test("refuses a caller who can't read the survey with 403 and reads nothing", async () => {
    mocks.can.mockResolvedValue(false);

    expect((await readStats()).status).toBe(403);
    expect(mocks.getDistributionTimeSeries).not.toHaveBeenCalled();
  });

  test("answers a distribution of another survey as an unknown one, 403", async () => {
    mocks.getDistribution.mockResolvedValue(null);

    expect((await readStats()).status).toBe(403);
    expect(mocks.getDistributionTimeSeries).not.toHaveBeenCalled();
  });

  test.each([
    ["a range longer than a year", "from=2025-01-01&to=2026-12-07"],
    ["a start after the end", "from=2026-12-08&to=2026-12-07"],
    ["a day that doesn't exist", "from=2026-02-30&to=2026-03-01"],
    ["another date format", "from=01.12.2026&to=2026-12-07"],
    ["an unknown parameter", "from=2026-12-01&to=2026-12-07&groupBy=page"],
  ])("rejects %s with 400", async (_name, query) => {
    expect((await readStats(query)).status).toBe(400);
    expect(mocks.getDistributionTimeSeries).not.toHaveBeenCalled();
  });
});

describe("GET /api/internal/surveys/{surveyId}/distributions/response-shares", () => {
  test("lists each distribution's share of the survey's responses", async () => {
    const response = await readShares();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual([{ distributionId: DISTRIBUTION_ID, share: 100 }]);
  });

  test("refuses a caller who can't read the survey with 403", async () => {
    mocks.can.mockResolvedValue(false);

    expect((await readShares()).status).toBe(403);
    expect(mocks.getDistributionResponseShares).not.toHaveBeenCalled();
  });
});
