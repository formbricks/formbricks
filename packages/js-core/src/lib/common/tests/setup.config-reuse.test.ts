import { type Mock, type MockInstance, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Config } from "@/lib/common/config";
import { addEventListeners } from "@/lib/common/event-listeners";
import { Logger } from "@/lib/common/logger";
import { setup } from "@/lib/common/setup";
import { setIsSetup } from "@/lib/common/status";
import { filterSurveys, getIsDebug, isNowExpired } from "@/lib/common/utils";
import type * as Utils from "@/lib/common/utils";
import { removeCreatives, showCachedCreatives } from "@/lib/creatives/creatives";
import { DEFAULT_USER_STATE_NO_USER_ID } from "@/lib/user/state";
import { sendUpdatesToBackend } from "@/lib/user/update";
import { fetchWorkspaceState } from "@/lib/workspace/state";
import type { TConfigUpdateInput, TWorkspaceStateSettings } from "@/types/config";
import { savedOnce } from "./__mocks__/setup-fixtures";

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

  describe("setup()", () => {
    test("continues initialization if error state is expired", async () => {
      (getIsDebug as unknown as Mock).mockReturnValue(false);
      const mockConfig = {
        get: vi.fn().mockReturnValue({
          workspaceId: "ws_123",
          appUrl: "https://my.url",
          workspace: { data: { surveys: [] }, expiresAt: new Date() },
          user: { data: {}, expiresAt: null },
          status: { value: "error", expiresAt: new Date(Date.now() - 10000) },
        }),
        update: vi.fn(),
      };

      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);
      (isNowExpired as unknown as Mock).mockReturnValue(true); // Time IS up

      // Mock successful fetch to allow setup to proceed
      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: true,
        data: { data: { surveys: [] }, expiresAt: new Date() },
      });
      (filterSurveys as unknown as Mock).mockReturnValue([]);

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://my.url" });

      expect(result.ok).toBe(true);
      expect(fetchWorkspaceState).toHaveBeenCalled();
    });

    test("uses existing config if workspaceId/appUrl match, checks for expiration sync", async () => {
      const mockConfig = {
        get: vi.fn().mockReturnValue({
          workspaceId: "ws_123",
          appUrl: "https://my.url",
          workspace: { expiresAt: new Date(Date.now() - 5000), data: { actionClasses: [] } }, // workspace expired
          user: {
            data: { userId: "user_abc" },
            expiresAt: new Date(Date.now() - 5000), // also expired
          },
          status: { value: "success", expiresAt: null },
        }),
        update: vi.fn(),
      };

      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

      (isNowExpired as unknown as Mock).mockReturnValue(true);

      // Mock workspace state fetch success
      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: true,
        data: { data: { surveys: [] }, expiresAt: new Date(Date.now() + 60_000) },
      });

      // Mock sendUpdatesToBackend success
      (sendUpdatesToBackend as unknown as Mock).mockResolvedValueOnce({
        ok: true,
        data: {
          state: {
            expiresAt: new Date(),
            data: { userId: "user_abc", segments: [] },
          },
        },
      });

      (filterSurveys as unknown as Mock).mockReturnValueOnce([{ name: "S1" }, { name: "S2" }]);

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://my.url" });
      expect(result.ok).toBe(true);

      // workspace was fetched
      expect(fetchWorkspaceState).toHaveBeenCalled();
      // user state was updated
      expect(sendUpdatesToBackend).toHaveBeenCalled();
      // filterSurveys called
      expect(filterSurveys).toHaveBeenCalled();
      // config updated
      expect(mockConfig.update).toHaveBeenCalledWith(
        expect.objectContaining({
          // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- vitest asymmetric matchers are any-typed
          user: expect.objectContaining({
            data: { userId: "user_abc", segments: [] },
          }),
          filteredSurveys: [{ name: "S1" }, { name: "S2" }],
        })
      );
    });

    test.each([
      ["refetched after expiry", true, false, undefined],
      ["refetched in debug mode", false, true, undefined],
      ["still valid", false, false, { userId: "user_abc", attributes: { plan: "pro" } }],
    ])(
      "keeps the record of sent attributes only while the user state is not refetched (%s)",
      async (_case, userExpired, debug, expectedRecord) => {
        const sentAttributes = { userId: "user_abc", attributes: { plan: "pro" } };
        const mockConfig = {
          get: vi.fn().mockReturnValue({
            workspaceId: "ws_123",
            appUrl: "https://my.url",
            workspace: { expiresAt: new Date(Date.now() + 60_000), data: { actionClasses: [] } },
            user: {
              data: { userId: "user_abc" },
              expiresAt: new Date(Date.now() + (userExpired ? -5000 : 60_000)),
            },
            status: { value: "success", expiresAt: null },
            sentAttributes,
          }),
          update: vi.fn(),
        };
        getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);
        // The workspace expiry check, then the user one; `Once` so nothing leaks into later tests.
        const expired = (date: Date): boolean => date.getTime() < Date.now();
        vi.mocked(isNowExpired).mockImplementationOnce(expired).mockImplementationOnce(expired);
        // Debug mode refetches both states on every load; `beforeEach` turns it off again.
        vi.mocked(getIsDebug).mockReturnValue(debug);
        vi.mocked(fetchWorkspaceState).mockResolvedValueOnce({
          ok: true,
          data: {
            expiresAt: new Date(Date.now() + 60_000),
            data: { surveys: [], actionClasses: [], settings: {} as TWorkspaceStateSettings },
          },
        });
        vi.mocked(sendUpdatesToBackend).mockResolvedValueOnce({
          ok: true,
          data: {
            state: {
              ...DEFAULT_USER_STATE_NO_USER_ID,
              data: { ...DEFAULT_USER_STATE_NO_USER_ID.data, userId: "user_abc" },
            },
          },
        });
        vi.mocked(filterSurveys).mockReturnValueOnce([]);

        const result = await setup({ workspaceId: "ws_123", appUrl: "https://my.url" });

        expect(result.ok).toBe(true);
        const written = mockConfig.update.mock.calls.at(-1)?.[0] as TConfigUpdateInput;
        expect(written.sentAttributes).toEqual(expectedRecord);
        // A case that skips a refetch leaves its queued response, which must not reach the next test.
        vi.mocked(sendUpdatesToBackend).mockReset();
        vi.mocked(fetchWorkspaceState).mockReset();
      }
    );

    test("shows the cached state's creatives before it waits for the refresh, even when that state expired", async () => {
      const mockConfig = {
        get: vi.fn().mockReturnValue({
          workspaceId: "ws_123",
          appUrl: "https://my.url",
          workspace: { expiresAt: new Date(Date.now() - 5000), data: { actionClasses: [] } },
          user: { data: { userId: null }, expiresAt: null },
          status: { value: "success", expiresAt: null },
        }),
        update: vi.fn(),
      };
      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);
      (isNowExpired as unknown as Mock).mockReturnValue(true);
      (fetchWorkspaceState as unknown as Mock).mockImplementationOnce(() => {
        // The refresh is still on its way: the creatives are on the page already.
        expect(showCachedCreatives).toHaveBeenCalledTimes(1);
        return Promise.resolve({
          ok: true,
          data: { data: { surveys: [] }, expiresAt: new Date(Date.now() + 60_000) },
        });
      });
      (filterSurveys as unknown as Mock).mockReturnValueOnce([]);

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://my.url" });

      expect(result.ok).toBe(true);
      expect(fetchWorkspaceState).toHaveBeenCalledTimes(1);
      expect(removeCreatives).not.toHaveBeenCalled();
    });

    test.each([
      ["workspace state", { workspaceExpired: true, userId: null }],
      ["user state", { workspaceExpired: false, userId: "user_abc" }],
    ])(
      "takes the cached creatives off again when the %s refresh fails, leaving the SDK not set up",
      async (_state, { workspaceExpired, userId }) => {
        const mockConfig = {
          get: vi.fn().mockReturnValue({
            workspaceId: "ws_123",
            appUrl: "https://my.url",
            workspace: { expiresAt: new Date(), data: { actionClasses: [] } },
            user: { data: { userId }, expiresAt: new Date() },
            status: { value: "success", expiresAt: null },
          }),
          update: vi.fn(),
        };
        getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);
        // Checked for the workspace state first, then for the user state.
        (isNowExpired as unknown as Mock).mockReturnValueOnce(workspaceExpired).mockReturnValueOnce(true);
        const failure = { ok: false, error: { code: "network_error", message: "Failed to fetch" } };
        const refresh = workspaceExpired ? fetchWorkspaceState : sendUpdatesToBackend;
        (refresh as unknown as Mock).mockResolvedValueOnce(failure);

        const result = await setup({ workspaceId: "ws_123", appUrl: "https://my.url" });

        expect(result.ok).toBe(false);
        expect(showCachedCreatives).toHaveBeenCalledTimes(1);
        expect(removeCreatives).toHaveBeenCalledTimes(1);
        expect(addEventListeners).not.toHaveBeenCalled();
      }
    );

    test("resets config if no valid config found, fetches workspace state, sets default user", async () => {
      const mockConfig = {
        get: () => {
          throw new Error("no config found");
        },
        resetConfig: vi.fn(),
        update: vi.fn(),
      };

      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: true,
        data: {
          data: {
            surveys: [{ name: "SurveyA" }],
            expiresAt: new Date(Date.now() + 60000),
          },
        },
      });

      (filterSurveys as unknown as Mock).mockReturnValueOnce([{ name: "SurveyA" }]);

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://urlX" });
      expect(result.ok).toBe(true);
      expect(mockLogger.debug).toHaveBeenCalledWith("No existing configuration found.");
      expect(mockLogger.debug).toHaveBeenCalledWith(
        "No valid configuration found. Resetting config and creating new one."
      );
      expect(mockConfig.resetConfig).toHaveBeenCalled();
      expect(fetchWorkspaceState).toHaveBeenCalled();
      expect(mockConfig.update).toHaveBeenCalledWith({
        appUrl: "https://urlX",
        workspaceId: "ws_123",
        user: DEFAULT_USER_STATE_NO_USER_ID,
        workspace: {
          data: {
            surveys: [{ name: "SurveyA" }],
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- vitest asymmetric matchers are any-typed
            expiresAt: expect.any(Date),
          },
        },
        filteredSurveys: [{ name: "SurveyA" }],
      });
    });

    test("migrates a user-less legacy config and still resets + resyncs instead of throwing", async () => {
      // Old first-migration configs could be persisted without a `user` state.
      const legacyConfig = {
        appUrl: "https://urlX",
        environmentId: "ws_123",
      };

      const mockConfig = {
        get: savedOnce(legacyConfig),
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

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://urlX" });

      expect(result.ok).toBe(true);
      // the migrated user-less state was stored with the default user substituted
      expect(mockConfig.update).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ workspaceId: "ws_123", user: DEFAULT_USER_STATE_NO_USER_ID })
      );
      // and the fresh-sync path still ran
      expect(mockConfig.resetConfig).toHaveBeenCalled();
      expect(fetchWorkspaceState).toHaveBeenCalled();
      // the migration reused Config's parse instead of reading storage a second time
      expect(localStorage.getItem).not.toHaveBeenCalled();
    });
  });
});
