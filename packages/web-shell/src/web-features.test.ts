import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_CREATIVE_STYLE } from "@formbricks/creatives";
import {
  APP_URL,
  codeAction,
  makeSurvey,
  makeWorkspaceState,
  noCodeAction,
  pageViewAction,
} from "@/tests/fixtures";
import { createFakeRenderer, lastRender, openPage, resetPage, settle } from "@/tests/page";

/*
 * The web-only features on the web shell, with the real SDK Core web build inside (ENG-7734): no-code
 * actions, the visit and show conditions, creatives, reCAPTCHA, the debug panel, and the two gaps the
 * bridge opened (a late `finished`, `meta.action`).
 */

beforeEach(() => {
  resetPage();
  for (const level of ["warn", "error", "info", "log"] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

const showsOn = (actionClass: ReturnType<typeof codeAction>, overrides: Record<string, unknown> = {}) =>
  makeWorkspaceState([makeSurvey("survey-1", actionClass, overrides)]);

/** A page with the renderer already loaded. */
const openReadyPage = async (workspace: ReturnType<typeof makeWorkspaceState>) => {
  const renderer = createFakeRenderer();
  window.formbricksSurveys = renderer;
  const page = await openPage({ workspace });
  await page.setup();
  await settle();
  return { ...page, renderer };
};

describe("no-code actions", () => {
  test("a click on the element a click action names shows its survey, nested markup included", async () => {
    const action = noCodeAction("Clicked buy", { type: "click", elementSelector: { cssSelector: ".buy" } });
    const { renderer } = await openReadyPage(showsOn(action));
    document.body.innerHTML = '<button class="buy"><span id="label">Buy</span></button><p id="other">x</p>';

    document.getElementById("other")?.click();
    await settle();
    expect(renderer.renderSurvey).not.toHaveBeenCalled();

    document.getElementById("label")?.click();
    await settle();
    expect(lastRender(renderer)).toMatchObject({ survey: { id: "survey-1" }, action: "Clicked buy" });
  });

  test("the pointer leaving through the top of the page is an exit intent", async () => {
    const action = noCodeAction("Exit intent", { type: "exitIntent" });
    const { renderer } = await openReadyPage(showsOn(action));

    document.body.dispatchEvent(new MouseEvent("mouseleave", { clientY: 200 }));
    await settle();
    expect(renderer.renderSurvey).not.toHaveBeenCalled();

    document.body.dispatchEvent(new MouseEvent("mouseleave", { clientY: 0 }));
    await settle();
    expect(renderer.renderSurvey).toHaveBeenCalledTimes(1);
  });

  test("scrolling half way down the page is a 50 % scroll", async () => {
    const action = noCodeAction("Scrolled", { type: "fiftyPercentScroll" });
    const { renderer } = await openReadyPage(showsOn(action));
    Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, value: 3_000 });
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(1_000);

    vi.spyOn(window, "scrollY", "get").mockReturnValue(500);
    window.dispatchEvent(new Event("scroll"));
    await settle();
    expect(renderer.renderSurvey).not.toHaveBeenCalled();

    vi.spyOn(window, "scrollY", "get").mockReturnValue(1_000);
    window.dispatchEvent(new Event("scroll"));
    await settle();
    expect(renderer.renderSurvey).toHaveBeenCalledTimes(1);
  });

  test("time on page shows its survey after the time, on a matching page", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const action = noCodeAction("Stayed", { type: "pageDwell", timeInSeconds: 5 });
      const renderer = createFakeRenderer();
      window.formbricksSurveys = renderer;
      const page = await openPage({ workspace: showsOn(action) });
      const setup = page.setup();
      await vi.advanceTimersByTimeAsync(100);
      await setup;

      await vi.advanceTimersByTimeAsync(4_000);
      expect(renderer.renderSurvey).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_500);
      expect(renderer.renderSurvey).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the visit and show conditions", () => {
  const onPlansAfterTwoPages = {
    id: "root",
    connector: "and",
    conditions: [
      {
        id: "url",
        leftOperand: { type: "page", value: "currentUrl" },
        operator: "contains",
        rightOperand: { type: "static", value: "/plans" },
      },
      {
        id: "pages",
        leftOperand: { type: "visit", value: "pagesViewed" },
        operator: "isGreaterThanOrEqual",
        rightOperand: { type: "static", value: 2 },
      },
    ],
  };

  test("setup counts the page into the visit, in sessionStorage", async () => {
    await openReadyPage(showsOn(codeAction("checkout")));

    expect(JSON.parse(sessionStorage.getItem("formbricks-visit") ?? "null")).toMatchObject({
      pageViews: 1,
      path: ["/"],
    });
  });

  test("a survey waits for its show conditions; an SPA navigation counts the page first", async () => {
    const { formbricks, renderer } = await openReadyPage(
      showsOn(codeAction("checkout"), { showConditions: onPlansAfterTwoPages })
    );

    await formbricks.track("checkout");
    await settle();
    expect(renderer.renderSurvey).not.toHaveBeenCalled();

    window.history.pushState(null, "", "/plans");
    await settle();
    await formbricks.track("checkout");
    await settle();

    expect(lastRender(renderer)).toMatchObject({
      survey: { id: "survey-1" },
      visit: { pagesViewed: 2, visitedUrls: ["/", "/plans"] },
    });
  });

  test("a page-view action on the new page sees the page it fired on", async () => {
    const action = pageViewAction("Plans", [{ value: "/plans", rule: "contains" }]);
    const { renderer } = await openReadyPage(showsOn(action, { showConditions: onPlansAfterTwoPages }));

    window.history.pushState(null, "", "/plans");
    await settle();

    expect(renderer.renderSurvey).toHaveBeenCalledTimes(1);
  });
});

describe("the two gaps the bridge opened", () => {
  test("the renderer gets the action that fired, for the response's meta.action", async () => {
    const { formbricks, renderer } = await openReadyPage(showsOn(codeAction("checkout")));

    await formbricks.track("checkout");
    await settle();

    expect(lastRender(renderer)).toMatchObject({ action: "checkout" });
  });

  test("a finished response the renderer reports after the survey closed still reaches on()", async () => {
    const { formbricks, renderer } = await openReadyPage(showsOn(codeAction("checkout")));
    const submitted = vi.fn<(payload: unknown) => void>();
    formbricks.on("formbricks_response_submitted", submitted);
    await formbricks.track("checkout");
    await settle();

    const render = lastRender(renderer);
    render.onResponseCreated("response-1");
    render.onClose();
    render.onFinished("response-1");
    await settle();

    expect(submitted.mock.calls.map(([payload]) => payload)).toEqual([
      { surveyId: "survey-1", responseId: "response-1", finished: false },
      { surveyId: "survey-1", responseId: "response-1", finished: true },
    ]);
  });
});

describe("reCAPTCHA", () => {
  const protectedWorkspace = () =>
    makeWorkspaceState(
      [makeSurvey("survey-1", codeAction("checkout"), { recaptcha: { enabled: true, threshold: 0.5 } })],
      undefined,
      { recaptchaSiteKey: "site-key" }
    );

  test("a spam-protected survey shows once reCAPTCHA has loaded, with a token getter", async () => {
    const { formbricks, renderer } = await openReadyPage(protectedWorkspace());
    window.__formbricksNonce = "nonce-1";

    await formbricks.track("checkout");
    await settle();
    const script = document.getElementById("formbricks-recaptcha-script") as HTMLScriptElement | null;
    expect(script?.src).toBe("https://www.google.com/recaptcha/api.js?render=site-key");
    expect(script?.nonce).toBe("nonce-1");
    expect(renderer.renderSurvey).not.toHaveBeenCalled();

    window.grecaptcha = {
      ready: (callback) => callback(),
      execute: vi.fn<NonNullable<Window["grecaptcha"]>["execute"]>(() => Promise.resolve("token-1")),
    };
    script?.dispatchEvent(new Event("load"));
    await settle();

    const render = lastRender(renderer) as ReturnType<typeof lastRender> & {
      getRecaptchaToken: () => Promise<string | null>;
    };
    expect(render).toMatchObject({ isSpamProtectionEnabled: true, recaptchaSiteKey: "site-key" });
    await expect(render.getRecaptchaToken()).resolves.toBe("token-1");
    delete window.grecaptcha;
  });

  test("a reCAPTCHA that fails to load ends the show, and the next trigger loads it again", async () => {
    const { formbricks, renderer } = await openReadyPage(protectedWorkspace());

    await formbricks.track("checkout");
    await settle();
    document.getElementById("formbricks-recaptcha-script")?.dispatchEvent(new Event("error"));
    await settle();

    expect(renderer.renderSurvey).not.toHaveBeenCalled();
    expect(document.getElementById("formbricks-recaptcha-script")).toBeNull();
    await formbricks.track("checkout");
    await settle();
    expect(document.getElementById("formbricks-recaptcha-script")).not.toBeNull();
  });
});

describe("creatives", () => {
  const feedbackButton = {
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
  };
  const withCreative = () =>
    makeWorkspaceState([makeSurvey("survey-1", codeAction("checkout"))], undefined, {
      creatives: [feedbackButton],
    });

  const creativeHost = () => document.querySelector<HTMLElement>('[data-formbricks-creative="creative-1"]');

  test("a creative is drawn on the page after setup, with the page's nonce", async () => {
    const page = await openPage({ workspace: withCreative() });
    page.formbricks.setNonce("nonce-1");
    await page.setup();
    await settle();

    const host = creativeHost();
    expect(host).not.toBeNull();
    expect(host?.shadowRoot?.querySelector("style")?.getAttribute("nonce")).toBe("nonce-1");
  });

  test("pressing it opens its survey, with the creative, and a new nonce redraws it", async () => {
    const { formbricks, renderer } = await openReadyPage(withCreative());

    creativeHost()?.shadowRoot?.querySelector("button")?.click();
    await settle();
    expect(lastRender(renderer)).toMatchObject({ survey: { id: "survey-1" }, creativeId: "creative-1" });

    formbricks.setNonce("nonce-2");
    expect(creativeHost()?.shadowRoot?.querySelector("style")?.getAttribute("nonce")).toBe("nonce-2");
  });

  test("Impressions go out as one keepalive request when the page is hidden", async () => {
    const page = await openReadyPage(withCreative());

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });

    const sent = page.server.requests.filter(({ url }) => url.endsWith("/creatives/events"));
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].body ?? "{}")).toMatchObject({
      events: [{ creativeId: "creative-1", type: "impression" }],
    });
  });
});

describe("the debug panel", () => {
  test("?formbricksDebug=true loads /js/sdk/web-debug.js after setup", async () => {
    window.history.replaceState(null, "", "/?formbricksDebug=true");
    await openReadyPage(showsOn(codeAction("checkout")));

    const script = document.getElementById("formbricks-debug-panel-script") as HTMLScriptElement | null;
    expect(script?.src).toBe(`${APP_URL}/js/sdk/web-debug.js`);
  });

  test("is not loaded without the flag", async () => {
    await openReadyPage(showsOn(codeAction("checkout")));

    expect(document.getElementById("formbricks-debug-panel-script")).toBeNull();
  });
});
