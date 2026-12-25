import { vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { TClientResponseUpdateInput } from "@formbricks/types/responses";
import { responseSelection } from "../service";

vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    response: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    survey: {
      findUnique: vi.fn(),
    },
  },
}));
vi.mock("@/modules/email/lib/email-audit-maintenance", () => ({
  requestEmailAuditErasureRequired: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));

vi.mock("../utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils")>();
  return {
    ...actual,
    calculateTtcTotal: vi.fn((ttc: Record<string, number>) => ({
      ...ttc,
      _total: Object.values(ttc).reduce((a, b) => a + b, 0),
    })),
  };
});

// The export marks contacts the workspace no longer reaches; here the workspace is on `directory-current`.
vi.mock("@/modules/ee/contacts/lib/contact-directory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-directory")>()),
  getWorkspaceContactDirectoryId: vi.fn(() => Promise.resolve("directory-current")),
}));

vi.mock("../filtering-values", () => ({
  getSurveyFilteringValues: vi.fn(),
}));

vi.mock("../../survey/service", () => ({
  getSurvey: vi.fn(() =>
    Promise.resolve({
      id: "survey-123",
      name: "Test Survey",
      workspaceId: "workspace-123",
      isVerifyEmailEnabled: false,
    })
  ),
}));

vi.mock("@/modules/deletion-cleanup/lib/enqueue", () => ({
  enqueueResponsesDeletionCleanups: vi.fn(),
}));

vi.mock("@/modules/deletion-cleanup/lib/drain", () => ({
  drainDeletionCleanups: vi.fn().mockResolvedValue({ done: 0, again: 0, failed: 0 }),
}));

vi.mock("@/modules/storage/lib/replaced-signature-files", () => ({
  enqueueReplacedSignatureFileCleanup: vi.fn(),
}));

export const mockResponseId = "response-123";

/**
 * What the Prisma mocks actually demand.
 *
 * `vi.mocked(prisma.response.findUnique)` types `mockResolvedValue` against the method's default
 * instantiation, so the `select` at the call site is invisible to it and it asks for the **whole**
 * `Response` model — every scalar, not just the fourteen `responseSelection` names. That is what the
 * `as any` casts here were hiding, and it is why this is spelled as the selection plus the six
 * scalars it deliberately leaves out: `contactId`, `ingestFlags` and `calBookings`, which only
 * `updateResponse`'s pre-read selects (keeping them off every response the module returns), and
 * `notShown` (ENG-6936), read only by the app's results, and `inviteId` (ENG-7789) and `distributionId`
 * (ENG-8344), which no response read publishes yet. Together those are all twenty columns,
 * and `responseSelection` carries the `contact` and `tags` relations the code under test reads.
 *
 * Worth the indirection because it makes the fixture track the schema: add a column to the model and
 * these tests stop compiling, instead of a cast quietly supplying `undefined` for it.
 */
type MockCurrentResponse = Prisma.ResponseGetPayload<{
  select: typeof responseSelection & {
    contactId: true;
    ingestFlags: true;
    calBookings: true;
    notShown: true;
    inviteId: true;
    distributionId: true;
    lastAnsweredAt: true;
    continueKeyHash: true;
  };
}>;

export const createMockCurrentResponse = (
  overrides: Partial<MockCurrentResponse> = {}
): MockCurrentResponse => ({
  id: mockResponseId,
  createdAt: new Date(),
  updatedAt: new Date(),
  surveyId: "survey-123",
  finished: false,
  endingId: null,
  data: {},
  meta: {},
  ttc: {},
  variables: {},
  contactAttributes: {},
  singleUseId: null,
  language: "en",
  displayId: "display-123",
  outcome: null,
  contact: null,
  tags: [],
  contactId: null,
  ingestFlags: null,
  calBookings: null,
  lastAnsweredAt: null,
  continueKeyHash: null,
  notShown: null,
  inviteId: null,
  distributionId: null,
  ...overrides,
});

export const createMockResponseInput = (
  overrides: Partial<TClientResponseUpdateInput> = {}
): TClientResponseUpdateInput => ({
  finished: false,
  data: {},
  ...overrides,
});
