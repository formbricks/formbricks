import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import type { TCustomCssInput } from "@formbricks/types/custom-css";
import {
  AuthorizationError,
  DatabaseError,
  ResourceNotFoundError,
  TooManyRequestsError,
} from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  type TV3SurveyWriteReport,
  V3CustomCssInvalidError,
  V3CustomCssPlanRequiredError,
} from "@/app/api/v3/lib/custom-css";
import { getActionClasses } from "@/lib/actionClass/service";
import { cache } from "@/lib/cache";
import { scheduleFeedbackSourceReconciliation } from "@/lib/feedback-source/mapping-reconciliation";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { assertCanUseBrandKit } from "@/modules/brand-kits/lib/authorization";
import { BrandKitNotUsableError } from "@/modules/brand-kits/lib/kit-errors";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { getCustomCssPlanAllowed } from "@/modules/custom-css/lib/access";
import { processCustomCss } from "@/modules/custom-css/processor";
import {
  CONTACT_DIRECTORY_MISSING_MESSAGE,
  getWorkspaceContactDirectory,
  getWorkspaceContactDirectoryId,
} from "@/modules/ee/contacts/lib/contact-directory";
import { deletePrivateSegmentIfUnused } from "@/modules/ee/contacts/segments/lib/segments";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import {
  isSurveySchedulingDue,
  normalizeSurveyScheduling,
  reconcileDueSurveySchedules,
} from "@/modules/survey/scheduling/lib/survey-scheduling";
import { executeV3SurveyPatch } from "./patch";
import { patchV3Survey } from "./patch-entry";
import {
  V3SurveyArchivedError,
  V3SurveyBrandKitChangedError,
  V3SurveyStaleError,
} from "./patch-write-outcomes";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import {
  assertV3SurveySegmentTarget,
  detachV3SurveyToOwnSegment,
  lockV3SurveyOwnSegmentAttributeKeys,
  lockV3SurveySegmentTarget,
  moveV3SurveyOwnSegment,
} from "./saved-segment-targeting";
import { ZV3CreateSurveyBody } from "./schemas";
import {
  V3SurveyTargetingChangedError,
  V3SurveyTargetingRateLimitedError,
  areV3SurveyTargetingFiltersEqual,
  assertV3OwnSegmentNotNestedElsewhere,
  assertV3SurveyTargetingFilterReferences,
  chargeV3SurveySegmentWrite,
  resolveV3ContactsEntitlement,
  setV3SurveySegmentFilters,
} from "./targeting";
import { V3SurveyWritePermissionError } from "./write-permissions";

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
vi.mock("@/modules/custom-css/lib/access", () => ({
  CUSTOM_CSS_PLAN_REQUIRED_MESSAGE: "Adding or editing custom CSS requires the Scale plan.",
  getCustomCssPlanAllowed: vi.fn(),
}));
vi.mock("@/lib/cache", () => ({ cache: { del: vi.fn() } }));
vi.mock("@/modules/brand-kits/lib/authorization", () => ({ assertCanUseBrandKit: vi.fn() }));
// The in-transaction availability check runs against real PostgreSQL in kit-use.integration.test.ts.
vi.mock("@/modules/brand-kits/lib/kit-use", () => ({ lockBrandKitForUse: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: vi.fn() }));

