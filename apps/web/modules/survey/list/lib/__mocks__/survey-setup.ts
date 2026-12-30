import { createId } from "@paralleldrive/cuid2";
import { cache as reactCache } from "react";
import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { TActionClassType } from "@formbricks/types/action-classes";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { can } from "@/lib/authorization";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { checkForInvalidMediaInBlocks } from "@/lib/survey/utils";
import { validateInputs } from "@/lib/utils/validate";
import { assertCanUseBrandKit } from "@/modules/brand-kits/lib/authorization";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { getQuotas } from "@/modules/ee/quotas/lib/quotas";
import { buildWhereClause } from "@/modules/survey/lib/utils";
import { doesWorkspaceExist, getWorkspaceWithLanguages } from "@/modules/survey/list/lib/workspace";
import { TWorkspaceWithLanguages } from "../../types/surveys";

export const UNENFORCED_CONTEXT = {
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
  subscribeOrganizationMembersToSurveyResponses: vi.fn(),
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
export const resetMocks = () => {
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

export const makePrismaKnownError = () =>
  new Prisma.PrismaClientKnownRequestError("Test Prisma Error", {
    code: "P2001",
    clientVersion: "test",
    meta: {},
  });

// Sample data
export const workspaceId = "ws_1";
export const surveyId = "survey_1";
export const userId = "user_1";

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

export const mockExistingSurveyDetails = {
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
  distributions: [],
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
export const sourceWorkspaceId = "proj_source";
export const targetWorkspaceId = "proj_target";

export const mockSourceWorkspace: TWorkspaceWithLanguages = {
  id: sourceWorkspaceId,
  languages: [{ code: "en", alias: "English" }],
};
export const mockTargetWorkspace: TWorkspaceWithLanguages = {
  id: targetWorkspaceId,
  languages: [{ code: "en", alias: "English" }],
};

export const mockNewSurveyResult = {
  id: "new_cuid2_id",
  workspaceId: targetWorkspaceId,
  segment: null,
  triggers: [
    { actionClass: { id: "new_ac1", name: "Code Action", workspaceId: targetWorkspaceId } },
    { actionClass: { id: "new_ac2", name: "No-Code Action", workspaceId: targetWorkspaceId } },
  ],
  languages: [{ language: { code: "en" } }],
};

// Resolve only what the query selects, the way Prisma does. Returning the whole survey regardless
// of the `select` would let these tests pass even when a column is never read — which is the bug.
export const mockSourceSurvey = (columns: Record<string, unknown>) => {
  const sourceSurvey: Record<string, unknown> = { ...mockExistingSurveyDetails, ...columns };
  vi.mocked(prisma.survey.findUnique).mockImplementation((({ select }: { select: object }) =>
    Promise.resolve(
      Object.fromEntries(Object.keys(select).map((column) => [column, sourceSurvey[column]]))
    )) as never);
};

export const resetSurveyMocks = () => {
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
};

export { targetingMocks };
