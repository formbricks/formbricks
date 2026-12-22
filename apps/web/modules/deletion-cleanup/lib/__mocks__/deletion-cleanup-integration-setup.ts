import { vi } from "vitest";

// Run budgets a test can shrink; read through getters, so the drain sees the current value.
const budgets = vi.hoisted(() => ({ hubCalls: 0, runMs: 0 }));
vi.mock("../constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../constants")>();
  return {
    ...actual,
    get DELETION_CLEANUP_HUB_CALL_BUDGET() {
      return budgets.hubCalls || actual.DELETION_CLEANUP_HUB_CALL_BUDGET;
    },
    get DELETION_CLEANUP_RUN_BUDGET_MS() {
      return budgets.runMs || actual.DELETION_CLEANUP_RUN_BUDGET_MS;
    },
  };
});

// Real implementations, wrapped so a test can make one call misbehave.
vi.mock("../enqueue", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../enqueue")>();
  return { ...actual, enqueueSurveyDeletionCleanups: vi.fn(actual.enqueueSurveyDeletionCleanups) };
});

// Storage is mocked below, so the instance has it, whatever the environment says (CI sets no bucket):
// without it, no storage cleanup is queued at all (`enqueue.ts`).
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  IS_STORAGE_CONFIGURED: true,
}));

// The two boundaries the drain talks to; everything else (the queue, the locks, the guards) is real.
vi.mock("@/modules/hub/service", () => ({
  deleteFeedbackRecord: vi.fn(),
  listFeedbackRecords: vi.fn(),
}));

vi.mock("@/modules/storage/service", () => ({
  deleteFile: vi.fn(),
  deleteSurveyUploadFolder: vi.fn(),
}));

vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEventWithoutRequest: vi.fn().mockResolvedValue(undefined),
}));

const DAY = 24 * 60 * 60 * 1000;
export const NOW = new Date();
export const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

export { budgets };
