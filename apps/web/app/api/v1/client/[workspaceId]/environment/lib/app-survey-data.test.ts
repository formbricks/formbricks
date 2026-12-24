import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { resolveRespondentCustomCss } from "@/modules/survey/link/lib/respondent-custom-css";
import { getAppSurveyData } from "./app-survey-data";
import { getWorkspaceStateData } from "./data";

vi.mock("server-only", () => ({}));
vi.mock("@/lingodotdev/language", () => ({ getLocale: vi.fn() }));

vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/getPublicUrl", () => ({ getPublicDomain: () => "https://surveys.example.com" }));
vi.mock("@/lib/cache", () => ({ cache: { withCache: (fn: () => Promise<unknown>) => fn() } }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsCreativesEnabled: vi.fn(() => Promise.resolve(false)),
}));
vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  getWorkspaceContactDirectory: vi.fn(() => Promise.resolve({ id: "directory-1", matchingKey: "email" })),
}));
// Storage keys become absolute URLs, so the test sees that both paths resolve them.
vi.mock("@/modules/storage/utils", () => ({
  resolveStorageUrlsInObject: vi.fn((obj: unknown): unknown =>
    JSON.parse(JSON.stringify(obj).replaceAll("/storage/", "https://cdn.example.com/storage/"))
  ),
}));
// Compiles each stored CSS to a marker naming whose it is, so the test sees which CSS reaches which survey.
vi.mock("@/modules/survey/link/lib/respondent-custom-css", () => ({
  resolveRespondentCustomCss: vi.fn(
    ({
      workspaceCustomCss,
      surveys,
      kits = [],
    }: {
      workspaceCustomCss: unknown;
      surveys: { id: string; customCss?: unknown }[];
      kits?: { id: string; customCss: unknown }[];
    }) =>
      Promise.resolve({
        ...(workspaceCustomCss ? { workspace: { light: "workspace-css" } } : {}),
        surveys: new Map(
          surveys
            .filter((survey) => survey.customCss)
            .map((survey) => [survey.id, { light: `${survey.id}-css` }])
        ),
        kits: new Map(kits.filter((kit) => kit.customCss).map((kit) => [kit.id, { light: `${kit.id}-css` }])),
      })
  ),
}));

const workspaceId = "cjld2cjxh0000qzrmn831i7rn";
const surveyId = "clsurveytarget00000000001";
const otherSurveyId = "clsurveyother000000000001";

const language = (code: string, isDefault = false) => ({
  default: isDefault,
  enabled: true,
  language: {
    id: `lang-${code}`,
    code,
    alias: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    workspaceId,
  },
});

const kitStyling = { allowStyleOverwrite: true, brandColor: { light: "#00aa55" } };

const surveyRow = (id: string, fields: Record<string, unknown> = {}) => ({
  id,
  welcomeCard: { enabled: false, fileUrl: "/storage/welcome.png" },
  questions: [],
  blocks: [],
  type: "app",
  showLanguageSwitch: true,
  autoSelectLanguage: false,
  languages: [language("en-US", true), language("de-DE")],
  endings: [],
  autoClose: null,
  keepEndingCardOpen: false,
  styling: { overwriteThemeStyling: true, brandColor: { light: "#123456" } },
  status: "inProgress",
  recaptcha: null,
  segment: null,
  recontactDays: null,
  displayLimit: null,
  displayOption: "displayOnce",
  embeddedDataLinks: [],
  isBackButtonHidden: false,
  isAutoProgressingEnabled: false,
  triggers: [{ actionClass: { name: "Checkout" } }],
  displayPercentage: null,
  delay: 0,
  showConditions: null,
  startLogic: null,
  workspaceOverwrites: { overlay: "dark", overlayColor: "#112233", overlayOpacity: 40 },
  customCss: { stored: true },
  brandKit: { id: "kit-default", styling: kitStyling, customCss: null },
  ...fields,
});

// The target survey uses everything a survey is built from: legacy language codes, a storage URL, a
// segment with filters, its own styling and CSS, another brand kit and a custom overlay. The other
// survey's segment targets everyone who finished it, so the target also carries a refresh gate.
const targetSurvey = surveyRow(surveyId, {
  segment: {
    id: "segment-target",
    filters: [
      {
        id: "f1",
        connector: null,
        resource: {
          id: "r1",
          root: { type: "attribute", contactAttributeKey: "plan" },
          qualifier: { operator: "equals" },
          value: "pro",
        },
      },
    ],
  },
  brandKit: { id: "kit-other", styling: kitStyling, customCss: { stored: true } },
});
const otherSurvey = surveyRow(otherSurveyId, {
  segment: {
    id: "segment-other",
    filters: [
      {
        id: "f2",
        connector: null,
        resource: {
          id: "r2",
          root: { type: "surveyInteraction" },
          qualifier: { operator: "haveCompleted" },
          value: { surveyScope: "specific", surveyIds: [surveyId], within: { amount: 1, unit: "months" } },
        },
      },
    ],
  },
});

