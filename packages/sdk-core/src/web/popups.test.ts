import { afterEach, describe, expect, test, vi } from "vitest";
import {
  DEFAULT_CREATIVE_STYLE,
  type TCreativePayload,
  type TPopupPayload,
  type TPopupStyle,
} from "@formbricks/creatives";
import {
  APP_URL,
  type TUserStateJson,
  WORKSPACE_ID,
  environmentBody,
  inMinutes,
  makeActionClass,
  makeSurvey,
  makeTargetingList,
  makeUserState,
} from "@/tests/fixtures";
import { type THarness, createHarness, isSurveyRequest, isTargetingRequest } from "@/tests/harness";
import type { TWorkspaceStateSurvey } from "@/types/config";
import { DESKTOP, FRESH_STORAGE, PAGE, lastStored, pageAt, webMessages } from "@/web/tests/web-harness";

/*
 * Pop-ups that open on their own (spec 8.1, 8.3, 8.4): SDK Core decides when one opens, holds the survey
 * slot while it is open, and counts it; the web shell draws what `popup.show` says and reports back its
 * showing (`popup.shown`), its Button (`popup.click`) and its close (`popup.closed`).
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const STYLE: TPopupStyle = {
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
const popup = (overrides: Partial<TPopupPayload> = {}): TPopupPayload => ({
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
const buttonPopup = (overrides: Partial<TPopupPayload> = {}): TPopupPayload =>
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
const heldSurvey = (overrides: Partial<TWorkspaceStateSurvey> = {}) =>
  makeSurvey({ triggers: [], questions: [{ id: "q1" }], ...overrides });

/** A web build set up from a 6.3+ server whose Targeting list carries these Pop-ups. */
const setUp = async (
  popups: TPopupPayload[],
  {
    surveys = [heldSurvey()],
    stored = FRESH_STORAGE,
    surveyReply,
    creatives = [],
    user,
  }: {
    surveys?: TWorkspaceStateSurvey[];
    stored?: Partial<Record<string, string | null>>;
    surveyReply?: { status: number; body: string };
    creatives?: TCreativePayload[];
    /** An identified user, set up with their id. */
    user?: TUserStateJson;
  } = {}
): Promise<THarness> => {
  const harness = await createHarness({ build: "web" });
  harness.serveTargeting({ surveys });
  if (user) harness.serve({ user });
  const list = makeTargetingList({ surveys, actionClasses: [makeActionClass()] });
  harness.route(isTargetingRequest, () => ({
    status: 200,
    body: environmentBody({ ...list, data: { ...list.data, creatives, popups } }),
  }));
  if (surveyReply) harness.route(isSurveyRequest(), () => surveyReply);
  harness.start({ platform: "web-shell" });
  harness.receive({ type: "web.start", device: DESKTOP, page: PAGE, stored });
  await harness.run("setup", {
    workspaceId: WORKSPACE_ID,
    appUrl: APP_URL,
    ...(user ? { userId: user.data.userId } : {}),
  });
  return harness;
};

/** A feedback button that opens `destination`. */
const feedbackButton = (destination: TCreativePayload["destination"]): TCreativePayload =>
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
const OPEN_SEGMENT = { id: "segment-open", hasFilters: false };

const visit = async (harness: THarness, path = PAGE.path): Promise<void> => {
  const page = pageAt(path);
  harness.receive({ type: "page.facts", page });
  await harness.run("checkPageUrl", { url: page.url });
};

const shownPopupIds = (harness: THarness): string[] =>
  webMessages(harness, "popup.show").map(({ view }) => view.id);

const sentEvents = (harness: THarness): unknown[] =>
  webMessages(harness, "creatives.events").flatMap(
    ({ body }) => (JSON.parse(body) as { events: unknown[] }).events
  );

