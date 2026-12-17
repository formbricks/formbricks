import { isPhotoFileName } from "@formbricks/types/photo-optimization";
import type { TSurveyFileUploadElement } from "@formbricks/types/surveys/elements";
import { isFileTypeAllowed } from "@/lib/utils";
import { PHOTO_LIMITS } from "./limits";

type UploadSettings = Pick<
  TSurveyFileUploadElement,
  "optimizePhotos" | "maxSizeInMB" | "allowedFileExtensions"
>;
export const shouldOptimizePhoto = (element: Pick<UploadSettings, "optimizePhotos">, name: string): boolean =>
  element.optimizePhotos === true && isPhotoFileName(name);

export const isOverQuestionSize = (file: Pick<File, "size">, maxSizeInMB?: number): boolean =>
  Boolean(maxSizeInMB && file.size > maxSizeInMB * 1024 * 1024);

/** Source filters apply before processing; a photo's question-size cap applies only to its output. */
export const validateSourceSelection = (
  file: File,
  element: UploadSettings
): "extension" | "size" | "photo" | undefined => {
  if (!isFileTypeAllowed(file.name, element.allowedFileExtensions)) return "extension";
  if (shouldOptimizePhoto(element, file.name))
    return file.size > PHOTO_LIMITS.sourceBytes ? "photo" : undefined;
  return isOverQuestionSize(file, element.maxSizeInMB) ? "size" : undefined;
};
