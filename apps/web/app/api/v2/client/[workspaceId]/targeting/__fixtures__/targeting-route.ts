import { prisma } from "@/lib/__mocks__/database";
import type { TSurveyDisplayOption } from "@formbricks/types/surveys/types";
import { GET } from "../route";

/**
 * What the Targeting list's route tests share: a workspace whose surveys carry full content, served the way
 * Prisma answers a `select`, and the route called as the SDK calls it. Each test file mocks the route's
 * collaborators itself (`vi.mock` is per file).
 */

export const workspaceId = "clworkspace000000000000001";

/** A live app survey as the database holds it: targeting fields and content. */
export const storedSurvey = (index: number) => ({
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
  displayOption: "displayOnce" as TSurveyDisplayOption,
  displayIntervalDays: 30,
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
export const hasSeenSegment = (surveyId: string): TStoredSurvey["segment"] =>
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
export const feedbackButtonOpening = (surveyId: string) => ({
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

export type TSurveySelectArgs = {
  orderBy?: { createdAt: "desc" | "asc" };
  take?: number;
  select: Record<string, unknown>;
};

/** Only the fields a Prisma `select` names, nested selects included. */
export const project = (value: unknown, select: Record<string, unknown>): unknown => {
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

export type TStoredSurvey = ReturnType<typeof storedSurvey>;

/** Answers like Prisma: only the selected survey fields, in the asked order, cut at `take`. */
export const serveWorkspace = (
  surveyCount: number,
  {
    appSetupCompleted = true,
    edit = (survey: TStoredSurvey): TStoredSurvey => survey,
    creatives = [] as unknown[],
  } = {}
) => {
  const surveys = Array.from({ length: surveyCount }, (_, index) => edit(storedSurvey(index)));
  prisma.workspace.findUnique.mockImplementation(((args: { select: { surveys: TSurveySelectArgs } }) => {
    const { orderBy, take, select } = args.select.surveys;
    const ordered = [...surveys].sort((a, b) =>
      orderBy?.createdAt === "desc"
        ? b.createdAt.getTime() - a.createdAt.getTime()
        : a.createdAt.getTime() - b.createdAt.getTime()
    );
    return Promise.resolve({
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
    });
  }) as never);
};

export type TBody = {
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

export const callGet = async (query = "?sdk=web-shell&core=0.0.1"): Promise<Response> => {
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
