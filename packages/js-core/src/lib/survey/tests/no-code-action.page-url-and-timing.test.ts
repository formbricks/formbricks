import { type Mock, type MockInstance, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Config } from "@/lib/common/config";
import { checkSetup } from "@/lib/common/status";
import { TimeoutStack } from "@/lib/common/timeout-stack";
import { handleUrlFilters } from "@/lib/common/utils";
import { reconcileCreatives } from "@/lib/creatives/creatives";
import { trackNoCodeAction } from "@/lib/survey/action";
import {
  addPageUrlEventListeners,
  checkPageUrl,
  clearTimeOnPageTimers,
  removePageUrlEventListeners,
  setIsHistoryPatched,
} from "@/lib/survey/no-code-action";
import { setIsSurveyRunning } from "@/lib/survey/widget";

vi.mock("@/lib/common/config", () => ({
  Config: {
    getInstance: vi.fn(() => ({
      get: vi.fn(),
      update: vi.fn(),
    })),
  },
}));

vi.mock("@/lib/common/logger", () => ({
  Logger: {
    getInstance: vi.fn(() => ({
      debug: vi.fn(),
      error: vi.fn(),
    })),
  },
}));

vi.mock("@/lib/common/timeout-stack", () => ({
  TimeoutStack: {
    getInstance: vi.fn(() => ({
      getTimeouts: vi.fn(),
      remove: vi.fn(),
      add: vi.fn(),
    })),
  },
}));

vi.mock("@/lib/common/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/common/utils")>();
  return {
    ...actual,
    handleUrlFilters: vi.fn(),
    evaluateNoCodeConfigClick: vi.fn(),
  };
});

vi.mock("@/lib/survey/action", () => ({
  trackNoCodeAction: vi.fn(),
}));

vi.mock("@/lib/survey/widget", () => ({
  setIsSurveyRunning: vi.fn(),
}));

vi.mock("@/lib/common/status", () => ({
  checkSetup: vi.fn(),
}));

vi.mock("@/lib/creatives/creatives", () => ({
  reconcileCreatives: vi.fn(),
}));

describe("checkPageUrl additional cases", () => {
  let getInstanceConfigMock: MockInstance<() => Config>;
  let getInstanceTimeoutStackMock: MockInstance<() => TimeoutStack>;

  beforeEach(() => {
    vi.clearAllMocks();
    getInstanceConfigMock = vi.spyOn(Config, "getInstance");
    getInstanceTimeoutStackMock = vi.spyOn(TimeoutStack, "getInstance");
  });

  test("checkPageUrl does nothing if no pageView actionClasses", async () => {
    (handleUrlFilters as Mock).mockReturnValue(true);
    (trackNoCodeAction as Mock).mockResolvedValue({ ok: true });
    (checkSetup as Mock).mockReturnValue({ ok: true });

    const mockConfigValue = {
      get: vi.fn().mockReturnValue({
        workspace: {
          data: {
            actionClasses: [
              {
                name: "clickAction", // Not a pageView action
                type: "noCode",
                noCodeConfig: {
                  type: "click",
                },
              },
            ],
          },
        },
      }),
      update: vi.fn(),
    };
    getInstanceConfigMock.mockReturnValue(mockConfigValue as unknown as Config);
    vi.stubGlobal("window", { location: { href: "/fail" } });
    await checkPageUrl();
    expect(handleUrlFilters).not.toHaveBeenCalled();
    expect(trackNoCodeAction).not.toHaveBeenCalled();
  });

  test("checkPageUrl decides the page's creatives on every page view, even with no page-view action", async () => {
    getInstanceConfigMock.mockReturnValue({
      get: vi.fn().mockReturnValue({ workspace: { data: { actionClasses: [] } } }),
    } as unknown as Config);
    vi.stubGlobal("window", { location: { href: "/pricing" } });

    await checkPageUrl();

    expect(reconcileCreatives).toHaveBeenCalledTimes(1);
  });

  test("checkPageUrl does not remove timeout if not scheduled", async () => {
    (handleUrlFilters as Mock).mockReturnValue(false); // Invalid URL
    const mockConfigValue = {
      get: vi.fn().mockReturnValue({
        workspace: {
          data: {
            actionClasses: [
              {
                name: "pageViewAction",
                type: "noCode",
                noCodeConfig: {
                  type: "pageView",
                  urlFilters: [{ value: "/fail", rule: "contains" }],
                },
              },
            ],
          },
        },
      }),
    };
    getInstanceConfigMock.mockReturnValue(mockConfigValue as unknown as Config);
    const mockTimeoutStack = {
      getTimeouts: vi.fn().mockReturnValue([]), // No scheduled timeouts
      remove: vi.fn(),
      add: vi.fn(),
    };
    getInstanceTimeoutStackMock.mockReturnValue(mockTimeoutStack as unknown as TimeoutStack);

    vi.stubGlobal("window", { location: { href: "/fail" } });
    await checkPageUrl();

    expect(mockTimeoutStack.remove).not.toHaveBeenCalled();
    expect(setIsSurveyRunning).not.toHaveBeenCalledWith(false); // Should not be called if timeout was not present
  });
});

