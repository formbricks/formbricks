import type { TSurveyFileUploadElement } from "@formbricks/types/surveys/elements";
import { isFileTypeAllowed } from "@/lib/utils";

export interface TFileUploadSelection {
  filesToUpload: File[];
  /** None of the picked files has a type the question takes. */
  noValidType: boolean;
  /** Names of the files over the question's max file size. */
  sizeRejectedFiles: string[];
  /** Names of the files whose upload name is already in the answer or taken earlier in the selection. */
  duplicateFiles: string[];
}

/**
 * The checks between a respondent picking files and their upload: file type, then photo optimization
 * when the question has it on, then the max file size. The size check comes last so it applies to the
 * file that actually uploads: a 12 MB photo that shrinks to 1.5 MB passes a 5 MB limit.
 *
 * `existingFileNames` are the names already in the answer. Optimizing renames a HEIC or WebP to `.jpg`,
 * so the duplicate check runs on the name each file uploads under: `IMG_1.heic` that becomes
 * `IMG_1.jpg` is left out next to an `IMG_1.jpg` already uploaded.
 */
export const prepareFilesForUpload = async (
  files: readonly File[],
  element: Pick<TSurveyFileUploadElement, "allowedFileExtensions" | "maxSizeInMB" | "optimizePhotos">,
  optimize: (files: File[]) => Promise<File[]>,
  existingFileNames: readonly string[] = []
): Promise<TFileUploadSelection> => {
  const validFiles = files.filter((file) => isFileTypeAllowed(file.name, element.allowedFileExtensions));
  if (validFiles.length === 0) {
    return { filesToUpload: [], noValidType: true, sizeRejectedFiles: [], duplicateFiles: [] };
  }

  const candidates = element.optimizePhotos ? await optimize(validFiles) : validFiles;
  const { maxSizeInMB } = element;
  const fits = (file: File): boolean => !maxSizeInMB || file.size / (1024 * 1024) <= maxSizeInMB;
  // Names taken so far, this selection's included: optimizing can turn photo.webp into a second
  // photo.jpg. Only a file that fits takes its name, so an oversized one can't block one that uploads.
  const taken = new Set(existingFileNames.map((name) => name.toLowerCase()));
  const filesToUpload: File[] = [];
  const sizeRejectedFiles: string[] = [];
  const duplicateFiles: string[] = [];
  for (const file of candidates) {
    const name = file.name.toLowerCase();
    if (taken.has(name)) {
      duplicateFiles.push(file.name);
    } else if (fits(file)) {
      taken.add(name);
      filesToUpload.push(file);
    } else {
      sizeRejectedFiles.push(file.name);
    }
  }

  return { filesToUpload, noValidType: false, sizeRejectedFiles, duplicateFiles };
};
