import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { collectSurveyResponseFileUrls } from "@/modules/storage/lib/survey-response-files";
import { SURVEY_PURGE_ROW_BATCH_SIZE } from "./constants";
import { purgeExpiredArchivedSurveys } from "./process-survey-archive-purge-job";
import { deleteSurveyRowsInBatches } from "./purge-survey-data";

// The boundaries a survey delete talks to beyond the database; the purge, its guards and the queue are real.
vi.mock("@/modules/hub/service", () => ({ deleteFeedbackRecord: vi.fn(), listFeedbackRecords: vi.fn() }));
vi.mock("@/modules/storage/service", () => ({
  deleteFile: vi.fn().mockResolvedValue({ ok: true, data: undefined }),
  deleteSurveyUploadFolder: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEventWithoutRequest: vi.fn().mockResolvedValue(undefined),
}));
// The real scan, wrapped so a test can hand it the flat keys a survey's responses hold.
vi.mock("@/modules/storage/lib/survey-response-files", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/storage/lib/survey-response-files")>();
  return { ...actual, collectSurveyResponseFileUrls: vi.fn(actual.collectSurveyResponseFileUrls) };
});
// Storage is mocked above, so the instance has it, whatever the environment says (CI sets no bucket).
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  IS_STORAGE_CONFIGURED: true,
}));

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const fromNow = (days: number) => new Date(Date.now() + days * DAY);

/**
 * The archive purge deletes a survey's responses and displays in bounded batches, each its own statement,
 * outside the guarded transaction that deletes the survey row (ENG-7967). Against a real database: a batch
 * never exceeds its size, and a purge interrupted between batches is finished by the next run.
 */
describe("purging an archived survey in batches (real Postgres)", () => {
  let organizationId: string;
  let workspaceId: string;

  const createArchivedSurvey = async () =>
    (
      await prisma.survey.create({
        data: { name: "Old feedback", workspaceId, status: "paused", archivedAt: ago(90) },
      })
    ).id;

  const addResponsesAndDisplays = async (surveyId: string, responses: number, displays: number) => {
    await prisma.response.createMany({
      data: Array.from({ length: responses }, () => ({ surveyId, data: {}, finished: true })),
    });
    await prisma.display.createMany({ data: Array.from({ length: displays }, () => ({ surveyId })) });
  };

  /** Every `$executeRaw` the code under test runs, with the number of rows each one deleted. */
  const recordStatements = () => {
    const executeRaw = prisma.$executeRaw.bind(prisma);
    const deletedPerStatement: number[] = [];
    const spy = vi.spyOn(prisma, "$executeRaw").mockImplementation((async (...args: unknown[]) => {
      const deleted = await (executeRaw as (...a: unknown[]) => Promise<number>)(...args);
      deletedPerStatement.push(deleted);
      return deleted;
    }) as never);
    return { deletedPerStatement, spy };
  };

  beforeEach(async () => {
    vi.restoreAllMocks();
    await resetDb();
    organizationId = (await prisma.organization.create({ data: { name: "Acme" } })).id;
    workspaceId = (await prisma.workspace.create({ data: { name: "Europe", organizationId } })).id;
  });

  test("deletes responses, then displays, never more than one batch per statement", async () => {
    const surveyId = await createArchivedSurvey();
    await addResponsesAndDisplays(surveyId, 5, 3);
    const { deletedPerStatement } = recordStatements();

    await expect(deleteSurveyRowsInBatches(surveyId, 2)).resolves.toEqual({ responses: 5, displays: 3 });

    expect(deletedPerStatement).toEqual([2, 2, 1, 2, 1]);
    expect(await prisma.response.count({ where: { surveyId } })).toBe(0);
    expect(await prisma.display.count({ where: { surveyId } })).toBe(0);
    expect(await prisma.survey.count({ where: { id: surveyId } })).toBe(1);
  });

  test("the purge deletes a large survey's responses in batches before the survey row", async () => {
    const surveyId = await createArchivedSurvey();
    await addResponsesAndDisplays(surveyId, SURVEY_PURGE_ROW_BATCH_SIZE + 5, 2);
    const { deletedPerStatement } = recordStatements();

    await expect(purgeExpiredArchivedSurveys()).resolves.toBe(1);

    // Then one invite statement, which finds none: the survey has no invites (ENG-7803).
    expect(deletedPerStatement).toEqual([SURVEY_PURGE_ROW_BATCH_SIZE, 5, 2, 0]);
    expect(await prisma.survey.count({ where: { id: surveyId } })).toBe(0);
    expect(await prisma.response.count()).toBe(0);
  });

  test("a purge interrupted after a batch is finished by the next run, even once the survey is held", async () => {
    const surveyId = await createArchivedSurvey();
    await addResponsesAndDisplays(surveyId, SURVEY_PURGE_ROW_BATCH_SIZE + 5, 2);
    const fileUrls = [`/storage/${workspaceId}/private/a.png`, `/storage/${workspaceId}/private/b.png`];
    vi.mocked(collectSurveyResponseFileUrls).mockResolvedValueOnce({ fileUrls, workspaceId });
    const { spy } = recordStatements();
    const executeRaw = spy.getMockImplementation()!;
    spy.mockImplementation((async (...args: Parameters<typeof executeRaw>) => {
      if (spy.mock.calls.length > 1) throw new Error("connection lost");
      return executeRaw(...args);
    }) as never);

    await expect(purgeExpiredArchivedSurveys()).resolves.toBe(0);

    const marked = await prisma.survey.findUniqueOrThrow({
      where: { id: surveyId },
      select: { purgingAt: true },
    });
    expect(marked.purgingAt).toBeInstanceOf(Date);
    expect(await prisma.response.count({ where: { surveyId } })).toBe(5);
    // The upload keys were queued before the first response went, so the resume can't lose them.
    const fileRows = await prisma.deletionCleanup.findMany({ where: { kind: "storageFiles", surveyId } });
    expect(fileRows.flatMap((row) => row.fileKeys).sort()).toEqual(fileUrls);

    // A hold added after the purge started doesn't stop it: the data is already partly gone.
    await prisma.retentionExemption.create({
      data: { organizationId, entity: "responses", surveyId, until: fromNow(365), reason: "Audit" },
    });
    spy.mockRestore();

    await expect(purgeExpiredArchivedSurveys()).resolves.toBe(1);

    expect(await prisma.survey.count({ where: { id: surveyId } })).toBe(0);
    expect(await prisma.response.count()).toBe(0);
    expect(await prisma.display.count()).toBe(0);
    // The resume didn't scan or queue the files again.
    expect(await prisma.deletionCleanup.count({ where: { kind: "storageFiles", surveyId } })).toBe(
      fileRows.length
    );
  });

  test("a survey held before the purge marks it is left alone", async () => {
    const surveyId = await createArchivedSurvey();
    await addResponsesAndDisplays(surveyId, 3, 1);
    await prisma.retentionExemption.create({
      data: { organizationId, entity: "responses", surveyId, until: fromNow(365), reason: "Audit" },
    });

    await expect(purgeExpiredArchivedSurveys()).resolves.toBe(0);

    expect(await prisma.survey.findUniqueOrThrow({ where: { id: surveyId } })).toMatchObject({
      purgingAt: null,
    });
    expect(await prisma.response.count({ where: { surveyId } })).toBe(3);
  });
});
