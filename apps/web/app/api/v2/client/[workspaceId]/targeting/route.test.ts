import { prisma } from "@/lib/__mocks__/database";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { liveAppSurveyWhere } from "@/app/api/v1/client/[workspaceId]/environment/lib/app-survey-data";
import { getWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { getIsCreativesEnabled } from "@/modules/ee/license-check/lib/utils";
import {
  type TBody,
  callGet,
  feedbackButtonOpening,
  hasSeenSegment,
  project,
  serveWorkspace,
  storedSurvey,
  workspaceId,
} from "./__fixtures__/targeting-route";
import { GET } from "./route";

/**
 * The route runs for real down to the database: Prisma is faked by a workspace whose surveys carry full
 * content, and the fake answers a survey `select` the way Prisma does (only the selected fields, ordered
 * and cut as asked). `withV1ApiWrapper` is reduced to its handler: its rate limit and logging are the
 * shared client ones.
 */
const mocks = vi.hoisted(() => ({
  resolveClientApiIds: vi.fn(),
  getRememberedClientWorkspaceId: vi.fn(),
  cacheGet: vi.fn(),
  cacheSet: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  withV1ApiWrapper: ({ handler }: { handler: unknown }) => handler,
}));
vi.mock("@formbricks/logger", () => ({ logger: mocks.logger }));
vi.mock("@/lib/utils/resolve-client-id", () => ({
  resolveClientApiIds: mocks.resolveClientApiIds,
  getRememberedClientWorkspaceId: mocks.getRememberedClientWorkspaceId,
}));
vi.mock("@/lib/cache", () => ({ cache: { get: mocks.cacheGet, set: mocks.cacheSet } }));
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  IS_RECAPTCHA_CONFIGURED: false,
  POSTHOG_KEY: "",
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsCreativesEnabled: vi.fn(() => Promise.resolve(false)),
}));
vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  getWorkspaceContactDirectory: vi.fn(() => Promise.resolve(null)),
}));
// The dashboard's translator loads locale files; each word here says which locale and key it came from.
vi.mock("@/lingodotdev/server", () => ({
  getTranslate: vi.fn((locale: string) => Promise.resolve((key: string) => `${locale}|${key}`)),
}));
vi.mock("@/modules/survey/link/lib/respondent-custom-css", () => ({
  resolveRespondentCustomCss: vi.fn(() => Promise.resolve({ surveys: new Map(), kits: new Map() })),
}));
vi.mock("@/modules/storage/utils", () => ({
  resolveStorageUrlsInObject: vi.fn((value: unknown) => value),
  resolveStorageUrl: vi.fn((url: string) => `https://app.formbricks.test${url}`),
}));

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-09T10:00:00.000Z") });
  vi.clearAllMocks();
  mocks.resolveClientApiIds.mockResolvedValue({ workspaceId });
  mocks.getRememberedClientWorkspaceId.mockReturnValue(undefined);
  mocks.cacheGet.mockResolvedValue({ ok: true, data: null });
  mocks.cacheSet.mockResolvedValue({ ok: true, data: undefined });
  prisma.survey.findMany.mockResolvedValue([]);
  prisma.creative.findMany.mockResolvedValue([]);
  prisma.workspace.updateMany.mockResolvedValue({ count: 1 });
  serveWorkspace(2);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GET /api/v2/client/[workspaceId]/targeting", () => {
  test("answers in the environment envelope: data, an expiry an hour ahead, and the server time", async () => {
    const body = (await (await callGet()).json()) as TBody;

    expect(body.data.expiresAt).toBe("2026-12-09T11:00:00.000Z");
    expect(body.data.serverTime).toBe("2026-12-09T10:00:00.000Z");
    expect(body.data.data.actionClasses).toEqual([
      { id: "action-1", type: "code", name: "Login completed", key: "login", noCodeConfig: null },
    ]);
    expect(body.data.data.workspace).toEqual({
      id: workspaceId,
      recontactDays: 3,
      clickOutsideClose: true,
      overlay: "none",
      placement: "bottomRight",
      inAppSurveyBranding: true,
      styling: { allowStyleOverwrite: true },
    });
  });

  test("carries only what SDK Core decides on, and no survey content", async () => {
    const body = (await (await callGet()).json()) as TBody;

    expect(body.data.data.surveys[0]).toEqual({
      id: "survey-001",
      triggers: [{ actionClass: { name: "Login completed" } }],
      displayOption: "displayOnce",
      displayIntervalDays: 30,
      displayLimit: null,
      recontactDays: 7,
      displayPercentage: 50,
      delay: 5,
      segment: { id: "segment-1", hasFilters: true },
      languages: [
        { default: true, enabled: true, language: { code: "en-US", alias: null } },
        { default: false, enabled: true, language: { code: "de-DE", alias: "german" } },
      ],
      autoSelectLanguage: true,
      showConditions: { connector: "and", conditions: [] },
      workspaceOverwrites: { placement: "center" },
    });
  });

  test("carries no days for a survey whose option isn't displayOnce, whatever is stored (ADR 0128)", async () => {
    serveWorkspace(1, { edit: (survey) => ({ ...survey, displayOption: "displayMultiple" }) });

    const body = (await (await callGet()).json()) as TBody;

    expect(body.data.data.surveys[0]).toMatchObject({
      displayOption: "displayMultiple",
      displayIntervalDays: null,
    });
  });

  test("sends the Finish later setting only while it is on (ADR 0124)", async () => {
    const finishLaterById: Record<string, unknown> = {
      "survey-000": { enabled: true, duration: "1w" },
      "survey-001": { enabled: false, duration: "1w" },
      "survey-002": null,
    };
    serveWorkspace(3, {
      edit: (survey) => ({ ...survey, finishLater: finishLaterById[survey.id] }),
    });

    const body = (await (await callGet()).json()) as TBody;
    const byId = Object.fromEntries(body.data.data.surveys.map((survey) => [survey.id, survey]));

    expect(byId["survey-000"]).toHaveProperty("finishLater", { enabled: true, duration: "1w" });
    expect(byId["survey-001"]).not.toHaveProperty("finishLater");
    expect(byId["survey-002"]).not.toHaveProperty("finishLater");
  });

  test("lists up to 250 live app surveys, newest first", async () => {
    serveWorkspace(260);

    const body = (await (await callGet()).json()) as TBody;
    const ids = body.data.data.surveys.map((survey) => survey.id);

    expect(ids).toHaveLength(250);
    expect(ids[0]).toBe("survey-259");
    expect(ids[249]).toBe("survey-010");
  });

  test("lists a survey a creative opens past the cap, read only from this workspace's live app surveys", async () => {
    vi.mocked(getIsCreativesEnabled).mockResolvedValueOnce(true);
    serveWorkspace(251, { creatives: [feedbackButtonOpening("survey-000")] });
    prisma.survey.findMany.mockImplementation(((args: { select: Record<string, unknown> }) =>
      Promise.resolve([project(storedSurvey(0), args.select)])) as never);

    const body = (await (await callGet()).json()) as TBody;
    const surveys = body.data.data.surveys;

    expect(surveys).toHaveLength(251);
    expect(surveys.at(-1)).toMatchObject({ id: "survey-000", workspaceOverwrites: { placement: "center" } });
    expect(surveys.at(-1)).not.toHaveProperty("questions");
    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["survey-000"] }, workspaceId, ...liveAppSurveyWhere },
      select: expect.any(Object),
    });
  });

  test("marks a listed survey another survey's segment refers to, so SDK Core refreshes after it", async () => {
    vi.mocked(getWorkspaceContactDirectory).mockResolvedValueOnce({
      id: "directory-1",
      matchingKey: "email",
    } as never);
    prisma.segment.findMany.mockResolvedValue([]);
    // survey-001 shows to people who have seen survey-000.
    serveWorkspace(2, {
      edit: (survey) =>
        survey.id === "survey-001" ? { ...survey, segment: hasSeenSegment("survey-000") } : survey,
    });

    const body = (await (await callGet()).json()) as TBody;
    const byId = Object.fromEntries(body.data.data.surveys.map((survey) => [survey.id, survey]));

    expect(byId["survey-000"].interactionRefresh).toEqual({
      onDisplay: true,
      onResponse: false,
      onFinished: false,
    });
  });

  test("warns when a workspace has more live app surveys than the list holds", async () => {
    serveWorkspace(251);
    await callGet();
    expect(mocks.logger.warn).toHaveBeenCalledWith(
      { workspaceId, limit: 250 },
      "Workspace has more live app surveys than the Targeting list holds"
    );

    mocks.logger.warn.mockClear();
    serveWorkspace(250);
    await callGet();
    expect(mocks.logger.warn).not.toHaveBeenCalled();
  });

  test("is cached like the environment response: 60 s at the CDN and in Redis under its own key", async () => {
    const response = await callGet();

    expect(response.headers.get("Cache-Control")).toBe(
      "public, s-maxage=60, max-age=60, stale-while-revalidate=60, stale-if-error=60"
    );
    expect(mocks.cacheSet).toHaveBeenCalledWith(`fb:env:${workspaceId}:targeting`, expect.anything(), 60_000);
  });

  test("serves a cached list without reading the database", async () => {
    mocks.cacheGet.mockResolvedValue({
      ok: true,
      data: { data: { surveys: [], actionClasses: [], workspace: { id: workspaceId } } },
    });

    const body = (await (await callGet()).json()) as TBody;

    expect(body.data.data.surveys).toEqual([]);
    expect(prisma.workspace.findUnique).not.toHaveBeenCalled();
  });

  // ENG-3703: an id this process resolved before, with its list in Redis, costs no database query.
  test("serves a warm list for an id resolved before without looking the workspace up", async () => {
    mocks.getRememberedClientWorkspaceId.mockReturnValue(workspaceId);
    mocks.cacheGet.mockResolvedValue({
      ok: true,
      data: { data: { surveys: [], actionClasses: [], workspace: { id: workspaceId } } },
    });

    const response = await callGet();

    expect(response.status).toBe(200);
    expect(mocks.cacheGet).toHaveBeenCalledWith(`fb:env:${workspaceId}:targeting`);
    expect(mocks.resolveClientApiIds).not.toHaveBeenCalled();
  });

  test("looks a remembered id up again once its list is gone, so a deleted workspace is a 404", async () => {
    mocks.getRememberedClientWorkspaceId.mockReturnValue(workspaceId);
    mocks.resolveClientApiIds.mockResolvedValue(null);

    const response = await callGet();

    expect(response.status).toBe(404);
    expect(mocks.resolveClientApiIds).toHaveBeenCalledTimes(1);
  });

  test("connects the app the first time SDK Core reads the list, as /environment does", async () => {
    serveWorkspace(1, { appSetupCompleted: false });

    await callGet();

    expect(prisma.workspace.updateMany).toHaveBeenCalledWith({
      where: { id: workspaceId, appSetupCompleted: false },
      data: { appSetupCompleted: true },
    });
  });

  test("is a 404 for an unknown workspace", async () => {
    mocks.resolveClientApiIds.mockResolvedValue(null);

    const response = await callGet();

    expect(response.status).toBe(404);
  });

  test("is a 404 when the workspace is gone by the time the list is built", async () => {
    prisma.workspace.findUnique.mockResolvedValue(null);

    const response = await callGet();

    expect(response.status).toBe(404);
  });

  test("is a 400 for an id that is not a CUID", async () => {
    const handler = GET as unknown as (args: {
      req: Request;
      props: { params: Promise<{ workspaceId: string }> };
    }) => Promise<{ response: Response }>;
    const { response } = await handler({
      req: new Request("https://app.formbricks.test/api/v2/client/not-a-cuid!/targeting"),
      props: { params: Promise.resolve({ workspaceId: "not-a-cuid!" }) },
    });

    expect(response.status).toBe(400);
  });
});