describe("opening on its own", () => {
  test("on a page view, with the survey it holds fetched and its Display recording the Pop-up", async () => {
    const harness = await setUp([popup()]);

    await visit(harness);

    expect(harness.requests(isSurveyRequest("survey-1"))).toHaveLength(1);
    const [show] = webMessages(harness, "popup.show");
    expect(show.view).toMatchObject({ id: "popup-1", type: "popup" });
    expect(show.survey?.props).toMatchObject({ survey: { id: "survey-1" }, creativeId: "popup-1" });
    // The survey runs inside the Pop-up, never in the website survey card.
    expect(harness.messages("survey.show")).toEqual([]);
  });

  test("the survey's own triggers, delay and share of visitors don't apply", async () => {
    const survey = heldSurvey({
      triggers: [{ actionClass: makeActionClass("never-fired") }],
      delay: 30,
      displayPercentage: 0,
    });
    const harness = await setUp([popup()], { surveys: [survey] });

    await visit(harness);

    expect(shownPopupIds(harness)).toEqual(["popup-1"]);
  });

  test("a survey whose Display options exclude the visitor keeps its Pop-up away", async () => {
    const harness = await setUp([popup()], { surveys: [heldSurvey({ displayOption: "displayOnce" })] });
    await visit(harness);
    const showId = webMessages(harness, "popup.show")[0].survey?.id;
    harness.receive({ type: "survey.displayCreated", id: showId });
    harness.receive({ type: "popup.closed", id: "popup-1" });

    await visit(harness, "/next");

    expect(shownPopupIds(harness)).toEqual(["popup-1"]);
  });

  test("so does the cooldown after a display", async () => {
    const harness = await setUp([popup()], { surveys: [heldSurvey({ recontactDays: 1 })] });
    await visit(harness);
    harness.receive({ type: "survey.displayCreated", id: webMessages(harness, "popup.show")[0].survey?.id });
    harness.receive({ type: "popup.closed", id: "popup-1" });

    await visit(harness, "/next");

    expect(shownPopupIds(harness)).toEqual(["popup-1"]);
  });

  test("and a segment the visitor is not in", async () => {
    const harness = await setUp([popup()], {
      surveys: [heldSurvey({ segment: { id: "segment-1", hasFilters: true } })],
    });

    await visit(harness);

    expect(shownPopupIds(harness)).toEqual([]);
  });

  test("a survey in none of the language the site set skips its Pop-up", async () => {
    const harness = await setUp([
      popup({
        surveyLanguageMatch: { keys: { "en-us": "default", "de-de": "de-DE" }, bases: { en: "default" } },
      }),
    ]);

    await harness.run("setLanguage", { language: "fr-FR" });
    await visit(harness);

    expect(shownPopupIds(harness)).toEqual([]);
  });

  test("of several on one page view the newest opens; the others are skipped, not queued", async () => {
    const harness = await setUp([buttonPopup({ id: "newer" }), buttonPopup({ id: "older" })]);
    await visit(harness);
    expect(shownPopupIds(harness)).toEqual(["newer"]);

    harness.receive({ type: "popup.shown", id: "newer" });
    harness.receive({ type: "popup.closed", id: "newer" });
    await harness.run("redrawCreatives", {});

    expect(shownPopupIds(harness)).toEqual(["newer"]);
  });

  test("one shown on an action opens when it fires", async () => {
    const harness = await setUp([buttonPopup({ showOn: "action", triggers: ["checkout"] })]);
    await visit(harness);
    expect(shownPopupIds(harness)).toEqual([]);

    await harness.run("track", { code: "checkout" });

    expect(shownPopupIds(harness)).toEqual(["popup-button"]);
  });

  test("one only a creative opens never opens on its own", async () => {
    const harness = await setUp([buttonPopup({ showOn: "creative" })]);

    await visit(harness);

    expect(shownPopupIds(harness)).toEqual([]);
  });
});

describe("its delay", () => {
  test("is called off when the page view ends, and starts again on the next one", async () => {
    const harness = await setUp([buttonPopup({ delaySeconds: 5 })]);
    await visit(harness);
    // The shell loads its images meanwhile.
    expect(webMessages(harness, "popup.prepare")).toHaveLength(1);

    await harness.advance(2_000);
    await visit(harness, "/other");
    await harness.advance(3_500);
    expect(shownPopupIds(harness)).toEqual([]);

    await harness.advance(2_000);
    expect(shownPopupIds(harness)).toEqual(["popup-button"]);
  });

  test("a failed survey fetch skips the Pop-up for the page view", async () => {
    const harness = await setUp([popup()], { surveyReply: { status: 500, body: "{}" } });

    await visit(harness);
    await harness.run("redrawCreatives", {});

    expect(shownPopupIds(harness)).toEqual([]);
    expect(harness.requests(isSurveyRequest("survey-1"))).toHaveLength(1);
  });

  test("ends with a survey on screen: the Pop-up is skipped, not queued", async () => {
    const triggered = makeSurvey({ id: "survey-2", triggers: [{ actionClass: makeActionClass() }] });
    const harness = await setUp([buttonPopup({ delaySeconds: 5 })], { surveys: [heldSurvey(), triggered] });
    await visit(harness);
    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual(["survey-2"]);

    await harness.advance(5_000);
    harness.receive({ type: "survey.closed", id: harness.showIdOf("survey-2") });
    await harness.advance(1_000);

    expect(shownPopupIds(harness)).toEqual([]);
  });
});

