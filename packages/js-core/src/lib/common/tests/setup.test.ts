import { type Mock, type MockInstance, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Config } from "@/lib/common/config";
import { startDebugSession } from "@/lib/common/debug";
import { Logger } from "@/lib/common/logger";
import { setup } from "@/lib/common/setup";
import { setIsSetup } from "@/lib/common/status";
import { filterSurveys, getIsDebug, isNowExpired } from "@/lib/common/utils";
import type * as Utils from "@/lib/common/utils";
import { prefetchSurveysScriptIfEligible, setSurveysScriptPrefetchAllowed } from "@/lib/survey/prefetch";
import { addLiveRegionContainer } from "@/lib/survey/widget";
import { DEFAULT_USER_STATE_NO_USER_ID } from "@/lib/user/state";
import { startVisitTracking } from "@/lib/visit/visit-tracking";
import { fetchWorkspaceState } from "@/lib/workspace/state";
import type { TConfig } from "@/types/config";

// 2) Mock Config
vi.mock("@/lib/common/config", () => ({
  JS_LOCAL_STORAGE_KEY: "formbricks-js",
  Config: {
    getInstance: vi.fn(() => ({
      get: vi.fn(),
      update: vi.fn(),
      resetConfig: vi.fn(),
    })),
  },
}));

// 3) Mock logger
vi.mock("@/lib/common/logger", () => ({
  Logger: {
    getInstance: vi.fn(() => ({
      debug: vi.fn(),
      error: vi.fn(),
      configure: vi.fn(),
    })),
  },
}));

// 4) Mock event-listeners
vi.mock("@/lib/common/event-listeners", () => ({
  addEventListeners: vi.fn(),
  addCleanupEventListeners: vi.fn(),
  removeAllEventListeners: vi.fn(),
}));

// The visit store and the debug panel have their own tests; here they only need to stay out of the way.
vi.mock("@/lib/visit/visit-tracking", () => ({
  startVisitTracking: vi.fn(),
}));

vi.mock("@/lib/common/debug", () => ({
  startDebugSession: vi.fn(),
}));

// 5) Mock fetchWorkspaceState
vi.mock("@/lib/workspace/state", () => ({
  fetchWorkspaceState: vi.fn(),
}));

// 6) Mock filterSurveys
vi.mock("@/lib/common/utils", async (importOriginal) => {
  const originalModule = await importOriginal<typeof Utils>();
  return {
    ...originalModule,
    filterSurveys: vi.fn(),
    isNowExpired: vi.fn(),
    getIsDebug: vi.fn(),
  };
});

// 7) Mock user/update
vi.mock("@/lib/user/update", () => ({
  sendUpdatesToBackend: vi.fn(),
}));

// 8) Mock checkPageUrl
vi.mock("@/lib/survey/no-code-action", () => ({
  checkPageUrl: vi.fn(),
  resetPageUrlCheck: vi.fn(),
}));

// Creatives draw into the page; here only when setup asks for it matters.
vi.mock("@/lib/creatives/creatives", () => ({
  showCachedCreatives: vi.fn(),
  removeCreatives: vi.fn(),
}));

// 9) Mock survey widget
vi.mock("@/lib/survey/widget", () => ({
  closeSurvey: vi.fn(),
  addLiveRegionContainer: vi.fn(),
}));

vi.mock("@/lib/survey/prefetch", () => ({
  prefetchSurveysScriptIfEligible: vi.fn(),
  setSurveysScriptPrefetchAllowed: vi.fn(),
}));

