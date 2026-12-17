import "server-only";
import { prisma } from "@formbricks/database";
import { isPrismaKnownRequestError } from "@formbricks/database/errors";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { enqueueAttachmentExportJob } from "@formbricks/jobs";
import type { TResponseFilterCriteria } from "@formbricks/types/responses";
import {
  ATTACHMENT_EXPORT_ACTIVE_STATUSES,
  type TAttachmentExport,
  type TAttachmentExportErrorCode,
} from "./types";

export { buildAttachmentExportStorageKey, isAttachmentExportFilePath } from "./storage-key";

/**
 * Persistence for background attachment exports (ENG-6862). Every read is scoped by survey, workspace
 * and requester: an export holds respondent files, and only the user who started it may see or fetch it.
 */

const attachmentExportSelect = {
  id: true,
  surveyId: true,
  workspaceId: true,
  status: true,
  filterCriteria: true,
  dispatchCount: true,
  fileCount: true,
  responseCount: true,
  includedFileCount: true,
  totalBytes: true,
  truncated: true,
  storageKey: true,
  errorCode: true,
  createdAt: true,
  finishedAt: true,
  expiresAt: true,
} satisfies Prisma.AttachmentExportSelect;

export type TAttachmentExportRow = Prisma.AttachmentExportGetPayload<{
  select: typeof attachmentExportSelect;
}>;

export const toAttachmentExportDto = (row: TAttachmentExportRow): TAttachmentExport => ({
  id: row.id,
  surveyId: row.surveyId,
  status: row.status,
  filtered: row.filterCriteria !== null,
  fileCount: row.fileCount,
  responseCount: row.responseCount,
  includedFileCount: row.includedFileCount,
  // A BigInt column for archives past 2 GB; JSON has no BigInt, and 5 GB is far inside Number's range.
  totalBytes: row.totalBytes === null ? null : Number(row.totalBytes),
  truncated: row.truncated,
  errorCode: row.errorCode,
  createdAt: row.createdAt.toISOString(),
  finishedAt: row.finishedAt?.toISOString() ?? null,
  expiresAt: row.expiresAt?.toISOString() ?? null,
});

interface TAttachmentExportScope {
  surveyId: string;
  workspaceId: string;
  requestedById: string;
}

export const getActiveAttachmentExport = async ({
  surveyId,
  workspaceId,
  requestedById,
}: TAttachmentExportScope): Promise<TAttachmentExportRow | null> =>
  prisma.attachmentExport.findFirst({
    where: {
      surveyId,
      workspaceId,
      requestedById,
      status: { in: [...ATTACHMENT_EXPORT_ACTIVE_STATUSES] },
    },
    select: attachmentExportSelect,
  });

/**
 * Creates a queued export, or returns the requester's export for this survey that is already queued or
 * running. The migration's partial unique index on (surveyId, requestedById) over active rows is what
 * makes this race-free: a concurrent second insert fails on it instead of starting a second build.
 */
export const createAttachmentExport = async ({
  surveyId,
  workspaceId,
  requestedById,
  filterCriteria,
  timeZone,
  fileCount,
  responseCount,
}: TAttachmentExportScope & {
  filterCriteria: TResponseFilterCriteria | undefined;
  timeZone: string;
  fileCount: number;
  responseCount: number;
}): Promise<{ row: TAttachmentExportRow; created: boolean }> => {
  try {
    const row = await prisma.attachmentExport.create({
      data: {
        surveyId,
        workspaceId,
        requestedById,
        filterCriteria: filterCriteria ?? Prisma.DbNull,
        timeZone,
        fileCount,
        responseCount,
      },
      select: attachmentExportSelect,
    });
    return { row, created: true };
  } catch (error) {
    if (isPrismaKnownRequestError(error, PrismaErrorType.UniqueConstraintViolation)) {
      const active = await getActiveAttachmentExport({ surveyId, workspaceId, requestedById });
      // Gone between the failed insert and this read only if it finished in that instant; the caller's
      // retry then creates a fresh one.
      if (active) return { row: active, created: false };
    }
    throw error;
  }
};

/** Enqueues the build. The job id carries the dispatch count, see `enqueueAttachmentExportJob`. */
export const dispatchAttachmentExport = async (
  row: Pick<TAttachmentExportRow, "id" | "workspaceId" | "dispatchCount">
): Promise<void> => {
  await enqueueAttachmentExportJob(
    { attachmentExportId: row.id, workspaceId: row.workspaceId, dispatchCount: row.dispatchCount },
    { jobId: `${row.id}-${row.dispatchCount}` }
  );
};

/** Fails an export that never got a job, so the requester can start another straight away. */
export const failUndispatchedAttachmentExport = async ({
  id,
  workspaceId,
}: Pick<TAttachmentExportRow, "id" | "workspaceId">): Promise<void> => {
  await prisma.attachmentExport.updateMany({
    where: { id, workspaceId, status: "queued" },
    data: {
      status: "failed",
      errorCode: "enqueue_failed" satisfies TAttachmentExportErrorCode,
      finishedAt: new Date(),
    },
  });
};

export const getAttachmentExport = async ({
  id,
  ...scope
}: TAttachmentExportScope & { id: string }): Promise<TAttachmentExportRow | null> =>
  prisma.attachmentExport.findFirst({
    where: { id, ...scope },
    select: attachmentExportSelect,
  });
