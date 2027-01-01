import { describe, expect, test, vi } from "vitest";
import { getSurveyAnswerCallbacks, settleKeyKept } from "@/lib/survey-display";
import { makeSurvey } from "@/tests/fixtures";
import { type TFakeRenderer, createFakeRenderer, lastRender, openPage, settle } from "@/tests/page";
import { CHECKOUT, workspaceWith } from "./__mocks__/shell-setup";

/*
 * Finish later on the web shell (ENG-8577, ENG-8578, ADR 0124): the browser parts of keeping a response's key, with the
 * real SDK Core web build deciding. Its rules are tested in SDK Core (`web/finish-later.test.ts`).
 */

const KEY = "response-1.secret";
const ENTRY = "formbricks-in-progress-survey-1";
const EARLIER = {
  continuedResponse: { id: "response-1", data: { q1: "Earlier" }, ttc: {}, language: null },
  embeddedData: {},
};

const loadPage = async (duration: string | null, { restartStatus = 200, rules = {} } = {}) => {
  const renderer: TFakeRenderer = createFakeRenderer();
  window.formbricksSurveys = renderer;
  const survey = makeSurvey("survey-1", CHECKOUT, {
    ...(duration && { finishLater: { enabled: true, duration } }),
    ...rules,
  });
  const workspace = workspaceWith(survey);
  const page = await openPage({ workspace, hasTargetingList: true, continuation: EARLIER, restartStatus });
  await page.setup();
  await page.formbricks.track("checkout");
  await settle();
  return { ...page, renderer };
};

const keep = (renderer: TFakeRenderer) =>
  lastRender(renderer).onResponseSaved({ responseId: "response-1", continueKey: KEY, finished: false });

describe("keeping the key of a response in progress", () => {
  test("in an entry of its own, told to the renderer, and continued on the next page load", async () => {
    const first = await loadPage("1w");
    expect(lastRender(first.renderer)).toMatchObject({ requestContinueKey: true });

    await expect(keep(first.renderer)).resolves.toBe(true);
    expect(localStorage.getItem(ENTRY)).toMatch(new RegExp(String.raw`^${KEY}\.\d+\.1w$`));
    expect(document.cookie).toBe("");

    vi.resetModules();
    const next = await loadPage("1w");
    expect(lastRender(next.renderer)).toMatchObject({ continuedResponse: EARLIER.continuedResponse });
    expect(next.server.requests.map(({ url }) => url).join()).not.toContain("secret");
  });

  test("in a session cookie for When the browser closes, until the response is finished", async () => {
    const setCookie = vi.spyOn(document, "cookie", "set");
    const first = await loadPage("browserClose");
    await expect(keep(first.renderer)).resolves.toBe(true);

    expect(document.cookie).toMatch(new RegExp(String.raw`^${ENTRY}=${KEY}\.\d+\.browserClose$`));
    // No Max-Age or Expires: the browser drops it when it closes.
    expect(setCookie).toHaveBeenLastCalledWith(expect.stringMatching(/; Path=\/; SameSite=Lax$/));
    expect(localStorage.getItem(ENTRY)).toBeNull();

    vi.resetModules();
    const next = await loadPage("browserClose");
    const { continuedResponse, onResponseSaved } = lastRender(next.renderer);
    expect(continuedResponse).toEqual(EARLIER.continuedResponse);
    await expect(onResponseSaved({ responseId: "response-1", finished: true })).resolves.toBe(false);
    expect(document.cookie).toBe("");
  });

  test("logout removes every one of its entries, and leaves the site's own", async () => {
    const page = await loadPage("browserClose");
    await keep(page.renderer);
    // Written by another tab since this page loaded.
    document.cookie = "formbricks-in-progress-survey-2=response-2.other.1.browserClose; Path=/";
    localStorage.setItem("formbricks-in-progress-survey-3", "response-3.other.1.1w");
    localStorage.setItem("cart", "full");
    document.cookie = "cart=full; Path=/";

    await page.formbricks.logout();

    expect(document.cookie).toBe("cart=full");
    // Of its own only the time of the logout stays.
    expect(Object.keys(localStorage).sort()).toEqual(["cart", "formbricks-in-progress-", "formbricks-js"]);
    expect(localStorage.getItem("formbricks-in-progress-")).toMatch(/^\d+$/);
  });

  test("a browser that stores nothing says so, and the survey goes on", async () => {
    const page = await loadPage("1w");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });

    await expect(keep(page.renderer)).resolves.toBe(false);
  });
});