describe("addPageUrlEventListeners additional cases", () => {
  test("addPageUrlEventListeners does not add listeners if window is undefined", () => {
    vi.stubGlobal("window", undefined);
    expect(() => {
      addPageUrlEventListeners();
    }).not.toThrow();
  });

  test("addPageUrlEventListeners does not re-add listeners if already added", () => {
    const addEventListenerMock = vi.fn();
    vi.stubGlobal("window", { addEventListener: addEventListenerMock });
    vi.stubGlobal("history", { pushState: vi.fn(), replaceState: vi.fn() });

    addPageUrlEventListeners(); // First call
    expect(addEventListenerMock).toHaveBeenCalledTimes(5); // hashchange, popstate, pushstate, replacestate, load

    addPageUrlEventListeners(); // Second call
    expect(addEventListenerMock).toHaveBeenCalledTimes(5); // Should not have been called again

    (window.addEventListener as Mock).mockRestore();
  });

  test("addPageUrlEventListeners does not patch history if already patched", () => {
    const addEventListenerMock = vi.fn();
    const originalPushState = vi.fn();
    vi.stubGlobal("window", { addEventListener: addEventListenerMock, dispatchEvent: vi.fn() });
    vi.stubGlobal("history", { pushState: originalPushState, replaceState: vi.fn() });

    // Simulate history already patched
    // This requires isHistoryPatched to be exported or a way to set it.
    // Assuming we can't directly set isHistoryPatched from outside,
    // we call it once to patch, then check if pushState is re-assigned.
    addPageUrlEventListeners(); // First call, patches history
    const patchedPushState = history.pushState;

    addPageUrlEventListeners(); // Second call
    expect(history.pushState).toBe(patchedPushState); // pushState should not be a new function

    // Test patched pushState
    const dispatchEventSpy = vi.spyOn(window, "dispatchEvent");
    patchedPushState.apply(history, [{}, "", "/new-url"]);
    expect(originalPushState).toHaveBeenCalled();
    // expect(dispatchEventSpy).toHaveBeenCalledWith(event);

    (window.addEventListener as Mock).mockRestore();
    dispatchEventSpy.mockRestore();
  });

  test("patched history.replaceState dispatches a 'replacestate' event", () => {
    const addEventListenerMock = vi.fn();
    const removeEventListenerMock = vi.fn();
    const originalReplaceState = vi.fn();
    const dispatchEventMock = vi.fn();
    vi.stubGlobal("window", {
      addEventListener: addEventListenerMock,
      removeEventListener: removeEventListenerMock,
      dispatchEvent: dispatchEventMock,
    });
    vi.stubGlobal("history", { pushState: vi.fn(), replaceState: originalReplaceState });

    // Reset patching state so addPageUrlEventListeners patches history fresh
    setIsHistoryPatched(false);
    removePageUrlEventListeners();
    addPageUrlEventListeners();

    // Call the patched replaceState
    history.replaceState({}, "", "/replaced-url");

    expect(originalReplaceState).toHaveBeenCalledWith({}, "", "/replaced-url");
    expect(dispatchEventMock).toHaveBeenCalledWith(expect.objectContaining({ type: "replacestate" }));

    (window.addEventListener as Mock).mockRestore();
  });
});

