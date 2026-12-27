import { beforeEach, vi } from "vitest";
import {
  type TV3CreateResponsePersist,
  type TV3WriteReadbackRow,
  type TV3WriteSurveyRow,
} from "../write-service";

vi.mock("server-only", () => ({}));

const {
  mockTransaction,
  mockSendToPipeline,
  mockEvaluateQuotas,
  mockLoggerError,
  mockResponseFindFirst,
  mockResponseFindMany,
  mockSurveyFindUnique,
  mockLoadQuotaContext,
  mockEnqueueReplacedSignatures,
  mockEnqueueOutcomeCleanups,
  mockDrainCleanups,
} = vi.hoisted(() => ({
  mockTransaction: vi.fn(),
  mockSendToPipeline: vi.fn(),
  mockEvaluateQuotas: vi.fn(),
  mockLoggerError: vi.fn(),
  mockResponseFindFirst: vi.fn(),
  mockResponseFindMany: vi.fn(),
  mockSurveyFindUnique: vi.fn(),
  mockLoadQuotaContext: vi.fn(),
  mockEnqueueReplacedSignatures: vi.fn(),
  mockEnqueueOutcomeCleanups: vi.fn(),
  mockDrainCleanups: vi.fn(),
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: mockTransaction,
    response: { findFirst: mockResponseFindFirst, findMany: mockResponseFindMany },
    survey: { findUnique: mockSurveyFindUnique },
  },
}));
vi.mock("@formbricks/database/prisma", () => ({
  Prisma: {
    JsonNull: "JsonNull",
    PrismaClientKnownRequestError: class extends Error {
      code: string;
      meta?: Record<string, unknown>;
      constructor(message: string, code: string, meta?: Record<string, unknown>) {
        super(message);
        this.code = code;
        this.meta = meta;
      }
    },
  },
}));
vi.mock("@formbricks/logger", () => ({ logger: { error: mockLoggerError, warn: vi.fn() } }));
vi.mock("@/app/lib/pipelines", () => ({ sendToPipeline: mockSendToPipeline }));
vi.mock("@/modules/deletion-cleanup/lib/enqueue", () => ({
  enqueueResponseOutcomeCleanups: mockEnqueueOutcomeCleanups,
}));
vi.mock("@/modules/deletion-cleanup/lib/drain", () => ({ drainDeletionCleanups: mockDrainCleanups }));
vi.mock("@/modules/ee/quotas/lib/evaluation-service", () => ({
  evaluateResponseQuotas: mockEvaluateQuotas,
  loadQuotaEvaluationContext: mockLoadQuotaContext,
  lockQuotaResponseCompletion: vi.fn(),
}));
vi.mock("@/modules/storage/lib/replaced-signature-files", () => ({
  enqueueReplacedSignatureFileCleanup: mockEnqueueReplacedSignatures,
}));
vi.mock("@/lib/embedded-data/survey-fields", () => ({
  inlineSurveyEmbeddedFields: () => [],
  selectSurveyEmbeddedDataLinks: {},
}));

const { Prisma } = await import("@formbricks/database/prisma");

/**
 * The mocked constructor takes `(message, code, meta)`; the real one takes `(message, params)`, and
 * `vi.mock` replaces the value without replacing the type. Cast at the one place that builds one
 * rather than spreading `as never` through every assertion.
 */
export const knownRequestError = (message: string, code: string, meta?: Record<string, unknown>) =>
  new (Prisma.PrismaClientKnownRequestError as unknown as new (
    message: string,
    code: string,
    meta?: Record<string, unknown>
  ) => Error)(message, code, meta);

export const survey = {
  id: "clsv000000000000000000001",
  workspaceId: "clws000000000000000000001",
} as unknown as TV3WriteSurveyRow;

/** A read-back row in the exact shape `v3WriteReadbackSelect` produces — join rows and all. */
export const readbackRow = (over: Record<string, unknown> = {}): TV3WriteReadbackRow =>
  ({
    id: "clrs000000000000000000001",
    surveyId: survey.id,
    createdAt: new Date("2026-09-11T10:00:00.000Z"),
    updatedAt: new Date("2026-09-11T10:05:00.000Z"),
    finished: true,
    endingId: null,
    language: "de",
    data: { q1: "hi" },
    variables: {},
    ttc: { q1: 1200, _total: 1200 },
    meta: { source: "smoke" },
    displayId: null,
    singleUseId: null,
    outcome: null,
    contactAttributes: { userId: "user-42" },
    contact: { id: "clct000000000000000000001", attributes: [{ value: "user-42" }] },
    tags: [
      {
        tag: {
          id: "cltg000000000000000000001",
          createdAt: new Date("2026-09-01T10:00:00.000Z"),
          updatedAt: new Date("2026-09-01T10:00:00.000Z"),
          name: "tag-a",
          workspaceId: survey.workspaceId,
        },
      },
    ],
    ...over,
  }) as unknown as TV3WriteReadbackRow;

/**
 * A transaction client stub, so the callback the service passes to `$transaction` actually runs.
 * Mocking `$transaction` to resolve or reject skips the body entirely — which is where the scoped
 * `where` clauses, the tag join shape and the reference checks all live.
 */
export const txStub = (over: Record<string, unknown> = {}) => ({
  contact: { findFirst: vi.fn().mockResolvedValue({ id: "clct000000000000000000001", attributes: [] }) },
  display: { findFirst: vi.fn().mockResolvedValue({ id: "cldp1", response: null }) },
  // The survey's Survey link; none here, as for an app survey.
  distribution: { findFirst: vi.fn().mockResolvedValue(null) },
  tag: { findMany: vi.fn().mockResolvedValue([]) },
  // The survey is mapped by a feedback source.
  feedbackSourceFormbricksMapping: { findFirst: vi.fn().mockResolvedValue({ id: "clmp1" }) },
  workspace: { findUniqueOrThrow: vi.fn().mockResolvedValue({ organizationId: "clorg" }) },
  response: {
    findFirst: vi.fn().mockResolvedValue(null),
    create: vi.fn().mockResolvedValue({ id: "clrs1", finished: false, data: {}, variables: {} }),
    update: vi
      .fn()
      .mockResolvedValue({ id: "clrs1", finished: false, data: {}, variables: {}, language: null }),
  },
  ...over,
});

export const runTx = (tx: ReturnType<typeof txStub>) => {
  mockTransaction.mockImplementationOnce(async (fn: (client: unknown) => Promise<unknown>) => fn(tx));
  return tx;
};

export const createInput = (over: Partial<TV3CreateResponsePersist> = {}): TV3CreateResponsePersist => ({
  workspaceId: survey.workspaceId,
  survey,
  finished: false,
  data: { q1: "hi" },
  variables: {},
  ttc: {},
  meta: undefined,
  tagIds: [],
  endingId: null,
  language: null,
  contactId: undefined,
  displayId: undefined,
  singleUseId: undefined,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockEvaluateQuotas.mockResolvedValue({ shouldEndSurvey: false });
  mockLoadQuotaContext.mockResolvedValue(null);
  mockEnqueueOutcomeCleanups.mockResolvedValue({ drainNowIds: [] });
  mockDrainCleanups.mockResolvedValue({ done: 0, again: 0, failed: 0 });
});

export {
  mockDrainCleanups,
  mockEnqueueOutcomeCleanups,
  mockEnqueueReplacedSignatures,
  mockEvaluateQuotas,
  mockLoadQuotaContext,
  mockLoggerError,
  mockResponseFindFirst,
  mockResponseFindMany,
  mockSendToPipeline,
  mockSurveyFindUnique,
  mockTransaction,
};
