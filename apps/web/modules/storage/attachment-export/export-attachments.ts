import "server-only";
import { Readable } from "node:stream";
import { logger } from "@formbricks/logger";
import { StorageErrorCode } from "@formbricks/storage";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { buildAttachmentContentDisposition } from "@/lib/utils/content-disposition";
import { loggableError } from "@/lib/utils/loggable-error";
import { type TZipWriter, ZipArchiveClosedError, createZipWriter } from "@/lib/utils/zip-writer";
import { type TAttachmentEntry } from "@/modules/storage/lib/collect-response-attachments";
import { getFileStreamForDownload } from "@/modules/storage/service";
import { MAX_ATTACHMENT_BYTES } from "./constants";
import { buildAttachmentManifestCsv } from "./manifest";

/**
 * Writes a survey's response attachments into a ZIP (ENG-1256, ENG-6862).
 *
 * Two consumers share {@link writeAttachmentArchive}:
 *
 * - The background job (`process-attachment-export-job.ts`) pipes the archive into a multipart upload,
 *   and the browser downloads the finished object through a presigned URL. Storage serves `Range`, so a
 *   dropped connection resumes instead of starting over, and the download never passes through our load
 *   balancer or pods. This is the default path.
 * - {@link streamAttachmentsAsZip} streams the archive as the HTTP response itself. A dropped connection
 *   loses the whole transfer, and a proxy that caps total response time (GCP's backend timeout does)
 *   cuts it. Kept for one release as the fallback while a rolling upgrade still has pods that cannot run
 *   the job; remove it after.
 */

const TRUNCATION_NOTE_PATH = "_TRUNCATED.txt";
const MANIFEST_PATH = "manifest.csv";

export const buildAttachmentArchiveFileName = (survey: TSurvey, now: Date): string =>
  `${survey.id}-attachments-${now.toISOString().slice(0, 10)}.zip`;

/** `Content-Disposition` for an archive, built like every other download's. */
export const buildAttachmentArchiveContentDisposition = (fileName: string): string =>
  buildAttachmentContentDisposition(fileName);

/** Discards a storage body the archive will not read, so the S3 connection is not left open. */
const discardBody = (body: ReadableStream<Uint8Array>): void => {
  void body.cancel().catch((error: unknown) => {
    logger.warn(
      { err: loggableError(error) },
      "Attachment export: failed to cancel an unused storage stream"
    );
  });
};

/**
 * `missing_in_storage` is reserved for an object storage confirms is gone. Every other failure —
 * credentials, a client error, a rejected name — means the object's fate is unknown, and saying
 * "missing" during an outage would have the manifest assert that intact attachments were lost.
 */
const statusForStorageError = (code: StorageErrorCode): TAttachmentEntry["status"] =>
  code === StorageErrorCode.FileNotFoundError ? "missing_in_storage" : "unavailable_in_storage";

const buildTruncationNote = (fileCount: number): string =>
  `This archive was truncated after ${fileCount} files because the export reached the ${MAX_ATTACHMENT_BYTES} byte limit.\nNarrow the response filter and download again to get the rest.\n`;

export interface AttachmentArchiveSummary {
  /** Attachments written into the archive. */
  appendedFiles: number;
  /** Their combined size, as storage reported it. Not the archive's size: see `bytesWritten()`. */
  attachmentBytes: number;
  /** The byte ceiling stopped the archive early; `_TRUNCATED.txt` and the manifest say so. */
  truncated: boolean;
}

/**
 * Appends every entry, the truncation note and the manifest, then finalizes the archive. Resolves once
 * the last byte is queued; the consumer of the archive stream decides when it is actually delivered.
 */
