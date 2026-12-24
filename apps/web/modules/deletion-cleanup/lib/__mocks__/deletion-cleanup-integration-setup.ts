import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { deleteFeedbackRecord, listFeedbackRecords } from "@/modules/hub/service";
import { deleteFile, deleteSurveyUploadFolder } from "@/modules/storage/service";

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

export let organizationId: string;

export let workspaceId: string;

export let directoryIds: string[];

export const resetDeletionCleanupMocks = async () => {
  vi.clearAllMocks();
  budgets.hubCalls = 0;
  budgets.runMs = 0;
  await resetDb();
  organizationId = (await prisma.organization.create({ data: { name: "Acme" } })).id;
  workspaceId = (await prisma.workspace.create({ data: { name: "Europe", organizationId } })).id;
  directoryIds = [
    (await prisma.feedbackDirectory.create({ data: { name: "Main", organizationId } })).id,
    (await prisma.feedbackDirectory.create({ data: { name: "Old", organizationId, isArchived: true } })).id,
  ];
  const otherOrganizationId = (await prisma.organization.create({ data: { name: "Other" } })).id;
  await prisma.feedbackDirectory.create({ data: { name: "Theirs", organizationId: otherOrganizationId } });

  vi.mocked(deleteSurveyUploadFolder).mockResolvedValue(true);
  vi.mocked(deleteFile).mockResolvedValue({ ok: true, data: undefined } as never);
  vi.mocked(deleteFeedbackRecord).mockResolvedValue({ data: { deleted: true }, error: null });
  vi.mocked(listFeedbackRecords).mockResolvedValue({ data: { data: [] }, error: null } as never);
};

export { budgets };
