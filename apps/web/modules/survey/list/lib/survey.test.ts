import { createId } from "@paralleldrive/cuid2";
import { cache as reactCache } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { TActionClassType } from "@formbricks/types/action-classes";
import {
  AuthorizationError,
  DatabaseError,
  InvalidInputError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  TooManyRequestsError,
} from "@formbricks/types/errors";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { can } from "@/lib/authorization";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { checkForInvalidMediaInBlocks } from "@/lib/survey/utils";
import { validateInputs } from "@/lib/utils/validate";
import { assertCanUseBrandKit } from "@/modules/brand-kits/lib/authorization";
import { BrandKitNotUsableError } from "@/modules/brand-kits/lib/kit-errors";
import { lockBrandKitForUse } from "@/modules/brand-kits/lib/kit-use";
import { resolveCopiedSurveyCustomCss } from "@/modules/custom-css/lib/service";
import {
  RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE,
  SegmentRuleRefusedError,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { getQuotas } from "@/modules/ee/quotas/lib/quotas";
import { buildWhereClause } from "@/modules/survey/lib/utils";
import { doesWorkspaceExist, getWorkspaceWithLanguages } from "@/modules/survey/list/lib/workspace";
import { TWorkspaceWithLanguages } from "../types/surveys";
// Import the module to be tested
import { copySurveyToOtherWorkspace, getSurveyCount, getWorkspaceSurveyCount } from "./survey";

const UNENFORCED_CONTEXT = {
  enforced: false,
  isOrganizationAdmin: false,
  kind: "user",
  userId: "user_1",
} as const;

// Survey visibility (ENG-3282) is not enforced here: the readiness marker is off, not read from a database.
vi.mock("@/lib/authzed/scope-readiness", () => ({
  isSurveyVisibilityReady: vi.fn(() => Promise.resolve(false)),
}));
vi.mock("server-only", () => ({}));
const targetingMocks = vi.hoisted(() => ({
  assertNoAddedPrivateSegmentReferences: vi.fn(),
  assertNoAddedRestrictedSurveyReferences: vi.fn(),
  assertSegmentSurveyFiltersVisible: vi.fn(),
  resolveSurveyActorContext: vi.fn(),
}));
// Each workspace is on a contact directory of its own, `dir_<workspaceId>`, unless a test says otherwise.
vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  getWorkspaceContactDirectoryId: vi.fn((workspaceId: string) => Promise.resolve(`dir_${workspaceId}`)),
}));

vi.mock("@/modules/ee/contacts/segments/lib/helper", () => ({
  assertNoAddedPrivateSegmentReferences: targetingMocks.assertNoAddedPrivateSegmentReferences,
  assertNoAddedRestrictedSurveyReferences: targetingMocks.assertNoAddedRestrictedSurveyReferences,
  assertSegmentSurveyFiltersVisible: targetingMocks.assertSegmentSurveyFiltersVisible,
}));
vi.mock("@/lib/survey/visibility/actor-context", () => ({
  resolveSurveyActorContext: targetingMocks.resolveSurveyActorContext,
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    cache: vi.fn(<T>(fn: T) => fn), // Return the function itself, as reactCache is a HOF
  };
});

vi.mock("@/lib/survey/utils", () => ({
  checkForInvalidMediaInBlocks: vi.fn(() => ({ ok: true, data: undefined })),
}));

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({
  can: vi.fn(),
}));

vi.mock("@/lib/organization/service", () => ({
  getOrganizationByWorkspaceId: vi.fn(),
}));

vi.mock("@/modules/survey/lib/utils", () => ({
  buildWhereClause: vi.fn((filterCriteria) => (filterCriteria ? { name: filterCriteria.name } : {})),
}));

vi.mock("@/modules/survey/list/lib/workspace", () => ({
  doesWorkspaceExist: vi.fn(),
  getWorkspaceWithLanguages: vi.fn(),
}));

vi.mock("@paralleldrive/cuid2", () => ({
  createId: vi.fn(() => "new_cuid2_id"),
}));

vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsQuotasEnabled: vi.fn(),
}));

// ENG-2949: the copy's CSS decision is the shared service's (its rules have their own suite); here only
// that the copy asks it, with the destination's organization, and acts on the answer.
vi.mock("@/modules/custom-css/lib/service", () => ({
  resolveCopiedSurveyCustomCss: vi.fn(() => Promise.resolve({ customCss: null })),
}));

// ENG-7664: whether the source's kit is usable in the target is SpiceDB's decision (its own suite,
// `authorization.integration.test.ts`); here only that the copy asks it and acts on the answer.
vi.mock("@/modules/brand-kits/lib/authorization", () => ({
  assertCanUseBrandKit: vi.fn(() => Promise.resolve()),
}));

// The database half of the kit check (its own suite, `kit-use.integration.test.ts`).
vi.mock("@/modules/brand-kits/lib/kit-use", () => ({
  lockBrandKitForUse: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/modules/ee/quotas/lib/quotas", () => ({
  getQuotas: vi.fn(),
}));

vi.mock("@/lingodotdev/server", () => ({
  getTranslate: () =>
    Promise.resolve((key: string, params?: Record<string, unknown>) => {
      if (key === "common.duplicate_copy") return "(copy)";
      if (key === "common.duplicate_copy_number") return `(copy ${String(params?.copyNumber)})`;
      return key;
    }),
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    survey: {
      update: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
      delete: vi.fn(),
      create: vi.fn(),
    },
    segment: {
      delete: vi.fn(),
      findFirst: vi.fn(),
    },
    language: {
      // Added for language connectOrCreate in copySurvey
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    actionClass: {
      findMany: vi.fn(),
    },
    surveyQuota: {
      findMany: vi.fn(),
    },
    organization: {
      findFirst: vi.fn(),
    },
    workspace: {
      findUnique: vi.fn(),
    },
    // Added for the Embedded Data reconcile the copy runs (ENG-1978). `findMany` is ENG-3228: a
    // cross-workspace copy looks the source's shared fields up in the target's library before it
    // decides whether to link them or clone them.
    embeddedData: {
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
      findMany: vi.fn(),
    },
    surveyEmbeddedData: {
      findMany: vi.fn(),
      create: vi.fn(),
      deleteMany: vi.fn(),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn(),
    $executeRaw: vi.fn(),
  },
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
  },
}));

