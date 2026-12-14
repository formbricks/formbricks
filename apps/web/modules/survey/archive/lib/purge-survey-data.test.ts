import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { enqueueResponseFilesDeletionCleanup } from "@/modules/deletion-cleanup/lib/enqueue";
import { getSurveyFlatFileKeyReader } from "@/modules/storage/lib/survey-response-files";
import { getSurveyPurgeEligibleWhere } from "./purge-eligibility";
import {
  deleteSurveyInvitesInBatches,
  deleteSurveyRowsInBatches,
  markSurveyDeleting,
  markSurveyPurging,
} from "./purge-survey-data";

vi.mock("@/modules/deletion-cleanup/lib/enqueue", () => ({ enqueueResponseFilesDeletionCleanup: vi.fn() }));
// A low cap, so the backstop is reachable in a test.
vi.mock("./constants", () => ({
  SURVEY_PURGE_ROW_BATCH_SIZE: 1000,
  SURVEY_PURGE_MAX_ROW_BATCHES: 3,
  SURVEY_INVITE_DELETE_BATCH_SIZE: 2,
}));
vi.mock("@/modules/storage/lib/survey-response-files", () => ({ getSurveyFlatFileKeyReader: vi.fn() }));

const surveyId = "clq5n7p1q0000m7z0h5p6g3r1";
const workspaceId = "clq5n7p1q0000m7z0h5p6g3r2";
const organizationId = "clq5n7p1q0000m7z0h5p6g3r3";
const cutoff = new Date("2026-07-01T00:00:00.000Z");

const sqlOf = (call: unknown[]) => (call[0] as TemplateStringsArray).join("?");

describe("markSurveyPurging", () => {
  const mockTransaction = ({
    locked = { workspaceId, purgingAt: null as Date | null },
    eligible = true,
  }: {
    locked?: { workspaceId: string; purgingAt: Date | null } | null;
    eligible?: boolean;
  } = {}) => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue(locked ? [locked] : []),
      survey: { findFirst: vi.fn().mockResolvedValue(eligible ? { id: surveyId } : null), update: vi.fn() },
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never));
    return tx;
  };

  beforeEach(() => vi.clearAllMocks());

  test("checks the survey is still eligible under its lock, then sets purgingAt, queueing no files", async () => {
    const tx = mockTransaction();

    await markSurveyPurging(surveyId, cutoff);

    expect(sqlOf(tx.$queryRaw.mock.calls[0])).toContain("FOR UPDATE");
    expect(tx.survey.findFirst).toHaveBeenCalledWith({
      where: { id: surveyId, ...getSurveyPurgeEligibleWhere(cutoff) },
      select: { id: true },
    });
    expect(tx.survey.update).toHaveBeenCalledWith({
      where: { id: surveyId },
      data: { purgingAt: expect.any(Date) },
    });
    // The batches that delete the responses queue their files (deleteSurveyRowsInBatches).
    expect(enqueueResponseFilesDeletionCleanup).not.toHaveBeenCalled();
  });

  test("leaves a survey already marked as it is, even one no longer eligible", async () => {
    const tx = mockTransaction({ locked: { workspaceId, purgingAt: new Date() }, eligible: false });

    await markSurveyPurging(surveyId, cutoff);

    expect(tx.survey.findFirst).not.toHaveBeenCalled();
    expect(tx.survey.update).not.toHaveBeenCalled();
  });

  test("doesn't find a survey no longer eligible under the lock, or gone", async () => {
    const tx = mockTransaction({ eligible: false });
    await expect(markSurveyPurging(surveyId, cutoff)).rejects.toThrow(ResourceNotFoundError);
    expect(tx.survey.update).not.toHaveBeenCalled();

    mockTransaction({ locked: null });
    await expect(markSurveyPurging(surveyId, cutoff)).rejects.toThrow(ResourceNotFoundError);
  });
});

