import { mockWorkspaceData, mockWorkspaceRow, workspaceId } from "./__mocks__/data-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { PUBLIC_API_SURVEY_NAME_PLACEHOLDER } from "@formbricks/types/js-constants";
import { getIsCreativesEnabled } from "@/modules/ee/license-check/lib/utils";
import { resolveRespondentCustomCss } from "@/modules/survey/link/lib/respondent-custom-css";
import { getWorkspaceStateData } from "./data";

/**
 * ENG-3994: creatives reach the SDK in the `@formbricks/creatives` payload shape, and every app survey
 * one of them opens as a popup travels with them, even outside the newest app surveys sent and even with
 * no trigger of its own.
 */
describe("creatives on the wire (ENG-3994)", () => {
  const storedButton = {
    id: "creative-1",
    createdAt: new Date("2026-10-10T00:00:00.000Z"),
    type: "feedbackButton",
    content: { label: { "en-US": "Feedback" }, icon: null },
    styling: {
      position: { desktop: { edge: "right", offset: 50 }, phone: null },
      theme: {
        customStyles: false,
        backgroundColor: null,
        textColor: null,
        borderColor: null,
        borderRadius: null,
        fontWeight: null,
        fontSize: { desktop: null, phone: null },
        paddingX: { desktop: null, phone: null },
        paddingY: { desktop: null, phone: null },
      },
    },
    surveyId: "survey-1",
    linkUrl: null,
    popupId: null,
    showOn: "pageView",
    showConditions: null,
    displayPercentage: null,
    startAt: new Date("2026-10-20T02:00:00.000Z"),
    endAt: null,
    autoSelectLanguage: null,
    survey: { type: "app", languages: [], brandKit: { styling: mockWorkspaceData.styling } },
    triggers: [],
    languages: [{ default: true, enabled: true, language: { code: "en-US", alias: null } }],
  };

  // Not among the newest sent, and opened only by a creative: no trigger of its own.
  const olderCreativeOnlySurvey = {
    ...mockWorkspaceData.surveys[0],
    id: "older-survey",
    triggers: [],
    displayOption: "displayMultiple",
    autoSelectLanguage: false,
    languages: [],
    workspaceOverwrites: { placement: "center", overlay: "dark" },
  };

  test("sends the deliverable creatives in the SDK's shape, schedule as ISO times", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      creatives: [storedButton],
    });

    const result = await getWorkspaceStateData(workspaceId);

    expect(result.creatives).toEqual([
      {
        id: "creative-1",
        type: "feedbackButton",
        defaultLanguage: "en-US",
        languages: [{ default: true, enabled: true, language: { code: "en-US", alias: null } }],
        // One language each: nothing to match on the page.
        languageMatch: { keys: {}, bases: {} },
        surveyLanguageMatch: { keys: {}, bases: {} },
        autoSelectLanguage: false,
        style: {
          element: expect.objectContaining({ light: expect.any(Object), dark: expect.any(Object) }),
          button: null,
          pageFont: false,
          customCss: null,
        },
        content: { label: { "en-US": "Feedback" }, icon: null },
        position: { desktop: { edge: "right", offset: 50 }, phone: null },
        destination: { type: "survey", surveyId: "survey-1", opensAs: "popup" },
        showOn: "pageView",
        triggers: [],
        conditions: null,
        displayPercentage: null,
        startAt: "2026-10-20T02:00:00.000Z",
        endAt: null,
      },
    ]);
    // Its survey is already among the newest, so nothing more is read.
    expect(prisma.survey.findMany).not.toHaveBeenCalled();
  });

  test("reads only feedback buttons and banners that are published, on, not archived, not ended, open an Active survey and no Pop-up", async () => {
    mockWorkspaceRow(mockWorkspaceData);

    await getWorkspaceStateData(workspaceId);

    const [{ select }] = vi.mocked(prisma.workspace.findUnique).mock.calls[0] as [
      { select: { creatives: { where: Record<string, unknown>; take: number } } },
    ];
    const deliverable = {
      status: "inProgress",
      archivedAt: null,
      AND: [
        { OR: [{ endAt: null }, { endAt: { gt: expect.any(Date) } }] },
        { OR: [{ surveyId: null }, { survey: { is: { status: "inProgress", archivedAt: null } } }] },
      ],
      // ADR 0108: a Pop-up, or a creative that opens one, is never in `creatives`.
      type: { in: ["feedbackButton", "banner"] },
      popupId: null,
    };
    expect(select.creatives.where).toEqual({
      ...deliverable,
      OR: [{ startAt: null }, { startAt: { lte: expect.any(Date) } }],
    });
    expect(select.creatives.take).toBe(100);
    expect(prisma.creative.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId, ...deliverable, startAt: { gt: expect.any(Date) } },
        orderBy: [{ startAt: "asc" }, { createdAt: "desc" }],
      })
    );
  });

  // Bhagya's review of formbricks#9666: creatives scheduled for later must not crowd out one showing now.
  test("fills the capacity left by the creatives that can show now with the soonest upcoming, newest first", async () => {
    const showing = { ...storedButton, id: "showing", createdAt: new Date("2026-10-01T00:00:00.000Z") };
    const upcoming = {
      ...storedButton,
      id: "upcoming",
      createdAt: new Date("2026-10-20T00:00:00.000Z"),
      startAt: new Date("2099-01-01T00:00:00.000Z"),
    };
    mockWorkspaceRow({
      ...mockWorkspaceData,
      creatives: [showing],
    });
    vi.mocked(prisma.creative.findMany).mockResolvedValue([upcoming] as never);

    const result = await getWorkspaceStateData(workspaceId);

    expect(vi.mocked(prisma.creative.findMany).mock.calls[0][0]).toEqual(
      expect.objectContaining({ take: 99 })
    );
    expect(result.creatives.map(({ id }) => id)).toEqual(["upcoming", "showing"]);
  });

  test("reads no upcoming creatives when those that can show now fill the payload", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      creatives: Array.from({ length: 100 }, (_, index) => ({ ...storedButton, id: `showing-${index}` })),
    });

    const result = await getWorkspaceStateData(workspaceId);

    expect(prisma.creative.findMany).not.toHaveBeenCalled();
    expect(result.creatives).toHaveLength(100);
  });

  test("adds a popup Destination survey outside the newest sent, with triggers: [] and the fields SDKs read", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      creatives: [{ ...storedButton, surveyId: "older-survey" }],
    });
    vi.mocked(prisma.survey.findMany).mockResolvedValue([
      { brandKit: { styling: mockWorkspaceData.styling }, ...olderCreativeOnlySurvey },
    ] as never);

    const result = await getWorkspaceStateData(workspaceId);

    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["older-survey"] },
        workspaceId,
        type: "app",
        status: "inProgress",
        archivedAt: null,
      },
      select: (
        vi.mocked(prisma.workspace.findUnique).mock.calls[0][0] as {
          select: { surveys: { select: unknown } };
        }
      ).select.surveys.select,
    });
    expect(result.surveys.map((survey) => survey.id)).toEqual(["survey-1", "older-survey"]);
    expect(result.surveys[1]).toEqual(
      expect.objectContaining({
        triggers: [],
        displayOption: "displayMultiple",
        languages: [],
        workspaceOverwrites: { placement: "center", overlay: "dark" },
        name: PUBLIC_API_SURVEY_NAME_PLACEHOLDER,
      })
    );
  });

  test("leaves creatives, and the surveys only they open, out while the licence doesn't include Creatives", async () => {
    vi.mocked(getIsCreativesEnabled).mockResolvedValue(false);
    mockWorkspaceRow({
      ...mockWorkspaceData,
      organizationId: "org-1",
      creatives: [storedButton, { ...storedButton, id: "creative-2", surveyId: "older-survey" }],
    });

    const result = await getWorkspaceStateData(workspaceId);

    expect(getIsCreativesEnabled).toHaveBeenCalledWith("org-1");
    expect(result.creatives).toEqual([]);
    expect(result.surveys.map((survey) => survey.id)).toEqual(["survey-1"]);
    expect(prisma.survey.findMany).not.toHaveBeenCalled();
  });

  test("opens a link survey Destination at its public link, in a new tab", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      creatives: [
        {
          ...storedButton,
          surveyId: "link-survey",
          survey: { type: "link", languages: [], brandKit: { styling: mockWorkspaceData.styling } },
        },
      ],
    });

    const result = await getWorkspaceStateData(workspaceId);

    expect(result.creatives[0].destination).toEqual({
      type: "survey",
      surveyId: "link-survey",
      opensAs: "newTab",
      url: "https://surveys.example.com/s/link-survey",
    });
    expect(prisma.survey.findMany).not.toHaveBeenCalled();
  });

  /** ENG-7665: a creative's defaults come from the kit of the survey its Destination opens. */
  describe("style defaults from the brand kit", () => {
    const aeg = { allowStyleOverwrite: true, buttonBgColor: { light: "#b40000" } };
    const electrolux = { allowStyleOverwrite: true, buttonBgColor: { light: "#041e50" } };
    const workspaceDefault = { allowStyleOverwrite: true, buttonBgColor: { light: "#00aa55" } };

    const deliveredBackground = async (creative: Record<string, unknown>) => {
      mockWorkspaceRow({ ...mockWorkspaceData, styling: workspaceDefault, creatives: [creative] });
      const result = await getWorkspaceStateData(workspaceId);
      return result.creatives[0].style.element.light.backgroundColor;
    };

    test("a feedback button whose Destination survey uses AEG starts from AEG's colors", async () => {
      const background = await deliveredBackground({
        ...storedButton,
        survey: { type: "app", languages: [], brandKit: { styling: aeg } },
      });

      expect(background).toBe("#b40000");
    });

    test("a Destination survey on another kit gives that kit's colors", async () => {
      const background = await deliveredBackground({
        ...storedButton,
        survey: { type: "app", languages: [], brandKit: { styling: electrolux } },
      });

      expect(background).toBe("#041e50");
    });

    test("a creative that links to a page uses the Workspace default kit", async () => {
      const background = await deliveredBackground({
        ...storedButton,
        surveyId: null,
        linkUrl: "https://example.com/pricing",
        survey: null,
      });

      expect(background).toBe("#00aa55");
    });

    test("styling set on the creative itself still wins over its survey's kit", async () => {
      const background = await deliveredBackground({
        ...storedButton,
        styling: {
          ...storedButton.styling,
          theme: { ...storedButton.styling.theme, customStyles: true, backgroundColor: { light: "#123456" } },
        },
        survey: { type: "app", languages: [], brandKit: { styling: aeg } },
      });

      expect(background).toBe("#123456");
    });

    test("reads the Destination survey's kit styling with each creative", async () => {
      mockWorkspaceRow(mockWorkspaceData);

      await getWorkspaceStateData(workspaceId);

      const [[{ select }]] = vi.mocked(prisma.workspace.findUnique).mock.calls as unknown as [
        [{ select: { creatives: { select: { survey: { select: Record<string, unknown> } } } } }],
      ];
      expect(select.creatives.select.survey.select.brandKit).toEqual({ select: { styling: true } });
    });
  });

  test("names the actions that show a creative the way survey triggers do", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      creatives: [{ ...storedButton, showOn: "action", triggers: [{ actionClass: { name: "Checkout" } }] }],
    });

    const result = await getWorkspaceStateData(workspaceId);

    expect(result.creatives[0]).toEqual(
      expect.objectContaining({ showOn: "action", triggers: ["Checkout"] })
    );
  });

  /** ENG-4003: the SDK picks the language, with what the server knows filled in. */
  test("sends the creative's languages, its own browser-language setting and a banner's own words in each", async () => {
    const languages = [
      { default: true, enabled: true, language: { code: "en-US", alias: null } },
      { default: false, enabled: true, language: { code: "de-DE", alias: "de" } },
      { default: false, enabled: false, language: { code: "it-IT", alias: null } },
    ];
    const surveyLanguages = [
      { default: true, enabled: true, language: { code: "en-US", alias: null } },
      { default: false, enabled: true, language: { code: "fr-FR", alias: null } },
    ];
    const storedBanner = {
      ...storedButton,
      id: "banner-1",
      type: "banner",
      content: {
        message: { "en-US": [{ text: "Down tonight." }], "de-DE": [{ text: "Heute Nacht offline." }] },
        button: null,
        dismissible: true,
        accessibleName: null,
      },
      styling: {
        position: { desktop: { placement: "top", layout: "inPage" }, phone: null },
        theme: {
          customStyles: false,
          backgroundColor: null,
          textColor: null,
          borderColor: null,
          fontWeight: null,
          fontSize: { desktop: null, phone: null },
          paddingX: { desktop: null, phone: null },
          paddingY: { desktop: null, phone: null },
        },
      },
      surveyId: null,
      survey: null,
      languages,
      // Its own setting, though it opens no survey (ENG-6871).
      autoSelectLanguage: true,
    };
    mockWorkspaceRow({
      ...mockWorkspaceData,
      creatives: [
        {
          ...storedButton,
          autoSelectLanguage: false,
          survey: {
            type: "app",
            languages: surveyLanguages,
            brandKit: { styling: mockWorkspaceData.styling },
          },
          languages,
        },
        storedBanner,
      ],
    });

    const [button, banner] = (await getWorkspaceStateData(workspaceId)).creatives;

    expect(button).toEqual(
      expect.objectContaining({ defaultLanguage: "en-US", languages, autoSelectLanguage: false })
    );
    // Precomputed for the page: its own texts by code, alias or base language, its survey's skip
    // by the survey's languages; the disabled Italian is never matched.
    expect(button.languageMatch.keys).toMatchObject({ "de-de": "de-DE", de: "de-DE", "en-us": "default" });
    expect(button.languageMatch.bases).toMatchObject({ de: "de-DE", en: "default" });
    expect(button.languageMatch.keys).not.toHaveProperty("it-it");
    expect(button.surveyLanguageMatch?.keys).toMatchObject({ "fr-fr": "fr-FR" });
    expect(button.surveyLanguageMatch?.keys).not.toHaveProperty("de-de");
    expect(banner.surveyLanguageMatch).toBeNull();
    expect(banner).toEqual(
      expect.objectContaining({
        autoSelectLanguage: true,
        // Every language a visitor can get: the default and the enabled ones.
        labels: {
          siteNotice: { "en-US": "Site notice", "de-DE": expect.any(String) },
          dismiss: { "en-US": "Dismiss", "de-DE": expect.any(String) },
        },
      })
    );
  });

  test("leaves out a creative that could never show", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      creatives: [
        { ...storedButton, id: "opens-nothing", surveyId: null, survey: null },
        { ...storedButton, id: "no-action", showOn: "action", triggers: [] },
        { ...storedButton, id: "broken", content: { label: "not per language" } },
      ],
    });

    const result = await getWorkspaceStateData(workspaceId);

    expect(result.creatives).toEqual([]);
  });

  /** ENG-3998: the look arrives computed; the SDK only applies it. */
  describe("look", () => {
    const withCustomStyles = (theme: Record<string, unknown>) => ({
      ...storedButton,
      styling: {
        ...storedButton.styling,
        theme: { ...storedButton.styling.theme, customStyles: true, ...theme },
      },
    });

    test("comes from the Destination survey's kit, never from the survey's own styling", async () => {
      const kitStyling = { allowStyleOverwrite: true, buttonBgColor: { light: "#0b5394" }, pageFont: true };
      mockWorkspaceRow({
        ...mockWorkspaceData,
        styling: kitStyling,
        surveys: [
          {
            ...mockWorkspaceData.surveys[0],
            styling: { overwriteThemeStyling: true, buttonBgColor: { light: "#ff0000" } },
          },
        ],
        creatives: [
          { ...storedButton, survey: { ...storedButton.survey, brandKit: { styling: kitStyling } } },
        ],
      });

      const [creative] = (await getWorkspaceStateData(workspaceId)).creatives;

      expect(creative.style.element.light.backgroundColor).toBe("#0b5394");
      expect(creative.style.pageFont).toBe(true);
    });

    test("carries the creative's own CSS compiled for its shadow root, and never the workspace CSS", async () => {
      vi.mocked(resolveRespondentCustomCss).mockResolvedValue({
        workspace: { light: "#fbjs .workspace-rule{color:red!important}" },
        surveys: new Map(),
        kits: new Map(),
      });
      mockWorkspaceRow({
        ...mockWorkspaceData,
        creatives: [withCustomStyles({ customCss: { light: "span { color: #ff0000; }", dark: null } })],
      });

      const [creative] = (await getWorkspaceStateData(workspaceId)).creatives;

      expect(creative.style.customCss?.light).toContain(".fb-creative-button span{");
      expect(JSON.stringify(creative)).not.toMatch(/workspace-rule|#fbjs|span \{ color/);
    });

    test("leaves the CSS out while the creative's custom styles are off", async () => {
      mockWorkspaceRow({
        ...mockWorkspaceData,
        creatives: [
          {
            ...storedButton,
            styling: {
              ...storedButton.styling,
              theme: { ...storedButton.styling.theme, customCss: { light: "span{color:red}", dark: null } },
            },
          },
        ],
      });

      const [creative] = (await getWorkspaceStateData(workspaceId)).creatives;

      expect(creative.style.customCss).toBeNull();
    });
  });
});
