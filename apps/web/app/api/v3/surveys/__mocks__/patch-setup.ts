import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import {
  getWorkspaceContactDirectory,
  getWorkspaceContactDirectoryId,
} from "@/modules/ee/contacts/lib/contact-directory";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import {
  isSurveySchedulingDue,
  normalizeSurveyScheduling,
  reconcileDueSurveySchedules,
} from "@/modules/survey/scheduling/lib/survey-scheduling";
import { ZV3CreateSurveyBody } from "../schemas";
import { areV3SurveyTargetingFiltersEqual, resolveV3ContactsEntitlement } from "../targeting";

vi.mock("server-only", () => ({}));

// ENG-3641: the processor contract and the plan gate; the save rules between them run for real.
vi.mock("@/modules/custom-css/processor", () => ({
  CUSTOM_CSS_PROCESSOR_VERSION: 3,
  processCustomCss: vi.fn(),
  normalizeCustomCssInput: (input: { light: string | null; dark: string | null } | null | undefined) => {
    const light = input?.light?.trim() ? input.light : null;
    const dark = input?.dark?.trim() ? input.dark : null;
    return light === null && dark === null ? null : { light, dark };
  },
}));
vi.mock("@/modules/custom-css/lib/access");
vi.mock("@/lib/cache", () => ({ cache: { del: vi.fn() } }));
vi.mock("@/modules/brand-kits/lib/authorization", () => ({ assertCanUseBrandKit: vi.fn() }));
// The in-transaction availability check runs against real PostgreSQL in kit-use.integration.test.ts.
vi.mock("@/modules/brand-kits/lib/kit-use", () => ({ lockBrandKitForUse: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: vi.fn() }));

vi.mock("@formbricks/database", () => {
  const mockPrisma = {
    language: {
      upsert: vi.fn(),
    },
    survey: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    segment: {
      update: vi.fn(),
      findUnique: vi.fn(),
    },
    // ENG-3994: the publish rule asks whether a creative opens the survey. None does unless a test says so.
    creative: {
      findFirst: vi.fn(() => Promise.resolve(null)),
    },
    // ENG-3944: a patch that sends blocks asks whether a response locks the survey's date orders.
    response: {
      findFirst: vi.fn(() => Promise.resolve(null)),
    },
    // ENG-1837: the patch reconciles the EmbeddedData rows in the same transaction as the survey
    // write, so the models the reconcile touches have to exist on the client.
    surveyEmbeddedData: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
    embeddedData: {
      findMany: vi.fn(),
      create: vi.fn(),
      deleteMany: vi.fn(),
      updateMany: vi.fn(),
    },
    // ENG-6934: a save that holds a matrix re-syncs its quotas' matrix conditions in the transaction.
    surveyQuota: {
      findMany: vi.fn(() => Promise.resolve([])),
      update: vi.fn(),
    },
    // Interactive transaction: run the callback with the mocked client as the tx client.
    $executeRaw: vi.fn(),
    $transaction: vi.fn((callback: (tx: typeof mockPrisma) => Promise<unknown>) => callback(mockPrisma)),
  };
  return { prisma: mockPrisma };
});

vi.mock("@/lib/survey/service", () => ({
  selectSurveyWithCustomCss: {
    id: true,
    customCss: true,
  },
}));

vi.mock("@/lib/actionClass/service", () => ({
  getActionClasses: vi.fn(),
}));

// The reconciliation itself is covered in lib/feedback-source/mapping-reconciliation.test.ts; here we only pin
// that this route runs it, since it writes blocks without going through updateSurveyInternal.
vi.mock("@/lib/feedback-source/mapping-reconciliation", () => ({
  scheduleFeedbackSourceReconciliation: vi.fn(),
}));

vi.mock("../saved-segment-targeting", () => ({
  assertV3SurveySegmentTarget: vi.fn(),
  lockV3SurveySegmentTarget: vi.fn(),
  detachV3SurveyToOwnSegment: vi.fn(),
  moveV3SurveyOwnSegment: vi.fn(),
  lockV3SurveyOwnSegmentAttributeKeys: vi.fn(),
}));

vi.mock("../targeting", async () => {
  const actual = await vi.importActual<typeof import("../targeting")>("../targeting");
  const { isOwnPrivateSegment } = await vi.importActual<typeof import("@/lib/survey/segment-ownership")>(
    "@/lib/survey/segment-ownership"
  );
  const mockFiltersEqual = vi.fn();
  return {
    setV3SurveySegmentFilters: vi.fn(),
    assertV3OwnSegmentNotNestedElsewhere: vi.fn(),
    areV3SurveyTargetingFiltersEqual: mockFiltersEqual,
    // The real decision for a saved segment; for filters, equality is read through the mock above, so a
    // test says "the filters changed" in one place.
    getV3SurveyTargetingChange: (
      survey: Parameters<typeof actual.getV3SurveyTargetingChange>[0],
      targeting: Parameters<typeof actual.getV3SurveyTargetingChange>[1]
    ): ReturnType<typeof actual.getV3SurveyTargetingChange> => {
      if (targeting && "segmentId" in targeting) return actual.getV3SurveyTargetingChange(survey, targeting);
      // Filters on a segment the survey doesn't own alone: the real decision (they detach it).
      if (targeting && survey.segment && !isOwnPrivateSegment(survey, survey.segment.id)) {
        return actual.getV3SurveyTargetingChange(survey, targeting);
      }
      const filters = targeting?.filters ?? [];
      return mockFiltersEqual(survey.segment?.filters ?? [], filters)
        ? { kind: "none" }
        : { kind: "filters", filters };
    },
    chargeV3SurveySegmentWrite: vi.fn(),
    assertV3SurveyTargetingFilterReferences: vi.fn(),
    resolveV3ContactsEntitlement: vi.fn(),
    V3SurveyTargetingChangedError: actual.V3SurveyTargetingChangedError,
    V3SurveyTargetingRateLimitedError: actual.V3SurveyTargetingRateLimitedError,
    V3_CONTACTS_NOT_ENABLED_MESSAGE: "Contact targeting is not enabled.",
  };
});

