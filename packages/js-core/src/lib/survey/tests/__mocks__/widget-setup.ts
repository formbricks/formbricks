import { type MockInstance, vi } from "vitest";
import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import type * as CommonUtils from "@/lib/common/utils";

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

// Stands in for the content hash of the survey renderer that a production build inlines.
export const RENDERER_HASH = "0123456789ab";
vi.stubGlobal("__FB_SURVEY_RENDERER_HASH__", RENDERER_HASH);

export const mockUpdateQueue = {
  hasPendingWork: vi.fn().mockReturnValue(false),
  waitForPendingWork: vi.fn().mockResolvedValue(true),
  updateUserId: vi.fn(),
  processUpdates: vi.fn().mockResolvedValue(undefined),
};

export const mockLogger = {
  debug: vi.fn(),
  error: vi.fn(),
  configure: vi.fn(),
};

export const createMockFormbricksSurveys = (): NonNullable<Window["formbricksSurveys"]> => ({
  renderSurvey: vi.fn(),
  setNonce: vi.fn(),
  resolveSurveyLanguage: vi.fn(() => "default"),
});

export const getFormbricksSurveys = (): NonNullable<Window["formbricksSurveys"]> => {
  const formbricksSurveys = window.formbricksSurveys;
  if (!formbricksSurveys) {
    throw new Error("window.formbricksSurveys is not set");
  }

  return formbricksSurveys;
};

export let getInstanceConfigMock: MockInstance<() => Config>;

export const resetWidgetMocks = () => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
  delete window.formbricksSurveys;

  getInstanceConfigMock = vi.spyOn(Config, "getInstance");
  vi.spyOn(Logger, "getInstance").mockReturnValue(mockLogger as unknown as Logger);
};
