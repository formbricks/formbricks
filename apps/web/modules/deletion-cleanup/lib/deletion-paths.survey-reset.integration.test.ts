import {
  auditBucket,
  cleanupRows,
  createOrganizationAndWorkspace,
  createOtherOrganizationDirectory,
  createResponse,
  createSurvey,
  failAfterQueueingResponses,
  settledAfter,
  storage,
  waitForLockWait,
} from "./__mocks__/deletion-paths-integration-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { deleteResponsesAndDisplaysForSurvey } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/survey";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { deleteResponseFileUrls } from "@/modules/storage/lib/delete-response-files";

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
