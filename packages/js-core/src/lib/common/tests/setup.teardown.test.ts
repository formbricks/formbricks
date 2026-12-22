import { type Mock, type MockInstance, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Config } from "@/lib/common/config";
import { JS_LOCAL_STORAGE_KEY } from "@/lib/common/constants";
import { Logger } from "@/lib/common/logger";
import { handleErrorOnFirstSetup, setup, tearDown } from "@/lib/common/setup";
import { setIsSetup } from "@/lib/common/status";
import { filterSurveys, getIsDebug, isNowExpired } from "@/lib/common/utils";
import type * as Utils from "@/lib/common/utils";
import { removeCreatives } from "@/lib/creatives/creatives";
import { resetPageUrlCheck } from "@/lib/survey/no-code-action";
import { prefetchSurveysScriptIfEligible } from "@/lib/survey/prefetch";
import { DEFAULT_USER_STATE_NO_USER_ID } from "@/lib/user/state";
import { sendUpdatesToBackend } from "@/lib/user/update";
import { fetchWorkspaceState } from "@/lib/workspace/state";
import { createStatefulConfigMock } from "./__mocks__/setup-fixtures";

const setItemMock = localStorage.setItem as unknown as Mock;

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
    vi.spyOn(Logger, "getInstance").mockReturnValue(mockLogger as unknown as Logger);
    (getIsDebug as unknown as Mock).mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("setup() starts the workspace and user requests together", () => {
    type TDeferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
    const deferred = <T>(): TDeferred<T> => {
      let resolve: (value: T) => void = () => {};
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };
    // Lets every promise chain that can run without the deferred requests settle.
    const settle = (): Promise<void> =>
      new Promise((resolve) => {
        setTimeout(resolve, 0);
      });

    beforeEach(() => {
      // A once-value a test did not use must not leak into the next one.
      (fetchWorkspaceState as unknown as Mock).mockReset();
      (sendUpdatesToBackend as unknown as Mock).mockReset();
    });

    const workspaceOk = {
      ok: true,
      data: { data: { surveys: [] }, expiresAt: new Date(Date.now() + 60_000) },
    };
    const userOk = {
      ok: true,
      data: {
        state: { expiresAt: new Date(Date.now() + 60_000), data: { userId: "user_abc", segments: [] } },
      },
    };

    const expiredConfig = (): { get: Mock; update: Mock } => ({
      get: vi.fn().mockReturnValue({
        workspaceId: "ws_123",
        appUrl: "https://my.url",
        workspace: { expiresAt: new Date(Date.now() - 5000), data: { surveys: [] } },
        user: { data: { userId: "user_abc" }, expiresAt: new Date(Date.now() - 5000) },
        status: { value: "success", expiresAt: null },
      }),
      update: vi.fn(),
    });

    test("expired state: sends the user update before the workspace state arrives", async () => {
      getInstanceConfigMock.mockReturnValue(expiredConfig() as unknown as Config);
      (isNowExpired as unknown as Mock).mockReturnValue(true);
      const workspace = deferred<typeof workspaceOk>();
      const user = deferred<typeof userOk>();
      (fetchWorkspaceState as unknown as Mock).mockReturnValueOnce(workspace.promise);
      (sendUpdatesToBackend as unknown as Mock).mockReturnValueOnce(user.promise);
      (filterSurveys as unknown as Mock).mockReturnValueOnce([]);

      const result = setup({ workspaceId: "ws_123", appUrl: "https://my.url" });
      await settle();

      expect(fetchWorkspaceState).toHaveBeenCalledTimes(1);
      expect(sendUpdatesToBackend).toHaveBeenCalledTimes(1);

      user.resolve(userOk);
      workspace.resolve(workspaceOk);
      expect((await result).ok).toBe(true);
    });

    test("expired state: a failed workspace fetch returns the workspace error and removes creatives", async () => {
      getInstanceConfigMock.mockReturnValue(expiredConfig() as unknown as Config);
      (isNowExpired as unknown as Mock).mockReturnValue(true);
      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: false,
        error: { code: "network_error", message: "down", responseMessage: "down" },
      });
      (sendUpdatesToBackend as unknown as Mock).mockResolvedValueOnce(userOk);

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://my.url" });

      expect(result.ok).toBe(false);
      expect(result.ok ? null : result.error).toMatchObject({
        code: "network_error",
        message: "Error fetching workspace state",
      });
      expect(removeCreatives).toHaveBeenCalledTimes(1);
    });

    test("expired state: a failed user update returns the user error and removes creatives", async () => {
      getInstanceConfigMock.mockReturnValue(expiredConfig() as unknown as Config);
      (isNowExpired as unknown as Mock).mockReturnValue(true);
      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce(workspaceOk);
      (sendUpdatesToBackend as unknown as Mock).mockResolvedValueOnce({
        ok: false,
        error: { code: "network_error", responseMessage: "boom" },
      });

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://my.url" });

      expect(result.ok).toBe(false);
      expect(result.ok ? null : result.error).toMatchObject({
        code: "network_error",
        message: "Error updating user state",
      });
      expect(removeCreatives).toHaveBeenCalledTimes(1);
    });

    test("expired state: when both fail, returns the workspace error as before", async () => {
      getInstanceConfigMock.mockReturnValue(expiredConfig() as unknown as Config);
      (isNowExpired as unknown as Mock).mockReturnValue(true);
      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: false,
        error: { code: "network_error", message: "down", responseMessage: "down" },
      });
      (sendUpdatesToBackend as unknown as Mock).mockResolvedValueOnce({
        ok: false,
        error: { code: "network_error", responseMessage: "boom" },
      });

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://my.url" });

      expect(result.ok).toBe(false);
      expect(result.ok ? null : result.error).toMatchObject({ message: "Error fetching workspace state" });
      expect(removeCreatives).toHaveBeenCalledTimes(1);
    });

    test("first visit with a user id: sends the user update before the workspace state arrives", async () => {
      const mockConfig = createStatefulConfigMock();
      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);
      const workspace = deferred<typeof workspaceOk>();
      const user = deferred<typeof userOk>();
      (fetchWorkspaceState as unknown as Mock).mockReturnValueOnce(workspace.promise);
      (sendUpdatesToBackend as unknown as Mock).mockReturnValueOnce(user.promise);
      (filterSurveys as unknown as Mock).mockReturnValueOnce([]);

      const result = setup({
        workspaceId: "ws_123",
        appUrl: "https://my.url",
        userId: "user_abc",
        attributes: { plan: "free" },
      });
      await settle();

      expect(fetchWorkspaceState).toHaveBeenCalledTimes(1);
      expect(sendUpdatesToBackend).toHaveBeenCalledWith({
        appUrl: "https://my.url",
        workspaceId: "ws_123",
        updates: { userId: "user_abc", attributes: { plan: "free" } },
      });

      workspace.resolve(workspaceOk);
      user.resolve(userOk);
      expect((await result).ok).toBe(true);
      expect(mockConfig.read()?.user).toEqual(userOk.data.state);
    });

    test("expired state: a failed workspace fetch is handled without waiting for a stalled user update", async () => {
      getInstanceConfigMock.mockReturnValue(expiredConfig() as unknown as Config);
      (isNowExpired as unknown as Mock).mockReturnValue(true);
      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: false,
        error: { code: "network_error", message: "down", responseMessage: "down" },
      });
      (sendUpdatesToBackend as unknown as Mock).mockReturnValueOnce(deferred<typeof userOk>().promise);

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://my.url" });

      expect(result.ok).toBe(false);
      expect(removeCreatives).toHaveBeenCalledTimes(1);
    });

    test("first visit with a user id: a failed workspace fetch fails setup without waiting for a stalled user update", async () => {
      const mockConfig = createStatefulConfigMock();
      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);
      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: false,
        error: { code: "forbidden", responseMessage: "No access" },
      });
      (sendUpdatesToBackend as unknown as Mock).mockReturnValueOnce(deferred<typeof userOk>().promise);

      await expect(
        setup({ workspaceId: "ws_123", appUrl: "https://my.url", userId: "user_abc", attributes: {} })
      ).rejects.toThrow("Could not set up formbricks");
    });

    test("first visit with a user id: a failed workspace fetch still puts Formbricks in the error state", async () => {
      const mockConfig = createStatefulConfigMock();
      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);
      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: false,
        error: { code: "forbidden", responseMessage: "No access" },
      });
      (sendUpdatesToBackend as unknown as Mock).mockResolvedValueOnce(userOk);

      await expect(
        setup({ workspaceId: "ws_123", appUrl: "https://my.url", userId: "user_abc", attributes: {} })
      ).rejects.toThrow("Could not set up formbricks");
    });

    test("first visit with a user id: a failed user update keeps the anonymous default", async () => {
      const mockConfig = createStatefulConfigMock();
      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);
      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce(workspaceOk);
      (sendUpdatesToBackend as unknown as Mock).mockResolvedValueOnce({
        ok: false,
        error: { code: "network_error", responseMessage: "boom" },
      });
      (filterSurveys as unknown as Mock).mockReturnValueOnce([]);

      const result = await setup({
        workspaceId: "ws_123",
        appUrl: "https://my.url",
        userId: "user_abc",
        attributes: {},
      });

      expect(result.ok).toBe(true);
      expect(mockConfig.read()?.user).toEqual(DEFAULT_USER_STATE_NO_USER_ID);
    });
  });

  describe("tearDown()", () => {
    test("resets user state to default", () => {
      const mockConfig = {
        get: vi.fn().mockReturnValue({
          workspace: { data: { surveys: [] } },
          user: { data: { userId: "XYZ" } },
        }),
        update: vi.fn(),
        save: vi.fn(),
      };

      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

      tearDown();

      expect(mockConfig.update).toHaveBeenCalledWith(
        expect.objectContaining({
          user: DEFAULT_USER_STATE_NO_USER_ID,
        }),
        false
      );
      // Forced: another tab may have identified a user since this tab last saved (ENG-3777).
      expect(mockConfig.save).toHaveBeenCalledWith(true);
      expect(filterSurveys).toHaveBeenCalled();
      // The next visitor's page-view actions evaluate again on the same URL (ENG-3780).
      expect(resetPageUrlCheck).toHaveBeenCalled();
      // ENG-3776: the anonymous visitor can be eligible for surveys the identified user was not, so
      // logout re-checks the prefetch against the config it just wrote.
      expect(prefetchSurveysScriptIfEligible).toHaveBeenCalledOnce();
      expect(mockConfig.update.mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(prefetchSurveysScriptIfEligible).mock.invocationCallOrder[0]
      );
    });
  });

  describe("handleErrorOnFirstSetup()", () => {
    test("stores error state in AsyncStorage, throws error", async () => {
      // We import the function directly
      const errorObj = { code: "forbidden", responseMessage: "No access" };

      await expect(async () => {
        await handleErrorOnFirstSetup(errorObj);
      }).rejects.toThrow("Could not set up formbricks");

      expect(setItemMock).toHaveBeenCalledWith(
        JS_LOCAL_STORAGE_KEY,
        expect.stringContaining('"value":"error"')
      );
    });
  });
});
