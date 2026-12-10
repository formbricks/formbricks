import { afterEach, describe, expect, test, vi } from "vitest";
import { makeActionClass, makeSurvey, makeWorkspaceState } from "@/tests/fixtures";
import { createSetUpHarness } from "@/tests/harness";
import type { TActionClassNoCodeConfig, TWorkspaceStateActionClass } from "@/types/config";
import { PAGE, pageAt, setUpWeb, webMessages } from "@/web/tests/web-harness";

/*
 * The rules of the old JS Core's click, exit-intent, scroll and time-on-page actions
 * (`lib/survey/no-code-action.ts`), moved to the web build. The web shell listens to the page and sends
 * `noCodeAction`; for a click it also says which click actions' selectors matched the element.
 */

afterEach(() => {
  vi.useRealTimers();
});

const noCodeAction = (name: string, noCodeConfig: TActionClassNoCodeConfig): TWorkspaceStateActionClass =>
  makeActionClass(name, { key: null, type: "noCode", noCodeConfig });

const CLICK = noCodeAction("Clicked buy", {
  type: "click",
  urlFilters: [],
  elementSelector: { cssSelector: ".buy", innerHtml: "Buy now" },
});
const CLICK_ON_ACCOUNT = noCodeAction("Clicked on account", {
  type: "click",
  urlFilters: [{ value: "/account", rule: "contains" }],
  elementSelector: { cssSelector: ".buy" },
});
const EXIT_INTENT = noCodeAction("Exit intent", { type: "exitIntent", urlFilters: [] });
const SCROLL = noCodeAction("Scrolled", {
  type: "fiftyPercentScroll",
  urlFilters: [{ value: "/checkout", rule: "contains" }],
});
const DWELL = noCodeAction("Stayed", {
  type: "pageDwell",
  urlFilters: [{ value: "/checkout", rule: "contains" }],
  timeInSeconds: 10,
});

const setUpWith = (action: TWorkspaceStateActionClass, extraActions: TWorkspaceStateActionClass[] = []) =>
  setUpWeb({
    workspace: makeWorkspaceState({
      surveys: [makeSurvey({ id: "survey-1", triggers: [{ actionClass: action }] })],
      actionClasses: [action, ...extraActions],
    }),
  });