describe("markSurveyDeleting", () => {
  const refusal = new Error("linked creatives");

  const mockTransaction = (
    locked: { workspaceId: string; purgingAt: Date | null } | null = { workspaceId, purgingAt: null }
  ) => {
    const tx = { $queryRaw: vi.fn().mockResolvedValue(locked ? [locked] : []), survey: { update: vi.fn() } };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never));
    return tx;
  };

  beforeEach(() => vi.clearAllMocks());

  test("checks under the lock, then sets purgingAt", async () => {
    const tx = mockTransaction();
    const refuse = vi.fn().mockResolvedValue(undefined);

    await markSurveyDeleting(surveyId, refuse);

    // Under the row lock a creative link also takes, so one linked meanwhile can't slip past.
    expect(refuse).toHaveBeenCalledExactlyOnceWith(tx, { surveyId, workspaceId });
    expect(tx.survey.update).toHaveBeenCalledWith({
      where: { id: surveyId },
      data: { purgingAt: expect.any(Date) },
    });
  });

  test("a refusal marks nothing", async () => {
    const tx = mockTransaction();

    await expect(markSurveyDeleting(surveyId, vi.fn().mockRejectedValue(refusal))).rejects.toBe(refusal);
    expect(tx.survey.update).not.toHaveBeenCalled();
  });

  test("leaves a survey already marked as it is, checking nothing", async () => {
    const tx = mockTransaction({ workspaceId, purgingAt: new Date() });
    const refuse = vi.fn();

    await markSurveyDeleting(surveyId, refuse);

    expect(refuse).not.toHaveBeenCalled();
    expect(tx.survey.update).not.toHaveBeenCalled();
  });

  test("doesn't find a survey that doesn't exist", async () => {
    mockTransaction(null);
    await expect(markSurveyDeleting(surveyId, vi.fn())).rejects.toThrow(ResourceNotFoundError);
  });
});

/** A survey whose responses can hold flat keys: the reader returns every `data.file` it is given. */
const withFlatKeyReader = () => {
  vi.mocked(getSurveyFlatFileKeyReader).mockResolvedValue((responses) =>
    responses.map((response) => (response.data as { file: string }).file)
  );
  const survey = { workspaceId, workspace: { organizationId } };
  vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValue(survey);
};

describe("deleteSurveyRowsInBatches", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getSurveyFlatFileKeyReader).mockResolvedValue(null);
  });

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
    // No upload element can hold a flat key, so no response is read.
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("queues each response batch's flat keys in the transaction that deletes it", async () => {
    withFlatKeyReader();
    const batches = [[{ data: { file: "a" } }, { data: { file: "b" } }], [{ data: { file: "c" } }]];
    const txs = batches.map((deleted) => ({ $queryRaw: vi.fn().mockResolvedValue(deleted) }));
    for (const tx of txs) {
      vi.mocked(prisma.$transaction).mockImplementationOnce(async (callback) => callback(tx as never));
    }
    vi.mocked(prisma.$executeRaw).mockResolvedValueOnce(0);

    await expect(deleteSurveyRowsInBatches(surveyId, 2)).resolves.toEqual({ responses: 3, displays: 0 });

    for (const tx of txs) {
      const sql = sqlOf(tx.$queryRaw.mock.calls[0]);
      expect(sql).toContain(`DELETE FROM "Response"`);
      expect(sql).toContain(`RETURNING "data"`);
    }
    expect(vi.mocked(enqueueResponseFilesDeletionCleanup).mock.calls).toEqual([
      [txs[0], { organizationId, workspaceId, surveyId, fileUrls: ["a", "b"] }],
      [txs[1], { organizationId, workspaceId, surveyId, fileUrls: ["c"] }],
    ]);
  });

  test("retries an aborted response batch without counting it against the cap", async () => {
    vi.mocked(prisma.$executeRaw)
      .mockResolvedValueOnce(2)
      .mockRejectedValueOnce(new Error("deadlock detected"))
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0);

    await expect(deleteSurveyRowsInBatches(surveyId, 2)).resolves.toEqual({ responses: 5, displays: 0 });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(5);
    expect(prisma.response.findFirst).not.toHaveBeenCalled();
  });

  test("finishes when the final allowed batch exactly empties each table", async () => {
    vi.mocked(prisma.$executeRaw).mockResolvedValue(2);
    vi.mocked(prisma.response.findFirst).mockResolvedValueOnce(null);
    vi.mocked(prisma.display.findFirst).mockResolvedValueOnce(null);

    await expect(deleteSurveyRowsInBatches(surveyId, 2)).resolves.toEqual({ responses: 6, displays: 6 });

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(6);
    const probe = { where: { surveyId }, select: { id: true } };
    expect(prisma.response.findFirst).toHaveBeenCalledWith(probe);
    expect(prisma.display.findFirst).toHaveBeenCalledWith(probe);
  });

  test("stops with an error at the cap if responses remain", async () => {
    vi.mocked(prisma.$executeRaw).mockResolvedValue(2);
    vi.mocked(prisma.response.findFirst, { partial: true }).mockResolvedValueOnce({
      id: "remaining-response",
    });

    await expect(deleteSurveyRowsInBatches(surveyId, 2)).rejects.toThrow(
      "still had rows after 3 delete batches"
    );
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
  });
});

