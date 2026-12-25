import { beforeEach, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { CLEANUP_SETTLE_MS } from "../constants";
import { enqueueResponsesDeletionCleanups } from "../enqueue";

// Post-commit side effects outside the database.
vi.mock("@/lib/authzed/projection-boundary", () => ({ runPostCommitProjection: vi.fn() }));
vi.mock("@/lib/cache/invalidate-workspace-states", () => ({ invalidateWorkspaceStates: vi.fn() }));
vi.mock("@/modules/storage/service", () => ({
  deleteFile: vi.fn(),
  deleteSurveyUploadFolder: vi.fn().mockResolvedValue(true),
  deleteWorkspaceFilesBestEffort: vi.fn(),
}));
vi.mock("@/modules/storage/lib/delete-response-files", () => ({
  deleteResponseFileUrls: vi.fn().mockResolvedValue({ failed: [] }),
}));
vi.mock("@/modules/brand-kits/lib/kit-storage", () => ({
  deleteBrandKitFilesBestEffort: vi.fn(),
  retainKitReferencedFiles: vi.fn(() => Promise.resolve(new Set())),
}));

// The audit store is configured only where the audit test turns it on: without it, an erasure request
// refuses to run while audit rows exist, as on a deployment with no audit store.
// File storage likewise, only where the storage test turns it on.
const auditBucket = vi.hoisted(() => ({ value: undefined as string | undefined }));
const storage = vi.hoisted(() => ({ configured: false }));
vi.mock("@/lib/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/constants")>();
  return {
    ...actual,
    get EMAIL_SEND_AUDIT_BUCKET() {
      return auditBucket.value;
    },
    get IS_STORAGE_CONFIGURED() {
      return storage.configured;
    },
  };
});

// Keep the real erasure write, but let a test fail one call to prove the transaction rolls back.
vi.mock("@/modules/email/lib/email-audit-maintenance", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/email/lib/email-audit-maintenance")>();
  return { ...actual, requestEmailAuditErasureRequired: vi.fn(actual.requestEmailAuditErasureRequired) };
});

// Real enqueue, wrapped so a test can make a later statement fail after it queued its rows.
vi.mock("@/modules/deletion-cleanup/lib/enqueue", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/deletion-cleanup/lib/enqueue")>();
  return {
    ...actual,
    enqueueResponsesDeletionCleanups: vi.fn(actual.enqueueResponsesDeletionCleanups),
    enqueueWorkspaceDeletionCleanups: vi.fn(actual.enqueueWorkspaceDeletionCleanups),
  };
});

/** Let the next responses enqueue write its rows for real, then fail the transaction after it. */
export const failAfterQueueingResponses = () => {
  let queued = 0;
  vi.mocked(enqueueResponsesDeletionCleanups).mockImplementationOnce(async (tx, input) => {
    const actual = await vi.importActual<typeof import("@/modules/deletion-cleanup/lib/enqueue")>(
      "@/modules/deletion-cleanup/lib/enqueue"
    );
    await actual.enqueueResponsesDeletionCleanups(tx, input);
    queued = await tx.deletionCleanup.count();
    throw new Error("a later statement failed");
  });
  return { queuedBeforeRollback: () => queued };
};

export const settledAfter = () => Date.now() + CLEANUP_SETTLE_MS - 60_000;

const createOrganization = async () =>
  prisma.organization.create({ data: { name: "Acme" }, select: { id: true } }).then(({ id }) => id);

export const createOrganizationAndWorkspace = async () => {
  const organizationId = await createOrganization();
  const workspace = await prisma.workspace.create({
    data: { name: "Europe", organizationId },
    select: { id: true },
  });
  return { organizationId, workspaceId: workspace.id };
};

export const createSurvey = async (workspaceId: string) =>
  prisma.survey.create({ data: { name: "Survey", workspaceId }, select: { id: true } }).then(({ id }) => id);

/** Another organisation's feedback directory: a tenant no cleanup of the first organisation may name. */
export const createOtherOrganizationDirectory = async () => {
  const organizationId = await createOrganization();
  const directory = await prisma.feedbackDirectory.create({
    data: { name: "Theirs", organizationId },
    select: { id: true },
  });
  return directory.id;
};

export const createResponse = async (surveyId: string, data: Record<string, unknown> = {}) =>
  prisma.response
    .create({ data: { surveyId, finished: true, data }, select: { id: true } })
    .then(({ id }) => id);

/** Wait until another backend is blocked on a lock while running a statement containing `queryText`. */
export const waitForLockWait = async (queryText: string) => {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const [{ waiting }] = await prisma.$queryRaw<{ waiting: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()
          AND position(${queryText} in query) > 0
      ) AS "waiting"
    `;
    if (waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`No backend waited on a lock running "${queryText}"`);
};

export const cleanupRows = () =>
  prisma.deletionCleanup.findMany({ orderBy: [{ kind: "asc" }, { surveyId: "asc" }, { id: "asc" }] });

beforeEach(async () => {
  vi.clearAllMocks();
  await resetDb();
});

export { auditBucket, storage };
