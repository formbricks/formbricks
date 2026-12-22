import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { deleteResponsesAndDisplaysForSurvey } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/survey";
import { deleteScopedResponse } from "@/app/api/v3/responses/lib/service";
import { resetDb } from "@/integration/reset-db";
import { deleteResponse as deleteV1Response } from "@/lib/response/response-mutations";
import { deleteResponse as deleteV2Response } from "@/modules/api/v2/management/responses/[responseId]/lib/response";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { deleteResponseFileUrls } from "@/modules/storage/lib/delete-response-files";
import { deleteWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { CLEANUP_SETTLE_MS } from "./constants";
import { enqueueResponsesDeletionCleanups, enqueueWorkspaceDeletionCleanups } from "./enqueue";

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
const failAfterQueueingResponses = () => {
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

const settledAfter = () => Date.now() + CLEANUP_SETTLE_MS - 60_000;

const createOrganization = async () =>
  prisma.organization.create({ data: { name: "Acme" }, select: { id: true } }).then(({ id }) => id);

const createOrganizationAndWorkspace = async () => {
  const organizationId = await createOrganization();
  const workspace = await prisma.workspace.create({
    data: { name: "Europe", organizationId },
    select: { id: true },
  });
  return { organizationId, workspaceId: workspace.id };
};

const createSurvey = async (workspaceId: string) =>
  prisma.survey.create({ data: { name: "Survey", workspaceId }, select: { id: true } }).then(({ id }) => id);

/** Another organisation's feedback directory: a tenant no cleanup of the first organisation may name. */
const createOtherOrganizationDirectory = async () => {
  const organizationId = await createOrganization();
  const directory = await prisma.feedbackDirectory.create({
    data: { name: "Theirs", organizationId },
    select: { id: true },
  });
  return directory.id;
};

const createResponse = async (surveyId: string, data: Record<string, unknown> = {}) =>
  prisma.response
    .create({ data: { surveyId, finished: true, data }, select: { id: true } })
    .then(({ id }) => id);

/** Wait until another backend is blocked on a lock while running a statement containing `queryText`. */
const waitForLockWait = async (queryText: string) => {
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

const cleanupRows = () =>
  prisma.deletionCleanup.findMany({ orderBy: [{ kind: "asc" }, { surveyId: "asc" }, { id: "asc" }] });

beforeEach(async () => {
  vi.clearAllMocks();
  await resetDb();
});

describe("deleting a workspace (real Postgres)", () => {
  test("queues one hubSurvey cleanup per survey for every feedback directory of its organisation", async () => {
    const { organizationId, workspaceId } = await createOrganizationAndWorkspace();
    const directories = await Promise.all(
      ["Main", "Old"].map((name) =>
        prisma.feedbackDirectory.create({ data: { name, organizationId }, select: { id: true } })
      )
    );
    const otherDirectoryId = await createOtherOrganizationDirectory();
    const surveyIds = await Promise.all([createSurvey(workspaceId), createSurvey(workspaceId)]);
    const responses = await Promise.all(surveyIds.map((surveyId) => createResponse(surveyId)));

    await deleteWorkspace(workspaceId);

    expect(await prisma.survey.count({ where: { id: { in: surveyIds } } })).toBe(0);
    expect(await prisma.response.count({ where: { id: { in: responses } } })).toBe(0);
    const rows = await cleanupRows();
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({
        kind: "hubSurvey",
        organizationId,
        workspaceId,
        attempts: 0,
      });
      expect(row.tenantIds).toEqual(directories.map(({ id }) => id).sort());
      expect(row.tenantIds).not.toContain(otherDirectoryId);
      expect(row.nextAttemptAt.getTime()).toBeGreaterThan(settledAfter());
    }
    const byId = (a: string | null, b: string | null) => (a ?? "").localeCompare(b ?? "");
    expect(rows.map((row) => row.surveyId).sort(byId)).toEqual([...surveyIds].sort(byId));
  });

  test("queues nothing for a workspace without surveys", async () => {
    const { organizationId, workspaceId } = await createOrganizationAndWorkspace();
    await prisma.feedbackDirectory.create({ data: { name: "Main", organizationId } });

    await deleteWorkspace(workspaceId);

    expect(await cleanupRows()).toEqual([]);
  });

  test("queues nothing when the organisation has no feedback directory", async () => {
    const { workspaceId } = await createOrganizationAndWorkspace();
    const surveyId = await createSurvey(workspaceId);

    await deleteWorkspace(workspaceId);

    expect(await prisma.survey.findUnique({ where: { id: surveyId } })).toBeNull();
    expect(await cleanupRows()).toEqual([]);
  });

  test("queues nothing when the delete transaction rolls back after queueing", async () => {
    const { organizationId, workspaceId } = await createOrganizationAndWorkspace();
    await prisma.feedbackDirectory.create({ data: { name: "Main", organizationId } });
    const surveyId = await createSurvey(workspaceId);
    vi.mocked(enqueueWorkspaceDeletionCleanups).mockImplementationOnce(async (tx, input) => {
      const actual = await vi.importActual<typeof import("@/modules/deletion-cleanup/lib/enqueue")>(
        "@/modules/deletion-cleanup/lib/enqueue"
      );
      await actual.enqueueWorkspaceDeletionCleanups(tx, input);
      throw new Error("a later statement failed");
    });

    await expect(deleteWorkspace(workspaceId)).rejects.toThrow("a later statement failed");

    expect(await prisma.workspace.findUnique({ where: { id: workspaceId } })).not.toBeNull();
    expect(await prisma.survey.findUnique({ where: { id: surveyId } })).not.toBeNull();
    expect(await cleanupRows()).toEqual([]);
  });

  test("a response submitted while the delete holds its surveys waits, then fails", async () => {
    const { organizationId, workspaceId } = await createOrganizationAndWorkspace();
    await prisma.feedbackDirectory.create({ data: { name: "Main", organizationId } });
    const surveyId = await createSurvey(workspaceId);
    const markAudit = vi.mocked(requestEmailAuditErasureRequired).getMockImplementation();
    if (!markAudit) throw new Error("the audit mock lost its real implementation");
    let releaseDelete = () => {};
    const deleteReleased = new Promise<void>((resolve) => (releaseDelete = resolve));
    let signalHeld = () => {};
    const held = new Promise<void>((resolve) => (signalHeld = resolve));
    // Pause after the surveys are locked and before the workspace row (and its cascade) is deleted, so only
    // the survey lock can make the insert wait.
    vi.mocked(requestEmailAuditErasureRequired).mockImplementationOnce(async (...args) => {
      signalHeld();
      await deleteReleased;
      return markAudit(...args);
    });

    const deletion = deleteWorkspace(workspaceId);
    let inserted: Promise<unknown> = Promise.resolve();
    try {
      await held;
      inserted = createResponse(surveyId);
      inserted.catch(() => {});
      await waitForLockWait('"Response"');
    } finally {
      releaseDelete();
      await Promise.allSettled([deletion, inserted]);
    }

    await deletion;
    await expect(inserted).rejects.toMatchObject({ code: "P2003" });
    expect(await prisma.response.count({ where: { surveyId } })).toBe(0);
    expect((await cleanupRows()).map((row) => [row.kind, row.surveyId])).toEqual([["hubSurvey", surveyId]]);
  });
});

describe("single response deletes (real Postgres)", () => {
  const setup = async () => {
    const { organizationId, workspaceId } = await createOrganizationAndWorkspace();
    const directory = await prisma.feedbackDirectory.create({
      data: { name: "Main", organizationId },
      select: { id: true },
    });
    const otherDirectoryId = await createOtherOrganizationDirectory();
    const surveyId = await createSurvey(workspaceId);
    const otherSurveyId = await createSurvey(workspaceId);
    const otherResponseId = await createResponse(otherSurveyId);
    return {
      organizationId,
      workspaceId,
      directoryId: directory.id,
      otherDirectoryId,
      surveyId,
      otherResponseId,
    };
  };

  const expectHubCleanup = async ({
    responseId,
    surveyId,
    workspaceId,
    organizationId,
    directoryId,
    otherDirectoryId,
    otherResponseId,
  }: {
    responseId: string;
    surveyId: string;
    workspaceId: string;
    organizationId: string;
    directoryId: string;
    otherDirectoryId: string;
    otherResponseId: string;
  }) => {
    const rows = (await cleanupRows()).filter((row) => row.kind === "hubResponses");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      organizationId,
      workspaceId,
      surveyId,
      attempts: 0,
    });
    expect(rows[0].tenantIds).toEqual([directoryId]);
    expect(rows[0].tenantIds).not.toContain(otherDirectoryId);
    expect(rows[0].responseIds).toEqual([responseId]);
    expect(rows[0].responseIds).not.toContain(otherResponseId);
    expect(rows[0].nextAttemptAt.getTime()).toBeGreaterThan(settledAfter());
    expect(await prisma.response.findUnique({ where: { id: otherResponseId } })).not.toBeNull();
  };

  test("v1/dashboard single delete queues the response's Hub cleanup", async () => {
    const scope = await setup();
    const responseId = await createResponse(scope.surveyId);

    await deleteV1Response(responseId);

    expect(await prisma.response.findUnique({ where: { id: responseId } })).toBeNull();
    await expectHubCleanup({ responseId, ...scope });
  });

  test("v2 management single delete queues the response's Hub cleanup", async () => {
    const scope = await setup();
    const responseId = await createResponse(scope.surveyId);

    const result = await deleteV2Response(responseId);

    expect(result.ok).toBe(true);
    expect(await prisma.response.findUnique({ where: { id: responseId } })).toBeNull();
    await expectHubCleanup({ responseId, ...scope });
  });

  test("v3 single delete queues the response's Hub cleanup", async () => {
    const scope = await setup();
    const responseId = await createResponse(scope.surveyId);

    await deleteScopedResponse(responseId, { workspaceId: scope.workspaceId });

    expect(await prisma.response.findUnique({ where: { id: responseId } })).toBeNull();
    await expectHubCleanup({ responseId, ...scope });
  });

  test("a failure after queueing rolls the delete back and its queued cleanup with it", async () => {
    const scope = await setup();
    const responseId = await createResponse(scope.surveyId);
    const { queuedBeforeRollback } = failAfterQueueingResponses();

    await expect(deleteV1Response(responseId)).rejects.toThrow("a later statement failed");

    expect(queuedBeforeRollback()).toBeGreaterThan(0);
    expect(await prisma.response.findUnique({ where: { id: responseId } })).not.toBeNull();
    expect(await cleanupRows()).toEqual([]);
  });
});

