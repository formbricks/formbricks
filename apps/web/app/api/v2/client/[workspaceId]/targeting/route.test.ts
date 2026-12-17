import { prisma } from "@/lib/__mocks__/database";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { liveAppSurveyWhere } from "@/app/api/v1/client/[workspaceId]/environment/lib/app-survey-data";
import { getWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { getIsCreativesEnabled } from "@/modules/ee/license-check/lib/utils";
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
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsCreativesEnabled: vi.fn(async () => false) }));
vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  getWorkspaceContactDirectory: vi.fn(async () => null),
}));
// The dashboard's translator loads locale files; each word here says which locale and key it came from.
vi.mock("@/lingodotdev/server", () => ({
  getTranslate: vi.fn(async (locale: string) => (key: string) => `${locale}|${key}`),
}));
vi.mock("@/modules/survey/link/lib/respondent-custom-css", () => ({
  resolveRespondentCustomCss: vi.fn(async () => ({ surveys: new Map(), kits: new Map() })),
}));
vi.mock("@/modules/storage/utils", () => ({
  resolveStorageUrlsInObject: vi.fn((value: unknown) => value),
  resolveStorageUrl: vi.fn((url: string) => `https://app.formbricks.test${url}`),
}));

const workspaceId = "clworkspace000000000000001";

/** A live app survey as the database holds it: targeting fields and content. */
const storedSurvey = (index: number) => ({
  id: `survey-${String(index).padStart(3, "0")}`,
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)),
  type: "app",
  status: "inProgress",
  name: `Survey ${index}`,
  welcomeCard: { enabled: true, headline: { default: "Welcome" } },
  questions: [],
  blocks: [{ id: "block-1", elements: [{ id: "q1", headline: { default: "How was it?" } }] }],
  endings: [{ id: "end-1", type: "endScreen" }],
  hiddenFields: { enabled: true, fieldIds: ["plan"] },
  embeddedDataLinks: [{ field: { key: "plan" } }],
  styling: { brandColor: { light: "#ff0000" } },
  customCss: { source: ".x{}", light: ".x{}" },
  brandKit: { id: "kit-1", styling: {}, customCss: null },
  recaptcha: { enabled: true, threshold: 0.5 },
  triggers: [{ actionClass: { name: "Login completed" } }],
  displayOption: "displayOnce",
  displayLimit: null,
  recontactDays: 7,
  displayPercentage: 50,
  delay: 5,
  segment: {
    id: "segment-1",
    filters: [
      {
        id: "filter-1",
        connector: null,
        resource: {
          id: "resource-1",
          root: { type: "attribute", contactAttributeKey: "plan" },
          qualifier: { operator: "equals" },
          value: "pro",
        },
      },
    ],
  },
  languages: [
    {
      default: true,
      enabled: true,
      language: { id: "lang-1", code: "en-US", alias: null, workspaceId, createdAt: new Date(0) },
    },
    {
      default: false,
      enabled: true,
      language: { id: "lang-2", code: "de-DE", alias: "german", workspaceId, createdAt: new Date(0) },
    },
  ],
  autoSelectLanguage: true,
  showConditions: { connector: "and", conditions: [] },
  workspaceOverwrites: { placement: "center" },
});

/** A segment for the people who have seen `surveyId` in the last month. */
const hasSeenSegment = (surveyId: string): TStoredSurvey["segment"] =>
  ({
    id: "segment-interaction",
    filters: [
      {
        id: "filter-interaction",
        connector: null,
        resource: {
          id: "resource-interaction",
          root: { type: "surveyInteraction" },
          qualifier: { operator: "haveSeen" },
          value: { surveyScope: "specific", surveyIds: [surveyId], within: { amount: 1, unit: "months" } },
        },
      },
    ],
  }) as unknown as TStoredSurvey["segment"];