vi.mock("@/modules/ee/contacts/segments/lib/segments", () => ({
  deletePrivateSegmentIfUnused: vi.fn(),
}));

vi.mock("@/modules/ee/contacts/lib/contact-directory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-directory")>()),
  getWorkspaceContactDirectory: vi.fn(),
  getWorkspaceContactDirectoryId: vi.fn(),
}));

vi.mock("@/lib/organization/service", () => ({
  getOrganizationByWorkspaceId: vi.fn(),
}));

vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsQuotasEnabled: vi.fn(),
}));

vi.mock("@/modules/survey/lib/permission", () => ({
  getExternalUrlsPermission: vi.fn(),
}));

vi.mock("@/modules/survey/scheduling/lib/survey-scheduling", () => ({
  isSurveySchedulingDue: vi.fn(),
  normalizeSurveyScheduling: vi.fn(),
  reconcileDueSurveySchedules: vi.fn(),
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    withContext: vi.fn(() => ({
      error: vi.fn(),
      warn: vi.fn(),
    })),
  },
}));

export const workspaceId = "clxx1234567890123456789012";

export const createBody = ZV3CreateSurveyBody.parse({
  workspaceId,
  name: "Product Feedback",
  defaultLanguage: "en-US",
  metadata: {
    title: { "en-US": "Product Feedback" },
  },
  blocks: [
    {
      id: "clbk1234567890123456789012",
      name: "Main Block",
      elements: [
        {
          id: "satisfaction",
          type: "openText",
          headline: { "en-US": "What should we improve?" },
          required: true,
        },
      ],
    },
  ],
});

export const currentSurvey = {
  id: "clsv1234567890123456789012",
  workspaceId,
  createdAt: new Date("2026-04-21T10:00:00.000Z"),
  updatedAt: new Date("2026-04-21T10:00:00.000Z"),
  name: "Product Feedback",
  type: "link",
  createdBy: "user_1",
  status: "draft",
  displayOption: "displayOnce",
  autoClose: null,
  triggers: [],
  recontactDays: null,
  displayLimit: null,
  questions: [],
  welcomeCard: { enabled: false },
  blocks: createBody.blocks,
  endings: [],
  hiddenFields: { enabled: false },
  variables: [],
  followUps: [],
  delay: 0,
  publishOn: null,
  closeOn: null,
  autoComplete: null,
  workspaceOverwrites: null,
  styling: null,
  showLanguageSwitch: null,
  surveyClosedMessage: null,
  segment: null,
  singleUse: null,
  isVerifyEmailEnabled: false,
  recaptcha: null,
  isBackButtonHidden: false,
  isAutoProgressingEnabled: false,
  isCaptureIpEnabled: false,
  isAnonymizeResponsesEnabled: false,
  pin: null,
  displayPercentage: null,
  languages: [
    {
      language: {
        id: "cllangenus000000000000000",
        code: "en-US",
        alias: null,
        workspaceId,
        createdAt: new Date("2026-04-21T10:00:00.000Z"),
        updatedAt: new Date("2026-04-21T10:00:00.000Z"),
      },
      default: true,
      enabled: true,
    },
  ],
  metadata: createBody.metadata,
  slug: null,
  customHeadScripts: null,
  customHeadScriptsMode: null,
} as unknown as TSurvey;

export type TLanguageUpsertArgs = Parameters<typeof prisma.language.upsert>[0];
export type TLanguageUpsertReturn = ReturnType<typeof prisma.language.upsert>;
type TSurveyUpdateArgs = Parameters<typeof prisma.survey.update>[0];
export type TSurveyUpdateReturn = ReturnType<typeof prisma.survey.update>;

/**
 * What the post-reconcile re-read returns: the stored survey with the last update's data applied. The
 * update itself selects only the id — the re-read is what the route serializes.
 */
