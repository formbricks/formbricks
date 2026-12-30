import type {
  TTargetingSurvey,
  TUserState,
  TWorkspaceState,
  TWorkspaceStateActionClass,
  TWorkspaceStateSettings,
  TWorkspaceStateSurvey,
} from "@/types/config";

/** Test data shaped like what the Formbricks server sends and what the old JS Core saved. */

export const WORKSPACE_ID = "workspace-1";
export const APP_URL = "https://app.formbricks.test";

/** A date as the saved data and the server carry it: an ISO string. */
export const inMinutes = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();

export const makeActionClass = (
  name = "checkout",
  overrides: Partial<TWorkspaceStateActionClass> = {}
): TWorkspaceStateActionClass => ({
  id: `action-${name}`,
  key: name,
  type: "code",
  name,
  noCodeConfig: null,
  ...overrides,
});

export const makeSurvey = (overrides: Partial<TWorkspaceStateSurvey> = {}): TWorkspaceStateSurvey => ({
  id: "survey-1",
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
  triggers: [{ actionClass: makeActionClass() }],
  displayPercentage: null,
  ...overrides,
});

export const makeSettings = (overrides: Partial<TWorkspaceStateSettings> = {}): TWorkspaceStateSettings => ({
  recontactDays: 0,
  clickOutsideClose: true,
  overlay: "none",
  placement: "bottomRight",
  inAppSurveyBranding: true,
  styling: { allowStyleOverwrite: false },
  ...overrides,
});

/** A workspace state as JSON carries it (dates as ISO strings). */
export interface TWorkspaceStateJson extends Omit<TWorkspaceState, "expiresAt"> {
  expiresAt: string;
}

export const makeWorkspaceState = ({
  surveys = [makeSurvey()],
  actionClasses,
  settings = makeSettings(),
  expiresAt = inMinutes(60),
}: {
  surveys?: TWorkspaceStateSurvey[];
  actionClasses?: TWorkspaceStateActionClass[];
  settings?: TWorkspaceStateSettings;
  expiresAt?: string;
} = {}): TWorkspaceStateJson => ({
  expiresAt,
  data: {
    surveys,
    actionClasses: actionClasses ?? uniqueActionClasses(surveys),
    settings,
  },
});

const uniqueActionClasses = (surveys: TWorkspaceStateSurvey[]): TWorkspaceStateActionClass[] => {
  const byName = new Map<string, TWorkspaceStateActionClass>();
  for (const survey of surveys) {
    for (const { actionClass } of survey.triggers) byName.set(actionClass.name, actionClass);
  }
  return [...byName.values()];
};

/** A user state as JSON carries it. */
export interface TUserStateJson {
  expiresAt: string | null;
  data: Omit<TUserState["data"], "displays" | "lastDisplayAt"> & {
    displays: { surveyId: string; createdAt: string }[];
    lastDisplayAt: string | null;
  };
}

export const makeUserState = (
  data: Partial<TUserStateJson["data"]> = {},
  expiresAt: string | null = null
): TUserStateJson => ({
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

/** What the old JS Core saved under `formbricks-js`, and what SDK Core sends in `storage.save`. */
export const makeSavedData = ({
  workspace = makeWorkspaceState(),
  targeting,
  user = makeUserState(),
  workspaceId = WORKSPACE_ID,
  appUrl = APP_URL,
  status = { value: "success", expiresAt: null },
}: {
  /** `null` saves none. */
  workspace?: TWorkspaceStateJson | null;
  /** The Targeting list SDK Core saves beside `workspace` on a 6.3+ server (ADR 0101). */
  targeting?: TWorkspaceStateJson;
  user?: TUserStateJson;
  workspaceId?: string;
  appUrl?: string;
  status?: { value: "success" | "error"; expiresAt: string | null };
} = {}): string =>
  JSON.stringify({
    workspaceId,
    appUrl,
    ...(workspace && { workspace }),
    ...(targeting && { targeting }),
    user,
    filteredSurveys: (targeting ?? workspace)?.data.surveys ?? [],
    status,
  });

/** The fields of a survey the Targeting list keeps: what SDK Core reads to decide, no content. */
const TARGETING_FIELDS = [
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
] as const;

/** A survey as the Targeting list carries it. */
export const toTargetingSurvey = (survey: TWorkspaceStateSurvey): TTargetingSurvey =>
  Object.fromEntries(
    TARGETING_FIELDS.filter((field) => field in survey).map((field) => [field, survey[field]])
  ) as TTargetingSurvey;

/** The Targeting list for these full surveys: the same envelope as the environment state, no content. */
export const makeTargetingList = (
  options: Parameters<typeof makeWorkspaceState>[0] = {}
): TWorkspaceStateJson => {
  const state = makeWorkspaceState(options);
  return {
    ...state,
    data: { ...state.data, surveys: (state.data.surveys as TWorkspaceStateSurvey[]).map(toTargetingSurvey) },
  };
};

/** The survey endpoint's success body. */
export const surveyBody = (survey: TWorkspaceStateSurvey): string => JSON.stringify({ data: survey });

/** The environment endpoint's success body. */
export const environmentBody = (workspace: TWorkspaceStateJson): string =>
  JSON.stringify({ data: workspace });

/** The user endpoint's success body. */
export const userBody = (
  state: TUserStateJson,
  extras: { messages?: string[]; errors?: string[] } = {}
): string => JSON.stringify({ data: { state, ...extras } });
