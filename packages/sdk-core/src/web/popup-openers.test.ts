import { afterEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_CREATIVE_STYLE, type TPopupOpenerPayload, type TPopupPayload } from "@formbricks/creatives";
import type { TShowConditionGroup } from "@formbricks/types/show-conditions";
import { makeActionClass, makeSurvey } from "@/tests/fixtures";
import { isSurveyRequest } from "@/tests/harness";
import {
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
 * Feedback buttons and Banners that open a Pop-up (spec 8.2, 8.4, ADR 0006): they come in
 * `data.popupOpeners` and draw as any creative; a press always opens the Pop-up, whatever its own show
 * rules and its survey's Display options say, and counts the opener's Click once the shell drew it.
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const BANNER_CONTENT = {
  message: { "en-US": [{ text: "Plans for 2027 are here." }] },
  button: { label: { "en-US": "Compare plans" } },
  dismissible: true,
  accessibleName: null,
};

/** The same Banner that can't be dismissed: it stays after its press. */
const KEPT = { content: { ...BANNER_CONTENT, dismissible: false } } as Partial<TPopupOpenerPayload>;

/** A dismissible Banner whose button opens `popupId`. */
const opener = (popupId = "popup-1", overrides: Partial<TPopupOpenerPayload> = {}): TPopupOpenerPayload =>
  ({
    id: "opener-1",
    type: "banner",
    defaultLanguage: "en-US",
    languages: [{ default: true, enabled: true, language: { code: "en-US", alias: null } }],
    languageMatch: { keys: {}, bases: {} },
    surveyLanguageMatch: { keys: {}, bases: {} },
    autoSelectLanguage: false,
    style: DEFAULT_CREATIVE_STYLE,
    content: BANNER_CONTENT,
    labels: { siteNotice: { "en-US": "Site notice" }, dismiss: { "en-US": "Dismiss" } },
    position: { desktop: { placement: "top", layout: "inPage" }, phone: null },
    destination: { type: "popup", popupId },
    showOn: "pageView",
    triggers: [],
    conditions: null,
    displayPercentage: null,
    startAt: null,
    endAt: null,
    ...overrides,
  }) as TPopupOpenerPayload;

/** Show when that no page of these tests matches. */
const NEVER: TShowConditionGroup = {
  id: "root",
  connector: "and",
  conditions: [
    {
      id: "url",
      leftOperand: { type: "page", value: "currentUrl" },
      operator: "contains",
      rightOperand: { type: "static", value: "/never" },
    },
  ],
};

/** A Pop-up only a creative opens, with every show rule of its own set against showing it. */
const strictPopup = (overrides: Partial<TPopupPayload> = {}): TPopupPayload =>
  popup({ showOn: "creative", conditions: NEVER, displayPercentage: 0, delaySeconds: 30, ...overrides });

const drawnIds = (harness: Awaited<ReturnType<typeof setUp>>): string[] =>
  webMessages(harness, "creatives.show")
    .at(-1)
    ?.views.map(({ id }) => id) ?? [];

const press = async (harness: Awaited<ReturnType<typeof setUp>>, id = "opener-1"): Promise<void> => {
  harness.receive({ type: "creative.click", id });
  await harness.advance(0);
};

describe("drawing", () => {
  test("an opener draws with the other creatives, with its Pop-up Destination", async () => {
    const harness = await setUp([strictPopup()], { popupOpeners: [opener()] });

    await visit(harness);

    const views = webMessages(harness, "creatives.show").at(-1)?.views;
    expect(views).toMatchObject([{ id: "opener-1", destination: { type: "popup", popupId: "popup-1" } }]);
    // The Pop-up itself never opens on its own.
    expect(shownPopupIds(harness)).toEqual([]);
  });

  test("an opener whose Pop-up is not in the list is not drawn", async () => {
    const harness = await setUp([strictPopup({ id: "other" })], { popupOpeners: [opener()] });

    await visit(harness);

    expect(drawnIds(harness)).toEqual([]);
  });
  test("an opener that can't be decided on leaves the other creatives drawn", async () => {
    // A broken Pop-up payload makes deciding on its opener throw.
    const broken = strictPopup({ content: null } as unknown as Partial<TPopupPayload>);
    const harness = await setUp([broken], {
      popupOpeners: [opener()],
      creatives: [feedbackButton({ type: "link", url: "https://example.com" } as never)],
    });

    await visit(harness);

    expect(drawnIds(harness)).toEqual(["creative-1"]);
  });
});

describe("a press", () => {
  test("opens the Pop-up at once, whatever its Show on, Show when, share of visitors and delay", async () => {
    const harness = await setUp([strictPopup()], { popupOpeners: [opener()] });
    await visit(harness);

    await press(harness);

    expect(harness.requests(isSurveyRequest("survey-1"))).toHaveLength(1);
    const [show] = webMessages(harness, "popup.show");
    expect(show.view).toMatchObject({ id: "popup-1" });
    // Its survey's Display records the Pop-up, not the opener.
    expect(show.survey?.props).toMatchObject({ survey: { id: "survey-1" }, creativeId: "popup-1" });
    expect(webMessages(harness, "popup.prepare")).toEqual([]);
  });

  test("opens it again after the visitor closed it, and after they saw its survey once", async () => {
    const harness = await setUp([strictPopup()], {
      popupOpeners: [opener("popup-1", KEPT)],
      surveys: [heldSurvey({ displayOption: "displayOnce" })],
    });
    await visit(harness);
    await press(harness);
    harness.receive({ type: "popup.shown", id: "popup-1" });
    harness.receive({ type: "survey.displayCreated", id: webMessages(harness, "popup.show")[0].survey?.id });
    harness.receive({ type: "popup.closed", id: "popup-1" });

    await press(harness);

    expect(shownPopupIds(harness)).toEqual(["popup-1", "popup-1"]);
  });

  test("opens a Pop-up without a survey that the visitor closed in this visit", async () => {
    const harness = await setUp([buttonPopup({ showOn: "creative" })], {
      popupOpeners: [opener("popup-button", KEPT)],
    });
    await visit(harness);
    await press(harness);
    harness.receive({ type: "popup.shown", id: "popup-button" });
    harness.receive({ type: "popup.closed", id: "popup-button" });
    expect(lastStored(harness, "formbricks-dismissed-creatives")).toBe('["popup-button"]');

    await press(harness);

    expect(shownPopupIds(harness)).toEqual(["popup-button", "popup-button"]);
  });

  test("closes an open website survey first", async () => {
    const triggered = makeSurvey({ id: "survey-2", triggers: [{ actionClass: makeActionClass() }] });
    const harness = await setUp([strictPopup()], {
      popupOpeners: [opener()],
      surveys: [heldSurvey(), triggered],
    });
    await visit(harness);
    await harness.run("track", { code: "checkout" });
    expect(harness.shownSurveyIds()).toEqual(["survey-2"]);

    await press(harness);

    expect(harness.messages("survey.close")).toMatchObject([{ id: harness.showIdOf("survey-2") }]);
    expect(shownPopupIds(harness)).toEqual(["popup-1"]);
  });

  test("closes another open Pop-up first and opens the pressed one", async () => {
    const harness = await setUp([strictPopup(), buttonPopup({ id: "on-its-own" })], {
      popupOpeners: [opener()],
    });
    await visit(harness);
    harness.receive({ type: "popup.shown", id: "on-its-own" });
    expect(shownPopupIds(harness)).toEqual(["on-its-own"]);

    await press(harness);

    expect(webMessages(harness, "popup.close")).toHaveLength(1);
    expect(shownPopupIds(harness)).toEqual(["on-its-own", "popup-1"]);
  });

  test("does nothing while its own Pop-up is open, and counts nothing", async () => {
    const harness = await setUp([buttonPopup({ showOn: "creative" })], {
      popupOpeners: [opener("popup-button", KEPT)],
    });
    await visit(harness);
    await press(harness);
    harness.receive({ type: "popup.shown", id: "popup-button" });

    await press(harness);
    await harness.advance(2_000);

    expect(shownPopupIds(harness)).toEqual(["popup-button"]);
    expect(sentEvents(harness)).toContainEqual({ creativeId: "opener-1", type: "click" });
    expect(sentEvents(harness).filter((event) => (event as { type: string }).type === "click")).toHaveLength(
      1
    );
  });

  test("whose survey fetch fails opens nothing, counts nothing and frees the slot", async () => {
    const triggered = makeSurvey({ id: "survey-2", triggers: [{ actionClass: makeActionClass() }] });
    const harness = await setUp([strictPopup()], {
      popupOpeners: [opener()],
      surveys: [heldSurvey(), triggered],
      surveyReply: { status: 500, body: "{}" },
    });
    await visit(harness);

    await press(harness);
    await harness.advance(2_000);
    expect(shownPopupIds(harness)).toEqual([]);
    expect(sentEvents(harness)).toEqual([{ creativeId: "opener-1", type: "impression" }]);

    // The slot is free: a website survey can show (its own fetch fails too, so it only gets that far).
    await harness.run("track", { code: "checkout" });
    expect(harness.requests(isSurveyRequest("survey-2"))).toHaveLength(1);
  });
});

describe("counting", () => {
  test("the opener's Click waits for the Pop-up to show; the Pop-up counts its Impression", async () => {
    const harness = await setUp([buttonPopup({ showOn: "creative" })], {
      popupOpeners: [opener("popup-button")],
    });
    await visit(harness);
    await press(harness);
    await harness.advance(2_000);
    expect(sentEvents(harness)).toEqual([{ creativeId: "opener-1", type: "impression" }]);

    harness.receive({ type: "popup.shown", id: "popup-button" });
    await harness.advance(2_000);

    expect(sentEvents(harness)).toEqual([
      { creativeId: "opener-1", type: "impression" },
      { creativeId: "popup-button", type: "impression" },
      { creativeId: "opener-1", type: "click" },
    ]);
    // A dismissible Banner that opened its Pop-up has done its job for the visit.
    expect(drawnIds(harness)).toEqual([]);
    expect(lastStored(harness, "formbricks-dismissed-creatives")).toBe('["opener-1"]');
  });
});
