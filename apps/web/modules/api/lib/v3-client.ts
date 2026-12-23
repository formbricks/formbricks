import { holdPageWhile } from "@/lib/page-navigation";

export type TV3InvalidParam = {
  name: string;
  reason: string;
  /** What kind of problem, from v3's `InvalidParam.code`, when the operation sets one. */
  code?: string;
  /** The thing the problem is about, e.g. the import limit a file is past. */
  identifier?: string;
};

type TV3ProblemBody = {
  status?: number;
  detail?: string;
  code?: string;
  requestId?: string;
  invalid_params?: TV3InvalidParam[];
  details?: unknown;
};

export class V3ApiError extends Error {
  status: number;
  code?: string;
  requestId?: string;
  invalid_params?: TV3InvalidParam[];
  /** The problem's `details`, unparsed: their shape depends on `code`, so the caller reads them. */
  details?: unknown;
  /** Seconds to wait before asking again, from a 429's `Retry-After`. */
  retryAfter?: number;

  constructor({
    status,
    detail,
    code,
    requestId,
    invalid_params,
    details,
    cause,
    retryAfter,
  }: {
    status: number;
    detail: string;
    code?: string;
    requestId?: string;
    invalid_params?: TV3InvalidParam[];
    details?: unknown;
    cause?: unknown;
    retryAfter?: number;
  }) {
    super(detail, { cause });
    this.name = "V3ApiError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.invalid_params = invalid_params;
    this.details = details;
    this.retryAfter = retryAfter;
  }

  get detail(): string {
    return this.message;
  }
}

/** A 429 asking for a wait this short is a busy moment, worth waiting out; a longer one is a spent budget. */
const MAX_WAITED_RETRY_AFTER_SECONDS = 5;
/** How many such waits one read sits through before its error shows. */
const MAX_BUSY_RETRIES = 5;

/** A 429 that asks for a short wait, such as every in-flight chart query slot being taken. */
const isBriefBusy = (error: unknown): error is V3ApiError =>
  error instanceof V3ApiError &&
  error.status === 429 &&
  error.retryAfter !== undefined &&
  error.retryAfter <= MAX_WAITED_RETRY_AFTER_SECONDS;

/**
 * A TanStack Query `retry` policy for v3 reads: a 4xx is the server's answer, and asking again only
 * delays it — a dashboard the caller may not open spun for seconds through three retries before its
 * error showed, and every retry spent the caller's rate limit. Network failures and 5xx are retried up
 * to `maxRetries` times. The one 4xx retried is a 429 asking for a short wait (`Retry-After` of a few
 * seconds), so a large dashboard waits for a free chart query slot instead of showing errors.
 */
export const retryUnlessClientError =
  (maxRetries: number) =>
  (failureCount: number, error: unknown): boolean => {
    if (isBriefBusy(error)) return failureCount < MAX_BUSY_RETRIES;
    return (
      failureCount < maxRetries && !(error instanceof V3ApiError && error.status >= 400 && error.status < 500)
    );
  };

/**
 * The `retryDelay` that goes with `retryUnlessClientError`: a 429's own `Retry-After`, with a little
 * jitter so a dashboard's widgets do not all come back at once; otherwise TanStack's default backoff.
 */
export const v3RetryDelay = (failureCount: number, error: unknown): number =>
  isBriefBusy(error)
    ? (error.retryAfter as number) * 1000 + Math.floor(Math.random() * 500)
    : Math.min(1000 * 2 ** failureCount, 30_000);

/**
 * A refusal of the caller rather than of the request: the session is gone (401) or its access is (403).
 * A poll that sees one stops its interval (`refetchInterval` returns `false`) instead of asking again every
 * few seconds for as long as the tab stays open. Stopping is not giving up for good: a 401 can clear when
 * the user signs in again elsewhere, and the next fetch the client makes on its own — a refocus, a remount,
 * an invalidation — re-evaluates the interval, so a poll whose data still calls for it resumes.
 */
export const isAuthFailure = (error: unknown): boolean =>
  error instanceof V3ApiError && (error.status === 401 || error.status === 403);

/** The wrapper's schema-validation details (`api-wrapper.ts`): they name no field, so the field's reason says more. */
const GENERIC_VALIDATION_DETAILS = new Set([
  "Invalid request body",
  "Invalid query parameters",
  "Invalid route parameters",
]);

export function getV3ApiErrorMessage(error: unknown, fallbackMessage: string): string {
  if (error instanceof V3ApiError) {
    if (GENERIC_VALIDATION_DETAILS.has(error.detail)) {
      const fieldReason = error.invalid_params?.[0]?.reason;
      if (fieldReason) return fieldReason;
    }
    // A failure with nothing to say (no problem body, a network error) gets the caller's translated text.
    return error.detail || fallbackMessage;
  }

  if (error instanceof Error && error.message) {
    return error.message;
  }

  return fallbackMessage;
}

/**
 * The machine-readable reason a refused request carries in `details.reason` — a service's error code that
 * the page translates — falling back to the problem's message, then to the caller's translated fallback.
 */
export function getV3ApiErrorReason(error: unknown, fallbackMessage: string): string {
  if (error instanceof V3ApiError) {
    const { details } = error;
    const reason =
      typeof details === "object" && details !== null ? Reflect.get(details, "reason") : undefined;
    return typeof reason === "string" ? reason : error.detail || fallbackMessage;
  }
  return fallbackMessage;
}

export async function parseV3ApiError(response: Response): Promise<V3ApiError> {
  let problemBody: TV3ProblemBody | undefined;

  try {
    problemBody = (await response.json()) as TV3ProblemBody;
  } catch {
    problemBody = undefined;
  }

  return new V3ApiError({
    status: problemBody?.status ?? response.status,
    // Only a problem body's own detail. A proxy's HTML 502 or a bare 500 carries none, and its reason phrase
    // ("Bad Gateway", present over HTTP/1.1 only) is untranslated, so callers show their translated fallback.
    detail: problemBody?.detail ?? "",
    code: problemBody?.code,
    requestId: problemBody?.requestId ?? response.headers.get("X-Request-Id") ?? undefined,
    invalid_params: problemBody?.invalid_params,
    details: problemBody?.details,
    retryAfter: parseRetryAfterSeconds(response.headers.get("Retry-After")),
  });
}

/** `Retry-After` in its delay-seconds form; the HTTP-date form is not one v3 sends. */
const parseRetryAfterSeconds = (value: string | null): number | undefined => {
  if (value === null || !/^\d+$/.test(value.trim())) return undefined;
  return Number(value.trim());
};

/**
 * Sends a v3 write and holds the page until its answer is read, body included: a page load before that
 * would lose the result of a change the server already made.
 */
export const sendV3Write = <T = void>(
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: unknown
): Promise<T> =>
  holdPageWhile(async () => {
    const response = await fetch(url, {
      method,
      cache: "no-store",
      ...(body !== undefined && {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    if (!response.ok) throw await parseV3ApiError(response);
    return (response.status === 204 ? undefined : await response.json()) as T;
  });
