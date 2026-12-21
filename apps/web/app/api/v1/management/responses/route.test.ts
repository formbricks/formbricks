import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TResponse } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { resolveBodyIds } from "@/app/api/v1/management/lib/workspace-resolver";
import { sendToPipeline } from "@/app/lib/pipelines";
import { can } from "@/lib/authorization";
import { isSurveyVisibilityReady } from "@/lib/authzed/scope-readiness";
import { getSurvey } from "@/lib/survey/service";
import { createResponseWithQuotaEvaluation, getQuestionCodesBySurveyId, getResponses } from "./lib/response";
import { GET, POST } from "./route";

/**
 * `withV1ApiWrapper` is reduced to its handler: authentication, rate limiting and audit logging are
 * orthogonal to the survey-visibility boundary this file proves for API keys (ENG-3282). The real
 * `canApiKeyReachSurveyResource` runs, over a stubbed readiness marker and `can`.
 */
vi.mock("@/app/lib/api/with-api-logging", () => ({
  withV1ApiWrapper: ({ handler }: { handler: unknown }) => handler,
}));
vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));
vi.mock("@/lib/authzed/scope-readiness", () => ({ isSurveyVisibilityReady: vi.fn() }));
vi.mock("@/lib/survey/service", () => ({ getSurvey: vi.fn() }));
vi.mock("@/app/api/v1/management/lib/workspace-resolver", () => ({ resolveBodyIds: vi.fn() }));
vi.mock("@/app/lib/pipelines", () => ({ sendToPipeline: vi.fn() }));
vi.mock("@/lib/workspace/service", () => ({
  getWorkspaceLegacyStoragePrefixes: vi.fn(() => Promise.resolve([])),
}));
vi.mock("@/modules/storage/utils", () => ({
  resolveStorageUrlsInObject: vi.fn(<T>(value: T) => value),
  validateClientFileUploads: vi.fn(() => true),
}));
vi.mock("@/modules/api/lib/validation", () => ({
  formatValidationErrorsForV1Api: vi.fn(),
  validateResponseData: vi.fn(() => null),
}));
vi.mock("./lib/response", () => ({
  createResponseWithQuotaEvaluation: vi.fn(),
  getQuestionCodesBySurveyId: vi.fn(),
  getResponses: vi.fn(),
  getResponsesByWorkspaceIds: vi.fn(),
}));

const workspaceId = "clxworkspace00000000000001";
const surveyId = "clxsurvey0000000000000001";
const apiKey = { apiKeyId: "key_1", workspacePermissions: [], organizationId: "org_1" };
const survey = {
  id: surveyId,
  workspaceId,
  blocks: [],
  questions: [],
  isAnonymizeResponsesEnabled: false,
} as unknown as TSurvey;
const created = { id: "response_1", surveyId, finished: false } as unknown as TResponse;

type THandler = (args: object) => Promise<{ response: Response }>;

const post = (extra: Record<string, unknown> = {}) =>
  (POST as unknown as THandler)({
    req: new Request("http://localhost/api/v1/management/responses", {
      method: "POST",
      body: JSON.stringify({ surveyId, finished: false, data: {}, ...extra }),
    }),
    authentication: apiKey,
  });

const get = (query = "") => {
  const url = `http://localhost/api/v1/management/responses?surveyId=${surveyId}${query}`;
  return (GET as unknown as THandler)({
    req: Object.assign(new Request(url), { nextUrl: new URL(url) }),
    authentication: apiKey,
  });
};

/** A key with every workspace permission, whose survey-level answer is `surveyAllowed`. */
const actAsKey = (surveyAllowed: boolean) =>
  vi
    .mocked(can)
    .mockImplementation((_actor, _action, resource) =>
      Promise.resolve(resource.type === "survey" ? surveyAllowed : true)
    );

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isSurveyVisibilityReady).mockResolvedValue(true);
  vi.mocked(getSurvey).mockResolvedValue(survey);
  vi.mocked(getResponses).mockResolvedValue([]);
  vi.mocked(getQuestionCodesBySurveyId).mockResolvedValue(new Map());
  vi.mocked(createResponseWithQuotaEvaluation).mockResolvedValue(created);
  vi.mocked(resolveBodyIds).mockImplementation((body) =>
    Promise.resolve({
      ok: true,
      body: { ...body, workspaceId },
      alreadyAuthorized: false,
    })
  );
});