/** A feedback button that opens `surveyId` as a popup, as the database holds it. */
const feedbackButtonOpening = (surveyId: string) => ({
  id: "creative-1",
  createdAt: new Date("2026-10-10T00:00:00.000Z"),
  type: "feedbackButton",
  content: { label: { "en-US": "Feedback" }, icon: null },
  styling: {
    position: { desktop: { edge: "right", offset: 50 }, phone: null },
    theme: {
      customStyles: false,
      backgroundColor: null,
      textColor: null,
      borderColor: null,
      borderRadius: null,
      fontWeight: null,
      fontSize: { desktop: null, phone: null },
      paddingX: { desktop: null, phone: null },
      paddingY: { desktop: null, phone: null },
    },
  },
  surveyId,
  linkUrl: null,
  popupId: null,
  showOn: "pageView",
  showConditions: null,
  displayPercentage: null,
  startAt: null,
  endAt: null,
  autoSelectLanguage: null,
  survey: { type: "app", languages: [], brandKit: { styling: {} } },
  triggers: [],
  languages: [{ default: true, enabled: true, language: { code: "en-US", alias: null } }],
});

/** Pop-up content parses survey ids as CUIDs. */
const POPUP_SURVEY_ID = "clsvpopup00000000000000001";

/** A published Pop-up holding `surveyId`, as the database holds it. */
const popupHolding = (surveyId: string, id = "creative-popup-1") => ({
  id,
  createdAt: new Date("2026-11-11T00:00:00.000Z"),
  content: {
    accessibleName: null,
    sections: [
      {
        id: "s",
        background: { type: "none" },
        contentPosition: "middle",
        contentBackground: null,
        items: [
          { id: "h", type: "headline", text: { "en-US": "Stay in touch" } },
          { id: "survey", type: "survey" },
        ],
      },
    ],
  },
  styling: {
    width: 480,
    overlay: "dark",
    overlayColor: null,
    overlayOpacity: null,
    closeOnClickOutside: true,
    theme: {
      customStyles: false,
      backgroundColor: null,
      textColor: null,
      borderColor: null,
      borderRadius: null,
      padding: { desktop: null, phone: null },
    },
  },
  surveyId,
  linkUrl: null,
  brandKitId: "clkit000000000000000000001",
  showOn: "pageView",
  showConditions: null,
  displayPercentage: null,
  startAt: null,
  endAt: null,
  autoSelectLanguage: null,
  delaySeconds: 3,
  brandKit: { id: "clkit000000000000000000001", styling: {}, logo: null, customCss: null },
  survey: { type: "app", languages: [] },
  triggers: [],
  languages: [{ default: true, enabled: true, language: { code: "en-US", alias: null } }],
});

/** The creative queries: the upcoming creatives read nothing, the Pop-up query reads `popups`. */
const serveCreatives = (popups: unknown[]) => {
  prisma.creative.findMany.mockImplementation((async (args: { where: { type?: unknown } }) =>
    args.where.type === "popup" ? popups : []) as never);
};

type TSurveySelectArgs = {
  orderBy?: { createdAt: "desc" | "asc" };
  take?: number;
  select: Record<string, unknown>;
};

/** Only the fields a Prisma `select` names, nested selects included. */
const project = (value: unknown, select: Record<string, unknown>): unknown => {
  if (Array.isArray(value)) return value.map((item) => project(item, select));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(select).map(([field, selected]) => {
      const fieldValue = (value as Record<string, unknown>)[field];
      const nested = (selected as { select?: Record<string, unknown> }).select;
      return [field, nested ? project(fieldValue, nested) : fieldValue];
    })
  );
};

type TStoredSurvey = ReturnType<typeof storedSurvey>;

/** Answers like Prisma: only the selected survey fields, in the asked order, cut at `take`. */
const serveWorkspace = (
  surveyCount: number,
  {
    appSetupCompleted = true,
    edit = (survey: TStoredSurvey): TStoredSurvey => survey,
    creatives = [] as unknown[],
  } = {}
) => {
  const surveys = Array.from({ length: surveyCount }, (_, index) => edit(storedSurvey(index)));
  prisma.workspace.findUnique.mockImplementation((async (args: {
    select: { surveys: TSurveySelectArgs };
  }) => {
    const { orderBy, take, select } = args.select.surveys;
    const ordered = [...surveys].sort((a, b) =>
      orderBy?.createdAt === "desc"
        ? b.createdAt.getTime() - a.createdAt.getTime()
        : a.createdAt.getTime() - b.createdAt.getTime()
    );
    return {
      id: workspaceId,
      organizationId: "org-1",
      legacyEnvironmentId: null,
      appSetupCompleted,
      recontactDays: 3,
      clickOutsideClose: true,
      overlay: "none",
      overlayColor: null,
      overlayOpacity: null,
      placement: "bottomRight",
      organization: { inAppSurveyBranding: true },
      defaultBrandKitId: "kit-1",
      defaultBrandKit: { styling: { allowStyleOverwrite: true }, customCss: null },
      actionClasses: [
        { id: "action-1", type: "code", name: "Login completed", key: "login", noCodeConfig: null },
      ],
      creatives,
      surveys: ordered.slice(0, take).map((survey) => project(survey, select)),
    };
  }) as never);
};

