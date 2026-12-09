import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { PUBLIC_API_SURVEY_NAME_PLACEHOLDER } from "@formbricks/types/js-constants";
import { selectPublicSurveyEmbeddedDataLinks } from "@/lib/embedded-data/survey-fields";
import { getIsCreativesEnabled } from "@/modules/ee/license-check/lib/utils";
import { transformPrismaSurvey } from "@/modules/survey/lib/utils";
import { resolveRespondentCustomCss } from "@/modules/survey/link/lib/respondent-custom-css";
import { getWorkspaceStateData } from "./data";

vi.mock("server-only", () => ({}));

// SDK_SURVEY_LIMIT as the instance configured it, unless a test overrides it (ENG-7865).
const sdkSurveyLimit = vi.hoisted(() => ({ override: undefined as number | undefined }));
vi.mock("@/lib/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/constants")>();
  return {
    ...actual,
    get SDK_SURVEY_LIMIT() {
      return sdkSurveyLimit.override ?? actual.SDK_SURVEY_LIMIT;
    },
  };
});
// Banner words come from the dashboard translator (getTranslate); its session-locale lookup is unused here.
vi.mock("@/lingodotdev/language", () => ({ getLocale: vi.fn() }));

// Mock dependencies
vi.mock("@formbricks/database", () => ({
  prisma: {
    workspace: {
      findUnique: vi.fn(),
    },
    survey: {
      findMany: vi.fn(),
    },
    // No upcoming creatives unless a test says otherwise.
    creative: {
      findMany: vi.fn(async () => []),
    },
    segment: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/getPublicUrl", () => ({
  getPublicDomain: () => "https://surveys.example.com",
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));

vi.mock("@/modules/storage/utils", () => ({
  resolveStorageUrlsInObject: vi.fn((obj) => obj),
}));

vi.mock("@/modules/survey/lib/utils", () => ({
  transformPrismaSurvey: vi.fn((survey) => survey),
}));

// A creative's CSS is compiled through the cache; here it is compiled on every call.
vi.mock("@/lib/cache", () => ({
  cache: { withCache: (fn: () => Promise<unknown>) => fn() },
}));

// The licence includes Creatives unless a test says otherwise (ENG-6602).
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsCreativesEnabled: vi.fn(async () => true) }));
vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  getWorkspaceContactDirectory: vi.fn(async () => ({ id: "directory-1", matchingKey: "email" })),
}));

// No custom CSS unless a test says otherwise (ENG-3552).
vi.mock("@/modules/survey/link/lib/respondent-custom-css", () => ({
  resolveRespondentCustomCss: vi.fn(async () => ({ surveys: new Map(), kits: new Map() })),
}));

const workspaceId = "cjld2cjxh0000qzrmn831i7rn";

/**
 * The fixtures below keep the theme and CSS on the workspace, as they read best. The database row has
 * them on the Workspace default kit, and each survey on its own kit (ADR-0067): here every survey uses
 * the workspace's default kit unless the fixture gives it a `brandKit`.
 */
const asDatabaseRow = (fixture: unknown) => {
  if (fixture === null) return null;
  const { styling, customCss, surveys, ...workspace } = fixture as {
    styling?: unknown;
    customCss?: unknown;
    surveys?: Array<Record<string, unknown>>;
  };
  return {
    ...workspace,
    defaultBrandKit: { styling, customCss: customCss ?? null },
    surveys: surveys?.map((survey) => ({ brandKit: { styling }, ...survey })),
  };
};

const mockWorkspaceRow = (fixture: unknown) =>
  vi.mocked(prisma.workspace.findUnique).mockResolvedValue(asDatabaseRow(fixture) as never);

