import {
  flatFileUrl,
  isResponseDelete,
  lateResponses,
  mockDeletedSurveyAppPrivateSegment,
  mockDeletedSurveyLink,
  mockTransaction,
  organizationId,
  segmentId,
  surveyWithFileUpload,
  workspaceId,
} from "./__mocks__/delete-survey-setup";
import { surveyId } from "./__mocks__/surveys-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { getSurvey } from "@/lib/survey/service";
import { validateInputs } from "@/lib/utils/validate";
import { drainDeletionCleanups } from "@/modules/deletion-cleanup/lib/drain";
import { enqueueSurveyDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import { SURVEY_PURGE_ROW_BATCH_SIZE } from "@/modules/survey/archive/lib/constants";
import {
  deleteSurveyInvitesInBatches,
  deleteSurveyRowsInBatches,
  markSurveyDeleting,
  markSurveyPurging,
} from "@/modules/survey/archive/lib/purge-survey-data";
import { deleteSurvey } from "./surveys";

describe("deleteSurvey", () => {
  test("marks the survey, deletes its rows in batches, then deletes it guarded on the mark", async () => {
    const callOrder: string[] = [];
    vi.mocked(markSurveyDeleting).mockImplementation(() => {
      callOrder.push("mark");
      return Promise.resolve();
    });
    vi.mocked(deleteSurveyRowsInBatches).mockImplementation(() => {
      callOrder.push("batches");
      return Promise.resolve({ responses: 0, displays: 0 });
    });
    const tx = mockTransaction();
    tx.$queryRaw.mockImplementation((strings: TemplateStringsArray) => {
      if (isResponseDelete(strings)) {
        callOrder.push("late responses");
        return Promise.resolve([]);
      }
      callOrder.push("lock");
      return Promise.resolve([{ workspaceId, organizationId }]);
    });
    tx.survey.delete.mockImplementation(() => {
      callOrder.push("delete");
      return Promise.resolve(mockDeletedSurveyLink);
    });
    vi.mocked(deleteSurveyInvitesInBatches).mockImplementation(() => {
      callOrder.push("invites");
      return Promise.resolve(0);
    });
    vi.mocked(enqueueSurveyDeletionCleanups).mockImplementation(() => {
      callOrder.push("enqueue");
      return Promise.resolve({ drainNowIds: ["cleanup-1"] });
    });
    vi.mocked(drainDeletionCleanups).mockImplementation(() => {
      callOrder.push("drain");
      return Promise.resolve({ done: 1, again: 0, failed: 0 });
    });

    const deleted = await deleteSurvey(surveyId);

    // Nothing may link the survey after the mark, so the batches that commit on their own come after it.
    // A response that landed after them is deleted under the lock, its flat keys queued with the delete.
    // The cleanup is drained after commit.
    expect(callOrder).toEqual([
      "mark",
      "batches",
      "invites",
      "lock",
      "late responses",
      "enqueue",
      "delete",
      "drain",
    ]);
    expect(markSurveyDeleting).toHaveBeenCalledWith(surveyId, expect.any(Function));
    expect(markSurveyPurging).not.toHaveBeenCalled();
    expect(deleteSurveyRowsInBatches).toHaveBeenCalledWith(surveyId);
    expect(deleteSurveyInvitesInBatches).toHaveBeenCalledWith(surveyId);
    expect(tx.survey.findFirst).toHaveBeenCalledWith({
      where: { id: surveyId, purgingAt: { not: null } },
      select: { id: true },
    });
    expect(enqueueSurveyDeletionCleanups).toHaveBeenCalledWith(tx, {
      organizationId,
      workspaceId,
      surveyId,
      fileUrls: [],
    });
    expect(drainDeletionCleanups).toHaveBeenCalledWith({ ids: ["cleanup-1"] });
    expect(deleted).toEqual(mockDeletedSurveyLink);
  });

  test("queues only the flat keys of the responses it deletes, leaving survey-filed keys to the folder delete", async () => {
    const tx = mockTransaction();

    await deleteSurvey(surveyId);

    const responseDelete = tx.$queryRaw.mock.calls.find(([strings]) => isResponseDelete(strings));
    expect(responseDelete?.[0].join("?")).toContain(`RETURNING "data"`);
    expect(responseDelete?.[0].join("?")).toContain("LIMIT ?");
    expect(responseDelete?.slice(1)).toEqual([surveyId, SURVEY_PURGE_ROW_BATCH_SIZE + 1]);

    // This survey's own uploads go with its folder; the other survey's upload is never ours to delete.
    expect(enqueueSurveyDeletionCleanups).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ fileUrls: [flatFileUrl("b.pdf")] })
    );
  });

  test("rolls back the final transaction when late responses exceed a batch so a retry can drain them", async () => {
    const tx = mockTransaction();
    tx.$queryRaw.mockImplementation((strings: TemplateStringsArray) =>
      Promise.resolve(
        isResponseDelete(strings)
          ? Array.from({ length: SURVEY_PURGE_ROW_BATCH_SIZE + 1 }, () => lateResponses[0])
          : [{ workspaceId, organizationId }]
      )
    );

    await expect(deleteSurvey(surveyId)).rejects.toThrow("late responses");
    expect(tx.survey.delete).not.toHaveBeenCalled();
    expect(enqueueSurveyDeletionCleanups).not.toHaveBeenCalled();
    expect(drainDeletionCleanups).not.toHaveBeenCalled();
  });

  test("bounds the late response cascade even when the survey has no uploads", async () => {
    vi.mocked(getSurvey).mockResolvedValue({ ...surveyWithFileUpload, blocks: [] });
    const tx = mockTransaction();
    tx.response.findFirst.mockResolvedValueOnce({ id: "extra-response" });

    await expect(deleteSurvey(surveyId)).rejects.toThrow("late responses");
    expect(tx.response.findFirst).toHaveBeenCalledWith({
      where: { surveyId },
      orderBy: { createdAt: "asc" },
      skip: SURVEY_PURGE_ROW_BATCH_SIZE,
      select: { id: true },
    });
    expect(tx.survey.delete).not.toHaveBeenCalled();

    await deleteSurvey(surveyId);
    expect(tx.survey.delete).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw.mock.calls.some(([strings]) => isResponseDelete(strings))).toBe(false);
  });

  test("deletes a private segment for app surveys", async () => {
    const tx = mockTransaction({ deleted: mockDeletedSurveyAppPrivateSegment });

    await expect(deleteSurvey(surveyId)).resolves.toEqual(mockDeletedSurveyAppPrivateSegment);
    // One guarded DELETE on the transaction: kept while another segment nests it (ENG-7269).
    expect(tx.$executeRaw).toHaveBeenCalledOnce();
    expect(tx.$executeRaw.mock.calls[0].slice(1)).toEqual(expect.arrayContaining([segmentId, workspaceId]));
    expect(tx.segment.delete).not.toHaveBeenCalled();
  });

  test("reports the survey as deleted when the drain after commit fails", async () => {
    mockTransaction();
    vi.mocked(drainDeletionCleanups).mockRejectedValue(new Error("db blip"));

    // The row is already committed as deleted and its cleanup is queued for the drain job, so a failure
    // here must not turn into an error the caller would retry against a survey that no longer exists.
    await expect(deleteSurvey(surveyId)).resolves.toEqual(mockDeletedSurveyLink);
    expect(logger.error).toHaveBeenCalled();
  });

  test("maps a survey that no longer exists to ResourceNotFoundError and queues nothing", async () => {
    const tx = mockTransaction({ locked: false });

    await expect(deleteSurvey(surveyId)).rejects.toThrow(ResourceNotFoundError);
    expect(enqueueSurveyDeletionCleanups).not.toHaveBeenCalled();
    expect(tx.survey.delete).not.toHaveBeenCalled();
    expect(drainDeletionCleanups).not.toHaveBeenCalled();
  });

  test("maps Prisma P2025 to ResourceNotFoundError", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Record not found", { code: "P2025", clientVersion: "4.0.0" })
    );

    await expect(deleteSurvey(surveyId)).rejects.toThrow(ResourceNotFoundError);
    expect(logger.warn).toHaveBeenCalledWith({ surveyId }, "Survey not found during delete");
  });

  test("maps other Prisma errors to DatabaseError and drains nothing", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("Constraint failed", {
      code: "P2003",
      clientVersion: "4.0.0",
    });
    vi.mocked(prisma.$transaction).mockRejectedValue(prismaError);

    await expect(deleteSurvey(surveyId)).rejects.toThrow(DatabaseError);
    expect(logger.error).toHaveBeenCalledWith(
      { err: { errName: prismaError.name, errStack: expect.any(String) }, surveyId },
      "Error deleting survey"
    );
    expect(drainDeletionCleanups).not.toHaveBeenCalled();
  });

  test("rethrows a generic error", async () => {
    const genericError = new Error("Something went wrong");
    vi.mocked(prisma.$transaction).mockRejectedValue(genericError);

    await expect(deleteSurvey(surveyId)).rejects.toThrow(genericError);
  });

  test("throws the validation error for an invalid surveyId", async () => {
    const validationError = new Error("Validation failed");
    vi.mocked(validateInputs).mockImplementationOnce(() => {
      throw validationError;
    });

    await expect(deleteSurvey("invalid-id")).rejects.toThrow(validationError);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