describe("setup.ts", () => {
  let getInstanceConfigMock: MockInstance<() => Config>;
  let getInstanceLoggerMock: MockInstance<() => Logger>;

  const mockLogger = {
    debug: vi.fn(),
    error: vi.fn(),
    configure: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // By default, set isSetup to false so we can test setup logic from scratch
    setIsSetup(false);

    getInstanceConfigMock = vi.spyOn(Config, "getInstance");
    getInstanceLoggerMock = vi.spyOn(Logger, "getInstance").mockReturnValue(mockLogger as unknown as Logger);
    (getIsDebug as unknown as Mock).mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("setup()", () => {
    test("returns ok if already setup", async () => {
      getInstanceLoggerMock.mockReturnValue(mockLogger as unknown as Logger);
      setIsSetup(true);
      const result = await setup({ workspaceId: "ws_id", appUrl: "https://my.url" });
      expect(result.ok).toBe(true);
      expect(mockLogger.debug).toHaveBeenCalledWith("Already set up, skipping setup.");
    });

    test("the already-setup early return does NOT re-emit formbricks_setup_successful", async () => {
      // The event's exactly-once guarantee is structural: the emit sits at the tail every fresh
      // setup converges on, and this branch returns before reaching it. A re-fire would re-trigger
      // every GTM tag listening for readiness.
      delete (window as { dataLayer?: unknown }).dataLayer;
      getInstanceLoggerMock.mockReturnValue(mockLogger as unknown as Logger);
      setIsSetup(true);

      const result = await setup({ workspaceId: "ws_id", appUrl: "https://my.url" });

      expect(result.ok).toBe(true);
      expect(window.dataLayer).toBeUndefined();
    });

    test("a failed setup (missing field) does not emit formbricks_setup_successful", async () => {
      delete (window as { dataLayer?: unknown }).dataLayer;
      const result = await setup({ appUrl: "https://my.url" });

      expect(result.ok).toBe(false);
      expect(window.dataLayer).toBeUndefined();
    });

    test("fails if no environmentId or workspaceId is provided", async () => {
      const result = await setup({ appUrl: "https://my.url" });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_field", field: "workspaceId" } });
    });

    test("fails if empty environmentId is provided without workspaceId", async () => {
      const result = await setup({ environmentId: "", appUrl: "https://my.url" });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_field" } });
    });

    test("fails if no appUrl is provided", async () => {
      const result = await setup({ workspaceId: "ws_123", appUrl: "" });
      expect(result).toMatchObject({ ok: false, error: { code: "missing_field" } });
    });

    test("succeeds with workspaceId instead of environmentId", async () => {
      delete (window as { dataLayer?: unknown }).dataLayer;
      const mockConfig = {
        get: vi.fn().mockReturnValue(undefined),
        resetConfig: vi.fn(),
        update: vi.fn(),
      };

      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: true,
        data: {
          data: {
            surveys: [],
            expiresAt: new Date(Date.now() + 60000),
          },
        },
      });

      (filterSurveys as unknown as Mock).mockReturnValueOnce([]);

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://my.url" });
      expect(result.ok).toBe(true);
      expect(addLiveRegionContainer).toHaveBeenCalledOnce();
      expect(fetchWorkspaceState).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: "ws_123",
        })
      );
      expect(mockConfig.update).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: "ws_123",
        })
      );
      // ENG-1846: the readiness signal fires exactly once, at the tail every fresh setup converges
      // on, carrying the resolved workspace id.
      expect(window.dataLayer).toEqual([
        {
          event: "formbricks_setup_successful",
          formbricks: {
            workspaceId: "ws_123",
            surveyId: null,
            responseId: null,
            finished: null,
            action: null,
          },
        },
      ]);
    });

    test.each([
      { label: "omitted", options: {}, allowed: true },
      { label: "enabled", options: { prefetch: true }, allowed: true },
      { label: "disabled", options: { prefetch: false }, allowed: false },
    ])("prefetch is $label on fresh and cached setup", async ({ options, allowed }) => {
      const cachedConfig: TConfig = {
        workspaceId: "ws_123",
        appUrl: "https://my.url",
        filteredSurveys: [],
        workspace: {
          data: {
            surveys: [],
            actionClasses: [],
            settings: {
              recontactDays: 0,
              clickOutsideClose: true,
              overlay: "none",
              placement: "bottomRight",
              inAppSurveyBranding: false,
              styling: { allowStyleOverwrite: false },
            },
          },
          expiresAt: new Date(Date.now() + 60_000),
        },
        user: DEFAULT_USER_STATE_NO_USER_ID,
        status: { value: "success", expiresAt: null },
      };
      const mockConfig = { get: vi.fn(), resetConfig: vi.fn(), update: vi.fn() };
      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);
      vi.mocked(fetchWorkspaceState).mockResolvedValue({ ok: true, data: cachedConfig.workspace });
      vi.mocked(filterSurveys).mockReturnValue([]);
      vi.mocked(isNowExpired).mockReturnValue(false);

      for (const existing of [undefined, cachedConfig]) {
        setIsSetup(false);
        vi.mocked(setSurveysScriptPrefetchAllowed).mockClear();
        vi.mocked(prefetchSurveysScriptIfEligible).mockClear();
        mockConfig.get.mockReturnValue(existing);

        const result = await setup({ workspaceId: "ws_123", appUrl: "https://my.url", ...options });

        expect(result.ok).toBe(true);
        // ENG-3776: setup records the host's option, then prefetches only if a survey can show.
        expect(setSurveysScriptPrefetchAllowed).toHaveBeenCalledExactlyOnceWith(allowed);
        expect(prefetchSurveysScriptIfEligible).toHaveBeenCalledOnce();
      }
    });

    test("prefers workspaceId over environmentId when both provided", async () => {
      const mockConfig = {
        get: vi.fn().mockReturnValue(undefined),
        resetConfig: vi.fn(),
        update: vi.fn(),
      };

      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: true,
        data: {
          data: {
            surveys: [],
            expiresAt: new Date(Date.now() + 60000),
          },
        },
      });

      (filterSurveys as unknown as Mock).mockReturnValueOnce([]);

      const result = await setup({
        workspaceId: "ws_123",
        environmentId: "env_456",
        appUrl: "https://my.url",
      });
      expect(result.ok).toBe(true);
      expect(fetchWorkspaceState).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: "ws_123",
        })
      );
    });

    test("logs deprecation warning when only environmentId is used", async () => {
      const mockConfig = {
        get: vi.fn().mockReturnValue({
          workspaceId: "env_123",
          appUrl: "https://my.url",
          workspace: { expiresAt: new Date(Date.now() - 5000), data: { actionClasses: [] } },
          user: { data: {}, expiresAt: null },
          status: { value: "success", expiresAt: null },
        }),
        update: vi.fn(),
      };

      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

      await setup({ environmentId: "env_123", appUrl: "https://my.url" });
      expect(mockLogger.debug).toHaveBeenCalledWith(
        "environmentId is deprecated and will be removed in a future version. Please use workspaceId instead."
      );
    });

    test("skips setup if existing config is in error state and not expired (debug mode)", async () => {
      (getIsDebug as unknown as Mock).mockReturnValue(true);
      const mockConfig = {
        get: vi.fn().mockReturnValue({
          workspaceId: "env_123",
          appUrl: "https://my.url",
          workspace: {},
          user: { data: {}, expiresAt: null },
          status: { value: "error", expiresAt: new Date(Date.now() + 10000) },
        }),
        resetConfig: vi.fn(),
      };

      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

      (isNowExpired as unknown as Mock).mockReturnValue(false); // Not expired

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://my.url" });
      expect(result.ok).toBe(true);
      expect(mockLogger.debug).toHaveBeenCalledWith(
        "Formbricks is in error state, but debug mode is active. Resetting config and continuing."
      );
    });

    test("counts the page before the workspace state arrives", async () => {
      const mockConfig = { get: vi.fn().mockReturnValue(undefined), resetConfig: vi.fn(), update: vi.fn() };
      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);
      // The fetch never settles: a visitor who leaves while it is in flight still saw this page.
      (fetchWorkspaceState as unknown as Mock).mockReturnValueOnce(new Promise(() => undefined));

      void setup({ workspaceId: "ws_123", appUrl: "https://my.url" });
      await Promise.resolve();

      expect(fetchWorkspaceState).toHaveBeenCalled();
      expect(startVisitTracking).toHaveBeenCalledOnce();
    });

    test("loads the debug panel only once appUrl is known", async () => {
      (getIsDebug as unknown as Mock).mockReturnValue(true);
      const mockConfig = { get: vi.fn().mockReturnValue(undefined), resetConfig: vi.fn(), update: vi.fn() };
      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

      // The panel script comes from appUrl: injected without one, it would point at the host page
      // and block the later, valid setup() from loading the real one.
      const result = await setup({ workspaceId: "ws_123", appUrl: "" });

      expect(result.ok).toBe(false);
      expect(startVisitTracking).toHaveBeenCalledOnce();
      expect(startDebugSession).not.toHaveBeenCalled();

      (fetchWorkspaceState as unknown as Mock).mockReturnValueOnce(new Promise(() => undefined));
      void setup({ workspaceId: "ws_123", appUrl: "https://my.url" });
      await Promise.resolve();

      expect(startDebugSession).toHaveBeenCalledWith("https://my.url");
    });

    test("counts the page while Formbricks is in an error state", async () => {
      (getIsDebug as unknown as Mock).mockReturnValue(false);
      const mockConfig = {
        get: vi.fn().mockReturnValue({
          workspaceId: "ws_123",
          appUrl: "https://my.url",
          workspace: {},
          user: { data: {}, expiresAt: null },
          status: { value: "error", expiresAt: new Date(Date.now() + 10000) },
        }),
        resetConfig: vi.fn(),
      };
      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);
      (isNowExpired as unknown as Mock).mockReturnValue(false);

      await setup({ workspaceId: "ws_123", appUrl: "https://my.url" });

      expect(fetchWorkspaceState).not.toHaveBeenCalled();
      expect(startVisitTracking).toHaveBeenCalledOnce();
    });

    test("skips initialization if error state is active (not expired)", async () => {
      (getIsDebug as unknown as Mock).mockReturnValue(false);
      const mockConfig = {
        get: vi.fn().mockReturnValue({
          workspaceId: "ws_123",
          appUrl: "https://my.url",
          workspace: {},
          user: { data: {}, expiresAt: null },
          status: { value: "error", expiresAt: new Date(Date.now() + 10000) },
        }),
        resetConfig: vi.fn(),
      };

      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);
      (isNowExpired as unknown as Mock).mockReturnValue(false); // Time is NOT up

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://my.url" });

      expect(result.ok).toBe(true);
      // Should NOT fetch workspace or user state
      expect(fetchWorkspaceState).not.toHaveBeenCalled();
      expect(mockConfig.resetConfig).not.toHaveBeenCalled();
    });
  });
});
