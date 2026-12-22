import { type Mock, type MockInstance, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import type * as CommonUtils from "@/lib/common/utils";
import { filterSurveys } from "@/lib/common/utils";
import { mockSurvey } from "@/lib/survey/tests/__mocks__/widget.mock";
import * as widget from "@/lib/survey/widget";
import { type TWorkspaceStateSurvey } from "@/types/config";
import {
  RENDERER_HASH,
  createMockFormbricksSurveys,
  getFormbricksSurveys,
  mockLogger,
  mockUpdateQueue,
} from "./__mocks__/widget-setup";

vi.mock("@/lib/common/config", () => ({
  Config: {
    getInstance: vi.fn(() => ({
      get: vi.fn(),
      update: vi.fn(),
    })),
  },
  CONTAINER_ID: "formbricks-container",
  RN_ASYNC_STORAGE_KEY: "formbricks-react-native",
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
      add: vi.fn(),
      markFired: vi.fn(),
    })),
  },
}));

vi.mock("@/lib/common/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof CommonUtils>();
  return {
    ...actual,
    filterSurveys: vi.fn(),
    getBrowserLanguageCodes: vi.fn(() => []),
    getPageFont: vi.fn(() => false),
    getStyling: vi.fn(),
    shouldDisplayBasedOnPercentage: vi.fn(),
    wrapThrowsAsync: vi.fn(),
  };
});

vi.mock("@/lib/user/update-queue", () => ({
  UpdateQueue: {
    getInstance: vi.fn(() => mockUpdateQueue),
  },
}));