const mockWorkspaceData = {
  id: workspaceId,
  appSetupCompleted: true,
  recontactDays: 30,
  clickOutsideClose: true,
  overlay: "none",
  placement: "bottomRight",
  organization: { inAppSurveyBranding: true },
  styling: { allowStyleOverwrite: false },
  actionClasses: [
    {
      id: "action-1",
      type: "code",
      name: "Test Action",
      key: "test-action",
      noCodeConfig: null,
    },
  ],
  surveys: [
    {
      id: "survey-1",
      name: "Test Survey",
      type: "app",
      status: "inProgress",
      welcomeCard: { enabled: false },
      questions: [],
      blocks: null,
      showLanguageSwitch: false,
      languages: [],
      endings: [],
      autoClose: null,
      styling: null,
      recaptcha: { enabled: false },
      segment: null,
      recontactDays: null,
      displayLimit: null,
      displayOption: "displayOnce",
      embeddedDataLinks: [],
      isBackButtonHidden: false,
      triggers: [],
      displayPercentage: null,
      delay: 0,
      workspaceOverwrites: null,
    },
  ],
  creatives: [],
};

describe("getWorkspaceStateData", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  test("should return environment state data when workspace exists", async () => {
    mockWorkspaceRow(mockWorkspaceData);

    const result = await getWorkspaceStateData(workspaceId);

    expect(result).toEqual({
      workspace: {
        id: workspaceId,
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

  describe("live app survey cap (ENG-7865)", () => {
    const sentSurveyCap = () => {
      const [{ select }] = vi.mocked(prisma.workspace.findUnique).mock.calls[0] as [
        { select: { surveys: { take: number } } },
      ];
      return select.surveys.take;
    };

    afterEach(() => {
      sdkSurveyLimit.override = undefined;
    });

    test("sends the 30 newest live app surveys when SDK_SURVEY_LIMIT is unset", async () => {
      mockWorkspaceRow(mockWorkspaceData);

      await getWorkspaceStateData(workspaceId);

      expect(sentSurveyCap()).toBe(30);
    });

    test("sends as many live app surveys as SDK_SURVEY_LIMIT allows", async () => {
      sdkSurveyLimit.override = 100;
      mockWorkspaceRow(mockWorkspaceData);

      await getWorkspaceStateData(workspaceId);

      expect(sentSurveyCap()).toBe(100);
    });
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
    // Invalid CUID should throw validation error
    await expect(getWorkspaceStateData("invalid-id")).rejects.toThrow();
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

/**
 * ENG-1838. Already-deployed SDK bundles on customer sites read `survey.variables` and
 * `survey.hiddenFields.fieldIds` straight off this payload, and we do not control when a customer
 * upgrades their embed. ENG-2404 dropped the columns those keys came from, so they are now derived
 * from the EmbeddedData rows by `transformPrismaSurvey` — which is why these cases run the real
 * transform rather than the identity mock the rest of this file uses.
 *
 * If the derivation ever stops, this fails: without it the payload would quietly stop carrying the
 * two keys and every old bundle in the wild would break silently.
 */
describe("legacy Embedded Data shape on the wire (ENG-1838)", () => {
  const ingested = (storageKey: string) => ({
    storageKey,
    embeddedData: {
      key: null,
      name: storageKey,
      source: "ingested",
      dataType: "string",
      defaultValue: null,
      locked: false,
    },
  });

  const surveyWithRows = {
    ...mockWorkspaceData.surveys[0],
    embeddedDataLinks: [
      {
        storageKey: "clx000000000000000000001",
        embeddedData: {
          key: null,
          name: "score",
          source: "computed",
          dataType: "number",
          defaultValue: 7,
          locked: false,
        },
      },
      ingested("utm_source"),
      ingested("plan"),
    ],
  };

  beforeEach(async () => {
    const actual = await vi.importActual<typeof import("@/modules/survey/lib/utils")>(
      "@/modules/survey/lib/utils"
    );
    vi.mocked(transformPrismaSurvey).mockImplementation(actual.transformPrismaSurvey);
  });

  test("the workspace-state payload still carries variables and hiddenFields, derived from the rows", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      surveys: [surveyWithRows],
    });

    const [survey] = (await getWorkspaceStateData(workspaceId)).surveys;

    expect(survey.variables).toEqual([
      { id: "clx000000000000000000001", name: "score", type: "number", value: 7 },
    ]);
    // In row order, which is the order the old bundle iterates `fieldIds` in.
    expect(survey.hiddenFields).toEqual({ enabled: true, fieldIds: ["utm_source", "plan"] });
  });

  test("a survey with no rows still carries both keys, empty", async () => {
    // An old bundle reads `hiddenFields.fieldIds` without a guard, so an absent key is a crash, not
    // "no hidden fields".
    mockWorkspaceRow(mockWorkspaceData);

    const [survey] = (await getWorkspaceStateData(workspaceId)).surveys;

    expect(survey.variables).toEqual([]);
    expect(survey.hiddenFields).toEqual({ enabled: false, fieldIds: [] });
  });
});

/**
 * ENG-3313: the custom overlay rides inside each survey object, because every SDK forwards the raw
 * survey JSON to `renderSurvey`. `workspaceSettings` is left as it was, so this is the only place the
 * new values reach the renderer.
 */
describe("custom overlay appearance on the wire (ENG-3313)", () => {
  test("a preset overlay carries no overlayAppearance key", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      overlay: "dark",
      overlayColor: null,
      overlayOpacity: null,
    });

    const [survey] = (await getWorkspaceStateData(workspaceId)).surveys;

    expect(survey).not.toHaveProperty("overlayAppearance");
  });

  test.each([
    ["no overlay with a leftover colour", { overlay: "none", overlayColor: "#ff0000", overlayOpacity: 40 }],
    ["a stored colour that does not parse", { overlay: "dark", overlayColor: "red", overlayOpacity: null }],
  ])("%s carries no overlayAppearance key", async (_, overlayFields) => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      ...overlayFields,
    });

    const [survey] = (await getWorkspaceStateData(workspaceId)).surveys;

    expect(survey).not.toHaveProperty("overlayAppearance");
  });

  test("a survey that does not override the overlay gets the workspace's custom values", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      overlay: "dark",
      overlayColor: "#ff0000",
      overlayOpacity: 40,
      surveys: [{ ...mockWorkspaceData.surveys[0], workspaceOverwrites: { placement: "center" } }],
    });

    const result = await getWorkspaceStateData(workspaceId);

    expect(result.surveys[0].overlayAppearance).toEqual({ color: "#ff0000", opacity: 40 });
    // The SDK still resolves the enum from here, so it must not change shape.
    expect(result.workspace.workspaceSettings).not.toHaveProperty("overlayColor");
    expect(result.workspace.workspaceSettings).not.toHaveProperty("overlayOpacity");

    const [call] = vi.mocked(prisma.workspace.findUnique).mock.calls;
    const { select } = call[0] as { select: Record<string, unknown> };
    expect(select.overlayColor).toBe(true);
    expect(select.overlayOpacity).toBe(true);
  });

  test("a survey that overrides the overlay uses its own values, never the workspace's", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      overlay: "dark",
      overlayColor: "#ff0000",
      overlayOpacity: 40,
      surveys: [
        {
          ...mockWorkspaceData.surveys[0],
          id: "custom-survey",
          workspaceOverwrites: { overlay: "light", overlayColor: null, overlayOpacity: 25 },
        },
        {
          ...mockWorkspaceData.surveys[0],
          id: "preset-survey",
          workspaceOverwrites: { overlay: "light" },
        },
      ],
    });

    const result = await getWorkspaceStateData(workspaceId);
    const byId = Object.fromEntries(result.surveys.map((survey) => [survey.id, survey]));

    expect(byId["custom-survey"].overlayAppearance).toEqual({ color: null, opacity: 25 });
    // Overriding the overlay with a preset drops the workspace's custom colour along with it.
    expect(byId["preset-survey"]).not.toHaveProperty("overlayAppearance");
  });
});

