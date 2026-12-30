import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { THarness } from "@/tests/harness";
import type { TWorkspaceStateSurvey } from "@/types/config";
import {
  DAY_MS,
  HOUR_MS,
  KEY,
  RESPONSE_ID,
  browserOf,
  comeBack,
  continueWith,
  held,
  loadPage,
  save,
  survey,
  track,
} from "@/web/tests/finish-later-fixtures";
import { feedbackButton, popup } from "@/web/tests/popup-fixtures";
import { lastStored, webMessages } from "@/web/tests/web-harness";

/*
 * Showing an unfinished survey again (ENG-8578, ADR 0121): its display rules don't count while this browser can
 * continue it, and closing it keeps it away for the rest of the visit.
 */

const CLOSED_KEY = "formbricks-dismissed-creatives";
const NOTHING = continueWith({ continuedResponse: null, embeddedData: {} });
const once = (overrides: Partial<TWorkspaceStateSurvey> = {}) =>
  survey("1w", { displayOption: "displayOnce", ...overrides });

const show = (harness: THarness, type: string, id = harness.showIdOf("survey-1")): void =>
  harness.receive({ type, id });

/** The survey showed, and its first page was answered and saved. */
const answerFirstPage = async (harness: THarness): Promise<void> => {
  await track(harness);
  show(harness, "survey.displayCreated");
  show(harness, "survey.responseCreated");
  save(harness, { continueKey: KEY });
};

const close = (harness: THarness): void => {
  show(harness, "survey.closing");
  show(harness, "survey.closed");
};

/** The next page of the same visit, unless `stored` says otherwise, once the Targeting list is refreshed. */
const nextPage = (
  harness: THarness,
  surveys: TWorkspaceStateSurvey[],
  options: Parameters<typeof loadPage>[2] = {},
  stored: string | null = lastStored(harness, CLOSED_KEY) ?? null
) => {
  vi.setSystemTime(Date.now() + 2 * HOUR_MS);
  return loadPage(surveys, { ...browserOf(harness), stored: { [CLOSED_KEY]: stored } }, options);
};

const debugEvents = (harness: THarness) => harness.events("formbricks_debug");