describe("while it is open", () => {
  test("no automatic survey opens, and it stays across route changes", async () => {
    const triggered = makeSurvey({ id: "survey-2", triggers: [{ actionClass: makeActionClass() }] });
    const harness = await setUp([buttonPopup()], { surveys: [heldSurvey(), triggered] });
    await visit(harness);
    harness.receive({ type: "popup.shown", id: "popup-button" });

    await harness.run("track", { code: "checkout" });
    await visit(harness, "/other");

    expect(harness.shownSurveyIds()).toEqual([]);
    expect(webMessages(harness, "popup.close")).toEqual([]);
    expect(shownPopupIds(harness)).toEqual(["popup-button"]);
  });

  test("a feedback button's press wins: the Pop-up closes and its Destination opens", async () => {
    const harness = await setUp([buttonPopup({ style: { ...STYLE, overlay: null } })], {
      creatives: [feedbackButton({ type: "link", url: "https://example.com/help" })],
    });
    await visit(harness);
    harness.receive({ type: "popup.shown", id: "popup-button" });

    harness.receive({ type: "creative.click", id: "creative-1" });

    expect(webMessages(harness, "popup.close")).toHaveLength(1);
    expect(webMessages(harness, "creative.openTab")).toEqual([
      { type: "creative.openTab", url: "https://example.com/help" },
    ]);
  });

  test("a press for the survey the Pop-up holds closes the Pop-up and opens it in the survey card", async () => {
    const harness = await setUp([popup({ style: { ...STYLE, overlay: null } })], {
      creatives: [feedbackButton({ type: "survey", surveyId: "survey-1", opensAs: "popup" })],
    });
    await visit(harness);
    harness.receive({ type: "popup.shown", id: "popup-1" });

    harness.receive({ type: "creative.click", id: "creative-1" });
    await harness.advance(1);

    expect(webMessages(harness, "popup.close")).toHaveLength(1);
    expect(harness.messages("survey.show")[0].props).toMatchObject({
      survey: { id: "survey-1" },
      creativeId: "creative-1",
    });
  });

  test("a press whose survey isn't loaded opens nothing and leaves the Pop-up open", async () => {
    const harness = await setUp([buttonPopup({ style: { ...STYLE, overlay: null } })], {
      creatives: [feedbackButton({ type: "survey", surveyId: "survey-gone", opensAs: "popup" })],
    });
    await visit(harness);
    harness.receive({ type: "popup.shown", id: "popup-button" });

    harness.receive({ type: "creative.click", id: "creative-1" });
    await harness.advance(1);

    expect(webMessages(harness, "popup.close")).toEqual([]);
    expect(harness.messages("survey.show")).toEqual([]);
  });

  test.each([
    ["logout", "logout", undefined],
    ["a switch to another user", "setUserId", { userId: "user-2" }],
  ])("%s closes it and frees the slot", async (_, name, args) => {
    const triggered = makeSurvey({
      id: "survey-2",
      triggers: [{ actionClass: makeActionClass() }],
      segment: OPEN_SEGMENT,
    });
    const harness = await setUp([buttonPopup()], {
      surveys: [heldSurvey(), triggered],
      user: makeUserState({ userId: "user-1", segments: [OPEN_SEGMENT.id] }, inMinutes(60)),
    });
    await visit(harness);
    harness.receive({ type: "popup.shown", id: "popup-button" });

    await harness.run(name, args);
    expect(webMessages(harness, "popup.close")).toHaveLength(1);

    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual(["survey-2"]);
  });
});

