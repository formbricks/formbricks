import { describe, expect, test, vi } from "vitest";
import { makeSurvey } from "@/tests/fixtures";
import { type TFakeRenderer, createFakeRenderer, lastRender, openPage, settle } from "@/tests/page";
import { CHECKOUT, workspaceWith } from "./__mocks__/shell-setup";

/*
 * Finish later on the web shell (ENG-8577, ADR 0119): the browser parts of keeping a response's key, with the
 * real SDK Core web build deciding. Its rules are tested in SDK Core (`web/finish-later.test.ts`).
 */

const KEY = "response-1.secret";
const COOKIE = "formbricks-in-progress-survey-1";
const EARLIER = {
  continuedResponse: { id: "response-1", data: { q1: "Earlier" }, ttc: {}, language: null },
  embeddedData: {},
};

const loadPage = async (duration: string) => {
  const renderer: TFakeRenderer = createFakeRenderer();
  window.formbricksSurveys = renderer;
  const survey = makeSurvey("survey-1", CHECKOUT, { finishLater: { enabled: true, duration } });
  const workspace = workspaceWith(survey);
  const page = await openPage({ workspace, hasTargetingList: true, continuation: EARLIER });
  await page.setup();
  await page.formbricks.track("checkout");
  await settle();
  return { ...page, renderer };
};

const keep = (renderer: TFakeRenderer) =>
  lastRender(renderer).onResponseSaved({ responseId: "response-1", continueKey: KEY, finished: false });

describe("keeping the key of a response in progress", () => {
  test("in the saved data, told to the renderer, and continued on the next page load", async () => {
    const first = await loadPage("1w");
    expect(lastRender(first.renderer)).toMatchObject({ requestContinueKey: true });

    await expect(keep(first.renderer)).resolves.toBe(true);
    expect(first.saved()).toMatchObject({ user: { data: { responsesInProgress: [{ key: KEY }] } } });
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

    expect(document.cookie).toMatch(new RegExp(String.raw`^${COOKIE}=${KEY}\.\d+$`));
    // No Max-Age or Expires: the browser drops it when it closes.
    expect(setCookie).toHaveBeenLastCalledWith(expect.stringMatching(/; Path=\/; SameSite=Lax$/));
    expect(localStorage.getItem("formbricks-js")).not.toContain(KEY);

    vi.resetModules();
    const next = await loadPage("browserClose");
    const { continuedResponse, onResponseSaved } = lastRender(next.renderer);
    expect(continuedResponse).toEqual(EARLIER.continuedResponse);
    await expect(onResponseSaved({ responseId: "response-1", finished: true })).resolves.toBe(false);
    expect(document.cookie).toBe("");
  });

  test("logout removes every one of its cookies, and leaves the site's own", async () => {
    const page = await loadPage("browserClose");
    await keep(page.renderer);
    // Written by another tab since this page loaded.
    document.cookie = "formbricks-in-progress-survey-2=response-2.other.1; Path=/";
    document.cookie = "cart=full; Path=/";

    await page.formbricks.logout();

    expect(document.cookie).toBe("cart=full");
  });

  test("a browser that stores nothing says so, and the survey goes on", async () => {
    const page = await loadPage("1w");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });

    await expect(keep(page.renderer)).resolves.toBe(false);
  });
});