beforeEach(() => {
  vi.setSystemTime(new Date("2027-01-10T12:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("an unfinished survey", () => {
  test.each<[string, Partial<TWorkspaceStateSurvey>]>([
    ["display option", { displayOption: "displayOnce" }],
    ["response limit", { displayOption: "displayMultiple" }],
    ["display limit", { displayOption: "displaySome", displayLimit: 1 }],
    ["waiting time", { recontactDays: 7 }],
  ])("shows again on the next page whatever its %s", async (_, rules) => {
    const first = await loadPage([survey("1w", rules)]);
    await answerFirstPage(first);

    const harness = await nextPage(first, [survey("1w", rules)]);
    await track(harness);

    expect(harness.messages("survey.show")[0]?.props).toMatchObject({
      continuedResponse: { id: RESPONSE_ID },
    });
  });

  test("is not sampled a second time", async () => {
    const first = await loadPage([survey()]);
    await answerFirstPage(first);

    const harness = await nextPage(first, [survey("1w", { displayPercentage: 0 })]);
    await track(harness);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("shows again without a page load too", async () => {
    const harness = await loadPage([once()]);
    await answerFirstPage(harness);
    show(harness, "survey.closed");
    await track(harness);
    expect(harness.shownSurveyIds()).toEqual(["survey-1", "survey-1"]);
  });

  test("still needs its segment, its trigger and its show conditions", async () => {
    const first = await loadPage([once()]);
    await answerFirstPage(first);

    const outside = await nextPage(first, [once({ segment: { id: "segment-1", hasFilters: true } })]);
    await track(outside);
    expect(outside.shownSurveyIds()).toEqual([]);

    const untriggered = await nextPage(first, [once({ triggers: [] })]);
    await track(untriggered);
    expect(untriggered.shownSurveyIds()).toEqual([]);

    const elsewhere = await nextPage(first, [
      once({
        showConditions: {
          id: "root",
          connector: "and",
          conditions: [
            {
              id: "c1",
              leftOperand: { type: "page", value: "currentUrl" },
              operator: "contains",
              rightOperand: { type: "static", value: "/pricing" },
            },
          ],
        },
      }),
    ]);
    await track(elsewhere);
    expect(elsewhere.shownSurveyIds()).toEqual([]);
  });

  test("lifts no other survey's waiting time", async () => {
    const other = survey("1w", { id: "survey-2", recontactDays: 7 });
    const first = await loadPage([once()]);
    await answerFirstPage(first);
    const harness = await nextPage(first, [other]);
    await track(harness);
    expect(harness.shownSurveyIds()).toEqual([]);
  });
});

describe("the normal rules apply again", () => {
  test("once it is finished", async () => {
    const harness = await loadPage([once()]);
    await answerFirstPage(harness);
    save(harness, { finished: true });
    close(harness);
    await track(harness);
    expect(harness.shownSurveyIds()).toHaveLength(1);
  });

  test("once its time ran out, also on a page that stayed open", async () => {
    const harness = await loadPage([once({ finishLater: { enabled: true, duration: "24h" } })]);
    await answerFirstPage(harness);
    show(harness, "survey.closed");
    vi.setSystemTime(Date.now() + DAY_MS);
    await track(harness);
    expect(harness.shownSurveyIds()).toHaveLength(1);
    expect(held(harness)).toEqual({});
  });

  test.each<[string, Partial<TWorkspaceStateSurvey>, object]>([
    [
      "display option",
      { displayOption: "displayOnce" },
      { outcome: "excluded", exclusion: "alreadyDisplayed" },
    ],
    ["percentage", { displayPercentage: 0 }, { outcome: "notSampled" }],
  ])("when the server has nothing to continue: its %s", async (_, rules, reason) => {
    const first = await loadPage([survey()]);
    await answerFirstPage(first);
    const harness = await nextPage(first, [survey("1w", rules)], { reply: NOTHING, debug: true });
    await track(harness);

    expect(harness.shownSurveyIds()).toEqual([]);
    expect(debugEvents(harness)).toContainEqual(expect.objectContaining({ stage: "beforeShow", ...reason }));
    // The slot is free again.
    await track(harness);
    expect(debugEvents(harness)).not.toContainEqual(
      expect.objectContaining({ outcome: "anotherSurveyOpen" })
    );
  });
});

describe("closed while unfinished", () => {
  test("stays away for the rest of the visit, and shows again in the next one", async () => {
    const first = await loadPage([once()]);
    await answerFirstPage(first);
    close(first);
    await track(first);
    expect(first.shownSurveyIds()).toHaveLength(1);

    const samePage = await nextPage(first, [once()]);
    await track(samePage);
    expect(samePage.shownSurveyIds()).toEqual([]);

    const nextVisit = await nextPage(first, [once()], {}, null);
    await track(nextVisit);
    expect(nextVisit.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("counts at once, before the survey is off the page, and for a save that is still on its way", async () => {
    const first = await loadPage([survey()]);
    await track(first);
    show(first, "survey.closing");
    save(first, { continueKey: KEY });

    const harness = await nextPage(first, [survey()]);
    await track(harness);
    expect(harness.shownSurveyIds()).toEqual([]);
  });

  test("counts for a save that arrives after the survey is off the page", async () => {
    const harness = await loadPage([survey()]);
    await track(harness);
    close(harness);
    save(harness, { continueKey: KEY });
    await track(harness);
    expect(harness.shownSurveyIds()).toHaveLength(1);
  });

  test("a survey without Finish later is not remembered", async () => {
    const harness = await loadPage([survey(null)]);
    await track(harness);
    close(harness);
    await track(harness);
    expect(harness.shownSurveyIds()).toHaveLength(2);
    expect(lastStored(harness, CLOSED_KEY)).toBeUndefined();
  });

  test("opened again from a Feedback button, going to another page doesn't hide it", async () => {
    const listed = {
      creatives: [feedbackButton({ type: "survey", surveyId: "survey-1", opensAs: "popup" })],
    };
    const first = await loadPage([once()], {}, { listed });
    await answerFirstPage(first);
    close(first);
    first.receive({ type: "creative.click", id: "creative-1" });
    await first.advance(50);
    expect(first.shownSurveyIds()).toHaveLength(2);

    const harness = await nextPage(first, [once()]);
    await track(harness);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });
});

describe("inside a Pop-up", () => {
  const listed = { popups: [popup()] };
  const shown = (harness: THarness) => webMessages(harness, "popup.show");

  test("it opens again on the next page, and not once the visitor closed it", async () => {
    const first = await loadPage([once()], {}, { listed });
    await first.advance(50);
    const id = shown(first)[0].survey?.id;
    first.receive({ type: "popup.shown", id: "popup-1" });
    show(first, "survey.displayCreated", id);
    first.receive({
      type: "survey.responseSaved",
      id,
      responseId: RESPONSE_ID,
      continueKey: KEY,
      finished: false,
    });

    const second = await comeBack(browserOf(first), [once()], { listed });
    await second.advance(50);
    expect(shown(second)).toHaveLength(1);
    second.receive({ type: "popup.shown", id: "popup-1" });
    second.receive({ type: "popup.closed", id: "popup-1" });

    const third = await nextPage(second, [once()], { listed, debug: true });
    await third.advance(50);
    expect(shown(third)).toEqual([]);
    expect(debugEvents(third)).toContainEqual(
      expect.objectContaining({ popupId: "popup-1", outcome: "excluded", exclusion: "closedUnfinished" })
    );
  });
});

test("debug mode names both reasons", async () => {
  const first = await loadPage([once()]);
  await answerFirstPage(first);
  const harness = await nextPage(first, [once()], { debug: true });
  await track(harness);
  expect(debugEvents(harness)).toContainEqual(
    expect.objectContaining({ surveyId: "survey-1", outcome: "shown", isUnfinished: true })
  );

  close(harness);
  await track(harness);
  expect(debugEvents(harness)).toContainEqual(
    expect.objectContaining({ surveyId: "survey-1", outcome: "excluded", exclusion: "closedUnfinished" })
  );
});
