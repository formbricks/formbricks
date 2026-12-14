import { z } from "zod";
import { toDisplayFileName } from "@/lib/utils/display-file-name";
import { ZSurveyUploadFile } from "@/modules/survey/import/core/upload-file-schema";

/**
 * The name the report shows for an uploaded file: without control characters or bidirectional marks, so
 * `invoice\u202Egpj.exe` cannot show as `invoiceexe.jpg`, and with its whitespace collapsed.
 */
export const getSurveyImportFileName = (file: File): string => toDisplayFileName(file.name);

/**
 * `POST /api/internal/surveys/import/stream`, a `multipart/form-data` body (ENG-6848): the workspace to
 * import into and exactly one file part. Every file type is sent the same way; the route tells them
 * apart from the bytes, never from the part's `Content-Type` or the file name.
 *
 * The name is display text only — it becomes the report's `source.fileName` — and nothing is stored. A
 * name with nothing readable left once cleaned is refused like an empty one.
 */
export const ZSurveyImportStreamForm = z.strictObject({
  workspaceId: z.cuid2(),
  file: ZSurveyUploadFile,
});

export type TSurveyImportStreamForm = z.infer<typeof ZSurveyImportStreamForm>;
