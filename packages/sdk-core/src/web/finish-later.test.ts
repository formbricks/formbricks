import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { inMinutes, makeUserState } from "@/tests/fixtures";
import { type THarness, type THttpReply, isSurveyRequest } from "@/tests/harness";
import {
  DAY_MS,
  EARLIER,
  HOUR_MS,
  KEY,
  RESPONSE_ID,
  browserOf,
  comeBack,
  continueWith,
  entry,
  held,
  isContinueRequest,
  isRestartRequest,
  leaveUnfinished,
  loadPage,
  save,
  survey,
  track,
  writes,
} from "@/web/tests/finish-later-fixtures";
import { feedbackButton, popup, sentEvents } from "@/web/tests/popup-fixtures";
import { PAGE, webMessages } from "@/web/tests/web-harness";

/*
 * Finish later on a website (ENG-8577, ADR 0121, 0124, 0125): the browser keeps the key of the response in progress
 * and continues it when the survey shows again. The fake shell reports each stored save
 * (`survey.responseSaved`), as the renderer does.
 */

beforeEach(() => {
  vi.setSystemTime(new Date("2027-01-10T12:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("keeping the key", () => {
  test("asks for a key only while the survey has Finish later on", async () => {
    const on = await loadPage([survey()]);
    await track(on);
    expect(on.messages("survey.show")[0].props).toMatchObject({ requestContinueKey: true });

    const off = await loadPage([survey(null)]);
    await track(off);
    expect(off.messages("survey.show")[0].props).not.toHaveProperty("requestContinueKey");
  });

  test.each(["24h", "1w", "1m"])(
    "saves it in an entry of its own, outside the saved data (%s)",
    async (duration) => {
      const harness = await loadPage([survey(duration)]);
      await track(harness);

      save(harness, { continueKey: KEY });

      expect(writes(harness)).toEqual([["survey-1", entry(duration), false]]);
      expect(browserOf(harness).saved).not.toContain(KEY);
      expect(webMessages(harness, "survey.keyKept")).toEqual([
        { type: "survey.keyKept", id: harness.showIdOf("survey-1"), key: KEY },
      ]);
    }
  );

  test("every later save moves the end, also one stored after the survey closed", async () => {
    const harness = await loadPage([survey()]);
    await track(harness);
    save(harness, { continueKey: KEY });

    await harness.advance(HOUR_MS / 2);
    harness.receive({ type: "survey.closed", id: harness.showIdOf("survey-1") });
    save(harness);

    expect(held(harness)).toEqual({ "survey-1": entry("1w") });
    expect(webMessages(harness, "survey.keyKept").at(-1)).toMatchObject({ key: KEY });
  });

  test("a finished response takes its key away", async () => {
    const harness = await loadPage([survey()]);
    await track(harness);
    save(harness, { continueKey: KEY });

    save(harness, { finished: true });

    expect(held(harness)).toEqual({});
    expect(webMessages(harness, "survey.keyKept").at(-1)).toMatchObject({ key: null });
  });

  test("a late save of an earlier response leaves the key of the newer one", async () => {
    const harness = await loadPage([survey()]);
    await track(harness);
    save(harness, { continueKey: KEY });

    save(harness, { responseId: "response-0", finished: true });
    save(harness, { responseId: "response-0" });

    expect(held(harness)["survey-1"]).toContain(KEY);
    expect(webMessages(harness, "survey.keyKept").at(-1)).toMatchObject({ key: null });
  });

  test("for When the browser closes, a session cookie holds it", async () => {
    const harness = await loadPage([survey("browserClose")]);
    await track(harness);

    save(harness, { continueKey: KEY });
    const first = Date.now();
    await harness.advance(60_000);
    save(harness);

    expect(writes(harness)).toEqual([
      ["survey-1", entry("browserClose", first), true],
      ["survey-1", entry("browserClose"), true],
    ]);

    save(harness, { finished: true });
    expect(writes(harness).at(-1)).toEqual(["survey-1", null, false]);
  });

  test("logout forgets it, every other entry included, and a save stored after it is ignored", async () => {
    const inProgress = { "survey-2": entry("1w", Date.now(), "other.key") };
    const harness = await loadPage([survey()], { inProgress });
    await track(harness);
    save(harness, { continueKey: KEY });

    await harness.run("logout");
    const count = writes(harness).length;
    save(harness, { continueKey: KEY });

    expect(writes(harness)).toHaveLength(count);
    expect(webMessages(harness, "inProgress.clear")).toHaveLength(1);
    expect(webMessages(harness, "survey.keyKept").at(-1)).toMatchObject({ key: null });
  });
});

describe("when another tab changed the entry", () => {
  const tellEntries = (harness: THarness, entries: Record<string, string>) => {
    harness.receive({ type: "inProgress.entries", entries });
  };

  test("a removed one is not written back, by a save or by a refresh", async () => {
    const harness = await loadPage([survey()], await leaveUnfinished());
    await track(harness);
    const count = writes(harness).length;

    tellEntries(harness, {});
    save(harness);
    await track(harness);

    expect(writes(harness)).toHaveLength(count);
    expect(webMessages(harness, "survey.keyKept").at(-1)).toMatchObject({ key: null });
  });

  test("the key of its newer response stays when this tab's first save returns late", async () => {
    const harness = await loadPage([survey()]);
    await track(harness);
    const newer = entry("1w", Date.now(), "response-2.other");
    tellEntries(harness, { "survey-1": newer });

    save(harness, { continueKey: KEY });

    expect(writes(harness)).toEqual([]);
    expect(webMessages(harness, "survey.keyKept").at(-1)).toMatchObject({ key: null });
  });

  test("a logout there keeps this tab's first save from bringing a key back; the next show gets one", async () => {
    const harness = await loadPage([survey()]);
    await track(harness);
    tellEntries(harness, { "": "1799999999999" });

    save(harness, { continueKey: KEY });
    expect(writes(harness)).toEqual([]);
    expect(webMessages(harness, "survey.keyKept").at(-1)).toMatchObject({ key: null });

    harness.receive({ type: "survey.closed", id: harness.showIdOf("survey-1") });
    await track(harness);
    const id = harness.messages("survey.show").at(-1)?.id;
    harness.receive({
      type: "survey.responseSaved",
      id,
      responseId: RESPONSE_ID,
      continueKey: KEY,
      finished: false,
    });
    expect(writes(harness)).toEqual([["survey-1", entry("1w"), false]]);
  });

  test("the key of its newer response stays when this tab's one is finished", async () => {
    const harness = await loadPage([survey()], await leaveUnfinished());
    await track(harness);
    const count = writes(harness).length;

    tellEntries(harness, { "survey-1": entry("1w", Date.now(), "response-2.other") });
    save(harness, { finished: true });

    expect(writes(harness)).toHaveLength(count);
  });

  test("an unfinished survey finished there no longer skips its Display options here", async () => {
    const once = () => survey("1w", { displayOption: "displayOnce" });
    const first = await loadPage([once()]);
    await track(first);
    first.receive({ type: "survey.displayCreated", id: first.showIdOf("survey-1") });
    save(first, { continueKey: KEY });
    const harness = await loadPage([once()], browserOf(first));

    tellEntries(harness, {});
    await track(harness);

    expect(harness.shownSurveyIds()).toEqual([]);
  });
});

describe("coming back", () => {
  const shownProps = (harness: THarness) => harness.messages("survey.show").at(-1)?.props;

  test("the survey shows with the earlier answers and the Embedded Data the response has", async () => {
    const browser = await leaveUnfinished();
    const harness = await loadPage([survey()], browser);
    await harness.run("setEmbeddedData", { data: { plan: "free", page: "pricing" } });
    await track(harness);

    const [request, ...more] = harness.requests(isContinueRequest);
    expect(more).toEqual([]);
    expect(JSON.parse(request.body ?? "")).toEqual({ surveyId: "survey-1", key: KEY });
    expect(shownProps(harness)).toMatchObject({
      survey: { id: "survey-1", questions: [{ id: "q1" }] },
      continuedResponse: EARLIER.continuedResponse,
      hiddenFieldsRecord: { plan: "pro" },
    });
    expect(shownProps(harness)?.hiddenFieldsRecord).toEqual({ plan: "pro" });
  });

  test("the key is in no URL, event or log line", async () => {
    const browser = await leaveUnfinished();
    const harness = await loadPage([survey()], browser);
    await track(harness);
    save(harness);

    const told = harness.sent.filter(({ type }) => type === "event" || type === "log");
    expect(JSON.stringify([told, harness.requests().map(({ url }) => url)])).not.toContain("secret");
  });

  test("an identified visitor continues too", async () => {
    const segment = { id: "segment-1", hasFilters: true };
    const user = makeUserState(
      { userId: "user-1", contactId: "contact-1", segments: [segment.id] },
      inMinutes(30)
    );
    const first = await loadPage([survey("1w", { segment })]);
    first.serve({ user });
    await first.run("setUserId", { userId: "user-1" });
    await track(first);
    save(first, { continueKey: KEY });

    const harness = await loadPage([survey("1w", { segment })], browserOf(first));
    await track(harness);

    expect(shownProps(harness)).toMatchObject({
      contactId: "contact-1",
      continuedResponse: { id: RESPONSE_ID },
    });
  });

  test("a session cookie continues as well", async () => {
    const inProgress = { "survey-1": entry("browserClose") };
    const harness = await loadPage([survey("browserClose")], { inProgress });
    await track(harness);

    expect(shownProps(harness)).toMatchObject({ continuedResponse: { id: RESPONSE_ID } });
  });

  test.each<[string, THttpReply]>([
    ["the network fails", "network"],
    ["the server fails", { status: 500, body: "{}" }],
    ["the answer can't be read", { status: 200, body: "<html>" }],
    ["the answer holds no answers field", continueWith({})],
  ])("when %s, the survey is skipped until its next trigger and the key stays", async (_, reply) => {
    const browser = await leaveUnfinished();
    const harness = await loadPage([survey()], browser, { reply });
    await track(harness);
    expect(harness.shownSurveyIds()).toEqual([]);
    expect(harness.requests(isContinueRequest)).toHaveLength(1);

    harness.route(isContinueRequest, () => continueWith(EARLIER));
    await track(harness);
    expect(shownProps(harness)).toMatchObject({ continuedResponse: { id: RESPONSE_ID } });
  });

  test("nothing left to continue: the survey is empty and the key goes", async () => {
    const browser = await leaveUnfinished();
    const reply = continueWith({ continuedResponse: null, embeddedData: {} });
    const harness = await loadPage([survey()], browser, { reply });
    await track(harness);

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
    expect(shownProps(harness)).not.toHaveProperty("continuedResponse");
    expect(held(harness)).toEqual({});
  });

  test("a survey that can't be fetched keeps its key, whatever the answer about the response", async () => {
    const browser = await leaveUnfinished();
    const reply = continueWith({ continuedResponse: null, embeddedData: {} });
    const harness = await loadPage([survey()], browser, { reply });
    harness.route(isSurveyRequest(), () => ({ status: 404, body: "{}" }));
    await track(harness);

    expect(harness.shownSurveyIds()).toEqual([]);
    expect(held(harness)["survey-1"]).toContain(KEY);
  });

  test("continuing records no display, so no other survey waits for it", async () => {
    const browser = await leaveUnfinished();
    const harness = await loadPage([survey()], browser);
    await track(harness);
    save(harness);

    expect(harness.lastSaved()?.user).toMatchObject({ data: { displays: [], lastDisplayAt: null } });
  });

  test("after its time ran out, no call is made and the survey is empty", async () => {
    const browser = await leaveUnfinished("24h");
    vi.setSystemTime(Date.now() + DAY_MS);
    const harness = await loadPage([survey("24h")], browser);
    await track(harness);

    expect(harness.requests(isContinueRequest)).toEqual([]);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
    expect(held(harness)).toEqual({});
  });
});

describe("Restart", () => {
  const ENDED: THttpReply = { status: 200, body: JSON.stringify({ data: {} }) };
  const continued = async (reply: THttpReply, duration = "1w"): Promise<THarness> => {
    const harness = await loadPage([survey(duration)], await leaveUnfinished(duration));
    harness.route(isRestartRequest, () => reply);
    await harness.run("setEmbeddedData", { data: { page: "pricing" } });
    await track(harness);
    return harness;
  };
  const restart = async (harness: THarness) => {
    harness.receive({ type: "survey.restart", id: harness.showIdOf("survey-1") });
    await harness.advance(2_000);
    return webMessages(harness, "survey.restarted");
  };

  test("ends the key on the server and here, and starts over with this page's Embedded Data", async () => {
    const harness = await continued(ENDED);
    const id = harness.showIdOf("survey-1");

    expect(await restart(harness)).toEqual([
      { type: "survey.restarted", id, isRestarted: true, hiddenFieldsRecord: { page: "pricing" } },
    ]);
    const [request, ...more] = harness.requests(isRestartRequest);
    expect(more).toEqual([]);
    expect(JSON.parse(request.body ?? "")).toEqual({ surveyId: "survey-1", key: KEY });
    expect(held(harness)).toEqual({});

    save(harness, { responseId: "response-2", continueKey: "response-2.other" });
    expect(held(harness)["survey-1"]).toContain("response-2.other");
  });

  test("a newer response another tab started keeps its key", async () => {
    const harness = await continued(ENDED);
    const newer = entry("1w", Date.now(), "response-2.other");
    harness.receive({ type: "inProgress.entries", entries: { "survey-1": newer } });

    expect(await restart(harness)).toMatchObject([{ isRestarted: true }]);

    const bodies = harness.requests(isRestartRequest).map(({ body }) => JSON.parse(body ?? "") as unknown);
    expect(bodies).toEqual([{ surveyId: "survey-1", key: KEY }]);
    expect(writes(harness)).not.toContainEqual(["survey-1", null, false]);
  });

  test("removes the session cookie", async () => {
    const inProgress = { "survey-1": entry("browserClose") };
    const harness = await loadPage([survey("browserClose")], { inProgress });
    harness.route(isRestartRequest, () => ENDED);
    await track(harness);
    await restart(harness);
    expect(writes(harness)).toEqual([["survey-1", null, false]]);
  });

  test.each<[string, THttpReply, number]>([
    ["the network fails twice", "network", 2],
    ["the server fails twice", { status: 500, body: "{}" }, 2],
    ["the server refuses it", { status: 429, body: "{}" }, 1],
  ])("when %s, it says so and the key stays", async (_, reply, calls) => {
    const harness = await continued(reply);
    expect(await restart(harness)).toMatchObject([{ isRestarted: false }]);
    expect(harness.requests(isRestartRequest)).toHaveLength(calls);
    expect(held(harness)["survey-1"]).toContain(KEY);
  });

  test("without a key there is nothing to end; after a logout there is no survey to restart", async () => {
    const harness = await loadPage([survey()]);
    await track(harness);
    expect(await restart(harness)).toMatchObject([{ isRestarted: true }]);

    await harness.run("logout");
    expect((await restart(harness)).at(-1)).toMatchObject({ isRestarted: false });
    expect(harness.requests(isRestartRequest)).toEqual([]);
  });
});

describe("when the creator changes the setting", () => {
  test("a new time counts from the last answer", async () => {
    const browser = await leaveUnfinished("24h");
    const answeredAt = Date.now();
    const harness = await comeBack(browser, [survey("1m")]);

    expect(held(harness)).toEqual({ "survey-1": entry("1m", answeredAt) });
  });

  test("a shorter time that is over ends it", async () => {
    const harness = await comeBack(await leaveUnfinished("1m"), [survey("24h")], { afterMs: 2 * DAY_MS });
    expect(held(harness)).toEqual({});
  });

  test("When the browser closes moves it to a cookie, and back", async () => {
    const browser = await leaveUnfinished("1w");
    const answeredAt = Date.now();
    const toCookie = await comeBack(browser, [survey("browserClose")]);
    expect(writes(toCookie)).toEqual([["survey-1", entry("browserClose", answeredAt), true]]);

    const back = await comeBack(browserOf(toCookie), [survey("1w")]);
    expect(writes(back)).toEqual([["survey-1", entry("1w", answeredAt), false]]);
  });

  test("switched off, the key goes", async () => {
    const harness = await comeBack(await leaveUnfinished(), [survey(null)]);
    expect(held(harness)).toEqual({});
  });

  test("a survey that left the list, paused for example, keeps its key until its end", async () => {
    const other = survey(null, { id: "survey-2" });
    const paused = await comeBack(await leaveUnfinished("1w"), [other]);
    expect(held(paused)["survey-1"]).toContain(KEY);

    const later = await comeBack(browserOf(paused), [other], { afterMs: 7 * DAY_MS });
    expect(held(later)).toEqual({});
  });

  test("a page load that changes nothing saves nothing", async () => {
    const harness = await loadPage([survey()], await leaveUnfinished());
    const count = harness.messages("storage.save").length;
    await harness.run("checkPageUrl", { url: PAGE.url });
    expect(harness.messages("storage.save")).toHaveLength(count);
  });
});

describe("a survey a creative opens", () => {
  const BUTTON = feedbackButton({ type: "survey", surveyId: "survey-1", opensAs: "popup" });
  const clicks = (harness: THarness) =>
    sentEvents(harness).filter((event) => (event as { type: string }).type === "click");

  test("from a Feedback button it continues, and the press counts once although no display is saved", async () => {
    const browser = await leaveUnfinished();
    const harness = await comeBack(browser, [survey()], { listed: { creatives: [BUTTON] } });
    harness.receive({ type: "creative.click", id: "creative-1" });
    await harness.advance(50);

    const id = harness.showIdOf("survey-1");
    expect(harness.messages("survey.show")[0].props).toMatchObject({
      creativeId: "creative-1",
      continuedResponse: { id: RESPONSE_ID },
    });
    harness.receive({ type: "survey.continued", id });
    await harness.advance(2_000);
    expect(clicks(harness)).toHaveLength(1);

    harness.receive({ type: "survey.closed", id });
    await harness.advance(2_000);
    expect(clicks(harness)).toHaveLength(1);
  });

  const bilingualPopup = (isGermanOn: boolean) => {
    const languages = [
      { default: true, enabled: true, language: { code: "en-US" } },
      { default: false, enabled: isGermanOn, language: { code: "de-DE" } },
    ];
    const holder = popup({
      languages: languages.map(({ language, ...rest }) => ({
        ...rest,
        language: { ...language, alias: null },
      })),
      languageMatch: { keys: { "en-us": "en-US", "de-de": "de-DE" }, bases: { en: "en-US", de: "de-DE" } },
      labels: { close: { "en-US": "Close", "de-DE": "Schließen" } },
    });
    return { surveys: [survey("1w", { languages })], listed: { popups: [holder] } };
  };

  test("a Pop-up keeps the page's language when the survey no longer offers the response's", async () => {
    const browser = await leaveUnfinished();
    const { surveys, listed } = bilingualPopup(false);
    const harness = await comeBack(browser, surveys, { listed });
    await harness.advance(50);

    expect(webMessages(harness, "popup.show")[0].view.language).toBe("en-US");
  });

  test("inside a Pop-up it continues in its language, and its first save counts one Click", async () => {
    const browser = await leaveUnfinished();
    const { surveys, listed } = bilingualPopup(true);
    const harness = await comeBack(browser, surveys, { listed });
    await harness.advance(50);

    const [show] = webMessages(harness, "popup.show");
    expect(show.survey?.props).toMatchObject({
      creativeId: "popup-1",
      continuedResponse: { id: RESPONSE_ID },
    });
    expect(show.view.language).toBe("de-DE");

    const message = { type: "survey.responseSaved", id: show.survey?.id, responseId: RESPONSE_ID };
    harness.receive({ ...message, finished: false });
    harness.receive({ ...message, finished: false });
    await harness.advance(2_000);
    expect(clicks(harness)).toHaveLength(1);
    expect(held(harness)["survey-1"]).toContain(KEY);
  });
});