type TBody = {
  data: {
    data: {
      surveys: Record<string, unknown>[];
      actionClasses: unknown[];
      workspace: Record<string, unknown>;
    };
    expiresAt: string;
    serverTime: string;
  };
};

const callGet = async (query = "?sdk=web-shell&core=0.0.1"): Promise<Response> => {
  const handler = GET as unknown as (args: {
    req: Request;
    props: { params: Promise<{ workspaceId: string }> };
  }) => Promise<{ response: Response }>;
  const { response } = await handler({
    req: new Request(`https://app.formbricks.test/api/v2/client/${workspaceId}/targeting${query}`),
    props: { params: Promise.resolve({ workspaceId }) },
  });
  return response;
};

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
    prisma.survey.findMany.mockImplementation((async (args: { select: Record<string, unknown> }) => [
      project(storedSurvey(0), args.select),
    ]) as never);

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

  test("carries Pop-ups in their own field, never with the other creatives, newest first", async () => {
    vi.mocked(getIsCreativesEnabled).mockResolvedValueOnce(true);
    serveWorkspace(2, { creatives: [feedbackButtonOpening("survey-001")] });
    serveCreatives([popupHolding(POPUP_SURVEY_ID)]);

    const body = (await (await callGet()).json()) as TBody & {
      data: { data: { creatives?: { id: string }[]; popups?: Record<string, unknown>[] } };
    };
    const { creatives, popups } = body.data.data;

    expect(creatives?.map(({ id }) => id)).toEqual(["creative-1"]);
    expect(popups).toHaveLength(1);
    expect(popups?.[0]).toMatchObject({
      id: "creative-popup-1",
      type: "popup",
      delaySeconds: 3,
      showOn: "pageView",
      closeOnClickOutside: true,
      destination: null,
      labels: { close: { "en-US": "en-US|common.close" } },
      survey: { surveyId: POPUP_SURVEY_ID, look: { styling: expect.any(Object), customCss: null } },
      style: { width: 480, overlay: "rgba(49, 65, 88, 0.8)" },
    });
    expect(prisma.creative.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ workspaceId, type: "popup", status: "inProgress" }),
        orderBy: { createdAt: "desc" },
        take: 100,
      })
    );
  });

  test("leaves `popups` out when there is none, and when the licence has no creatives", async () => {
    vi.mocked(getIsCreativesEnabled).mockResolvedValueOnce(true);
    expect((await (await callGet()).json()).data.data).not.toHaveProperty("popups");

    serveCreatives([popupHolding(POPUP_SURVEY_ID)]);
    expect((await (await callGet()).json()).data.data).not.toHaveProperty("popups");
  });

  test("lists a survey a Pop-up holds past the cap, also when it has no trigger of its own", async () => {
    vi.mocked(getIsCreativesEnabled).mockResolvedValueOnce(true);
    serveWorkspace(251);
    serveCreatives([popupHolding(POPUP_SURVEY_ID)]);
    prisma.survey.findMany.mockImplementation((async (args: { select: Record<string, unknown> }) => [
      project({ ...storedSurvey(0), id: POPUP_SURVEY_ID, triggers: [] }, args.select),
    ]) as never);

    const body = (await (await callGet()).json()) as TBody;
    const surveys = body.data.data.surveys;

    expect(surveys).toHaveLength(251);
    expect(surveys.at(-1)).toMatchObject({ id: POPUP_SURVEY_ID, triggers: [] });
    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: { id: { in: [POPUP_SURVEY_ID] }, workspaceId, ...liveAppSurveyWhere },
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
