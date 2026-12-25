import { surveyId } from "./__mocks__/surveys-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { DatabaseError, OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { restartSurveyRetention } from "@/modules/survey/archive/lib/retention-restart";
import { SurveyPurgingError } from "@/modules/survey/archive/lib/survey-purging-error";
import { archiveSurvey, restoreSurvey } from "./surveys";

describe("archiveSurvey", () => {
  const archiveTx = (locked: { id: string; status: string; archivedAt: Date | null } | undefined) => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue(locked ? [locked] : []),
      survey: { update: vi.fn() },
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never));
    return tx;
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("should archive an inProgress survey by pausing it, preserving publishOn, with the row locked", async () => {
    const archivedAt = new Date("2026-11-24T10:00:00.000Z");
    const tx = archiveTx({ id: surveyId, status: "inProgress", archivedAt: null });
    tx.survey.update.mockResolvedValue({ id: surveyId, status: "paused", archivedAt });

    await expect(archiveSurvey(surveyId)).resolves.toEqual({
      id: surveyId,
      status: "paused",
      archivedAt,
      changed: true,
      previous: { id: surveyId, status: "inProgress", archivedAt: null },
    });

    const statement = (tx.$queryRaw.mock.calls[0][0] as TemplateStringsArray).join("?");
    expect(statement).toContain('FROM "Survey"');
    expect(statement).toContain("FOR UPDATE");
    expect(tx.survey.update).toHaveBeenCalledWith({
      where: { id: surveyId },
      data: { archivedAt: expect.any(Date), status: "paused" },
      select: { id: true, status: true, archivedAt: true },
    });
  });

  test("should archive a paused survey without changing its status or publishOn", async () => {
    const archivedAt = new Date("2026-11-24T10:00:00.000Z");
    const tx = archiveTx({ id: surveyId, status: "paused", archivedAt: null });
    tx.survey.update.mockResolvedValue({ id: surveyId, status: "paused", archivedAt });

    await expect(archiveSurvey(surveyId)).resolves.toEqual({
      id: surveyId,
      status: "paused",
      archivedAt,
      changed: true,
      previous: { id: surveyId, status: "paused", archivedAt: null },
    });

    expect(tx.survey.update).toHaveBeenCalledWith({
      where: { id: surveyId },
      data: { archivedAt: expect.any(Date) },
      select: { id: true, status: true, archivedAt: true },
    });
  });

  test("should be a no-op when the survey is already archived", async () => {
    const alreadyArchived = { id: surveyId, status: "paused", archivedAt: new Date() };
    const tx = archiveTx(alreadyArchived);

    const result = await archiveSurvey(surveyId);

    expect(tx.survey.update).not.toHaveBeenCalled();
    expect(result).toEqual({ ...alreadyArchived, changed: false, previous: alreadyArchived });
  });

  test("should throw ResourceNotFoundError when the survey does not exist", async () => {
    archiveTx(undefined);

    await expect(archiveSurvey(surveyId)).rejects.toThrow(ResourceNotFoundError);
  });

  test("should map Prisma P2025 during archive to ResourceNotFoundError", async () => {
    // Defensive mapping, matching restoreSurvey: the lock makes a concurrent delete unreachable here.
    const prismaError = new Prisma.PrismaClientKnownRequestError("Record not found", {
      code: "P2025",
      clientVersion: "4.0.0",
    });
    vi.mocked(prisma.$transaction).mockRejectedValue(prismaError);

    await expect(archiveSurvey(surveyId)).rejects.toThrow(ResourceNotFoundError);
    expect(logger.warn).toHaveBeenCalledWith({ surveyId }, "Survey not found during archive");
  });
});

