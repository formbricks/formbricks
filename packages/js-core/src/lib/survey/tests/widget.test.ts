import { type Mock, type MockInstance, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { setAppearance } from "@/lib/common/appearance";
import { Config } from "@/lib/common/config";
import { onFormbricksEvent } from "@/lib/common/events";
import { Logger } from "@/lib/common/logger";
import type * as CommonUtils from "@/lib/common/utils";
import { filterSurveys, getBrowserLanguageCodes, shouldDisplayBasedOnPercentage } from "@/lib/common/utils";
import { mockSurvey } from "@/lib/survey/tests/__mocks__/widget.mock";
import * as widget from "@/lib/survey/widget";
import { type TWorkspaceStateSurvey } from "@/types/config";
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
  let getInstanceLoggerMock: MockInstance<() => Logger>;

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
});
