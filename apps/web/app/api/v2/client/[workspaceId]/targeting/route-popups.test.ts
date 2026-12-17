import { prisma } from "@/lib/__mocks__/database";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { liveAppSurveyWhere } from "@/app/api/v1/client/[workspaceId]/environment/lib/app-survey-data";
import { getIsCreativesEnabled } from "@/modules/ee/license-check/lib/utils";
import {
  type TBody,
  callGet,
  feedbackButtonOpening,
  project,
  serveWorkspace,
  storedSurvey,
  workspaceId,
} from "./__fixtures__/targeting-route";

/**
 * Pop-ups in the Targeting list (ADR 0107): their own field `data.popups`, never `data.creatives`, and the
 * survey a Pop-up holds always listed. The route runs for real down to the database, as in `route.test.ts`.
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

describe("GET /api/v2/client/[workspaceId]/targeting: Pop-ups", () => {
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
});
