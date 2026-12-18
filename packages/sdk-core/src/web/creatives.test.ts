import { afterEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_CREATIVE_STYLE, type TCreativePayload } from "@formbricks/creatives";
import type { TShowConditionGroup } from "@formbricks/types/show-conditions";
import {
  APP_URL,
  WORKSPACE_ID,
  environmentBody,
  inMinutes,
  makeSurvey,
  makeTargetingList,
  makeWorkspaceState,
} from "@/tests/fixtures";
import {
  type THarness,
  createHarness,
  isEnvironmentRequest,
  isSurveyRequest,
  isTargetingRequest,
} from "@/tests/harness";
import type { TWorkspaceStateSurvey } from "@/types/config";
import {
  DESKTOP,
  FRESH_STORAGE,
  PAGE,
  lastStored,
  pageAt,
  setUpWeb,
  webMessages,
} from "@/web/tests/web-harness";

/*
 * Creatives (ENG-3994, ENG-4000, ENG-4001), moved from the old JS Core's `lib/creatives/creatives.ts`
 * and `events.ts`. SDK Core decides what the page shows and counts it; the web shell draws what it is
 * sent (`creatives.show`), makes the events request and reports presses (`creative.click`, `.dismiss`).
 * Drawing, layout and appearance are the shell's and are tested there.
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const feedbackButton = (overrides: Partial<TCreativePayload> = {}): TCreativePayload =>
  ({
    id: "creative-1",
    type: "feedbackButton",
    defaultLanguage: "en-US",
    style: DEFAULT_CREATIVE_STYLE,
    content: { label: { "en-US": "Feedback" }, icon: null },
    position: { desktop: { edge: "right", offset: 50 }, phone: null },
    destination: { type: "survey", surveyId: "survey-1", opensAs: "popup" },
    showOn: "pageView",
    triggers: [],
    conditions: null,
    displayPercentage: null,
    startAt: null,
    endAt: null,
    ...overrides,
  }) as TCreativePayload;

const banner = (id: string): TCreativePayload => ({
  ...feedbackButton(),
  id,
  type: "banner",
  content: {
    message: { "en-US": [{ text: `Notice ${id}` }] },
    button: null,
    dismissible: true,
    accessibleName: null,
  },
  labels: { siteNotice: { "en-US": "Site notice" }, dismiss: { "en-US": "Dismiss" } },
  position: { desktop: { placement: "top", layout: "inPage" }, phone: null },
  destination: null,
});

const workspaceWith = (creatives: TCreativePayload[], surveys: TWorkspaceStateSurvey[] = [makeSurvey()]) => {
  const workspace = makeWorkspaceState({ surveys });
  return { ...workspace, data: { ...workspace.data, creatives } };
};

/** The ids of the creatives the shell was last told to show. */
const shownCreativeIds = (harness: THarness): string[] | undefined =>
  webMessages(harness, "creatives.show")
    .at(-1)
    ?.views.map(({ id }) => id);

const sentEvents = (harness: THarness) =>
  webMessages(harness, "creatives.events").map(({ url, body }) => ({
    url,
    body: JSON.parse(body) as unknown,
  }));

const EVENTS_URL = `${APP_URL}/api/v2/client/${WORKSPACE_ID}/creatives/events`;

