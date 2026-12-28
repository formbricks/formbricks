import { afterEach, describe, expect, test, vi } from "vitest";
import { inMinutes, makeActionClass, makeSurvey, makeUserState } from "@/tests/fixtures";
import { isSurveyRequest } from "@/tests/harness";
import {
  OPEN_SEGMENT,
  STYLE,
  buttonPopup,
  feedbackButton,
  heldSurvey,
  popup,
  sentEvents,
  setUp,
  shownPopupIds,
  visit,
} from "@/web/tests/popup-fixtures";
import { lastStored, webMessages } from "@/web/tests/web-harness";

/*
 * Pop-ups that open on their own (spec 8.1, 8.3, 8.4): SDK Core decides when one opens, holds the survey
 * slot while it is open, and counts it; the web shell draws what `popup.show` says and reports back its
 * showing (`popup.shown`), its Button (`popup.click`) and its close (`popup.closed`).
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("opening on its own", () => {
  test("on a page view, with the survey it holds fetched and its Display recording the Pop-up", async () => {
    const harness = await setUp([popup()]);

    await visit(harness);

    expect(harness.requests(isSurveyRequest("survey-1"))).toHaveLength(1);
    const [show] = webMessages(harness, "popup.show");
    expect(show.view).toMatchObject({ id: "popup-1", type: "popup" });
    expect(show.survey?.props).toMatchObject({ survey: { id: "survey-1" }, creativeId: "popup-1" });
    // The Pop-up takes the focus itself; its survey is no press's.
    expect(show.survey?.props).not.toHaveProperty("autoFocus");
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
  test("in debug mode it says why each Pop-up did or didn't open", async () => {
    const harness = await setUp(
      [
        buttonPopup({ id: "opener-only", showOn: "creative" }),
        popup({ id: "outside-segment" }),
        buttonPopup({ id: "newest" }),
        buttonPopup({ id: "older" }),
      ],
      { surveys: [heldSurvey({ segment: { id: "segment-1", hasFilters: true } })], debug: true }
    );

    await visit(harness);
    await harness.run("redrawCreatives", {});
    harness.receive({ type: "popup.shown", id: "newest" });

    const popupEvents = harness
      .events("formbricks_debug")
      .filter((event) => (event as { type: string }).type === "popup")
      .map((event) => {
        const { popupId, outcome, exclusion } = event as {
          popupId: string;
          outcome: string;
          exclusion?: string;
        };
        return exclusion ? [popupId, outcome, exclusion] : [popupId, outcome];
      });
    // Once per decision: the redraw tells the same again, which the panel drops.
    expect(popupEvents).toEqual([
      ["opener-only", "creative"],
      ["outside-segment", "excluded", "segment"],
      ["older", "anotherPopup"],
      ["opener-only", "creative"],
      ["outside-segment", "excluded", "segment"],
      ["newest", "shown"],
    ]);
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

  test("logout calls it off; the next decision on the same page view starts it for whoever comes next", async () => {
    const harness = await setUp([buttonPopup({ delaySeconds: 5 })]);
    await visit(harness);
    await harness.advance(2_000);

    await harness.run("logout", undefined);
    await harness.advance(5_000);
    expect(shownPopupIds(harness)).toEqual([]);

    await harness.run("redrawCreatives", {});
    await harness.advance(5_500);
    expect(shownPopupIds(harness)).toEqual(["popup-button"]);
  });

  test("is called off when its Pop-up stops matching on the same page view (its end time passes)", async () => {
    const harness = await setUp([buttonPopup({ delaySeconds: 120, endAt: inMinutes(1) })]);
    await visit(harness);
    expect(webMessages(harness, "popup.prepare")).toHaveLength(1);

    // The end time is a schedule boundary: the decision runs again and the waiting delay ends with it.
    await harness.advance(61_000);
    await harness.advance(60_000);

    expect(shownPopupIds(harness)).toEqual([]);
  });

  test("a failed survey fetch skips the Pop-up for the page view", async () => {
    const harness = await setUp([popup()], { surveyReply: { status: 500, body: "{}" } });

    await visit(harness);
    await harness.run("redrawCreatives", {});

    expect(shownPopupIds(harness)).toEqual([]);
    expect(harness.requests(isSurveyRequest("survey-1"))).toHaveLength(1);
  });

  test("a survey shown meanwhile whose display starts the cooldown keeps it from opening when it ends", async () => {
    const triggered = makeSurvey({ id: "survey-2", triggers: [{ actionClass: makeActionClass() }] });
    const harness = await setUp([popup({ delaySeconds: 10 })], {
      surveys: [heldSurvey({ recontactDays: 1 }), triggered],
    });
    await visit(harness);
    await harness.run("track", { code: "checkout" });
    harness.receive({ type: "survey.displayCreated", id: harness.showIdOf("survey-2") });
    harness.receive({ type: "survey.closed", id: harness.showIdOf("survey-2") });

    await harness.advance(10_000);

    expect(shownPopupIds(harness)).toEqual([]);
  });

  test("a language change meanwhile keeps the delay and shows it in the new language", async () => {
    const harness = await setUp([
      buttonPopup({
        delaySeconds: 5,
        languageMatch: {
          keys: { "en-us": "default", "de-de": "de-DE" },
          bases: { en: "default", de: "de-DE" },
        },
        labels: { close: { "en-US": "Close", "de-DE": "Schließen" } },
      }),
    ]);
    await visit(harness);
    await harness.advance(2_000);

    // As the web shell's `setLanguage` does.
    await harness.run("setLanguage", { language: "de-DE" });
    await harness.run("redrawCreatives", {});
    await harness.advance(3_000);

    const [show] = webMessages(harness, "popup.show");
    expect(show.view).toMatchObject({ id: "popup-button", language: "de-DE", closeLabel: "Schließen" });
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

  test("its survey's display reported after logout doesn't count for whoever comes next", async () => {
    const harness = await setUp([popup()]);
    await visit(harness);
    const showId = webMessages(harness, "popup.show")[0].survey?.id;

    await harness.run("logout", undefined);
    harness.receive({ type: "survey.displayCreated", id: showId });

    const saved = harness.lastSaved() as { user: { data: { displays: unknown[]; lastDisplayAt: unknown } } };
    expect(saved.user.data.displays).toEqual([]);
    expect(saved.user.data.lastDisplayAt).toBeNull();
  });

  test("first answers saved after logout don't count its Click", async () => {
    const harness = await setUp([popup()]);
    await visit(harness);
    const showId = webMessages(harness, "popup.show")[0].survey?.id;
    harness.receive({ type: "popup.shown", id: "popup-1" });

    await harness.run("logout", undefined);
    harness.receive({ type: "survey.responseCreated", id: showId, responseId: "response-1" });
    await harness.advance(2_000);

    expect(sentEvents(harness)).toEqual([{ creativeId: "popup-1", type: "impression" }]);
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

  test("one closed or skipped stays so for the page view: the 60 s refresh and a language change never reopen it", async () => {
    const harness = await setUp([popup()]);
    await visit(harness);
    harness.receive({ type: "popup.shown", id: "popup-1" });
    harness.receive({ type: "popup.closed", id: "popup-1" });

    await harness.advance(60_000);
    await harness.run("redrawCreatives", {});
    await harness.run("setLanguage", { language: "en-US" });

    expect(shownPopupIds(harness)).toEqual(["popup-1"]);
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

    // The visitor asked for it, and the Pop-up's gone: the survey takes the focus, overlay or not.
    expect(harness.messages("survey.show")[0].props).toMatchObject({
      creativeId: "popup-button",
      autoFocus: true,
    });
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

  test("first answers saved after the visitor closed it still count its Click, once", async () => {
    const harness = await setUp([popup()]);
    await visit(harness);
    const showId = webMessages(harness, "popup.show")[0].survey?.id;
    harness.receive({ type: "popup.shown", id: "popup-1" });

    harness.receive({ type: "popup.closed", id: "popup-1" });
    harness.receive({ type: "survey.responseCreated", id: showId, responseId: "response-1" });
    harness.receive({ type: "survey.finished", id: showId, responseId: "response-1" });
    await harness.advance(2_000);

    expect(sentEvents(harness)).toEqual([
      { creativeId: "popup-1", type: "impression" },
      { creativeId: "popup-1", type: "click" },
    ]);
    // Only the open Pop-up closes as its survey finishes.
    expect(webMessages(harness, "popup.close")).toEqual([]);
  });

  test("its late first answers still count its Click after another Pop-up opened and closed", async () => {
    // Shown once, so the next page view shows the other Pop-up.
    const harness = await setUp([popup(), buttonPopup()], {
      surveys: [heldSurvey({ displayOption: "displayOnce" })],
    });
    await visit(harness);
    const shows = webMessages(harness, "popup.show");
    expect(shows.map(({ view }) => view.id)).toEqual(["popup-1"]);
    const showId = shows[0].survey?.id;
    harness.receive({ type: "popup.shown", id: "popup-1" });
    harness.receive({ type: "survey.displayCreated", id: showId });
    harness.receive({ type: "popup.closed", id: "popup-1" });

    await visit(harness, "/pricing");
    expect(shownPopupIds(harness)).toEqual(["popup-1", "popup-button"]);
    harness.receive({ type: "popup.shown", id: "popup-button" });
    harness.receive({ type: "popup.closed", id: "popup-button" });
    harness.receive({ type: "survey.responseCreated", id: showId, responseId: "response-1" });
    await harness.advance(2_000);

    expect(sentEvents(harness)).toEqual([
      { creativeId: "popup-1", type: "impression" },
      { creativeId: "popup-button", type: "impression" },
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

describe("the survey's language switch", () => {
  const twoLanguages = () =>
    popup({
      languageMatch: {
        keys: { "en-us": "default", "de-de": "de-DE" },
        bases: { en: "default", de: "de-DE" },
      },
      content: {
        sections: [
          {
            id: "s",
            background: { type: "none" },
            contentPosition: "middle",
            contentBackground: null,
            items: [
              { id: "h", type: "headline", text: { "en-US": "Stay in touch", "de-DE": "Bleiben Sie dran" } },
              { id: "survey", type: "survey" },
            ],
          },
        ],
      },
      labels: { close: { "en-US": "Close", "de-DE": "Schließen" } },
    });
  const languages = [
    { default: true, enabled: true, language: { code: "en-US", alias: null } },
    { default: false, enabled: true, language: { code: "de-DE", alias: null } },
  ];
  const headlineOf = (view: { sections: { items: { type: string; text?: unknown }[] }[] }) =>
    view.sections[0].items[0].text;

  test("redraws the Pop-up's own texts in the language the survey switched to, and back", async () => {
    const harness = await setUp([twoLanguages()], { surveys: [heldSurvey({ languages })] });
    await visit(harness);
    harness.receive({ type: "popup.shown", id: "popup-1" });

    harness.receive({ type: "popup.language", id: "popup-1", language: "de-DE" });
    harness.receive({ type: "popup.language", id: "popup-1", language: "default" });

    const updates = webMessages(harness, "popup.update").map(({ view }) => view);
    expect(updates.map(({ language }) => language)).toEqual(["de-DE", "en-US"]);
    expect(headlineOf(updates[0])).toBe("Bleiben Sie dran");
    expect(updates[0].closeLabel).toBe("Schließen");
  });

  test("opens in the language its survey picks, whatever the Pop-up's own browser-language setting", async () => {
    // The survey follows the browser; the Pop-up's own setting is off. The editor hides that setting
    // for a Pop-up with a survey inside, so its texts and the survey must open in one language.
    const harness = await setUp([twoLanguages()], {
      surveys: [heldSurvey({ languages, autoSelectLanguage: true })],
      preferredLanguages: ["de-DE"],
    });
    await visit(harness);

    const [shown] = webMessages(harness, "popup.show");
    expect(shown.view.language).toBe("de-DE");
    expect(headlineOf(shown.view)).toBe("Bleiben Sie dran");
  });

  test("leaves them when the Pop-up lacks that language, or nothing changed", async () => {
    const harness = await setUp([twoLanguages()], { surveys: [heldSurvey({ languages })] });
    await visit(harness);

    // The survey reports its first language as it mounts: the same, so nothing is redrawn.
    harness.receive({ type: "popup.language", id: "popup-1", language: "default" });
    harness.receive({ type: "popup.language", id: "popup-1", language: "fr-FR" });
    harness.receive({ type: "popup.language", id: "another-popup", language: "de-DE" });

    expect(webMessages(harness, "popup.update")).toEqual([]);
  });
});