describe("restoreSurvey", () => {
  const organizationId = "clq5n7p1q0000m7z0h5p6g3r9";
  const restored = { id: surveyId, status: "paused", archivedAt: null };
  const restoreTx = (
    locked:
      | { status?: string; archivedAt: Date | null; purgingAt?: Date | null; organizationId: string }
      | undefined
  ) => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue(locked ? [{ status: "paused", ...locked }] : []),
      survey: { update: vi.fn().mockResolvedValue(restored) },
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never));
    return tx;
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("clears archivedAt and restarts the survey's retention, with the survey locked", async () => {
    const archivedAt = new Date("2030-01-01T00:00:00.000Z");
    const tx = restoreTx({ archivedAt, organizationId });
    vi.mocked(restartSurveyRetention).mockResolvedValue({ exemptionId: "clexm" });

    await expect(restoreSurvey(surveyId, { restoredById: "user-1" })).resolves.toEqual({
      ...restored,
      retentionExemptionId: "clexm",
      changed: true,
      previous: { id: surveyId, status: "paused", archivedAt },
    });

    const statement = (tx.$queryRaw.mock.calls[0][0] as TemplateStringsArray).join("?");
    expect(statement).toContain('FROM "Survey"');
    expect(statement).toContain('s."purgingAt"');
    expect(statement).toContain("FOR UPDATE");
    expect(tx.survey.update).toHaveBeenCalledWith({
      where: { id: surveyId },
      data: { archivedAt: null },
      select: { id: true, status: true, archivedAt: true },
    });
    expect(restartSurveyRetention).toHaveBeenCalledWith(tx, {
      surveyId,
      organizationId,
      restoredById: "user-1",
    });
  });

  test("restoring a survey that isn't archived writes nothing and leaves retention alone", async () => {
    const tx = restoreTx({ status: "paused", archivedAt: null, organizationId });

    await expect(restoreSurvey(surveyId)).resolves.toEqual({
      ...restored,
      retentionExemptionId: null,
      changed: false,
      previous: { id: surveyId, status: "paused", archivedAt: null },
    });
    // An update would bump updated_at, which the surveys policy's "no changes" reads.
    expect(tx.survey.update).not.toHaveBeenCalled();
    expect(restartSurveyRetention).not.toHaveBeenCalled();
  });

  test("refuses a survey the archive purge has started on, and writes nothing", async () => {
    // Part of its data is already gone, so restoring it would bring back a partial survey.
    const tx = restoreTx({
      archivedAt: new Date("2030-01-01T00:00:00.000Z"),
      purgingAt: new Date("2030-02-01T00:00:00.000Z"),
      organizationId,
    });

    const restore = restoreSurvey(surveyId, { restoredById: "user-1" });
    await expect(restore).rejects.toThrow(SurveyPurgingError);
    await expect(restore).rejects.toThrow(OperationNotAllowedError);
    expect(tx.survey.update).not.toHaveBeenCalled();
    expect(restartSurveyRetention).not.toHaveBeenCalled();
  });

  test("a survey that doesn't exist is not found", async () => {
    const tx = restoreTx(undefined);

    await expect(restoreSurvey(surveyId)).rejects.toThrow(ResourceNotFoundError);
    expect(tx.survey.update).not.toHaveBeenCalled();
  });

  test("should map Prisma P2025 during restore to ResourceNotFoundError", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("Record not found", {
      code: "P2025",
      clientVersion: "4.0.0",
    });
    vi.mocked(prisma.$transaction).mockRejectedValue(prismaError);

    await expect(restoreSurvey(surveyId)).rejects.toThrow(ResourceNotFoundError);
  });
});

test.each([
  { operation: archiveSurvey, message: "Error archiving survey" },
  { operation: restoreSurvey, message: "Error restoring survey" },
])(
  "$message maps Prisma failures to DatabaseError without logging their message",
  async ({ operation, message }) => {
    vi.clearAllMocks();
    const prismaError = new Prisma.PrismaClientKnownRequestError("Constraint failed", {
      code: "P2003",
      clientVersion: "4.0.0",
    });
    vi.mocked(prisma.$transaction).mockRejectedValue(prismaError);

    await expect(operation(surveyId)).rejects.toThrow(DatabaseError);
    expect(logger.error).toHaveBeenCalledWith(
      { err: { errName: prismaError.name, errStack: expect.any(String) }, surveyId },
      message
    );
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain(prismaError.message);
  }
);
