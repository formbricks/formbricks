import { type Mock, type MockInstance, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Config } from "@/lib/common/config";
import { addCleanupEventListeners, addEventListeners } from "@/lib/common/event-listeners";
import { Logger } from "@/lib/common/logger";
import { setup } from "@/lib/common/setup";
import { setIsSetup } from "@/lib/common/status";
import { filterSurveys, getIsDebug, isNowExpired } from "@/lib/common/utils";
import type * as Utils from "@/lib/common/utils";
import { DEFAULT_USER_STATE_NO_USER_ID } from "@/lib/user/state";
import { sendUpdatesToBackend } from "@/lib/user/update";
import { fetchWorkspaceState } from "@/lib/workspace/state";
import type { TConfigUpdateInput } from "@/types/config";
import { createStatefulConfigMock, savedOnce } from "./__mocks__/setup-fixtures";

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
    test("migrates a legacy config whose user has no data instead of throwing", async () => {
      // A legacy blob can carry a shapeless `user` (present but without `data`).
      const legacyConfig = {
        appUrl: "https://urlX",
        environmentId: "ws_123",
        user: {},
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
      // the shapeless user was replaced by the default user state
      expect(mockConfig.update).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ workspaceId: "ws_123", user: DEFAULT_USER_STATE_NO_USER_ID })
      );
      expect(mockConfig.resetConfig).toHaveBeenCalled();
      expect(fetchWorkspaceState).toHaveBeenCalled();
    });

    test("rebuilds a complete user state when a legacy user has data but no expiresAt", async () => {
      const legacyUserData = {
        userId: null,
        contactId: null,
        segments: [],
        displays: [],
        responses: [],
        lastDisplayAt: null,
      };
      const legacyConfig = {
        appUrl: "https://urlX",
        environmentId: "ws_123",
        user: { data: legacyUserData },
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
      // the surviving data was kept and the missing expiresAt filled in
      expect(mockConfig.update).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ user: { expiresAt: null, data: legacyUserData } })
      );
    });

    test("keeps an identified legacy user through the migration", async () => {
      const legacyUserData = {
        userId: "user_1",
        contactId: "contact_1",
        segments: ["seg_1"],
        displays: [],
        responses: [],
        lastDisplayAt: null,
      };
      const legacyConfig = {
        appUrl: "https://urlX",
        environmentId: "ws_123",
        user: { expiresAt: null, data: legacyUserData },
      };

      const mockConfig = createStatefulConfigMock(legacyConfig);

      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: true,
        data: { data: { surveys: [], expiresAt: new Date(Date.now() + 60000) } },
      });
      (sendUpdatesToBackend as unknown as Mock).mockResolvedValueOnce({
        ok: true,
        data: { state: { expiresAt: new Date(Date.now() + 60000), data: legacyUserData } },
      });
      (filterSurveys as unknown as Mock).mockReturnValueOnce([]);

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://urlX" });

      expect(result.ok).toBe(true);
      // the identified user was persisted rather than dropped with the reset config
      expect(mockConfig.update).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ workspaceId: "ws_123", user: { expiresAt: null, data: legacyUserData } })
      );
      // and the fresh-sync path re-identified from it instead of falling back to anonymous
      expect(sendUpdatesToBackend).toHaveBeenCalledWith(
        expect.objectContaining({ updates: { userId: "user_1" } })
      );
      expect(mockConfig.read()?.user.data.userId).toBe("user_1");
    });

    // The migrated config below belongs to ws_123 on https://urlX. Either mismatch means a
    // different integration, whose user must not be carried across.
    test.each([
      { label: "workspace", input: { workspaceId: "ws_999", appUrl: "https://urlX" } },
      { label: "app URL", input: { workspaceId: "ws_123", appUrl: "https://other.url" } },
    ])("does not carry a migrated user into a different $label", async ({ input }) => {
      const legacyConfig = {
        appUrl: "https://urlX",
        environmentId: "ws_123",
        user: {
          expiresAt: null,
          data: {
            userId: "user_1",
            contactId: "contact_1",
            segments: [],
            displays: [],
            responses: [],
            lastDisplayAt: null,
          },
        },
      };

      const mockConfig = createStatefulConfigMock(legacyConfig);

      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: true,
        data: { data: { surveys: [], expiresAt: new Date(Date.now() + 60000) } },
      });
      (filterSurveys as unknown as Mock).mockReturnValueOnce([]);

      const result = await setup(input);

      expect(result.ok).toBe(true);
      expect(sendUpdatesToBackend).not.toHaveBeenCalled();
      expect(mockConfig.read()?.user.data.userId).toBeNull();
    });

    test("keeps the migrated user when the identify call fails", async () => {
      const legacyUserData = {
        userId: "user_1",
        contactId: "contact_1",
        segments: ["seg_1"],
        displays: [],
        responses: [],
        lastDisplayAt: null,
      };
      const legacyConfig = {
        appUrl: "https://urlX",
        environmentId: "ws_123",
        user: { expiresAt: null, data: legacyUserData },
      };

      const mockConfig = createStatefulConfigMock(legacyConfig);

      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: true,
        data: { data: { surveys: [], expiresAt: new Date(Date.now() + 60000) } },
      });
      (sendUpdatesToBackend as unknown as Mock).mockResolvedValueOnce({
        ok: false,
        error: { code: "network_error", responseMessage: "boom" },
      });
      (filterSurveys as unknown as Mock).mockReturnValueOnce([]);

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://urlX" });

      expect(result.ok).toBe(true);
      // the migration is one-shot, so a failed sync must not persist the anonymous default
      expect(mockConfig.read()?.user.data).toEqual(legacyUserData);
      // kept expired, so the next load retries the sync
      expect(mockConfig.read()?.user.expiresAt).toEqual(new Date(0));
    });

    test("repairs a legacy user whose data holds the wrong types", async () => {
      const legacyConfig = {
        appUrl: "https://urlX",
        environmentId: "ws_123",
        // a spread over the default keeps this null, and `filterSurveys` calls `.filter` on it
        user: { data: { userId: "user_1", displays: null, responses: [], segments: [] } },
      };

      const mockConfig = createStatefulConfigMock(legacyConfig);

      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: true,
        data: { data: { surveys: [], expiresAt: new Date(Date.now() + 60000) } },
      });
      (sendUpdatesToBackend as unknown as Mock).mockResolvedValueOnce({
        ok: false,
        error: { code: "network_error", responseMessage: "boom" },
      });
      (filterSurveys as unknown as Mock).mockReturnValueOnce([]);

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://urlX" });

      expect(result.ok).toBe(true);
      const [migrated] = mockConfig.update.mock.calls[0] as [TConfigUpdateInput];
      expect(migrated.user.data.displays).toEqual([]);
    });

    test("re-syncs a migrated user whose data had to be completed", async () => {
      // `segments` is missing. Completing it to [] and trusting it would send an identified user
      // through `filterSurveys`'s `if (!segments.length) return []` — no surveys at all.
      const legacyConfig = {
        appUrl: "https://urlX",
        environmentId: "ws_123",
        environment: {
          expiresAt: new Date(Date.now() + 60000).toISOString(),
          data: { surveys: [], settings: {} },
        },
        user: {
          // not expired on its own — only the repair marks it for a re-sync
          expiresAt: new Date(Date.now() + 60000).toISOString(),
          data: { userId: "user_1", contactId: "contact_1", displays: [], responses: [] },
        },
      };

      const mockConfig = createStatefulConfigMock(legacyConfig);

      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);
      (isNowExpired as unknown as Mock).mockImplementation(
        (date: Date) => new Date(date).getTime() < Date.now()
      );
      (sendUpdatesToBackend as unknown as Mock).mockResolvedValueOnce({
        ok: true,
        data: {
          state: {
            expiresAt: new Date(Date.now() + 60000),
            data: { userId: "user_1", segments: ["seg_1"], displays: [], responses: [] },
          },
        },
      });
      (filterSurveys as unknown as Mock).mockReturnValueOnce([]);

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://urlX" });

      expect(result.ok).toBe(true);
      expect(sendUpdatesToBackend).toHaveBeenCalledWith(
        expect.objectContaining({ updates: { userId: "user_1" } })
      );
      expect(mockConfig.read()?.user.data.segments).toEqual(["seg_1"]);
    });

    test("completes a legacy user whose data is present but empty", async () => {
      // `Partial<TUserState>` types a present `data` as complete, so an empty one reaches
      // `filterSurveys`, which destructures `displays` and calls `.filter` on it.
      const legacyConfig = {
        appUrl: "https://urlX",
        environmentId: "ws_123",
        user: { data: {} },
      };

      const mockConfig = {
        get: savedOnce(legacyConfig),
        resetConfig: vi.fn(),
        update: vi.fn(),
      };

      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: true,
        data: { data: { surveys: [], expiresAt: new Date(Date.now() + 60000) } },
      });
      (filterSurveys as unknown as Mock).mockReturnValueOnce([]);

      const result = await setup({ workspaceId: "ws_123", appUrl: "https://urlX" });

      expect(result.ok).toBe(true);
      // completed from the default, and expired so setup re-syncs rather than trusting the repair
      expect(mockConfig.update).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          user: {
            expiresAt: new Date(0),
            data: {
              userId: null,
              contactId: null,
              segments: [],
              displays: [],
              responses: [],
              lastDisplayAt: null,
            },
          },
        })
      );
    });

    test("calls handleErrorOnFirstSetup if workspace state fetch fails initially", async () => {
      const mockConfig = {
        get: vi.fn().mockReturnValue(undefined),
        update: vi.fn(),
        resetConfig: vi.fn(),
      };

      getInstanceConfigMock.mockReturnValueOnce(mockConfig as unknown as Config);

      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: false,
        error: { code: "forbidden", responseMessage: "No access" },
      });

      await expect(setup({ workspaceId: "ws_123", appUrl: "https://urlX" })).rejects.toThrow(
        "Could not set up formbricks"
      );
    });

    test("adds event listeners and sets isSetup", async () => {
      const mockConfig = {
        get: vi.fn().mockReturnValue({
          workspaceId: "ws_abc",
          appUrl: "https://test.app",
          workspace: { expiresAt: new Date(Date.now() - 5000), data: { actionClasses: [] } }, // workspace expired
          user: { data: {}, expiresAt: null },
          status: { value: "success", expiresAt: null },
        }),
        update: vi.fn(),
      };

      getInstanceConfigMock.mockReturnValue(mockConfig as unknown as Config);

      (fetchWorkspaceState as unknown as Mock).mockResolvedValueOnce({
        ok: true,
        data: { data: { surveys: [] }, expiresAt: new Date(Date.now() + 60_000) },
      });
      (filterSurveys as unknown as Mock).mockReturnValueOnce([]);

      const result = await setup({ workspaceId: "ws_abc", appUrl: "https://test.app" });
      expect(result.ok).toBe(true);
      expect(addEventListeners).toHaveBeenCalled();
      expect(addCleanupEventListeners).toHaveBeenCalled();
    });
  });
});
