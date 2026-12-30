/** Server data shaped like what the Formbricks server sends, with dates as ISO strings. */

export const WORKSPACE_ID = "clworkspace0000000000000";
export const APP_URL = "https://app.formbricks.test";

export const inMinutes = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();

interface TActionClass {
  id: string;
  key: string | null;
  type: "code" | "noCode";
  name: string;
  noCodeConfig: Record<string, unknown> | null;
}

export const codeAction = (key: string): TActionClass => ({
  id: `action-${key}`,
  key,
  type: "code",
  name: key,
  noCodeConfig: null,
});

export const pageViewAction = (
  name: string,
  urlFilters: { value: string; rule: string }[] = []
): TActionClass => ({
  id: `action-${name}`,
  key: null,
  type: "noCode",
  name,
  noCodeConfig: { type: "pageView", urlFilters },
});

/** A no-code action of any kind, with the config the server sends (`noCodeConfig`). */
export const noCodeAction = (name: string, noCodeConfig: Record<string, unknown>): TActionClass => ({
  id: `action-${name}`,
  key: null,
  type: "noCode",
  name,
  noCodeConfig: { urlFilters: [], ...noCodeConfig },
});

export const makeSurvey = (
  id: string,
  actionClass: TActionClass,
  overrides: Record<string, unknown> = {}
) => ({
  id,
  welcomeCard: null,
  questions: [],
  variables: [],
  type: "app",
  showLanguageSwitch: null,
  endings: [],
  autoClose: null,
  status: "inProgress",
  recontactDays: null,
  displayLimit: null,
  displayOption: "respondMultiple",
  hiddenFields: { enabled: false },
  delay: 0,
  workspaceOverwrites: null,
  isBackButtonHidden: false,
  isAutoProgressingEnabled: false,
  recaptcha: null,
  languages: [],
  triggers: [{ actionClass }],
  displayPercentage: null,
  ...overrides,
});

export type TSurvey = ReturnType<typeof makeSurvey>;

/** `data` holds what else the workspace sends (`creatives`, `recaptchaSiteKey`). */
export const makeWorkspaceState = (
  surveys: TSurvey[],
  expiresAt = inMinutes(60),
  data: Record<string, unknown> = {}
) => {
  const actionClasses = new Map<string, TActionClass>();
  for (const survey of surveys) {
    for (const { actionClass } of survey.triggers) actionClasses.set(actionClass.name, actionClass);
  }
  return {
    expiresAt,
    data: {
      surveys,
      actionClasses: [...actionClasses.values()],
      settings: {
        recontactDays: 0,
        clickOutsideClose: true,
        overlay: "none",
        placement: "bottomRight",
        inAppSurveyBranding: true,
        styling: { allowStyleOverwrite: false },
      },
      ...data,
    },
  };
};

export type TWorkspaceState = ReturnType<typeof makeWorkspaceState>;

/** The fields of a survey the Targeting list keeps (ADR 0101): what SDK Core decides with, no content. */
const TARGETING_FIELDS = new Set([
  "id",
  "triggers",
  "displayOption",
  "displayIntervalDays",
  "displayLimit",
  "recontactDays",
  "displayPercentage",
  "delay",
  "segment",
  "languages",
  "autoSelectLanguage",
  "showConditions",
  "interactionRefresh",
  "workspaceOverwrites",
  "finishLater",
]);

/** The Targeting list of a workspace state: the same envelope, its surveys without content. */
const toTargetingList = (workspace: TWorkspaceState) => ({
  ...workspace,
  data: {
    ...workspace.data,
    surveys: workspace.data.surveys.map((survey) =>
      Object.fromEntries(Object.entries(survey).filter(([field]) => TARGETING_FIELDS.has(field)))
    ),
  },
});

export const makeUserState = (
  data: Record<string, unknown> = {},
  expiresAt: string | null = inMinutes(30)
) => ({
  expiresAt,
  data: {
    userId: null,
    contactId: null,
    segments: [],
    displays: [],
    responses: [],
    lastDisplayAt: null,
    ...data,
  },
});

export type TUserState = ReturnType<typeof makeUserState>;

/**
 * A fake Formbricks server: the environment and user endpoints, and every request it got. With
 * `hasTargetingList` it is a 6.3+ server, which also serves the Targeting list and each survey by id.
 */
export const createFakeServer = ({
  workspace,
  user = makeUserState(),
  hasTargetingList = false,
  continuation,
  restartStatus = 200,
}: {
  workspace: TWorkspaceState;
  user?: TUserState;
  hasTargetingList?: boolean;
  /** What `survey-continuations` answers (Finish later). */
  continuation?: Record<string, unknown>;
  /** The status `survey-restarts` answers with. */
  restartStatus?: number;
}) => {
  const requests: { method: string; url: string; body?: string }[] = [];
  const fetch = (
    input: string,
    init: { method?: string; body?: string; headers?: Record<string, string> } = {}
  ): Promise<Response> => {
    const method = init.method ?? "GET";
    requests.push({ method, url: input, body: init.body });
    // Like a browser on a customer's site: a request that needs a CORS preflight fails as a network error
    // when the server has no route for it, since the preflight then gets a 404 (a server older than 6.3
    // has no `/targeting`).
    if (needsPreflight(init.headers) && !hasRoute(input, method)) {
      return Promise.reject(new TypeError("Failed to fetch"));
    }
    if (method === "GET" && input.includes("/environment")) {
      return Promise.resolve(new Response(JSON.stringify({ data: workspace }), { status: 200 }));
    }
    if (hasTargetingList && method === "GET" && input.includes("/targeting")) {
      return Promise.resolve(
        new Response(JSON.stringify({ data: toTargetingList(workspace) }), { status: 200 })
      );
    }
    const survey = workspace.data.surveys.find(({ id }) => input.endsWith(`/surveys/${id}`));
    if (hasTargetingList && method === "GET" && survey) {
      return Promise.resolve(new Response(JSON.stringify({ data: survey }), { status: 200 }));
    }
    if (method === "POST" && input.endsWith("/user")) {
      return Promise.resolve(new Response(JSON.stringify({ data: { state: user } }), { status: 200 }));
    }
    if (continuation && method === "POST" && input.endsWith("/survey-continuations")) {
      return Promise.resolve(new Response(JSON.stringify({ data: continuation }), { status: 200 }));
    }
    if (continuation && method === "POST" && input.endsWith("/survey-restarts")) {
      return Promise.resolve(new Response(JSON.stringify({ data: {} }), { status: restartStatus }));
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  };
  const hasRoute = (url: string, method: string): boolean =>
    url.includes("/environment") ||
    (method === "POST" && url.endsWith("/user")) ||
    (!!continuation && /\/survey-(continuations|restarts)$/.test(url)) ||
    (hasTargetingList && (url.includes("/targeting") || url.includes("/surveys/")));
  return { fetch, requests };
};

/** Headers a browser sends cross-origin without a preflight; a `Content-Type` only for form-like types. */
const needsPreflight = (headers: Record<string, string> = {}): boolean =>
  Object.entries(headers).some(([name, value]) => {
    const lower = name.toLowerCase();
    if (lower === "content-type") {
      return !/^(text\/plain|multipart\/form-data|application\/x-www-form-urlencoded)\b/i.test(value);
    }
    return !["accept", "accept-language", "content-language"].includes(lower);
  });