describe("closing", () => {
  test("without a survey it stays closed for the visit", async () => {
    const harness = await setUp([buttonPopup()]);
    await visit(harness);
    harness.receive({ type: "popup.shown", id: "popup-button" });

    harness.receive({ type: "popup.closed", id: "popup-button" });
    await visit(harness, "/next");

    expect(shownPopupIds(harness)).toEqual(["popup-button"]);
    expect(lastStored(harness, "formbricks-dismissed-creatives")).toBe('["popup-button"]');
  });

  test("with a survey nothing is remembered: the next page view opens it again, and the slot is free", async () => {
    const harness = await setUp([popup()]);
    await visit(harness);
    harness.receive({ type: "popup.shown", id: "popup-1" });

    harness.receive({ type: "popup.closed", id: "popup-1" });
    await visit(harness, "/next");

    expect(shownPopupIds(harness)).toEqual(["popup-1", "popup-1"]);
    expect(lastStored(harness, "formbricks-dismissed-creatives")).toBeUndefined();
    expect(harness.events("formbricks_survey_closed")).toEqual([{ surveyId: "survey-1" }]);
  });

  test("the Button opens its link, closes the Pop-up for the visit and counts a Click", async () => {
    const harness = await setUp([buttonPopup()]);
    await visit(harness);
    harness.receive({ type: "popup.shown", id: "popup-button" });

    harness.receive({ type: "popup.click", id: "popup-button" });
    await harness.advance(2_000);

    expect(webMessages(harness, "popup.close")).toHaveLength(1);
    expect(webMessages(harness, "creative.openTab")).toEqual([
      { type: "creative.openTab", url: "https://example.com/beta" },
    ]);
    expect(lastStored(harness, "formbricks-dismissed-creatives")).toBe('["popup-button"]');
    expect(sentEvents(harness)).toEqual([
      { creativeId: "popup-button", type: "impression" },
      { creativeId: "popup-button", type: "click" },
    ]);
  });

  test("the Button opens a website survey after freeing the slot, counted once it showed", async () => {
    const harness = await setUp([
      buttonPopup({ destination: { type: "survey", surveyId: "survey-1", opensAs: "popup" } }),
    ]);
    await visit(harness);
    harness.receive({ type: "popup.shown", id: "popup-button" });

    harness.receive({ type: "popup.click", id: "popup-button" });
    await harness.advance(1);
    harness.receive({ type: "survey.displayCreated", id: harness.showIdOf("survey-1") });
    await harness.advance(2_000);

    expect(harness.messages("survey.show")[0].props).toMatchObject({ creativeId: "popup-button" });
    expect(sentEvents(harness)).toContainEqual({ creativeId: "popup-button", type: "click" });
  });

  test("a survey without an ending card closes the Pop-up when it finishes; one with an ending stays", async () => {
    const harness = await setUp([popup()]);
    await visit(harness);
    const showId = webMessages(harness, "popup.show")[0].survey?.id;

    harness.receive({ type: "survey.finished", id: showId });

    expect(webMessages(harness, "popup.close")).toHaveLength(1);

    const withEnding = await setUp([popup()], {
      surveys: [heldSurvey({ endings: [{ id: "end", type: "endScreen" }] })],
    });
    await visit(withEnding);
    withEnding.receive({ type: "survey.finished", id: webMessages(withEnding, "popup.show")[0].survey?.id });

    expect(webMessages(withEnding, "popup.close")).toEqual([]);
  });
});

describe("counting", () => {
  test("one Impression per page view once shown, and one Click on the first answers sent", async () => {
    const harness = await setUp([popup()]);
    await visit(harness);
    const showId = webMessages(harness, "popup.show")[0].survey?.id;

    harness.receive({ type: "popup.shown", id: "popup-1" });
    harness.receive({ type: "survey.responseCreated", id: showId, responseId: "response-1" });
    harness.receive({ type: "survey.responseCreated", id: showId, responseId: "response-1" });
    await harness.advance(2_000);

    expect(sentEvents(harness)).toEqual([
      { creativeId: "popup-1", type: "impression" },
      { creativeId: "popup-1", type: "click" },
    ]);
  });

  test("a Pop-up the shell never showed counts nothing", async () => {
    const harness = await setUp([popup()]);
    await visit(harness);

    harness.receive({ type: "popup.closed", id: "popup-1" });
    await harness.advance(2_000);

    expect(sentEvents(harness)).toEqual([]);
  });
});
