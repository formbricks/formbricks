import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { beforeEach, vi } from "vitest";
import { TActionClass } from "@formbricks/types/action-classes";
import { TSurveyCreateInput, TSurveyQuestionTypeEnum } from "@formbricks/types/surveys/types";
import { getActionClasses } from "@/lib/actionClass/service";
import { getMembershipByUserIdOrganizationId } from "@/lib/membership/service";
import { getIsContactsEnabled, getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { mockSurveyOutput, updateSurveyInput } from "../__mock__/survey.mock";

export const WORKSPACE_CREATION_FACTS = { ownerId: null, visibility: "workspace" } as const;
export const OWNER_TARGETING_ACTOR = {
  enforced: true,
  isOrganizationAdmin: true,
  kind: "user",
  userId: "owner",
} as const;
export const MEMBER_TARGETING_ACTOR = {
  enforced: true,
  isOrganizationAdmin: false,
  kind: "user",
  userId: "member",
} as const;

export const SURVEY_SERVICE_TEST_TIMEOUT_MS = 30_000;

// Mock organization service
vi.mock("@/lib/organization/service", () => ({
  getOrganizationByWorkspaceId: vi.fn().mockResolvedValue({
    id: "org123",
  }),
  subscribeOrganizationMembersToSurveyResponses: vi.fn(),
}));

// Mock membership lookup: createSurvey checks `createdBy` belongs to the survey's organization.
vi.mock("@/lib/membership/service", () => ({
  getMembershipByUserIdOrganizationId: vi.fn(),
}));

// Mock actionClass service
// Every workspace here is on one contact directory, which its segments belong to (decision 24).
export const mockDirectoryId = "cldirectory0000000000001";
vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  CONTACT_DIRECTORY_MISSING_MESSAGE: "A contact directory needs to be set up for this workspace.",
  getWorkspaceContactDirectoryId: vi.fn(() => Promise.resolve(mockDirectoryId)),
  // Read by the recursion check's batched segment lookup (`getSegmentsByIds`).
  getWorkspaceContactDirectory: vi.fn(() => Promise.resolve({ id: mockDirectoryId, matchingKey: "email" })),
}));

// ENG-7746: the keys a save's filters name, held in its transaction; every key exists unless a test says so.
vi.mock("@/modules/ee/contacts/segments/lib/attribute-key-use", () => ({
  holdSegmentFilterAttributeKeys: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/modules/ee/contacts/segments/lib/segment-target-lock", () => ({
  lockSavedSegmentTarget: vi.fn(),
}));

vi.mock("@/lib/actionClass/service", () => ({
  getActionClasses: vi.fn(),
}));

// The reconciliation itself is covered in lib/feedback-source/mapping-reconciliation.test.ts; here we only pin
// what updateSurveyInternal hands it and when.
vi.mock("@/lib/feedback-source/mapping-reconciliation", () => ({
  scheduleFeedbackSourceReconciliation: vi.fn(),
}));

vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsQuotasEnabled: vi.fn(),
  getIsContactsEnabled: vi.fn(),
}));

/** ENG-6957: the private segment an app survey is targeted with, used by that survey alone. */
export const OWN_PRIVATE_SEGMENT = {
  id: "clownsegment000000000001",
  title: updateSurveyInput.id,
  description: null,
  isPrivate: true,
  filters: [],
  workspaceId: updateSurveyInput.workspaceId,
  surveys: [updateSurveyInput.id],
  createdAt: new Date(),
  updatedAt: new Date(),
};

/** The stored draft survey, as `getSurvey` reads it, on its own private segment (or `overrides` of it). */
export const draftSurveyWithOwnPrivateSegment = (
  overrides: Partial<{ isPrivate: boolean; surveys: { id: string }[] }> = {}
) => ({
  ...mockSurveyOutput,
  status: "draft" as const,
  segment: {
    ...OWN_PRIVATE_SEGMENT,
    surveys: OWN_PRIVATE_SEGMENT.surveys.map((id) => ({ id })),
    ...overrides,
  },
});

