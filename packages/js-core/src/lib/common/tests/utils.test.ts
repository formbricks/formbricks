// utils.test.ts
import { beforeEach, describe, expect, test, vi } from "vitest";
import { mockSurveyId } from "@/lib/common/tests/__mocks__/config.mock";
import {
  diffInDays,
  filterSurveys,
  getCustomCss,
  getPageFont,
  getStyling,
  wrapThrows,
  wrapThrowsAsync,
} from "@/lib/common/utils";
import type {
  TUserState,
  TWorkspaceState,
  TWorkspaceStateSettings,
  TWorkspaceStateSurvey,
} from "@/types/config";

const mockSurveyId1 = "e3kxlpnzmdp84op9qzxl9olj";
const mockSurveyId2 = "qo9rwjmms42hoy3k85fp8vgu";
const mockSegmentId1 = "p6yrnz3s2tvoe5r0l28unq7k";
const mockSegmentId2 = "wz43zrxeddhb1uo9cicustar";

describe("utils.ts", () => {
  // ---------------------------------------------------------------------------------
  // diffInDays
  // ---------------------------------------------------------------------------------
  describe("diffInDays()", () => {
    test("calculates correct day difference", () => {
      const date1 = new Date("2023-01-01");
      const date2 = new Date("2023-01-05");
      expect(diffInDays(date1, date2)).toBe(4); // four days apart
    });

    test("handles negative differences (abs)", () => {
      const date1 = new Date("2023-01-10");
      const date2 = new Date("2023-01-05");
      expect(diffInDays(date1, date2)).toBe(5);
    });

    test("0 if same day", () => {
      const date = new Date("2023-01-01");
      expect(diffInDays(date, date)).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------------
  // wrapThrows
  // ---------------------------------------------------------------------------------
  describe("wrapThrows()", () => {
    test("returns ok on success", () => {
      const fn = vi.fn(() => "success");
      const wrapped = wrapThrows(fn);
      const result = wrapped();
      expect(result).toEqual({ ok: true, data: "success" });
    });

    test("returns err on error", () => {
      const fn = vi.fn(() => {
        throw new Error("Something broke");
      });
      const wrapped = wrapThrows(fn);
      const result = wrapped();
      expect(result).toMatchObject({ ok: false, error: { message: "Something broke" } });
    });

    test("passes arguments to wrapped function", () => {
      const fn = vi.fn((a: number, b: number) => a + b);
      const wrapped = wrapThrows(fn);
      const result = wrapped(2, 3);
      expect(result).toEqual({ ok: true, data: 5 });
      expect(fn).toHaveBeenCalledWith(2, 3);
    });

    test("handles async function", () => {
      const fn = vi.fn(async () => {
        await new Promise((r) => {
          setTimeout(r, 10);
        });
        return "async success";
      });
      const wrapped = wrapThrows(fn);
      const result = wrapped();
      expect(result).toEqual({ ok: true, data: expect.any(Promise) as Promise<unknown> });
    });
  });

  // ---------------------------------------------------------------------------------
  // wrapThrowsAsync
  // ---------------------------------------------------------------------------------
  describe("wrapThrowsAsync()", () => {
    test("returns ok on success", async () => {
      const fn = vi.fn(async (x: number) => {
        await new Promise((r) => {
          setTimeout(r, 10);
        });
        return x * 2;
      });

      const wrapped = wrapThrowsAsync(fn);

      const result = await wrapped(5);
      expect(result).toEqual({ ok: true, data: 10 });
    });

    test("returns err on error", async () => {
      const fn = vi.fn(async () => {
        await new Promise((r) => {
          setTimeout(r, 10);
        });
        throw new Error("Something broke");
      });
      const wrapped = wrapThrowsAsync(fn);

      const result = await wrapped();
      expect(result).toMatchObject({ ok: false, error: { message: "Something broke" } });
    });
  });

  // ---------------------------------------------------------------------------------
  // filterSurveys
  // ---------------------------------------------------------------------------------
  describe("filterSurveys()", () => {
    // We'll create a minimal workspace state
    let workspace: TWorkspaceState;
    let user: TUserState;
    const baseSurvey: Partial<TWorkspaceStateSurvey> = {
      id: mockSurveyId,
      displayOption: "displayOnce",
      displayLimit: 1,
      recontactDays: null,
      languages: [],
    };

    beforeEach(() => {
      workspace = {
        expiresAt: new Date(),
        data: {
          settings: {
            recontactDays: 7, // fallback if survey doesn't have it
            clickOutsideClose: false,
            overlay: "none",
            placement: "bottomRight",
            inAppSurveyBranding: true,
            styling: { allowStyleOverwrite: false },
          },
          surveys: [],
          actionClasses: [],
        },
      };
      user = {
        expiresAt: null,
        data: {
          userId: null,
          contactId: null,
          segments: [],
          displays: [],
          responses: [],
          lastDisplayAt: null,
        },
      };
    });

    test("returns no surveys if user has no segments and userId is set", () => {
      user.data.userId = "user_abc";
      // workspace has a single survey
      workspace.data.surveys = [
        { ...baseSurvey, id: mockSurveyId1, segment: { id: mockSegmentId1 } } as TWorkspaceStateSurvey,
      ];

      const result = filterSurveys(workspace, user);
      expect(result).toEqual([]); // no segments => none pass
    });

    test("returns surveys if user has no userId but displayOnce and no displays yet", () => {
      // userId is null => it won't segment filter
      workspace.data.surveys = [
        { ...baseSurvey, id: mockSurveyId1, displayOption: "displayOnce" } as TWorkspaceStateSurvey,
      ];

      const result = filterSurveys(workspace, user);
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe(mockSurveyId1);
    });

    test("skips surveys that already displayed if displayOnce is used", () => {
      workspace.data.surveys = [
        { ...baseSurvey, id: mockSurveyId1, displayOption: "displayOnce" } as TWorkspaceStateSurvey,
      ];
      user.data.displays = [{ surveyId: mockSurveyId1, createdAt: new Date() }];

      const result = filterSurveys(workspace, user);
      expect(result).toEqual([]);
    });

    test("skips surveys if user responded to them and displayOption=displayMultiple", () => {
      workspace.data.surveys = [
        { ...baseSurvey, id: mockSurveyId1, displayOption: "displayMultiple" } as TWorkspaceStateSurvey,
      ];
      user.data.responses = [mockSurveyId1];

      const result = filterSurveys(workspace, user);
      expect(result).toEqual([]);
    });

    test("handles displaySome logic with displayLimit", () => {
      workspace.data.surveys = [
        {
          ...baseSurvey,
          id: mockSurveyId1,
          displayOption: "displaySome",
          displayLimit: 2,
        } as TWorkspaceStateSurvey,
      ];
      // user has 1 display of s1
      user.data.displays = [{ surveyId: mockSurveyId1, createdAt: new Date() }];

      // No responses => so it's still allowed
      const result = filterSurveys(workspace, user);
      expect(result).toHaveLength(1);
    });

    test("filters out surveys if recontactDays not met", () => {
      // Suppose survey uses workspace fallback (7 days)
      workspace.data.surveys = [
        { ...baseSurvey, id: mockSurveyId1, displayOption: "displayOnce" } as TWorkspaceStateSurvey,
      ];
      // user last displayAt is only 3 days ago
      user.data.lastDisplayAt = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);

      const result = filterSurveys(workspace, user);
      expect(result).toHaveLength(0);
    });

    test("passes surveys if enough days have passed since lastDisplayAt", () => {
      // user last displayAt is 8 days ago
      user.data.lastDisplayAt = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);

      workspace.data.surveys = [
        {
          ...baseSurvey,
          id: mockSurveyId1,
          displayOption: "respondMultiple",
          recontactDays: null,
        } as TWorkspaceStateSurvey,
      ];
      const result = filterSurveys(workspace, user);
      expect(result).toHaveLength(1);
    });

    test("anonymous user: excludes segment-targeted surveys (new shape: hasFilters=true)", () => {
      workspace.data.surveys = [
        {
          ...baseSurvey,
          id: mockSurveyId1,
          segment: { id: mockSegmentId1, hasFilters: true },
          displayOption: "respondMultiple",
        } as TWorkspaceStateSurvey,
        {
          ...baseSurvey,
          id: mockSurveyId2,
          segment: { id: mockSegmentId2, hasFilters: false },
          displayOption: "respondMultiple",
        } as TWorkspaceStateSurvey,
      ];

      const result = filterSurveys(workspace, user);
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe(mockSurveyId2);
    });

    test("anonymous user: excludes segment-targeted surveys when cached payload uses legacy shape (filters array)", () => {
      // Simulates a localStorage payload written by an older SDK version that
      // still has `segment.filters` and no `hasFilters`. The defensive check
      // must fall back to the legacy shape so anonymous users don't receive
      // segment-targeted surveys.
      workspace.data.surveys = [
        {
          ...baseSurvey,
          id: mockSurveyId1,
          segment: { id: mockSegmentId1, filters: [{ type: "attribute", value: "plan" }] },
          displayOption: "respondMultiple",
        } as unknown as TWorkspaceStateSurvey,
        {
          ...baseSurvey,
          id: mockSurveyId2,
          segment: { id: mockSegmentId2, filters: [] },
          displayOption: "respondMultiple",
        } as unknown as TWorkspaceStateSurvey,
      ];

      const result = filterSurveys(workspace, user);
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe(mockSurveyId2);
    });

    test("filters by segment if userId is set and user has segments", () => {
      user.data.userId = "user_abc";
      user.data.segments = [mockSegmentId1];
      workspace.data.surveys = [
        {
          ...baseSurvey,
          id: mockSurveyId1,
          segment: { id: mockSegmentId1 },
          displayOption: "respondMultiple",
        } as TWorkspaceStateSurvey,
        {
          ...baseSurvey,
          id: mockSurveyId2,
          segment: { id: mockSegmentId2 },
          displayOption: "respondMultiple",
        } as TWorkspaceStateSurvey,
      ];

      const result = filterSurveys(workspace, user);
      // only the one that matches user's segment
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe(mockSurveyId1);
    });
  });

  // ---------------------------------------------------------------------------------
  // getCustomCss
  // ---------------------------------------------------------------------------------
  describe("getCustomCss()", () => {
    const workspaceCss = { light: "@layer fb-workspace {}" };
    const surveyCss = { light: "@layer fb-survey {}", dark: "@layer fb-survey-dark {}" };

    test.each([
      ["styling overwrite disabled", { allowStyleOverwrite: false }, null],
      ["survey overwrites the theme", { allowStyleOverwrite: true }, { overwriteThemeStyling: true }],
    ])("sends both scopes whatever the theme selection (%s)", (_, workspaceStyling, surveyStyling) => {
      const settings = {
        styling: workspaceStyling,
        customCss: workspaceCss,
      } as unknown as TWorkspaceStateSettings;
      const survey = { styling: surveyStyling, customCss: surveyCss } as unknown as TWorkspaceStateSurvey;

      expect(getCustomCss(settings, survey)).toEqual({ workspace: workspaceCss, survey: surveyCss });
    });

    test("leaves a scope the server did not send undefined", () => {
      const settings = { styling: { allowStyleOverwrite: true } } as unknown as TWorkspaceStateSettings;
      const survey = { customCss: surveyCss } as unknown as TWorkspaceStateSurvey;

      expect(getCustomCss(settings, survey)).toEqual({ workspace: undefined, survey: surveyCss });
    });

    test("renders the CSS of the survey's own brand kit instead of the workspace CSS", () => {
      const kitCss = { light: "@layer fb-workspace {/* other kit */}", dark: "@layer fb-workspace-dark {}" };
      const settings = { customCss: workspaceCss } as unknown as TWorkspaceStateSettings;
      const survey = { brandKitCustomCss: kitCss, customCss: surveyCss } as unknown as TWorkspaceStateSurvey;

      expect(getCustomCss(settings, survey)).toEqual({ workspace: kitCss, survey: surveyCss });
    });

    test("renders no kit CSS when the survey's brand kit has none, even if the workspace CSS exists", () => {
      const settings = { customCss: workspaceCss } as unknown as TWorkspaceStateSettings;
      const survey = { brandKitCustomCss: null } as unknown as TWorkspaceStateSurvey;

      expect(getCustomCss(settings, survey)).toEqual({ workspace: null, survey: undefined });
    });
  });

  // ---------------------------------------------------------------------------------
  // getStyling
  // ---------------------------------------------------------------------------------
  describe("getStyling()", () => {
    test("returns workspace styling if allowStyleOverwrite=false", () => {
      const settings = {
        styling: { allowStyleOverwrite: false, brandColor: { light: "#fff" } },
      } as TWorkspaceStateSettings;
      const survey = {
        styling: {
          overwriteThemeStyling: true,
          brandColor: { light: "#000" },
        },
      } as TWorkspaceStateSurvey;

      const result = getStyling(settings, survey);
      // should get workspace styling
      expect(result).toEqual(settings.styling);
    });

    test("returns workspace styling if allowStyleOverwrite=true but survey overwriteThemeStyling=false", () => {
      const settings = {
        styling: { allowStyleOverwrite: true, brandColor: { light: "#fff" } },
      } as TWorkspaceStateSettings;
      const survey = {
        styling: {
          overwriteThemeStyling: false,
          brandColor: { light: "#000" },
        },
      } as TWorkspaceStateSurvey;

      const result = getStyling(settings, survey);
      // should get workspace styling still
      expect(result).toEqual(settings.styling);
    });

    test("returns survey styling if allowStyleOverwrite=true and survey overwriteThemeStyling=true", () => {
      const settings = {
        styling: { allowStyleOverwrite: true, brandColor: { light: "#fff" } },
      } as TWorkspaceStateSettings;
      const survey = {
        styling: {
          overwriteThemeStyling: true,
          brandColor: { light: "#000" },
        },
      } as TWorkspaceStateSurvey;

      const result = getStyling(settings, survey);
      expect(result).toEqual(survey.styling);
    });

    // ENG-7659: a current server resolves the styling; the choice above is only for older servers.
    test("renders the server's resolved styling, whatever the flags say", () => {
      const settings = {
        styling: { allowStyleOverwrite: false, brandColor: { light: "#fff" } },
      } as TWorkspaceStateSettings;
      const resolvedStyling = { brandColor: { light: "#123456" } };
      const survey = {
        styling: { overwriteThemeStyling: true, brandColor: { light: "#000" } },
        resolvedStyling,
      } as TWorkspaceStateSurvey;

      expect(getStyling(settings, survey)).toBe(resolvedStyling);
    });
  });

  // ENG-3864: Page font is a workspace setting a survey's own styling can override.
  describe("getPageFont()", () => {
    const settings = (pageFont?: boolean, allowStyleOverwrite = true) =>
      ({ styling: { allowStyleOverwrite, pageFont } }) as TWorkspaceStateSettings;
    const survey = (styling: Record<string, unknown> | null) =>
      ({ styling }) as unknown as TWorkspaceStateSurvey;

    test("follows the workspace setting, which is off when it was never set", () => {
      expect(getPageFont(settings(true), survey(null))).toBe(true);
      expect(getPageFont(settings(), survey(null))).toBe(false);
    });

    test("a survey with its own styling overrides it", () => {
      expect(getPageFont(settings(true), survey({ overwriteThemeStyling: true, pageFont: false }))).toBe(
        false
      );
      expect(getPageFont(settings(false), survey({ overwriteThemeStyling: true, pageFont: true }))).toBe(
        true
      );
    });

    test("a survey's styling that predates the setting, or isn't applied, keeps the workspace's", () => {
      expect(getPageFont(settings(true), survey({ overwriteThemeStyling: true }))).toBe(true);
      expect(getPageFont(settings(true), survey({ overwriteThemeStyling: false, pageFont: false }))).toBe(
        true
      );
      expect(
        getPageFont(settings(true, false), survey({ overwriteThemeStyling: true, pageFont: false }))
      ).toBe(true);
    });

    test("follows the server's resolved styling when there is one (ENG-7659)", () => {
      const resolved = (resolvedStyling: Record<string, unknown>) =>
        ({
          styling: { overwriteThemeStyling: true, pageFont: true },
          resolvedStyling,
        }) as unknown as TWorkspaceStateSurvey;

      expect(getPageFont(settings(true, false), resolved({ pageFont: false }))).toBe(false);
      expect(getPageFont(settings(false, false), resolved({ pageFont: true }))).toBe(true);
      expect(getPageFont(settings(true, false), resolved({}))).toBe(true);
    });
  });
});
