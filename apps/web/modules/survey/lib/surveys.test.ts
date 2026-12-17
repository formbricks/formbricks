import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { DatabaseError, OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getSurvey } from "@/lib/survey/service";
import { validateInputs } from "@/lib/utils/validate";
import { drainDeletionCleanups } from "@/modules/deletion-cleanup/lib/drain";
import { enqueueSurveyDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import {
  SurveyLinkedCreativesError,
  findLinkedCreatives,
  unlinkSurveyCreatives,
} from "@/modules/ee/creatives/lib/linked-creatives";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { SURVEY_PURGE_ROW_BATCH_SIZE } from "@/modules/survey/archive/lib/constants";
import {
  deleteSurveyInvitesInBatches,
  deleteSurveyRowsInBatches,
  markSurveyDeleting,
  markSurveyPurging,
} from "@/modules/survey/archive/lib/purge-survey-data";
import { restartSurveyRetention } from "@/modules/survey/archive/lib/retention-restart";
import { SurveyPurgingError } from "@/modules/survey/archive/lib/survey-purging-error";
import { archiveSurvey, deleteSurvey, restoreSurvey } from "./surveys";

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    survey: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock("@/lib/survey/service", () => ({
  getSurvey: vi.fn(),
}));

vi.mock("@/modules/deletion-cleanup/lib/enqueue", () => ({
  enqueueSurveyDeletionCleanups: vi.fn(),
}));

vi.mock("@/modules/survey/archive/lib/purge-survey-data", () => ({
  markSurveyPurging: vi.fn(),
  markSurveyDeleting: vi.fn(),
  deleteSurveyRowsInBatches: vi.fn(),
  deleteSurveyInvitesInBatches: vi.fn(),
}));

vi.mock("@/modules/deletion-cleanup/lib/drain", () => ({
  drainDeletionCleanups: vi.fn(),
}));

vi.mock("@/modules/survey/archive/lib/retention-restart", () => ({
  restartSurveyRetention: vi.fn(),
}));

vi.mock("@/modules/ee/creatives/lib/linked-creatives", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/creatives/lib/linked-creatives")>()),
  findLinkedCreatives: vi.fn(),
  unlinkSurveyCreatives: vi.fn(),
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
  },
}));
vi.mock("@/modules/email/lib/email-audit-maintenance", () => ({
  requestEmailAuditErasureRequired: vi.fn().mockResolvedValue(undefined),
}));

const surveyId = "clq5n7p1q0000m7z0h5p6g3r2";
const workspaceId = "clq5n7p1q0000m7z0h5p6g3r3";
const segmentId = "clq5n7p1q0000m7z0h5p6g3r4";
const actionClassId1 = "clq5n7p1q0000m7z0h5p6g3r5";
const actionClassId2 = "clq5n7p1q0000m7z0h5p6g3r6";

const mockDeletedSurveyAppPrivateSegment = {
  id: surveyId,
  workspaceId,
  type: "app",
  segment: { id: segmentId, isPrivate: true },
  triggers: [{ actionClass: { id: actionClassId1 } }, { actionClass: { id: actionClassId2 } }],
};

const mockDeletedSurveyLink = {
  id: surveyId,
  workspaceId,
  type: "link",
  segment: null,
  triggers: [],
};

