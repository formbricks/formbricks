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
 * Pop-ups in the Targeting list (ADR 0108): their own field `data.popups`, never `data.creatives`, and the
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

/** A published Banner whose button opens `popupId`, as the database holds it. */
const bannerOpening = (popupId: string, id = "creative-opener-1") => ({
  ...feedbackButtonOpening("unused"),
  id,
  type: "banner",
  content: {
    message: { "en-US": [{ text: "Plans for 2027 are here." }] },
    button: { label: { "en-US": "Compare plans" } },
    dismissible: true,
    accessibleName: null,
  },
  styling: {
    position: { desktop: { placement: "top", layout: "inPage" }, phone: null },
    theme: {
      customStyles: false,
      backgroundColor: null,
      textColor: null,
      borderColor: null,
      fontWeight: null,
      fontSize: { desktop: null, phone: null },
      paddingX: { desktop: null, phone: null },
      paddingY: { desktop: null, phone: null },
    },
  },
  surveyId: null,
  survey: null,
  popupId,
});

/**
 * The creative queries: the upcoming creatives read nothing, the Pop-up query reads `popups` and the
 * openers' query (the one that filters on the Pop-up) reads `openers`.
 */
const serveCreatives = (popups: unknown[], openers: unknown[] = []) => {
  prisma.creative.findMany.mockImplementation(((args: { where: { type?: unknown; popup?: unknown } }) => {
    if (args.where.type === "popup") return Promise.resolve(popups);
    return Promise.resolve(args.where.popup ? openers : []);
  }) as never);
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
    prisma.survey.findMany.mockImplementation(((args: { select: Record<string, unknown> }) =>
      Promise.resolve([
        project({ ...storedSurvey(0), id: POPUP_SURVEY_ID, triggers: [] }, args.select),
      ])) as never);

    const body = (await (await callGet()).json()) as TBody;
    const surveys = body.data.data.surveys;

    expect(surveys).toHaveLength(251);
    expect(surveys.at(-1)).toMatchObject({ id: POPUP_SURVEY_ID, triggers: [] });
    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: { id: { in: [POPUP_SURVEY_ID] }, workspaceId, ...liveAppSurveyWhere },
      select: expect.any(Object),
    });
  });

  test("carries creatives that open a Pop-up in `popupOpeners` only, with their Pop-up's survey languages", async () => {
    vi.mocked(getIsCreativesEnabled).mockResolvedValueOnce(true);
    serveWorkspace(2, { creatives: [feedbackButtonOpening("survey-001")] });
    const popup = {
      ...popupHolding(POPUP_SURVEY_ID),
      survey: {
        type: "app",
        languages: [
          { default: true, enabled: true, language: { code: "en-US", alias: null } },
          { default: false, enabled: true, language: { code: "de-DE", alias: null } },
        ],
      },
    };
    serveCreatives([popup], [bannerOpening("creative-popup-1")]);

    const body = (await (await callGet()).json()) as TBody & {
      data: { data: { creatives?: { id: string }[]; popupOpeners?: Record<string, unknown>[] } };
    };
    const { creatives, popupOpeners } = body.data.data;

    expect(creatives?.map(({ id }) => id)).toEqual(["creative-1"]);
    expect(popupOpeners).toHaveLength(1);
    expect(popupOpeners?.[0]).toMatchObject({
      id: "creative-opener-1",
      type: "banner",
      destination: { type: "popup", popupId: "creative-popup-1" },
      surveyLanguageMatch: { keys: expect.objectContaining({ "de-de": "de-DE" }) },
    });
    expect(prisma.creative.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId,
          type: { in: ["feedbackButton", "banner"] },
          popup: { is: expect.objectContaining({ type: "popup", status: "inProgress", archivedAt: null }) },
          // Only openers of the Pop-ups sent count towards the cap.
          popupId: { in: ["creative-popup-1"] },
        }),
        orderBy: { createdAt: "desc" },
        take: 100,
      })
    );
  });

  test("leaves out an opener whose Pop-up is not in `popups`, and the field when none is left", async () => {
    vi.mocked(getIsCreativesEnabled).mockResolvedValueOnce(true);
    // The first Pop-up can never show (its survey is no app survey), so a press would open nothing.
    serveCreatives(
      [
        { ...popupHolding(POPUP_SURVEY_ID), survey: { type: "link", languages: [] } },
        { ...popupHolding(POPUP_SURVEY_ID, "creative-popup-2") },
      ],
      [bannerOpening("creative-popup-1")]
    );

    const body = (await (await callGet()).json()) as TBody & {
      data: { data: { popups?: { id: string }[] } };
    };
    const { data } = body.data;

    expect(data).not.toHaveProperty("popupOpeners");
    expect(data.popups?.map(({ id }) => id)).toEqual(["creative-popup-2"]);
    expect(prisma.creative.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ popupId: { in: ["creative-popup-2"] } }) })
    );
  });

  test("sends an opener of a Pop-up without a survey with no survey languages to match", async () => {
    vi.mocked(getIsCreativesEnabled).mockResolvedValueOnce(true);
    const linkPopup = {
      ...popupHolding(POPUP_SURVEY_ID),
      content: {
        accessibleName: null,
        sections: [
          {
            ...popupHolding(POPUP_SURVEY_ID).content.sections[0],
            items: [
              { id: "h", type: "headline", text: { "en-US": "Plans" } },
              { id: "b", type: "button", label: { "en-US": "Compare" } },
            ],
          },
        ],
      },
      surveyId: null,
      survey: null,
      linkUrl: "https://example.com/plans",
    };
    serveCreatives([linkPopup], [bannerOpening("creative-popup-1")]);

    const data = (await (await callGet()).json()).data.data;

    expect(data.popups?.[0]).toMatchObject({
      destination: { type: "link", url: "https://example.com/plans" },
    });
    expect(data.popupOpeners?.[0]).toMatchObject({ surveyLanguageMatch: null });
  });
});
