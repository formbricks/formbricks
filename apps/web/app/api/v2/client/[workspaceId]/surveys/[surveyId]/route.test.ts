import { beforeEach, describe, expect, test, vi } from "vitest";
import { isClientSideApiRoute } from "@/app/middleware/endpoint-validator";
import { isRouteRateLimitedByEnvoy } from "@/modules/core/rate-limit/envoy-rate-limit-coverage";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { GET } from "./route";

/**
 * `withV1ApiWrapper` is reduced to its handler, as in the environment route's test; the last test below
 * proves the wrapper, not Envoy, rate-limits this path. Redis is a map with the TTL each entry was set with.
 */
const mocks = vi.hoisted(() => ({
  getAppSurveyData: vi.fn(),
  resolveClientApiIds: vi.fn(),
  redis: new Map<string, { value: unknown; ttlMs: number }>(),
}));

vi.mock("@/app/lib/api/with-api-logging", () => ({
  withV1ApiWrapper: ({ handler }: { handler: unknown }) => handler,
}));
vi.mock("@/app/api/v1/client/[workspaceId]/environment/lib/app-survey-data", () => ({
  getAppSurveyData: mocks.getAppSurveyData,
}));
vi.mock("@/lib/utils/resolve-client-id", () => ({ resolveClientApiIds: mocks.resolveClientApiIds }));
vi.mock("@/lib/cache", () => ({
  cache: {
    withCacheNullable: async (fn: () => Promise<unknown>, key: string, ttlMs: number) => {
      const entry = mocks.redis.get(key);
      if (entry) return entry.value;
      const value = await fn();
      mocks.redis.set(key, { value, ttlMs });
      return value;
    },
  },
}));
vi.mock("@formbricks/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const workspaceId = "clworkspace000000000000001";
const legacyEnvironmentId = "cllegacyenv00000000000001";
const surveyId = "clsurveytarget00000000001";
const survey = { id: surveyId, name: "placeholder", workspaceOverwrites: { placement: "center" } };

const callGet = async (ids: { workspaceId?: string; surveyId?: string } = {}) => {
  const params = { workspaceId, surveyId, ...ids };
  const handler = GET as unknown as (args: {
    req: Request;
    props: { params: Promise<{ workspaceId: string; surveyId: string }> };
  }) => Promise<{ response: Response }>;
  const { response } = await handler({
    req: new Request(
      `https://app.formbricks.test/api/v2/client/${params.workspaceId}/surveys/${params.surveyId}`
    ),
    props: { params: Promise.resolve(params) },
  });
  return response;
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.redis.clear();
  mocks.resolveClientApiIds.mockImplementation((id: string) =>
    Promise.resolve(id === workspaceId || id === legacyEnvironmentId ? { workspaceId } : null)
  );
  mocks.getAppSurveyData.mockResolvedValue(survey);
});

describe("GET /api/v2/client/[workspaceId]/surveys/[surveyId]", () => {
  test("returns the survey as the environment response carries it, legacy alias included", async () => {
    const response = await callGet();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: { ...survey, projectOverwrites: survey.workspaceOverwrites },
    });
    expect(mocks.getAppSurveyData).toHaveBeenCalledWith(workspaceId, surveyId);
  });

  test("is cached at the CDN and in the browser like the environment response", async () => {
    const response = await callGet();

    expect(response.headers.get("Cache-Control")).toBe(
      "public, s-maxage=60, max-age=60, stale-while-revalidate=60, stale-if-error=60"
    );
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  test("is cached per survey in Redis for 60 s, so a repeat request reads no database", async () => {
    await callGet();
    await callGet();

    expect(mocks.getAppSurveyData).toHaveBeenCalledTimes(1);
    expect([...mocks.redis]).toEqual([
      [`fb:env:${workspaceId}:survey:${surveyId}`, expect.objectContaining({ ttlMs: 60_000 })],
    ]);
  });

  test("serves the workspace's survey to an Old SDK id, the legacy environment id", async () => {
    const response = await callGet({ workspaceId: legacyEnvironmentId });

    expect(response.status).toBe(200);
    expect(mocks.getAppSurveyData).toHaveBeenCalledWith(workspaceId, surveyId);
  });

  test("answers 404 unless it is an in-progress app survey of the workspace, and caches that too", async () => {
    mocks.getAppSurveyData.mockResolvedValue(null);

    expect((await callGet()).status).toBe(404);
    expect((await callGet()).status).toBe(404);
    expect(mocks.getAppSurveyData).toHaveBeenCalledTimes(1);
  });

  test("answers 404 for an unknown workspace without looking the survey up", async () => {
    const response = await callGet({ workspaceId: "clunknownworkspace0000001" });

    expect(response.status).toBe(404);
    expect(mocks.getAppSurveyData).not.toHaveBeenCalled();
  });

  test.each([
    ["workspace", { workspaceId: "not a cuid" }],
    ["survey", { surveyId: "not a cuid" }],
  ])("answers 400 for a malformed %s id without reading anything", async (_name, ids) => {
    const response = await callGet(ids);

    expect(response.status).toBe(400);
    expect(mocks.resolveClientApiIds).not.toHaveBeenCalled();
    expect(mocks.getAppSurveyData).not.toHaveBeenCalled();
  });

  test("answers 500 without the error's details when the build fails", async () => {
    mocks.getAppSurveyData.mockRejectedValue(new Error("connection string leaked"));

    const response = await callGet();

    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("connection string");
  });

  // The client API wrapper limits a client route by IP (100 a minute) unless Envoy already covers it.
  test("is rate limited by the client API wrapper, with no Envoy rule", () => {
    const pathname = `/api/v2/client/${workspaceId}/surveys/${surveyId}`;

    expect(isClientSideApiRoute(pathname)).toEqual({ isClientSideApi: true, isRateLimited: true });
    expect(isRouteRateLimitedByEnvoy({ pathname, method: "GET", authType: "none" })).toBe(false);
    expect(rateLimitConfigs.api.client).toMatchObject({ interval: 60, allowedPerInterval: 100 });
  });
});