describe("deleteSurvey", () => {
  const fileUploadElementId = "clq5n7p1q0000m7z0h5p6g3r7";
  const organizationId = "clq5n7p1q0000m7z0h5p6g3ra";
  const cutoff = new Date("2026-07-01T00:00:00.000Z");

  // getSurvey is typed TSurvey, but the scan reads only these fields, so the fixtures stop there.
  const surveyWithFileUpload = {
    workspaceId,
    questions: [],
    blocks: [
      {
        id: "clq5n7p1q0000m7z0h5p6g3r8",
        name: "Block 1",
        elements: [
          {
            id: fileUploadElementId,
            type: TSurveyElementTypeEnum.FileUpload,
            headline: { default: "Upload a file" },
            required: false,
            allowMultipleFiles: true,
          },
        ],
      },
    ],
  } as unknown as TSurvey;

  // A current upload, keyed under this survey's folder, and a pre-#8044 upload with a flat key.
  const fileUrl = (name: string) =>
    `/storage/${workspaceId}/private/surveys/${surveyId}/elements/${fileUploadElementId}/${name}`;
  const flatFileUrl = (name: string) => `/storage/${workspaceId}/private/${name}`;
  const otherSurveyFileUrl = (name: string) =>
    `/storage/${workspaceId}/private/surveys/clq5n7p1q0000m7z0h5p6g3r9/elements/${fileUploadElementId}/${name}`;

  /** The responses that landed after the batches, which the transaction deletes, returning their `data`. */
  const lateResponses = [
    {
      data: { [fileUploadElementId]: [fileUrl("a.png"), flatFileUrl("b.pdf"), otherSurveyFileUrl("c.png")] },
    },
    { data: { other: "not a file" } },
  ];
  const isResponseDelete = (strings: TemplateStringsArray) =>
    strings.join("?").includes(`DELETE FROM "Response"`);

  /**
   * A transaction whose lock finds the survey (or not), whose purge re-check finds the mark (`marked`),
   * and whose response delete returns `lateResponses`.
   */
  const mockTransaction = ({
    deleted = mockDeletedSurveyLink,
    locked = true,
    marked = true,
  }: { deleted?: object; locked?: boolean; marked?: boolean } = {}) => {
    const tx = {
      $queryRaw: vi.fn((strings: TemplateStringsArray) => {
        const lockedRows = locked ? [{ workspaceId, organizationId }] : [];
        return Promise.resolve(isResponseDelete(strings) ? lateResponses : lockedRows);
      }),
      survey: {
        findFirst: vi.fn().mockResolvedValue(marked ? { id: surveyId } : null),
        delete: vi.fn().mockResolvedValue(deleted),
      },
      response: { findFirst: vi.fn().mockResolvedValue(null) },
      segment: { delete: vi.fn() },
      $executeRaw: vi.fn().mockResolvedValue(1),
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never));
    return tx;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requestEmailAuditErasureRequired).mockResolvedValue(undefined);
    vi.mocked(getSurvey).mockResolvedValue(surveyWithFileUpload);
    vi.mocked(enqueueSurveyDeletionCleanups).mockResolvedValue({ drainNowIds: ["cleanup-1"] });
    vi.mocked(drainDeletionCleanups).mockResolvedValue({ done: 1, again: 0, failed: 0 });
    vi.mocked(findLinkedCreatives).mockResolvedValue([]);
    vi.mocked(unlinkSurveyCreatives).mockResolvedValue([]);
    vi.mocked(markSurveyPurging).mockResolvedValue(undefined);
    vi.mocked(markSurveyDeleting).mockResolvedValue(undefined);
    vi.mocked(deleteSurveyRowsInBatches).mockResolvedValue({ responses: 0, displays: 0 });
    vi.mocked(deleteSurveyInvitesInBatches).mockResolvedValue(0);
  });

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
    expect(logger.error).toHaveBeenCalledWith({ error: prismaError, surveyId }, "Error deleting survey");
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

  describe("creatives that open the survey", () => {
    const linked = [
      { id: "clcr1234567890123456789012", name: "Feedback tab" },
      { id: "clcr1234567890123456789013", name: "Promo banner" },
    ];

    test("refuses while linked creatives open it, before anything is deleted", async () => {
      vi.mocked(markSurveyDeleting).mockRejectedValue(new SurveyLinkedCreativesError("delete", linked));

      const refusal = await deleteSurvey(surveyId).catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(SurveyLinkedCreativesError);
      expect(refusal).toMatchObject({ statusCode: 409, blockedChange: "delete", creatives: linked });
      expect(deleteSurveyRowsInBatches).not.toHaveBeenCalled();
      expect(deleteSurveyInvitesInBatches).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    test("the mark's guard refuses on the client it is given while linked creatives open the survey", async () => {
      mockTransaction();
      await deleteSurvey(surveyId);
      const refuse = vi.mocked(markSurveyDeleting).mock.calls[0][1];
      const client = { creative: {} } as never;

      vi.mocked(findLinkedCreatives).mockResolvedValue(linked);
      await expect(refuse(client, { surveyId, workspaceId })).rejects.toMatchObject({
        statusCode: 409,
        blockedChange: "delete",
        creatives: linked,
      });
      expect(findLinkedCreatives).toHaveBeenCalledWith(client, { surveyId, workspaceId });

      vi.mocked(findLinkedCreatives).mockResolvedValue([]);
      await expect(refuse(client, { surveyId, workspaceId })).resolves.toBeUndefined();
    });

    test("unlinks the creatives still pointing at it before the delete and hands them over once it commits", async () => {
      const callOrder: string[] = [];
      const tx = mockTransaction();
      vi.mocked(unlinkSurveyCreatives).mockImplementation(() => {
        callOrder.push("unlink");
        return Promise.resolve([linked[0]]);
      });
      tx.survey.delete.mockImplementation(() => {
        callOrder.push("delete");
        return Promise.resolve(mockDeletedSurveyLink);
      });
      const onCreativesUnlinked = vi.fn(() => {
        callOrder.push("unlinked");
        return Promise.resolve();
      });

      await deleteSurvey(surveyId, { onCreativesUnlinked });

      // Only archived ones can be left: the mark refused linked creatives, and nothing links a marked survey.
      expect(unlinkSurveyCreatives).toHaveBeenCalledWith(tx, { surveyId, workspaceId, include: "all" });
      expect(onCreativesUnlinked).toHaveBeenCalledWith([linked[0]], { organizationId });
      expect(callOrder).toEqual(["unlink", "delete", "unlinked"]);
    });

    test("tells nobody when it unlinked nothing, and a failing report doesn't undo the delete", async () => {
      mockTransaction();
      const onCreativesUnlinked = vi.fn();

      await deleteSurvey(surveyId, { onCreativesUnlinked });
      expect(onCreativesUnlinked).not.toHaveBeenCalled();

      vi.mocked(unlinkSurveyCreatives).mockResolvedValue([linked[0]]);
      onCreativesUnlinked.mockRejectedValue(new Error("audit down"));
      await expect(deleteSurvey(surveyId, { onCreativesUnlinked })).resolves.toEqual(mockDeletedSurveyLink);
      expect(logger.error).toHaveBeenCalled();
    });

    test("the archive purge unlinks every creative instead of refusing", async () => {
      const tx = mockTransaction();
      vi.mocked(findLinkedCreatives).mockResolvedValue(linked);
      vi.mocked(unlinkSurveyCreatives).mockResolvedValue(linked);
      const onCreativesUnlinked = vi.fn();

      await deleteSurvey(surveyId, { purgeCutoff: cutoff, onCreativesUnlinked });

      expect(unlinkSurveyCreatives).toHaveBeenCalledWith(tx, { surveyId, workspaceId, include: "all" });
      expect(findLinkedCreatives).not.toHaveBeenCalled();
      expect(tx.survey.delete).toHaveBeenCalled();
      expect(onCreativesUnlinked).toHaveBeenCalledWith(linked, { organizationId });
    });
  });

  describe("the archive purge", () => {
    test("marks the survey, deletes its rows in batches, then deletes it guarded on the mark", async () => {
      const callOrder: string[] = [];
      vi.mocked(markSurveyPurging).mockImplementation(() => {
        callOrder.push("mark");
        return Promise.resolve();
      });
      vi.mocked(deleteSurveyRowsInBatches).mockImplementation(() => {
        callOrder.push("batches");
        return Promise.resolve({ responses: 0, displays: 0 });
      });
      vi.mocked(deleteSurveyInvitesInBatches).mockImplementation(() => {
        callOrder.push("invites");
        return Promise.resolve(0);
      });
      const tx = mockTransaction();
      tx.survey.delete.mockImplementation(() => {
        callOrder.push("delete");
        return Promise.resolve(mockDeletedSurveyLink);
      });

      await expect(deleteSurvey(surveyId, { purgeCutoff: cutoff })).resolves.toEqual(mockDeletedSurveyLink);

      expect(markSurveyPurging).toHaveBeenCalledWith(surveyId, cutoff);
      expect(markSurveyDeleting).not.toHaveBeenCalled();
      expect(deleteSurveyRowsInBatches).toHaveBeenCalledWith(surveyId);
      expect(callOrder).toEqual(["mark", "batches", "invites", "delete"]);
      expect(tx.survey.findFirst).toHaveBeenCalledWith({
        where: { id: surveyId, purgingAt: { not: null } },
        select: { id: true },
      });
    });

    test("skips a survey it can't mark, deleting nothing", async () => {
      vi.mocked(markSurveyPurging).mockRejectedValue(new ResourceNotFoundError("Survey", surveyId));

      await expect(deleteSurvey(surveyId, { purgeCutoff: cutoff })).rejects.toThrow(ResourceNotFoundError);
      expect(deleteSurveyRowsInBatches).not.toHaveBeenCalled();
      expect(deleteSurveyInvitesInBatches).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    test("leaves a survey whose mark is gone under the lock, queueing nothing", async () => {
      const tx = mockTransaction({ marked: false });

      await expect(deleteSurvey(surveyId, { purgeCutoff: cutoff })).rejects.toThrow(ResourceNotFoundError);
      expect(enqueueSurveyDeletionCleanups).not.toHaveBeenCalled();
      expect(tx.survey.delete).not.toHaveBeenCalled();
      expect(drainDeletionCleanups).not.toHaveBeenCalled();
    });

    test("a manual delete of a survey that doesn't exist deletes nothing", async () => {
      vi.mocked(markSurveyDeleting).mockRejectedValue(new ResourceNotFoundError("Survey", surveyId));

      await expect(deleteSurvey(surveyId)).rejects.toThrow(ResourceNotFoundError);
      expect(deleteSurveyRowsInBatches).not.toHaveBeenCalled();
      expect(deleteSurveyInvitesInBatches).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });
});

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

  test("should map a non-P2025 PrismaClientKnownRequestError during restore to DatabaseError", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("Constraint failed", {
      code: "P2003",
      clientVersion: "4.0.0",
    });
    vi.mocked(prisma.$transaction).mockRejectedValue(prismaError);

    await expect(restoreSurvey(surveyId)).rejects.toThrow(DatabaseError);
    expect(logger.error).toHaveBeenCalledWith({ error: prismaError, surveyId }, "Error restoring survey");
  });
});
