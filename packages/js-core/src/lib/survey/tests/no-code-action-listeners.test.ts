// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type * as CommandQueueModule from "@/lib/common/command-queue";
import type * as NoCodeAction from "@/lib/survey/no-code-action";
import type { TWorkspaceStateActionClass } from "@/types/config";

// Drives the no-code listeners through real DOM events in jsdom (ENG-3780): history navigation,
// `registerRouteChange()` and scrolling, counting how often page-view actions are evaluated and how
// often the scroll handler reads layout.

const state = vi.hoisted(() => ({ actionClasses: [] as unknown[] }));
const reconcileCreatives = vi.hoisted(() => vi.fn());
const trackNoCodeAction = vi.hoisted(() => vi.fn(() => Promise.resolve({ ok: true, data: undefined })));

vi.mock("@/lib/common/config", () => ({
  Config: {
    getInstance: () => ({
      get: () => ({ workspace: { data: { actionClasses: state.actionClasses } } }),
    }),
  },
}));

// Runs every queued command straight away, so a test can await the command it triggered.
vi.mock("@/lib/common/command-queue", async (importOriginal) => {
  const actual = await importOriginal<typeof CommandQueueModule>();
  return {
    ...actual,
    CommandQueue: {
      getInstance: () => ({
        add: (
          command: (...args: unknown[]) => unknown,
          _type: unknown,
          _check: unknown,
          ...args: unknown[]
        ) => command(...args),
      }),
    },
  };
});

vi.mock("@/lib/survey/action", () => ({ trackNoCodeAction }));
vi.mock("@/lib/survey/widget", () => ({ setIsSurveyRunning: vi.fn() }));
vi.mock("@/lib/creatives/creatives", () => ({ reconcileCreatives }));

const pageViewAction = {
  id: "page-view",
  key: null,
  name: "pageViewAction",
  type: "noCode",
  noCodeConfig: { type: "pageView", urlFilters: [], urlFiltersConnector: "or" },
} as unknown as TWorkspaceStateActionClass;

const scrollAction = {
  id: "scroll",
  key: null,
  name: "scrollAction",
  type: "noCode",
  noCodeConfig: { type: "fiftyPercentScroll", urlFilters: [], urlFiltersConnector: "or" },
} as unknown as TWorkspaceStateActionClass;

// `vitest.setup.ts` swaps `window` for a bare mock; these tests need jsdom's real one.
beforeAll(() => {
  vi.unstubAllGlobals();
});

let noCode: typeof NoCodeAction;

beforeEach(async () => {
  vi.useFakeTimers();
  trackNoCodeAction.mockClear();
  reconcileCreatives.mockClear();
  window.history.replaceState(null, "", "/start");
  // `vitest.setup.ts` resets the module registry before each test, so this is a fresh copy whose
  // listener flags start cleared.
  noCode = await import("@/lib/survey/no-code-action");
});

afterEach(() => {
  noCode.removePageUrlEventListeners();
  noCode.removeScrollDepthListener();
  // Each fresh module copy patches `history` again; drop the patches so they don't stack.
  const patchedHistory = window.history as Partial<Pick<History, "pushState" | "replaceState">>;
  delete patchedHistory.pushState;
  delete patchedHistory.replaceState;
  vi.useRealTimers();
});

const pageViewEvaluations = (): number =>
  trackNoCodeAction.mock.calls.filter((call: unknown[]) => call[0] === "pageViewAction").length;

