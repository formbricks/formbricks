import { type Mock, type MockInstance, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Config } from "@/lib/common/config";
import { checkSetup } from "@/lib/common/status";
import { TimeoutStack } from "@/lib/common/timeout-stack";
import { handleUrlFilters } from "@/lib/common/utils";
import { trackNoCodeAction } from "@/lib/survey/action";
import {
  addClickEventListener,
  addExitIntentListener,
  addPageUrlEventListeners,
  addScrollDepthListener,
  checkPageUrl,
  createTrackNoCodeActionWithContext,
  removeClickEventListener,
  removeExitIntentListener,
  removePageUrlEventListeners,
  removeScrollDepthListener,
} from "@/lib/survey/no-code-action";
import { setIsSurveyRunning } from "@/lib/survey/widget";
import { type TActionClassNoCodeConfig } from "@/types/survey";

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

describe("createTrackNoCodeActionWithContext", () => {
  test("should log error if trackNoCodeAction fails", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error");
    vi.mocked(trackNoCodeAction).mockResolvedValue({
      ok: false,
      error: {
        code: "network_error",
        message: "Network error",
        status: 500,
        url: new URL("https://example.com"),
        responseMessage: "Network error",
      },
    });

    const trackNoCodeActionWithContext = createTrackNoCodeActionWithContext("pageView");

    expect(trackNoCodeActionWithContext).toBeDefined();
    await trackNoCodeActionWithContext("noCodeAction");

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      `🧱 Formbricks - Error in no-code pageView action 'noCodeAction': Network error`,
      {
        code: "network_error",
        message: "Network error",
        status: 500,
        url: new URL("https://example.com"),
        responseMessage: "Network error",
      }
    );
  });
});