describe("click actions", () => {
  test("setup sends the click actions' selectors, so the shell can match clicks", async () => {
    const harness = await setUpWith(CLICK, [
      CLICK_ON_ACCOUNT,
      // Neither selector set: it can never match, so the shell never hears of it.
      noCodeAction("Nothing", { type: "click", urlFilters: [], elementSelector: {} }),
      EXIT_INTENT,
    ]);

    expect(webMessages(harness, "noCode.clickActions").at(-1)?.actions).toEqual([
      { name: "Clicked buy", cssSelector: ".buy", innerHtml: "Buy now" },
      { name: "Clicked on account", cssSelector: ".buy" },
    ]);
  });

  test("a click the shell matched shows its survey", async () => {
    const harness = await setUpWith(CLICK);

    const result = await harness.run("noCodeAction", { kind: "click", actionNames: ["Clicked buy"] });

    expect(result).toMatchObject({ ok: true });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
    expect(harness.events("formbricks_action_tracked")).toEqual([{ action: "Clicked buy" }]);
  });

  test("a matched click on a page its URL filters exclude tracks nothing", async () => {
    const harness = await setUpWith(CLICK_ON_ACCOUNT);

    await harness.run("noCodeAction", { kind: "click", actionNames: ["Clicked on account"] });
    expect(harness.shownSurveyIds()).toEqual([]);

    harness.receive({ type: "page.facts", page: pageAt("/account") });
    await harness.run("noCodeAction", { kind: "click", actionNames: ["Clicked on account"] });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("a name that is no click action tracks nothing", async () => {
    const harness = await setUpWith(CLICK, [EXIT_INTENT]);

    await harness.run("noCodeAction", { kind: "click", actionNames: ["Exit intent", "unknown"] });

    expect(harness.events("formbricks_action_tracked")).toEqual([]);
  });
});

describe("exit intent and scroll", () => {
  test("an exit intent tracks every exit-intent action whose filters pass", async () => {
    const harness = await setUpWith(EXIT_INTENT);

    await harness.run("noCodeAction", { kind: "exitIntent" });

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("a 50 % scroll tracks the scroll actions on a matching page only", async () => {
    const harness = await setUpWith(SCROLL);

    harness.receive({ type: "page.facts", page: pageAt("/") });
    await harness.run("noCodeAction", { kind: "fiftyPercentScroll" });
    expect(harness.shownSurveyIds()).toEqual([]);

    harness.receive({ type: "page.facts", page: PAGE });
    await harness.run("noCodeAction", { kind: "fiftyPercentScroll" });
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("an unknown kind is invalid input", async () => {
    const harness = await setUpWith(EXIT_INTENT);

    const result = await harness.run("noCodeAction", { kind: "hover" });

    expect(result).toMatchObject({ error: { code: "invalid_input" } });
  });

  test("the mobile build has no such command", async () => {
    const harness = await createSetUpHarness({ build: "mobile", workspace: makeWorkspaceState() });

    const result = await harness.run("noCodeAction", { kind: "exitIntent" });

    expect(result).toMatchObject({ error: { code: "unsupported" } });
  });
});

describe("time on page", () => {
  test("fires after its time on a matching page", async () => {
    const harness = await setUpWith(DWELL);

    await harness.run("checkPageUrl", { url: PAGE.url });
    await harness.advance(9_000);
    expect(harness.shownSurveyIds()).toEqual([]);

    await harness.advance(1_100);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
    expect(harness.events("formbricks_action_tracked")).toEqual([{ action: "Stayed" }]);
  });

  test("leaving the page before the time is up stops the timer", async () => {
    const harness = await setUpWith(DWELL);

    await harness.run("checkPageUrl", { url: PAGE.url });
    await harness.advance(5_000);
    await harness.run("checkPageUrl", { url: "https://shop.example.com/" });
    await harness.advance(20_000);

    expect(harness.shownSurveyIds()).toEqual([]);
  });

  test("another matching page starts the time over", async () => {
    const harness = await setUpWith(DWELL);

    await harness.run("checkPageUrl", { url: PAGE.url });
    await harness.advance(8_000);
    await harness.run("checkPageUrl", { url: "https://shop.example.com/checkout/pay" });
    await harness.advance(8_000);
    expect(harness.shownSurveyIds()).toEqual([]);

    await harness.advance(2_500);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("the same page again keeps the running timer", async () => {
    const harness = await setUpWith(DWELL);

    await harness.run("checkPageUrl", { url: PAGE.url });
    await harness.advance(8_000);
    await harness.run("checkPageUrl", { url: PAGE.url });
    await harness.advance(2_500);

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("leaving the page after its survey showed keeps the one-survey guard", async () => {
    const harness = await setUpWeb({
      workspace: makeWorkspaceState({
        surveys: [
          makeSurvey({ id: "survey-1", triggers: [{ actionClass: DWELL }] }),
          makeSurvey({ id: "survey-2", triggers: [{ actionClass: CLICK }] }),
        ],
        actionClasses: [DWELL, CLICK],
      }),
    });

    await harness.run("checkPageUrl", { url: PAGE.url });
    await harness.advance(10_100);
    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);

    // ENG-2849: the survey is on screen, so leaving the page must not free the guard under it.
    await harness.run("checkPageUrl", { url: "https://shop.example.com/" });
    await harness.run("noCodeAction", { kind: "click", actionNames: ["Clicked buy"] });

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
  });

  test("stop cancels the timer", async () => {
    const harness = await setUpWith(DWELL);

    await harness.run("checkPageUrl", { url: PAGE.url });
    harness.receive({ type: "stop" });
    await harness.advance(20_000);

    expect(harness.shownSurveyIds()).toEqual([]);
  });
});
