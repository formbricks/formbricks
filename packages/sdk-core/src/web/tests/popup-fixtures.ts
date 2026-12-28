import {
  DEFAULT_CREATIVE_STYLE,
  type TCreativePayload,
  type TPopupOpenerPayload,
  type TPopupPayload,
  type TPopupStyle,
} from "@formbricks/creatives";
import {
  APP_URL,
  type TUserStateJson,
  WORKSPACE_ID,
  environmentBody,
  makeActionClass,
  makeSurvey,
  makeTargetingList,
} from "@/tests/fixtures";
import { type THarness, createHarness, isSurveyRequest, isTargetingRequest } from "@/tests/harness";
import type { TWorkspaceStateSurvey } from "@/types/config";
import { DESKTOP, FRESH_STORAGE, PAGE, pageAt, webMessages } from "@/web/tests/web-harness";

/** Pop-ups in a Targeting list, and the creatives that open them, for SDK Core's web tests. */

export const STYLE: TPopupStyle = {
  width: 480,
  overlay: "rgba(49, 65, 88, 0.8)",
  frame: {
    light: { backgroundColor: "#ffffff", textColor: "#0f172a", borderColor: null },
    dark: { backgroundColor: "#0b0f17", textColor: "#f8fafc", borderColor: null },
    borderRadius: 8,
    padding: { desktop: 24, phone: 16 },
  },
  headline: { light: "#0f172a", dark: "#f8fafc", fontSize: 24, fontWeight: 700 },
  text: { light: "#334155", dark: "#cbd5e1", fontSize: 14, fontWeight: 400 },
  button: {
    light: { backgroundColor: "#1e40af", textColor: "#ffffff", borderColor: null },
    dark: { backgroundColor: "#1e40af", textColor: "#ffffff", borderColor: null },
    desktop: { fontSize: 16, paddingX: 12, paddingY: 12 },
    phone: { fontSize: 16, paddingX: 12, paddingY: 12 },
    borderRadius: 8,
    fontWeight: 500,
  },
  pageFont: false,
  customCss: null,
};

/** A Pop-up holding `survey-1`, shown on every page view without delay. */
export const popup = (overrides: Partial<TPopupPayload> = {}): TPopupPayload => ({
  id: "popup-1",
  type: "popup",
  defaultLanguage: "en-US",
  languages: [{ default: true, enabled: true, language: { code: "en-US", alias: null } }],
  languageMatch: { keys: {}, bases: {} },
  surveyLanguageMatch: { keys: {}, bases: {} },
  autoSelectLanguage: false,
  content: {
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
  accessibleName: null,
  labels: { close: { "en-US": "Close" } },
  style: STYLE,
  survey: { surveyId: "survey-1", look: { styling: {}, customCss: null } },
  delaySeconds: 0,
  showOn: "pageView",
  triggers: [],
  conditions: null,
  displayPercentage: null,
  startAt: null,
  endAt: null,
  closeOnClickOutside: true,
  destination: null,
  ...overrides,
});

/** A Pop-up with a Button and no survey. */
export const buttonPopup = (overrides: Partial<TPopupPayload> = {}): TPopupPayload =>
  popup({
    id: "popup-button",
    content: {
      sections: [
        {
          id: "s",
          background: { type: "none" },
          contentPosition: "middle",
          contentBackground: null,
          items: [{ id: "b", type: "button", label: { "en-US": "Join" } }],
        },
      ],
    },
    survey: null,
    surveyLanguageMatch: null,
    destination: { type: "link", url: "https://example.com/beta" },
    ...overrides,
  });

/** The held survey: no trigger, no delay and no share of visitors of its own apply inside a Pop-up. */
export const heldSurvey = (overrides: Partial<TWorkspaceStateSurvey> = {}) =>
  makeSurvey({ triggers: [], questions: [{ id: "q1" }], ...overrides });

/** A web build set up from a 6.3+ server whose Targeting list carries these Pop-ups. */
export const setUp = async (
  popups: TPopupPayload[],
  {
    surveys = [heldSurvey()],
    stored = FRESH_STORAGE,
    surveyReply,
    creatives = [],
    popupOpeners,
    user,
    preferredLanguages,
    debug = false,
  }: {
    surveys?: TWorkspaceStateSurvey[];
    stored?: Partial<Record<string, string | null>>;
    surveyReply?: { status: number; body: string };
    creatives?: TCreativePayload[];
    popupOpeners?: TPopupOpenerPayload[];
    /** An identified user, set up with their id. */
    user?: TUserStateJson;
    /** The browser's languages, as the shell reports them in `start`. */
    preferredLanguages?: string[];
    /** Debug mode, as `?formbricksDebug=true` turns it on. */
    debug?: boolean;
  } = {}
): Promise<THarness> => {
  const harness = await createHarness({ build: "web" });
  harness.serveTargeting({ surveys });
  if (user) harness.serve({ user });
  const list = makeTargetingList({ surveys, actionClasses: [makeActionClass()] });
  harness.route(isTargetingRequest, () => ({
    status: 200,
    body: environmentBody({ ...list, data: { ...list.data, creatives, popups, popupOpeners } }),
  }));
  if (surveyReply) harness.route(isSurveyRequest(), () => surveyReply);
  harness.start({
    platform: "web-shell",
    ...(preferredLanguages ? { preferredLanguages } : {}),
    ...(debug ? { debug } : {}),
  });
  harness.receive({ type: "web.start", device: DESKTOP, page: PAGE, stored });
  await harness.run("setup", {
    workspaceId: WORKSPACE_ID,
    appUrl: APP_URL,
    ...(user ? { userId: user.data.userId } : {}),
  });
  return harness;
};

/** A feedback button that opens `destination`. */
export const feedbackButton = (destination: TCreativePayload["destination"]): TCreativePayload =>
  ({
    ...buttonPopup(),
    id: "creative-1",
    type: "feedbackButton",
    content: { label: { "en-US": "Feedback" }, icon: null },
    position: { desktop: { edge: "right", offset: 50 }, phone: null },
    style: DEFAULT_CREATIVE_STYLE,
    destination,
  }) as unknown as TCreativePayload;

/** A segment with no filters: the anonymous visitor and every identified user see its surveys. */
export const OPEN_SEGMENT = { id: "segment-open", hasFilters: false };

export const visit = async (harness: THarness, path = PAGE.path): Promise<void> => {
  const page = pageAt(path);
  harness.receive({ type: "page.facts", page });
  await harness.run("checkPageUrl", { url: page.url });
};

export const shownPopupIds = (harness: THarness): string[] =>
  webMessages(harness, "popup.show").map(({ view }) => view.id);

export const sentEvents = (harness: THarness): unknown[] =>
  webMessages(harness, "creatives.events").flatMap(
    ({ body }) => (JSON.parse(body) as { events: unknown[] }).events
  );
