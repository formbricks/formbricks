import { z } from "zod";
import { toDisplayFileName } from "@/lib/utils/display-file-name";

/** The longest file name an upload shows; past it the upload is refused rather than cut. */
const FILE_NAME_MAX_CHARS = 255;
/** The longest name it cleans: room for marks the cleaning drops, without cleaning a name of any size. */
const FILE_NAME_MAX_RAW_CHARS = FILE_NAME_MAX_CHARS * 4;

/**
 * One uploaded file part, as the survey import and the translations preview accept it. The name is
 * display text only, cleaned of control characters and bidirectional marks (`toDisplayFileName`); a name
 * with nothing readable left once cleaned is refused like an empty one.
 */
export const ZSurveyUploadFile = z.instanceof(File, { message: "Expected exactly one file" }).refine(
  (file) => {
    if (file.name.length > FILE_NAME_MAX_RAW_CHARS) return false;
    const name = toDisplayFileName(file.name);
    return name.length > 0 && name.length <= FILE_NAME_MAX_CHARS;
  },
  { message: `The file name must be 1 to ${FILE_NAME_MAX_CHARS} characters` }
);
