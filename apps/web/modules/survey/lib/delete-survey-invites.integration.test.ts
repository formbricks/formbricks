import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { resetDb } from "@/integration/reset-db";
import { SurveyLinkedCreativesError } from "@/modules/ee/creatives/lib/linked-creatives";
import { lockDestinationSurvey } from "@/modules/ee/creatives/lib/repository";
import { purgeExpiredArchivedSurveys } from "@/modules/survey/archive/lib/process-survey-archive-purge-job";
import { deleteSurveyInvitesInBatches } from "@/modules/survey/archive/lib/purge-survey-data";
import { deleteSurvey } from "@/modules/survey/lib/surveys";

// The boundaries a survey delete talks to beyond the database; the delete, its guards and the queue are real.
vi.mock("@/modules/hub/service", () => ({ deleteFeedbackRecord: vi.fn(), listFeedbackRecords: vi.fn() }));
vi.mock("@/modules/storage/service", () => ({
  deleteFile: vi.fn().mockResolvedValue({ ok: true, data: undefined }),
  deleteSurveyUploadFolder: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEventWithoutRequest: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  IS_STORAGE_CONFIGURED: true,
}));
// Two invites a batch, so a handful of invites spans several batches.
vi.mock("@/modules/survey/archive/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/survey/archive/lib/constants")>()),
  SURVEY_INVITE_DELETE_BATCH_SIZE: 2,
}));

const DAY = 24 * 60 * 60 * 1000;

/**
 * Deleting a survey deletes its survey invites in bounded batches, each its own statement, before the
 * transaction that deletes the survey row (ENG-7803): a survey with millions of invites no longer runs
 * that transaction past its timeout. The batches come after the survey is marked, so a refused delete
 * keeps everything and an interrupted one can't be linked. Every statement that deletes responses queues
 * their flat upload keys in its own transaction, so no key escapes the queue. Against a real database,
 * through the app's delete and the archive purge.
 */
