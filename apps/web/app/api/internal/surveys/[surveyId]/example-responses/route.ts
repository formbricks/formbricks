import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ConcurrencyLimiter } from "@/app/lib/api/concurrency-limiter";
import {
  EXAMPLE_RESPONSES_MAX_IN_FLIGHT,
  EXAMPLE_RESPONSES_MAX_IN_FLIGHT_PER_USER,
  EXAMPLE_RESPONSES_RETRY_AFTER_SECONDS,
} from "./lib/constants";
import { generateExampleResponsesOperation } from "./lib/operations";
import { ZSurveyExampleResponsesParams } from "./schemas";

/** One per server process; the per-user share keeps one user from taking every slot. */
const generationConcurrency = new ConcurrencyLimiter(EXAMPLE_RESPONSES_MAX_IN_FLIGHT, {
  maxPerKey: EXAMPLE_RESPONSES_MAX_IN_FLIGHT_PER_USER,
});

/**
 * `POST /api/internal/surveys/{surveyId}/example-responses`: write AI-generated example responses into a
 * survey that has none. Audited as an update of the survey. Can run for minutes: the client sets no timeout.
 */
export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZSurveyExampleResponsesParams },
  action: "updated",
  targetType: "survey",
  concurrency: { limiter: generationConcurrency, retryAfterSeconds: EXAMPLE_RESPONSES_RETRY_AFTER_SECONDS },
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    generateExampleResponsesOperation({
      authentication,
      surveyId: parsedInput.params.surveyId,
      requestId,
      instance,
      auditLog,
    }),
});
