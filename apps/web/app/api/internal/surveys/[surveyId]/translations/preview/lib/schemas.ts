import { z } from "zod";
import { ZId } from "@formbricks/types/common";
import { toDisplayFileName } from "@/lib/utils/display-file-name";

const FILE_NAME_MAX_CHARS = 255;
const FILE_NAME_MAX_RAW_CHARS = FILE_NAME_MAX_CHARS * 4;

/** `POST /api/internal/surveys/{surveyId}/translations/preview`: one `.xlsx` file, nothing else. */
export const ZTranslationsPreviewParams = z.object({ surveyId: ZId });

export const ZTranslationsPreviewForm = z.strictObject({
  file: z.instanceof(File, { message: "Expected exactly one file" }).refine(
    (file) => {
      if (file.name.length > FILE_NAME_MAX_RAW_CHARS) return false;
      const name = toDisplayFileName(file.name);
      return name.length > 0 && name.length <= FILE_NAME_MAX_CHARS;
    },
    { message: `The file name must be 1 to ${FILE_NAME_MAX_CHARS} characters` }
  ),
});

export type TTranslationsPreviewForm = z.infer<typeof ZTranslationsPreviewForm>;
