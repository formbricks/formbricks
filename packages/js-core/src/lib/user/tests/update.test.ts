import { type Mock, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiClient } from "@/lib/common/api";
import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import { resetPageUrlCheck } from "@/lib/survey/no-code-action";
import { prefetchSurveysScriptIfEligible } from "@/lib/survey/prefetch";
import {
  mockAppUrl,
  mockAttributes,
  mockUserId,
  mockWorkspaceId,
} from "@/lib/user/tests/__mocks__/update.mock";
import { sendUpdates, sendUpdatesToBackend } from "@/lib/user/update";
import { type TUpdates } from "@/types/config";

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
    })),
  },
}));

vi.mock("@/lib/common/utils", () => ({
  filterSurveys: vi.fn(),
  getIsDebug: vi.fn(),
}));

vi.mock("@/lib/survey/no-code-action", () => ({
  resetPageUrlCheck: vi.fn(),
}));

vi.mock("@/lib/survey/prefetch", () => ({
  prefetchSurveysScriptIfEligible: vi.fn(),
}));

vi.mock("@/lib/common/api", () => ({
  ApiClient: vi.fn(function MockApiClient(this: { createOrUpdateUser: ReturnType<typeof vi.fn> }) {
    this.createOrUpdateUser = vi.fn();
  }),
}));

describe("sendUpdatesToBackend", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("sends user updates to backend and returns updated state", async () => {
    const mockResponse = {
      ok: true,
      data: {
        state: {
          data: {
            userId: mockUserId,
            attributes: mockAttributes,
          },
        },
      },
    };

    (ApiClient as Mock).mockImplementation(function MockApiClient() {
      return {
        createOrUpdateUser: vi.fn().mockResolvedValue(mockResponse),
      };
    });

    const result = await sendUpdatesToBackend({
      appUrl: mockAppUrl,
      workspaceId: mockWorkspaceId,
      updates: { userId: mockUserId, attributes: mockAttributes },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.state.data).toEqual({ userId: mockUserId, attributes: mockAttributes });
    }
  });

  test("returns network error if API call fails", async () => {
    const mockUpdates: TUpdates = { userId: mockUserId, attributes: mockAttributes };

    (ApiClient as Mock).mockImplementation(function MockApiClient() {
      return {
        createOrUpdateUser: vi.fn().mockResolvedValue({
          ok: false,
          error: { code: "network_error", message: "Request failed", status: 500 },
        }),
      };
    });

    const result = await sendUpdatesToBackend({
      appUrl: mockAppUrl,
      workspaceId: mockWorkspaceId,
      updates: mockUpdates,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("network_error");
      expect(result.error.message).toBe("Error updating user with userId user_123");
    }
  });

  test("returns error if network request fails", async () => {
    const mockUpdates: TUpdates = { userId: mockUserId, attributes: { plan: "premium" } };

    (ApiClient as Mock).mockImplementation(function MockApiClient() {
      return {
        createOrUpdateUser: vi.fn().mockRejectedValue(new Error("Network error")),
      };
    });

    const result = await sendUpdatesToBackend({
      appUrl: mockAppUrl,
      workspaceId: mockWorkspaceId,
      updates: mockUpdates,
    });

    expect(result.ok).toBe(false);

    if (!result.ok) {
      expect(result.error.code).toBe("network_error");
    }
  });
});

describe("sendUpdates", () => {
  beforeEach(() => {
    (Config.getInstance as Mock).mockImplementation(() => ({
      get: vi.fn().mockReturnValue({
        appUrl: mockAppUrl,
        workspaceId: mockWorkspaceId,
        workspace: {
          data: {
            surveys: [],
          },
        },
      }),
      update: vi.fn(),
    }));

    (Logger.getInstance as Mock).mockImplementation(() => ({
      debug: vi.fn(),
    }));
  });

  test("successfully processes updates", async () => {
    const mockResponse = {
      ok: true,
      data: {
        state: {
          data: {
            userId: mockUserId,
            attributes: mockAttributes,
          },
          expiresAt: new Date(Date.now() + 1000 * 60 * 30),
        },
      },
    };

    (ApiClient as Mock).mockImplementation(function MockApiClient() {
      return {
        createOrUpdateUser: vi.fn().mockResolvedValue(mockResponse),
      };
    });

    const result = await sendUpdates({ updates: { userId: mockUserId, attributes: mockAttributes } });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.hasWarnings).toBe(false);
    }
    // New eligible surveys: the next route change re-evaluates page-view actions on the same URL.
    expect(resetPageUrlCheck).toHaveBeenCalledTimes(1);
    // ENG-3776: a survey that identify made eligible gets its bundle prefetched before its trigger.
    // The prefetch reads `filteredSurveys` from the config, so it has to run after the config update.
    const configInstance = vi.mocked(Config.getInstance).mock.results[0].value as { update: Mock };
    const configUpdate = configInstance.update;
    expect(prefetchSurveysScriptIfEligible).toHaveBeenCalledOnce();
    expect(configUpdate.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(prefetchSurveysScriptIfEligible).mock.invocationCallOrder[0]
    );
  });

  test("handles backend errors", async () => {
    const mockErrorResponse = {
      ok: false,
      error: {
        code: "invalid_request",
        status: 400,
        message: "Invalid request",
      },
    };

    (ApiClient as Mock).mockImplementation(function MockApiClient() {
      return {
        createOrUpdateUser: vi.fn().mockResolvedValue(mockErrorResponse),
      };
    });

    const result = await sendUpdates({ updates: { userId: mockUserId, attributes: mockAttributes } });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("invalid_request");
    }
    expect(resetPageUrlCheck).not.toHaveBeenCalled();
    expect(prefetchSurveysScriptIfEligible).not.toHaveBeenCalled();
  });

  test("handles unexpected errors", async () => {
    (ApiClient as Mock).mockImplementation(function MockApiClient() {
      return {
        createOrUpdateUser: vi.fn().mockRejectedValue(new Error("Unexpected error")),
      };
    });

    const result = await sendUpdates({ updates: { userId: mockUserId, attributes: mockAttributes } });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("network_error");
      expect(result.error.status).toBe(500);
    }
  });
});
