import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { SurveyLinkedCreativesError } from "@/modules/ee/creatives/lib/linked-creatives";
import { purgeExpiredArchivedSurveys } from "@/modules/survey/archive/lib/process-survey-archive-purge-job";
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
 * that transaction past its timeout. Against a real database, through the app's delete and the archive
 * purge.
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

  /** Rows each invite-delete statement removed, in order. */
  const recordInviteDeletes = () => {
    const executeRaw = prisma.$executeRaw.bind(prisma);
    const deletedPerStatement: number[] = [];
    vi.spyOn(prisma, "$executeRaw").mockImplementation((async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      const deleted = await (executeRaw as (...a: unknown[]) => Promise<number>)(strings, ...values);
      if (strings.join("?").includes(`DELETE FROM "SurveyInvite"`)) deletedPerStatement.push(deleted);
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

  test("the app's delete removes the invites in batches before the survey row", async () => {
    const surveyId = await createSurvey();
    await addInvites(surveyId, 5, 2);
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
});
