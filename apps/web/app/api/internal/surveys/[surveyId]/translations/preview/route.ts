import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { surveyImportConcurrency } from "@/modules/survey/import/core/concurrency";
import {
  SURVEY_IMPORT_MAX_BODY_BYTES,
  SURVEY_IMPORT_RETRY_AFTER_SECONDS,
} from "@/modules/survey/import/limits";
import { previewTranslationsOperation } from "./lib/operations";
import { ZTranslationsPreviewForm, ZTranslationsPreviewParams } from "./lib/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export const POST = withV3ApiWrapper({
  auth: "session",
  bodyLimitBytes: SURVEY_IMPORT_MAX_BODY_BYTES,
  // The import's pool, not a second one: this preview reads its workbook with the same reader and spends
  // the same memory, and the limits were measured for one pool of three.
  concurrency: { limiter: surveyImportConcurrency, retryAfterSeconds: SURVEY_IMPORT_RETRY_AFTER_SECONDS },
  schemas: {
    params: ZTranslationsPreviewParams,
    formData: ZTranslationsPreviewForm,
  },
  handler: async ({ req, authentication, parsedInput, requestId, instance }) =>
    previewTranslationsOperation({
      req,
      surveyId: parsedInput.params.surveyId,
      file: parsedInput.formData.file,
      authentication,
      requestId,
      instance,
    }),
});
