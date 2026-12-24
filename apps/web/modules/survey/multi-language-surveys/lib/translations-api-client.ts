import { sendApiRequest } from "@/modules/api/lib/internal-api-client";
import { SURVEY_IMPORT_DEADLINE_MS, SURVEY_IMPORT_READ_TIME_MS } from "@/modules/survey/import/limits";
import type { TTranslationsPreviewRead } from "@/modules/survey/translations-excel/types";

/**
 * The preview route bounds its own work: the upload's worker read (`SURVEY_IMPORT_READ_TIME_MS`), then
 * the sanitization deadline (`SURVEY_IMPORT_DEADLINE_MS`), and neither starts until the body has
 * arrived. The client budget is both plus room for the transfer and the response, so a within-limits
 * file on a slow link is not aborted while the server is still inside its budget.
 */
const UPLOAD_TIMEOUT_MS = SURVEY_IMPORT_READ_TIME_MS + SURVEY_IMPORT_DEADLINE_MS + 60_000;

/**
 * The translations preview call (ENG-4009), through the shared client so the timeout, cancellation, the
 * `{ data }` envelope and the problem response are handled like every other write's. The file is a
 * `FormData` body; the client sends it multipart and leaves `Content-Type` to the browser.
 */
export const uploadTranslationsFile = async ({
  surveyId,
  file,
  signal,
}: {
  surveyId: string;
  file: File;
  signal?: AbortSignal;
}): Promise<TTranslationsPreviewRead> => {
  const body = new FormData();
  body.append("file", file);

  return sendApiRequest<TTranslationsPreviewRead>(
    `/api/internal/surveys/${encodeURIComponent(surveyId)}/translations/preview`,
    { method: "POST", isRead: true, body, timeoutMs: UPLOAD_TIMEOUT_MS, signal }
  );
};