describe("no-code-event-listeners file", () => {
  let getInstanceConfigMock: MockInstance<() => Config>;
  let getInstanceTimeoutStackMock: MockInstance<() => TimeoutStack>;

  beforeEach(() => {
    vi.clearAllMocks();
    getInstanceConfigMock = vi.spyOn(Config, "getInstance");
    getInstanceTimeoutStackMock = vi.spyOn(TimeoutStack, "getInstance");
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  test("checkPageUrl calls handleUrlFilters & trackNoCodeAction for matching actionClasses", async () => {
    (handleUrlFilters as Mock).mockReturnValue(true);
    (trackNoCodeAction as Mock).mockResolvedValue({ ok: true });
    (checkSetup as Mock).mockReturnValue({ ok: true });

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
                  urlFilters: [{ value: "/some-path", rule: "contains" }],
                },
              },
            ],
          },
        },
      }),
      update: vi.fn(),
    };

    getInstanceConfigMock.mockReturnValue(mockConfigValue as unknown as Config);

    await checkPageUrl();

    expect(handleUrlFilters).toHaveBeenCalledWith([{ value: "/some-path", rule: "contains" }], "or");
    expect(trackNoCodeAction).toHaveBeenCalledWith("pageViewAction");
  });

  test("checkPageUrl removes scheduled timeouts & calls setIsSurveyRunning(false) if invalid url", async () => {
    (handleUrlFilters as Mock).mockReturnValue(false);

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
      getTimeouts: vi.fn().mockReturnValue([{ event: "pageViewAction", timeoutId: 123, fired: false }]),
      remove: vi.fn(),
      add: vi.fn(),
    };

    getInstanceTimeoutStackMock.mockReturnValue(mockTimeoutStack as unknown as TimeoutStack);

    await checkPageUrl();

    expect(trackNoCodeAction).not.toHaveBeenCalled();
    expect(mockTimeoutStack.remove).toHaveBeenCalledWith(123);
    expect(setIsSurveyRunning).toHaveBeenCalledWith(false);
  });

  test("checkPageUrl drops a fired timeout on an invalid url but leaves isSurveyRunning alone", async () => {
    // The entry's survey is already on screen. Releasing the guard here is what let a second survey
    // render on top of the first (ENG-2849).
    (handleUrlFilters as Mock).mockReturnValue(false);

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
      getTimeouts: vi.fn().mockReturnValue([{ event: "pageViewAction", timeoutId: 123, fired: true }]),
      remove: vi.fn(),
      add: vi.fn(),
    };

    getInstanceTimeoutStackMock.mockReturnValue(mockTimeoutStack as unknown as TimeoutStack);

    await checkPageUrl();

    // Still pruned — a spent entry is garbage either way — but the guard stays held.
    expect(mockTimeoutStack.remove).toHaveBeenCalledWith(123);
    expect(setIsSurveyRunning).not.toHaveBeenCalled();
  });

  test("addPageUrlEventListeners adds event listeners to window, patches history if not patched", () => {
    // Spy on window.addEventListener
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
    });

    vi.stubGlobal("history", {
      pushState: vi.fn(),
      replaceState: vi.fn(),
    });

    // By default isHistoryPatched is false, so let's confirm we patch now
    addPageUrlEventListeners();

    // Should add the events: hashchange, popstate, pushstate, replacestate, load
    const events = ["hashchange", "popstate", "pushstate", "replacestate", "load"];
    events.forEach((ev) => {
      expect(window.addEventListener).toHaveBeenCalledWith(ev, expect.any(Function));
    });

    // Clean up
    (window.addEventListener as Mock).mockRestore();
  });

  test("removePageUrlEventListeners removes them from window", () => {
    vi.stubGlobal("window", {
      removeEventListener: vi.fn(),
    });

    removePageUrlEventListeners();
    const events = ["hashchange", "popstate", "pushstate", "replacestate", "load"];
    events.forEach((ev) => {
      expect(window.removeEventListener).toHaveBeenCalledWith(ev, expect.any(Function));
    });

    (window.removeEventListener as Mock).mockRestore();
  });

  test("addClickEventListener registers click on document", () => {
    vi.stubGlobal("document", {
      addEventListener: vi.fn(),
    });

    addClickEventListener();

    expect(document.addEventListener as Mock).toHaveBeenCalledWith("click", expect.any(Function));
    (document.addEventListener as Mock).mockRestore();
  });

  test("removeClickEventListener removes click from document", () => {
    vi.stubGlobal("document", {
      removeEventListener: vi.fn(),
    });

    removeClickEventListener();
    expect(document.removeEventListener as Mock).toHaveBeenCalledWith("click", expect.any(Function));
    (document.removeEventListener as Mock).mockRestore();
  });

  test("addExitIntentListener adds mouseleave to body", () => {
    // JSDOM doesn't always have body != null, so let's ensure there's one
    vi.stubGlobal("document", {
      querySelector: vi.fn().mockReturnValue({
        addEventListener: vi.fn(),
      }),
      body: {
        innerHTML: `<body><div>Test</div></body>`,
      },
    });

    const addListenerSpy = vi.spyOn(document.querySelector("body") as HTMLElement, "addEventListener");

    addExitIntentListener();
    expect(addListenerSpy).toHaveBeenCalledWith("mouseleave", expect.any(Function));

    addListenerSpy.mockRestore();
  });

  test("removeExitIntentListener removes mouseleave from document", () => {
    // const removeListenerSpy = vi.spyOn(document, "removeEventListener");
    vi.stubGlobal("document", {
      removeEventListener: vi.fn(),
    });

    removeExitIntentListener();
    expect(document.removeEventListener as Mock).toHaveBeenCalledWith("mouseleave", expect.any(Function));

    (document.removeEventListener as Mock).mockRestore();
  });

  test("addScrollDepthListener adds scroll event if doc readyState=complete", () => {
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
    });

    Object.defineProperty(document, "readyState", {
      value: "complete",
      configurable: true,
    });

    addScrollDepthListener();
    expect(window.addEventListener as Mock).toHaveBeenCalledWith("scroll", expect.any(Function), {
      passive: true,
    });

    (window.addEventListener as Mock).mockRestore();
  });

  test("removeScrollDepthListener removes scroll event from window", () => {
    vi.stubGlobal("window", {
      removeEventListener: vi.fn(),
    });

    removeScrollDepthListener();
    expect(window.removeEventListener as Mock).toHaveBeenCalledWith("scroll", expect.any(Function));

    (window.removeEventListener as Mock).mockRestore();
  });

  // Test cases for Click Event Handlers
  describe("Click Event Handlers", () => {
    beforeEach(() => {
      vi.stubGlobal("document", {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      });
    });

    test("addClickEventListener does not add listener if window is undefined", () => {
      vi.stubGlobal("window", undefined);
      addClickEventListener();
      expect(document.addEventListener).not.toHaveBeenCalled();
    });

    test("addClickEventListener does not re-add listener if already added", () => {
      vi.stubGlobal("window", {}); // Ensure window is defined
      addClickEventListener(); // First call
      expect(document.addEventListener).toHaveBeenCalledTimes(1);
      addClickEventListener(); // Second call
      expect(document.addEventListener).toHaveBeenCalledTimes(1);
    });
  });

  // Test cases for Exit Intent Handlers
  describe("Exit Intent Handlers", () => {
    let querySelectorMock: MockInstance;
    let addEventListenerMock: Mock;
    let removeEventListenerMock: Mock;

    beforeEach(() => {
      addEventListenerMock = vi.fn();
      removeEventListenerMock = vi.fn();

      querySelectorMock = vi.fn().mockReturnValue({
        addEventListener: addEventListenerMock,
        removeEventListener: removeEventListenerMock,
      });

      vi.stubGlobal("document", {
        querySelector: querySelectorMock,
        removeEventListener: removeEventListenerMock, // For direct document.removeEventListener calls
      });
      (handleUrlFilters as Mock).mockReset(); // Reset mock for each test
    });

    test("addExitIntentListener does not add if document is undefined", () => {
      vi.stubGlobal("document", undefined);
      expect(() => {
        addExitIntentListener();
      }).not.toThrow();
      expect(querySelectorMock).not.toHaveBeenCalled();
      expect(addEventListenerMock).not.toHaveBeenCalled();
    });

    test("addExitIntentListener does not add if body is not found", () => {
      querySelectorMock.mockReturnValue(null); // body not found
      addExitIntentListener();
      expect(addEventListenerMock).not.toHaveBeenCalled();
    });

    test("checkExitIntent does not trigger if clientY > 0", () => {
      const mockAction = {
        name: "exitAction",
        type: "noCode",
        noCodeConfig: { type: "exitIntent", urlFilters: [] },
      };
      const mockConfigValue = {
        get: vi.fn().mockReturnValue({
          workspace: { data: { actionClasses: [mockAction] } },
        }),
      };
      getInstanceConfigMock.mockReturnValue(mockConfigValue as unknown as Config);
      (handleUrlFilters as Mock).mockReturnValue(true);

      addExitIntentListener();

      expect(handleUrlFilters).not.toHaveBeenCalled();
      expect(trackNoCodeAction).not.toHaveBeenCalled();
    });
  });

  // Test cases for Scroll Depth Handlers
  describe("Scroll Depth Handlers", () => {
    let addEventListenerSpy: MockInstance;
    let removeEventListenerSpy: MockInstance;

    beforeEach(() => {
      addEventListenerSpy = vi.fn();
      removeEventListenerSpy = vi.fn();
      vi.stubGlobal("window", {
        addEventListener: addEventListenerSpy,
        removeEventListener: removeEventListenerSpy,
        scrollY: 0,
        innerHeight: 500,
        // The listener checks once per animation frame; run the frame straight away.
        requestAnimationFrame: (callback: FrameRequestCallback) => {
          callback(0);
          return 0;
        },
      });
      vi.stubGlobal("document", {
        readyState: "complete",
        documentElement: {
          scrollHeight: 2000, // bodyHeight > windowSize
        },
      });
      (handleUrlFilters as Mock).mockReset();
      (trackNoCodeAction as Mock).mockReset();
      // Reset internal state variables (scrollDepthListenerAdded, scrollDepthTriggered)
      // This is tricky without exporting them. We can call removeScrollDepthListener
      // to reset scrollDepthListenerAdded. scrollDepthTriggered is reset if scrollY is 0.
      removeScrollDepthListener(); // Resets scrollDepthListenerAdded
      window.scrollY = 0; // Resets scrollDepthTriggered assumption in checkScrollDepth
    });

    afterEach(() => {
      vi.stubGlobal("document", undefined);
    });

    test("addScrollDepthListener does not add if window is undefined", () => {
      vi.stubGlobal("window", undefined);
      expect(() => {
        addScrollDepthListener();
      }).not.toThrow();
    });

    test("addScrollDepthListener does not re-add listener if already added", () => {
      addScrollDepthListener(); // First call
      expect(window.addEventListener).toHaveBeenCalledWith("scroll", expect.any(Function), { passive: true });
      expect(window.addEventListener).toHaveBeenCalledTimes(1);

      addScrollDepthListener(); // Second call
      expect(window.addEventListener).toHaveBeenCalledTimes(1);
    });

    test("checkScrollDepth does nothing if no fiftyPercentScroll actions", async () => {
      const mockConfigValue = {
        get: vi.fn().mockReturnValue({
          workspace: { data: { actionClasses: [] } },
        }),
      };
      getInstanceConfigMock.mockReturnValue(mockConfigValue as unknown as Config);

      window.scrollY = 1000; // Past 50%

      addScrollDepthListener();
      const scrollCallback = addEventListenerSpy.mock.calls[0][1] as () => void;
      scrollCallback();
      // Let the queued scroll action settle before asserting on it.
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(handleUrlFilters).not.toHaveBeenCalled();
      expect(trackNoCodeAction).not.toHaveBeenCalled();
    });

    test("checkScrollDepth does not trigger if scroll < 50%", async () => {
      const mockAction = {
        name: "scrollAction",
        type: "noCode",
        noCodeConfig: { type: "fiftyPercentScroll", urlFilters: [] },
      };
      const mockConfigValue = {
        get: vi.fn().mockReturnValue({
          workspace: { data: { actionClasses: [mockAction] } },
        }),
      };
      getInstanceConfigMock.mockReturnValue(mockConfigValue as unknown as Config);
      (handleUrlFilters as Mock).mockReturnValue(true);

      window.scrollY = 200; // scrollPosition / (bodyHeight - windowSize) = 200 / (2000 - 500) = 200 / 1500 < 0.5

      addScrollDepthListener();
      const scrollCallback = addEventListenerSpy.mock.calls[0][1] as () => void;
      scrollCallback();
      // Let the queued scroll action settle before asserting on it.
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(trackNoCodeAction).not.toHaveBeenCalled();
    });

    test("checkScrollDepth filters by URL", async () => {
      (handleUrlFilters as Mock).mockImplementation(
        (urlFilters: TActionClassNoCodeConfig["urlFilters"], _connector?: "or" | "and") =>
          urlFilters[0]?.value === "valid-scroll"
      );
      (trackNoCodeAction as Mock).mockResolvedValue({ ok: true });
      vi.mocked(checkSetup).mockReturnValue({ ok: true, data: undefined });

      const mockActionValid = {
        name: "scrollValid",
        type: "noCode",
        noCodeConfig: { type: "fiftyPercentScroll", urlFilters: [{ value: "valid-scroll" }] },
      };
      const mockActionInvalid = {
        name: "scrollInvalid",
        type: "noCode",
        noCodeConfig: { type: "fiftyPercentScroll", urlFilters: [{ value: "invalid-scroll" }] },
      };
      const mockConfigValue = {
        get: vi.fn().mockReturnValue({
          workspace: { data: { actionClasses: [mockActionValid, mockActionInvalid] } },
        }),
      };
      getInstanceConfigMock.mockReturnValue(mockConfigValue as unknown as Config);
      window.scrollY = 1000; // Past 50%

      addScrollDepthListener();
      const scrollCallback = addEventListenerSpy.mock.calls[0][1] as () => void;
      scrollCallback();
      // Wait for the queued valid action, so nothing is still queued when the next test starts.
      await vi.waitFor(() => {
        expect(trackNoCodeAction).toHaveBeenCalledWith("scrollValid");
      });

      expect(trackNoCodeAction).not.toHaveBeenCalledWith("scrollInvalid");
    });
  });
});
