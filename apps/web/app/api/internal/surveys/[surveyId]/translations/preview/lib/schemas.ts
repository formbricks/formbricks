import { z } from "zod";
import { ZId } from "@formbricks/types/common";
import { ZSurveyUploadFile } from "@/modules/survey/import/core/upload-file-schema";

/** `POST /api/internal/surveys/{surveyId}/translations/preview`: one `.xlsx` file, nothing else. */
export const ZTranslationsPreviewParams = z.strictObject({ surveyId: ZId });

export const ZTranslationsPreviewForm = z.strictObject({ file: ZSurveyUploadFile });

export type TTranslationsPreviewForm = z.infer<typeof ZTranslationsPreviewForm>;