// Helper to reset mocks
const resetMocks = () => {
  vi.mocked(reactCache).mockClear();
  vi.mocked(checkForInvalidMediaInBlocks).mockClear();
  vi.mocked(validateInputs).mockClear();
  vi.mocked(buildWhereClause).mockClear();
  vi.mocked(doesWorkspaceExist).mockClear();
  vi.mocked(getWorkspaceWithLanguages).mockClear();
  vi.mocked(getOrganizationByWorkspaceId).mockClear();
  vi.mocked(createId).mockClear();
  vi.mocked(prisma.survey.findMany).mockReset();
  vi.mocked(prisma.survey.findUnique).mockReset();
  vi.mocked(prisma.survey.findFirst).mockReset();
  vi.mocked(prisma.survey.count).mockReset();
  vi.mocked(prisma.survey.delete).mockReset();
  vi.mocked(prisma.survey.create).mockReset();
  vi.mocked(prisma.segment.delete).mockReset();
  vi.mocked(prisma.segment.findFirst).mockReset();
  vi.mocked(prisma.actionClass.findMany).mockReset();
  vi.mocked(getQuotas).mockReset();
  vi.mocked(logger.error).mockClear();
  vi.mocked(can).mockReset();
  vi.mocked(can).mockResolvedValue(true);

  // copySurveyToOtherWorkspace wraps its writes in a transaction (ENG-1978) so the survey and its
  // Embedded Data rows land together. Reset first like every mock above — otherwise the call history
  // these tests assert on accumulates across tests — then run the callback against the same mocked
  // client, and start the copy with no existing links so the reconcile is a no-op unless a test says
  // otherwise.
  vi.mocked(prisma.$transaction).mockReset();
  vi.mocked(prisma.surveyEmbeddedData.findMany).mockReset();
  vi.mocked(prisma.surveyEmbeddedData.create).mockReset();
  vi.mocked(prisma.embeddedData.create).mockReset();

  vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
  vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue([]);
  vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([]);
  vi.mocked(prisma.embeddedData.create).mockResolvedValue({ id: "ed_1" } as never);
  vi.mocked(prisma.surveyEmbeddedData.create).mockResolvedValue({} as never);
  vi.mocked(assertCanUseBrandKit).mockReset();
  vi.mocked(assertCanUseBrandKit).mockResolvedValue(undefined);
  // The target workspace's name and Workspace default kit, as `resolveCopiedBrandKit` selects them.
  vi.mocked(prisma.workspace.findUnique).mockResolvedValue({
    name: "Sweden",
    defaultBrandKit: { id: "kit_electrolux", name: "Electrolux" },
  } as never);
};

const makePrismaKnownError = () =>
  new Prisma.PrismaClientKnownRequestError("Test Prisma Error", {
    code: "P2001",
    clientVersion: "test",
    meta: {},
  });

// Sample data
const workspaceId = "ws_1";
const surveyId = "survey_1";
const userId = "user_1";

describe("getSurveyCount", () => {
  beforeEach(() => {
    resetMocks();
  });

  test("should return survey count successfully", async () => {
    vi.mocked(prisma.survey.count).mockResolvedValue(5);
    const count = await getSurveyCount(workspaceId, undefined, UNENFORCED_CONTEXT);
    expect(count).toBe(5);
    expect(prisma.survey.count).toHaveBeenCalledWith({
      where: { workspaceId, AND: [] },
    });
    expect(validateInputs).toHaveBeenCalledWith([workspaceId, expect.any(Object)]);
  });

  test("should throw DatabaseError on Prisma error", async () => {
    const prismaError = makePrismaKnownError();
    vi.mocked(prisma.survey.count).mockRejectedValue(prismaError);
    await expect(getSurveyCount(workspaceId, undefined, UNENFORCED_CONTEXT)).rejects.toThrow(DatabaseError);
    expect(logger.error).toHaveBeenCalledWith(prismaError, "Error getting survey count");
  });

  test("should rethrow unknown error", async () => {
    const unknownError = new Error("Unknown error");
    vi.mocked(prisma.survey.count).mockRejectedValue(unknownError);
    await expect(getSurveyCount(workspaceId, undefined, UNENFORCED_CONTEXT)).rejects.toThrow(unknownError);
  });
});

const mockSourceBlocks: TSurveyBlock[] = [
  {
    id: "block1",
    name: "Block 1",
    elements: [
      {
        id: "q1",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Question 1" },
        required: true,
        inputType: "text",
        charLimit: { enabled: false },
      },
    ],
  },
];

const mockExistingSurveyDetails = {
  name: "Original Survey",
  // A legacy survey type the database can still hold
  type: "web" as unknown as TSurvey["type"],
  languages: [{ default: true, enabled: true, language: { code: "en", alias: "English" } }],
  welcomeCard: {
    enabled: true,
    headline: { default: "Welcome!" },
    timeToFinish: false,
    showResponseCount: false,
  },
  blocks: mockSourceBlocks,
  questions: [],
  endings: [{ id: "ending1", type: "endScreen" as const, headline: { default: "Thanks!" } }],
  // ENG-3228: the copy plans its Embedded Data off the source's ROWS, so this relation is what
  // decides which fields the duplicate gets and who owns each one — since ENG-2404 it is all there is.
  embeddedDataLinks: [
    {
      storageKey: "var_cuid",
      embeddedData: {
        id: "ed_var",
        key: null,
        name: "score",
        source: "computed" as const,
        dataType: "number" as const,
        defaultValue: 0,
        locked: false,
      },
    },
    {
      storageKey: "plan",
      embeddedData: {
        id: "ed_plan",
        key: null,
        name: "plan",
        source: "ingested" as const,
        dataType: "string" as const,
        defaultValue: null,
        locked: false,
      },
    },
  ],
  surveyClosedMessage: { enabled: false },
  singleUse: { enabled: false, isEncrypted: false },
  workspaceOverwrites: null,
  styling: { brandColor: { light: "#64748b" } },
  brandKit: { id: "kit_source", name: "Source kit" },
  _count: { distributions: 0 },
  segment: null,
  followUps: [{ name: "Follow Up 1", trigger: {}, action: {} }],
  displayOption: "respondMultiple" as const,
  recontactDays: 7,
  displayLimit: 5,
  triggers: [
    {
      actionClass: {
        id: "ac1",
        name: "Code Action",
        workspaceId,
        description: "",
        type: "code" as TActionClassType,
        key: "code_action_key",
        noCodeConfig: null,
      },
    },
    {
      actionClass: {
        id: "ac2",
        name: "No-Code Action",
        workspaceId,
        description: "",
        type: "noCode" as TActionClassType,
        key: null,
        noCodeConfig: { type: "url" },
      },
    },
  ],
};