describe("deleteSurveyInvitesInBatches", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getSurveyFlatFileKeyReader).mockResolvedValue(null);
  });

  test("deletes invites by statement, leaving their answers to the cascade, when no flat key can exist", async () => {
    vi.mocked(prisma.$executeRaw).mockResolvedValueOnce(2).mockResolvedValueOnce(1);

    await expect(deleteSurveyInvitesInBatches(surveyId)).resolves.toBe(3);

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(sqlOf(vi.mocked(prisma.$executeRaw).mock.calls[0])).toContain(`DELETE FROM "SurveyInvite"`);
  });

  test("retries a plain invite delete when its response cascade deadlocks", async () => {
    const deadlock = new Error("transaction aborted", { cause: { originalCode: "40P01" } });
    vi.mocked(prisma.$executeRaw).mockRejectedValueOnce(deadlock).mockResolvedValueOnce(1);

    await expect(deleteSurveyInvitesInBatches(surveyId)).resolves.toBe(1);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
  });

  test("stops after three aborted invite transactions when capturing upload keys", async () => {
    withFlatKeyReader();
    const deadlock = new Error("deadlock detected");
    vi.mocked(prisma.$transaction).mockRejectedValue(deadlock);

    await expect(deleteSurveyInvitesInBatches(surveyId)).rejects.toBe(deadlock);
    expect(prisma.$transaction).toHaveBeenCalledTimes(3);
  });

  test("does not retry a connection loss with unknown commit status", async () => {
    const lost = new Error("connection lost");
    vi.mocked(prisma.$executeRaw).mockRejectedValue(lost);

    await expect(deleteSurveyInvitesInBatches(surveyId)).rejects.toBe(lost);
    expect(prisma.$executeRaw).toHaveBeenCalledOnce();
  });

  test("finishes on exactly the last allowed invite batch without issuing another delete", async () => {
    vi.mocked(prisma.$executeRaw).mockResolvedValue(2);
    vi.mocked(prisma.surveyInvite.findFirst).mockResolvedValueOnce(null);

    await expect(deleteSurveyInvitesInBatches(surveyId)).resolves.toBe(6);

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
    expect(prisma.surveyInvite.findFirst).toHaveBeenCalledWith({ where: { surveyId }, select: { id: true } });
  });

  test("locks each batch of invites, deletes their answers and queues those keys, then the invites", async () => {
    withFlatKeyReader();
    const tx = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ id: "invite-1" }])
        .mockResolvedValueOnce([{ data: { file: "a" } }]),
      $executeRaw: vi.fn().mockResolvedValue(1),
    };
    vi.mocked(prisma.$transaction).mockImplementationOnce(async (callback) => callback(tx as never));

    await expect(deleteSurveyInvitesInBatches(surveyId)).resolves.toBe(1);

    const [lockInvites, deleteAnswers] = tx.$queryRaw.mock.calls;
    expect(sqlOf(lockInvites)).toContain("FOR UPDATE");
    expect(sqlOf(deleteAnswers)).toContain(
      `DELETE FROM "Response" WHERE "inviteId" = ANY(?) RETURNING "data"`
    );
    expect(deleteAnswers[1]).toEqual(["invite-1"]);
    expect(enqueueResponseFilesDeletionCleanup).toHaveBeenCalledWith(tx, {
      organizationId,
      workspaceId,
      surveyId,
      fileUrls: ["a"],
    });
    expect(sqlOf(tx.$executeRaw.mock.calls[0])).toContain(`DELETE FROM "SurveyInvite" WHERE "id" = ANY(?)`);
  });

  test("ends on a batch that finds no invite", async () => {
    withFlatKeyReader();
    const tx = { $queryRaw: vi.fn().mockResolvedValueOnce([]), $executeRaw: vi.fn() };
    vi.mocked(prisma.$transaction).mockImplementationOnce(async (callback) => callback(tx as never));

    await expect(deleteSurveyInvitesInBatches(surveyId)).resolves.toBe(0);

    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
});