export const readBackUpdatedSurvey = (data: TSurveyUpdateArgs["data"] | undefined) => ({
  ...currentSurvey,
  name: data?.name ?? currentSurvey.name,
  status: data?.status ?? currentSurvey.status,
  metadata: data?.metadata ?? currentSurvey.metadata,
  welcomeCard: data?.welcomeCard ?? currentSurvey.welcomeCard,
  blocks: data?.blocks ?? currentSurvey.blocks,
  endings: data?.endings ?? currentSurvey.endings,
  closeOn: data?.closeOn ?? currentSurvey.closeOn,
  publishOn: data?.publishOn ?? currentSurvey.publishOn,
});
export const actionClass = {
  id: "claa1234567890123456789012",
  name: "Checkout Complete",
  description: null,
  type: "code" as const,
  key: "checkout_complete",
  noCodeConfig: null,
  workspaceId,
  createdAt: new Date("2026-04-21T10:00:00.000Z"),
  updatedAt: new Date("2026-04-21T10:00:00.000Z"),
};

export const appCurrentSurvey = {
  ...currentSurvey,
  type: "app",
  recontactDays: 7,
  triggers: [],
  segment: {
    id: "clsg1234567890123456789012",
    isPrivate: true,
    surveys: ["clsv1234567890123456789012"],
    filters: [],
  },
} as unknown as TSurvey;

export const attributeFilters = [
  {
    id: "clf01234567890123456789012",
    connector: null,
    resource: {
      id: "clf11234567890123456789012",
      root: { type: "attribute", contactAttributeKey: "plan" },
      qualifier: { operator: "equals" },
      value: "pro",
    },
  },
];
export const SHARED_SEGMENT_ID = "clsgshared0000000000000001";
export const actor = { enforced: true, isOrganizationAdmin: false, kind: "user", userId: "user_1" } as const;

export const resetPatchMocks = () => {
  vi.resetAllMocks();
  // The survey's segment sits in the workspace's own directory unless a test says otherwise.
  vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue("dir_1");
  vi.mocked(prisma.segment.findUnique).mockResolvedValue({ directoryId: "dir_1" } as never);
  vi.mocked(prisma.language.upsert).mockImplementation((args: TLanguageUpsertArgs): TLanguageUpsertReturn => {
    const workspaceIdCode = args.where.workspaceId_code;
    if (!workspaceIdCode) {
      throw new Error("Expected workspaceId_code upsert selector");
    }

    return Promise.resolve({
      id:
        workspaceIdCode.code === "en-US"
          ? "cllangenus000000000000000"
          : `cllang${workspaceIdCode.code.toLowerCase().replaceAll("-", "")}`,
      code: workspaceIdCode.code,
      alias: null,
      workspaceId: workspaceIdCode.workspaceId,
      createdAt: new Date("2026-04-21T10:00:00.000Z"),
      updatedAt: new Date("2026-04-21T10:00:00.000Z"),
    }) as TLanguageUpsertReturn;
  });
  vi.mocked(prisma.survey.update).mockImplementation(
    (): TSurveyUpdateReturn => Promise.resolve({ id: currentSurvey.id }) as unknown as TSurveyUpdateReturn
  );
  vi.mocked(prisma.survey.findUniqueOrThrow).mockImplementation((() =>
    Promise.resolve(
      readBackUpdatedSurvey(vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0].data)
    )) as unknown as typeof prisma.survey.findUniqueOrThrow);
  vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
  // ENG-1837: the patch reconciles the EmbeddedData rows in the same transaction as the survey
  // write, so the models that reconcile touches have to answer. Left as the real reconcile rather
  // than a module mock, so these tests keep proving it runs through the transaction's client.
  vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue([]);
  vi.mocked(prisma.surveyEmbeddedData.deleteMany).mockResolvedValue({ count: 0 });
  vi.mocked(prisma.surveyEmbeddedData.create).mockResolvedValue({} as never);
  vi.mocked(prisma.embeddedData.create).mockResolvedValue({ id: "ed_1" } as never);
  vi.mocked(prisma.embeddedData.deleteMany).mockResolvedValue({ count: 0 });
  vi.mocked(prisma.embeddedData.updateMany).mockResolvedValue({ count: 0 });
  vi.mocked(normalizeSurveyScheduling).mockImplementation(({ closeOn, publishOn }) => ({
    closeOn,
    publishOn,
  }));
  vi.mocked(isSurveySchedulingDue).mockReturnValue(false);
  vi.mocked(reconcileDueSurveySchedules).mockResolvedValue({
    closedCount: 0,
    publishedCount: 0,
    surveyUpdated: false,
  });
  vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({
    id: "org_1",
    name: "Organization",
    createdAt: new Date(),
    updatedAt: new Date(),
    billing: {
      limits: { monthly: { responses: 1000 }, workspaces: 1 },
      stripeCustomerId: null,
      usageCycleAnchor: null,
    },
    isAISmartToolsEnabled: false,
    whitelabel: undefined,
  });
  vi.mocked(getExternalUrlsPermission).mockResolvedValue(true);
  vi.mocked(getIsQuotasEnabled).mockResolvedValue(true);
  vi.mocked(getActionClasses).mockResolvedValue([]);
  vi.mocked(resolveV3ContactsEntitlement).mockResolvedValue({
    resolvedOrganizationId: "org_1",
    isContactsEnabled: true,
  });
  vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(true);
  vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({ id: "dir_1", matchingKey: "email" });
};