beforeEach(() => {
  vi.mocked(getMembershipByUserIdOrganizationId).mockResolvedValue({ role: "owner" } as never);
  vi.mocked(getIsQuotasEnabled).mockResolvedValue(true);
  vi.mocked(getIsContactsEnabled).mockResolvedValue(true);
  // The own-private-segment write checks how many rows it updated (ENG-6957).
  prisma.segment.updateMany.mockResolvedValue({ count: 1 });
  prisma.survey.count.mockResolvedValue(1);
  // ENG-7269: no other segment nests the survey's private segment.
  prisma.$queryRaw.mockResolvedValue([]);
  // createSurvey and updateSurveyInternal wrap their core writes in prisma.$transaction; run the
  // callback with the same mocked client so per-test prisma.survey/segment mocks still apply inside
  // the transaction.
  vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
  // Both paths also reconcile the Embedded Data tables (ENG-1978). Start every test with no existing
  // links so that reconcile is a no-op; the behaviour itself is covered by its own unit and
  // integration tests.
  vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue([]);
  mockedPrisma(prisma).embeddedData.create.mockResolvedValue({ id: "ed_1" });
  mockedPrisma(prisma).surveyEmbeddedData.create.mockResolvedValue({});
  // `updateSurveyInternal` re-reads the survey after its Embedded Data reconcile (ENG-3228), so that
  // read has to be answered too. Echo the last thing `survey.update` actually resolved to, which is
  // each test's own fixture for what got persisted.
  mockedPrisma(prisma).survey.findUniqueOrThrow.mockImplementation(async () => {
    const updates = mockedPrisma(prisma).survey.update.mock.results;
    for (const update of updates.toReversed()) {
      const updated = update.type === "return" ? await update.value : undefined;
      if (updated) return updated;
    }
    throw new Error("No survey.update call resolved to a survey");
  });
});
export const mockWorkspaceId = "clxxxxxxxxxxxxxxxxxxxxxxxxx";
export const mockUserId = "user123";

export const mockCreateSurveyInput = {
  name: "Test Survey",
  type: "app" as const,
  createdBy: mockUserId,
  status: "draft" as const,
  welcomeCard: {
    enabled: true,
    headline: { default: "Welcome" },
    html: { default: "<p>Welcome to our survey</p>" },
  },
  questions: [
    {
      id: "q1",
      type: TSurveyQuestionTypeEnum.OpenText,
      inputType: "text",
      headline: { default: "What is your favorite color?" },
      required: true,
      charLimit: {
        enabled: false,
      },
    },
    {
      id: "q2",
      type: TSurveyQuestionTypeEnum.OpenText,
      inputType: "text",
      headline: { default: "What is your favorite food?" },
      required: true,
      charLimit: {
        enabled: false,
      },
    },
    {
      id: "q3",
      type: TSurveyQuestionTypeEnum.OpenText,
      inputType: "text",
      headline: { default: "What is your favorite movie?" },
      required: true,
      charLimit: {
        enabled: false,
      },
    },
    {
      id: "q4",
      type: TSurveyQuestionTypeEnum.MultipleChoiceSingle,
      headline: { default: "Select a number:" },
      choices: [
        { id: "mvedaklp0gxxycprpyhhwen7", label: { default: "lol" } },
        { id: "i7ws8uqyj66q5x086vbqtm8n", label: { default: "lmao" } },
        { id: "cy8hbbr9e2q6ywbfjbzwdsqn", label: { default: "XD" } },
        { id: "sojc5wwxc5gxrnuib30w7t6s", label: { default: "hehe" } },
      ],
      required: true,
    },
    {
      id: "q5",
      type: TSurveyQuestionTypeEnum.OpenText,
      inputType: "number",
      headline: { default: "Select your age group:" },
      required: true,
      charLimit: {
        enabled: false,
      },
    },
    {
      id: "q6",
      type: TSurveyQuestionTypeEnum.MultipleChoiceMulti,
      headline: { default: "Select your age group:" },
      required: true,
      choices: [
        { id: "mvedaklp0gxxycprpyhhwen7", label: { default: "lol" } },
        { id: "i7ws8uqyj66q5x086vbqtm8n", label: { default: "lmao" } },
        { id: "cy8hbbr9e2q6ywbfjbzwdsqn", label: { default: "XD" } },
        { id: "sojc5wwxc5gxrnuib30w7t6s", label: { default: "hehe" } },
      ],
    },
  ],
  variables: [],
  hiddenFields: { enabled: false, fieldIds: [] },
  endings: [],
  displayOption: "respondMultiple" as const,
  languages: [],
} as TSurveyCreateInput;

export const mockActionClasses = [
  {
    id: "action-123",
    createdAt: new Date(),
    updatedAt: new Date(),
    workspaceId: mockWorkspaceId,
    name: "Test Action",
    description: "Test action description",
    type: "code",
    key: "test-action",
    noCodeConfig: null,
  },
];

export const resetServiceMocks = () => {
  vi.mocked(getActionClasses).mockResolvedValue(mockActionClasses as TActionClass[]);
  // `createSurvey` re-reads the survey after reconciling its Embedded Data rows (ENG-2412), so the
  // mock has to answer that read too. Echoing whatever the test made `survey.create` resolve to
  // keeps each test's own fixture the single source of truth for the created shape.
  mockedPrisma(prisma).survey.findUniqueOrThrow.mockImplementation(async () => {
    const created = mockedPrisma(prisma).survey.create.mock.results.at(-1);
    if (created?.type !== "return") throw new Error("survey.create did not resolve");
    return await created.value;
  });
};
