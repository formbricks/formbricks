import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import { TActionClass } from "@formbricks/types/action-classes";
import { TJsWorkspaceStateSurvey, TJsWorkspaceStateWorkspaceSetting } from "@formbricks/types/js";
import { TSurvey } from "@formbricks/types/surveys/types";
import { cache } from "@/lib/cache";
import { WorkspaceStateData, getWorkspaceStateData } from "../data";

vi.mock("server-only", () => ({}));
// Banner words come from the dashboard translator (getTranslate); its session-locale lookup is unused here.
vi.mock("@/lingodotdev/language", () => ({ getLocale: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/utils/validate", () => ({ validateInputs: vi.fn() }));
vi.mock("@/modules/storage/utils", () => ({ resolveStorageUrlsInObject: vi.fn((obj: unknown) => obj) }));
vi.mock("@/modules/survey/lib/utils", () => ({ transformPrismaSurvey: vi.fn() }));

// Mock dependencies
vi.mock("@/lib/cache", () => ({
  cache: {
    get: vi.fn(),
    set: vi.fn(),
  },
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    workspace: {
      updateMany: vi.fn(),
    },
    project: {
      findUnique: vi.fn(),
    },
  },
}));
vi.mock("@formbricks/logger", () => ({
  logger: {
    debug: vi.fn(),
    error: vi.fn(),
  },
}));
vi.mock("../data");
// `./data` is auto-mocked, which still loads its imports; keep the custom CSS delivery chain and the
// licence check out of it.
vi.mock("@/modules/survey/link/lib/respondent-custom-css", () => ({ resolveRespondentCustomCss: vi.fn() }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsCreativesEnabled: vi.fn() }));
vi.mock("@/app/lib/api/api-backwards-compat", () => ({
  addLegacyProjectOverwritesToList: vi.fn((surveys: unknown[]) =>
    surveys.map((survey) => {
      const typedSurvey = survey as Record<string, unknown>;
      return {
        ...typedSurvey,
        projectOverwrites: typedSurvey.workspaceOverwrites ?? null,
      };
    })
  ),
  // Same contract as the real helper: an explicitly provided `project` is kept as it is.
  addLegacyProjectToEnvironmentState: vi.fn((data: Record<string, unknown>) =>
    "project" in data ? data : { ...data, project: data.workspace }
  ),
}));
vi.mock("@/lib/utils/validate", () => ({ validateInputs: vi.fn() }));
vi.mock("@/modules/storage/utils", () => ({ resolveStorageUrlsInObject: vi.fn((o: unknown) => o) }));
vi.mock("@/modules/survey/lib/utils", () => ({ transformPrismaSurvey: vi.fn((s: unknown) => s) }));
vi.mock("@/lib/constants", () => ({
  IS_FORMBRICKS_CLOUD: true,
  RECAPTCHA_SITE_KEY: "mock_recaptcha_site_key",
  RECAPTCHA_SECRET_KEY: "mock_recaptcha_secret_key",
  IS_RECAPTCHA_CONFIGURED: true,
  IS_PRODUCTION: true,
  ENTERPRISE_LICENSE_KEY: "mock_enterprise_license_key",
  POSTHOG_KEY: "phc_test_key",
}));

vi.mock("@/lib/posthog", () => ({
  capturePostHogEvent: vi.fn(),
}));

// Mock @formbricks/cache
vi.mock("@formbricks/cache", () => ({
  ErrorCode: {
    RedisConnectionError: "redis_connection_error",
    RedisOperationError: "redis_operation_error",
  },
  createCacheKey: {
    workspace: {
      state: vi.fn((workspaceId: string) => `fb:env:${workspaceId}:state`),
    },
  },
}));

export const workspaceId = "test-workspace-id";

export const mockWorkspace: TJsWorkspaceStateWorkspaceSetting = {
  id: workspaceId,
  recontactDays: 30,
  inAppSurveyBranding: true,
  placement: "bottomRight",
  clickOutsideClose: true,
  overlay: "none",
  styling: {
    allowStyleOverwrite: false,
  },
};

export const mockSurveys: TSurvey[] = [
  {
    id: "survey-app-inProgress",
    createdAt: new Date(),
    updatedAt: new Date(),
    name: "App Survey In Progress",
    type: "app",
    status: "inProgress",
    displayLimit: null,
    endings: [],
    followUps: [],
    isBackButtonHidden: false,
    isVerifyEmailEnabled: false,
    workspaceOverwrites: null,
    showLanguageSwitch: false,
    questions: [],
    displayOption: "displayOnce",
    recontactDays: null,
    autoClose: null,
    delay: 0,
    displayPercentage: null,
    autoComplete: null,
    singleUse: null,
    triggers: [],
    languages: [],
    pin: null,
    segment: null,
    styling: null,
    surveyClosedMessage: null,
    hiddenFields: { enabled: false },
    welcomeCard: { enabled: false, showResponseCount: false, timeToFinish: false },
    variables: [],
    createdBy: null,
    recaptcha: { enabled: false, threshold: 0.5 },
  } as unknown as TSurvey,
];

export const mockActionClasses = [
  {
    id: "action-1",
    createdAt: new Date(),
    updatedAt: new Date(),
    name: "Action 1",
    description: null,
    type: "code",
    noCodeConfig: null,
    workspaceId,
    key: "action1",
  },
] as unknown as TActionClass[];

export const mockWorkspaceStateData: WorkspaceStateData = {
  workspace: {
    id: workspaceId,
    organizationId: "mock-org-id",
    appSetupCompleted: true,
    workspaceSettings: mockWorkspace,
  },
  // The fixtures are full surveys; the state carries the respondent shape (compiled custom CSS only).
  surveys: mockSurveys as unknown as TJsWorkspaceStateSurvey[],
  actionClasses: mockActionClasses,
  creatives: [],
};

export const resetEnvironmentStateMocks = () => {
  vi.resetAllMocks();

  vi.mocked(cache.get).mockResolvedValue({ ok: true, data: null });
  vi.mocked(cache.set).mockResolvedValue({ ok: true, data: undefined });

  // Default mocks for successful retrieval
  vi.mocked(getWorkspaceStateData).mockResolvedValue(mockWorkspaceStateData);
  vi.mocked(prisma.workspace.updateMany).mockResolvedValue({ count: 1 });
};
