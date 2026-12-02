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

/** A fake Formbricks server: the environment and user endpoints, and every request it got. */
export const createFakeServer = ({
  workspace,
  user = makeUserState(),
}: {
  workspace: TWorkspaceState;
  user?: TUserState;
}) => {
  const requests: { method: string; url: string; body?: string }[] = [];
  const fetch = (input: string, init: { method?: string; body?: string } = {}): Promise<Response> => {
    const method = init.method ?? "GET";
    requests.push({ method, url: input, body: init.body });
    if (method === "GET" && input.includes("/environment")) {
      return Promise.resolve(new Response(JSON.stringify({ data: workspace }), { status: 200 }));
    }
    if (method === "POST" && input.endsWith("/user")) {
      return Promise.resolve(new Response(JSON.stringify({ data: { state: user } }), { status: 200 }));
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  };
  return { fetch, requests };
};
