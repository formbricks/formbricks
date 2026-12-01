import { type Mock, type MockInstance, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { setAppearance } from "@/lib/common/appearance";
import { Config } from "@/lib/common/config";
import { onFormbricksEvent, resetFormbricksEventSubscribers } from "@/lib/common/events";
import { Logger } from "@/lib/common/logger";
import type * as CommonUtils from "@/lib/common/utils";
import { filterSurveys, getBrowserLanguageCodes, shouldDisplayBasedOnPercentage } from "@/lib/common/utils";
import { EmbeddedDataStore } from "@/lib/survey/embedded-data";
import { mockSurvey } from "@/lib/survey/tests/__mocks__/widget.mock";
import * as widget from "@/lib/survey/widget";
import { type TWorkspaceStateSurvey } from "@/types/config";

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

// Stands in for the content hash of the survey renderer that a production build inlines.
const RENDERER_HASH = "0123456789ab";
vi.stubGlobal("__FB_SURVEY_RENDERER_HASH__", RENDERER_HASH);

const mockUpdateQueue = {
  hasPendingWork: vi.fn().mockReturnValue(false),
  waitForPendingWork: vi.fn().mockResolvedValue(true),
  updateUserId: vi.fn(),
  processUpdates: vi.fn().mockResolvedValue(undefined),
};

vi.mock("@/lib/user/update-queue", () => ({
  UpdateQueue: {
    getInstance: vi.fn(() => mockUpdateQueue),
  },
}));

describe("widget-file", () => {
  let getInstanceConfigMock: MockInstance<() => Config>;
  let getInstanceLoggerMock: MockInstance<() => Logger>;

  const mockLogger = {
    debug: vi.fn(),
    error: vi.fn(),
    configure: vi.fn(),
  };

  const createMockFormbricksSurveys = (): NonNullable<Window["formbricksSurveys"]> => ({
    renderSurvey: vi.fn(),
    setNonce: vi.fn(),
    resolveSurveyLanguage: vi.fn(() => "default"),
  });

  const getFormbricksSurveys = (): NonNullable<Window["formbricksSurveys"]> => {
    const formbricksSurveys = window.formbricksSurveys;
    if (!formbricksSurveys) {
      throw new Error("window.formbricksSurveys is not set");
    }

    return formbricksSurveys;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = "";
    delete window.formbricksSurveys;

    getInstanceConfigMock = vi.spyOn(Config, "getInstance");
    getInstanceLoggerMock = vi.spyOn(Logger, "getInstance").mockReturnValue(mockLogger as unknown as Logger);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("setIsSurveyRunning toggles internal state without throwing", () => {
    expect(() => {
      widget.setIsSurveyRunning(true);
    }).not.toThrow();
    expect(() => {
      widget.setIsSurveyRunning(false);
    }).not.toThrow();
  });

  test("triggerSurvey skips if shouldDisplayBasedOnPercentage returns false", async () => {
    getInstanceLoggerMock.mockReturnValue(mockLogger as unknown as Logger);
    (shouldDisplayBasedOnPercentage as Mock).mockReturnValueOnce(false);

    await widget.triggerSurvey(mockSurvey);

    expect(mockLogger.debug).toHaveBeenCalledWith(
      `Survey display of "${mockSurvey.id}" skipped based on displayPercentage.`
    );
  });

  test("triggerSurvey short-circuits via renderWidget when a survey is already running", async () => {
    widget.setIsSurveyRunning(true);
    (shouldDisplayBasedOnPercentage as Mock).mockReturnValueOnce(true);

    await widget.triggerSurvey(mockSurvey);

    expect(mockLogger.debug).toHaveBeenCalledWith("A survey is already running. Skipping.");
  });

  test("renderWidget sets isSurveyRunning, handles delay, loads formbricksSurveys, and calls .renderSurvey", async () => {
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

    (filterSurveys as Mock).mockReturnValue([]);
    widget.setIsSurveyRunning(false);

    window.formbricksSurveys = createMockFormbricksSurveys();

    vi.useFakeTimers();

    await widget.renderWidget(mockSurvey);

    expect(mockLogger.debug).toHaveBeenCalledWith(
      `Delaying survey "${mockSurvey.id}" by ${mockSurvey.delay.toString()} seconds.`
    );

    vi.advanceTimersByTime(mockSurvey.delay * 1000);

    expect(getFormbricksSurveys().renderSurvey).toHaveBeenCalledWith(
      expect.objectContaining({
        survey: mockSurvey,
        appUrl: "https://fake.app",
        workspaceId: "env_123",
        contactId: "contact_abc",
        // No setAppearance call means light (ENG-3551).
        appearance: "light",
      })
    );
    vi.useRealTimers();
  });

  test("renderWidget forwards workspace and survey custom CSS from the cached state as one explicit prop", async () => {
    const workspaceCss = { light: "@layer fb-workspace { #fbjs { color: red !important } }" };
    const surveyCss = {
      dark: '@layer fb-survey-dark { #fbjs[data-appearance="dark"] { color: blue !important } }',
    };
    const baseConfig = {
      appUrl: "https://fake.app",
      workspaceId: "env_123",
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
    };
    const settings = {
      clickOutsideClose: true,
      overlay: "none",
      placement: "bottomRight",
      inAppSurveyBranding: true,
      // ENG-3552: independent of theme selection, so neither styling flag may gate it.
      styling: { allowStyleOverwrite: false },
    };
    const configGet = vi.fn().mockReturnValue({
      ...baseConfig,
      workspace: { data: { settings: { ...settings, customCss: workspaceCss } } },
    });
    getInstanceConfigMock.mockReturnValue({ get: configGet, update: vi.fn() } as unknown as Config);
    window.formbricksSurveys = createMockFormbricksSurveys();
    widget.setIsSurveyRunning(false);
    vi.useFakeTimers();

    await widget.renderWidget({ ...mockSurvey, delay: 0, customCss: surveyCss });
    vi.advanceTimersByTime(0);

    expect(getFormbricksSurveys().renderSurvey).toHaveBeenCalledWith(
      expect.objectContaining({ customCss: { workspace: workspaceCss, survey: surveyCss } })
    );

    // A state cached before the server sent custom CSS has neither field: nothing to apply, no half.
    vi.mocked(getFormbricksSurveys().renderSurvey).mockClear();
    configGet.mockReturnValue({ ...baseConfig, workspace: { data: { settings } } });
    widget.setIsSurveyRunning(false);

    await widget.renderWidget({ ...mockSurvey, delay: 0 });
    vi.advanceTimersByTime(0);

    expect(getFormbricksSurveys().renderSurvey).toHaveBeenCalledWith(
      expect.objectContaining({ customCss: { workspace: undefined, survey: undefined } })
    );
    vi.useRealTimers();
  });

  test("renderWidget passes the appearance the host set to renderSurvey", async () => {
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
    (filterSurveys as Mock).mockReturnValue([]);
    widget.setIsSurveyRunning(false);
    window.formbricksSurveys = createMockFormbricksSurveys();
    setAppearance("dark");
    vi.useFakeTimers();

    try {
      await widget.renderWidget(mockSurvey);
      vi.advanceTimersByTime(mockSurvey.delay * 1000);
      expect(getFormbricksSurveys().renderSurvey).toHaveBeenCalledWith(
        expect.objectContaining({ appearance: "dark" })
      );
    } finally {
      setAppearance("light");
      vi.useRealTimers();
    }
  });

  test("renderWidget short-circuits if isSurveyRunning is already true", async () => {
    widget.setIsSurveyRunning(true);
    await widget.renderWidget(mockSurvey);
    expect(mockLogger.debug).toHaveBeenCalledWith("A survey is already running. Skipping.");
  });

  test("renderWidget handles multi-language and skip if no matching language", async () => {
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

    const mockSurveyNoDelay = {
      ...mockSurvey,
      delay: 0,
      languages: [
        { language: { code: "en" }, default: true, enabled: true },
        { language: { code: "fr" }, default: false, enabled: true },
      ],
    };

    widget.setIsSurveyRunning(false);
    window.formbricksSurveys = {
      ...createMockFormbricksSurveys(),
      resolveSurveyLanguage: vi.fn(() => null), // means "not available"
    };

    await widget.renderWidget(mockSurveyNoDelay);

    expect(mockLogger.debug).toHaveBeenCalledWith(
      `Survey "${mockSurvey.id}" is not available in specified language.`
    );
  });

  describe("browser language auto-selection", () => {
    const germanEnglishSurvey = (autoSelectLanguage: boolean): TWorkspaceStateSurvey => ({
      ...mockSurvey,
      delay: 0,
      autoSelectLanguage,
      languages: [
        { language: { code: "en-US" }, default: true, enabled: true },
        { language: { code: "de-DE" }, default: false, enabled: true },
      ],
    });

    const mockConfigWithLanguage = (language: string | undefined): void => {
      getInstanceConfigMock.mockReturnValue({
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
            data: { userId: "user_abc", displays: [], responses: [], lastDisplayAt: null, language },
          },
        }),
        update: vi.fn(),
      } as unknown as Config);
    };

    // Stands in for a surveys bundle that predates the resolver.
    const MISSING_RESOLVER = Symbol("missing-resolver");

    const renderWithResolver = async (
      survey: TWorkspaceStateSurvey,
      resolvedLanguage: string | null | typeof MISSING_RESOLVER
    ): Promise<NonNullable<Window["formbricksSurveys"]>> => {
      widget.setIsSurveyRunning(false);
      const formbricksSurveys = createMockFormbricksSurveys();
      if (resolvedLanguage === MISSING_RESOLVER) {
        delete formbricksSurveys.resolveSurveyLanguage;
      } else {
        vi.mocked(formbricksSurveys.resolveSurveyLanguage!).mockReturnValue(resolvedLanguage);
      }
      window.formbricksSurveys = formbricksSurveys;
      vi.useFakeTimers();
      try {
        await widget.renderWidget(survey);
        vi.advanceTimersByTime(0);
        return formbricksSurveys;
      } finally {
        vi.useRealTimers();
      }
    };

    beforeEach(() => {
      vi.mocked(getBrowserLanguageCodes).mockReturnValue(["de-DE", "en"]);
    });

    test("hands the browser languages to the resolver when no language is set and the survey opted in", async () => {
      mockConfigWithLanguage(undefined);
      const survey = germanEnglishSurvey(true);
      const formbricksSurveys = await renderWithResolver(survey, "de-DE");

      expect(formbricksSurveys.resolveSurveyLanguage).toHaveBeenCalledWith({
        languages: survey.languages,
        explicitLanguage: undefined,
        browserLanguages: ["de-DE", "en"],
        autoSelectLanguage: true,
        unmatchedExplicitLanguage: "skip",
      });
      expect(formbricksSurveys.renderSurvey).toHaveBeenCalledWith(
        expect.objectContaining({ languageCode: "de-DE" })
      );
    });

    test("does not read the browser languages when the survey did not opt in", async () => {
      mockConfigWithLanguage(undefined);
      const formbricksSurveys = await renderWithResolver(germanEnglishSurvey(false), "default");

      expect(getBrowserLanguageCodes).not.toHaveBeenCalled();
      expect(formbricksSurveys.resolveSurveyLanguage).toHaveBeenCalledWith(
        expect.objectContaining({ browserLanguages: [], autoSelectLanguage: false })
      );
      expect(formbricksSurveys.renderSurvey).toHaveBeenCalledWith(
        expect.objectContaining({ languageCode: "default" })
      );
    });

    test("skips cleanly when setLanguage() names a language the survey does not offer", async () => {
      mockConfigWithLanguage("fr");
      const shown = vi.fn();
      onFormbricksEvent("formbricks_survey_shown", shown);

      const formbricksSurveys = await renderWithResolver(germanEnglishSurvey(true), null);

      expect(formbricksSurveys.resolveSurveyLanguage).toHaveBeenCalledWith(
        expect.objectContaining({ explicitLanguage: "fr", unmatchedExplicitLanguage: "skip" })
      );
      expect(formbricksSurveys.renderSurvey).not.toHaveBeenCalled();
      expect(shown).not.toHaveBeenCalled();
      expect(mockLogger.debug).toHaveBeenCalledWith(
        `Survey "${mockSurvey.id}" is not available in specified language.`
      );

      // The skip released the running flag, so the next survey is not blocked behind it.
      mockLogger.debug.mockClear();
      await renderWithResolver(germanEnglishSurvey(true), "default");
      expect(mockLogger.debug).not.toHaveBeenCalledWith("A survey is already running. Skipping.");
    });

    test("skips resolution for a single-language survey", async () => {
      mockConfigWithLanguage("fr");
      const formbricksSurveys = await renderWithResolver({ ...mockSurvey, delay: 0 }, null);

      expect(formbricksSurveys.resolveSurveyLanguage).not.toHaveBeenCalled();
      expect(formbricksSurveys.renderSurvey).toHaveBeenCalledWith(
        expect.objectContaining({ languageCode: "default" })
      );
    });

    describe("with a surveys bundle that predates the resolver", () => {
      test("renders the default language when no language is set and the survey did not opt in", async () => {
        mockConfigWithLanguage(undefined);
        const formbricksSurveys = await renderWithResolver(germanEnglishSurvey(false), MISSING_RESOLVER);
        expect(getBrowserLanguageCodes).not.toHaveBeenCalled();
        expect(formbricksSurveys.renderSurvey).toHaveBeenCalledWith(
          expect.objectContaining({ languageCode: "default" })
        );
      });

      test("matches the browser languages exactly when no language is set and the survey opted in", async () => {
        mockConfigWithLanguage(undefined);
        const formbricksSurveys = await renderWithResolver(germanEnglishSurvey(true), MISSING_RESOLVER);
        expect(formbricksSurveys.renderSurvey).toHaveBeenCalledWith(
          expect.objectContaining({ languageCode: "de-DE" })
        );
      });

      test("falls back to the default language when no browser language matches exactly", async () => {
        mockConfigWithLanguage(undefined);
        vi.mocked(getBrowserLanguageCodes).mockReturnValue(["fr-FR", "de"]);
        const formbricksSurveys = await renderWithResolver(germanEnglishSurvey(true), MISSING_RESOLVER);
        expect(formbricksSurveys.renderSurvey).toHaveBeenCalledWith(
          expect.objectContaining({ languageCode: "default" })
        );
      });

      test("matches an explicit language by exact code, as the SDK did before", async () => {
        mockConfigWithLanguage("DE-de");
        const formbricksSurveys = await renderWithResolver(germanEnglishSurvey(true), MISSING_RESOLVER);
        expect(formbricksSurveys.renderSurvey).toHaveBeenCalledWith(
          expect.objectContaining({ languageCode: "de-DE" })
        );
      });

      test("skips an explicit language the survey does not offer", async () => {
        mockConfigWithLanguage("fr");
        const formbricksSurveys = await renderWithResolver(germanEnglishSurvey(true), MISSING_RESOLVER);
        expect(formbricksSurveys.renderSurvey).not.toHaveBeenCalled();
      });

      test("does not let a disabled language's alias shadow an enabled code", async () => {
        mockConfigWithLanguage("de");
        const survey: TWorkspaceStateSurvey = {
          ...germanEnglishSurvey(true),
          languages: [
            { language: { code: "en-US" }, default: true, enabled: true },
            { language: { code: "de-AT", alias: "de" }, default: false, enabled: false },
            { language: { code: "de" }, default: false, enabled: true },
          ],
        };
        const formbricksSurveys = await renderWithResolver(survey, MISSING_RESOLVER);
        expect(formbricksSurveys.renderSurvey).toHaveBeenCalledWith(
          expect.objectContaining({ languageCode: "de" })
        );
      });
    });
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

  test("prefetches when the renderer is incomplete and deduplicates subsequent calls", () => {
    const createElementSpy = vi.spyOn(document, "createElement");
    const appendChildSpy = vi.spyOn(document.head, "appendChild");

    window.formbricksSurveys = createMockFormbricksSurveys();
    widget.prefetchSurveysScript("https://fake.app");
    expect(appendChildSpy).not.toHaveBeenCalled();

    Object.assign(window, { formbricksSurveys: {} });
    widget.prefetchSurveysScript("https://fake.app");

    expect(createElementSpy).toHaveBeenCalledWith("link");
    expect(appendChildSpy).toHaveBeenCalledTimes(1);

    const linkEl = createElementSpy.mock.results[0].value as Record<string, string>;
    expect(linkEl.rel).toBe("prefetch");
    expect(linkEl.as).toBeUndefined();
    // The same URL the script loads, so that load reuses this fetch from the HTTP cache.
    expect(linkEl.href).toBe(`https://fake.app/js/surveys.umd.cjs?v=${RENDERER_HASH}`);

    // Second call should be a no-op (deduplication)
    widget.prefetchSurveysScript("https://fake.app");
    expect(appendChildSpy).toHaveBeenCalledTimes(1);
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

  describe("survey lifecycle via formbricks.on (ENG-1814)", () => {
    // The subscription surface over the same emits as the dataLayer transport: which renderer
    // callback maps to which event, the survey id it names, and the closed-once guard.
    const renderAndGetLifecycleCallbacks = async (): Promise<{
      onDisplayCreated: () => void;
      onResponseCreated: (responseId?: string) => void;
      onClose: () => void;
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
        onClose: () => void;
      };
    };

    beforeEach(() => {
      // Drop any survey an earlier test left on screen, then start from a subscriber-free registry.
      widget.closeSurvey();
      resetFormbricksEventSubscribers();
      delete (window as { dataLayer?: unknown }).dataLayer;
    });

    test("notifies formbricks_survey_shown subscribers when the survey renders, not when the display acks", async () => {
      const handler = vi.fn();
      onFormbricksEvent("formbricks_survey_shown", handler);

      const callbacks = await renderAndGetLifecycleCallbacks();

      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith({ surveyId: mockSurvey.id });

      // The display ack does its own bookkeeping; it must not report a second appearance.
      callbacks.onDisplayCreated();
      expect(handler).toHaveBeenCalledTimes(1);
    });

    test("notifies formbricks_response_submitted subscribers with the server-acked responseId", async () => {
      const handler = vi.fn();
      onFormbricksEvent("formbricks_response_submitted", handler);

      const callbacks = await renderAndGetLifecycleCallbacks();
      callbacks.onResponseCreated("resp_123");

      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith({
        surveyId: mockSurvey.id,
        responseId: "resp_123",
        finished: false,
      });
    });

    test("emits formbricks_survey_closed once — to subscribers AND the dataLayer — and not again on a repeated close", async () => {
      const handler = vi.fn();
      onFormbricksEvent("formbricks_survey_closed", handler);

      const callbacks = await renderAndGetLifecycleCallbacks();
      callbacks.onClose();

      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith({ surveyId: mockSurvey.id });
      // The same moment reaches GTM through the dataLayer transport, paired with the render's shown.
      const base = { workspaceId: null, surveyId: null, responseId: null, finished: null, action: null };
      expect(window.dataLayer).toEqual([
        { event: "formbricks_survey_shown", formbricks: { ...base, surveyId: mockSurvey.id } },
        { event: "formbricks_survey_closed", formbricks: { ...base, surveyId: mockSurvey.id } },
      ]);

      widget.closeSurvey();
      expect(handler).toHaveBeenCalledTimes(1);
      expect(window.dataLayer).toHaveLength(2);
    });

    test("each close names its own survey when a second one renders over the first", async () => {
      const handler = vi.fn();
      onFormbricksEvent("formbricks_survey_closed", handler);

      const surveyA = await renderAndGetLifecycleCallbacks();

      // What no-code-action.ts does when the SPA navigates away from a still-open pageView survey: a
      // fired timeout entry is never pruned, so the guard is released while A is still on screen and
      // the renderer appends a second container rather than replacing A's.
      widget.setIsSurveyRunning(false);
      vi.useFakeTimers();
      await widget.renderWidget({
        ...mockSurvey,
        id: "survey_B",
        delay: 0,
      });
      vi.advanceTimersByTime(0);
      vi.useRealTimers();

      const renderCalls = (getFormbricksSurveys().renderSurvey as Mock).mock.calls;
      const surveyB = renderCalls[renderCalls.length - 1][0] as { onClose: () => void };

      // Each close reports only its own survey: A's must not carry B's id, nor close B on its behalf.
      surveyA.onClose();
      expect(handler.mock.calls).toEqual([[{ surveyId: mockSurvey.id }]]);

      surveyB.onClose();
      expect(handler.mock.calls).toEqual([[{ surveyId: mockSurvey.id }], [{ surveyId: "survey_B" }]]);
    });

    test("a close landing after logout already tore the survey down still emits once", async () => {
      const handler = vi.fn();
      onFormbricksEvent("formbricks_survey_closed", handler);

      const callbacks = await renderAndGetLifecycleCallbacks();

      // tearDown on logout closes whatever is on screen without knowing which survey that is; the
      // renderer's own onClose still fires as the modal unmounts.
      widget.closeSurvey();
      callbacks.onClose();

      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith({ surveyId: mockSurvey.id });
    });

    test("emits nothing when closeSurvey runs with no survey on screen", () => {
      const handler = vi.fn();
      onFormbricksEvent("formbricks_survey_closed", handler);

      widget.closeSurvey();

      expect(handler).not.toHaveBeenCalled();
      expect(window.dataLayer).toBeUndefined();
    });

    test("renders and closes normally when no host has subscribed", async () => {
      const callbacks = await renderAndGetLifecycleCallbacks();

      expect(() => {
        callbacks.onDisplayCreated();
        callbacks.onResponseCreated("resp_123");
        callbacks.onClose();
      }).not.toThrow();
    });

    test("a throwing host handler does not break the survey it is reporting on", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      onFormbricksEvent("formbricks_survey_shown", () => {
        throw new Error("host blew up");
      });

      const callbacks = await renderAndGetLifecycleCallbacks();

      // The throw now lands while the widget is rendering, so the survey still has to reach the screen.
      expect(getFormbricksSurveys().renderSurvey).toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalled();

      expect(() => {
        callbacks.onDisplayCreated();
        callbacks.onClose();
      }).not.toThrow();
    });
  });

  describe("post-interaction segment refresh", () => {
    // Renders the widget and returns the interaction callbacks handed to renderSurvey, so each test can
    // trigger onDisplayCreated / onResponseCreated / onFinished directly and assert whether a refresh
    // (updateUserId + processUpdates through the UpdateQueue) was enqueued.
    const renderAndGetCallbacks = async ({
      userId,
      interactionRefresh,
    }: {
      userId: string | null;
      interactionRefresh?: { onDisplay: boolean; onResponse: boolean; onFinished: boolean };
    }): Promise<{
      onDisplayCreated: () => void;
      onResponseCreated: () => void;
      onFinished: () => void;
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
            data: { userId, contactId: "contact_abc", displays: [], responses: [], lastDisplayAt: null },
          },
        }),
        update: vi.fn(),
      };

      getInstanceConfigMock.mockReturnValue(mockConfigValue as unknown as Config);
      (filterSurveys as Mock).mockReturnValue([]);
      widget.setIsSurveyRunning(false);
      window.formbricksSurveys = createMockFormbricksSurveys();

      vi.useFakeTimers();
      await widget.renderWidget({
        ...mockSurvey,
        delay: 0,
        ...(interactionRefresh ? { interactionRefresh } : {}),
      });
      vi.advanceTimersByTime(0);
      vi.useRealTimers();

      return (getFormbricksSurveys().renderSurvey as Mock).mock.calls[0][0] as {
        onDisplayCreated: () => void;
        onResponseCreated: () => void;
        onFinished: () => void;
      };
    };

    test("refreshes on each interaction the survey's interactionRefresh enables", async () => {
      const callbacks = await renderAndGetCallbacks({
        userId: "user_abc",
        interactionRefresh: { onDisplay: true, onResponse: true, onFinished: true },
      });

      callbacks.onDisplayCreated();
      callbacks.onResponseCreated();
      callbacks.onFinished();

      expect(mockUpdateQueue.updateUserId).toHaveBeenCalledTimes(3);
      expect(mockUpdateQueue.updateUserId).toHaveBeenCalledWith("user_abc");
      expect(mockUpdateQueue.processUpdates).toHaveBeenCalledTimes(3);
    });

    test("skips every interaction when the survey has no interactionRefresh", async () => {
      const callbacks = await renderAndGetCallbacks({ userId: "user_abc" });

      callbacks.onDisplayCreated();
      callbacks.onResponseCreated();
      callbacks.onFinished();

      expect(mockUpdateQueue.updateUserId).not.toHaveBeenCalled();
      expect(mockUpdateQueue.processUpdates).not.toHaveBeenCalled();
    });

    test("skips the refresh for anonymous users even when interactionRefresh is enabled", async () => {
      const callbacks = await renderAndGetCallbacks({
        userId: null,
        interactionRefresh: { onDisplay: true, onResponse: true, onFinished: true },
      });

      callbacks.onDisplayCreated();
      callbacks.onResponseCreated();
      callbacks.onFinished();

      expect(mockUpdateQueue.updateUserId).not.toHaveBeenCalled();
      expect(mockUpdateQueue.processUpdates).not.toHaveBeenCalled();
    });

    test("interactionRefresh gates each event independently (seen-only → display only)", async () => {
      // Referenced only by a "have seen" filter, so only its display can change membership;
      // response/finish must not trigger a refresh.
      const callbacks = await renderAndGetCallbacks({
        userId: "user_abc",
        interactionRefresh: { onDisplay: true, onResponse: false, onFinished: false },
      });

      callbacks.onDisplayCreated();
      callbacks.onResponseCreated();
      callbacks.onFinished();

      expect(mockUpdateQueue.updateUserId).toHaveBeenCalledTimes(1);
      expect(mockUpdateQueue.processUpdates).toHaveBeenCalledTimes(1);
    });

    test("all-false interactionRefresh skips every event (survey referenced by nobody)", async () => {
      const callbacks = await renderAndGetCallbacks({
        userId: "user_abc",
        interactionRefresh: { onDisplay: false, onResponse: false, onFinished: false },
      });

      callbacks.onDisplayCreated();
      callbacks.onResponseCreated();
      callbacks.onFinished();

      expect(mockUpdateQueue.updateUserId).not.toHaveBeenCalled();
      expect(mockUpdateQueue.processUpdates).not.toHaveBeenCalled();
    });
  });
});
