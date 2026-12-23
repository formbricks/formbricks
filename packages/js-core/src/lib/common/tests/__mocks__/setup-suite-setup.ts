import { type Mock, type MockInstance, vi } from "vitest";
import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import { setIsSetup } from "@/lib/common/status";
import type * as Utils from "@/lib/common/utils";
import { getIsDebug } from "@/lib/common/utils";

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

export let getInstanceConfigMock: MockInstance<() => Config>;

export const mockLogger = {
  debug: vi.fn(),
  error: vi.fn(),
  configure: vi.fn(),
};

export const resetSetupMocks = () => {
  vi.clearAllMocks();
  // By default, set isSetup to false so we can test setup logic from scratch
  setIsSetup(false);

  getInstanceConfigMock = vi.spyOn(Config, "getInstance");
  vi.spyOn(Logger, "getInstance").mockReturnValue(mockLogger as unknown as Logger);
  (getIsDebug as unknown as Mock).mockReturnValue(false);
};