const workspaceRow = {
  id: workspaceId,
  organizationId: "org-1",
  legacyEnvironmentId: "cllegacyenv00000000000001",
  appSetupCompleted: true,
  recontactDays: 7,
  clickOutsideClose: true,
  overlay: "none",
  overlayColor: null,
  overlayOpacity: null,
  placement: "bottomRight",
  organization: { inAppSurveyBranding: true },
  defaultBrandKitId: "kit-default",
  defaultBrandKit: { styling: kitStyling, customCss: { stored: true } },
  actionClasses: [],
  creatives: [],
};

type TFindUniqueArgs = { select: { surveys: { where: { id?: string } } } };

/** Serves the workspace with the surveys its query asks for, the way the database would. */
const serveWorkspace = (surveys: Record<string, unknown>[]) => {
  prisma.workspace.findUnique.mockImplementation(((args: TFindUniqueArgs) => {
    const { id } = args.select.surveys.where;
    return Promise.resolve({
      ...workspaceRow,
      surveys: id ? surveys.filter((survey) => survey.id === id) : surveys,
    });
  }) as never);
  prisma.survey.findMany.mockResolvedValue(
    surveys.map((survey) => ({ id: survey.id, segment: survey.segment })) as never
  );
};

describe("getAppSurveyData", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.segment.findMany.mockResolvedValue([]);
    prisma.creative.findMany.mockResolvedValue([]);
  });

  test("builds the survey exactly as the environment response carries it", async () => {
    serveWorkspace([otherSurvey, targetSurvey]);

    const environment = await getWorkspaceStateData(workspaceId);
    const fromEnvironment = environment.surveys.find((survey) => survey.id === surveyId);

    const survey = await getAppSurveyData(workspaceId, surveyId);

    expect(survey).toEqual(fromEnvironment);
    // The fixture reaches every part of the build, so the equality above compares something.
    expect(survey).toMatchObject({
      name: "[deprecated] survey name omitted from public API - will be removed soon",
      welcomeCard: { fileUrl: "https://cdn.example.com/storage/welcome.png" },
      segment: { id: "segment-target", hasFilters: true, environmentId: "cllegacyenv00000000000001" },
      resolvedStyling: expect.objectContaining({ brandColor: { light: "#123456" } }),
      customCss: { light: `${surveyId}-css` },
      brandKitCustomCss: { light: "kit-other-css" },
      overlayAppearance: { color: "#112233", opacity: 40 },
      interactionRefresh: { onDisplay: false, onResponse: false, onFinished: true },
    });
    expect(survey?.languages.map((surveyLanguage) => surveyLanguage.language.code)).toEqual([
      "en-US",
      "de-DE",
      "en",
      "de",
    ]);
  });

  // The workspace CSS SDK Core holds comes from a Targeting list that can predate a default-kit change.
  test("carries the CSS of a survey's default kit, which /environment leaves to the workspace CSS", async () => {
    const onDefaultKit = surveyRow(surveyId, {
      brandKit: { id: "kit-default", styling: kitStyling, customCss: { stored: true } },
    });
    serveWorkspace([onDefaultKit]);

    const environment = await getWorkspaceStateData(workspaceId);
    const survey = await getAppSurveyData(workspaceId, surveyId);

    expect(environment.surveys[0]).not.toHaveProperty("brandKitCustomCss");
    expect(survey).toMatchObject({ brandKitCustomCss: { light: "kit-default-css" } });
  });

  test("sends null for a default kit without CSS, so no other kit's CSS shows", async () => {
    serveWorkspace([surveyRow(surveyId)]);

    const survey = await getAppSurveyData(workspaceId, surveyId);

    expect(survey).toHaveProperty("brandKitCustomCss", null);
  });

  test("asks only for an in-progress app survey of the workspace", async () => {
    serveWorkspace([targetSurvey]);

    await getAppSurveyData(workspaceId, surveyId);

    expect(prisma.workspace.findUnique).toHaveBeenCalledWith({
      where: { id: workspaceId },
      select: expect.objectContaining({
        surveys: expect.objectContaining({
          where: { id: surveyId, type: "app", status: "inProgress", archivedAt: null },
        }),
      }),
    });
  });

  test("returns null when the workspace has no such live app survey", async () => {
    serveWorkspace([]);

    expect(await getAppSurveyData(workspaceId, surveyId)).toBeNull();
    expect(prisma.survey.findMany).not.toHaveBeenCalled();
    expect(resolveRespondentCustomCss).not.toHaveBeenCalled();
  });

  test("returns null for an unknown workspace", async () => {
    prisma.workspace.findUnique.mockResolvedValue(null);

    expect(await getAppSurveyData(workspaceId, surveyId)).toBeNull();
  });

  test("never compiles the workspace CSS, which the survey object doesn't carry", async () => {
    serveWorkspace([targetSurvey]);

    const survey = await getAppSurveyData(workspaceId, surveyId);

    expect(resolveRespondentCustomCss).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceCustomCss: null })
    );
    expect(JSON.stringify(survey)).not.toContain("workspace-css");
  });

  test("reads the refresh gate against a bounded set of the workspace's live app surveys", async () => {
    serveWorkspace([targetSurvey]);

    await getAppSurveyData(workspaceId, surveyId);

    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: { workspaceId, type: "app", status: "inProgress", archivedAt: null },
      orderBy: { createdAt: "desc" },
      take: 250,
      select: { id: true, segment: { select: { filters: true } } },
    });
  });
});