export const writeAttachmentArchive = async (
  entries: TAttachmentEntry[],
  archive: TZipWriter
): Promise<AttachmentArchiveSummary> => {
  // Mirrors the collector's report, with a row's status overwritten when storage cannot produce the
  // object and each row's size filled in as storage reports it. It stays a full mirror even after a
  // truncation: a row saying a file was dropped is the only thing in the archive that names it, and
  // `_TRUNCATED.txt` carries a count alone.
  const manifestRows: TAttachmentEntry[] = [];
  let totalBytes = 0;
  let appendedFiles = 0;
  let truncatedFrom: number | null = null;

  for (const [index, entry] of entries.entries()) {
    if (entry.status !== "ok" || !entry.storage) {
      manifestRows.push(entry);
      continue;
    }

    const streamResult = await getFileStreamForDownload(
      entry.storage.fileName,
      entry.storage.storageId,
      entry.storage.accessType,
      entry.storage.storageId
    );

    if (!streamResult.ok) {
      // One unreadable object must not sink the whole archive (and once a streamed response has sent
      // its 200 it could not become an error status anyway). Record it in the manifest instead of
      // leaving the file silently absent.
      const status = statusForStorageError(streamResult.error.code);
      logger.warn(
        { zipPath: entry.zipPath, error: streamResult.error },
        "Attachment export: storage could not produce a file"
      );
      manifestRows.push({ ...entry, status });
      continue;
    }

    // Checked before appending, not after: appending first would let one oversized object blow past the
    // limit entirely, and two large ones produce an archive twice the cap.
    if (totalBytes + streamResult.data.contentLength > MAX_ATTACHMENT_BYTES) {
      discardBody(streamResult.data.body);
      truncatedFrom = index;
      break;
    }

    // One at a time: the next storage stream is opened only once this one is in the archive.
    await archive.add(
      entry.zipPath,
      Readable.fromWeb(streamResult.data.body as Parameters<typeof Readable.fromWeb>[0])
    );

    totalBytes += streamResult.data.contentLength;
    appendedFiles++;
    manifestRows.push({ ...entry, bytes: streamResult.data.contentLength });
  }

  if (truncatedFrom !== null) {
    // Everything from the refused entry onwards, so the manifest still lists what is missing. A row the
    // collector already rejected keeps its own reason: it was never a candidate for the byte ceiling, and
    // relabelling it would name the wrong cause.
    for (const dropped of entries.slice(truncatedFrom)) {
      manifestRows.push(
        dropped.status === "ok" ? { ...dropped, status: "skipped_export_truncated" } : dropped
      );
    }
    await archive.add(TRUNCATION_NOTE_PATH, buildTruncationNote(appendedFiles));
  }

  await archive.add(MANIFEST_PATH, buildAttachmentManifestCsv(manifestRows));

  await archive.finish();

  return { appendedFiles, attachmentBytes: totalBytes, truncated: truncatedFrom !== null };
};

/**
 * A ZIP writer configured for attachments. Level 0 stores each file as is: photos and PDFs, what a
 * file-upload element collects, do not compress, so deflating them would burn CPU for nothing. Zip64
 * because the archive can pass 4 GB. Closing or aborting it stops the storage stream being read.
 */
export const createAttachmentArchive = (): TZipWriter => createZipWriter({ level: 0, zip64: true });

export const streamAttachmentsAsZip = ({
  entries,
  survey,
  now,
}: {
  entries: TAttachmentEntry[];
  survey: TSurvey;
  now: Date;
}): Response => {
  const archive = createAttachmentArchive();

  // Not awaited: the Response must be returned before the archive drains, or no bytes ever flow.
  void writeAttachmentArchive(entries, archive).catch((error: unknown) => {
    if (error instanceof ZipArchiveClosedError) {
      // The client cancelled the download: routine, not a server fault.
      logger.info({ surveyId: survey.id }, "Attachment export cancelled by the client");
    } else {
      logger.error({ err: loggableError(error), surveyId: survey.id }, "Attachment export failed mid-stream");
    }
    // The download fails rather than ending as a truncated zip.
    archive.abort(error);
  });

  return new Response(Readable.toWeb(archive.stream) as ReadableStream<Uint8Array>, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": buildAttachmentArchiveContentDisposition(
        buildAttachmentArchiveFileName(survey, now)
      ),
      "Cache-Control": "no-store",
    },
  });
};