describe("page URL listeners", () => {
  beforeEach(() => {
    state.actionClasses = [pageViewAction];
    noCode.addPageUrlEventListeners();
  });

  test("one pushState navigation evaluates page-view actions once", async () => {
    window.history.pushState(null, "", "/pricing");
    await vi.runAllTimersAsync();

    expect(pageViewEvaluations()).toBe(1);
  });

  test("a pushState and a replaceState in the same tick evaluate page-view actions once, on the final URL", async () => {
    window.history.pushState(null, "", "/pricing");
    window.history.replaceState(null, "", "/pricing?tab=yearly");
    await vi.runAllTimersAsync();

    expect(pageViewEvaluations()).toBe(1);
  });

  test("an event that leaves the URL unchanged does not evaluate page-view actions again", async () => {
    window.history.pushState(null, "", "/pricing");
    await vi.runAllTimersAsync();

    window.dispatchEvent(new Event("load"));
    await vi.runAllTimersAsync();
    window.history.replaceState(null, "", "/pricing");
    await vi.runAllTimersAsync();

    expect(pageViewEvaluations()).toBe(1);
  });

  test("registerRouteChange for a navigation the history patch already handled does not evaluate again", async () => {
    window.history.pushState(null, "", "/pricing");
    await vi.runAllTimersAsync();

    await noCode.checkPageUrlOnRouteChange();

    expect(pageViewEvaluations()).toBe(1);
  });

  test("registerRouteChange evaluates a navigation the history patch did not see", async () => {
    await noCode.checkPageUrl();
    // The router kept a reference to the unpatched method, so no history event fires.
    History.prototype.pushState.call(window.history, null, "", "/settings");

    await noCode.checkPageUrlOnRouteChange();

    expect(pageViewEvaluations()).toBe(2);
  });

  test("a route change for an already evaluated URL still reconciles creatives", async () => {
    window.history.pushState(null, "", "/pricing");
    await vi.runAllTimersAsync();
    reconcileCreatives.mockClear();

    await noCode.checkPageUrlOnRouteChange();

    expect(pageViewEvaluations()).toBe(1);
    expect(reconcileCreatives).toHaveBeenCalledTimes(1);
  });

  test("after a workspace refresh a route change on the same URL evaluates again", async () => {
    await noCode.checkPageUrlOnRouteChange();

    // A refresh installs a new workspace state, so the action classes are a new list.
    state.actionClasses = [pageViewAction];
    await noCode.checkPageUrlOnRouteChange();
    await noCode.checkPageUrlOnRouteChange();

    expect(pageViewEvaluations()).toBe(2);
  });

  test("after a reset (setup, a visitor change) a route change on the same URL evaluates again", async () => {
    await noCode.checkPageUrlOnRouteChange();

    noCode.resetPageUrlCheck();
    await noCode.checkPageUrlOnRouteChange();

    expect(pageViewEvaluations()).toBe(2);
  });

  test("a direct checkPageUrl call evaluates even when the URL is unchanged", async () => {
    await noCode.checkPageUrl();
    await noCode.checkPageUrl();

    expect(pageViewEvaluations()).toBe(2);
  });
});

describe("scroll depth listener", () => {
  let scrollHeightReads: number;

  beforeEach(() => {
    scrollHeightReads = 0;
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      get: () => {
        scrollHeightReads += 1;
        return 2000;
      },
    });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 500 });
    Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: 0 });
  });

  const scrollTo = (y: number): void => {
    (window as { scrollY: number }).scrollY = y;
    window.dispatchEvent(new Event("scroll"));
  };

  test("registers a passive scroll listener", () => {
    const addEventListener = vi.spyOn(window, "addEventListener");

    noCode.addScrollDepthListener();

    expect(addEventListener).toHaveBeenCalledWith("scroll", expect.any(Function), { passive: true });
    addEventListener.mockRestore();
  });

  test("reads no layout while the workspace has no scroll-depth action", async () => {
    state.actionClasses = [pageViewAction];
    noCode.addScrollDepthListener();

    scrollTo(1000);
    await vi.runAllTimersAsync();

    expect(scrollHeightReads).toBe(0);
  });

  test("reads layout once for a burst of scroll events within one frame", async () => {
    state.actionClasses = [scrollAction];
    noCode.addScrollDepthListener();

    for (const y of [100, 200, 300, 400, 500]) scrollTo(y);
    await vi.runAllTimersAsync();

    expect(scrollHeightReads).toBe(1);
  });

  test("tracks the scroll action once past 50% and again after the visitor returns to the top", async () => {
    state.actionClasses = [scrollAction];
    noCode.addScrollDepthListener();

    scrollTo(1000);
    await vi.runAllTimersAsync();
    scrollTo(1200);
    await vi.runAllTimersAsync();
    expect(trackNoCodeAction).toHaveBeenCalledTimes(1);

    scrollTo(0);
    await vi.runAllTimersAsync();
    scrollTo(1000);
    await vi.runAllTimersAsync();
    expect(trackNoCodeAction).toHaveBeenCalledTimes(2);
    expect(trackNoCodeAction).toHaveBeenCalledWith("scrollAction");
  });
});
