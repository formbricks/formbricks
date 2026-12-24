import { mockWorkspaceData, mockWorkspaceRow, workspaceId } from "./__mocks__/data-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { PUBLIC_API_SURVEY_NAME_PLACEHOLDER } from "@formbricks/types/js-constants";
import { selectPublicSurveyEmbeddedDataLinks } from "@/lib/embedded-data/survey-fields";
import { validateInputs } from "@/lib/utils/validate";
import { getWorkspaceStateData } from "./data";

describe("getWorkspaceStateData", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  // ENG-1067 back-compat: SDK clients match the display language by exact code, so alongside each
  // canonical region-tagged code we expose its bare legacy code for multi-language surveys.
  const buildLanguage = (code: string, isDefault = false) => ({
    default: isDefault,
    enabled: true,
    language: {
      id: `lang-${code}`,
      code,
      alias: null,
      createdAt: new Date("2024-01-01"),
      updatedAt: new Date("2024-01-01"),
      workspaceId,
    },
  });

  // Survey-interaction segment gate: per-survey `interactionRefresh`.
  const interactionSurvey = (id: string, operator: string, targetSurveyId: string) => ({
    ...mockWorkspaceData.surveys[0],
    id,
    segment: {
      id: `seg-${id}`,
      filters: [
        {
          id: "f1",
          connector: null,
          resource: {
            id: "r1",
            root: { type: "surveyInteraction" },
            qualifier: { operator },
            value: {
              surveyScope: "specific",
              surveyIds: [targetSurveyId],
              within: { amount: 1, unit: "months" },
            },
          },
        },
      ],
    },
  });

  test("should return environment state data when workspace exists", async () => {
    mockWorkspaceRow(mockWorkspaceData);

    const result = await getWorkspaceStateData(workspaceId);

    expect(result).toEqual({
      workspace: {
        id: workspaceId,
        organizationId: "org-1",
        appSetupCompleted: true,
        workspaceSettings: {
          id: workspaceId,
          recontactDays: 30,
          clickOutsideClose: true,
          overlay: "none",
          placement: "bottomRight",
          inAppSurveyBranding: true,
          styling: { allowStyleOverwrite: false },
        },
      },
      // `survey.name` is replaced with a back-compat placeholder; segment was
      // null in the mock so the sanitized segment stays null.
      surveys: [
        {
          ...mockWorkspaceData.surveys[0],
          name: PUBLIC_API_SURVEY_NAME_PLACEHOLDER,
          resolvedStyling: mockWorkspaceData.styling,
        },
      ],
      actionClasses: mockWorkspaceData.actionClasses,
      creatives: [],
    });

    expect(prisma.workspace.findUnique).toHaveBeenCalledWith({
      where: { id: workspaceId },
      select: expect.objectContaining({
        id: true,
        appSetupCompleted: true,
        recontactDays: true,
        actionClasses: expect.any(Object),
        surveys: expect.any(Object),
      }),
    });
  });

  // The assertion above compares against the shared constant, so it moves with any edit to it and
  // pins nothing. The text itself ships in an unauthenticated public API response, so changing it is
  // an API change and has to be deliberate: this literal is what such an edit must get past (ENG-2799).
  test("substitutes the exact placeholder text for every survey name", async () => {
    mockWorkspaceRow(mockWorkspaceData);

    const result = await getWorkspaceStateData(workspaceId);

    expect(result.surveys[0].name).toBe(
      "[deprecated] survey name omitted from public API - will be removed soon"
    );
  });

  /**
   * ENG-1845: this payload is the renderer's allow-list for app surveys. `getSurveyEmbeddedFields`
   * fails closed, so a select that loses the join is indistinguishable from a survey with no fields
   * — and every value passed through `setEmbeddedData` or `track({ hiddenFields })` would be silently
   * dropped instead of ingested. This is where that has to fail.
   */
  test("carries the Embedded Data join, which is the renderer's ingest allow-list", async () => {
    mockWorkspaceRow(mockWorkspaceData);

    await getWorkspaceStateData(workspaceId);

    const [{ select }] = vi.mocked(prisma.workspace.findUnique).mock.calls[0] as [
      { select: { surveys: { select: Record<string, unknown> } } },
    ];
    // The public selector, not the write-path one: this payload reaches anonymous SDK clients, and
    // the workspace-library row id is of no use to a renderer.
    expect(select.surveys.select.embeddedDataLinks).toEqual(selectPublicSurveyEmbeddedDataLinks);
  });

  test("carries the survey's language settings, which the SDK resolves the display language from", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      surveys: [{ ...mockWorkspaceData.surveys[0], autoSelectLanguage: true }],
    });

    const result = await getWorkspaceStateData(workspaceId);

    const [{ select }] = vi.mocked(prisma.workspace.findUnique).mock.calls[0] as [
      { select: { surveys: { select: Record<string, unknown> } } },
    ];
    expect(select.surveys.select).toEqual(
      expect.objectContaining({ showLanguageSwitch: true, autoSelectLanguage: true })
    );
    expect(result.surveys[0].autoSelectLanguage).toBe(true);
  });

  test("should throw ResourceNotFoundError when workspace is not found", async () => {
    mockWorkspaceRow(null);

    await expect(getWorkspaceStateData(workspaceId)).rejects.toThrow(ResourceNotFoundError);
    await expect(getWorkspaceStateData(workspaceId)).rejects.toThrow("workspace");
  });

  test("should throw DatabaseError on Prisma database errors", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("Connection failed", {
      code: "P2024",
      clientVersion: "5.0.0",
    });
    vi.mocked(prisma.workspace.findUnique).mockRejectedValue(prismaError);

    await expect(getWorkspaceStateData(workspaceId)).rejects.toThrow(DatabaseError);
    expect(logger.error).toHaveBeenCalled();
  });

  test("should rethrow unexpected errors", async () => {
    const unexpectedError = new Error("Unexpected error");
    vi.mocked(prisma.workspace.findUnique).mockRejectedValue(unexpectedError);

    await expect(getWorkspaceStateData(workspaceId)).rejects.toThrow("Unexpected error");
    expect(logger.error).toHaveBeenCalled();
  });

  test("should handle empty surveys array", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      surveys: [],
    });

    const result = await getWorkspaceStateData(workspaceId);

    expect(result.surveys).toEqual([]);
  });

  test("should handle empty actionClasses array", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      actionClasses: [],
    });

    const result = await getWorkspaceStateData(workspaceId);

    expect(result.actionClasses).toEqual([]);
  });

  test("should transform surveys using transformPrismaSurvey", async () => {
    const multipleSurveys = [
      ...mockWorkspaceData.surveys,
      {
        ...mockWorkspaceData.surveys[0],
        id: "survey-2",
        name: "Second Survey",
      },
    ];

    mockWorkspaceRow({
      ...mockWorkspaceData,
      surveys: multipleSurveys,
    });

    const result = await getWorkspaceStateData(workspaceId);

    expect(result.surveys).toHaveLength(2);
  });

  // The SDK renders this instead of choosing between the workspace and survey styling (ENG-7659).
  test.each([
    { allowStyleOverwrite: false, overwriteThemeStyling: true, expected: "workspace" },
    { allowStyleOverwrite: true, overwriteThemeStyling: false, expected: "workspace" },
    { allowStyleOverwrite: true, overwriteThemeStyling: true, expected: "survey" },
  ])(
    "sends the $expected styling as each survey's resolved styling (allowed=$allowStyleOverwrite, used=$overwriteThemeStyling)",
    async ({ allowStyleOverwrite, overwriteThemeStyling, expected }) => {
      const workspaceStyling = { allowStyleOverwrite, brandColor: { light: "#111111" } };
      const surveyStyling = { overwriteThemeStyling, brandColor: { light: "#222222" } };
      mockWorkspaceRow({
        ...mockWorkspaceData,
        styling: workspaceStyling,
        surveys: [{ ...mockWorkspaceData.surveys[0], styling: surveyStyling }],
      });

      const result = await getWorkspaceStateData(workspaceId);

      expect(result.surveys[0].resolvedStyling).toEqual(
        expected === "survey" ? surveyStyling : workspaceStyling
      );
      // The survey's own styling still goes out as stored, for SDKs that choose by themselves.
      expect(result.surveys[0].styling).toEqual(surveyStyling);
    }
  );

  test("should correctly map workspace properties to workspaceSettings", async () => {
    const customWorkspace = {
      ...mockWorkspaceData,
      recontactDays: 14,
      clickOutsideClose: false,
      overlay: "dark",
      placement: "center",
      organization: { inAppSurveyBranding: false },
      styling: { allowStyleOverwrite: true, brandColor: "#ff0000" },
    };

    mockWorkspaceRow(customWorkspace);

    const result = await getWorkspaceStateData(workspaceId);

    expect(result.workspace.workspaceSettings).toEqual({
      id: workspaceId,
      recontactDays: 14,
      clickOutsideClose: false,
      overlay: "dark",
      placement: "center",
      inAppSurveyBranding: false,
      styling: { allowStyleOverwrite: true, brandColor: "#ff0000" },
    });
  });

  test("should validate workspaceId input", async () => {
    const actual = await vi.importActual<typeof import("@/lib/utils/validate")>("@/lib/utils/validate");
    vi.mocked(validateInputs).mockImplementation(actual.validateInputs);
    // Invalid CUID should throw validation error
    await expect(getWorkspaceStateData("invalid-id")).rejects.toThrow("Validation failed: Invalid cuid2");
    expect(prisma.workspace.findUnique).not.toHaveBeenCalled();
  });

  test("should handle appSetupCompleted false", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      appSetupCompleted: false,
    });

    const result = await getWorkspaceStateData(workspaceId);

    expect(result.workspace.appSetupCompleted).toBe(false);
  });

  test("should not include organization in result", async () => {
    mockWorkspaceRow(mockWorkspaceData);

    const result = await getWorkspaceStateData(workspaceId);

    expect(result).not.toHaveProperty("organization");
  });

  test("appends bare legacy language codes for multi-language surveys", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      surveys: [
        {
          ...mockWorkspaceData.surveys[0],
          languages: [buildLanguage("en-US", true), buildLanguage("de-DE")],
        },
      ],
    });

    const result = await getWorkspaceStateData(workspaceId);
    const codes = result.surveys[0].languages.map((sl) => sl.language.code);

    // canonical entries stay first; bare legacy entries are appended
    expect(codes).toEqual(["en-US", "de-DE", "en", "de"]);
  });

  test("does not append legacy codes for single-language surveys", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      surveys: [{ ...mockWorkspaceData.surveys[0], languages: [buildLanguage("en-US", true)] }],
    });

    const result = await getWorkspaceStateData(workspaceId);
    const codes = result.surveys[0].languages.map((sl) => sl.language.code);

    expect(codes).toEqual(["en-US"]);
  });

  test("does not duplicate a bare code that a real language already uses", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      surveys: [
        {
          ...mockWorkspaceData.surveys[0],
          languages: [buildLanguage("en-US", true), buildLanguage("de-DE"), buildLanguage("de")],
        },
      ],
    });

    const result = await getWorkspaceStateData(workspaceId);
    const codes = result.surveys[0].languages.map((sl) => sl.language.code);

    // "de" already present → only "en" gets appended
    expect(codes).toEqual(["en-US", "de-DE", "de", "en"]);
  });

  test("appends real legacy aliases (not a region-strip) for alias-mapped codes", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      surveys: [
        {
          ...mockWorkspaceData.surveys[0],
          // fil-PH's legacy alias is "tl" (not "fil"); ak-GH has two aliases ("ak", "tw")
          languages: [buildLanguage("en-US", true), buildLanguage("fil-PH"), buildLanguage("ak-GH")],
        },
      ],
    });

    const result = await getWorkspaceStateData(workspaceId);
    const codes = result.surveys[0].languages.map((sl) => sl.language.code);

    expect(codes).toEqual(["en-US", "fil-PH", "ak-GH", "en", "tl", "ak", "tw"]);
  });

  test("attaches per-survey interactionRefresh for an interaction filter", async () => {
    // survey-B references survey-A via "have seen" → A gets onDisplay only; B (referenced by nobody) all-false.
    mockWorkspaceRow({
      ...mockWorkspaceData,
      surveys: [
        { ...mockWorkspaceData.surveys[0], id: "survey-A", segment: null },
        interactionSurvey("survey-B", "haveSeen", "survey-A"),
      ],
    });
    vi.mocked(prisma.segment.findMany).mockResolvedValue([] as never);

    const result = await getWorkspaceStateData(workspaceId);

    const byId = Object.fromEntries(result.surveys.map((s) => [s.id, s]));
    expect((byId["survey-A"] as { interactionRefresh?: unknown }).interactionRefresh).toEqual({
      onDisplay: true,
      onResponse: false,
      onFinished: false,
    });
    expect((byId["survey-B"] as { interactionRefresh?: unknown }).interactionRefresh).toEqual({
      onDisplay: false,
      onResponse: false,
      onFinished: false,
    });
  });

  test("resolves an interaction filter hidden inside a nested userIsIn segment", async () => {
    // survey-A's segment only references segment "seg-nested" (userIsIn); that segment holds the
    // "have completed survey-A" interaction leaf, so A must still be flagged onFinished.
    mockWorkspaceRow({
      ...mockWorkspaceData,
      surveys: [
        {
          ...mockWorkspaceData.surveys[0],
          id: "survey-A",
          segment: {
            id: "seg-a",
            filters: [
              {
                id: "f1",
                connector: null,
                resource: {
                  id: "r1",
                  root: { type: "segment", segmentId: "seg-nested" },
                  qualifier: { operator: "userIsIn" },
                  value: "seg-nested",
                },
              },
            ],
          },
        },
      ],
    });
    vi.mocked(prisma.segment.findMany).mockResolvedValue([
      {
        id: "seg-nested",
        filters: [
          {
            id: "f2",
            connector: null,
            resource: {
              id: "r2",
              root: { type: "surveyInteraction" },
              qualifier: { operator: "haveCompleted" },
              value: {
                surveyScope: "specific",
                surveyIds: ["survey-A"],
                within: { amount: 1, unit: "months" },
              },
            },
          },
        ],
      },
    ] as never);

    const result = await getWorkspaceStateData(workspaceId);

    expect((result.surveys[0] as { interactionRefresh?: unknown }).interactionRefresh).toEqual({
      onDisplay: false,
      onResponse: false,
      onFinished: true,
    });
    // Decision 24: a nested segment may be a shared one another workspace of the directory made.
    expect(prisma.segment.findMany).toHaveBeenCalledWith({
      where: { directoryId: "directory-1", OR: [{ isPrivate: false }, { workspaceId }] },
      select: { id: true, filters: true },
    });
  });

  test("distinguishes Simplified and Traditional Chinese (script preserved, not a bare 'zh')", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      surveys: [
        {
          ...mockWorkspaceData.surveys[0],
          languages: [buildLanguage("en-US", true), buildLanguage("zh-Hans-CN"), buildLanguage("zh-Hant-TW")],
        },
      ],
    });

    const result = await getWorkspaceStateData(workspaceId);
    const codes = result.surveys[0].languages.map((sl) => sl.language.code);

    // Each script keeps its own legacy aliases, so a deployed Chinese client matches whichever code it
    // holds: Simplified -> zh / zh-CN / zh-Hans, Traditional -> zh-Hant / zh-TW. A region-strip would have
    // emitted a single bare "zh" for both — which no Chinese client holds and can't tell the two apart.
    expect(codes).toEqual([
      "en-US",
      "zh-Hans-CN",
      "zh-Hant-TW",
      "en",
      "zh",
      "zh-CN",
      "zh-Hans",
      "zh-Hant",
      "zh-TW",
    ]);
  });
});
