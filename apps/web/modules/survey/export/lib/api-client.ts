import { type TApiFile, fetchApiFile } from "@/modules/api/lib/api-file";
import { SURVEY_EXPORT_FILE_EXTENSIONS, type TSurveyExportFormat } from "./formats";

/** A survey's export, as a file to save. */
export const fetchSurveyExport = ({
  surveyId,
  format,
  signal,
}: {
  surveyId: string;
  format: TSurveyExportFormat;
  signal?: AbortSignal;
}): Promise<TApiFile> =>
  fetchApiFile(
    `/api/internal/surveys/${encodeURIComponent(surveyId)}/export?${new URLSearchParams({ format })}`,
    { fallbackFileName: `survey${SURVEY_EXPORT_FILE_EXTENSIONS[format]}`, signal }
  );
