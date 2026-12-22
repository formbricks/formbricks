import { vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/modules/email/lib/email-audit-maintenance", () => ({
  requestEmailAuditErasureRequired: vi.fn().mockResolvedValue(undefined),
}));

const {
  mockTxDelete,
  mockTxFindMany,
  mockTxDeleteMany,
  mockTxSurveyMany,
  mockTxDisplayDeleteMany,
  mockTxSurvey,
  mockFindFirst,
  mockTransaction,
  mockDeleteDisplay,
  mockReduceQuotas,
  mockDeleteFiles,
  mockSurveyFindMany,
  mockTxWorkspace,
  mockEnqueue,
  mockDrain,
} = vi.hoisted(() => ({
  mockTxDelete: vi.fn(),
  mockTxFindMany: vi.fn(),
  mockTxDeleteMany: vi.fn(),
  mockTxSurveyMany: vi.fn(),
  mockTxDisplayDeleteMany: vi.fn(),
  mockTxSurvey: vi.fn(),
  mockFindFirst: vi.fn(),
  mockTransaction: vi.fn(),
  mockDeleteDisplay: vi.fn(),
  mockReduceQuotas: vi.fn(),
  mockDeleteFiles: vi.fn(),
  mockSurveyFindMany: vi.fn(),
  mockTxWorkspace: vi.fn(),
  mockEnqueue: vi.fn(),
  mockDrain: vi.fn(),
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    response: { findFirst: mockFindFirst },
    survey: { findMany: mockSurveyFindMany },
    $transaction: mockTransaction,
  },
}));
vi.mock("@formbricks/database/prisma", () => ({
  Prisma: {
    PrismaClientKnownRequestError: class extends Error {
      code: string;
      constructor(message: string, code: string) {
        super(message);
        this.code = code;
      }
    },
  },
}));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/display/service", () => ({ deleteDisplay: mockDeleteDisplay }));
vi.mock("@/modules/ee/quotas/lib/quotas", () => ({ reduceQuotaLimits: mockReduceQuotas }));
vi.mock("@/modules/storage/lib/delete-response-files", () => ({ deleteResponseFileUrls: mockDeleteFiles }));
vi.mock("@/modules/deletion-cleanup/lib/enqueue", () => ({ enqueueResponsesDeletionCleanups: mockEnqueue }));
vi.mock("@/modules/deletion-cleanup/lib/drain", () => ({ drainDeletionCleanups: mockDrain }));
// The real collection rule, so the tests see which URLs a response's own survey id makes deletable;
// only the element-id lookup is pinned, to keep the survey fixtures free of upload elements.
vi.mock("@/modules/storage/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/storage/utils")>()),
  getSurveyUploadElementIds: () => ({
    fileUpload: new Set(["screenshots"]),
    signature: new Set(["signature"]),
  }),
}));

export const RESPONSE_ID = "clrsaaaaaaaaaaaaaaaaaaaa";
export const SCOPE = { workspaceId: "ws_1" };

export {
  mockDeleteDisplay,
  mockDeleteFiles,
  mockDrain,
  mockEnqueue,
  mockFindFirst,
  mockReduceQuotas,
  mockSurveyFindMany,
  mockTransaction,
  mockTxDelete,
  mockTxDeleteMany,
  mockTxDisplayDeleteMany,
  mockTxFindMany,
  mockTxSurvey,
  mockTxSurveyMany,
  mockTxWorkspace,
};