describe("survey reset (real Postgres)", () => {
  const setup = async (responseCount: number) => {
    const { organizationId, workspaceId } = await createOrganizationAndWorkspace();
    const directory = await prisma.feedbackDirectory.create({
      data: { name: "Main", organizationId },
      select: { id: true },
    });
    const otherDirectoryId = await createOtherOrganizationDirectory();
    const surveyId = await createSurvey(workspaceId);
    const otherSurveyId = await createSurvey(workspaceId);
    await prisma.response.createMany({
      data: [
        ...Array.from({ length: responseCount }, () => ({ surveyId, data: {}, finished: true })),
        { surveyId: otherSurveyId, data: {}, finished: true },
        { surveyId: otherSurveyId, data: {}, finished: true },
      ],
    });
    const responseIds = (await prisma.response.findMany({ where: { surveyId }, select: { id: true } })).map(
      ({ id }) => id
    );
    return {
      organizationId,
      workspaceId,
      directoryId: directory.id,
      otherDirectoryId,
      surveyId,
      otherSurveyId,
      responseIds,
    };
  };

  test("chunks the Hub cleanup rows at 100 response ids", async () => {
    const {
      organizationId,
      workspaceId,
      directoryId,
      otherDirectoryId,
      surveyId,
      otherSurveyId,
      responseIds,
    } = await setup(205);

    const result = await deleteResponsesAndDisplaysForSurvey(surveyId);

    expect(result).toEqual({ deletedResponsesCount: 205, deletedDisplaysCount: 0 });
    expect(await prisma.response.count({ where: { surveyId } })).toBe(0);
    const allRows = await cleanupRows();
    expect(allRows.every((row) => row.surveyId === surveyId)).toBe(true);
    const rows = allRows.filter((row) => row.kind === "hubResponses");
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.responseIds.length).sort((a, b) => a - b)).toEqual([5, 100, 100]);
    expect(rows.flatMap((row) => row.responseIds).sort()).toEqual([...responseIds].sort());
    for (const row of rows) {
      expect(row).toMatchObject({
        organizationId,
        workspaceId,
        attempts: 0,
      });
      expect(row.tenantIds).toEqual([directoryId]);
      expect(row.tenantIds).not.toContain(otherDirectoryId);
      expect(row.nextAttemptAt.getTime()).toBeGreaterThan(settledAfter());
    }
    expect(await prisma.response.count({ where: { surveyId: otherSurveyId } })).toBe(2);
  });

  test("deletes a survey larger than one batch, ties on createdAt included", async () => {
    // One createMany: every row gets the same createdAt, so the keyset pages on the id alone; the other
    // half are spread over time so the cursor crosses timestamps too.
    const { surveyId, otherSurveyId, responseIds } = await setup(600);
    const base = Date.now() - 3_600_000;
    await prisma.response.createMany({
      data: Array.from({ length: 601 }, (_, index) => ({
        surveyId,
        data: {},
        finished: true,
        createdAt: new Date(base + Math.floor(index / 3) * 1000),
      })),
    });
    const allIds = (await prisma.response.findMany({ where: { surveyId }, select: { id: true } })).map(
      ({ id }) => id
    );
    expect(allIds).toHaveLength(1201);
    expect(responseIds).toHaveLength(600);

    await expect(deleteResponsesAndDisplaysForSurvey(surveyId)).resolves.toEqual({
      deletedResponsesCount: 1201,
      deletedDisplaysCount: 0,
    });

    expect(await prisma.response.count({ where: { surveyId } })).toBe(0);
    expect(await prisma.response.count({ where: { surveyId: otherSurveyId } })).toBe(2);
    const queued = (await cleanupRows()).filter((row) => row.kind === "hubResponses");
    expect(queued).toHaveLength(13);
    expect(queued.flatMap((row) => row.responseIds).sort()).toEqual([...allIds].sort());
  });

  test("deletes a response whose createdAt moves behind the cursor between batches", async () => {
    const { surveyId } = await setup(600);
    // createMany gave every row the same createdAt, so the keyset picks by id: the lowest goes in the
    // first batch, the highest in the second.
    const ids = (
      await prisma.response.findMany({ where: { surveyId }, orderBy: { id: "asc" }, select: { id: true } })
    ).map(({ id }) => id);
    const [firstPicked, lastPicked] = [ids[0], ids.at(-1)];
    // Stands in for a concurrent update (the v2 management API can write createdAt) that commits between
    // the first and second batch: once the first batch deletes its lowest row, the highest row moves
    // behind the cursor before the second batch reads.
    try {
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION reset_test_move_behind_cursor() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          UPDATE "Response" SET "created_at" = '1900-01-01' WHERE "id" = '${lastPicked}';
          RETURN OLD;
        END $$
      `);
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE TRIGGER reset_test_move_behind_cursor AFTER DELETE ON "Response"
        FOR EACH ROW WHEN (OLD."id" = '${firstPicked}') EXECUTE FUNCTION reset_test_move_behind_cursor()
      `);
      await expect(deleteResponsesAndDisplaysForSurvey(surveyId)).resolves.toMatchObject({
        deletedResponsesCount: 600,
      });
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS reset_test_move_behind_cursor ON "Response"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS reset_test_move_behind_cursor()`);
    }
    expect(await prisma.response.count({ where: { surveyId } })).toBe(0);
    const queued = await prisma.deletionCleanup.findMany({
      where: { kind: "hubResponses", surveyId },
      select: { responseIds: true },
    });
    expect(queued.flatMap((row) => row.responseIds)).toContain(lastPicked);
  });

  test("deletes every response even when a concurrent update moves one of its batch's createdAt forward", async () => {
    const { surveyId } = await setup(600);
    // The first row the keyset picks: createMany gave every row the same createdAt, so the lowest id.
    const [first] = await prisma.response.findMany({
      where: { surveyId },
      orderBy: { id: "asc" },
      take: 1,
      select: { id: true },
    });
    let releaseUpdate = () => {};
    const updateReleased = new Promise<void>((resolve) => (releaseUpdate = resolve));
    let signalUpdated = () => {};
    const updated = new Promise<void>((resolve) => (signalUpdated = resolve));
    // Holds the row with its createdAt moved far ahead (the v2 management API can write it), so the
    // reset's first batch waits on it and then deletes it with the new value.
    const mover = prisma.$transaction(
      async (tx) => {
        await tx.response.update({ where: { id: first.id }, data: { createdAt: new Date("2100-01-01") } });
        signalUpdated();
        await updateReleased;
      },
      { timeout: 15_000 }
    );
    await updated;

    const reset = deleteResponsesAndDisplaysForSurvey(surveyId);
    try {
      // Commit the move only once the reset's first batch waits on the moved row; committed earlier, the
      // reset would simply read the new createdAt and the test could no longer fail.
      await waitForLockWait("WITH picked AS MATERIALIZED");
    } finally {
      releaseUpdate();
      // Settled either way, so a failed wait cannot leave either transaction running into the next test.
      await Promise.allSettled([reset, mover]);
    }
    await mover;

    await expect(reset).resolves.toMatchObject({ deletedResponsesCount: 600 });
    expect(await prisma.response.count({ where: { surveyId } })).toBe(0);
  });

  test("marks the email audit of exactly the responses it deleted", async () => {
    const { surveyId, otherSurveyId, responseIds } = await setup(3);
    const [otherResponse] = await prisma.response.findMany({
      where: { surveyId: otherSurveyId },
      select: { id: true },
    });
    const now = new Date();
    const auditFor = (responseId: string) => ({
      expiresAt: new Date(now.getTime() + 86_400_000),
      contentExpiresAt: new Date(now.getTime() + 86_400_000),
      environment: "test",
      emailType: "followUp",
      trigger: "response",
      actorKind: "system",
      responseId,
    });
    auditBucket.value = "test-email-audit-bucket";
    await prisma.outboundEmailAudit.createMany({
      data: [auditFor(responseIds[0]), auditFor(responseIds[2]), auditFor(otherResponse.id)],
    });

    let audits: { responseId: string | null; erasureRequestedAt: Date | null }[];
    try {
      await deleteResponsesAndDisplaysForSurvey(surveyId);
      audits = await prisma.outboundEmailAudit.findMany({
        select: { responseId: true, erasureRequestedAt: true },
      });
    } finally {
      // resetDb does not truncate the audit table.
      await prisma.outboundEmailAudit.deleteMany();
      auditBucket.value = undefined;
    }
    const requested = (responseId: string) =>
      audits.find((audit) => audit.responseId === responseId)?.erasureRequestedAt;
    expect(requested(responseIds[0])).toBeInstanceOf(Date);
    expect(requested(responseIds[2])).toBeInstanceOf(Date);
    expect(requested(otherResponse.id)).toBeNull();
  });

  test("waits for a delete holding the survey FOR UPDATE", async () => {
    const { surveyId } = await setup(2);
    let releaseLock = () => {};
    const lockReleased = new Promise<void>((resolve) => (releaseLock = resolve));
    let signalLocked = () => {};
    const locked = new Promise<void>((resolve) => (signalLocked = resolve));
    // Stands in for a workspace or organization delete, which locks its surveys FOR UPDATE before it
    // marks the audit and cascades the responses.
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Survey" WHERE "id" = ${surveyId} FOR UPDATE`;
        signalLocked();
        await lockReleased;
      },
      { timeout: 15_000 }
    );
    await locked;

    let resetDone = false;
    const reset = deleteResponsesAndDisplaysForSurvey(surveyId).then((result) => {
      resetDone = true;
      return result;
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(resetDone).toBe(false);
    } finally {
      releaseLock();
    }
    await holder;
    await expect(reset).resolves.toEqual({ deletedResponsesCount: 2, deletedDisplaysCount: 0 });
  });

  test("does not block a response submitted while the reset holds the survey", async () => {
    const { surveyId } = await setup(2);
    const markAudit = vi.mocked(requestEmailAuditErasureRequired).getMockImplementation();
    if (!markAudit) throw new Error("the audit mock lost its real implementation");
    let releaseReset = () => {};
    const resetReleased = new Promise<void>((resolve) => (releaseReset = resolve));
    let signalHeld = () => {};
    const held = new Promise<void>((resolve) => (signalHeld = resolve));
    // Pause the real reset after its deletes, with the survey's KEY SHARE and the deleted rows still held.
    vi.mocked(requestEmailAuditErasureRequired).mockImplementationOnce(async (...args) => {
      signalHeld();
      await resetReleased;
      return markAudit(...args);
    });

    const reset = deleteResponsesAndDisplaysForSurvey(surveyId);
    try {
      await held;
      const inserted = createResponse(surveyId).then(() => "inserted");
      const timedOut = new Promise((resolve) => setTimeout(() => resolve("blocked"), 2_000));
      await expect(Promise.race([inserted, timedOut])).resolves.toBe("inserted");
    } finally {
      releaseReset();
    }

    await expect(reset).resolves.toEqual({ deletedResponsesCount: 2, deletedDisplaysCount: 0 });
    // Submitted after the deletes, it survives the reset.
    expect(await prisma.response.count({ where: { surveyId } })).toBe(1);
  });

  test("queues and drains the files of exactly the responses it deleted", async () => {
    const { workspaceId, surveyId, otherSurveyId } = await setup(0);
    const fileUrl = (survey: string, name: string) =>
      `/storage/${workspaceId}/private/surveys/${survey}/elements/upload/${name}--fid--abc.png`;
    await createResponse(surveyId, { upload: [fileUrl(surveyId, "own")] });
    await createResponse(surveyId, { upload: [fileUrl(otherSurveyId, "theirs")] });
    storage.configured = true;
    try {
      await expect(deleteResponsesAndDisplaysForSurvey(surveyId)).resolves.toMatchObject({
        deletedResponsesCount: 2,
      });
    } finally {
      storage.configured = false;
    }

    expect(deleteResponseFileUrls).toHaveBeenCalledOnce();
    expect(deleteResponseFileUrls).toHaveBeenCalledWith([fileUrl(surveyId, "own")], workspaceId);
    // Drained after commit, so only the Hub rows wait.
    expect((await cleanupRows()).map((row) => row.kind)).toEqual(["hubResponses"]);
  });

  test("a failure after queueing rolls the reset back and its queued cleanup with it", async () => {
    const { surveyId } = await setup(2);
    const { queuedBeforeRollback } = failAfterQueueingResponses();

    await expect(deleteResponsesAndDisplaysForSurvey(surveyId)).rejects.toThrow("a later statement failed");

    expect(queuedBeforeRollback()).toBeGreaterThan(0);
    expect(await prisma.response.count({ where: { surveyId } })).toBe(2);
    expect(await cleanupRows()).toEqual([]);
  });
});
