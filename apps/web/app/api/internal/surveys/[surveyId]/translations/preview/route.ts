import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ConcurrencyLimiter } from "@/app/lib/api/concurrency-limiter";
import {
  SURVEY_IMPORT_MAX_BODY_BYTES,
  SURVEY_IMPORT_MAX_IN_FLIGHT,
  SURVEY_IMPORT_MAX_IN_FLIGHT_PER_USER,
  SURVEY_IMPORT_RETRY_AFTER_SECONDS,
} from "@/modules/survey/import/limits";
import { previewTranslationsOperation } from "./lib/operations";
import { ZTranslationsPreviewForm, ZTranslationsPreviewParams } from "./lib/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

/** One per server process, as every upload route: the read thread is shared with the survey import. */
const translationsConcurrency = new ConcurrencyLimiter(SURVEY_IMPORT_MAX_IN_FLIGHT, {
  maxPerKey: SURVEY_IMPORT_MAX_IN_FLIGHT_PER_USER,
});

export const POST = withV3ApiWrapper({
  auth: "session",
  bodyLimitBytes: SURVEY_IMPORT_MAX_BODY_BYTES,
  concurrency: { limiter: translationsConcurrency, retryAfterSeconds: SURVEY_IMPORT_RETRY_AFTER_SECONDS },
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
