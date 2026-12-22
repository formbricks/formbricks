import { type MockInstance, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Config } from "@/lib/common/config";
import { Logger } from "@/lib/common/logger";
import type * as CommonUtils from "@/lib/common/utils";
import { EmbeddedDataStore } from "@/lib/survey/embedded-data";
import { mockSurvey } from "@/lib/survey/tests/__mocks__/widget.mock";
import * as widget from "@/lib/survey/widget";
import {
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

  test("closeSurvey removes widget container, resets filtered surveys, sets isSurveyRunning=false", () => {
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
            userId: "user_abc",
            displays: [],
            responses: [],
            lastDisplayAt: null,
            language: "hi",
          },
        },
      }),
      update: vi.fn(),
    };

    getInstanceConfigMock.mockReturnValue(mockConfigValue as unknown as Config);

    document.body.innerHTML = `<div id="formbricks-container"></div>`;
    widget.closeSurvey();
    expect(document.getElementById("formbricks-container")).toBeFalsy();

    expect(mockConfigValue.update).toHaveBeenCalled();
  });

  test("closeSurvey removes the renderer's custom CSS, and tolerates a renderer without that function", () => {
    getInstanceConfigMock.mockReturnValue({
      get: vi.fn().mockReturnValue({ workspace: { data: { surveys: [] } }, user: { data: {} } }),
      update: vi.fn(),
    } as unknown as Config);

    const removeCustomCss = vi.fn();
    window.formbricksSurveys = { ...createMockFormbricksSurveys(), removeCustomCss };
    widget.closeSurvey();
    expect(removeCustomCss).toHaveBeenCalledTimes(1);

    // An older self-hosted renderer, and no renderer loaded at all.
    window.formbricksSurveys = createMockFormbricksSurveys();
    expect(() => widget.closeSurvey()).not.toThrow();
    delete window.formbricksSurveys;
    expect(() => widget.closeSurvey()).not.toThrow();
  });

  test("addWidgetContainer creates #formbricks-container in DOM", () => {
    expect(document.getElementById("formbricks-container")).toBeFalsy();
    widget.addWidgetContainer();
    const el = document.getElementById("formbricks-container");
    expect(el).not.toBeNull();
  });

  test("addLiveRegionContainer creates an accessible visually hidden status region", () => {
    widget.addLiveRegionContainer();

    expect(document.createElement).toHaveBeenCalledWith("div");
    expect(document.body.appendChild).toHaveBeenCalledTimes(1);

    const liveRegion = vi.mocked(document.body.appendChild).mock.calls[0][0] as HTMLElement;
    expect(liveRegion.id).toBe("formbricks-live-region");
    expect(liveRegion.setAttribute).toHaveBeenCalledWith("role", "status");
    expect(liveRegion.setAttribute).toHaveBeenCalledWith("aria-live", "polite");
    expect(liveRegion.setAttribute).toHaveBeenCalledWith("aria-atomic", "true");
    expect(liveRegion.style.cssText).toContain("position:absolute");
  });

  test("addLiveRegionContainer reuses an existing region", () => {
    vi.mocked(document.getElementById).mockReturnValueOnce({} as HTMLElement);

    widget.addLiveRegionContainer();

    expect(document.createElement).not.toHaveBeenCalled();
    expect(document.body.appendChild).not.toHaveBeenCalled();
  });

  test("addLiveRegionContainer is safe during server-side rendering", () => {
    const browserDocument = globalThis.document;
    vi.stubGlobal("document", undefined);

    try {
      expect(() => widget.addLiveRegionContainer()).not.toThrow();
    } finally {
      vi.stubGlobal("document", browserDocument);
    }
  });

  test("removeWidgetContainer removes #formbricks-container if it exists", () => {
    document.body.innerHTML = `<div id="formbricks-container"></div>`;
    widget.removeWidgetContainer();
    expect(document.getElementById("formbricks-container")).toBeFalsy();
  });

  test("renderWidget waits for pending identification before rendering", async () => {
    mockUpdateQueue.hasPendingWork.mockReturnValue(true);
    mockUpdateQueue.waitForPendingWork.mockResolvedValue(true);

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

    getInstanceConfigMock.mockReturnValue(mockConfigValue as unknown as Config);
    widget.setIsSurveyRunning(false);

    window.formbricksSurveys = createMockFormbricksSurveys();

    vi.useFakeTimers();

    await widget.renderWidget({
      ...mockSurvey,
      delay: 0,
    });

    expect(mockUpdateQueue.hasPendingWork).toHaveBeenCalled();
    expect(mockUpdateQueue.waitForPendingWork).toHaveBeenCalled();

    vi.advanceTimersByTime(0);

    expect(getFormbricksSurveys().renderSurvey).toHaveBeenCalledWith(
      expect.objectContaining({
        contactId: "contact_abc",
      })
    );

    vi.useRealTimers();
  });

  test("forwards the hidden-field bag to the renderer verbatim, filtering nothing itself", async () => {
    // Pins ENG-2472: the SDK is a dumb pipe. `handleHiddenFields` used to filter this bag here, which
    // meant every SDK shipped its own copy of the rules; the ingest contract now owns them in the
    // renderer and re-runs on the server. Without this, someone re-adding a filter in the SDK — or
    // deleting the pass-through — breaks nothing any test can see.
    mockUpdateQueue.hasPendingWork.mockReturnValue(false);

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

    getInstanceConfigMock.mockReturnValue(mockConfigValue as unknown as Config);
    widget.setIsSurveyRunning(false);
    window.formbricksSurveys = createMockFormbricksSurveys();
    vi.useFakeTimers();

    // A key the survey declares, one it does not, and one the old filter would have stripped.
    const hiddenFields = { plan: "gold", rogue: "injected", "": "blank" };

    // Through `triggerSurvey`, not `renderWidget`: the deleted filter sat on that hop, so entering
    // lower down would leave the regression this test exists for invisible.
    await widget.triggerSurvey({ ...mockSurvey, delay: 0, displayPercentage: null }, "testAction", {
      hiddenFields,
    });

    vi.advanceTimersByTime(0);

    expect(getFormbricksSurveys().renderSurvey).toHaveBeenCalledWith(
      expect.objectContaining({ hiddenFieldsRecord: hiddenFields })
    );

    vi.useRealTimers();
  });

  test("merges the Embedded Data bag under the per-trigger hidden fields, snapshotted at display", async () => {
    // ENG-1844: the ambient bag rides along on every display, an explicit `track({ hiddenFields })`
    // value wins a shared key, and the record is frozen at render — a later `setEmbeddedData` must
    // not reach a survey already on screen.
    mockUpdateQueue.hasPendingWork.mockReturnValue(false);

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

    getInstanceConfigMock.mockReturnValue(mockConfigValue as unknown as Config);
    widget.setIsSurveyRunning(false);
    window.formbricksSurveys = createMockFormbricksSurveys();
    vi.useFakeTimers();

    const store = EmbeddedDataStore.getInstance();
    store.clearEmbeddedData();
    store.setEmbeddedData({ pageType: "product", plan: "from-bag" });

    await widget.triggerSurvey({ ...mockSurvey, delay: 0, displayPercentage: null }, "testAction", {
      hiddenFields: { plan: "from-track" },
    });

    vi.advanceTimersByTime(0);

    // A write after render: must not appear on the record already handed to the renderer.
    store.setEmbeddedData({ pageType: "changed-later" });

    expect(getFormbricksSurveys().renderSurvey).toHaveBeenCalledWith(
      expect.objectContaining({
        hiddenFieldsRecord: { pageType: "product", plan: "from-track" },
      })
    );

    store.clearEmbeddedData();
    vi.useRealTimers();
  });

  test("renderWidget does not wait when no identification is pending", async () => {
    mockUpdateQueue.hasPendingWork.mockReturnValue(false);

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

    getInstanceConfigMock.mockReturnValue(mockConfigValue as unknown as Config);
    widget.setIsSurveyRunning(false);

    window.formbricksSurveys = createMockFormbricksSurveys();

    vi.useFakeTimers();

    await widget.renderWidget({
      ...mockSurvey,
      delay: 0,
    });

    expect(mockUpdateQueue.hasPendingWork).toHaveBeenCalled();
    expect(mockUpdateQueue.waitForPendingWork).not.toHaveBeenCalled();

    vi.advanceTimersByTime(0);
    expect(getFormbricksSurveys().renderSurvey).toHaveBeenCalled();

    vi.useRealTimers();
  });

  test("renderWidget reads contactId after identification wait completes", async () => {
    let callCount = 0;
    const mockConfigValue = {
      get: vi.fn().mockImplementation(() => {
        callCount++;
        return {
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
              // Simulate contactId becoming available after identification
              userId: "user_abc",
              contactId: callCount > 2 ? "contact_after_identification" : undefined,
              displays: [],
              responses: [],
              lastDisplayAt: null,
              language: "en",
            },
          },
        };
      }),
      update: vi.fn(),
    };

    getInstanceConfigMock.mockReturnValue(mockConfigValue as unknown as Config);
    mockUpdateQueue.hasPendingWork.mockReturnValue(true);
    mockUpdateQueue.waitForPendingWork.mockResolvedValue(true);
    widget.setIsSurveyRunning(false);

    window.formbricksSurveys = createMockFormbricksSurveys();

    vi.useFakeTimers();

    await widget.renderWidget({
      ...mockSurvey,
      delay: 0,
    });

    vi.advanceTimersByTime(0);

    // The contactId passed to renderSurvey should be read after the wait
    expect(getFormbricksSurveys().renderSurvey).toHaveBeenCalledWith(
      expect.objectContaining({
        contactId: "contact_after_identification",
      })
    );

    vi.useRealTimers();
  });
});