describe.each(["1w", "browserClose"])("two tabs of one site, kept for %s", (duration) => {
  const openTab = () => {
    vi.resetModules();
    return loadPage(duration);
  };
  const continues = async () => {
    const { renderer } = await openTab();
    return Boolean(lastRender(renderer).continuedResponse);
  };

  test("what the other tab saves about its visitor leaves the key alone", async () => {
    const first = await openTab();
    const second = await openTab();
    await expect(keep(first.renderer)).resolves.toBe(true);

    lastRender(second.renderer).onDisplayCreated();
    await second.formbricks.track("something-else");
    await settle();

    await expect(continues()).resolves.toBe(true);
  });

  test("a key one tab removed stays away, whatever the other tab does with the copy it read", async () => {
    const first = await openTab();
    await keep(first.renderer);
    const second = await openTab();

    await lastRender(first.renderer).onResponseSaved({ responseId: "response-1", finished: true });
    await second.formbricks.track("something-else");
    const { onResponseSaved } = lastRender(second.renderer);
    await expect(onResponseSaved({ responseId: "response-1", finished: false })).resolves.toBe(false);

    await expect(continues()).resolves.toBe(false);
  });
});

test.each([true, false])(
  "a logout in one tab keeps the other tab's first save from storing a key (localStorage takes writes: %s)",
  async (canWrite) => {
    const first = await loadPage("browserClose");
    vi.resetModules();
    const second = await loadPage("browserClose");
    if (!canWrite) {
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
    }

    await second.formbricks.logout();

    await expect(keep(first.renderer)).resolves.toBe(false);
    expect(document.cookie).not.toContain(KEY);
  }
);

describe("Progress saved and Restart", () => {
  test("not offered for a survey without Finish later", async () => {
    const { renderer } = await loadPage(null);
    expect(lastRender(renderer)).not.toHaveProperty("onRestart");
  });

  test("saved from the start when the survey continues a response", async () => {
    const first = await loadPage("1w");
    expect(lastRender(first.renderer)).toMatchObject({
      isProgressSaved: false,
      onRestart: expect.any(Function),
    });
    await keep(first.renderer);

    vi.resetModules();
    const next = await loadPage("1w");
    expect(lastRender(next.renderer)).toMatchObject({ isProgressSaved: true });
  });

  test("Restart ends the key, on the server and in this browser", async () => {
    const page = await loadPage("1w");
    await keep(page.renderer);

    await expect(lastRender(page.renderer).onRestart?.()).resolves.toEqual({ hiddenFieldsRecord: {} });

    const [request, ...more] = page.server.requests.filter(({ url }) => url.endsWith("/survey-restarts"));
    expect(more).toEqual([]);
    expect(JSON.parse(request.body ?? "")).toEqual({ surveyId: "survey-1", key: KEY });
    expect(localStorage.getItem(ENTRY)).toBeNull();
  });

  test("a Restart the server refuses rejects without naming the key", async () => {
    const page = await loadPage("1w", { restartStatus: 429 });
    await keep(page.renderer);

    const error = await lastRender(page.renderer)
      .onRestart?.()
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain("secret");
    expect(localStorage.getItem(ENTRY)).toContain(KEY);
  });

  test("two saves close together each get their own answer", async () => {
    const { onResponseSaved } = getSurveyAnswerCallbacks(
      "show-1",
      { requestContinueKey: true } as never,
      () => {}
    );
    const saves = [false, true].map((finished) => onResponseSaved({ responseId: "response-1", finished }));
    settleKeyKept("show-1", true);
    settleKeyKept("show-1", false);
    await expect(Promise.all(saves)).resolves.toEqual([true, false]);
  });
});

test("a survey left by going to another page shows again there, and one that was closing doesn't", async () => {
  const rules = { displayOption: "displayOnce" };
  const first = await loadPage("1w", { rules });
  lastRender(first.renderer).onDisplayCreated();
  await keep(first.renderer);

  vi.resetModules();
  const second = await loadPage("1w", { rules });
  expect(second.renderer.renderSurvey).toHaveBeenCalledTimes(1);
  // The page is left before the survey has animated out, so `onClose` never comes.
  lastRender(second.renderer).onClosing();

  vi.resetModules();
  const third = await loadPage("1w", { rules });
  expect(third.renderer.renderSurvey).not.toHaveBeenCalled();
});
