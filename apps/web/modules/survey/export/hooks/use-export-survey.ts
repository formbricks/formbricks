"use client";

import { useFileDownload } from "@/modules/api/hooks/use-file-download";
import { fetchSurveyExport } from "../lib/api-client";
import type { TSurveyExportFormat } from "../lib/formats";

/** Download a survey's export in one of its formats. */
export const useExportSurvey = () =>
  useFileDownload((input: { surveyId: string; format: TSurveyExportFormat }, signal) =>
    fetchSurveyExport({ ...input, signal })
  );