describe("what the page shows", () => {
  test("setup shows the creatives the state delivers", async () => {
    const harness = await setUpWeb({ workspace: workspaceWith([feedbackButton()]) });

    await harness.run("checkPageUrl", { url: PAGE.url });

    expect(shownCreativeIds(harness)).toEqual(["creative-1"]);
  });

  test("an unchanged page view sends nothing new", async () => {
    const harness = await setUpWeb({ workspace: workspaceWith([feedbackButton()]) });

    await harness.run("checkPageUrl", { url: PAGE.url });
    await harness.run("checkPageUrl", { url: PAGE.url });

    expect(webMessages(harness, "creatives.show")).toHaveLength(1);
  });

  test("appears at its start time and goes at its end time", async () => {
    const harness = await setUpWeb({
      workspace: workspaceWith([feedbackButton({ startAt: inMinutes(2), endAt: inMinutes(5) })]),
    });

    await harness.run("checkPageUrl", { url: PAGE.url });
    expect(shownCreativeIds(harness) ?? []).toEqual([]);

    await harness.advance(2 * 60_000);
    expect(shownCreativeIds(harness)).toEqual(["creative-1"]);

    await harness.advance(3 * 60_000);
    expect(shownCreativeIds(harness)).toEqual([]);
  });

  test("checks Show when against the page facts the shell sent", async () => {
    const onPlans: TShowConditionGroup = {
      id: "root",
      connector: "and",
      conditions: [
        {
          id: "url",
          leftOperand: { type: "page", value: "currentUrl" },
          operator: "contains",
          rightOperand: { type: "static", value: "/plans" },
        },
      ],
    };
    const harness = await setUpWeb({ workspace: workspaceWith([feedbackButton({ conditions: onPlans })]) });

    await harness.run("checkPageUrl", { url: PAGE.url });
    expect(shownCreativeIds(harness) ?? []).toEqual([]);

    harness.receive({ type: "page.facts", page: pageAt("/plans") });
    await harness.run("checkPageUrl", { url: pageAt("/plans").url });
    expect(shownCreativeIds(harness)).toEqual(["creative-1"]);
  });

  test("shows a creative on an action once it fires on the page, until the next page", async () => {
    const harness = await setUpWeb({
      workspace: workspaceWith([feedbackButton({ showOn: "action", triggers: ["checkout"] })]),
    });

    await harness.run("checkPageUrl", { url: PAGE.url });
    expect(shownCreativeIds(harness) ?? []).toEqual([]);

    await harness.run("track", { code: "checkout" });
    expect(shownCreativeIds(harness)).toEqual(["creative-1"]);

    harness.receive({ type: "page.facts", page: pageAt("/plans") });
    await harness.run("checkPageUrl", { url: pageAt("/plans").url });
    expect(shownCreativeIds(harness)).toEqual([]);
  });

  test("rolls the share of visitors once and keeps it in the browser's local storage", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.3);
    const harness = await setUpWeb({ workspace: workspaceWith([feedbackButton({ displayPercentage: 50 })]) });

    await harness.run("checkPageUrl", { url: PAGE.url });

    expect(shownCreativeIds(harness)).toEqual(["creative-1"]);
    const saved = webMessages(harness, "web.storage.save").find(
      ({ key }) => key === "formbricks-creative-share"
    );
    expect(saved).toMatchObject({ area: "local" });
    expect(JSON.parse(saved?.value ?? "{}")).toEqual({ "creative-1": 30 });
  });

  test("at start the cached state's creatives show, and a failed refresh takes them off again", async () => {
    const first = await setUpWeb({ workspace: workspaceWith([feedbackButton()]) });
    const saved = first.lastSaved() as { workspace: { expiresAt: string } };
    saved.workspace.expiresAt = inMinutes(-1);

    const harness = await createHarness({ build: "web" });
    harness.route(isEnvironmentRequest, () => ({ status: 500, body: "" }));
    harness.start({ platform: "web-shell", saved: JSON.stringify(saved) });
    harness.receive({ type: "web.start", device: DESKTOP, page: PAGE, stored: FRESH_STORAGE });
    await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL }, 60_000);

    expect(webMessages(harness, "creatives.show").map(({ views }) => views.map(({ id }) => id))).toEqual([
      ["creative-1"],
      [],
    ]);
  });

  describe("language (ENG-4003)", () => {
    const english = { default: true, enabled: true, language: { code: "en-US", alias: null } };
    const german = { default: false, enabled: true, language: { code: "de-DE", alias: null } };
    // As the server precomputes `en-US` (default) and `de-DE` for the page.
    const englishAndGerman = {
      keys: { "en-us": "default", en: "default", "de-de": "de-DE", de: "de-DE" },
      bases: { en: "default", de: "de-DE" },
    };
    const bilingualButton = feedbackButton({
      languages: [english, german],
      languageMatch: englishAndGerman,
      surveyLanguageMatch: englishAndGerman,
      content: { label: { "en-US": "Feedback", "de-DE": "Feedback geben" }, icon: null },
    });

    const shownLabel = (harness: THarness): unknown =>
      (webMessages(harness, "creatives.show").at(-1)?.views[0] as { label?: unknown } | undefined)?.label;

    test("setLanguage relabels a creative once the shell asks for a redraw", async () => {
      const harness = await setUpWeb({ workspace: workspaceWith([bilingualButton]) });
      await harness.run("checkPageUrl", { url: PAGE.url });
      expect(shownLabel(harness)).toBe("Feedback");

      await harness.run("setLanguage", { language: "de-AT" });
      await harness.run("redrawCreatives", {});

      expect(shownLabel(harness)).toBe("Feedback geben");
    });

    test("hides a creative when its survey lacks the language the site set", async () => {
      const harness = await setUpWeb({ workspace: workspaceWith([bilingualButton]) });

      await harness.run("setLanguage", { language: "fr-FR" });
      await harness.run("redrawCreatives", {});

      expect(shownCreativeIds(harness) ?? []).toEqual([]);
    });
  });
});

