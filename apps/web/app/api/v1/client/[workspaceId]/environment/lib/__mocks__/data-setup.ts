import { vi } from "vitest";
import { prisma } from "@formbricks/database";

vi.mock("server-only", () => ({}));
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
      findMany: vi.fn(() => Promise.resolve([])),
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
  resolveStorageUrlsInObject: vi.fn(<T>(obj: T) => obj),
}));

vi.mock("@/modules/survey/lib/utils", () => ({
  transformPrismaSurvey: vi.fn(<T>(survey: T) => survey),
}));

// A creative's CSS is compiled through the cache; here it is compiled on every call.
vi.mock("@/lib/cache", () => ({
  cache: { withCache: (fn: () => Promise<unknown>) => fn() },
}));

// The licence includes Creatives unless a test says otherwise (ENG-6602).
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsCreativesEnabled: vi.fn(() => Promise.resolve(true)),
}));
vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  getWorkspaceContactDirectory: vi.fn(() => Promise.resolve({ id: "directory-1", matchingKey: "email" })),
}));

// No custom CSS unless a test says otherwise (ENG-3552).
vi.mock("@/modules/survey/link/lib/respondent-custom-css", () => ({
  resolveRespondentCustomCss: vi.fn(() => Promise.resolve({ surveys: new Map(), kits: new Map() })),
}));

export const workspaceId = "cjld2cjxh0000qzrmn831i7rn";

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

export const mockWorkspaceRow = (fixture: unknown) =>
  vi.mocked(prisma.workspace.findUnique).mockResolvedValue(asDatabaseRow(fixture) as never);

export const mockWorkspaceData = {
  id: workspaceId,
  organizationId: "org-1",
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
