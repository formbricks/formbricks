import { afterEach, describe, expect, test, vi } from "vitest";
import { type TCreativePayload } from "@formbricks/creatives";
import type { TShowConditionGroup } from "@formbricks/types/show-conditions";
import { APP_URL, WORKSPACE_ID, environmentBody, makeSurvey, makeTargetingList } from "@/tests/fixtures";
import { type THarness, createHarness, isSurveyRequest, isTargetingRequest } from "@/tests/harness";
import { DESKTOP, FRESH_STORAGE, PAGE, lastStored, setUpWeb, webMessages } from "@/web/tests/web-harness";
import { feedbackButton, shownCreativeIds, workspaceWith } from "./__mocks__/creatives-setup";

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

afterEach(() => {
  vi.useRealTimers();
});

const sentEvents = (harness: THarness) =>
  webMessages(harness, "creatives.events").map(({ url, body }) => ({
    url,
    body: JSON.parse(body) as unknown,
  }));

const EVENTS_URL = `${APP_URL}/api/v2/client/${WORKSPACE_ID}/creatives/events`;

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

  test("opens a survey inside its days, and starts the days again (ADR 0126)", async () => {
    const start = new Date("2026-03-01T12:00:00.000Z").getTime();
    const onDay = async (day: number, harness: THarness): Promise<void> => {
      vi.setSystemTime(start + day * 24 * 60 * 60 * 1000);
      // Long enough for the page's own refresh, which works out again which surveys may show.
      await harness.advance(60_000);
    };
    vi.useFakeTimers({ now: start });
    const survey = makeSurvey({ displayOption: "displayOnce", displayIntervalDays: 30 });
    const harness = await setUpWeb({ workspace: workspaceWith([feedbackButton()], [survey]) });
    await harness.run("checkPageUrl", { url: PAGE.url });
    const seeAndClose = (): void => {
      const id = harness.showIdOf(survey.id);
      harness.receive({ type: "survey.displayCreated", id });
      harness.receive({ type: "survey.closed", id });
    };
    await harness.run("track", { code: "checkout" });
    seeAndClose();

    await onDay(20, harness);
    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toHaveLength(1);
    harness.receive({ type: "creative.click", id: "creative-1" });
    await harness.advance(1);
    expect(harness.shownSurveyIds()).toHaveLength(2);
    seeAndClose();

    // 40 days after the first display, 20 after the press.
    await onDay(40, harness);
    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toHaveLength(2);

    await onDay(51, harness);
    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toHaveLength(3);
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
