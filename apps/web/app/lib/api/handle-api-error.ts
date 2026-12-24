import { ResourceNotFoundError, isExpectedError } from "@formbricks/types/errors";
import { responses } from "@/app/lib/api/response";

/**
 * Fixed, client-facing message returned for any unexpected or server-side (5xx) error.
 * Intentionally generic so we never leak internal details (e.g. a `DatabaseError` wrapping a raw
 * Prisma message with schema/column/constraint info). Matches the string used by the v2 routes.
 */
export const GENERIC_API_ERROR_MESSAGE = "Something went wrong. Please try again.";

/** The `{ response, error? }` result shape v1 route handlers return to `withV1ApiWrapper`. */
export interface ApiErrorResult {
  response: Response;
  /** The real caught error, threaded back so the wrapper's `reportApiError` logs/reports it (5xx path). */
  error?: unknown;
}

// Like isExpectedError, support errors from another module instance where instanceof can fail.
export const rateLimitErrorResponse = (error: unknown, message: string, cors: boolean): Response => {
  const retryAfter =
    error instanceof Error && "retryAfter" in error && typeof error.retryAfter === "number"
      ? error.retryAfter
      : undefined;
  return responses.tooManyRequestsResponse(message, cors, undefined, retryAfter);
};

interface HandleApiErrorOptions {
  /** Pass `true` for public/client routes so the error response carries CORS headers. */
  cors?: boolean;
}

/**
 * Shared error boundary for v1 API handlers. Maps a caught error to the
 * `{ response, error? }` result shape expected by `withV1ApiWrapper`.
 *
 * - Expected business errors with a **4xx** status surface their (domain-authored, safe) message
 *   at the correct status.
 * - Everything else — `DatabaseError`, `QueryExecutionError`, `UnknownError`, any other 5xx, or a
 *   non-domain `Error` — returns the fixed {@link GENERIC_API_ERROR_MESSAGE} and threads the real
 *   `error` back so the wrapper's `reportApiError` logs it (and reports it to Sentry on 5xx). This
 *   guarantees no raw `error.message` is ever echoed on the unexpected/5xx path.
 *
 * A `TooManyRequestsError` (429) is mapped defensively: it is normally handled by the wrapper's
 * rate limiter before a handler runs, but mapping it keeps this shared boundary from turning a
 * stray 429 into a mis-statused, falsely Sentry-reported 500. `RequestBodyTooLargeError` (413) has
 * no `statusCode` and is always caught at the `parseJsonBodyWithLimit` boundary, so it isn't mapped.
 *
 * @param error - The caught error (unknown).
 * @param options.cors - Whether the response should include CORS headers (public/client routes).
 */
export const handleApiError = (
  error: unknown,
  { cors = false }: HandleApiErrorOptions = {}
): ApiErrorResult => {
  if (error instanceof Error && isExpectedError(error)) {
    // ResourceNotFoundError is the only expected 404 and needs its resource fields, so handle it
    // explicitly before the status switch.
    if (error instanceof ResourceNotFoundError) {
      return { response: responses.notFoundResponse(error.resourceType, error.resourceId, cors) };
    }
    // `isExpectedError` also matches business errors that are technically 5xx (e.g.
    // QueryExecutionError), so gate on the status: only 4xx messages are safe to surface.
    const statusCode = (error as { statusCode?: number }).statusCode ?? 500;
    if (statusCode < 500) {
      switch (statusCode) {
        case 400:
          return { response: responses.badRequestResponse(error.message, undefined, cors) };
        case 401:
          return { response: responses.notAuthenticatedResponse(cors) };
        case 403:
          return { response: responses.forbiddenResponse(error.message, cors) };
        case 409:
          return { response: responses.conflictResponse(error.message, undefined, cors) };
        case 429:
          return { response: rateLimitErrorResponse(error, error.message, cors) };
      }
    }
  }

  // Unexpected / 5xx: generic message to the client, real error threaded back for server-side
  // reporting via the wrapper's reportApiError.
  return {
    response: responses.internalServerErrorResponse(GENERIC_API_ERROR_MESSAGE, cors),
    error,
  };
};