vi.mock("@formbricks/database", () => {
  const prisma = {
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
    $transaction: vi.fn((callback: (tx: typeof prisma) => Promise<unknown>) => callback(prisma)),
  };
  return { prisma };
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

vi.mock("./saved-segment-targeting", () => ({
  assertV3SurveySegmentTarget: vi.fn(),
  lockV3SurveySegmentTarget: vi.fn(),
  detachV3SurveyToOwnSegment: vi.fn(),
  moveV3SurveyOwnSegment: vi.fn(),
  lockV3SurveyOwnSegmentAttributeKeys: vi.fn(),
}));

vi.mock("./targeting", async () => {
  const actual = await vi.importActual<typeof import("./targeting")>("./targeting");
  const { isOwnPrivateSegment } = await vi.importActual<typeof import("@/lib/survey/segment-ownership")>(
    "@/lib/survey/segment-ownership"
  );
  const areV3SurveyTargetingFiltersEqual = vi.fn();
  return {
    setV3SurveySegmentFilters: vi.fn(),
    assertV3OwnSegmentNotNestedElsewhere: vi.fn(),
    areV3SurveyTargetingFiltersEqual,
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
      return areV3SurveyTargetingFiltersEqual(survey.segment?.filters ?? [], filters)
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

const workspaceId = "clxx1234567890123456789012";

const createBody = ZV3CreateSurveyBody.parse({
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

const currentSurvey = {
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

const createExternalCtaBlock = () => ({
  ...createBody.blocks[0],
  elements: [
    {
      id: "external_cta",
      type: "cta" as const,
      headline: { "en-US": "Continue" },
      required: false,
      buttonExternal: true,
      buttonUrl: "https://example.com",
      ctaButtonLabel: { "en-US": "Open" },
    },
  ],
});

type TLanguageUpsertArgs = Parameters<typeof prisma.language.upsert>[0];
type TLanguageUpsertReturn = ReturnType<typeof prisma.language.upsert>;
type TSurveyUpdateArgs = Parameters<typeof prisma.survey.update>[0];
type TSurveyUpdateReturn = ReturnType<typeof prisma.survey.update>;

/**
 * What the post-reconcile re-read returns: the stored survey with the last update's data applied. The
 * update itself selects only the id — the re-read is what the route serializes.
 */
const readBackUpdatedSurvey = (data: TSurveyUpdateArgs["data"] | undefined) => ({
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

describe("patchV3Survey", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // The survey's segment sits in the workspace's own directory unless a test says otherwise.
    vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue("dir_1");
    vi.mocked(prisma.segment.findUnique).mockResolvedValue({ directoryId: "dir_1" } as never);
    vi.mocked(prisma.language.upsert).mockImplementation(
      (args: TLanguageUpsertArgs): TLanguageUpsertReturn => {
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
      }
    );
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
  });

  test("patches a name-only payload through v3 persistence", async () => {
    await patchV3Survey(
      currentSurvey,
      { name: "Start from scratch (MCP QA test renamed)" },
      { requestId: "req_qa", organizationId: "org_1" }
    );

    expect(prisma.survey.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: currentSurvey.id, archivedAt: null, purgingAt: null },
        data: expect.objectContaining({
          name: "Start from scratch (MCP QA test renamed)",
          metadata: currentSurvey.metadata,
        }),
      })
    );
  });

  describe("date order lock (ENG-3944)", () => {
    const dateBlock = (format: string) => ({
      id: "clbk1234567890123456789012",
      name: "Main Block",
      elements: [{ id: "birthday", type: "date", headline: { "en-US": "Birthday" }, required: true, format }],
    });
    const surveyWithDate = {
      ...currentSurvey,
      blocks: ZV3CreateSurveyBody.parse({
        workspaceId,
        name: "Product Feedback",
        defaultLanguage: "en-US",
        metadata: { title: { "en-US": "Product Feedback" } },
        blocks: [dateBlock("M-d-y")],
      }).blocks,
    };

    test("refuses a new date order once the survey has a response", async () => {
      vi.mocked(prisma.response.findFirst, { partial: true }).mockResolvedValueOnce({ id: "resp_1" });

      const patch = patchV3Survey(
        surveyWithDate,
        { blocks: [dateBlock("d-M-y")] },
        { requestId: "req_date", organizationId: "org_1" }
      );

      await expect(patch).rejects.toBeInstanceOf(V3SurveyReferenceValidationError);
      await expect(patch).rejects.toMatchObject({
        invalidParams: [expect.objectContaining({ code: "immutable_date_format" })],
      });
      expect(prisma.response.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { surveyId: surveyWithDate.id } })
      );
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("reads the responses through the caller's transaction", async () => {
      const txFindFirst = vi.fn().mockResolvedValue({ id: "resp_tx" });
      const tx = { ...prisma, response: { findFirst: txFindFirst } } as unknown as Prisma.TransactionClient;

      await expect(
        patchV3Survey(
          surveyWithDate,
          { blocks: [dateBlock("d-M-y")] },
          { requestId: "req_date", organizationId: "org_1", transaction: { tx, afterCommit: vi.fn() } }
        )
      ).rejects.toBeInstanceOf(V3SurveyReferenceValidationError);

      expect(txFindFirst).toHaveBeenCalledTimes(1);
      expect(prisma.response.findFirst).not.toHaveBeenCalled();
    });

    test("does not read responses for a patch without blocks", async () => {
      await patchV3Survey(
        surveyWithDate,
        { name: "Renamed" },
        { requestId: "req_date", organizationId: "org_1" }
      );

      expect(prisma.response.findFirst).not.toHaveBeenCalled();
    });
  });

  describe("brand kit (ENG-7670)", () => {
    const actor = { type: "apiKey", id: "clkey00000000000000000001" } as const;
    const storedKitId = "clkit00000000000000000001";
    const aegKitId = "clkit00000000000000000002";
    const surveyOnKit = { ...currentSurvey, brandKitId: storedKitId } as TSurvey;

    test("moves the survey to a kit usable in its workspace and drops the workspace's cached state", async () => {
      vi.mocked(cache.del).mockResolvedValue({ ok: true, data: undefined });

      await patchV3Survey(surveyOnKit, { brandKitId: aegKitId }, { organizationId: "org_1", actor });

      expect(assertCanUseBrandKit).toHaveBeenCalledWith({ actor, brandKitId: aegKitId, workspaceId });
      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ brandKit: { connect: { id: aegKitId } } }),
        })
      );
      expect(cache.del).toHaveBeenCalledWith([
        `fb:env:${workspaceId}:state`,
        `fb:env:${workspaceId}:targeting`,
      ]);
    });

    // ENG-7661: a kit answers 403/404 as other resources do, not 422.
    test.each([
      ["not available in the survey's workspace", new AuthorizationError("not available"), "not_available"],
      ["unknown or of another organization", new ResourceNotFoundError("BrandKit", aegKitId), "not_found"],
    ])("a kit %s is refused as not usable, and nothing is written", async (_case, error, reason) => {
      vi.mocked(assertCanUseBrandKit).mockRejectedValue(error);

      const patch = patchV3Survey(surveyOnKit, { brandKitId: aegKitId }, { organizationId: "org_1", actor });

      await expect(patch).rejects.toBeInstanceOf(BrandKitNotUsableError);
      await expect(patch).rejects.toMatchObject({ reason, brandKitId: aegKitId });
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("without an actor a kit change is refused", async () => {
      await expect(
        patchV3Survey(surveyOnKit, { brandKitId: aegKitId }, { organizationId: "org_1" })
      ).rejects.toBeInstanceOf(BrandKitNotUsableError);
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("sending the stored kit back is no change and needs no check", async () => {
      await patchV3Survey(
        surveyOnKit,
        { brandKitId: storedKitId, name: "Renamed" },
        { organizationId: "org_1", actor }
      );

      expect(assertCanUseBrandKit).not.toHaveBeenCalled();
      const data = vi.mocked(prisma.survey.update).mock.calls[0]?.[0].data;
      expect(data).not.toHaveProperty("brandKit");
      expect(data).toMatchObject({ name: "Renamed" });
      // The kept kit is the one the write lands on: another save that moved the survey makes it miss.
      expect(vi.mocked(prisma.survey.update).mock.calls[0]?.[0].where).toMatchObject({
        brandKitId: storedKitId,
      });
    });

    test("a patch that sends no kit doesn't hold the write to one", async () => {
      await patchV3Survey(surveyOnKit, { name: "Renamed" }, { organizationId: "org_1", actor });

      expect(vi.mocked(prisma.survey.update).mock.calls[0]?.[0].where).not.toHaveProperty("brandKitId");
    });

    test("answers a survey moved to another kit after the read with a conflict, not the other kit", async () => {
      vi.mocked(prisma.survey.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("no rows", { code: "P2025", clientVersion: "7" })
      );
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({
        updatedAt: surveyOnKit.updatedAt,
        archivedAt: null,
        segmentId: null,
        brandKitId: aegKitId,
      } as never);

      await expect(
        patchV3Survey(surveyOnKit, { brandKitId: storedKitId }, { organizationId: "org_1", actor })
      ).rejects.toBeInstanceOf(V3SurveyBrandKitChangedError);
    });

    test("a malformed kit id is refused before anything else", async () => {
      await expect(
        patchV3Survey(surveyOnKit, { brandKitId: "not-a-kit" }, { organizationId: "org_1", actor })
      ).rejects.toMatchObject({
        invalidParams: [expect.objectContaining({ name: "brandKitId" })],
      });
      expect(assertCanUseBrandKit).not.toHaveBeenCalled();
    });
  });

  test("writes a patched language setting and keeps the omitted one as stored", async () => {
    await patchV3Survey(
      { ...currentSurvey, showLanguageSwitch: true, autoSelectLanguage: null },
      { autoSelectLanguage: true },
      { requestId: "req_1", organizationId: "org_1" }
    );

    expect(prisma.survey.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ showLanguageSwitch: true, autoSelectLanguage: true }),
      })
    );
  });

  test("clears a stored language setting when the patch sets it to null", async () => {
    await patchV3Survey(
      { ...currentSurvey, autoSelectLanguage: true },
      { autoSelectLanguage: null },
      { requestId: "req_1", organizationId: "org_1" }
    );

    expect(prisma.survey.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ autoSelectLanguage: null }) })
    );
  });

  test("writes compatible legacy columns and returns the survey read back after the reconcile", async () => {
    await patchV3Survey(
      currentSurvey,
      { hiddenFields: { enabled: true, fieldIds: ["utm_source"] } },
      { requestId: "req_qa", organizationId: "org_1" }
    );

    expect(prisma.survey.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ hiddenFields: { enabled: true, fieldIds: ["utm_source"] } }),
      })
    );
    expect(vi.mocked(prisma.survey.findUniqueOrThrow).mock.invocationCallOrder[0]).toBeGreaterThan(
      vi.mocked(prisma.surveyEmbeddedData.create).mock.invocationCallOrder[0]
    );
  });

  /**
   * ENG-1837 made the EmbeddedData tables the read source of truth for definitions, so a patch that
   * moves `variables` / `hiddenFields` has to reconcile the rows in the same transaction — otherwise
   * recall, the logic engine, export columns and the response filters keep reading the pre-patch set.
   * v3 patch is the one write path that did not do this.
   */
  // ENG-6783: PATCH, the block routes and the MCP tools all end in patchV3Survey, so one test here
  // proves the lock stops the write for all of them (the cases live in prepare.test.ts).
  describe("published lock (ENG-6783)", () => {
    const publishedWithCode = {
      ...currentSurvey,
      status: "inProgress",
      blocks: currentSurvey.blocks.map((block) => ({
        ...block,
        elements: block.elements.map((element) => ({ ...element, code: "feedback" })),
      })),
    } as unknown as TSurvey;

    test("refuses to change a question code and does not write", async () => {
      const input = {
        blocks: [
          {
            id: publishedWithCode.blocks[0].id,
            name: "Main Block",
            elements: [
              {
                id: "satisfaction",
                type: "openText",
                headline: { "en-US": "What should we improve?" },
                required: true,
                code: "renamed",
              },
            ],
          },
        ],
      };

      await expect(
        patchV3Survey(publishedWithCode, input, { requestId: "req_lock_1", organizationId: "org_1" })
      ).rejects.toMatchObject({
        invalidParams: [expect.objectContaining({ code: "immutable_question_code" })],
      });
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });
  });

  describe("Embedded Data reconcile", () => {
    test("writes a row and a link for a variable the patch adds", async () => {
      await patchV3Survey(
        currentSurvey,
        { variables: [{ id: "clvar123456789012345678901", name: "score", type: "number", value: 7 }] },
        { requestId: "req_qa", organizationId: "org_1" }
      );

      expect(prisma.embeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            surveyId: currentSurvey.id,
            // Never the client payload's workspace — the stored survey's (ENG-1749).
            workspaceId: currentSurvey.workspaceId,
            name: "score",
            source: "computed",
            dataType: "number",
          }),
        })
      );
      expect(prisma.surveyEmbeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            surveyId: currentSurvey.id,
            // A variable is addressed by its cuid, which is what recall tokens and responses use.
            storageKey: "clvar123456789012345678901",
          }),
        })
      );
    });

    test("writes a row and a link for a hidden field the patch adds", async () => {
      await patchV3Survey(
        currentSurvey,
        { hiddenFields: { enabled: true, fieldIds: ["utm_source"] } },
        { requestId: "req_qa", organizationId: "org_1" }
      );

      expect(prisma.embeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ name: "utm_source", source: "ingested", dataType: "string" }),
        })
      );
      expect(prisma.surveyEmbeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ storageKey: "utm_source" }) })
      );
    });

    test("a patch that omits the fields keeps the survey's existing rows", async () => {
      // ENG-2412 moved the reconcile onto the patch document rather than the persisted row. That is
      // safe here because `prepareV3SurveyPatchInput` merges the patch over the current survey first,
      // so a body carrying only `name` still arrives with the survey's declared fields intact — this
      // asserts the two halves agree, since a raw read of the request body would unlink everything.
      vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValueOnce([
        {
          id: "link_1",
          storageKey: "utm_source",
          order: 0,
          embeddedData: {
            id: "ed_existing",
            surveyId: currentSurvey.id,
            // Local, so no library key and no lock — the two columns ENG-3228 added to this select.
            key: null,
            name: "utm_source",
            source: "ingested",
            dataType: "string",
            defaultValue: null,
            locked: false,
          },
        },
      ] as never);

      await patchV3Survey(
        { ...currentSurvey, hiddenFields: { enabled: true, fieldIds: ["utm_source"] } },
        { name: "Renamed" },
        { requestId: "req_qa", organizationId: "org_1" }
      );

      expect(prisma.surveyEmbeddedData.deleteMany).not.toHaveBeenCalled();
      expect(prisma.embeddedData.create).not.toHaveBeenCalled();
    });
  });

  // ENG-2064: this route writes blocks directly instead of going through updateSurveyInternal, so
  // without its own call a survey edited over the v3 API would leave its feedback-source mappings
  // stale — and the API is exactly the surface an automation changes questions from.
  test("reconciles feedback-source mappings against the persisted blocks", async () => {
    await patchV3Survey(
      currentSurvey,
      { name: "renamed via v3" },
      { requestId: "req_qa", organizationId: "org_1" }
    );

    // Pinned to the stored blocks rather than `expect.any(Array)`: this patch carries no `blocks` at
    // all, so reconciling against the request payload would pass `undefined` — which `expect.any(Array)`
    // would have caught, but so would any other array, including an empty one. The value is what
    // matters here, because reconciling an empty block list deletes every mapping the survey has.
    // The workspaceId is what scopes the deferred re-read of the survey to its tenant.
    expect(scheduleFeedbackSourceReconciliation).toHaveBeenCalledWith(
      currentSurvey.id,
      currentSurvey.workspaceId,
      // ENG-6782: the stored blocks now arrive coded, which is what the write carried.
      vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0].data.blocks
    );
    expect(currentSurvey.blocks.length).toBeGreaterThan(0);
  });

  // ENG-6845: inside a caller's transaction nothing is committed when the patch returns, so the
  // feedback-source reconciliation would diff mappings against blocks that may yet roll back.
  test("under a caller's transaction, writes through it and reconciles feedback sources only after it commits", async () => {
    const afterCommitEffects: Array<() => Promise<unknown>> = [];

    await executeV3SurveyPatch({
      currentSurvey,
      document: {
        name: "Renamed in the caller's transaction",
        status: currentSurvey.status,
        metadata: currentSurvey.metadata,
        defaultLanguage: "en-US",
        languages: [{ code: "en-US", enabled: true }],
        showLanguageSwitch: null,
        autoSelectLanguage: null,
        welcomeCard: currentSurvey.welcomeCard,
        blocks: currentSurvey.blocks,
        endings: currentSurvey.endings,
        startLogic: [],
        hiddenFields: currentSurvey.hiddenFields,
        variables: currentSurvey.variables,
      },
      languageRequests: [{ code: "en-US", default: true, enabled: true }],
      requestId: "req_outer_tx",
      transaction: {
        tx: prisma as unknown as Prisma.TransactionClient,
        afterCommit: (effect) => afterCommitEffects.push(effect),
      },
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.survey.update).toHaveBeenCalledTimes(1);
    expect(scheduleFeedbackSourceReconciliation).not.toHaveBeenCalled();

    expect(afterCommitEffects).toHaveLength(1);
    await afterCommitEffects[0]();
    expect(scheduleFeedbackSourceReconciliation).toHaveBeenCalledWith(
      currentSurvey.id,
      currentSurvey.workspaceId,
      expect.arrayContaining([expect.objectContaining({ id: currentSurvey.blocks[0].id })])
    );
  });

  test("patches metadata and hidden fields through v3 persistence", async () => {
    await patchV3Survey(
      currentSurvey,
      {
        metadata: {
          title: { "en-US": "MCP QA title" },
        },
        hiddenFields: { enabled: true, fieldIds: ["utm_source"] },
      },
      { requestId: "req_qa", organizationId: "org_1" }
    );

    expect(prisma.survey.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: {
            title: { default: "MCP QA title" },
          },
        }),
      })
    );
    // The hidden field has no column any more; it lands as a row.
    expect(prisma.surveyEmbeddedData.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ storageKey: "utm_source" }) })
    );
  });

  test("maps the prepared v3 patch onto the existing internal survey", async () => {
    await patchV3Survey(
      currentSurvey,
      {
        name: "Updated Feedback",
        metadata: {
          title: { "en-US": "Updated Feedback", "de-DE": "Aktualisiertes Feedback" },
        },
        languages: [{ code: "de-DE", enabled: true }],
        blocks: [
          {
            ...createBody.blocks[0],
            elements: [
              {
                ...createBody.blocks[0].elements[0],
                headline: {
                  "en-US": "What should we improve?",
                  "de-DE": "Was sollen wir verbessern?",
                },
              },
            ],
          },
        ],
      },
      { requestId: "req_1", organizationId: "org_1" }
    );

    expect(prisma.language.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId_code: { workspaceId, code: "de-DE" } },
        create: { workspaceId, code: "de-DE", alias: null },
      })
    );
    expect(prisma.survey.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: currentSurvey.id, archivedAt: null, purgingAt: null },
        data: expect.objectContaining({
          name: "Updated Feedback",
          metadata: {
            title: { default: "Updated Feedback", "de-DE": "Aktualisiertes Feedback" },
          },
          blocks: [
            expect.objectContaining({
              elements: [
                expect.objectContaining({
                  headline: { default: "What should we improve?", "de-DE": "Was sollen wir verbessern?" },
                }),
              ],
            }),
          ],
          languages: expect.objectContaining({
            create: [
              expect.objectContaining({
                default: false,
                enabled: true,
                languageId: "cllangdede",
              }),
            ],
            updateMany: expect.arrayContaining([
              expect.objectContaining({
                data: { default: true, enabled: true },
              }),
            ]),
          }),
        }),
      })
    );
    expect(getExternalUrlsPermission).not.toHaveBeenCalled();
  });

  test("removes languages that are no longer present in the v3 survey document", async () => {
    const currentSurveyWithGerman = {
      ...currentSurvey,
      languages: [
        ...currentSurvey.languages,
        {
          language: {
            id: "cllangdede",
            code: "de-DE",
            alias: null,
            workspaceId,
            createdAt: new Date("2026-04-21T10:00:00.000Z"),
            updatedAt: new Date("2026-04-21T10:00:00.000Z"),
          },
          default: false,
          enabled: true,
        },
      ],
    };

    await executeV3SurveyPatch({
      currentSurvey: currentSurveyWithGerman,
      document: {
        name: currentSurvey.name,
        status: currentSurvey.status,
        metadata: currentSurvey.metadata,
        defaultLanguage: "en-US",
        languages: [{ code: "en-US", enabled: true }],
        showLanguageSwitch: null,
        autoSelectLanguage: null,
        welcomeCard: currentSurvey.welcomeCard,
        blocks: currentSurvey.blocks,
        endings: currentSurvey.endings,
        hiddenFields: currentSurvey.hiddenFields,
        variables: currentSurvey.variables,
        startLogic: [],
      },
      languageRequests: [{ code: "en-US", default: true, enabled: true }],
      requestId: "req_1",
    });

    expect(prisma.survey.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          languages: expect.objectContaining({
            deleteMany: [{ languageId: "cllangdede" }],
          }),
        }),
      })
    );
  });

  test("carries stored codes over a replaced block by id and codes what is new (ENG-6782)", async () => {
    const storedElement = {
      id: "q-single",
      type: "multipleChoiceSingle",
      code: "age",
      headline: { default: "Age?" },
      required: true,
      choices: [
        { id: "c1", code: "1", label: { default: "Young" } },
        { id: "c2", code: "2", label: { default: "Old" } },
      ],
    };
    const replacedElement = {
      ...storedElement,
      code: undefined,
      choices: [
        { id: "c1", label: { default: "Young" } },
        { id: "c2", label: { default: "Old" } },
        { id: "c3", label: { default: "Ancient" } },
      ],
    };
    const newElement = { id: "q-new", type: "openText", headline: { default: "Why?" }, required: false };

    await executeV3SurveyPatch({
      currentSurvey: {
        ...currentSurvey,
        blocks: [{ id: "block-1", name: "Block 1", elements: [storedElement] }],
      } as unknown as TSurvey,
      document: {
        name: currentSurvey.name,
        status: currentSurvey.status,
        metadata: currentSurvey.metadata,
        defaultLanguage: "en-US",
        languages: [{ code: "en-US", enabled: true }],
        showLanguageSwitch: null,
        autoSelectLanguage: null,
        welcomeCard: currentSurvey.welcomeCard,
        blocks: [{ id: "block-1", name: "Block 1", elements: [replacedElement, newElement] }],
        endings: currentSurvey.endings,
        hiddenFields: currentSurvey.hiddenFields,
        variables: currentSurvey.variables,
        startLogic: [],
      } as unknown as Parameters<typeof executeV3SurveyPatch>[0]["document"],
      languageRequests: [{ code: "en-US", default: true, enabled: true }],
      requestId: "req_1",
    });

    const written = vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0].data.blocks as {
      elements: { id: string; code?: string; choices?: { code?: string }[] }[];
    }[];
    const [single, added] = written[0].elements;
    expect(single.code).toBe("age");
    expect(single.choices?.map((choice) => choice.code)).toEqual(["1", "2", "3"]);
    expect(added.code).toBe("q1");
  });

  test("writes the rules before the first question, and none as a database null (ENG-6932)", async () => {
    const rule = {
      id: "clrule12345678901234567890",
      conditions: { id: "clgrp123456789012345678901", connector: "and" as const, conditions: [] },
      actions: [{ id: "clact123456789012345678901", objective: "jumpToBlock" as const, target: "block-1" }],
    };
    const documentWith = (startLogic: (typeof rule)[]) =>
      ({
        name: currentSurvey.name,
        status: currentSurvey.status,
        metadata: currentSurvey.metadata,
        defaultLanguage: "en-US",
        languages: [{ code: "en-US", enabled: true }],
        showLanguageSwitch: null,
        autoSelectLanguage: null,
        welcomeCard: currentSurvey.welcomeCard,
        blocks: currentSurvey.blocks,
        endings: currentSurvey.endings,
        hiddenFields: currentSurvey.hiddenFields,
        variables: currentSurvey.variables,
        startLogic,
      }) as unknown as Parameters<typeof executeV3SurveyPatch>[0]["document"];

    for (const startLogic of [[rule], []]) {
      await executeV3SurveyPatch({
        currentSurvey: currentSurvey,
        document: documentWith(startLogic),
        languageRequests: [{ code: "en-US", default: true, enabled: true }],
        requestId: "req_1",
      });
    }

    const writes = vi.mocked(prisma.survey.update).mock.calls;
    expect(writes).toHaveLength(2);
    expect(writes[0][0].data.startLogic).toEqual([rule]);
    expect(writes[1][0].data.startLogic).toEqual(Prisma.DbNull);
  });

  test("rejects setting a non-draft status on an app survey with no triggers", async () => {
    await expect(
      executeV3SurveyPatch({
        currentSurvey: { ...currentSurvey, type: "app", triggers: [] },
        document: {
          name: currentSurvey.name,
          status: "inProgress",
          metadata: currentSurvey.metadata,
          defaultLanguage: "en-US",
          languages: [{ code: "en-US", enabled: true }],
          welcomeCard: currentSurvey.welcomeCard,
          blocks: currentSurvey.blocks,
          endings: currentSurvey.endings,
          hiddenFields: currentSurvey.hiddenFields,
          variables: currentSurvey.variables,
          startLogic: [],
        } as unknown as Parameters<typeof executeV3SurveyPatch>[0]["document"],
        languageRequests: [{ code: "en-US", default: true, enabled: true }],
        requestId: "req_1",
      })
    ).rejects.toBeInstanceOf(V3SurveyReferenceValidationError);
    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  test("publishes an app survey with no triggers while a creative opens it (ENG-3994)", async () => {
    vi.mocked(prisma.creative.findFirst).mockResolvedValueOnce({ id: "creative-1" } as never);
    vi.mocked(prisma.survey.update).mockResolvedValue({
      ...currentSurvey,
      type: "app",
      triggers: [],
    } as never);

    await executeV3SurveyPatch({
      currentSurvey: { ...currentSurvey, type: "app", triggers: [] },
      document: {
        name: currentSurvey.name,
        status: "inProgress",
        metadata: currentSurvey.metadata,
        defaultLanguage: "en-US",
        languages: [{ code: "en-US", enabled: true }],
        welcomeCard: currentSurvey.welcomeCard,
        blocks: currentSurvey.blocks,
        endings: currentSurvey.endings,
        hiddenFields: currentSurvey.hiddenFields,
        variables: currentSurvey.variables,
        startLogic: [],
      } as unknown as Parameters<typeof executeV3SurveyPatch>[0]["document"],
      languageRequests: [{ code: "en-US", default: true, enabled: true }],
      requestId: "req_1",
    });

    expect(prisma.creative.findFirst).toHaveBeenCalledWith({
      where: { surveyId: currentSurvey.id, workspaceId: currentSurvey.workspaceId, archivedAt: null },
      select: { id: true },
    });
    expect(prisma.survey.update).toHaveBeenCalled();
  });

  /**
   * ENG-1839. `PATCH /api/v3/surveys/*` and the MCP write path reach the survey through here, so the
   * guard has to sit at this boundary too — before the transaction, so a refusal is a validation
   * response rather than a rollback.
   */
  describe("reserved names for newly declared fields", () => {
    const documentFor = (overrides: Record<string, unknown>) =>
      ({
        name: currentSurvey.name,
        status: currentSurvey.status,
        metadata: currentSurvey.metadata,
        defaultLanguage: "en-US",
        languages: [{ code: "en-US", enabled: true }],
        welcomeCard: currentSurvey.welcomeCard,
        blocks: currentSurvey.blocks,
        endings: currentSurvey.endings,
        hiddenFields: currentSurvey.hiddenFields,
        variables: currentSurvey.variables,
        startLogic: [],
        ...overrides,
      }) as unknown as Parameters<typeof executeV3SurveyPatch>[0]["document"];

    test("rejects a patch that ADDS a hidden field named after a reserved field, and does not write", async () => {
      await expect(
        executeV3SurveyPatch({
          currentSurvey: currentSurvey,
          document: documentFor({ hiddenFields: { enabled: true, fieldIds: ["country"] } }),
          languageRequests: [{ code: "en-US", default: true, enabled: true }],
          requestId: "req_1",
        })
      ).rejects.toBeInstanceOf(V3SurveyReferenceValidationError);

      expect(prisma.survey.update).not.toHaveBeenCalled();
      // Runs before `ensureV3WorkspaceLanguages`: a rejected patch must not create a workspace language.
      expect(prisma.language.upsert).not.toHaveBeenCalled();
    });

    test("reports the refused name as a forbidden_identifier invalid param", async () => {
      const error = await executeV3SurveyPatch({
        currentSurvey: currentSurvey,
        document: documentFor({ hiddenFields: { enabled: true, fieldIds: ["country"] } }),
        languageRequests: [{ code: "en-US", default: true, enabled: true }],
        requestId: "req_1",
      }).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(V3SurveyReferenceValidationError);
      expect((error as V3SurveyReferenceValidationError).invalidParams).toEqual([
        expect.objectContaining({ name: "country", code: "forbidden_identifier", identifier: "country" }),
      ]);
    });

    test("rejects a variable named after a reserved field", async () => {
      await expect(
        executeV3SurveyPatch({
          currentSurvey: currentSurvey,
          document: documentFor({
            variables: [{ id: "clvar123456789012345678901", name: "browser", type: "text", value: "" }],
          }),
          languageRequests: [{ code: "en-US", default: true, enabled: true }],
          requestId: "req_1",
        })
      ).rejects.toBeInstanceOf(V3SurveyReferenceValidationError);

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("GRANDFATHER: a patch on a survey that ALREADY declares `country` succeeds and keeps the field", async () => {
      const grandfathered = {
        ...currentSurvey,
        hiddenFields: { enabled: true, fieldIds: ["country"] },
      } as TSurvey;

      await executeV3SurveyPatch({
        currentSurvey: grandfathered,
        document: documentFor({ hiddenFields: { enabled: true, fieldIds: ["country"] } }),
        languageRequests: [{ code: "en-US", default: true, enabled: true }],
        requestId: "req_1",
      });

      // Nothing is renamed or dropped: the field is written back exactly as it was, as a row.
      expect(prisma.surveyEmbeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ storageKey: "country" }) })
      );
    });

    test("GRANDFATHER: a grandfathered survey may still not ADD a second reserved name", async () => {
      await expect(
        executeV3SurveyPatch({
          currentSurvey: {
            ...currentSurvey,
            hiddenFields: { enabled: true, fieldIds: ["country"] },
          },
          document: documentFor({ hiddenFields: { enabled: true, fieldIds: ["country", "url"] } }),
          languageRequests: [{ code: "en-US", default: true, enabled: true }],
          requestId: "req_1",
        })
      ).rejects.toBeInstanceOf(V3SurveyReferenceValidationError);

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("accepts adding an ordinary new hidden field name", async () => {
      await executeV3SurveyPatch({
        currentSurvey: currentSurvey,
        document: documentFor({ hiddenFields: { enabled: true, fieldIds: ["team_size"] } }),
        languageRequests: [{ code: "en-US", default: true, enabled: true }],
        requestId: "req_1",
      });

      expect(prisma.survey.update).toHaveBeenCalled();
    });
  });

  test("reconciles due survey schedules without refetching when no schedule transition persisted", async () => {
    vi.mocked(isSurveySchedulingDue).mockReturnValue(true);
    vi.mocked(reconcileDueSurveySchedules).mockResolvedValue({
      closedCount: 0,
      publishedCount: 0,
      surveyUpdated: false,
    });

    const result = await patchV3Survey(
      currentSurvey,
      { name: "Updated Feedback" },
      { requestId: "req_1", organizationId: "org_1" }
    );

    expect(reconcileDueSurveySchedules).toHaveBeenCalledWith({
      logContext: {
        source: "v3-survey-patch",
        surveyId: currentSurvey.id,
        workspaceId,
      },
      surveyId: currentSurvey.id,
    });
    expect(prisma.survey.findUnique).not.toHaveBeenCalled();
    expect(result.name).toBe("Updated Feedback");
  });

  test("returns the refetched survey when schedule reconciliation persists a transition", async () => {
    vi.mocked(isSurveySchedulingDue).mockReturnValue(true);
    vi.mocked(reconcileDueSurveySchedules).mockResolvedValue({
      closedCount: 0,
      publishedCount: 1,
      surveyUpdated: true,
    });
    vi.mocked(prisma.survey.findUnique).mockResolvedValueOnce({
      ...currentSurvey,
      name: "Published Feedback",
      status: "inProgress",
    } as unknown as Awaited<ReturnType<typeof prisma.survey.findUnique>>);

    const result = await patchV3Survey(
      currentSurvey,
      { name: "Updated Feedback" },
      { requestId: "req_1", organizationId: "org_1" }
    );

    expect(prisma.survey.findUnique).toHaveBeenCalledWith({
      where: { id: currentSurvey.id },
      select: { id: true, customCss: true },
    });
    expect(result.name).toBe("Published Feedback");
    expect(result.status).toBe("inProgress");
  });

  test("throws not found when schedule reconciliation updates a survey that cannot be refetched", async () => {
    vi.mocked(isSurveySchedulingDue).mockReturnValue(true);
    vi.mocked(reconcileDueSurveySchedules).mockResolvedValue({
      closedCount: 1,
      publishedCount: 0,
      surveyUpdated: true,
    });
    vi.mocked(prisma.survey.findUnique).mockResolvedValueOnce(null);

    await expect(
      patchV3Survey(
        currentSurvey,
        { name: "Updated Feedback" },
        { requestId: "req_1", organizationId: "org_1" }
      )
    ).rejects.toThrow(ResourceNotFoundError);
  });

  test("maps Prisma persistence errors to database errors", async () => {
    // Any code but P2025, which the compare-and-set now resolves by re-reading the row.
    vi.mocked(prisma.survey.update).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Survey update failed", {
        code: "P2002",
        clientVersion: "test",
      })
    );

    await expect(
      patchV3Survey(
        currentSurvey,
        { name: "Updated Feedback" },
        { requestId: "req_1", organizationId: "org_1" }
      )
    ).rejects.toThrow(DatabaseError);
  });

  test("rethrows unknown persistence errors", async () => {
    const unknownError = new Error("unexpected persistence failure");
    vi.mocked(prisma.survey.update).mockRejectedValueOnce(unknownError);

    await expect(
      patchV3Survey(
        currentSurvey,
        { name: "Updated Feedback" },
        { requestId: "req_1", organizationId: "org_1" }
      )
    ).rejects.toBe(unknownError);
  });

  test("rejects invalid media URLs before updating the survey", async () => {
    await expect(
      patchV3Survey(
        currentSurvey,
        {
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
                  videoUrl: "https://evil.example.com/not-a-video",
                },
              ],
            },
          ],
        },
        { requestId: "req_media", organizationId: "org_1" }
      )
    ).rejects.toThrow(V3SurveyReferenceValidationError);

    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  describe("typed Embedded Data (ENG-6930)", () => {
    const planTierRow = {
      id: "clplantier00000000000000001",
      key: "plan_tier",
      name: "Plan tier",
      source: "ingested",
      dataType: "string",
      defaultValue: null,
      locked: true,
    };

    beforeEach(() => {
      vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([planTierRow] as never);
    });

    test("writes embeddedFields as rows: a library field linked by key, a local one created", async () => {
      await patchV3Survey(currentSurvey, {
        embeddedFields: [
          { key: "plan_tier" },
          { name: "region", source: "ingested", dataType: "string", defaultValue: "emea", locked: true },
        ],
      });

      // The library field is linked, never copied: its row is the workspace's.
      expect(prisma.surveyEmbeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ storageKey: "plan_tier", embeddedDataId: planTierRow.id }),
        })
      );
      expect(prisma.embeddedData.create).toHaveBeenCalledTimes(1);
      expect(prisma.embeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ key: null, name: "region", defaultValue: "emea", locked: true }),
        })
      );
      // The legacy columns written beside the rows are derived from them.
      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { variables: [], hiddenFields: { enabled: true, fieldIds: ["plan_tier", "region"] } },
        })
      );
    });

    test("refuses a library key the workspace does not have, at its path, and writes nothing", async () => {
      await expect(
        patchV3Survey(currentSurvey, { embeddedFields: [{ key: "churn_risk" }] })
      ).rejects.toMatchObject({
        name: "V3SurveyEmbeddedFieldsError",
        invalidParams: [expect.objectContaining({ name: "embeddedFields.0.key" })],
      });

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("refuses a key the caller sent beside a library key, at its path, and writes nothing", async () => {
      await expect(
        patchV3Survey(currentSurvey, { embeddedFields: [{ key: "plan_tier", foo: 1 }] })
      ).rejects.toMatchObject({
        invalidParams: [expect.objectContaining({ name: "embeddedFields.0.foo" })],
      });

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("refuses both formats when they disagree, and writes nothing", async () => {
      await expect(
        patchV3Survey(currentSurvey, {
          embeddedFields: [{ key: "plan_tier" }],
          hiddenFields: { enabled: true, fieldIds: ["plan"] },
        })
      ).rejects.toMatchObject({
        name: "V3SurveyEmbeddedFieldsError",
        invalidParams: [
          expect.objectContaining({ name: "hiddenFields.fieldIds.0" }),
          expect.objectContaining({ name: "embeddedFields.0" }),
        ],
      });

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("keeps the legacy-only write exactly as before: no library lookup, no typed rows", async () => {
      await patchV3Survey(currentSurvey, { hiddenFields: { enabled: true, fieldIds: ["utm_source"] } });

      expect(prisma.embeddedData.findMany).not.toHaveBeenCalled();
      expect(prisma.embeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ name: "utm_source", locked: false }) })
      );
    });
  });

  test("rejects invalid patch documents before updating", async () => {
    await expect(
      patchV3Survey(currentSurvey, {
        defaultLanguage: "de-DE",
      })
    ).rejects.toThrow(V3SurveyReferenceValidationError);

    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  test("allows patching unrelated fields when existing external URLs are unchanged", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);
    const externalUrlBody = ZV3CreateSurveyBody.parse({
      workspaceId,
      name: "Product Feedback",
      defaultLanguage: "en-US",
      blocks: [createExternalCtaBlock()],
      endings: [
        {
          id: "clen1234567890123456789012",
          type: "endScreen",
          headline: { "en-US": "Thanks" },
          buttonLabel: { "en-US": "Open" },
          buttonLink: "https://example.com",
        },
      ],
    });
    const currentSurveyWithExternalUrls = {
      ...currentSurvey,
      blocks: externalUrlBody.blocks,
      endings: externalUrlBody.endings,
    };

    await patchV3Survey(
      currentSurveyWithExternalUrls,
      { name: "Renamed Feedback" },
      { requestId: "req_2", organizationId: "org_1" }
    );

    expect(getExternalUrlsPermission).not.toHaveBeenCalled();
    expect(prisma.survey.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: "Renamed Feedback",
          blocks: externalUrlBody.blocks,
          endings: externalUrlBody.endings,
        }),
      })
    );
  });

  test("reuses external URL permission checks for patched survey documents", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);

    await expect(
      patchV3Survey(
        currentSurvey,
        {
          blocks: [createExternalCtaBlock()],
        },
        { requestId: "req_2", organizationId: "org_1" }
      )
    ).rejects.toThrow(V3SurveyWritePermissionError);

    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  test("reuses external URL permission checks for patched redirect endings", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);

    await expect(
      patchV3Survey(
        currentSurvey,
        {
          endings: [
            {
              id: "clen1234567890123456789012",
              type: "redirectToUrl",
              url: "https://example.com/next",
            },
          ],
        },
        { requestId: "req_2", organizationId: "org_1" }
      )
    ).rejects.toThrow(V3SurveyWritePermissionError);

    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  test("fails closed when external URL permissions cannot resolve an organization", async () => {
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue(null);

    await expect(
      patchV3Survey(
        currentSurvey,
        {
          blocks: [createExternalCtaBlock()],
        },
        { requestId: "req_2" }
      )
    ).rejects.toThrow(`Unable to verify external URL permissions for workspaceId: ${workspaceId}`);

    expect(getExternalUrlsPermission).not.toHaveBeenCalled();
    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  describe("app surveys", () => {
    const actionClass = {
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

    const appCurrentSurvey = {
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

    const attributeFilters = [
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

    test("writes distribution scalars and the trigger diff", async () => {
      vi.mocked(getActionClasses).mockResolvedValue([actionClass]);

      await patchV3Survey(
        appCurrentSurvey,
        {
          distribution: {
            displayOption: "displayMultiple",
            recontactDays: 14,
            keepEndingCardOpen: true,
            triggers: [{ actionClassId: actionClass.id }],
          },
        },
        { requestId: "req_app_patch_1", organizationId: "org_1" }
      );

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            displayOption: "displayMultiple",
            recontactDays: 14,
            keepEndingCardOpen: true,
            triggers: { create: [{ actionClassId: actionClass.id }] },
          }),
        })
      );
    });

    test("preserves omitted app fields under replacement merge", async () => {
      await patchV3Survey(
        appCurrentSurvey,
        { name: "Renamed" },
        { requestId: "req_app_patch_2", organizationId: "org_1" }
      );

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: "Renamed",
            recontactDays: 7,
            displayOption: "displayOnce",
          }),
        })
      );
    });

    describe("show conditions", () => {
      const finished = {
        id: "cnd1",
        leftOperand: { type: "visit", value: "timeOnSite" },
        operator: "isGreaterThanOrEqual",
        rightOperand: { type: "static", value: 30 },
      };
      const unfinished = {
        id: "cnd2",
        leftOperand: { type: "page", value: "currentUrl" },
        operator: "pathIsAnyOf",
      };
      const surveyWithDraftRow = {
        ...appCurrentSurvey,
        showConditions: { id: "grp1", connector: "and", conditions: [finished, unfinished] },
      } as unknown as TSurvey;

      test("a patch that leaves them alone keeps a draft's unfinished row", async () => {
        // The patch reads the survey without that row; writing its copy back would delete the row.
        await patchV3Survey(
          surveyWithDraftRow,
          { name: "Renamed" },
          { requestId: "req_app_patch_sc1", organizationId: "org_1" }
        );

        const { data } = vi.mocked(prisma.survey.update).mock.calls[0][0];
        expect(data.name).toBe("Renamed");
        expect(data).not.toHaveProperty("showConditions");
      });

      test("a patch that changes them writes them, and null clears them", async () => {
        vi.mocked(getActionClasses).mockResolvedValue([]);
        const onPricing = {
          id: "grp2",
          connector: "and",
          conditions: [
            {
              id: "cnd3",
              leftOperand: { type: "page", value: "currentUrl" },
              operator: "pathIsAnyOf",
              rightOperand: { type: "static", value: ["/pricing"] },
            },
          ],
        };

        await patchV3Survey(
          surveyWithDraftRow,
          { distribution: { triggers: [], showConditions: onPricing } },
          { requestId: "req_app_patch_sc2", organizationId: "org_1" }
        );
        await patchV3Survey(
          surveyWithDraftRow,
          { distribution: { triggers: [], showConditions: null } },
          { requestId: "req_app_patch_sc3", organizationId: "org_1" }
        );

        const writes = vi.mocked(prisma.survey.update).mock.calls;
        expect(writes).toHaveLength(2);
        expect(writes[0][0].data.showConditions).toEqual(onPricing);
        expect(writes[1][0].data.showConditions).toEqual(Prisma.DbNull);
      });

      test("an explicit null clears a draft that holds only an unfinished row", async () => {
        vi.mocked(getActionClasses).mockResolvedValue([]);
        const onlyUnfinished = {
          ...appCurrentSurvey,
          showConditions: { id: "grp1", connector: "and", conditions: [unfinished] },
        } as unknown as TSurvey;

        await patchV3Survey(
          onlyUnfinished,
          { distribution: { triggers: [], showConditions: null } },
          { requestId: "req_app_patch_sc4", organizationId: "org_1" }
        );

        expect(vi.mocked(prisma.survey.update).mock.calls[0][0].data.showConditions).toBe(Prisma.DbNull);
      });

      test("taking a draft live with an unfinished row is refused, not published wider", async () => {
        // Dropping the row would turn "AND[time ≥ 30, unfinished]" into just "time ≥ 30".
        vi.mocked(getActionClasses).mockResolvedValue([actionClass]);
        const draftWithTrigger = { ...surveyWithDraftRow, triggers: [{ actionClass }] } as unknown as TSurvey;

        const error = await patchV3Survey(
          draftWithTrigger,
          { status: "inProgress" },
          { requestId: "req_app_patch_sc5", organizationId: "org_1" }
        ).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(V3SurveyReferenceValidationError);
        expect((error as V3SurveyReferenceValidationError).invalidParams[0].name).toBe(
          "distribution.showConditions"
        );
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("taking a draft live with only finished rows writes them", async () => {
        vi.mocked(getActionClasses).mockResolvedValue([actionClass]);
        const finishedDraft = {
          ...appCurrentSurvey,
          triggers: [{ actionClass }],
          showConditions: { id: "grp1", connector: "and", conditions: [finished] },
        } as unknown as TSurvey;

        await patchV3Survey(
          finishedDraft,
          { status: "inProgress" },
          { requestId: "req_app_patch_sc6", organizationId: "org_1" }
        );

        expect(vi.mocked(prisma.survey.update).mock.calls[0][0].data.showConditions).toEqual({
          id: "grp1",
          connector: "and",
          conditions: [finished],
        });
      });

      test("sending distribution with the publish replaces the unfinished row instead", async () => {
        vi.mocked(getActionClasses).mockResolvedValue([actionClass]);
        const draftWithTrigger = { ...surveyWithDraftRow, triggers: [{ actionClass }] } as unknown as TSurvey;

        await patchV3Survey(
          draftWithTrigger,
          {
            status: "inProgress",
            distribution: { triggers: [{ actionClassId: actionClass.id }], showConditions: null },
          },
          { requestId: "req_app_patch_sc7", organizationId: "org_1" }
        );

        expect(vi.mocked(prisma.survey.update).mock.calls[0][0].data.showConditions).toBe(Prisma.DbNull);
      });
    });

    test("updates segment filters when targeting changes and contacts are enabled", async () => {
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
      // Run the interactive transaction with a DISTINCT tx client so the assertions prove both writes
      // go through it (not the global prisma) — i.e. that the update really is transactional.
      const tx = {
        survey: {
          update: vi.fn(vi.mocked(prisma.survey.update).getMockImplementation()),
          findUniqueOrThrow: vi.fn(vi.mocked(prisma.survey.findUniqueOrThrow).getMockImplementation()),
        },
        segment: { update: vi.fn(), findUnique: vi.fn().mockResolvedValue({ directoryId: "dir_1" }) },
        // ENG-1837: the EmbeddedData reconcile is part of the same transaction, so it has to be
        // reachable on the tx client — and the assertions below prove it used that client.
        surveyEmbeddedData: {
          findMany: vi.fn().mockResolvedValue([]),
          deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
          create: vi.fn().mockResolvedValue({}),
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        embeddedData: {
          create: vi.fn().mockResolvedValue({ id: "ed_1" }),
          deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
      };
      vi.mocked(prisma.$transaction).mockImplementationOnce(((
        callback: (client: typeof tx) => Promise<unknown>
      ) => callback(tx)) as unknown as typeof prisma.$transaction);

      await patchV3Survey(
        appCurrentSurvey,
        { targeting: { filters: attributeFilters } },
        { requestId: "req_app_patch_3", organizationId: "org_1" }
      );

      expect(resolveV3ContactsEntitlement).toHaveBeenCalledWith(workspaceId, "org_1");
      // Segment-filter write and survey update must use the SAME tx client (true atomic behavior).
      expect(setV3SurveySegmentFilters).toHaveBeenCalledWith(
        {
          segmentId: "clsg1234567890123456789012",
          ownerSurveyId: appCurrentSurvey.id,
          workspaceId,
          filters: attributeFilters,
          storedFilters: appCurrentSurvey.segment?.filters ?? [],
        },
        tx
      );
      // ENG-7746: the keys the filters name are held in that transaction before the write, so a key delete
      // can't commit between the checks and the write.
      expect(lockV3SurveyOwnSegmentAttributeKeys).toHaveBeenCalledWith(tx, {
        workspaceId,
        directoryId: "dir_1",
        filters: attributeFilters,
        storedFilters: appCurrentSurvey.segment?.filters ?? [],
      });
      expect(vi.mocked(lockV3SurveyOwnSegmentAttributeKeys).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(setV3SurveySegmentFilters).mock.invocationCallOrder[0]
      );
      // ENG-7269: the survey must still be on the segment the targeting was written to.
      expect(tx.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ segmentId: "clsg1234567890123456789012" }),
        })
      );
      expect(prisma.survey.update).not.toHaveBeenCalled();
      // The Embedded Data reconcile rides the same transaction — never the global client.
      expect(tx.surveyEmbeddedData.findMany).toHaveBeenCalled();
      expect(prisma.surveyEmbeddedData.findMany).not.toHaveBeenCalled();
    });

    const patchOnLeftDirectorySegment = async (segment: Record<string, unknown>) => {
      // The workspace left the segment's directory; the survey keeps that segment, so it reaches nobody.
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({ directoryId: "dir_old" } as never);
      vi.mocked(detachV3SurveyToOwnSegment).mockResolvedValue("clsgnewown000000000000001");
      const survey = {
        ...appCurrentSurvey,
        segment: { ...(appCurrentSurvey.segment ?? {}), ...segment },
      } as unknown as TSurvey;
      await patchV3Survey(
        survey,
        { targeting: { filters: attributeFilters } },
        { requestId: "req_app_foreign_segment", organizationId: "org_1" }
      );
      return survey;
    };

    test("filters on its own private segment of the directory its workspace left move that segment into the workspace's directory", async () => {
      const survey = await patchOnLeftDirectorySegment({ isPrivate: true });

      // A second private segment keyed by the survey would collide with this one in the workspace.
      expect(moveV3SurveyOwnSegment).toHaveBeenCalledWith(prisma, {
        surveyId: survey.id,
        segmentId: "clsg1234567890123456789012",
        workspaceId,
        directoryId: "dir_1",
        filters: attributeFilters,
      });
      expect(detachV3SurveyToOwnSegment).not.toHaveBeenCalled();
      expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
      expect(deletePrivateSegmentIfUnused).not.toHaveBeenCalled();
    });

    test("filters on a shared segment of the directory its workspace left detach it into the workspace's directory", async () => {
      const survey = await patchOnLeftDirectorySegment({ isPrivate: false, surveys: [] });

      // The other directory's segment is never written; the new one is the workspace's directory's.
      expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
      expect(moveV3SurveyOwnSegment).not.toHaveBeenCalled();
      expect(detachV3SurveyToOwnSegment).toHaveBeenCalledWith(prisma, {
        surveyId: survey.id,
        workspaceId,
        directoryId: "dir_1",
        filters: attributeFilters,
      });
      expect(deletePrivateSegmentIfUnused).not.toHaveBeenCalled();
    });

    test("answers a survey moved to another segment after the targeting write with 409 (ENG-7269)", async () => {
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
      // The survey UPDATE misses its `segmentId` guard: another save moved the survey meanwhile.
      vi.mocked(prisma.survey.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("no rows", { code: "P2025", clientVersion: "7" })
      );
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({
        updatedAt: appCurrentSurvey.updatedAt,
        archivedAt: null,
        segmentId: "clsgshared0000000000000001",
      } as never);

      await expect(
        patchV3Survey(
          appCurrentSurvey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_app_moved", organizationId: "org_1" }
        )
      ).rejects.toBeInstanceOf(V3SurveyTargetingChangedError);
    });

    test("guards a targeting write without a precondition by the updatedAt it read", async () => {
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);

      await patchV3Survey(
        appCurrentSurvey,
        { targeting: { filters: attributeFilters } },
        { requestId: "req_app_guard", organizationId: "org_1" }
      );

      // The merged document is written from an unlocked read: a rename that landed since must not be
      // reverted by it.
      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            segmentId: "clsg1234567890123456789012",
            updatedAt: appCurrentSurvey.updatedAt,
          }),
        })
      );
    });

    test("answers a targeting write that missed on updatedAt (a concurrent rename) with 409", async () => {
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
      vi.mocked(prisma.survey.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("no rows", { code: "P2025", clientVersion: "7" })
      );
      // Still on the same segment, so only `updatedAt` moved: a rename, or a move away and back (ABA).
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({
        updatedAt: new Date("2026-04-21T11:30:00.000Z"),
        archivedAt: null,
      } as never);

      await expect(
        patchV3Survey(
          appCurrentSurvey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_app_renamed", organizationId: "org_1" }
        )
      ).rejects.toBeInstanceOf(V3SurveyTargetingChangedError);
    });

    test("refuses a targeting change while another segment nests the survey's own segment (ENG-7269)", async () => {
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
      vi.mocked(assertV3OwnSegmentNotNestedElsewhere).mockRejectedValueOnce(
        new V3SurveyReferenceValidationError([{ name: "targeting.filters", reason: "nested elsewhere" }])
      );

      await expect(
        patchV3Survey(
          appCurrentSurvey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_app_nested", organizationId: "org_1" }
        )
      ).rejects.toThrow(V3SurveyReferenceValidationError);

      expect(assertV3OwnSegmentNotNestedElsewhere).toHaveBeenCalledWith(
        "clsg1234567890123456789012",
        undefined
      );
      expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("rejects a targeting change when the app survey has no segment", async () => {
      // App surveys always get an auto-created segment; if one is missing, a targeting change must
      // fail loudly rather than return 200 while silently dropping the filters.
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
      const segmentlessSurvey = { ...appCurrentSurvey, segment: null } as unknown as TSurvey;

      await expect(
        patchV3Survey(
          segmentlessSurvey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_app_no_segment", organizationId: "org_1" }
        )
      ).rejects.toThrow(V3SurveyReferenceValidationError);

      expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test.each([
      ["shared", { isPrivate: false, surveys: ["clsv1234567890123456789012"] }],
      [
        "used by another survey",
        { isPrivate: true, surveys: ["clsv1234567890123456789012", "clsvother000000000000000"] },
      ],
    ])(
      "detaches the survey onto its own segment instead of writing one that is %s (ENG-7269, ENG-7746)",
      async (_label, segment) => {
        vi.mocked(detachV3SurveyToOwnSegment).mockResolvedValue("clsgnewown000000000000001");
        const survey = {
          ...appCurrentSurvey,
          segment: { ...(appCurrentSurvey.segment ?? {}), ...segment },
        } as unknown as TSurvey;

        await patchV3Survey(
          survey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_app_patch_shared", organizationId: "org_1" }
        );

        // The segment it leaves is never written.
        expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
        expect(detachV3SurveyToOwnSegment).toHaveBeenCalledWith(prisma, {
          surveyId: survey.id,
          workspaceId,
          directoryId: "dir_1",
          filters: attributeFilters,
        });
        expect(prisma.survey.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ segmentId: "clsg1234567890123456789012" }),
            data: expect.objectContaining({ segment: { connect: { id: "clsgnewown000000000000001" } } }),
          })
        );
      }
    );

    test("rejects targeting changes when contacts are not enabled", async () => {
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
      vi.mocked(resolveV3ContactsEntitlement).mockResolvedValue({
        resolvedOrganizationId: "org_1",
        isContactsEnabled: false,
      });

      await expect(
        patchV3Survey(
          appCurrentSurvey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_app_patch_4", organizationId: "org_1" }
        )
      ).rejects.toThrow(V3SurveyWritePermissionError);

      expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("rejects new targeting filters in a workspace with no contact directory, with the no-directory message", async () => {
      vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValue(null);

      await expect(
        patchV3Survey(
          appCurrentSurvey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_app_no_directory", organizationId: "org_1" }
        )
      ).rejects.toThrow(new V3SurveyWritePermissionError(CONTACT_DIRECTORY_MISSING_MESSAGE));

      expect(getWorkspaceContactDirectory).toHaveBeenCalledWith(workspaceId);
      expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    describe("targeting a saved segment (ENG-7746)", () => {
      const SHARED_SEGMENT_ID = "clsgshared0000000000000001";
      const actor = { enforced: true, isOrganizationAdmin: false, kind: "user", userId: "user_1" } as const;

      beforeEach(() => {
        vi.mocked(assertV3SurveySegmentTarget).mockResolvedValue({ directoryId: "dir_1" });
      });

      test("connects the survey in one transaction, guarded, and deletes the private segment it leaves", async () => {
        const tx = {
          survey: {
            update: vi.fn(vi.mocked(prisma.survey.update).getMockImplementation()),
            findUniqueOrThrow: vi.fn(vi.mocked(prisma.survey.findUniqueOrThrow).getMockImplementation()),
          },
          surveyEmbeddedData: {
            findMany: vi.fn().mockResolvedValue([]),
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
            create: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          },
          embeddedData: {
            create: vi.fn().mockResolvedValue({ id: "ed_1" }),
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          },
        };
        vi.mocked(prisma.$transaction).mockImplementationOnce(((
          callback: (client: typeof tx) => Promise<unknown>
        ) => callback(tx)) as unknown as typeof prisma.$transaction);

        await patchV3Survey(
          appCurrentSurvey,
          { targeting: { segmentId: SHARED_SEGMENT_ID } },
          { requestId: "req_attach", organizationId: "org_1", targetingActor: actor }
        );

        expect(resolveV3ContactsEntitlement).toHaveBeenCalledWith(workspaceId, "org_1");
        expect(assertV3SurveySegmentTarget).toHaveBeenCalledWith({
          workspaceId,
          segmentId: SHARED_SEGMENT_ID,
          actor,
        });
        expect(lockV3SurveySegmentTarget).toHaveBeenCalledWith(tx, {
          workspaceId,
          segmentId: SHARED_SEGMENT_ID,
          directoryId: "dir_1",
          actor,
        });
        // Connected while the survey is still on the segment it was read with, and unchanged since the
        // read: without a precondition, the read's `updatedAt` guards the merged document it writes.
        expect(tx.survey.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              segmentId: "clsg1234567890123456789012",
              updatedAt: appCurrentSurvey.updatedAt,
            }),
            data: expect.objectContaining({ segment: { connect: { id: SHARED_SEGMENT_ID } } }),
          })
        );
        expect(deletePrivateSegmentIfUnused).toHaveBeenCalledWith(
          "clsg1234567890123456789012",
          workspaceId,
          tx
        );
        // The survey's own filters are not written.
        expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("leaves a shared segment it moves off in place", async () => {
        const survey = {
          ...appCurrentSurvey,
          segment: { id: "clsgother00000000000000001", isPrivate: false, surveys: [], filters: [] },
        } as unknown as TSurvey;

        await patchV3Survey(
          survey,
          { targeting: { segmentId: SHARED_SEGMENT_ID } },
          { requestId: "req_attach_from_shared", organizationId: "org_1", targetingActor: actor }
        );

        expect(prisma.survey.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ segmentId: "clsgother00000000000000001" }),
          })
        );
        expect(deletePrivateSegmentIfUnused).not.toHaveBeenCalled();
      });

      test("sending the segment the survey already has writes no targeting and needs no entitlement", async () => {
        vi.mocked(resolveV3ContactsEntitlement).mockResolvedValue({
          resolvedOrganizationId: "org_1",
          isContactsEnabled: false,
        });
        const survey = {
          ...appCurrentSurvey,
          segment: { id: SHARED_SEGMENT_ID, isPrivate: false, surveys: [], filters: [] },
        } as unknown as TSurvey;

        await patchV3Survey(
          survey,
          { name: "Renamed", targeting: { segmentId: SHARED_SEGMENT_ID } },
          { requestId: "req_attach_same", organizationId: "org_1", targetingActor: actor }
        );

        expect(assertV3SurveySegmentTarget).not.toHaveBeenCalled();
        expect(lockV3SurveySegmentTarget).not.toHaveBeenCalled();
        expect(vi.mocked(prisma.survey.update).mock.calls[0][0].data).not.toHaveProperty("segment");
        expect(vi.mocked(prisma.survey.update).mock.calls[0][0].where).not.toHaveProperty("segmentId");
      });

      test("a survey on a saved segment keeps it when the patch leaves targeting out", async () => {
        const survey = {
          ...appCurrentSurvey,
          segment: { id: SHARED_SEGMENT_ID, isPrivate: false, surveys: [], filters: [{ id: "f" }] },
        } as unknown as TSurvey;

        await patchV3Survey(survey, { name: "Renamed" }, { requestId: "req_keep", organizationId: "org_1" });

        expect(assertV3SurveySegmentTarget).not.toHaveBeenCalled();
        expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
        expect(vi.mocked(prisma.survey.update).mock.calls[0][0].data).not.toHaveProperty("segment");
      });

      test("is refused without the Contacts entitlement, before any check or write", async () => {
        vi.mocked(resolveV3ContactsEntitlement).mockResolvedValue({
          resolvedOrganizationId: "org_1",
          isContactsEnabled: false,
        });

        await expect(
          patchV3Survey(
            appCurrentSurvey,
            { targeting: { segmentId: SHARED_SEGMENT_ID } },
            { requestId: "req_attach_unlicensed", organizationId: "org_1", targetingActor: actor }
          )
        ).rejects.toThrow(V3SurveyWritePermissionError);

        expect(assertV3SurveySegmentTarget).not.toHaveBeenCalled();
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("is refused in a workspace with no contact directory, with the no-directory message", async () => {
        vi.mocked(getWorkspaceContactDirectory).mockResolvedValue(null);

        await expect(
          patchV3Survey(
            appCurrentSurvey,
            { targeting: { segmentId: SHARED_SEGMENT_ID } },
            { requestId: "req_attach_no_directory", organizationId: "org_1", targetingActor: actor }
          )
        ).rejects.toThrow(new V3SurveyWritePermissionError(CONTACT_DIRECTORY_MISSING_MESSAGE));

        expect(assertV3SurveySegmentTarget).not.toHaveBeenCalled();
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("relays the segment check's refusal and writes nothing", async () => {
        vi.mocked(assertV3SurveySegmentTarget).mockRejectedValue(
          new V3SurveyReferenceValidationError([
            { name: "targeting.segmentId", reason: "not found", code: "invalid_reference" },
          ])
        );

        await expect(
          patchV3Survey(
            appCurrentSurvey,
            { targeting: { segmentId: SHARED_SEGMENT_ID } },
            { requestId: "req_attach_refused", organizationId: "org_1", targetingActor: actor }
          )
        ).rejects.toMatchObject({ invalidParams: [{ name: "targeting.segmentId" }] });

        expect(prisma.$transaction).not.toHaveBeenCalled();
      });

      test("checks the segment against an API key's view when no caller is given (fails closed)", async () => {
        await patchV3Survey(
          appCurrentSurvey,
          { targeting: { segmentId: SHARED_SEGMENT_ID } },
          { requestId: "req_attach_no_actor", organizationId: "org_1" }
        );

        expect(assertV3SurveySegmentTarget).toHaveBeenCalledWith(
          expect.objectContaining({ actor: { enforced: true, kind: "apiKey" } })
        );
      });

      test("answers 409 when the survey moved to another segment before the connect landed", async () => {
        vi.mocked(prisma.survey.update).mockRejectedValue(
          new Prisma.PrismaClientKnownRequestError("no rows", { code: "P2025", clientVersion: "7" })
        );
        vi.mocked(prisma.survey.findFirst).mockResolvedValue({
          updatedAt: appCurrentSurvey.updatedAt,
          archivedAt: null,
          segmentId: "clsgother00000000000000001",
        } as never);

        await expect(
          patchV3Survey(
            appCurrentSurvey,
            { targeting: { segmentId: SHARED_SEGMENT_ID } },
            { requestId: "req_attach_moved", organizationId: "org_1", targetingActor: actor }
          )
        ).rejects.toBeInstanceOf(V3SurveyTargetingChangedError);
      });

      test("filters on a survey on a saved segment detach it, in one transaction, charged and checked (ENG-7746)", async () => {
        vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(true);
        vi.mocked(prisma.segment.findUnique).mockResolvedValue({ directoryId: "dir_1" } as never);
        vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue("dir_1");
        vi.mocked(detachV3SurveyToOwnSegment).mockResolvedValue("clsgnewown000000000000001");
        const survey = {
          ...appCurrentSurvey,
          segment: { id: SHARED_SEGMENT_ID, isPrivate: false, surveys: [], filters: attributeFilters },
        } as unknown as TSurvey;

        // The saved segment's own filters still detach: `{ filters }` is only sent to leave it.
        await patchV3Survey(
          survey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_filters_on_shared", organizationId: "org_1", targetingActor: actor }
        );

        expect(chargeV3SurveySegmentWrite).toHaveBeenCalledWith(workspaceId);
        // Checked as new filters: none of the saved segment's references is taken as already there.
        expect(assertV3SurveyTargetingFilterReferences).toHaveBeenCalledWith(
          workspaceId,
          attributeFilters,
          expect.anything(),
          undefined,
          []
        );
        expect(detachV3SurveyToOwnSegment).toHaveBeenCalledWith(prisma, {
          surveyId: survey.id,
          workspaceId,
          directoryId: "dir_1",
          filters: attributeFilters,
        });
        expect(prisma.survey.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ segmentId: SHARED_SEGMENT_ID }),
            data: expect.objectContaining({ segment: { connect: { id: "clsgnewown000000000000001" } } }),
          })
        );
        expect(setV3SurveySegmentFilters).not.toHaveBeenCalled();
        expect(deletePrivateSegmentIfUnused).not.toHaveBeenCalled();
      });

      test("charges the workspace's state-mutation budget for an attach, before the segment checks", async () => {
        await patchV3Survey(
          appCurrentSurvey,
          { targeting: { segmentId: SHARED_SEGMENT_ID } },
          { requestId: "req_attach_charged", organizationId: "org_1", targetingActor: actor }
        );

        expect(chargeV3SurveySegmentWrite).toHaveBeenCalledWith(workspaceId);
        expect(vi.mocked(chargeV3SurveySegmentWrite).mock.invocationCallOrder[0]).toBeLessThan(
          vi.mocked(assertV3SurveySegmentTarget).mock.invocationCallOrder[0]
        );
      });

      test("a spent budget refuses the attach before any check or write", async () => {
        vi.mocked(chargeV3SurveySegmentWrite).mockRejectedValue(
          new V3SurveyTargetingRateLimitedError(new TooManyRequestsError("Try again in 30s", 30))
        );

        await expect(
          patchV3Survey(
            appCurrentSurvey,
            { targeting: { segmentId: SHARED_SEGMENT_ID } },
            { requestId: "req_attach_limited", organizationId: "org_1", targetingActor: actor }
          )
        ).rejects.toBeInstanceOf(V3SurveyTargetingRateLimitedError);

        expect(assertV3SurveySegmentTarget).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
      });

      test("a spent budget refuses a detach before any write", async () => {
        vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
        vi.mocked(prisma.segment.findUnique).mockResolvedValue({ directoryId: "dir_1" } as never);
        vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue("dir_1");
        vi.mocked(chargeV3SurveySegmentWrite).mockRejectedValue(
          new V3SurveyTargetingRateLimitedError(new TooManyRequestsError("Try again in 30s", 30))
        );
        const survey = {
          ...appCurrentSurvey,
          segment: { id: SHARED_SEGMENT_ID, isPrivate: false, surveys: [], filters: [] },
        } as unknown as TSurvey;

        await expect(
          patchV3Survey(
            survey,
            { targeting: { filters: attributeFilters } },
            { requestId: "req_detach_limited", organizationId: "org_1", targetingActor: actor }
          )
        ).rejects.toBeInstanceOf(V3SurveyTargetingRateLimitedError);

        expect(detachV3SurveyToOwnSegment).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
      });

      test("changing the survey's own filters, or targeting nothing new, spends no segment budget", async () => {
        vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(false);
        await patchV3Survey(
          appCurrentSurvey,
          { targeting: { filters: attributeFilters } },
          { requestId: "req_own_filters", organizationId: "org_1", targetingActor: actor }
        );
        await patchV3Survey(
          {
            ...appCurrentSurvey,
            segment: { id: SHARED_SEGMENT_ID, isPrivate: false, surveys: [], filters: [] },
          } as unknown as TSurvey,
          { targeting: { segmentId: SHARED_SEGMENT_ID } },
          { requestId: "req_same_segment", organizationId: "org_1", targetingActor: actor }
        );

        expect(setV3SurveySegmentFilters).toHaveBeenCalled();
        expect(chargeV3SurveySegmentWrite).not.toHaveBeenCalled();
      });
    });

    test("rejects unknown trigger action class ids before writing", async () => {
      vi.mocked(getActionClasses).mockResolvedValue([]);

      await expect(
        patchV3Survey(
          appCurrentSurvey,
          { distribution: { triggers: [{ actionClassId: actionClass.id }] } },
          { requestId: "req_app_patch_5", organizationId: "org_1" }
        )
      ).rejects.toThrow(V3SurveyReferenceValidationError);

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });
  });

  describe("custom CSS (ENG-3641)", () => {
    const storedCss = {
      light: { source: "a{}", compiled: "@layer fb-survey{a}" },
      dark: { source: "b{}", compiled: "@layer fb-survey-dark{b}" },
      processorVersion: 3,
    };
    const surveyWithCss = { ...currentSurvey, customCss: storedCss } as unknown as TSurvey;
    const lastUpdateData = () => vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0].data ?? {};

    beforeEach(() => {
      vi.mocked(cache.del).mockResolvedValue({ ok: true, data: undefined });
      vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(true);
      vi.mocked(processCustomCss).mockImplementation((({ input }: { input: TCustomCssInput }) => ({
        ok: true,
        compiled: {
          light: input.light ? `C(${input.light})` : null,
          dark: input.dark ? `CD(${input.dark})` : null,
        },
        warnings: [],
        processorVersion: 3,
      })) as never);
    });

    test("an unrelated patch on a downgraded organization keeps the CSS without a plan check or a write", async () => {
      vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);
      const report: TV3SurveyWriteReport = {};

      await patchV3Survey(
        surveyWithCss,
        { name: "Renamed" },
        { requestId: "req", organizationId: "org_1", report }
      );

      expect(getCustomCssPlanAllowed).not.toHaveBeenCalled();
      expect(processCustomCss).not.toHaveBeenCalled();
      expect(lastUpdateData()).not.toHaveProperty("customCss");
      expect(cache.del).not.toHaveBeenCalled();
      expect(report.customCssWarnings).toBeUndefined();
    });

    test("echoing the GET source back is unchanged, whitespace-only fields included", async () => {
      vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

      await patchV3Survey(
        surveyWithCss,
        { name: "Renamed", customCss: { light: "a{}", dark: "b{}" } },
        { requestId: "req", organizationId: "org_1" }
      );

      expect(getCustomCssPlanAllowed).not.toHaveBeenCalled();
      expect(lastUpdateData()).not.toHaveProperty("customCss");
    });

    test("an addition without the plan is refused and nothing is written", async () => {
      vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

      await expect(
        patchV3Survey(
          currentSurvey,
          { customCss: { light: "a{}", dark: null } },
          { requestId: "req", organizationId: "org_1" }
        )
      ).rejects.toBeInstanceOf(V3CustomCssPlanRequiredError);
      expect(processCustomCss).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("an edit is processed, stored with its trusted output, reported and invalidates the workspace state", async () => {
      const report: TV3SurveyWriteReport = {};

      await patchV3Survey(
        surveyWithCss,
        { customCss: { light: "a{color:red}", dark: "b{}" } },
        { requestId: "req", organizationId: "org_1", report }
      );

      expect(processCustomCss).toHaveBeenCalledWith({
        scope: "survey",
        input: { light: "a{color:red}", dark: "b{}" },
      });
      expect(lastUpdateData()).toMatchObject({
        customCss: {
          light: { source: "a{color:red}", compiled: "C(a{color:red})" },
          dark: { source: "b{}", compiled: "CD(b{})" },
          processorVersion: 3,
        },
      });
      expect(report.customCssWarnings).toEqual([]);
      expect(cache.del).toHaveBeenCalledWith([
        `fb:env:${workspaceId}:state`,
        `fb:env:${workspaceId}:targeting`,
      ]);
    });

    test("clearing is allowed without the plan", async () => {
      vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

      await patchV3Survey(surveyWithCss, { customCss: null }, { requestId: "req", organizationId: "org_1" });

      expect(lastUpdateData().customCss).toBe(Prisma.DbNull);
      expect(processCustomCss).not.toHaveBeenCalled();
    });

    test("removing one field is a removal too, keeping the other's output", async () => {
      vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

      await patchV3Survey(
        surveyWithCss,
        { customCss: { light: null, dark: "b{}" } },
        { requestId: "req", organizationId: "org_1" }
      );

      expect(lastUpdateData().customCss).toEqual({ light: null, dark: storedCss.dark, processorVersion: 3 });
    });

    test("malformed CSS is rejected and the stored CSS is untouched", async () => {
      vi.mocked(processCustomCss).mockReturnValue({
        ok: false,
        errors: [
          {
            code: "syntax_error",
            scope: "survey",
            appearance: "light",
            line: 1,
            column: 3,
            reason: "Unexpected",
          },
        ],
      });

      await expect(
        patchV3Survey(
          surveyWithCss,
          { customCss: { light: "a{", dark: null } },
          { requestId: "req", organizationId: "org_1" }
        )
      ).rejects.toBeInstanceOf(V3CustomCssInvalidError);
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("an edit spends one unit of the caller's custom CSS budget; a spent budget writes nothing", async () => {
      const edit = { customCss: { light: "a{color:red}", dark: "b{}" } };
      const patch = () =>
        patchV3Survey(surveyWithCss, edit, {
          requestId: "req",
          organizationId: "org_1",
          report: {},
          customCssPrincipal: "user_1",
        });

      await patch();
      expect(applyRateLimit).toHaveBeenCalledTimes(1);
      expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.api.v3CustomCss, "user_1");

      vi.mocked(prisma.survey.update).mockClear();
      vi.mocked(processCustomCss).mockClear();
      vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("Slow down", 30));
      await expect(patch()).rejects.toBeInstanceOf(TooManyRequestsError);
      expect(processCustomCss).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("unchanged CSS and removals spend nothing from the custom CSS budget", async () => {
      const patch = (input: unknown) =>
        patchV3Survey(surveyWithCss, input, {
          requestId: "req",
          organizationId: "org_1",
          report: {},
          customCssPrincipal: "user_1",
        });

      await patch({ name: "Renamed" });
      await patch({ customCss: { light: "a{}", dark: "b{}" } });
      await patch({ customCss: { light: null, dark: "b{}" } });
      await patch({ customCss: null });

      expect(applyRateLimit).not.toHaveBeenCalled();
    });

    test("caller-supplied compiled output is rejected by the strict patch schema", async () => {
      await expect(
        patchV3Survey(
          surveyWithCss,
          { customCss: { light: "a{}", dark: null, compiled: "#fbjs{position:fixed}" } },
          { requestId: "req", organizationId: "org_1" }
        )
      ).rejects.toBeInstanceOf(V3SurveyReferenceValidationError);
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });
  });

  // ENG-6934: PATCH, the block routes and the MCP tools all end in patchV3Survey, so the matrix ids
  // written here are written for all of them.
  describe("matrix conditions by id (ENG-6934)", () => {
    const grid = (rows: string[], columns: string[]) => ({
      id: "grid",
      type: "matrix" as const,
      headline: { "en-US": "Rate each service" },
      required: false,
      shuffleOption: "none" as const,
      rows: rows.map((id) => ({ id, label: { "en-US": id } })),
      columns: columns.map((id) => ({ id, label: { "en-US": id } })),
    });
    const blocksWith = (
      matrix: ReturnType<typeof grid>,
      meta: Record<string, string>,
      rightOperand: Record<string, unknown>
    ) => [
      {
        id: "clbk1234567890123456789012",
        name: "Ratings",
        elements: [matrix],
        logic: [
          {
            id: "clrule34567890123456789012",
            conditions: {
              id: "clgrp234567890123456789012",
              connector: "and",
              conditions: [
                {
                  id: "clcond4567890123456789012",
                  leftOperand: { type: "element", value: "grid", meta },
                  operator: "equals",
                  rightOperand: { type: "static", ...rightOperand },
                },
              ],
            },
            actions: [{ id: "clact234567890123456789012", objective: "requireAnswer", target: "why" }],
          },
        ],
      },
      {
        id: "clbk2234567890123456789012",
        name: "Follow-up",
        elements: [{ id: "why", type: "openText", headline: { "en-US": "Why?" }, required: false }],
      },
    ];
    const writtenCondition = () => {
      const data = vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0].data as {
        blocks: { logic?: { conditions: { conditions: unknown[] } }[] }[];
      };
      return data.blocks[0].logic?.[0].conditions.conditions[0];
    };

    test("writes the ids next to positions a caller sent alone", async () => {
      const blocks = blocksWith(grid(["netflix", "disney"], ["poor", "good"]), { row: "1" }, { value: "0" });

      await patchV3Survey(currentSurvey, { blocks }, { requestId: "req_matrix_1", organizationId: "org_1" });

      expect(writtenCondition()).toMatchObject({
        leftOperand: { meta: { row: "1", rowId: "disney" } },
        rightOperand: { value: "0", columnId: "poor" },
      });
    });

    test("accepts the id form and rewrites stale positions from the ids", async () => {
      const blocks = blocksWith(
        grid(["disney", "netflix"], ["good", "poor"]),
        { row: "0", rowId: "netflix" },
        { value: "1", columnId: "good" }
      );

      await patchV3Survey(currentSurvey, { blocks }, { requestId: "req_matrix_2", organizationId: "org_1" });

      expect(writtenCondition()).toMatchObject({
        leftOperand: { meta: { row: "1", rowId: "netflix" } },
        rightOperand: { value: "0", columnId: "good" },
      });
    });

    test("re-syncs the survey's quotas after a row reorder, in the same transaction", async () => {
      const quotaCondition = (row: string) => ({
        id: "qc1",
        leftOperand: { type: "element", value: "grid", meta: { row, rowId: "netflix" } },
        operator: "equals",
        rightOperand: { type: "static", value: "0", columnId: "good" },
      });
      vi.mocked(prisma.surveyQuota.findMany).mockResolvedValueOnce([
        { id: "quota_1", logic: { connector: "and", conditions: [quotaCondition("0")] } },
      ] as never);
      const blocks = blocksWith(
        grid(["disney", "netflix"], ["good", "poor"]),
        { row: "1", rowId: "netflix" },
        { value: "0", columnId: "good" }
      );

      await patchV3Survey(
        currentSurvey,
        { blocks },
        { requestId: "req_matrix_quota", organizationId: "org_1" }
      );

      expect(prisma.surveyQuota.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "quota_1" },
          data: { logic: { connector: "and", conditions: [quotaCondition("1")] } },
        })
      );
    });

    // Only the survey row's own miss says the survey moved on; a quota deleted under the re-sync does not.
    test("reports a quota the re-sync lost as a database error, not a stale survey", async () => {
      vi.mocked(prisma.surveyQuota.findMany).mockResolvedValueOnce([
        {
          id: "quota_1",
          logic: {
            connector: "and",
            conditions: [
              {
                id: "qc1",
                leftOperand: { type: "element", value: "grid", meta: { row: "0", rowId: "netflix" } },
                operator: "equals",
                rightOperand: { type: "static", value: "0", columnId: "good" },
              },
            ],
          },
        },
      ] as never);
      vi.mocked(prisma.surveyQuota.update).mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("no rows", { code: "P2025", clientVersion: "7" })
      );
      const blocks = blocksWith(
        grid(["disney", "netflix"], ["good", "poor"]),
        { row: "1", rowId: "netflix" },
        { value: "0", columnId: "good" }
      );

      await expect(
        patchV3Survey(
          currentSurvey,
          { blocks },
          {
            requestId: "req_matrix_quota_gone",
            organizationId: "org_1",
            precondition: { expectedUpdatedAt: currentSurvey.updatedAt },
          }
        )
      ).rejects.toMatchObject({ name: "DatabaseError" });
      expect(prisma.survey.findFirst).not.toHaveBeenCalled();
    });

    test("leaves the quotas alone where quotas are not licensed", async () => {
      vi.mocked(getIsQuotasEnabled).mockResolvedValue(false);
      const blocks = blocksWith(
        grid(["disney", "netflix"], ["good", "poor"]),
        { row: "1", rowId: "netflix" },
        { value: "0", columnId: "good" }
      );

      await patchV3Survey(
        currentSurvey,
        { blocks },
        { requestId: "req_matrix_unlicensed", organizationId: "org_1" }
      );

      expect(getIsQuotasEnabled).toHaveBeenCalledWith("org_1");
      expect(prisma.surveyQuota.findMany).not.toHaveBeenCalled();
      expect(prisma.surveyQuota.update).not.toHaveBeenCalled();
    });

    test("refuses a column id the matrix doesn't have, with its path, and does not write", async () => {
      const blocks = blocksWith(
        grid(["netflix", "disney"], ["poor", "good"]),
        { row: "0", rowId: "netflix" },
        { value: "1", columnId: "great" }
      );

      await expect(
        patchV3Survey(currentSurvey, { blocks }, { requestId: "req_matrix_3", organizationId: "org_1" })
      ).rejects.toMatchObject({
        invalidParams: [
          expect.objectContaining({
            name: "blocks.0.logic.0.conditions.conditions.0.rightOperand.columnId",
          }),
        ],
      });
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });
  });

  describe("optimistic concurrency (ENG-3069)", () => {
    const expectedUpdatedAt = new Date("2026-04-21T10:00:00.000Z");
    const movedOnAt = new Date("2026-04-21T11:30:00.000Z");

    const rejectWithP2025 = (): void => {
      vi.mocked(prisma.survey.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("no rows", { code: "P2025", clientVersion: "7" })
      );
    };

    test("passes the expected updatedAt into the update's where clause", async () => {
      await patchV3Survey(
        currentSurvey,
        { name: "CAS" },
        { requestId: "req_cas_1", organizationId: "org_1", precondition: { expectedUpdatedAt } }
      );

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: currentSurvey.id, archivedAt: null, purgingAt: null, updatedAt: expectedUpdatedAt },
        })
      );
    });

    test("omits updatedAt from the where clause when no precondition is supplied", async () => {
      await patchV3Survey(
        currentSurvey,
        { name: "no CAS" },
        { requestId: "req_cas_2", organizationId: "org_1" }
      );

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: currentSurvey.id, archivedAt: null, purgingAt: null } })
      );
    });

    // ADR 0069: a published survey's earlier texts are derived from the survey as read, so even an
    // unconditional patch writes only onto that revision, and the loser of a race gets the stale 409.
    test("guards a published survey's write with the updatedAt it read when no precondition is supplied", async () => {
      const published = { ...currentSurvey, status: "inProgress" } as typeof currentSurvey;
      rejectWithP2025();
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({ updatedAt: movedOnAt } as never);

      await expect(
        patchV3Survey(published, { name: "raced" }, { requestId: "req_cas_2b", organizationId: "org_1" })
      ).rejects.toMatchObject({
        name: "V3SurveyStaleError",
        detectedAt: "write",
        currentUpdatedAt: movedOnAt,
      });
      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: currentSurvey.id,
            archivedAt: null,
            purgingAt: null,
            updatedAt: currentSurvey.updatedAt,
          },
        })
      );
    });

    // The publish computes earlier texts from the draft it read, so a competing publish that landed first
    // must win: this one gets the stale 409 instead of replacing the live texts.
    test("guards a draft's publish with the updatedAt it read when no precondition is supplied", async () => {
      rejectWithP2025();
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({ updatedAt: movedOnAt } as never);

      await expect(
        patchV3Survey(
          currentSurvey,
          { status: "inProgress" },
          { requestId: "req_cas_2c", organizationId: "org_1" }
        )
      ).rejects.toMatchObject({ name: "V3SurveyStaleError", detectedAt: "write" });
      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: currentSurvey.id,
            archivedAt: null,
            purgingAt: null,
            updatedAt: currentSurvey.updatedAt,
          },
        })
      );
    });

    test("rejects a stale precondition before attempting the write", async () => {
      const stale = new Date("2026-04-20T09:00:00.000Z");

      await expect(
        patchV3Survey(
          currentSurvey,
          { name: "stale" },
          { requestId: "req_cas_3", organizationId: "org_1", precondition: { expectedUpdatedAt: stale } }
        )
      ).rejects.toMatchObject({
        name: "V3SurveyStaleError",
        detectedAt: "read",
        expectedUpdatedAt: stale,
        currentUpdatedAt: currentSurvey.updatedAt,
      });

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("takes the precondition from a round-tripped body updatedAt when none is passed explicitly", async () => {
      // The PATCH route's whole promise: GET output is a valid PATCH body, and the echoed `updatedAt`
      // is the compare-and-set. That contract is one `??` in patchV3Survey; every other test here
      // feeds the precondition through the explicit argument, so without this one deleting the
      // fallback would leave the suite green and every round-tripping client silently unguarded.
      await patchV3Survey(
        currentSurvey,
        { name: "CAS from body", updatedAt: "2026-04-21T10:00:00.000Z" },
        { requestId: "req_cas_body_1", organizationId: "org_1" }
      );

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: currentSurvey.id, archivedAt: null, purgingAt: null, updatedAt: expectedUpdatedAt },
        })
      );
    });

    test("rejects a stale round-tripped body updatedAt before attempting the write", async () => {
      const stale = new Date("2026-04-20T09:00:00.000Z");

      await expect(
        patchV3Survey(
          currentSurvey,
          { name: "stale from body", updatedAt: stale.toISOString() },
          { requestId: "req_cas_body_2", organizationId: "org_1" }
        )
      ).rejects.toMatchObject({
        name: "V3SurveyStaleError",
        detectedAt: "read",
        expectedUpdatedAt: stale,
        currentUpdatedAt: currentSurvey.updatedAt,
      });

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("an explicit precondition wins over the body's updatedAt", async () => {
      // The block endpoints pass it explicitly; a body echo must not be able to weaken it.
      const stale = new Date("2026-04-20T09:00:00.000Z");

      await expect(
        patchV3Survey(
          currentSurvey,
          { name: "x", updatedAt: "2026-04-21T10:00:00.000Z" },
          { requestId: "req_cas_body_3", organizationId: "org_1", precondition: { expectedUpdatedAt: stale } }
        )
      ).rejects.toMatchObject({ name: "V3SurveyStaleError", expectedUpdatedAt: stale });
    });

    test("turns a P2025 under a precondition into a stale error carrying the live updatedAt", async () => {
      // The row moved on between the authorized read and the compare-and-set — the race the early
      // check cannot see.
      rejectWithP2025();
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({ updatedAt: movedOnAt } as never);

      await expect(
        patchV3Survey(
          currentSurvey,
          { name: "raced" },
          { requestId: "req_cas_4", organizationId: "org_1", precondition: { expectedUpdatedAt } }
        )
      ).rejects.toMatchObject({
        name: "V3SurveyStaleError",
        detectedAt: "write",
        currentUpdatedAt: movedOnAt,
      });

      expect(prisma.survey.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: currentSurvey.id, workspaceId: currentSurvey.workspaceId },
        })
      );
    });

    test("turns a P2025 into not-found when the survey is actually gone", async () => {
      rejectWithP2025();
      vi.mocked(prisma.survey.findFirst).mockResolvedValue(null);

      await expect(
        patchV3Survey(
          currentSurvey,
          { name: "deleted" },
          { requestId: "req_cas_5", organizationId: "org_1", precondition: { expectedUpdatedAt } }
        )
      ).rejects.toBeInstanceOf(ResourceNotFoundError);
    });

    test("turns a P2025 on a survey archived mid-request into the archived error, precondition or not", async () => {
      // The UPDATE's `where` carries `archivedAt: null`, so an archive that lands after the authorized
      // read misses the row instead of being written straight back to inProgress.
      rejectWithP2025();
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({
        updatedAt: currentSurvey.updatedAt,
        archivedAt: new Date("2026-04-21T10:30:00.000Z"),
      } as never);

      await expect(
        patchV3Survey(currentSurvey, { name: "x" }, { requestId: "req_cas_6", organizationId: "org_1" })
      ).rejects.toBeInstanceOf(V3SurveyArchivedError);
    });

    test("adds no updatedAt guard to an unconditional write without targeting", async () => {
      await patchV3Survey(
        currentSurvey,
        { name: "x" },
        { requestId: "req_cas_plain", organizationId: "org_1" }
      );

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: currentSurvey.id, archivedAt: null, purgingAt: null } })
      );
    });

    test("keeps a P2025 on a live, unarchived, unconditional row a database error", async () => {
      rejectWithP2025();
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({
        updatedAt: currentSurvey.updatedAt,
        archivedAt: null,
      } as never);

      await expect(
        patchV3Survey(currentSurvey, { name: "x" }, { requestId: "req_cas_7", organizationId: "org_1" })
      ).rejects.toBeInstanceOf(DatabaseError);
    });

    // ENG-7803: a survey being deleted keeps the upload elements its delete reads flat file keys by.
    test("answers a P2025 on a survey being deleted as not found", async () => {
      rejectWithP2025();
      vi.mocked(prisma.survey.findFirst, { partial: true }).mockResolvedValue({
        updatedAt: currentSurvey.updatedAt,
        archivedAt: null,
        purgingAt: new Date(),
      });

      await expect(
        patchV3Survey(currentSurvey, { name: "x" }, { requestId: "req_cas_8", organizationId: "org_1" })
      ).rejects.toBeInstanceOf(ResourceNotFoundError);
    });

    test("V3SurveyStaleError carries both timestamps for the 409 body", () => {
      const err = new V3SurveyStaleError(expectedUpdatedAt, movedOnAt, "write");
      expect(err.name).toBe("V3SurveyStaleError");
      expect(err.expectedUpdatedAt).toBe(expectedUpdatedAt);
      expect(err.currentUpdatedAt).toBe(movedOnAt);
    });
  });
});