describe("copySurveyToOtherWorkspace", () => {
  const sourceWorkspaceId = "proj_source";
  const targetWorkspaceId = "proj_target";

  const mockSourceWorkspace: TWorkspaceWithLanguages = {
    id: sourceWorkspaceId,
    languages: [{ code: "en", alias: "English" }],
  };
  const mockTargetWorkspace: TWorkspaceWithLanguages = {
    id: targetWorkspaceId,
    languages: [{ code: "en", alias: "English" }],
  };

  const mockNewSurveyResult = {
    id: "new_cuid2_id",
    workspaceId: targetWorkspaceId,
    segment: null,
    triggers: [
      { actionClass: { id: "new_ac1", name: "Code Action", workspaceId: targetWorkspaceId } },
      { actionClass: { id: "new_ac2", name: "No-Code Action", workspaceId: targetWorkspaceId } },
    ],
    languages: [{ language: { code: "en" } }],
  };

  beforeEach(() => {
    resetMocks();
    vi.mocked(createId).mockReturnValue("new_cuid2_id");
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(mockExistingSurveyDetails);
    vi.mocked(doesWorkspaceExist).mockResolvedValue(sourceWorkspaceId);
    vi.mocked(getWorkspaceWithLanguages)
      .mockResolvedValueOnce(mockSourceWorkspace)
      .mockResolvedValueOnce(mockTargetWorkspace);
    vi.mocked(getIsQuotasEnabled).mockResolvedValue(true);
    vi.mocked(prisma.survey.create, { partial: true }).mockResolvedValue(mockNewSurveyResult);
    vi.mocked(prisma.segment.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.actionClass.findMany).mockResolvedValue([]);
    vi.mocked(prisma.surveyQuota.findMany).mockResolvedValue([]);
    vi.mocked(getQuotas).mockResolvedValue([]);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({
      billing: {},
      id: "org_123",
    } as Awaited<ReturnType<typeof getOrganizationByWorkspaceId>>);
  });

  test("should copy survey to a different workspace successfully", async () => {
    const newSurvey = await copySurveyToOtherWorkspace(
      sourceWorkspaceId,
      surveyId,
      targetWorkspaceId,
      userId
    );

    expect(newSurvey).toBeDefined();
    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          id: "new_cuid2_id",
          name: `${mockExistingSurveyDetails.name} (copy)`,
          workspace: { connect: { id: targetWorkspaceId } },
          creator: { connect: { id: userId } },
          status: "draft",
          triggers: {
            create: [
              expect.objectContaining({
                actionClass: {
                  connectOrCreate: {
                    where: {
                      key_workspaceId: { key: "code_action_key", workspaceId: targetWorkspaceId },
                    },
                    create: expect.objectContaining({ name: "Code Action", key: "code_action_key" }),
                  },
                },
              }),
              expect.objectContaining({
                actionClass: {
                  connectOrCreate: {
                    where: {
                      name_workspaceId: { name: "No-Code Action", workspaceId: targetWorkspaceId },
                    },
                    create: expect.objectContaining({
                      name: "No-Code Action",
                      noCodeConfig: { type: "url" },
                    }),
                  },
                },
              }),
            ],
          },
        }),
      })
    );
    expect(checkForInvalidMediaInBlocks).toHaveBeenCalledWith([
      expect.objectContaining({ id: "block1", name: "Block 1" }),
    ]);
  });

  // Resolve only what the query selects, the way Prisma does. Returning the whole survey regardless
  // of the `select` would let these tests pass even when a column is never read — which is the bug.
  const mockSourceSurvey = (columns: Record<string, unknown>) => {
    const sourceSurvey: Record<string, unknown> = { ...mockExistingSurveyDetails, ...columns };
    vi.mocked(prisma.survey.findUnique).mockImplementation((({ select }: { select: object }) =>
      Promise.resolve(
        Object.fromEntries(Object.keys(select).map((column) => [column, sourceSurvey[column]]))
      )) as never);
  };

  test("keeps every code of the source and codes what an older survey never had (ENG-6782)", async () => {
    mockSourceSurvey({
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "a",
              type: "multipleChoiceSingle",
              code: "age",
              headline: { default: "Age?" },
              choices: [
                { id: "c1", code: "7", label: { default: "Young" } },
                { id: "c2", label: { default: "Old" } },
              ],
            },
            { id: "b", type: "openText", headline: { default: "Why?" } },
          ],
        },
      ],
    });

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

    const { data } = vi.mocked(prisma.survey.create).mock.calls[0][0] as unknown as {
      data: { blocks: { elements: { code: string; choices?: { code: string }[] }[] }[] };
    };
    const [first, second] = data.blocks[0].elements;
    expect(first.code).toBe("age");
    expect(first.choices?.map((choice) => choice.code)).toEqual(["7", "8"]);
    expect(second.code).toBe("q1");
  });

  test("leaves the source's earlier texts behind, as the copy has no answers yet (ADR 0069)", async () => {
    mockSourceSurvey({
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "a",
              type: "multipleChoiceSingle",
              code: "fruit",
              headline: { default: "Fruit?" },
              choices: [
                { id: "c1", code: "1", label: { default: "Apple" }, earlierLabels: { default: ["Pear"] } },
              ],
            },
          ],
        },
      ],
    });

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

    const { data } = vi.mocked(prisma.survey.create).mock.calls[0][0] as unknown as {
      data: { blocks: { elements: { choices: Record<string, unknown>[] }[] }[] };
    };
    expect(data.blocks[0].elements[0].choices[0]).toEqual({
      id: "c1",
      code: "1",
      label: { default: "Apple" },
    });
  });

  test("carries the source survey's behaviour and security settings onto the copy", async () => {
    const configuredSettings = {
      pin: "1234",
      autoComplete: 50,
      autoClose: 30,
      keepEndingCardOpen: true,
      delay: 5,
      redirectUrl: "https://example.com/thanks",
      displayPercentage: 25,
      showLanguageSwitch: true,
      autoSelectLanguage: true,
      recaptcha: { enabled: true, threshold: 0.5 },
      isVerifyEmailEnabled: true,
      isAnonymizeResponsesEnabled: true,
      isCaptureIpEnabled: true,
      isBackButtonHidden: true,
      isAutoProgressingEnabled: true,
      metadata: { title: { default: "Shared title" } },
      customHeadScripts: "<script>analytics()</script>",
      customHeadScriptsMode: "replace",
      inlineTriggers: { codeConfig: { identifier: "inline" } },
    };
    mockSourceSurvey(configuredSettings);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining(configuredSettings) })
    );
  });

  test("carries the show conditions onto the copy, as their own object", async () => {
    const showConditions = {
      id: "grp1",
      connector: "and",
      conditions: [
        {
          id: "cnd1",
          leftOperand: { type: "page", value: "currentUrl" },
          operator: "pathIsAnyOf",
          rightOperand: { type: "static", value: ["/pricing"] },
        },
      ],
    };
    mockSourceSurvey({ showConditions });

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    const { data } = vi.mocked(prisma.survey.create).mock.calls[0][0];
    expect(data.showConditions).toEqual(showConditions);
    expect(data.showConditions).not.toBe(showConditions);
  });

  test("does not carry the scheduling dates onto the copy", async () => {
    // The scheduler closes an `inProgress` survey whose `closeOn` has passed, so a copy that
    // inherited a past date would complete itself on the first tick after the user publishes it.
    mockSourceSurvey({ publishOn: new Date("2020-01-01"), closeOn: new Date("2020-02-01") });

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

    const { data } = vi.mocked(prisma.survey.create).mock.calls[0][0];
    expect(data).not.toHaveProperty("publishOn");
    expect(data).not.toHaveProperty("closeOn");
  });

  test("keeps head scripts on a copy to another workspace, but adds them to the target's own", async () => {
    // "replace" would switch off the target workspace's head scripts on the copy. A same-workspace
    // duplicate keeps "replace"; the settings test above covers that.
    mockSourceSurvey({ customHeadScripts: "<script>analytics()</script>", customHeadScriptsMode: "replace" });

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          customHeadScripts: "<script>analytics()</script>",
          customHeadScriptsMode: "add",
        }),
      })
    );
  });

  test("refuses to carry head scripts into a workspace the user cannot manage", async () => {
    mockSourceSurvey({ customHeadScripts: "<script>analytics()</script>", customHeadScriptsMode: "add" });
    vi.mocked(can).mockResolvedValue(false);

    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(OperationNotAllowedError);

    expect(can).toHaveBeenCalledWith({ type: "user", id: userId }, "workspace.manage", {
      type: "workspace",
      id: targetWorkspaceId,
    });
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("duplicates a survey with head scripts in its own workspace without Manage access", async () => {
    // The scripts were already approved for this workspace, so a Read & write member can duplicate.
    vi.mocked(getWorkspaceWithLanguages).mockReset();
    vi.mocked(getWorkspaceWithLanguages).mockResolvedValue(mockSourceWorkspace);
    mockSourceSurvey({ customHeadScripts: "<script>analytics()</script>", customHeadScriptsMode: "add" });
    vi.mocked(can).mockResolvedValue(false);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

    expect(can).not.toHaveBeenCalled();
    expect(prisma.survey.create).toHaveBeenCalled();
  });

  describe("brand kit (ENG-7664)", () => {
    test("keeps the source's kit when it is available in the target workspace", async () => {
      mockSourceSurvey({ brandKit: { id: "kit_aeg", name: "AEG" } });

      const result = await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

      expect(assertCanUseBrandKit).toHaveBeenCalledWith({
        actor: { type: "user", id: userId },
        brandKitId: "kit_aeg",
        workspaceId: targetWorkspaceId,
      });
      const { data } = vi.mocked(prisma.survey.create).mock.calls[0][0];
      expect(data.brandKit).toEqual({ connect: { id: "kit_aeg" } });
      expect(result).not.toHaveProperty("brandKitNotice");
    });

    test("gives the copy the target's Workspace default kit, and says so, when the kit is not available there", async () => {
      mockSourceSurvey({
        brandKit: { id: "kit_aeg", name: "AEG" },
        styling: { brandColor: { light: "#f00" } },
      });
      vi.mocked(assertCanUseBrandKit).mockRejectedValueOnce(
        new AuthorizationError("Brand kit is not available in this workspace")
      );

      const result = await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

      const { data } = vi.mocked(prisma.survey.create).mock.calls[0][0];
      expect(data.brandKit).toEqual({ connect: { id: "kit_electrolux" } });
      // Survey-level styling is copied as-is, whichever kit the copy gets.
      expect(data.styling).toEqual({ brandColor: { light: "#f00" } });
      expect(result).toMatchObject({
        brandKitNotice: { kitName: "AEG", workspaceName: "Sweden", fallbackKitName: "Electrolux" },
      });
    });

    test("re-checks the kit it connects inside the copy's transaction, and a refusal there fails the copy", async () => {
      mockSourceSurvey({ brandKit: { id: "kit_aeg", name: "AEG" } });
      vi.mocked(lockBrandKitForUse).mockRejectedValueOnce(
        new BrandKitNotUsableError("not_available", "kit_aeg")
      );

      await expect(
        copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
      ).rejects.toBeInstanceOf(BrandKitNotUsableError);
      expect(lockBrandKitForUse).toHaveBeenCalledWith(expect.anything(), {
        brandKitId: "kit_aeg",
        workspaceId: targetWorkspaceId,
      });
      expect(prisma.survey.create).not.toHaveBeenCalled();
    });

    test("a failed availability check other than a refusal fails the copy", async () => {
      mockSourceSurvey({ brandKit: { id: "kit_aeg", name: "AEG" } });
      vi.mocked(assertCanUseBrandKit).mockRejectedValueOnce(new Error("SpiceDB unreachable"));

      await expect(
        copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
      ).rejects.toThrow("SpiceDB unreachable");
      expect(prisma.survey.create).not.toHaveBeenCalled();
    });
  });

  describe("custom CSS (ENG-2949)", () => {
    const sourceCss = {
      light: { source: ".a{}", compiled: "@layer fb-survey{.a}" },
      dark: null,
      processorVersion: 1,
    };
    const processedCss = { ...sourceCss, light: { source: ".a{}", compiled: "NEW" }, processorVersion: 2 };

    test("carries the source's CSS as source, processed for the destination organization", async () => {
      mockSourceSurvey({ customCss: sourceCss });
      vi.mocked(resolveCopiedSurveyCustomCss).mockResolvedValueOnce({ customCss: processedCss });

      const result = await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

      // Charged to the user copying it, on the budget every other custom CSS write spends.
      expect(resolveCopiedSurveyCustomCss).toHaveBeenCalledWith({
        source: sourceCss,
        destinationOrganizationId: "org_123",
        principal: userId,
      });
      const { data } = vi.mocked(prisma.survey.create).mock.calls[0][0];
      expect(data.customCss).toEqual(processedCss);
      expect(result).not.toHaveProperty("customCssNotice");
      // The source survey is only ever read: the client mock here has no survey write but `create`.
      expect(prisma.survey.create).toHaveBeenCalledTimes(1);
    });

    test("a destination without the plan still gets the copy — without the CSS, and with a notice", async () => {
      mockSourceSurvey({ customCss: sourceCss });
      vi.mocked(resolveCopiedSurveyCustomCss).mockResolvedValueOnce({
        customCss: null,
        notice: "plan_required",
      });

      const result = await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

      expect(prisma.survey.create).toHaveBeenCalled();
      expect(vi.mocked(prisma.survey.create).mock.calls[0][0].data).not.toHaveProperty("customCss");
      expect(result).toMatchObject({ id: "new_cuid2_id", customCssNotice: "plan_required" });
    });

    test("a spent custom CSS budget refuses the copy before anything is written", async () => {
      mockSourceSurvey({ customCss: sourceCss });
      vi.mocked(resolveCopiedSurveyCustomCss).mockRejectedValueOnce(new TooManyRequestsError("Slow down"));

      await expect(
        copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
      ).rejects.toBeInstanceOf(TooManyRequestsError);
      expect(prisma.survey.create).not.toHaveBeenCalled();
    });

    test("a duplicate in the same workspace follows the same policy", async () => {
      vi.mocked(getWorkspaceWithLanguages).mockReset();
      vi.mocked(getWorkspaceWithLanguages).mockResolvedValue(mockSourceWorkspace);
      mockSourceSurvey({ customCss: sourceCss });
      vi.mocked(resolveCopiedSurveyCustomCss).mockResolvedValueOnce({
        customCss: null,
        notice: "plan_required",
      });

      const result = await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

      expect(result).toMatchObject({ customCssNotice: "plan_required" });
    });
  });

  test("accounts for every Survey column, so a new one cannot be dropped silently", async () => {
    // The copy is built by spreading whatever `getExistingSurvey` selects, so a column that is
    // neither selected nor listed below is reset to its database default without anyone noticing.
    // That is the ENG-2144 bug, and #6802 before it. Adding a Survey column fails this test until
    // you decide which side it belongs on.
    const RESET_ON_COPY = new Set([
      "variables",
      "hiddenFields",
      "ownershipInitialized",
      // Identity and ownership: the copy is a new row in a workspace the caller chose.
      "id",
      "createdAt",
      "updatedAt",
      "workspaceId",
      "createdBy",
      // Not reset: the copy reconnects or recreates the segment through the `segment` relation.
      "segmentId",
      // Lifecycle: every copy starts as an unpublished, unarchived draft with its own link.
      "status",
      "archivedAt",
      "purgingAt",
      "slug",
      "publishOn",
      "closeOn",
      // Visibility (ENG-3282): the copy gets its own creation facts — owned by the actor, restricted or
      // workspace-visible by who made it — never the source survey's owner, state or history.
      "visibility",
      "ownerId",
      "visibilityVersion",
      "visibilityProjectedVersion",
      "visibilityPending",
      "visibilityChangedAt",
      "visibilityChangedById",
      // Not reset: the copy connects a kit it can use through the `brandKit` relation (ENG-7664).
      "brandKitId",
    ]);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

    const { select } = vi.mocked(prisma.survey.findUnique).mock.calls[0][0];
    const unaccounted = Object.keys(Prisma.SurveyScalarFieldEnum).filter(
      (column) => !(column in (select ?? {})) && !RESET_ON_COPY.has(column)
    );

    expect(unaccounted).toEqual([]);
  });

  test("defines the copied survey's embedded data in the TARGET workspace, not the source", async () => {
    // The function's `workspaceId` argument is the source. Reading it instead of the created
    // survey's own workspace would define the fields in the wrong tenant — which the composite
    // foreign keys then reject, leaving the copy with no fields at all.
    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    const workspaces = vi
      .mocked(prisma.embeddedData.create)
      .mock.calls.map(([args]) => (args as { data: { workspaceId: string } }).data.workspaceId);

    expect(workspaces).toHaveLength(2);
    expect(new Set(workspaces)).toEqual(new Set([targetWorkspaceId]));
  });

  test("re-creates the copied survey's variables and hidden fields under their original keys", async () => {
    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    const links = vi
      .mocked(prisma.surveyEmbeddedData.create)
      .mock.calls.map(([args]) => (args as { data: { storageKey: string; order: number } }).data);

    // A variable keeps its cuid and a hidden field its name, so the copy's recall tokens — cloned
    // verbatim from the source — still resolve. The positions come across too, so the copy exports
    // its columns in the same order as the survey it was made from.
    expect(links.map(({ storageKey, order }) => [storageKey, order])).toEqual([
      ["var_cuid", 0],
      ["plan", 1],
    ]);
  });

  test("never writes the dropped legacy columns, and returns the legacy keys derived from the plan", async () => {
    // ENG-2404: `Survey` has no `variables` / `hiddenFields` column. The result still carries both
    // (it is the audit log's `newObject`), derived from the plan the rows were written from.
    const newSurvey = await copySurveyToOtherWorkspace(
      sourceWorkspaceId,
      surveyId,
      targetWorkspaceId,
      userId
    );

    const [[createArgs]] = vi.mocked(prisma.survey.create).mock.calls;
    expect(createArgs.data).not.toHaveProperty("variables");
    expect(createArgs.data).not.toHaveProperty("hiddenFields");
    expect(createArgs.select).not.toHaveProperty("variables");
    expect(newSurvey.variables).toEqual([{ id: "var_cuid", name: "score", type: "number", value: 0 }]);
    expect(newSurvey.hiddenFields).toEqual({ enabled: true, fieldIds: ["plan"] });
  });

  test("a source with no rows copies no fields — zero rows is zero fields", async () => {
    // The zero-row fallback to the legacy columns went with the columns (ENG-2404): the migration
    // that dropped them gave every survey still without links its rows first.
    vi.mocked(prisma.survey.findUnique).mockResolvedValue({
      ...mockExistingSurveyDetails,
      embeddedDataLinks: [],
    } as unknown as Awaited<ReturnType<typeof prisma.survey.findUnique>>);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    expect(prisma.surveyEmbeddedData.create).not.toHaveBeenCalled();
    expect(prisma.embeddedData.create).not.toHaveBeenCalled();
  });

  describe("a shared field, on copy (ENG-3228)", () => {
    // A shared field is a link to a workspace-owned definition, so what a copy does with it depends
    // on where the copy lands. Definitions never cross a workspace boundary.
    const sharedSourceRow = {
      id: "ed_shared_source",
      key: "plan_tier",
      name: "Plan tier",
      source: "ingested" as const,
      dataType: "string" as const,
      defaultValue: "free",
      locked: true,
    };

    const surveyWithSharedField = {
      ...mockExistingSurveyDetails,
      embeddedDataLinks: [{ storageKey: "plan_tier", embeddedData: sharedSourceRow }],
    };

    const createdLinks = () =>
      vi
        .mocked(prisma.surveyEmbeddedData.create)
        .mock.calls.map(([args]) => (args as { data: { embeddedDataId: string } }).data);

    beforeEach(() => {
      vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithSharedField);
    });

    test("re-links the same library row when the copy stays in the workspace", async () => {
      vi.mocked(getWorkspaceWithLanguages).mockReset();
      vi.mocked(getWorkspaceWithLanguages).mockResolvedValue(mockSourceWorkspace);
      // The reconcile re-reads every shared row it is asked to link before it writes anything, so
      // the row has to exist even on the path where the copy never looked a library up.
      vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([sharedSourceRow] as never);

      await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

      // The library row is right there, so the two surveys go on sharing one definition.
      expect(prisma.embeddedData.create).not.toHaveBeenCalled();
      expect(createdLinks()).toEqual([expect.objectContaining({ embeddedDataId: "ed_shared_source" })]);
    });

    test("links the target workspace's own row when its library has the same field", async () => {
      vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([
        { ...sharedSourceRow, id: "ed_shared_target" },
      ] as never);

      await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

      expect(prisma.embeddedData.create).not.toHaveBeenCalled();
      expect(createdLinks()).toEqual([expect.objectContaining({ embeddedDataId: "ed_shared_target" })]);
    });

    test("localizes the field when the target's library answers the key with a different field", async () => {
      // Same key, different source: a `plan_tier` that is ingested text here and computed there is a
      // different field wearing the same name, so linking it would change what the copy resolves.
      vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([
        { ...sharedSourceRow, id: "ed_other", source: "computed" },
      ] as never);

      await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

      // Localized rather than dropped, and named after the library KEY: a local field's name is the
      // legacy hidden field id the copy's columns carry, and `Plan tier` is not a legal one.
      expect(prisma.embeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            key: null,
            name: "plan_tier",
            source: "ingested",
            dataType: "string",
            defaultValue: "free",
            locked: true,
            workspaceId: targetWorkspaceId,
          }),
        })
      );
    });

    test("localizes the field when the target's library has nothing under the key", async () => {
      await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

      expect(prisma.embeddedData.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { workspaceId: targetWorkspaceId, surveyId: null, key: { in: ["plan_tier"] } },
        })
      );
      expect(prisma.embeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ key: null, name: "plan_tier" }) })
      );
    });
  });

  test("should copy survey to the same workspace successfully", async () => {
    vi.mocked(getWorkspaceWithLanguages).mockReset();
    vi.mocked(getWorkspaceWithLanguages).mockResolvedValue(mockSourceWorkspace);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId);

    expect(getWorkspaceWithLanguages).toHaveBeenCalledTimes(1);
    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          workspace: { connect: { id: sourceWorkspaceId } },
          triggers: {
            create: [
              { actionClass: { connect: { id: "ac1" } } },
              { actionClass: { connect: { id: "ac2" } } },
            ],
          },
        }),
      })
    );
  });

  // ENG-6870: a same-workspace copy keeps the targeting, so the copier must see what it reads.
  test("refuses a copy whose targeting reads a survey hidden from the copier where it lands", async () => {
    const memberActor = { enforced: true, isOrganizationAdmin: false, kind: "user", userId };
    const filters = [{ id: "f1", connector: null, resource: [] }];
    vi.mocked(prisma.survey.findUnique).mockResolvedValue({
      ...mockExistingSurveyDetails,
      segment: { id: "seg_public", title: "Public Segment", isPrivate: false, filters },
    } as unknown as Awaited<ReturnType<typeof prisma.survey.findUnique>>);
    targetingMocks.resolveSurveyActorContext.mockResolvedValue(memberActor);
    const refused = new Error("Segment filters reference a survey you don't have access to");
    targetingMocks.assertSegmentSurveyFiltersVisible.mockRejectedValueOnce(refused);

    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId)
    ).rejects.toBe(refused);
    expect(targetingMocks.assertSegmentSurveyFiltersVisible).toHaveBeenCalledWith(
      filters,
      sourceWorkspaceId,
      memberActor,
      "seg_public"
    );
    expect(prisma.survey.create).not.toHaveBeenCalled();

    // Into another workspace the copied filters are checked there: an id foreign to the source can be a
    // hidden survey in the target.
    targetingMocks.assertSegmentSurveyFiltersVisible.mockClear();
    targetingMocks.assertSegmentSurveyFiltersVisible.mockRejectedValueOnce(refused);
    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toBe(refused);
    expect(targetingMocks.assertSegmentSurveyFiltersVisible).toHaveBeenCalledWith(
      filters,
      targetWorkspaceId,
      memberActor,
      undefined
    );
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("should handle private segment: create new private segment in target", async () => {
    const surveyWithPrivateSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_private", isPrivate: true, filters: [{ type: "user", value: "test" }] },
    };
    vi.mocked(prisma.survey.findUnique, { partial: true, deep: true }).mockResolvedValue(
      surveyWithPrivateSegment
    );

    const mockNewSurveyWithSegment = { ...mockNewSurveyResult, segment: { id: "new_seg_private" } };
    vi.mocked(prisma.survey.create, { partial: true }).mockResolvedValue(mockNewSurveyWithSegment);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          segment: {
            create: {
              title: "new_cuid2_id",
              isPrivate: true,
              filters: surveyWithPrivateSegment.segment.filters,
              workspace: { connect: { id: targetWorkspaceId } },
              directory: { connect: { id: `dir_${targetWorkspaceId}` } },
            },
          },
        }),
      })
    );
  });

  test("refuses a copy whose private segment would nest another survey's private segment (ENG-7269)", async () => {
    const surveyWithPrivateSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_private", isPrivate: true, filters: [{ type: "user", value: "test" }] },
    };
    vi.mocked(prisma.survey.findUnique, { partial: true, deep: true }).mockResolvedValue(
      surveyWithPrivateSegment
    );
    targetingMocks.assertNoAddedPrivateSegmentReferences.mockRejectedValueOnce(
      new InvalidInputError("A segment filter can't use a survey's own targeting segment")
    );

    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(InvalidInputError);
    expect(targetingMocks.assertNoAddedPrivateSegmentReferences).toHaveBeenCalledWith(
      surveyWithPrivateSegment.segment.filters,
      [],
      targetWorkspaceId,
      `dir_${targetWorkspaceId}`
    );
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("refuses a copy whose private segment names a Restricted survey, its source included (ENG-7539)", async () => {
    const surveyWithPrivateSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_private", isPrivate: true, filters: [{ type: "user", value: "test" }] },
    };
    vi.mocked(prisma.survey.findUnique, { partial: true, deep: true }).mockResolvedValue(
      surveyWithPrivateSegment
    );
    targetingMocks.assertNoAddedRestrictedSurveyReferences.mockRejectedValueOnce(
      new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE)
    );

    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE);
    // Every reference of the copy is new: no survey is exempt.
    // Every id is looked up among the source's surveys (CodeRabbit 4928619113).
    expect(targetingMocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(
      surveyWithPrivateSegment.segment.filters,
      [],
      { workspaceIds: [sourceWorkspaceId], directoryId: null }
    );
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("refuses a copy naming a Restricted survey of the target's scope, outside the source's (ENG-7539)", async () => {
    const surveyWithPrivateSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_private", isPrivate: true, filters: [{ type: "user", value: "test" }] },
    };
    vi.mocked(prisma.survey.findUnique, { partial: true, deep: true }).mockResolvedValue(
      surveyWithPrivateSegment
    );
    // The source's scope holds no Restricted survey; the target's does (CodeRabbit 4929380472).
    targetingMocks.assertNoAddedRestrictedSurveyReferences
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE));

    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE);
    expect(targetingMocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenLastCalledWith(
      surveyWithPrivateSegment.segment.filters,
      [],
      expect.objectContaining({ workspaceIds: [targetWorkspaceId] })
    );
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("refuses a cross-workspace copy whose recreated shared segment names a Restricted survey (ENG-7539)", async () => {
    const surveyWithPublicSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_public", title: "Public Segment", isPrivate: false, filters: [{ id: "f" }] },
    };
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithPublicSegment);
    vi.mocked(doesWorkspaceExist).mockResolvedValue(sourceWorkspaceId);
    vi.mocked(getWorkspaceWithLanguages)
      .mockResolvedValueOnce(mockSourceWorkspace)
      .mockResolvedValueOnce(mockTargetWorkspace);
    targetingMocks.assertNoAddedRestrictedSurveyReferences.mockRejectedValueOnce(
      new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE)
    );

    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(SegmentRuleRefusedError);
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("refuses a cross-workspace copy whose shared segment nests a private segment there (ENG-7269)", async () => {
    const surveyWithPublicSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_public", title: "Public Segment", isPrivate: false, filters: [{ id: "nests" }] },
    };
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithPublicSegment);
    vi.mocked(doesWorkspaceExist).mockResolvedValue(sourceWorkspaceId);
    vi.mocked(getWorkspaceWithLanguages)
      .mockResolvedValueOnce(mockSourceWorkspace)
      .mockResolvedValueOnce(mockTargetWorkspace);
    targetingMocks.assertNoAddedPrivateSegmentReferences.mockRejectedValueOnce(
      new InvalidInputError("A segment filter can't use a survey's own targeting segment")
    );

    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(InvalidInputError);
    expect(targetingMocks.assertNoAddedPrivateSegmentReferences).toHaveBeenCalledWith(
      surveyWithPublicSegment.segment.filters,
      [],
      targetWorkspaceId,
      `dir_${targetWorkspaceId}`
    );
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("should handle public segment: connect if same workspace, create new if different workspace (no existing in target)", async () => {
    const surveyWithPublicSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_public", title: "Public Segment", isPrivate: false, filters: [] },
    };
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithPublicSegment);
    vi.mocked(getWorkspaceWithLanguages)
      .mockReset() // for same workspace part
      .mockResolvedValueOnce(mockSourceWorkspace);

    // Case 1: Same workspace
    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, sourceWorkspaceId, userId); // target is same
    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          segment: { connect: { id: "seg_public" } },
        }),
      })
    );

    // Reset for different env part
    resetMocks();
    vi.mocked(createId).mockReturnValue("new_cuid2_id");
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithPublicSegment);
    vi.mocked(doesWorkspaceExist).mockResolvedValue(sourceWorkspaceId);
    vi.mocked(getWorkspaceWithLanguages)
      .mockResolvedValueOnce(mockSourceWorkspace)
      .mockResolvedValueOnce(mockTargetWorkspace);
    vi.mocked(prisma.survey.create, { partial: true }).mockResolvedValue(mockNewSurveyResult);
    vi.mocked(prisma.segment.findFirst).mockResolvedValue(null); // No existing public segment with same title in target
    vi.mocked(prisma.actionClass.findMany).mockResolvedValue([]);
    vi.mocked(getQuotas).mockResolvedValue([]);
    vi.mocked(getIsQuotasEnabled).mockResolvedValue(true);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({
      billing: {},
      id: "org_123",
    } as Awaited<ReturnType<typeof getOrganizationByWorkspaceId>>);

    // Case 2: Different workspace, segment with same title does not exist in target
    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);
    // ENG-7269: the copied tree is new in the target workspace, so its references are checked there.
    expect(targetingMocks.assertNoAddedPrivateSegmentReferences).toHaveBeenCalledWith(
      surveyWithPublicSegment.segment.filters,
      [],
      targetWorkspaceId,
      `dir_${targetWorkspaceId}`
    );
    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          segment: {
            create: {
              title: "Public Segment",
              isPrivate: false,
              filters: [],
              workspace: { connect: { id: targetWorkspaceId } },
              directory: { connect: { id: `dir_${targetWorkspaceId}` } },
            },
          },
        }),
      })
    );
  });

  test("should handle public segment: create new with appended timestamp if different workspace and segment with same title exists in target", async () => {
    const surveyWithPublicSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_public", title: "Public Segment", isPrivate: false, filters: [] },
    };
    resetMocks();
    vi.mocked(createId).mockReturnValue("new_cuid2_id");
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithPublicSegment);
    vi.mocked(doesWorkspaceExist).mockResolvedValue(sourceWorkspaceId);
    vi.mocked(getWorkspaceWithLanguages)
      .mockResolvedValueOnce(mockSourceWorkspace)
      .mockResolvedValueOnce(mockTargetWorkspace);
    vi.mocked(prisma.survey.create, { partial: true, deep: true }).mockResolvedValue(mockNewSurveyResult);
    vi.mocked(prisma.segment.findFirst, { partial: true, deep: true }).mockResolvedValue({
      id: "existing_target_seg",
    }); // Segment with same title EXISTS
    vi.mocked(prisma.actionClass.findMany).mockResolvedValue([]);
    vi.mocked(getQuotas).mockResolvedValue([]);
    vi.mocked(getIsQuotasEnabled).mockResolvedValue(true);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({
      billing: {},
      id: "org_123",
    } as Awaited<ReturnType<typeof getOrganizationByWorkspaceId>>);
    const dateNowSpy = vi.spyOn(Date, "now").mockReturnValue(1234567890);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);
    // Titles are unique per directory, so the clash is looked for in the target's directory.
    expect(prisma.segment.findFirst).toHaveBeenCalledWith({
      where: { title: "Public Segment", isPrivate: false, directoryId: `dir_${targetWorkspaceId}` },
    });
    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          segment: {
            create: {
              title: `Public Segment-1234567890`,
              isPrivate: false,
              filters: [],
              workspace: { connect: { id: targetWorkspaceId } },
              directory: { connect: { id: `dir_${targetWorkspaceId}` } },
            },
          },
        }),
      })
    );
    dateNowSpy.mockRestore();
  });

  test("renames a public segment whose title is the id of a survey of the target (ENG-7561)", async () => {
    const surveyWithPublicSegment = {
      ...mockExistingSurveyDetails,
      segment: { id: "seg_public", title: "Public Segment", isPrivate: false, filters: [] },
    };
    resetMocks();
    vi.mocked(createId).mockReturnValue("new_cuid2_id");
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithPublicSegment);
    vi.mocked(doesWorkspaceExist).mockResolvedValue(sourceWorkspaceId);
    vi.mocked(getWorkspaceWithLanguages)
      .mockResolvedValueOnce(mockSourceWorkspace)
      .mockResolvedValueOnce(mockTargetWorkspace);
    vi.mocked(prisma.survey.create, { partial: true, deep: true }).mockResolvedValue(mockNewSurveyResult);
    // No segment of that title in the target, but a survey of the target has the title as its id: its save
    // would take the copy for its own private segment.
    vi.mocked(prisma.segment.findFirst, { partial: true, deep: true }).mockResolvedValue(null);
    vi.mocked(prisma.survey.findFirst, { partial: true, deep: true }).mockResolvedValue({
      id: "Public Segment",
    });
    vi.mocked(prisma.actionClass.findMany).mockResolvedValue([]);
    vi.mocked(getQuotas).mockResolvedValue([]);
    vi.mocked(getIsQuotasEnabled).mockResolvedValue(true);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({
      billing: {},
      id: "org_123",
    } as Awaited<ReturnType<typeof getOrganizationByWorkspaceId>>);
    const dateNowSpy = vi.spyOn(Date, "now").mockReturnValue(1234567890);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);
    expect(prisma.survey.findFirst).toHaveBeenCalledWith({
      where: {
        id: "Public Segment",
        workspace: { organization: { contactDirectories: { some: { id: `dir_${targetWorkspaceId}` } } } },
      },
      select: { id: true },
    });
    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          segment: {
            create: {
              title: `Public Segment-1234567890`,
              isPrivate: false,
              filters: [],
              workspace: { connect: { id: targetWorkspaceId } },
              directory: { connect: { id: `dir_${targetWorkspaceId}` } },
            },
          },
        }),
      })
    );
    dateNowSpy.mockRestore();
  });

  // Decision 24: a workspace on the segment's directory shares it, so the copy uses the segment itself.
  test("should connect a public segment when the target workspace is on its directory", async () => {
    const surveyWithPublicSegment = {
      ...mockExistingSurveyDetails,
      segment: {
        id: "seg_public",
        title: "Public Segment",
        isPrivate: false,
        filters: [],
        directoryId: `dir_${targetWorkspaceId}`,
      },
    };
    resetMocks();
    vi.mocked(createId).mockReturnValue("new_cuid2_id");
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithPublicSegment);
    vi.mocked(doesWorkspaceExist).mockResolvedValue(sourceWorkspaceId);
    vi.mocked(getWorkspaceWithLanguages)
      .mockResolvedValueOnce(mockSourceWorkspace)
      .mockResolvedValueOnce(mockTargetWorkspace);
    vi.mocked(prisma.survey.create, { partial: true }).mockResolvedValue(mockNewSurveyResult);
    vi.mocked(prisma.actionClass.findMany).mockResolvedValue([]);
    vi.mocked(getQuotas).mockResolvedValue([]);
    vi.mocked(getIsQuotasEnabled).mockResolvedValue(true);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({
      billing: {},
      id: "org_123",
    } as Awaited<ReturnType<typeof getOrganizationByWorkspaceId>>);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ segment: { connect: { id: "seg_public" } } }),
      })
    );
    expect(prisma.segment.findFirst).not.toHaveBeenCalled();
  });

  test("should throw ResourceNotFoundError if source workspace not found", async () => {
    vi.mocked(doesWorkspaceExist).mockResolvedValueOnce(null);
    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(new ResourceNotFoundError("Workspace", sourceWorkspaceId));
  });

  test("should throw ResourceNotFoundError if source workspace with languages not found", async () => {
    vi.mocked(getWorkspaceWithLanguages).mockReset().mockResolvedValueOnce(null);
    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(new ResourceNotFoundError("Workspace", sourceWorkspaceId));
  });

  test("should throw ResourceNotFoundError if existing survey not found", async () => {
    vi.mocked(prisma.survey.findUnique).mockResolvedValue(null);
    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(new ResourceNotFoundError("Survey", surveyId));
  });

  test("should throw ResourceNotFoundError if target workspace not found (different workspace copy)", async () => {
    vi.mocked(doesWorkspaceExist).mockResolvedValueOnce(sourceWorkspaceId).mockResolvedValueOnce(null);
    vi.mocked(getWorkspaceWithLanguages).mockReset();
    vi.mocked(getWorkspaceWithLanguages)
      .mockResolvedValueOnce(mockSourceWorkspace)
      .mockResolvedValueOnce(null);
    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(new ResourceNotFoundError("Workspace", targetWorkspaceId));
  });

  test("should throw DatabaseError on Prisma create error", async () => {
    const prismaError = makePrismaKnownError();
    vi.mocked(prisma.survey.create).mockRejectedValue(prismaError);
    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(DatabaseError);
    expect(logger.error).toHaveBeenCalledWith(prismaError, "Error copying survey to other workspace");
  });

  test("should rethrow unknown error during copy", async () => {
    const unknownError = new Error("Some unknown error during copy");
    vi.mocked(prisma.survey.create).mockRejectedValue(unknownError);
    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(unknownError);
  });

  test("should handle survey with no languages", async () => {
    const surveyWithoutLanguages = { ...mockExistingSurveyDetails, languages: [] };
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithoutLanguages);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);
    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          languages: undefined,
        }),
      })
    );
  });

  test("should handle survey with no triggers", async () => {
    const surveyWithoutTriggers = { ...mockExistingSurveyDetails, triggers: [] };
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithoutTriggers);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);
    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          triggers: { create: [] },
        }),
      })
    );
  });

  test("creates a copy without inline triggers with an explicit SQL NULL (Prisma.DbNull)", async () => {
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue({
      ...mockExistingSurveyDetails,
      inlineTriggers: null,
    });

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    const data = vi.mocked(prisma.survey.create).mock.calls[0][0].data;
    expect(data.inlineTriggers).toBe(Prisma.DbNull);
  });

  test("refuses a copy whose blocks carry invalid media, before writing anything", async () => {
    vi.mocked(checkForInvalidMediaInBlocks).mockReturnValueOnce({
      ok: false,
      error: new InvalidInputError("Invalid image URL in block1"),
    });

    await expect(
      copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId)
    ).rejects.toThrow(new InvalidInputError("Invalid image URL in block1"));
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("should copy recontact options (displayOption, recontactDays, displayLimit)", async () => {
    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          displayOption: "respondMultiple",
          recontactDays: 7,
          displayLimit: 5,
        }),
      })
    );
  });

  test("should copy recontact options with null values", async () => {
    const surveyWithNullRecontact = {
      ...mockExistingSurveyDetails,
      displayOption: "displayOnce" as const,
      recontactDays: null,
      displayLimit: null,
    };
    vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(surveyWithNullRecontact);

    await copySurveyToOtherWorkspace(sourceWorkspaceId, surveyId, targetWorkspaceId, userId);

    expect(prisma.survey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          displayOption: "displayOnce",
          recontactDays: null,
          displayLimit: null,
        }),
      })
    );
  });
});

