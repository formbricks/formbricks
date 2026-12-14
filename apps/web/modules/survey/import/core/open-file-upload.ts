import { SURVEY_IMPORT_MAX_FILE_BYTES } from "../limits";
import { SurveyImportFileTooLargeError } from "./errors";
import { type TSurveyImportUpload, openSurveyImportUpload } from "./upload-thread";

/**
 * A file upload opened in the import's read thread, under the import's file-size cap. Shared by the
 * survey import and the translations preview so both refuse the same oversized file before reading it.
 */
export const openSurveyFileUpload = async (file: File, signal: AbortSignal): Promise<TSurveyImportUpload> => {
  if (file.size > SURVEY_IMPORT_MAX_FILE_BYTES) {
    throw new SurveyImportFileTooLargeError(
      "file_size",
      `The file must not exceed ${SURVEY_IMPORT_MAX_FILE_BYTES} bytes`
    );
  }
  return openSurveyImportUpload(new Uint8Array(await file.arrayBuffer()), { signal });
};