/**
 * ENG-3552: respondents get compiled custom CSS only — the workspace's once, in `workspaceSettings`,
 * each survey's in that survey — and nothing when there is none to deliver. The stored values carry the
 * editable source, so they must never reach the payload, whatever delivery decides.
 */
describe("custom CSS on the wire (ENG-3552)", () => {
  const storedWorkspaceCss = {
    light: { source: "/* workspace source */ .a { color: red }", compiled: "@layer fb-workspace {}" },
    dark: null,
    processorVersion: 1,
  };
  const storedSurveyCss = {
    light: null,
    dark: { source: "/* survey source */ .b { color: blue }", compiled: "@layer fb-survey-dark {}" },
    processorVersion: 1,
  };
  const workspaceWithCss = {
    ...mockWorkspaceData,
    organizationId: "org-1",
    customCss: storedWorkspaceCss,
    surveys: [
      { ...mockWorkspaceData.surveys[0], id: "styled", customCss: storedSurveyCss },
      { ...mockWorkspaceData.surveys[0], id: "plain", customCss: null },
    ],
  };

  test("sends the workspace CSS once in workspaceSettings and each survey's in that survey", async () => {
    mockWorkspaceRow(workspaceWithCss);
    vi.mocked(resolveRespondentCustomCss).mockResolvedValueOnce({
      workspace: { light: "@layer fb-workspace {}" },
      surveys: new Map([["styled", { dark: "@layer fb-survey-dark {}" }]]),
      kits: new Map(),
    });

    const result = await getWorkspaceStateData(workspaceId);
    const byId = Object.fromEntries(result.surveys.map((survey) => [survey.id, survey]));

    // Resolved from the stored values, with what decides whether each survey's own CSS applies.
    expect(resolveRespondentCustomCss).toHaveBeenCalledWith({
      workspaceCustomCss: storedWorkspaceCss,
      allowStyleOverwrite: false,
      surveys: [
        {
          id: "styled",
          customCss: storedSurveyCss,
          styling: mockWorkspaceData.surveys[0].styling,
          allowStyleOverwrite: false,
        },
        {
          id: "plain",
          customCss: null,
          styling: mockWorkspaceData.surveys[0].styling,
          allowStyleOverwrite: false,
        },
      ],
      kits: [],
    });
    expect(result.workspace.workspaceSettings.customCss).toEqual({ light: "@layer fb-workspace {}" });
    expect(byId.styled.customCss).toEqual({ dark: "@layer fb-survey-dark {}" });
    expect(byId.plain).not.toHaveProperty("customCss");
    expect(JSON.stringify(result)).not.toMatch(/source|processorVersion/);
    expect(prisma.workspace.findUnique).toHaveBeenCalledWith({
      where: { id: workspaceId },
      select: expect.objectContaining({
        organizationId: true,
        defaultBrandKit: { select: { styling: true, customCss: true } },
        surveys: expect.objectContaining({ select: expect.objectContaining({ customCss: true }) }),
      }),
    });
  });

  test("omits every customCss key when nothing is delivered (no CSS, withheld, or overrides off)", async () => {
    mockWorkspaceRow(workspaceWithCss);
    vi.mocked(resolveRespondentCustomCss).mockResolvedValueOnce({ surveys: new Map(), kits: new Map() });

    const result = await getWorkspaceStateData(workspaceId);

    expect(result.workspace.workspaceSettings).not.toHaveProperty("customCss");
    for (const survey of result.surveys) expect(survey).not.toHaveProperty("customCss");
    expect(JSON.stringify(result)).not.toMatch(/source|processorVersion/);
  });
});

/**
 * ENG-3994: creatives reach the SDK in the `@formbricks/creatives` payload shape, and every app survey
 * one of them opens as a popup travels with them, even outside the 30 newest app surveys and even with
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

  // Not among the 30 newest, and opened only by a creative: no trigger of its own.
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

  test("reads only creatives that are published, on, not archived, not ended, and open an Active survey", async () => {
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

  test("adds a popup Destination survey outside the 30 newest, with triggers: [] and the fields SDKs read", async () => {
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
