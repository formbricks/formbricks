import { budgets, daysAgo } from "./__mocks__/deletion-cleanup-integration-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { deleteFeedbackRecord, listFeedbackRecords } from "@/modules/hub/service";
import { deleteFile, deleteSurveyUploadFolder } from "@/modules/storage/service";
import { CLEANUP_SETTLE_MS } from "./constants";
import { drainDeletionCleanups } from "./drain";

const hubRecord = (id: string, tenantId: string, surveyId: string) => ({
  id,
  tenant_id: tenantId,
  source_type: "formbricks_survey",
  source_id: surveyId,
  submission_id: "resp",
});

describe("deletion cleanup (real Postgres)", () => {
  let organizationId: string;
  let workspaceId: string;
  let directoryIds: string[];

  const createSurvey = async (data: { archivedAt?: Date } = {}) =>
    (await prisma.survey.create({ data: { name: "Site visit", workspaceId, ...data } })).id;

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

  describe("draining", () => {
    const queueHubSurvey = (surveyId: string, data: { nextAttemptAt?: Date } = {}) =>
      prisma.deletionCleanup.create({
        data: {
          kind: "hubSurvey",
          organizationId,
          workspaceId,
          surveyId,
          tenantIds: directoryIds,
          nextAttemptAt: daysAgo(1),
          ...data,
        },
      });

    test("deletes a deleted survey's Hub records, then finishes only after a later pass finds none", async () => {
      const row = await queueHubSurvey("clgonesurvey0000000000001");
      vi.mocked(listFeedbackRecords)
        .mockResolvedValueOnce({
          data: { data: [hubRecord("r1", directoryIds[0], "clgonesurvey0000000000001")] },
          error: null,
        } as never)
        .mockResolvedValue({ data: { data: [] }, error: null } as never);

      await expect(drainDeletionCleanups()).resolves.toEqual({ done: 0, again: 1, failed: 0 });
      expect(deleteFeedbackRecord).toHaveBeenCalledWith("r1");
      const waiting = await prisma.deletionCleanup.findUniqueOrThrow({ where: { id: row.id } });
      expect(waiting.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + CLEANUP_SETTLE_MS - 60_000);

      await prisma.deletionCleanup.update({ where: { id: row.id }, data: { nextAttemptAt: daysAgo(1) } });
      await expect(drainDeletionCleanups()).resolves.toEqual({ done: 1, again: 0, failed: 0 });
      expect(await queueRows()).toEqual([]);
    });

    test("never touches the Hub or storage for a survey that still exists", async () => {
      const surveyId = await createSurvey();
      const row = await queueHubSurvey(surveyId);
      await prisma.deletionCleanup.create({
        data: {
          kind: "storageSurveyFolder",
          organizationId,
          workspaceId,
          surveyId,
          nextAttemptAt: daysAgo(1),
        },
      });

      await expect(drainDeletionCleanups()).resolves.toEqual({ done: 0, again: 0, failed: 2 });

      expect(listFeedbackRecords).not.toHaveBeenCalled();
      expect(deleteSurveyUploadFolder).not.toHaveBeenCalled();
      expect(await prisma.deletionCleanup.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
        attempts: 1,
        lastError: "surveyExists",
      });
    });

    test("never deletes the Hub records of a response that still exists", async () => {
      const surveyId = await createSurvey();
      const liveResponseId = (await prisma.response.create({ data: { surveyId } })).id;
      const row = await prisma.deletionCleanup.create({
        data: {
          kind: "hubResponses",
          organizationId,
          workspaceId,
          surveyId,
          tenantIds: directoryIds,
          responseIds: ["clgoneresponse00000000001", liveResponseId],
          nextAttemptAt: daysAgo(1),
        },
      });

      await expect(drainDeletionCleanups()).resolves.toEqual({ done: 0, again: 0, failed: 1 });

      expect(listFeedbackRecords).not.toHaveBeenCalled();
      expect(await prisma.deletionCleanup.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
        lastError: "responseExists",
      });
    });

    test("backs off a failing row, never gives up, and resets once it makes progress", async () => {
      const row = await queueHubSurvey("clgonesurvey0000000000002");
      vi.mocked(listFeedbackRecords).mockResolvedValue({
        data: null,
        error: { status: 503, message: "down", detail: "" },
      });

      await drainDeletionCleanups();
      const first = await prisma.deletionCleanup.findUniqueOrThrow({ where: { id: row.id } });
      await prisma.deletionCleanup.update({ where: { id: row.id }, data: { nextAttemptAt: daysAgo(1) } });
      await drainDeletionCleanups();
      const second = await prisma.deletionCleanup.findUniqueOrThrow({ where: { id: row.id } });

      expect(first).toMatchObject({ attempts: 1, lastError: "hubList:503" });
      expect(second).toMatchObject({ attempts: 2, lastError: "hubList:503" });
      // A minute, then two.
      expect(second.nextAttemptAt.getTime() - second.updatedAt.getTime()).toBeGreaterThan(110_000);

      vi.mocked(listFeedbackRecords).mockResolvedValue({ data: { data: [] }, error: null } as never);
      await prisma.deletionCleanup.update({ where: { id: row.id }, data: { nextAttemptAt: daysAgo(1) } });
      await expect(drainDeletionCleanups()).resolves.toEqual({ done: 1, again: 0, failed: 0 });
    });

    test("drains only the rows it is given, and the whole due queue when given none", async () => {
      const queueFiles = (surveyId: string) =>
        prisma.deletionCleanup.create({
          data: {
            kind: "storageFiles",
            organizationId,
            workspaceId,
            surveyId,
            fileKeys: [`/storage/${workspaceId}/private/${surveyId}.png`],
            nextAttemptAt: daysAgo(1),
          },
        });
      const mine = await queueFiles("clgonesurvey0000000000005");
      const other = await queueFiles("clgonesurvey0000000000006");
      vi.mocked(deleteFile).mockResolvedValue({ ok: true } as never);

      await expect(drainDeletionCleanups({ ids: [mine.id] })).resolves.toEqual({
        done: 1,
        again: 0,
        failed: 0,
      });

      expect(await prisma.deletionCleanup.findUnique({ where: { id: mine.id } })).toBeNull();
      expect(await prisma.deletionCleanup.findUniqueOrThrow({ where: { id: other.id } })).toMatchObject({
        attempts: 0,
      });

      await expect(drainDeletionCleanups()).resolves.toEqual({ done: 1, again: 0, failed: 0 });
      expect(await prisma.deletionCleanup.findUnique({ where: { id: other.id } })).toBeNull();
    });

    test("keeps only the files that failed, and leaves a row not yet due alone", async () => {
      const urls = ["a.png", "b.png", "c.png"].map((name) => `/storage/${workspaceId}/private/${name}`);
      const row = await prisma.deletionCleanup.create({
        data: {
          kind: "storageFiles",
          organizationId,
          workspaceId,
          surveyId: "clgonesurvey0000000000003",
          fileKeys: urls,
          nextAttemptAt: daysAgo(1),
        },
      });
      const notDue = await queueHubSurvey("clgonesurvey0000000000004", { nextAttemptAt: daysAgo(-1) });
      vi.mocked(deleteFile).mockImplementation(((_id: string, _access: string, name: string) =>
        Promise.resolve(
          name === "b.png" ? { ok: false, error: { code: "s3_client_error" } } : { ok: true }
        )) as never);

      await expect(drainDeletionCleanups()).resolves.toEqual({ done: 0, again: 0, failed: 1 });

      expect(await prisma.deletionCleanup.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
        fileKeys: [urls[1]],
        attempts: 1,
      });
      expect(await prisma.deletionCleanup.findUniqueOrThrow({ where: { id: notDue.id } })).toMatchObject({
        attempts: 0,
      });
      expect(listFeedbackRecords).not.toHaveBeenCalled();
    });

    test("stops at the Hub call budget and hands the rest back for the next run", async () => {
      budgets.hubCalls = 250;
      const first = await queueHubSurvey("clgonesurvey0000000000005", { nextAttemptAt: daysAgo(2) });
      const second = await queueHubSurvey("clgonesurvey0000000000006", { nextAttemptAt: daysAgo(1) });
      // Every listing is a full page, as for a survey with far more records than one run can delete.
      vi.mocked(listFeedbackRecords).mockImplementation(((params: {
        tenant_id: string;
        source_id: string[];
      }) =>
        Promise.resolve({
          data: {
            data: Array.from({ length: 100 }, (_, i) =>
              hubRecord(`r${i}`, params.tenant_id, params.source_id[0])
            ),
          },
          error: null,
        })) as never);

      await expect(drainDeletionCleanups()).resolves.toEqual({ done: 0, again: 1, failed: 0 });

      // Two pages of 101 calls fit in 250; the first row is due again at once, the second untouched.
      expect(deleteFeedbackRecord).toHaveBeenCalledTimes(200);
      expect(
        vi
          .mocked(listFeedbackRecords)
          .mock.calls.every(([params]) => params.source_id?.[0] === first.surveyId)
      ).toBe(true);
      for (const id of [first.id, second.id]) {
        const row = await prisma.deletionCleanup.findUniqueOrThrow({ where: { id } });
        expect(row.attempts).toBe(0);
        expect(row.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now());
      }
    });

    test("stops at the run's deadline and hands the rest back", async () => {
      budgets.runMs = 50;
      const rows = [];
      for (let i = 0; i < 2; i += 1) {
        rows.push(
          await prisma.deletionCleanup.create({
            data: {
              kind: "storageSurveyFolder",
              organizationId,
              workspaceId,
              surveyId: `clgonesurvey000000000002${i}`,
              nextAttemptAt: daysAgo(2 - i),
            },
          })
        );
      }
      vi.mocked(deleteSurveyUploadFolder).mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return true;
      });

      await expect(drainDeletionCleanups()).resolves.toEqual({ done: 1, again: 0, failed: 0 });

      const left = await prisma.deletionCleanup.findUniqueOrThrow({ where: { id: rows[1].id } });
      expect(left.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now());
      expect(deleteSurveyUploadFolder).toHaveBeenCalledTimes(1);
    });

    test("leaves a row alone once another drain has claimed it since", async () => {
      const row = await prisma.deletionCleanup.create({
        data: {
          kind: "storageSurveyFolder",
          organizationId,
          workspaceId,
          surveyId: "clgonesurvey0000000000030",
          nextAttemptAt: daysAgo(1),
        },
      });
      const newerLease = new Date(Date.now() + 60 * 60 * 1000);
      // This drain's lease runs out mid-row and another claims it before this one fails.
      vi.mocked(deleteSurveyUploadFolder).mockImplementation(async () => {
        await prisma.deletionCleanup.update({ where: { id: row.id }, data: { nextAttemptAt: newerLease } });
        return false;
      });

      await drainDeletionCleanups();

      expect(await prisma.deletionCleanup.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
        attempts: 0,
        lastError: null,
        nextAttemptAt: newerLease,
      });
    });

    test("lets concurrent drains split the queue rather than both take a row", async () => {
      for (let i = 0; i < 4; i += 1) {
        await prisma.deletionCleanup.create({
          data: {
            kind: "storageSurveyFolder",
            organizationId,
            workspaceId,
            surveyId: `clgonesurvey000000000001${i}`,
            nextAttemptAt: daysAgo(1),
          },
        });
      }
      vi.mocked(deleteSurveyUploadFolder).mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return true;
      });

      const results = await Promise.all([drainDeletionCleanups(), drainDeletionCleanups()]);

      expect(results.reduce((total, result) => total + result.done, 0)).toBe(4);
      expect(deleteSurveyUploadFolder).toHaveBeenCalledTimes(4);
      expect(await queueRows()).toEqual([]);
    });
  });
});