describe("a banner the visitor dismisses", () => {
  test("stays closed for the visit, across page loads", async () => {
    const first = await setUpWeb({ workspace: workspaceWith([banner("banner-1")]) });
    await first.run("checkPageUrl", { url: PAGE.url });
    expect(shownCreativeIds(first)).toEqual(["banner-1"]);

    first.receive({ type: "creative.dismiss", id: "banner-1" });

    expect(shownCreativeIds(first)).toEqual([]);
    const dismissed = lastStored(first, "formbricks-dismissed-creatives");
    expect(dismissed).toBe('["banner-1"]');

    const next = await setUpWeb({
      workspace: workspaceWith([banner("banner-1")]),
      stored: { ...FRESH_STORAGE, "formbricks-dismissed-creatives": dismissed ?? null },
    });
    await next.run("checkPageUrl", { url: PAGE.url });
    expect(shownCreativeIds(next) ?? []).toEqual([]);
  });
});

describe("pressing a creative", () => {
  test("a link Destination opens in a new tab and counts a Click", async () => {
    const harness = await setUpWeb({
      workspace: workspaceWith([
        feedbackButton({ destination: { type: "link", url: "https://example.com/help" } }),
      ]),
    });
    await harness.run("checkPageUrl", { url: PAGE.url });

    harness.receive({ type: "creative.click", id: "creative-1" });
    await harness.advance(2_000);

    expect(webMessages(harness, "creative.openTab")).toEqual([
      { type: "creative.openTab", url: "https://example.com/help" },
    ]);
    expect(sentEvents(harness).at(-1)?.body).toMatchObject({
      events: [
        { creativeId: "creative-1", type: "impression" },
        { creativeId: "creative-1", type: "click" },
      ],
    });
  });

  test("a popup survey opens right away with the creative, past its delay and show conditions", async () => {
    const neverShows: TShowConditionGroup = {
      id: "root",
      connector: "and",
      conditions: [
        {
          id: "url",
          leftOperand: { type: "page", value: "currentUrl" },
          operator: "contains",
          rightOperand: { type: "static", value: "/nowhere" },
        },
      ],
    };
    const harness = await setUpWeb({
      workspace: workspaceWith([feedbackButton()], [makeSurvey({ delay: 30, showConditions: neverShows })]),
    });
    await harness.run("checkPageUrl", { url: PAGE.url });

    harness.receive({ type: "creative.click", id: "creative-1" });
    await harness.advance(1);

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
    const [show] = harness.messages("survey.show");
    // The visitor asked for it: it takes the focus, overlay or not.
    expect(show.props).toMatchObject({ creativeId: "creative-1", autoFocus: true });
    expect(show.props).not.toHaveProperty("action");
  });

  test("from the Targeting list, the survey is fetched and opens with the creative's changes", async () => {
    const survey = makeSurvey({ delay: 30, autoClose: 10, questions: [{ id: "q1" }] });
    const list = makeTargetingList({ surveys: [survey] });
    const harness = await createHarness({ build: "web" });
    harness.serveTargeting({ surveys: [survey] });
    harness.route(isTargetingRequest, () => ({
      status: 200,
      body: environmentBody({ ...list, data: { ...list.data, creatives: [feedbackButton()] } }),
    }));
    harness.start({ platform: "web-shell" });
    harness.receive({ type: "web.start", device: DESKTOP, page: PAGE, stored: FRESH_STORAGE });
    await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL });
    await harness.run("checkPageUrl", { url: PAGE.url });

    harness.receive({ type: "creative.click", id: "creative-1" });
    await harness.advance(1);

    expect(harness.requests(isSurveyRequest("survey-1"))).toHaveLength(1);
    expect(harness.messages("survey.show")[0].props.survey).toEqual({ ...survey, delay: 0, autoClose: null });
  });

  test("a second press while the survey's fetch is out opens it once, as that press's", async () => {
    const survey = makeSurvey({ questions: [{ id: "q1" }] });
    const list = makeTargetingList({ surveys: [survey] });
    const harness = await createHarness({ build: "web" });
    harness.serveTargeting({ surveys: [survey] });
    harness.route(isTargetingRequest, () => ({
      status: 200,
      body: environmentBody({ ...list, data: { ...list.data, creatives: [feedbackButton()] } }),
    }));
    harness.route(isSurveyRequest(), () => "hang");
    harness.start({ platform: "web-shell" });
    harness.receive({ type: "web.start", device: DESKTOP, page: PAGE, stored: FRESH_STORAGE });
    await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL });
    await harness.run("checkPageUrl", { url: PAGE.url });

    harness.receive({ type: "creative.click", id: "creative-1" });
    harness.receive({ type: "creative.click", id: "creative-1" });
    await harness.advance(1);
    for (const { id } of harness.requests(isSurveyRequest())) {
      harness.respond(id, { status: 200, body: JSON.stringify({ data: survey }) });
    }
    await harness.advance(1);

    expect(harness.requests(isSurveyRequest())).toHaveLength(2);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
    // The first press, called off, took only its own entries with it.
    expect(harness.messages("survey.show")[0].props).toMatchObject({
      creativeId: "creative-1",
      autoFocus: true,
    });
  });

  test("a press whose survey fetch failed leaves nothing behind for the survey's next ordinary show", async () => {
    const survey = makeSurvey({ questions: [{ id: "q1" }] });
    const list = makeTargetingList({ surveys: [survey] });
    const harness = await createHarness({ build: "web" });
    harness.serveTargeting({ surveys: [survey] });
    harness.route(isTargetingRequest, () => ({
      status: 200,
      body: environmentBody({ ...list, data: { ...list.data, creatives: [feedbackButton()] } }),
    }));
    let surveyFetches = 0;
    harness.route(isSurveyRequest(), () => {
      surveyFetches += 1;
      return surveyFetches === 1
        ? { status: 500, body: "{}" }
        : { status: 200, body: JSON.stringify({ data: survey }) };
    });
    harness.start({ platform: "web-shell" });
    harness.receive({ type: "web.start", device: DESKTOP, page: PAGE, stored: FRESH_STORAGE });
    await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL });
    await harness.run("checkPageUrl", { url: PAGE.url });

    harness.receive({ type: "creative.click", id: "creative-1" });
    await harness.advance(1);
    expect(harness.shownSurveyIds()).toEqual([]);

    await harness.run("track", { code: "checkout" });
    harness.receive({ type: "survey.displayCreated", id: harness.showIdOf("survey-1") });
    await harness.advance(2_000);

    expect(harness.messages("survey.show")[0].props).not.toHaveProperty("creativeId");
    expect(harness.messages("survey.show")[0].props).not.toHaveProperty("autoFocus");
    const clicks = sentEvents(harness)
      .flatMap(({ body }) => (body as { events: { type: string }[] }).events)
      .filter(({ type }) => type === "click");
    expect(clicks).toEqual([]);
  });

  test("a press called off by another while its fetch is out leaves nothing behind either", async () => {
    const surveys = [makeSurvey({ questions: [{ id: "q1" }] }), makeSurvey({ id: "survey-2" })];
    const list = makeTargetingList({ surveys });
    const creatives = [
      feedbackButton(),
      feedbackButton({
        id: "creative-2",
        destination: { type: "survey", surveyId: "survey-2", opensAs: "popup" },
      }),
    ];
    const harness = await createHarness({ build: "web" });
    harness.serveTargeting({ surveys });
    harness.route(isTargetingRequest, () => ({
      status: 200,
      body: environmentBody({ ...list, data: { ...list.data, creatives } }),
    }));
    harness.route(isSurveyRequest("survey-1"), () => "hang");
    harness.start({ platform: "web-shell" });
    harness.receive({ type: "web.start", device: DESKTOP, page: PAGE, stored: FRESH_STORAGE });
    await harness.run("setup", { workspaceId: WORKSPACE_ID, appUrl: APP_URL });
    await harness.run("checkPageUrl", { url: PAGE.url });

    harness.receive({ type: "creative.click", id: "creative-1" });
    await harness.advance(1);
    harness.receive({ type: "creative.click", id: "creative-2" });
    await harness.advance(1);
    harness.respond(harness.requests(isSurveyRequest("survey-1"))[0].id, {
      status: 200,
      body: JSON.stringify({ data: surveys[0] }),
    });
    await harness.advance(1);
    harness.receive({ type: "survey.closed", id: harness.showIdOf("survey-2") });

    harness.route(isSurveyRequest("survey-1"), () => ({
      status: 200,
      body: JSON.stringify({ data: surveys[0] }),
    }));
    await harness.run("track", { code: "checkout" });
    await harness.advance(1);

    expect(harness.shownSurveyIds()).toEqual(["survey-2", "survey-1"]);
    expect(harness.messages("survey.show").at(-1)?.props).not.toHaveProperty("creativeId");
  });

  test("the Click counts once the survey showed, and never when it failed to show", async () => {
    const harness = await setUpWeb({ workspace: workspaceWith([feedbackButton()]) });
    await harness.run("checkPageUrl", { url: PAGE.url });

    harness.receive({ type: "creative.click", id: "creative-1" });
    await harness.advance(1);
    const failedShow = harness.showIdOf("survey-1");
    harness.receive({ type: "survey.failed", id: failedShow, reason: "load error" });

    harness.receive({ type: "creative.click", id: "creative-1" });
    await harness.advance(1);
    harness.receive({ type: "survey.displayCreated", id: harness.showIdOf("survey-1") });
    await harness.advance(2_000);

    const clicks = sentEvents(harness)
      .flatMap(({ body }) => (body as { events: { type: string }[] }).events)
      .filter(({ type }) => type === "click");
    expect(clicks).toHaveLength(1);
  });

  test("a press closes the survey on screen first, reported as closed, and does nothing on its own", async () => {
    const other = makeSurvey({ id: "survey-2" });
    const harness = await setUpWeb({ workspace: workspaceWith([feedbackButton()], [other, makeSurvey()]) });
    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual(["survey-2"]);
    const otherShow = harness.showIdOf("survey-2");

    harness.receive({ type: "creative.click", id: "creative-1" });
    await harness.advance(1);

    expect(harness.messages("survey.close")).toEqual([{ type: "survey.close", id: otherShow }]);
    expect(harness.events("formbricks_survey_closed")).toEqual([{ surveyId: "survey-2" }]);
    expect(harness.shownSurveyIds()).toEqual(["survey-2", "survey-1"]);

    // Pressed again while its own survey is open: nothing happens.
    harness.receive({ type: "creative.click", id: "creative-1" });
    await harness.advance(1);
    expect(harness.shownSurveyIds()).toEqual(["survey-2", "survey-1"]);
  });
});

describe("counting", () => {
  test("one Impression per creative and page view, sent 2 s later to the events endpoint", async () => {
    const harness = await setUpWeb({ workspace: workspaceWith([feedbackButton()]) });

    await harness.run("checkPageUrl", { url: PAGE.url });
    await harness.run("checkPageUrl", { url: PAGE.url });
    expect(sentEvents(harness)).toEqual([]);

    await harness.advance(2_000);
    expect(sentEvents(harness)).toEqual([
      {
        url: EVENTS_URL,
        body: {
          page: "shop.example.com/checkout/cart",
          deviceType: "desktop",
          events: [{ creativeId: "creative-1", type: "impression" }],
        },
      },
    ]);
  });

  test("what is waiting goes out as soon as the page is hidden", async () => {
    const harness = await setUpWeb({ workspace: workspaceWith([feedbackButton()]) });
    await harness.run("checkPageUrl", { url: PAGE.url });

    harness.receive({ type: "page.hidden" });

    expect(sentEvents(harness)).toHaveLength(1);
  });
});
