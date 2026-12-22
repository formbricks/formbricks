import { NOW, budgets, daysAgo } from "./__mocks__/deletion-cleanup-integration-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { resetDb } from "@/integration/reset-db";
import { deleteFeedbackRecord, listFeedbackRecords } from "@/modules/hub/service";
import { deleteFile, deleteSurveyUploadFolder } from "@/modules/storage/service";
import { purgeExpiredArchivedSurveys } from "@/modules/survey/archive/lib/process-survey-archive-purge-job";
import { deleteSurvey, restoreSurvey } from "@/modules/survey/lib/surveys";
import { CLEANUP_SETTLE_MS } from "./constants";
import { enqueueSurveyDeletionCleanups } from "./enqueue";

const PURGE_CUTOFF = daysAgo(30);

describe("deletion cleanup (real Postgres)", () => {
  let organizationId: string;
  let workspaceId: string;
  let directoryIds: string[];

  const createSurvey = async (data: { archivedAt?: Date } = {}) =>
    (await prisma.survey.create({ data: { name: "Site visit", workspaceId, ...data } })).id;

  const hold = (surveyId: string, until: Date, revokedAt: Date | null = null) =>
    prisma.retentionExemption.create({
      data: { organizationId, entity: "responses", surveyId, until, revokedAt, reason: "Audit" },
    });

  /** Runs `run` right before the next `prisma.$transaction`: the mark's, in a survey delete. */
  const beforeFirstTransaction = (run: () => Promise<unknown>) => {
    const transaction = prisma.$transaction.bind(prisma);
    return vi.spyOn(prisma, "$transaction").mockImplementationOnce(async (...args: unknown[]) => {
      await run();
      return (transaction as (...a: unknown[]) => Promise<unknown>)(...args);
    });
  };

  const queueRows = () => prisma.deletionCleanup.findMany({ orderBy: { kind: "asc" } });

  beforeEach(async () => {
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
  });

  describe("deleting a survey", () => {
    test("queues its Hub cleanup for every directory of its organisation, and drains storage at once", async () => {
      const surveyId = await createSurvey();

      await deleteSurvey(surveyId);

      expect(await prisma.survey.findUnique({ where: { id: surveyId } })).toBeNull();
      expect(deleteSurveyUploadFolder).toHaveBeenCalledWith({ workspaceId, surveyId });
      // The first sweep is drained and gone. The Hub cleanup and a second sweep (for an upload signed
      // before the delete) wait for what can still land.
      const [hubRow, laterSweep, ...rest] = await queueRows();
      expect(rest).toEqual([]);
      expect(hubRow).toMatchObject({ kind: "hubSurvey", organizationId, workspaceId, surveyId, attempts: 0 });
      expect(hubRow.tenantIds.sort()).toEqual([...directoryIds].sort());
      expect(laterSweep).toMatchObject({ kind: "storageSurveyFolder", surveyId, attempts: 0 });
      for (const row of [hubRow, laterSweep]) {
        expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + CLEANUP_SETTLE_MS - 60_000);
      }
      expect(deleteSurveyUploadFolder).toHaveBeenCalledTimes(1);
      expect(listFeedbackRecords).not.toHaveBeenCalled();
    });

    test("keeps a storage failure queued for the drain job, and still deletes the survey", async () => {
      vi.mocked(deleteSurveyUploadFolder).mockResolvedValue(false);
      const surveyId = await createSurvey();

      await deleteSurvey(surveyId);

      expect(await prisma.survey.findUnique({ where: { id: surveyId } })).toBeNull();
      const folderRow = (await queueRows()).find((row) => row.lastError !== null);
      expect(folderRow).toMatchObject({ kind: "storageSurveyFolder", attempts: 1, lastError: "storage" });
      expect(folderRow?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    });

    test("queues nothing when the transaction fails after queueing", async () => {
      const surveyId = await createSurvey();
      vi.mocked(enqueueSurveyDeletionCleanups).mockImplementationOnce(async (tx, input) => {
        const actual = await vi.importActual<typeof import("./enqueue")>("./enqueue");
        await actual.enqueueSurveyDeletionCleanups(tx, input);
        throw new Error("a later statement failed");
      });

      await expect(deleteSurvey(surveyId)).rejects.toThrow("a later statement failed");

      expect(await prisma.survey.findUnique({ where: { id: surveyId } })).not.toBeNull();
      expect(await queueRows()).toEqual([]);
      expect(deleteSurveyUploadFolder).not.toHaveBeenCalled();
    });

    test("queues one storage row per hundred flat-key files", async () => {
      const surveyId = await createSurvey();
      const fileUrls = Array.from({ length: 250 }, (_, i) => `/storage/${workspaceId}/private/f${i}.png`);

      await prisma.$transaction((tx) =>
        enqueueSurveyDeletionCleanups(tx, { organizationId, workspaceId, surveyId, fileUrls })
      );

      const fileRows = (await queueRows()).filter((row) => row.kind === "storageFiles");
      expect(fileRows.map((row) => row.fileKeys.length).sort((a, b) => a - b)).toEqual([50, 100, 100]);
      expect(fileRows.flatMap((row) => row.fileKeys).sort()).toEqual([...fileUrls].sort());
    });
  });

  describe("the archive purge", () => {
    test("loses to an exemption created just before its lock", async () => {
      const surveyId = await createSurvey({ archivedAt: daysAgo(90) });
      beforeFirstTransaction(() => hold(surveyId, daysAgo(-10)));

      await expect(deleteSurvey(surveyId, { purgeCutoff: PURGE_CUTOFF })).rejects.toThrow(
        ResourceNotFoundError
      );

      expect(await prisma.survey.findUnique({ where: { id: surveyId } })).not.toBeNull();
      expect(await queueRows()).toEqual([]);
    });

    test("loses to a restore between its selection and its lock: nothing deleted, nothing queued", async () => {
      const surveyId = await createSurvey({ archivedAt: daysAgo(90) });
      // The purge has selected the survey; it is restored before the mark's lock.
      const transaction = beforeFirstTransaction(() => restoreSurvey(surveyId));

      await expect(purgeExpiredArchivedSurveys(NOW)).resolves.toBe(0);

      expect(transaction).toHaveBeenCalled();
      expect(await prisma.survey.findUnique({ where: { id: surveyId } })).toMatchObject({ archivedAt: null });
      expect(await queueRows()).toEqual([]);
      expect(deleteSurveyUploadFolder).not.toHaveBeenCalled();
    });

    test("never deletes a survey held by an exemption, and queues nothing for it", async () => {
      const held = await createSurvey({ archivedAt: daysAgo(90) });
      await hold(held, daysAgo(-10));

      await expect(deleteSurvey(held, { purgeCutoff: PURGE_CUTOFF })).rejects.toThrow(ResourceNotFoundError);

      expect(await prisma.survey.findUnique({ where: { id: held } })).not.toBeNull();
      expect(await queueRows()).toEqual([]);
      expect(deleteSurveyUploadFolder).not.toHaveBeenCalled();
    });

    test("gives a survey the full window again from when its exemption ended or was revoked", async () => {
      const endedRecently = await createSurvey({ archivedAt: daysAgo(90) });
      await hold(endedRecently, daysAgo(10));
      const revokedRecently = await createSurvey({ archivedAt: daysAgo(90) });
      await hold(revokedRecently, daysAgo(-100), daysAgo(5));
      const endedLongAgo = await createSurvey({ archivedAt: daysAgo(90) });
      await hold(endedLongAgo, daysAgo(60));
      const revokedLongAgo = await createSurvey({ archivedAt: daysAgo(90) });
      await hold(revokedLongAgo, daysAgo(-100), daysAgo(45));

      await expect(purgeExpiredArchivedSurveys(NOW)).resolves.toBe(2);

      const left = await prisma.survey.findMany({ select: { id: true } });
      expect(left.map((survey) => survey.id).sort()).toEqual([endedRecently, revokedRecently].sort());
    });

    test("purges the rest when more surveys are held than fit in one batch", async () => {
      const heldIds = await Promise.all(
        Array.from({ length: 101 }, () => createSurvey({ archivedAt: daysAgo(120) }))
      );
      await prisma.retentionExemption.createMany({
        data: heldIds.map((surveyId) => ({
          organizationId,
          entity: "surveys" as const,
          surveyId,
          until: daysAgo(-30),
          reason: "Audit",
        })),
      });
      // Archived later than every held survey, so an archivedAt-ordered page of held ones would hide it.
      const expired = await createSurvey({ archivedAt: daysAgo(60) });

      await expect(purgeExpiredArchivedSurveys(NOW)).resolves.toBe(1);

      expect(await prisma.survey.findUnique({ where: { id: expired } })).toBeNull();
      expect(await prisma.survey.count()).toBe(101);
    });
  });
});