describe("deleting a survey's invites in batches (real Postgres)", () => {
  let workspaceId: string;

  const createSurvey = async (archivedAt: Date | null = null) =>
    (
      await prisma.survey.create({
        data: { name: "Delivery feedback", type: "link", workspaceId, status: "paused", archivedAt },
      })
    ).id;

  /** `count` invites on the survey; the first `answered` of them have a response. */
  const addInvites = async (surveyId: string, count: number, answered: number) => {
    const ids = Array.from({ length: count }, () => crypto.randomUUID());
    await prisma.surveyInvite.createMany({
      data: ids.map((id) => ({
        id,
        surveyId,
        workspaceId,
        tokenHash: `hash-${id}`,
        tokenEncrypted: `encrypted-${id}`,
        source: "api" as const,
      })),
    });
    await prisma.response.createMany({
      data: ids.slice(0, answered).map((inviteId) => ({ surveyId, inviteId, data: {}, finished: true })),
    });
  };

  /** Rows each invite-delete statement removed, in order; `failInviteDeletes` makes those throw instead. */
  const recordInviteDeletes = ({ failInviteDeletes = false } = {}) => {
    const executeRaw = prisma.$executeRaw.bind(prisma);
    const deletedPerStatement: number[] = [];
    vi.spyOn(prisma, "$executeRaw").mockImplementation((async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      const isInviteDelete = strings.join("?").includes(`DELETE FROM "SurveyInvite"`);
      if (isInviteDelete && failInviteDeletes) throw new Error("connection lost");
      const deleted = await (executeRaw as (...a: unknown[]) => Promise<number>)(strings, ...values);
      if (isInviteDelete) deletedPerStatement.push(deleted);
      return deleted;
    }) as never);
    return deletedPerStatement;
  };

  beforeEach(async () => {
    vi.restoreAllMocks();
    await resetDb();
    const organizationId = (await prisma.organization.create({ data: { name: "Acme" } })).id;
    workspaceId = (await prisma.workspace.create({ data: { name: "Europe", organizationId } })).id;
  });

  test("the app's delete removes the invites left after its responses in batches, before the survey row", async () => {
    const surveyId = await createSurvey();
    // The two answered invites go with their responses; the five unanswered ones need their own batches.
    await addInvites(surveyId, 7, 2);
    const otherSurveyId = await createSurvey();
    await addInvites(otherSurveyId, 1, 0);
    const deletedPerStatement = recordInviteDeletes();

    await deleteSurvey(surveyId);

    expect(deletedPerStatement).toEqual([2, 2, 1]);
    expect(await prisma.survey.count({ where: { id: surveyId } })).toBe(0);
    expect(await prisma.surveyInvite.count({ where: { surveyId } })).toBe(0);
    expect(await prisma.response.count({ where: { surveyId } })).toBe(0);
    // Another survey's invites are not touched.
    expect(await prisma.surveyInvite.count({ where: { surveyId: otherSurveyId } })).toBe(1);
  });

  test("the archive purge removes the invites left after its responses in batches", async () => {
    const surveyId = await createSurvey(new Date(Date.now() - 90 * DAY));
    // The two answered invites go with their responses; the five unanswered ones need their own batches.
    await addInvites(surveyId, 7, 2);
    const deletedPerStatement = recordInviteDeletes();

    await expect(purgeExpiredArchivedSurveys()).resolves.toBe(1);

    expect(deletedPerStatement).toEqual([2, 2, 1]);
    expect(await prisma.survey.count({ where: { id: surveyId } })).toBe(0);
    expect(await prisma.surveyInvite.count()).toBe(0);
    expect(await prisma.response.count()).toBe(0);
  });

  test("a delete refused for a linked creative keeps the invites and their responses", async () => {
    const surveyId = await createSurvey();
    await addInvites(surveyId, 3, 1);
    await prisma.creative.create({
      data: { name: "Banner", type: "banner", workspaceId, surveyId, content: {}, styling: {} },
    });
    const deletedPerStatement = recordInviteDeletes();

    await expect(deleteSurvey(surveyId)).rejects.toBeInstanceOf(SurveyLinkedCreativesError);

    expect(deletedPerStatement).toEqual([]);
    expect(await prisma.surveyInvite.count({ where: { surveyId } })).toBe(3);
    expect(await prisma.response.count({ where: { surveyId } })).toBe(1);
  });

  test("a delete interrupted after the mark keeps the survey from being linked", async () => {
    const surveyId = await createSurvey();
    await addInvites(surveyId, 3, 1);
    recordInviteDeletes({ failInviteDeletes: true });

    await expect(deleteSurvey(surveyId)).rejects.toThrow("connection lost");

    // Its responses already went in batches, so the survey stays marked for the next attempt to finish.
    const marked = await prisma.survey.findUniqueOrThrow({
      where: { id: surveyId },
      select: { purgingAt: true },
    });
    expect(marked.purgingAt).toBeInstanceOf(Date);
    expect(await prisma.response.count({ where: { surveyId } })).toBe(0);
    // A creative write can no longer link it: under the survey's lock, it is gone.
    await expect(prisma.$transaction((tx) => lockDestinationSurvey(tx, surveyId, workspaceId))).resolves.toBe(
      null
    );

    vi.restoreAllMocks();
    await deleteSurvey(surveyId);

    expect(await prisma.survey.count({ where: { id: surveyId } })).toBe(0);
    expect(await prisma.surveyInvite.count({ where: { surveyId } })).toBe(0);
  });

  describe("a survey whose responses can hold flat upload keys", () => {
    const flatKey = (name: string) => `/storage/${workspaceId}/private/${name}`;
    const queuedFileKeys = async (surveyId: string) =>
      (await prisma.deletionCleanup.findMany({ where: { kind: "storageFiles", surveyId } }))
        .flatMap((row) => row.fileKeys)
        .sort();

    const createUploadSurvey = async () =>
      (
        await prisma.survey.create({
          data: {
            name: "Claims",
            type: "link",
            workspaceId,
            status: "paused",
            blocks: [
              {
                id: "block-1",
                name: "Block 1",
                elements: [
                  {
                    id: "upload",
                    type: TSurveyElementTypeEnum.FileUpload,
                    headline: { default: "Your receipt" },
                    required: false,
                    allowMultipleFiles: true,
                  },
                ],
              },
            ],
          },
        })
      ).id;

    test("queues a flat key a response update adds after the mark, with the batch that deletes it", async () => {
      const surveyId = await createUploadSurvey();
      const { id: responseId } = await prisma.response.create({
        data: { surveyId, data: { upload: [flatKey("before.png")] }, finished: false },
      });
      // A management update lands right after the mark commits, adding an upload to the response.
      const transaction = prisma.$transaction.bind(prisma);
      vi.spyOn(prisma, "$transaction").mockImplementationOnce(async (...args: unknown[]) => {
        const marked = await (transaction as (...a: unknown[]) => Promise<unknown>)(...args);
        await prisma.response.update({
          where: { id: responseId },
          data: { data: { upload: [flatKey("before.png"), flatKey("after.png")] }, finished: true },
        });
        return marked;
      });

      await deleteSurvey(surveyId);

      expect(await prisma.survey.count({ where: { id: surveyId } })).toBe(0);
      expect(await queuedFileKeys(surveyId)).toEqual([flatKey("after.png"), flatKey("before.png")]);
    });

    test("an invite batch deletes the answers of its invites itself, queueing their flat keys", async () => {
      const surveyId = await createUploadSurvey();
      await addInvites(surveyId, 3, 0);
      const [answered] = await prisma.surveyInvite.findMany({ where: { surveyId }, select: { id: true } });
      // An answer that landed after the response batches: only the invite batch can still read it.
      await prisma.response.create({
        data: { surveyId, inviteId: answered.id, data: { upload: [flatKey("late.png")] }, finished: true },
      });
      await prisma.survey.update({ where: { id: surveyId }, data: { purgingAt: new Date() } });

      await expect(deleteSurveyInvitesInBatches(surveyId)).resolves.toBe(3);

      expect(await prisma.surveyInvite.count({ where: { surveyId } })).toBe(0);
      expect(await prisma.response.count({ where: { surveyId } })).toBe(0);
      expect(await queuedFileKeys(surveyId)).toEqual([flatKey("late.png")]);
    });
  });
});