describe("POST /api/v1/management/responses survey visibility", () => {
  test("refuses a key with workspace write that cannot reach the survey, with GET's unauthorized body", async () => {
    actAsKey(false);

    const { response } = await post();
    const { response: getResponse } = await get();

    expect(response.status).toBe(getResponse.status);
    expect(await response.json()).toEqual(await getResponse.json());
    expect(createResponseWithQuotaEvaluation).not.toHaveBeenCalled();
    expect(sendToPipeline).not.toHaveBeenCalled();
    expect(can).toHaveBeenCalledWith({ type: "apiKey", id: "key_1" }, "survey.write", {
      type: "survey",
      id: surveyId,
    });
  });

  test("creates the response when the key can write the survey", async () => {
    actAsKey(true);

    const { response } = await post();

    expect(response.status).toBe(200);
    // The survey the route loaded goes along, so quota evaluation doesn't read it again (ENG-7972).
    expect(createResponseWithQuotaEvaluation).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId, workspaceId }),
      survey
    );
  });

  test("keeps only a two-letter code for the country a caller sets", async () => {
    actAsKey(true);

    await post({ meta: { country: "<b>Germany</b>", source: "api" } });
    await post({ meta: { country: "de" } });

    expect(vi.mocked(createResponseWithQuotaEvaluation).mock.calls[0][0].meta).toEqual({ source: "api" });
    expect(vi.mocked(createResponseWithQuotaEvaluation).mock.calls[1][0].meta).toEqual({ country: "DE" });
  });

  test("denies survey access even before graph readiness", async () => {
    vi.mocked(isSurveyVisibilityReady).mockResolvedValue(false);
    actAsKey(false);

    const { response } = await post();

    expect(response.status).toBe(401);
    expect(can).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      type: "survey",
      id: surveyId,
    });
  });
});

describe("GET /api/v1/management/responses question codes", () => {
  test("carries dataByQuestionCode like the webhook body, so a Zapier test sample shows the keys", async () => {
    actAsKey(true);
    vi.mocked(getResponses).mockResolvedValue([
      { id: "r1", surveyId, data: { el1: "Yes" } },
      { id: "r2", surveyId, data: {} },
    ] as unknown as TResponse[]);
    vi.mocked(getQuestionCodesBySurveyId).mockResolvedValue(
      new Map([[surveyId, { el1: "nps", el2: "why" }]])
    );

    const { response } = await get();
    const body = (await response.json()) as {
      data: { data: unknown; dataByQuestionCode: Record<string, unknown> }[];
    };

    expect(getQuestionCodesBySurveyId).toHaveBeenCalledWith([surveyId]);
    expect(body.data[0].data).toEqual({ el1: "Yes" });
    expect(body.data[0].dataByQuestionCode).toEqual({ nps: "Yes", why: null });
    expect(body.data[1].dataByQuestionCode).toEqual({ nps: null, why: null });
  });
});

describe("GET /api/v1/management/responses limit", () => {
  test("answers 400 for a limit above the ceiling instead of clamping it, before any lookup", async () => {
    actAsKey(true);

    const { response } = await get("&limit=1000");

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual(expect.objectContaining({ message: "limit must not exceed 250" }));
    expect(getSurvey).not.toHaveBeenCalled();
    expect(getResponses).not.toHaveBeenCalled();
  });

  test("passes an in-range limit and skip to the loader", async () => {
    actAsKey(true);

    const { response } = await get("&limit=250&skip=10");

    expect(response.status).toBe(200);
    expect(getResponses).toHaveBeenCalledWith(surveyId, 250, 10);
  });
});