describe("widget-file", () => {
  let getInstanceConfigMock: MockInstance<() => Config>;

  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = "";
    delete window.formbricksSurveys;

    getInstanceConfigMock = vi.spyOn(Config, "getInstance");
    vi.spyOn(Logger, "getInstance").mockReturnValue(mockLogger as unknown as Logger);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("renderWidget skips survey when identification fails and survey has segment filters", async () => {
    mockUpdateQueue.hasPendingWork.mockReturnValue(true);
    mockUpdateQueue.waitForPendingWork.mockResolvedValue(false);

    widget.setIsSurveyRunning(false);

    window.formbricksSurveys = createMockFormbricksSurveys();

    await widget.renderWidget({
      ...mockSurvey,
      delay: 0,
      segment: { id: "seg_1", filters: [{ type: "attribute", value: "plan" }] },
    } as unknown as TWorkspaceStateSurvey);

    expect(mockUpdateQueue.waitForPendingWork).toHaveBeenCalled();
    expect(mockLogger.debug).toHaveBeenCalledWith(
      "User identification failed. Skipping survey with segment filters."
    );
    expect(getFormbricksSurveys().renderSurvey).not.toHaveBeenCalled();
  });

  describe("loadFormbricksSurveysExternally and waitForSurveysGlobal", () => {
    const scriptLoadMockConfig = {
      get: vi.fn().mockReturnValue({
        appUrl: "https://fake.app",
        workspaceId: "env_123",
        workspace: {
          data: {
            settings: {
              clickOutsideClose: true,
              overlay: "none",
              placement: "bottomRight",
              inAppSurveyBranding: true,
            },
          },
        },
        user: {
          data: {
            userId: "user_abc",
            contactId: "contact_abc",
            displays: [],
            responses: [],
            lastDisplayAt: null,
            language: "en",
          },
        },
      }),
      update: vi.fn(),
    };

    // Helper to get the script element passed to document.head.appendChild
    const getAppendedScript = (): Record<string, unknown> => {
      const appendChildMock = vi.mocked(document.head.appendChild);
      for (const call of appendChildMock.mock.calls) {
        const el = call[0] as unknown as Record<string, unknown>;
        if (typeof el.src === "string" && el.src.includes("surveys.umd.cjs")) {
          return el;
        }
      }
      throw new Error("No script element for surveys.umd.cjs was appended to document.head");
    };

    beforeEach(() => {
      // Reset mock return values that may have been overridden by previous tests
      mockUpdateQueue.hasPendingWork.mockReturnValue(false);
      mockUpdateQueue.waitForPendingWork.mockResolvedValue(true);
    });

    // Test onerror first so surveysLoadPromise is reset to null for subsequent tests
    test("rejects when script fails to load (onerror) and allows retry", async () => {
      getInstanceConfigMock.mockReturnValue(scriptLoadMockConfig as unknown as Config);
      widget.setIsSurveyRunning(false);

      const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const renderPromise = widget.renderWidget({
        ...mockSurvey,
        delay: 0,
      });

      const scriptEl = getAppendedScript();

      expect(scriptEl.src).toBe(`https://fake.app/js/surveys.umd.cjs?v=${RENDERER_HASH}`);
      expect(scriptEl.async).toBe(true);

      // Simulate network error
      (scriptEl.onerror as (error: unknown) => void)("Network error");

      // renderWidget catches the error internally — it resolves, not rejects
      await renderPromise;
      expect(consoleSpy).toHaveBeenCalledWith("Failed to load Formbricks Surveys library:", "Network error");

      consoleSpy.mockRestore();
    });

    test("loads under a new URL after a failed load, so a cut-off copy in any cache is missed", async () => {
      getInstanceConfigMock.mockReturnValue(scriptLoadMockConfig as unknown as Config);
      widget.setIsSurveyRunning(false);
      const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const appendChildMock = vi.mocked(document.head.appendChild);

      const failingRender = widget.renderWidget({ ...mockSurvey, delay: 0 });
      (getAppendedScript().onerror as (error: unknown) => void)("Network error");
      await failingRender;

      appendChildMock.mockClear();
      widget.setIsSurveyRunning(false);
      const retryRender = widget.renderWidget({ ...mockSurvey, delay: 0 });
      const retryScript = getAppendedScript();
      // Settle the load before asserting, so a failed assertion leaves no pending load for later tests.
      (retryScript.onerror as (error: unknown) => void)("Network error");
      await retryRender;
      consoleSpy.mockRestore();

      // The same release version, plus a query neither the browser nor a CDN has stored (ENG-7387).
      expect(retryScript.src).toMatch(
        new RegExp(String.raw`^https://fake\.app/js/surveys\.umd\.cjs\?v=${RENDERER_HASH}&retry=\d+$`)
      );
    });

    test.each([
      ["missing", undefined],
      ["empty", {}],
    ])("fails when the loaded script leaves the renderer %s", async (_label, renderer) => {
      getInstanceConfigMock.mockReturnValue(scriptLoadMockConfig as unknown as Config);
      widget.setIsSurveyRunning(false);

      const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.useFakeTimers();

      const renderPromise = widget.renderWidget({
        ...mockSurvey,
        delay: 0,
      });

      const scriptEl = getAppendedScript();

      Object.assign(window, { formbricksSurveys: renderer });
      (scriptEl.onload as () => void)();

      // Advance past the 10s timeout (polls every 200ms)
      await vi.advanceTimersByTimeAsync(10001);

      await renderPromise;

      vi.useRealTimers();
      expect(consoleSpy).toHaveBeenCalledWith(
        "Failed to load Formbricks Surveys library:",
        expect.any(Error)
      );
      consoleSpy.mockRestore();
    });

    test("retries after a partial load and applies the stored nonce when the renderer is ready", async () => {
      getInstanceConfigMock.mockReturnValue(scriptLoadMockConfig as unknown as Config);
      widget.setIsSurveyRunning(false);

      // Set nonce before surveys load to test nonce application
      window.__formbricksNonce = "test-nonce-123";

      vi.useFakeTimers();

      Object.assign(window, { formbricksSurveys: {} });
      const renderPromise = widget.renderWidget({
        ...mockSurvey,
        delay: 0,
      });

      const scriptEl = getAppendedScript();

      // Simulate script loaded
      (scriptEl.onload as () => void)();

      // Set the global after script "loads" — simulates browser finishing execution
      window.formbricksSurveys = createMockFormbricksSurveys();

      // Advance one polling interval for waitForSurveysGlobal to find it
      await vi.advanceTimersByTimeAsync(200);

      await renderPromise;

      // Run remaining timers for survey.delay setTimeout
      vi.runAllTimers();

      expect(getFormbricksSurveys().setNonce).toHaveBeenCalledWith("test-nonce-123");
      expect(getFormbricksSurveys().renderSurvey).toHaveBeenCalledWith(
        expect.objectContaining({
          appUrl: "https://fake.app",
          workspaceId: "env_123",
          contactId: "contact_abc",
        })
      );

      vi.useRealTimers();
      delete window.__formbricksNonce;
    });

    test("deduplicates concurrent calls (returns cached promise)", async () => {
      getInstanceConfigMock.mockReturnValue(scriptLoadMockConfig as unknown as Config);
      widget.setIsSurveyRunning(false);

      // After the previous successful test, surveysLoadPromise holds a resolved promise.
      // Calling renderWidget again (without formbricksSurveys on window, but with cached promise)
      // should reuse the cached promise rather than creating a new script element.
      delete window.formbricksSurveys;

      const appendChildSpy = vi.spyOn(document.head, "appendChild");

      window.formbricksSurveys = createMockFormbricksSurveys();

      vi.useFakeTimers();

      await widget.renderWidget({
        ...mockSurvey,
        delay: 0,
      });

      vi.advanceTimersByTime(0);

      // No new script element should have been appended (dedup via early return or cached promise)
      const scriptAppendCalls = appendChildSpy.mock.calls.filter((call: unknown[]) => {
        const el = call[0] as Record<string, unknown> | undefined;
        return typeof el?.src === "string" && el.src.includes("surveys.umd.cjs");
      });
      expect(scriptAppendCalls).toHaveLength(0);

      expect(getFormbricksSurveys().renderSurvey).toHaveBeenCalled();

      vi.useRealTimers();
    });
  });

  test("renderWidget proceeds when identification fails but survey has no segment filters", async () => {
    mockUpdateQueue.hasPendingWork.mockReturnValue(true);
    mockUpdateQueue.waitForPendingWork.mockResolvedValue(false);

    const mockConfigValue = {
      get: vi.fn().mockReturnValue({
        appUrl: "https://fake.app",
        workspaceId: "env_123",
        workspace: {
          data: {
            settings: {
              clickOutsideClose: true,
              overlay: "none",
              placement: "bottomRight",
              inAppSurveyBranding: true,
            },
          },
        },
        user: {
          data: {
            userId: null,
            contactId: null,
            displays: [],
            responses: [],
            lastDisplayAt: null,
            language: "en",
          },
        },
      }),
      update: vi.fn(),
    };

    getInstanceConfigMock.mockReturnValue(mockConfigValue as unknown as Config);
    widget.setIsSurveyRunning(false);

    window.formbricksSurveys = createMockFormbricksSurveys();

    vi.useFakeTimers();

    await widget.renderWidget({
      ...mockSurvey,
      delay: 0,
      segment: undefined,
    });

    expect(mockLogger.debug).toHaveBeenCalledWith(
      "User identification failed but survey has no segment filters. Proceeding."
    );

    vi.advanceTimersByTime(0);
    expect(getFormbricksSurveys().renderSurvey).toHaveBeenCalled();

    vi.useRealTimers();
  });

  describe("lifecycle events to the host page (ENG-1846)", () => {
    const renderAndGetEventCallbacks = async (): Promise<{
      onDisplayCreated: () => void;
      onResponseCreated: (responseId?: string) => void;
      onFinished: (responseId?: string) => void;
    }> => {
      const mockConfigValue = {
        get: vi.fn().mockReturnValue({
          appUrl: "https://fake.app",
          workspaceId: "env_123",
          workspace: {
            data: {
              settings: { clickOutsideClose: true, overlay: "none", placement: "bottomRight" },
            },
          },
          user: {
            data: {
              userId: null,
              contactId: "contact_abc",
              displays: [],
              responses: [],
              lastDisplayAt: null,
            },
          },
        }),
        update: vi.fn(),
      };

      getInstanceConfigMock.mockReturnValue(mockConfigValue as unknown as Config);
      (filterSurveys as Mock).mockReturnValue([]);
      widget.setIsSurveyRunning(false);
      window.formbricksSurveys = createMockFormbricksSurveys();

      vi.useFakeTimers();
      await widget.renderWidget({ ...mockSurvey, delay: 0 });
      vi.advanceTimersByTime(0);
      vi.useRealTimers();

      return (getFormbricksSurveys().renderSurvey as Mock).mock.calls[0][0] as {
        onDisplayCreated: () => void;
        onResponseCreated: (responseId?: string) => void;
        onFinished: (responseId?: string) => void;
      };
    };

    test("survey_shown on render; response_submitted with the acked responseId on create and finish", async () => {
      delete (window as { dataLayer?: unknown }).dataLayer;
      const callbacks = await renderAndGetEventCallbacks();

      callbacks.onDisplayCreated();
      callbacks.onResponseCreated("resp_123");
      callbacks.onFinished("resp_123");

      const base = { workspaceId: null, surveyId: null, responseId: null, finished: null, action: null };
      expect(window.dataLayer).toEqual([
        { event: "formbricks_survey_shown", formbricks: { ...base, surveyId: mockSurvey.id } },
        {
          event: "formbricks_response_submitted",
          formbricks: { ...base, surveyId: mockSurvey.id, responseId: "resp_123", finished: false },
        },
        {
          event: "formbricks_response_submitted",
          formbricks: { ...base, surveyId: mockSurvey.id, responseId: "resp_123", finished: true },
        },
      ]);
    });
  });
});