describe("getWorkspaceSurveyCount", () => {
  const workspaceId = "clq5n7p1q0000m7z0h5p6g3r3";

  beforeEach(() => {
    resetMocks();
    vi.mocked(validateInputs).mockReturnValue([] as never);
  });

  test("counts archived surveys too, so an all-archived workspace is not empty", async () => {
    vi.mocked(prisma.survey.count).mockResolvedValue(3);

    await expect(getWorkspaceSurveyCount(workspaceId, UNENFORCED_CONTEXT)).resolves.toBe(3);
    // No archivedAt narrowing: an archived survey still makes the workspace non-empty.
    expect(prisma.survey.count).toHaveBeenCalledWith({ where: { workspaceId, AND: [] } });
  });

  test("returns 0 when the workspace has no surveys at all", async () => {
    vi.mocked(prisma.survey.count).mockResolvedValue(0);

    await expect(getWorkspaceSurveyCount(workspaceId, UNENFORCED_CONTEXT)).resolves.toBe(0);
  });

  test("throws DatabaseError on a Prisma known request error", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("db down", {
      code: "P2010",
      clientVersion: "4.0.0",
    });
    vi.mocked(prisma.survey.count).mockRejectedValue(prismaError);

    await expect(getWorkspaceSurveyCount(workspaceId, UNENFORCED_CONTEXT)).rejects.toThrow(DatabaseError);
  });
});