describe("removePageUrlEventListeners additional cases", () => {
  test("removePageUrlEventListeners does nothing if window is undefined", () => {
    vi.stubGlobal("window", undefined);
    expect(() => {
      removePageUrlEventListeners();
    }).not.toThrow();
  });

  test("removePageUrlEventListeners does nothing if listeners were not added", () => {
    const removeEventListenerMock = vi.fn();
    vi.stubGlobal("window", { removeEventListener: removeEventListenerMock });
    // Assuming listeners are not added yet (arePageUrlEventListenersAdded is false)
    expect(() => {
      removePageUrlEventListeners();
    }).not.toThrow();
    (window.removeEventListener as Mock).mockRestore();
  });
});

describe("time on page action handling", () => {
  let getInstanceConfigMock: MockInstance<() => Config>;
  let getInstanceTimeoutStackMock: MockInstance<() => TimeoutStack>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    clearTimeOnPageTimers();
    getInstanceConfigMock = vi.spyOn(Config, "getInstance");
    getInstanceTimeoutStackMock = vi.spyOn(TimeoutStack, "getInstance");
    (checkSetup as Mock).mockReturnValue({ ok: true });

    const mockTimeoutStack = {
      getTimeouts: vi.fn().mockReturnValue([]),
      remove: vi.fn(),
      add: vi.fn(),
    };
    getInstanceTimeoutStackMock.mockReturnValue(mockTimeoutStack as unknown as TimeoutStack);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
    clearTimeOnPageTimers();
  });

  const createConfigWithTimeOnPageAction = (
    actionName: string,
    timeInSeconds: number
  ): { get: Mock; update: Mock } => ({
    get: vi.fn().mockReturnValue({
      workspace: {
        data: {
          actionClasses: [
            {
              name: actionName,
              type: "noCode",
              noCodeConfig: {
                type: "pageDwell",
                urlFilters: [{ value: "/dashboard", rule: "contains" }],
                timeInSeconds,
              },
            },
          ],
        },
      },
    }),
    update: vi.fn(),
  });

  test("starts a timer when URL matches a time on page action", async () => {
    (handleUrlFilters as Mock).mockReturnValue(true);
    (trackNoCodeAction as Mock).mockResolvedValue({ ok: true });

    const mockConfig = createConfigWithTimeOnPageAction("dwellAction", 5);
    getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

    vi.stubGlobal("window", {
      location: { href: "https://example.com/dashboard" },
      setTimeout: globalThis.setTimeout,
    });

    await checkPageUrl();

    expect(trackNoCodeAction).not.toHaveBeenCalled();
  });

  test("fires trackNoCodeAction after the time on page elapses", async () => {
    (handleUrlFilters as Mock).mockReturnValue(true);
    (trackNoCodeAction as Mock).mockResolvedValue({ ok: true });

    const mockConfig = createConfigWithTimeOnPageAction("dwellAction", 5);
    getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

    vi.stubGlobal("window", {
      location: { href: "https://example.com/dashboard" },
      setTimeout: globalThis.setTimeout,
    });

    await checkPageUrl();

    expect(trackNoCodeAction).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5000);

    expect(trackNoCodeAction).toHaveBeenCalledWith("dwellAction");
  });

  test("does not start a timer if URL does not match", async () => {
    (handleUrlFilters as Mock).mockReturnValue(false);

    const mockConfig = createConfigWithTimeOnPageAction("dwellAction", 5);
    getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

    vi.stubGlobal("window", {
      location: { href: "https://example.com/settings" },
      setTimeout: globalThis.setTimeout,
    });

    await checkPageUrl();

    await vi.advanceTimersByTimeAsync(5000);
    expect(trackNoCodeAction).not.toHaveBeenCalled();
  });

  test("clears time on page timer when URL stops matching on subsequent navigation", async () => {
    (handleUrlFilters as Mock).mockReturnValue(true);
    (trackNoCodeAction as Mock).mockResolvedValue({ ok: true });

    const mockConfig = createConfigWithTimeOnPageAction("dwellAction", 10);
    getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

    vi.stubGlobal("window", {
      location: { href: "https://example.com/dashboard" },
      setTimeout: globalThis.setTimeout,
    });

    await checkPageUrl();

    await vi.advanceTimersByTimeAsync(3000);
    expect(trackNoCodeAction).not.toHaveBeenCalled();

    (handleUrlFilters as Mock).mockReturnValue(false);
    await checkPageUrl();

    await vi.advanceTimersByTimeAsync(10000);
    expect(trackNoCodeAction).not.toHaveBeenCalled();
  });

  test("does not restart timer when URL still matches on subsequent checkPageUrl calls", async () => {
    (handleUrlFilters as Mock).mockReturnValue(true);
    (trackNoCodeAction as Mock).mockResolvedValue({ ok: true });

    const mockConfig = createConfigWithTimeOnPageAction("dwellAction", 5);
    getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

    vi.stubGlobal("window", {
      location: { href: "https://example.com/dashboard" },
      setTimeout: globalThis.setTimeout,
    });

    await checkPageUrl();
    await vi.advanceTimersByTimeAsync(2000);

    await checkPageUrl();

    await vi.advanceTimersByTimeAsync(3000);
    expect(trackNoCodeAction).toHaveBeenCalledTimes(1);
    expect(trackNoCodeAction).toHaveBeenCalledWith("dwellAction");
  });

  test("restarts time on page timer when page URL changes but still matches the filter", async () => {
    (handleUrlFilters as Mock).mockReturnValue(true);
    (trackNoCodeAction as Mock).mockResolvedValue({ ok: true });

    const mockConfig = createConfigWithTimeOnPageAction("dwellAction", 5);
    getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

    vi.stubGlobal("window", {
      location: { href: "https://example.com/dashboard/1" },
      setTimeout: globalThis.setTimeout,
    });

    await checkPageUrl();
    await vi.advanceTimersByTimeAsync(3000);
    expect(trackNoCodeAction).not.toHaveBeenCalled();

    vi.stubGlobal("window", {
      location: { href: "https://example.com/dashboard/2" },
      setTimeout: globalThis.setTimeout,
    });

    await checkPageUrl();

    await vi.advanceTimersByTimeAsync(3000);
    expect(trackNoCodeAction).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2000);
    expect(trackNoCodeAction).toHaveBeenCalledTimes(1);
    expect(trackNoCodeAction).toHaveBeenCalledWith("dwellAction");
  });

  test("restarts timer after navigating away and back", async () => {
    (handleUrlFilters as Mock).mockReturnValue(true);
    (trackNoCodeAction as Mock).mockResolvedValue({ ok: true });

    const mockConfig = createConfigWithTimeOnPageAction("dwellAction", 5);
    getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

    vi.stubGlobal("window", {
      location: { href: "https://example.com/dashboard" },
      setTimeout: globalThis.setTimeout,
    });

    await checkPageUrl();
    await vi.advanceTimersByTimeAsync(2000);

    (handleUrlFilters as Mock).mockReturnValue(false);
    await checkPageUrl();

    expect(trackNoCodeAction).not.toHaveBeenCalled();

    (handleUrlFilters as Mock).mockReturnValue(true);
    await checkPageUrl();

    await vi.advanceTimersByTimeAsync(5000);
    expect(trackNoCodeAction).toHaveBeenCalledTimes(1);
    expect(trackNoCodeAction).toHaveBeenCalledWith("dwellAction");
  });

  test("does not re-fire after timer already fired on same page", async () => {
    (handleUrlFilters as Mock).mockReturnValue(true);
    (trackNoCodeAction as Mock).mockResolvedValue({ ok: true });

    const mockConfig = createConfigWithTimeOnPageAction("dwellAction", 3);
    getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

    vi.stubGlobal("window", {
      location: { href: "https://example.com/dashboard" },
      setTimeout: globalThis.setTimeout,
    });

    await checkPageUrl();
    await vi.advanceTimersByTimeAsync(3000);
    expect(trackNoCodeAction).toHaveBeenCalledTimes(1);

    await checkPageUrl();
    await vi.advanceTimersByTimeAsync(3000);
    expect(trackNoCodeAction).toHaveBeenCalledTimes(1);
  });

  test("clearTimeOnPageTimers clears all active timers", async () => {
    (handleUrlFilters as Mock).mockReturnValue(true);
    (trackNoCodeAction as Mock).mockResolvedValue({ ok: true });

    const mockConfig = createConfigWithTimeOnPageAction("dwellAction", 5);
    getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

    vi.stubGlobal("window", {
      location: { href: "https://example.com/dashboard" },
      setTimeout: globalThis.setTimeout,
    });

    await checkPageUrl();

    clearTimeOnPageTimers();

    await vi.advanceTimersByTimeAsync(5000);
    expect(trackNoCodeAction).not.toHaveBeenCalled();
  });

  test("clears scheduled survey display timeout when URL stops matching a time on page action", async () => {
    (handleUrlFilters as Mock).mockReturnValue(true);
    (trackNoCodeAction as Mock).mockResolvedValue({ ok: true });

    const mockConfig = createConfigWithTimeOnPageAction("dwellAction", 5);
    getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

    const mockTimeoutStack = {
      getTimeouts: vi.fn().mockReturnValue([{ event: "dwellAction", timeoutId: 999, fired: false }]),
      remove: vi.fn(),
      add: vi.fn(),
    };
    getInstanceTimeoutStackMock.mockReturnValue(mockTimeoutStack as unknown as TimeoutStack);

    vi.stubGlobal("window", {
      location: { href: "https://example.com/dashboard" },
      setTimeout: globalThis.setTimeout,
    });

    await checkPageUrl();

    (handleUrlFilters as Mock).mockReturnValue(false);
    await checkPageUrl();

    expect(mockTimeoutStack.remove).toHaveBeenCalledWith(999);
    expect(setIsSurveyRunning).toHaveBeenCalledWith(false);
  });

  test("leaves isSurveyRunning alone when a time on page action's survey has already rendered", async () => {
    // Same release-the-guard bug as the page-view path, reached through checkTimeOnPage instead.
    (handleUrlFilters as Mock).mockReturnValue(true);
    (trackNoCodeAction as Mock).mockResolvedValue({ ok: true });

    const mockConfig = createConfigWithTimeOnPageAction("dwellAction", 5);
    getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

    const mockTimeoutStack = {
      getTimeouts: vi.fn().mockReturnValue([{ event: "dwellAction", timeoutId: 999, fired: true }]),
      remove: vi.fn(),
      add: vi.fn(),
    };
    getInstanceTimeoutStackMock.mockReturnValue(mockTimeoutStack as unknown as TimeoutStack);

    vi.stubGlobal("window", {
      location: { href: "https://example.com/dashboard" },
      setTimeout: globalThis.setTimeout,
    });

    await checkPageUrl();

    (handleUrlFilters as Mock).mockReturnValue(false);
    await checkPageUrl();

    expect(mockTimeoutStack.remove).toHaveBeenCalledWith(999);
    expect(setIsSurveyRunning).not.toHaveBeenCalled();
  });
});
