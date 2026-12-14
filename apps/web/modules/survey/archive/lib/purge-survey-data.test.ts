import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { enqueueResponseFilesDeletionCleanup } from "@/modules/deletion-cleanup/lib/enqueue";
import { collectSurveyResponseFileUrls } from "@/modules/storage/lib/survey-response-files";
import { getSurveyPurgeCandidateWhere, getSurveyPurgeEligibleWhere } from "./purge-eligibility";
import { deleteSurveyRowsInBatches, markSurveyDeleting, markSurveyPurging } from "./purge-survey-data";

vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    $executeRaw: vi.fn(),
    survey: { findFirst: vi.fn(), findUnique: vi.fn() },
  },
}));
vi.mock("@/modules/deletion-cleanup/lib/enqueue", () => ({ enqueueResponseFilesDeletionCleanup: vi.fn() }));
// A low cap, so the backstop is reachable in a test.
vi.mock("./constants", () => ({ SURVEY_PURGE_ROW_BATCH_SIZE: 1000, SURVEY_PURGE_MAX_ROW_BATCHES: 3 }));
vi.mock("@/modules/storage/lib/survey-response-files", () => ({ collectSurveyResponseFileUrls: vi.fn() }));

const surveyId = "clq5n7p1q0000m7z0h5p6g3r1";
const workspaceId = "clq5n7p1q0000m7z0h5p6g3r2";
const organizationId = "clq5n7p1q0000m7z0h5p6g3r3";
const cutoff = new Date("2026-07-01T00:00:00.000Z");
const fileUrls = [`/storage/${workspaceId}/private/a.png`];

describe("markSurveyPurging", () => {
  const mockTransaction = ({
    locked = { workspaceId, organizationId, purgingAt: null as Date | null },
    eligible = true,
  }: {
    locked?: { workspaceId: string; organizationId: string; purgingAt: Date | null } | null;
    eligible?: boolean;
  } = {}) => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue(locked ? [locked] : []),
      survey: { findFirst: vi.fn().mockResolvedValue(eligible ? { id: surveyId } : null), update: vi.fn() },
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never));
    return tx;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.survey.findFirst).mockResolvedValue({ purgingAt: null } as never);
    vi.mocked(collectSurveyResponseFileUrls).mockResolvedValue({ fileUrls, workspaceId });
  });

  test("scans the flat keys first, then queues them and sets purgingAt under the lock", async () => {
    const tx = mockTransaction();

    await markSurveyPurging(surveyId, cutoff);

    expect(prisma.survey.findFirst).toHaveBeenCalledWith({
      where: { id: surveyId, ...getSurveyPurgeCandidateWhere(cutoff) },
      select: { purgingAt: true },
    });
    expect(collectSurveyResponseFileUrls).toHaveBeenCalledWith(surveyId, { flatKeysOnly: true });
    expect(tx.survey.findFirst).toHaveBeenCalledWith({
      where: { id: surveyId, ...getSurveyPurgeEligibleWhere(cutoff) },
      select: { id: true },
    });
    expect(enqueueResponseFilesDeletionCleanup).toHaveBeenCalledWith(tx, {
      organizationId,
      workspaceId,
      surveyId,
      fileUrls,
    });
    expect(tx.survey.update).toHaveBeenCalledWith({
      where: { id: surveyId },
      data: { purgingAt: expect.any(Date) },
    });
  });

  test("leaves a survey already marked as it is, without scanning it again", async () => {
    vi.mocked(prisma.survey.findFirst).mockResolvedValue({ purgingAt: new Date() } as never);

    await markSurveyPurging(surveyId, cutoff);

    expect(collectSurveyResponseFileUrls).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("doesn't find a survey neither marked nor eligible", async () => {
    vi.mocked(prisma.survey.findFirst).mockResolvedValue(null);

    await expect(markSurveyPurging(surveyId, cutoff)).rejects.toThrow(ResourceNotFoundError);
    expect(collectSurveyResponseFileUrls).not.toHaveBeenCalled();
  });

  test("writes nothing when another run marked it in between", async () => {
    const tx = mockTransaction({ locked: { workspaceId, organizationId, purgingAt: new Date() } });

    await markSurveyPurging(surveyId, cutoff);

    expect(enqueueResponseFilesDeletionCleanup).not.toHaveBeenCalled();
    expect(tx.survey.update).not.toHaveBeenCalled();
  });

  test.each([
    ["deleted", { locked: null }],
    ["restored or held", { eligible: false }],
  ])("doesn't find a survey %s between the scan and the lock, and writes nothing", async (_, state) => {
    const tx = mockTransaction(state);

    await expect(markSurveyPurging(surveyId, cutoff)).rejects.toThrow(ResourceNotFoundError);
    expect(enqueueResponseFilesDeletionCleanup).not.toHaveBeenCalled();
    expect(tx.survey.update).not.toHaveBeenCalled();
  });
});

