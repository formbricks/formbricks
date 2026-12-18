import type { TSurveyFileUploadElement } from "@formbricks/types/surveys/elements";
import { isFileTypeAllowed } from "@/lib/utils";

export interface TFileUploadSelection {
  filesToUpload: File[];
  /** None of the picked files has a type the question takes. */
  noValidType: boolean;
  /** Names of the files over the question's max file size. */
  sizeRejectedFiles: string[];
}

/**
 * The checks between a respondent picking files and their upload: file type, then photo optimization
 * when the question has it on, then the max file size. The size check comes last so it applies to the
 * file that actually uploads: a 12 MB photo that shrinks to 1.5 MB passes a 5 MB limit.
 */
export const prepareFilesForUpload = async (
  files: readonly File[],
  element: Pick<TSurveyFileUploadElement, "allowedFileExtensions" | "maxSizeInMB" | "optimizePhotos">,
  optimize: (files: File[]) => Promise<File[]>
): Promise<TFileUploadSelection> => {
  const validFiles = files.filter((file) => isFileTypeAllowed(file.name, element.allowedFileExtensions));
  if (validFiles.length === 0) return { filesToUpload: [], noValidType: true, sizeRejectedFiles: [] };

  const candidates = element.optimizePhotos ? await optimize(validFiles) : validFiles;
  const { maxSizeInMB } = element;
  const fits = (file: File): boolean => !maxSizeInMB || file.size / (1024 * 1024) <= maxSizeInMB;

  return {
    filesToUpload: candidates.filter(fits),
    noValidType: false,
    sizeRejectedFiles: candidates.filter((file) => !fits(file)).map((file) => file.name),
  };
};