describe("markSurveyDeleting", () => {
  const refusal = new Error("linked creatives");

  const mockTransaction = (
    locked: { workspaceId: string; organizationId: string; purgingAt: Date | null } | null = {
      workspaceId,
      organizationId,
      purgingAt: null,
    }
  ) => {
    const tx = { $queryRaw: vi.fn().mockResolvedValue(locked ? [locked] : []), survey: { update: vi.fn() } };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never));
    return tx;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.survey.findUnique).mockResolvedValue({ workspaceId, purgingAt: null } as never);
    vi.mocked(collectSurveyResponseFileUrls).mockResolvedValue({ fileUrls, workspaceId });
  });

  test("checks first, scans the flat keys, then checks again, queues them and sets purgingAt under the lock", async () => {
    const tx = mockTransaction();
    const refuse = vi.fn().mockResolvedValue(undefined);

    await markSurveyDeleting(surveyId, refuse);

    expect(refuse).toHaveBeenNthCalledWith(1, prisma, { surveyId, workspaceId });
    expect(collectSurveyResponseFileUrls).toHaveBeenCalledWith(surveyId, { flatKeysOnly: true });
    // Checked again under the row lock a creative link also takes, so one linked meanwhile can't slip past.
    expect(refuse).toHaveBeenNthCalledWith(2, tx, { surveyId, workspaceId });
    expect(enqueueResponseFilesDeletionCleanup).toHaveBeenCalledWith(tx, {
      organizationId,
      workspaceId,
      surveyId,
      fileUrls,
    });
    expect(tx.survey.update).toHaveBeenCalledWith({
      where: { id: surveyId },
      data: { purgingAt: expect.any(Date) },
    });
  });

  test("a refusal before the scan writes nothing", async () => {
    await expect(markSurveyDeleting(surveyId, vi.fn().mockRejectedValue(refusal))).rejects.toBe(refusal);
    expect(collectSurveyResponseFileUrls).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("a refusal under the lock (a creative linked after the first check) queues nothing and marks nothing", async () => {
    const tx = mockTransaction();
    const refuse = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(refusal);

    await expect(markSurveyDeleting(surveyId, refuse)).rejects.toBe(refusal);
    expect(enqueueResponseFilesDeletionCleanup).not.toHaveBeenCalled();
    expect(tx.survey.update).not.toHaveBeenCalled();
  });

  test("leaves a survey already marked as it is, checking and scanning nothing", async () => {
    vi.mocked(prisma.survey.findUnique).mockResolvedValue({ workspaceId, purgingAt: new Date() } as never);
    const refuse = vi.fn();

    await markSurveyDeleting(surveyId, refuse);

    expect(refuse).not.toHaveBeenCalled();
    expect(collectSurveyResponseFileUrls).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("doesn't find a survey that doesn't exist, or is deleted before the lock", async () => {
    vi.mocked(prisma.survey.findUnique).mockResolvedValueOnce(null);
    await expect(markSurveyDeleting(surveyId, vi.fn())).rejects.toThrow(ResourceNotFoundError);
    expect(collectSurveyResponseFileUrls).not.toHaveBeenCalled();

    const tx = mockTransaction(null);
    await expect(markSurveyDeleting(surveyId, vi.fn())).rejects.toThrow(ResourceNotFoundError);
    expect(tx.survey.update).not.toHaveBeenCalled();
  });
});

describe("deleteSurveyRowsInBatches", () => {
  beforeEach(() => vi.clearAllMocks());

  test("deletes responses until a short batch, then displays, a batch per statement", async () => {
    vi.mocked(prisma.$executeRaw)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1);

    await expect(deleteSurveyRowsInBatches(surveyId, 2)).resolves.toEqual({ responses: 4, displays: 1 });

    const statements = vi.mocked(prisma.$executeRaw).mock.calls.map(([strings, ...values]) => ({
      sql: (strings as TemplateStringsArray).join("?"),
      values,
    }));
    expect(statements.map(({ sql }) => sql.match(/DELETE FROM "(\w+)"/)?.[1])).toEqual([
      "Response",
      "Response",
      "Response",
      "Display",
    ]);
    for (const { sql, values } of statements) {
      expect(sql).toContain("LIMIT ?");
      expect(values).toEqual([surveyId, 2]);
    }
  });

  test("stops with an error after the cap when every batch comes back full", async () => {
    vi.mocked(prisma.$executeRaw).mockResolvedValue(2);

    await expect(deleteSurveyRowsInBatches(surveyId, 2)).rejects.toThrow(
      "still had rows after 3 delete batches"
    );
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
  });
});
