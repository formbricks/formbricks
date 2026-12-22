import { clipInvalidParam } from "./invalid-params";
import type { InvalidParamCode, ProblemCode, V3ProblemCode } from "./problem-codes";
import { CACHE_NO_STORE, PROBLEM_JSON } from "./response-headers";

/**
 * Authentication scheme advertised on a 401. RFC 9110 §15.5.2 requires "a WWW-Authenticate header field
 * containing at least one challenge **applicable to the target resource**" — the qualifier is the whole
 * point, so quote it in full: an inapplicable challenge does not satisfy the requirement, it just makes
 * a false statement about the endpoint.
 *
 * Bearer is applicable wherever this API accepts `Authorization: Bearer <fbk_…>`, which `api-key-auth.ts`
 * does — so on the `apiKey` and `both` auth modes, and nowhere else. RFC 6750 §3 requires at least one
 * auth-param, so the realm stays; a bare `Bearer` would be non-conformant.
 *
 * Deliberately NOT sent on `session` routes, and not by `problemUnauthorized` itself: cookies are not an
 * HTTP authentication scheme (they appear nowhere in the IANA HTTP Authentication Scheme Registry), so a
 * cookie-only endpoint has no applicable challenge and the MUST is unsatisfiable there. The repo's own
 * OpenAPI already concedes this by modelling the session as `type: apiKey, in: cookie` rather than
 * `type: http`. Omitting beats advertising a scheme the route will never honour.
 *
 * The MCP surface builds its own richer challenge (`resource_metadata` and `scope`, which its spec
 * MUSTs and its SDK parses) in `withOAuthChallenge` — see `@/modules/mcp/auth`.
 */
export const BEARER_CHALLENGE = 'Bearer realm="formbricks"' as const;

/** Attach the bearer challenge to a 401. Applied by the wrapper for the auth modes it is true of. */
export function withBearerChallenge(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("WWW-Authenticate", BEARER_CHALLENGE);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export type InvalidParam = {
  name: string;
  reason: string;
  code?: InvalidParamCode;
  identifier?: string;
  referenceType?:
    | "block"
    | "element"
    | "ending"
    | "hiddenField"
    | "language"
    | "variable"
    | "variableName"
    | "recall";
  missingId?: string;
  firstUsedAt?: string;
  conflictsWith?: string;
};

export type ProblemExtension = {
  code?: ProblemCode;
  requestId: string;
  details?: Record<string, unknown>;
  invalid_params?: InvalidParam[];
};

export type ProblemBody = {
  type?: string;
  title: string;
  status: number;
  detail: string;
  instance?: string;
} & ProblemExtension;

export function problemResponse(
  status: number,
  title: string,
  detail: string,
  requestId: string,
  options?: {
    type?: string;
    instance?: string;
    code?: ProblemCode;
    details?: Record<string, unknown>;
    invalid_params?: InvalidParam[];
    headers?: Record<string, string>;
  }
): Response {
  const body: ProblemBody = {
    title,
    status,
    detail,
    requestId,
    ...(options?.type && { type: options.type }),
    ...(options?.instance && { instance: options.instance }),
    ...(options?.code && { code: options.code }),
    ...(options?.details && { details: options.details }),
    // Clipped here as well as where the bounded reporters build them: dozens of routes build params
    // inline, and any of them may carry caller text.
    ...(options?.invalid_params && { invalid_params: options.invalid_params.map(clipInvalidParam) }),
  };

  const headers: Record<string, string> = {
    "Content-Type": PROBLEM_JSON,
    "Cache-Control": CACHE_NO_STORE,
    "X-Request-Id": requestId,
    ...options?.headers,
  };

  return Response.json(body, { status, headers });
}

export function problemBadRequest(
  requestId: string,
  detail: string,
  options?: { invalid_params?: InvalidParam[]; instance?: string; code?: ProblemCode }
): Response {
  return problemResponse(400, "Bad Request", detail, requestId, {
    code: options?.code ?? "bad_request",
    instance: options?.instance,
    invalid_params: options?.invalid_params,
  });
}

export function problemPayloadTooLarge(
  requestId: string,
  detail: string = "Payload Too Large",
  instance?: string,
  invalidParams?: InvalidParam[]
): Response {
  return problemResponse(413, "Payload Too Large", detail, requestId, {
    code: "payload_too_large",
    instance,
    invalid_params: invalidParams,
  });
}

/**
 * 415: the request body, or the file it carries, is a kind this route does not take. `acceptPost`
 * names the media type the route does take, sent as `Accept-Post` (the Linked Data Platform header
 * RFC 9110 §15.5.16 points to for saying which formats a POST accepts).
 */
export function problemUnsupportedMediaType(
  requestId: string,
  detail: string,
  options?: { instance?: string; invalid_params?: InvalidParam[]; acceptPost?: string }
): Response {
  return problemResponse(415, "Unsupported Media Type", detail, requestId, {
    code: "unsupported_media_type",
    instance: options?.instance,
    invalid_params: options?.invalid_params,
    ...(options?.acceptPost ? { headers: { "Accept-Post": options.acceptPost } } : {}),
  });
}

export function problemUnauthorized(
  requestId: string,
  detail: string = "Not authenticated",
  instance?: string
): Response {
  return problemResponse(401, "Unauthorized", detail, requestId, {
    code: "not_authenticated",
    instance,
  });
}

export const DEFAULT_FORBIDDEN_DETAIL = "You are not authorized to access this resource";

export function problemForbidden(
  requestId: string,
  detail: string = DEFAULT_FORBIDDEN_DETAIL,
  instance?: string,
  code: ProblemCode = "forbidden"
): Response {
  return problemResponse(403, "Forbidden", detail, requestId, {
    code,
    instance,
  });
}

export function problemUnprocessableContent(
  requestId: string,
  detail: string,
  options?: {
    invalid_params?: InvalidParam[];
    instance?: string;
    code?: ProblemCode;
    details?: Record<string, unknown>;
  }
): Response {
  return problemResponse(422, "Unprocessable Content", detail, requestId, {
    code: options?.code ?? "unprocessable_content",
    instance: options?.instance,
    invalid_params: options?.invalid_params,
    ...(options?.details ? { details: options.details } : {}),
  });
}

export function problemConflict(
  requestId: string,
  detail: string,
  instance?: string,
  // ENG-3069: `details` carries the machine-readable half of an optimistic-concurrency failure
  // (`expectedUpdatedAt` / `currentUpdatedAt`). Without it a client can only re-read and guess,
  // and the human `detail` string is the wrong place for a value a retry has to compare.
  options?: { details?: Record<string, unknown>; code?: ProblemCode }
): Response {
  return problemResponse(409, "Conflict", detail, requestId, {
    code: options?.code ?? "conflict",
    instance,
    ...(options?.details && { details: options.details }),
  });
}

/**
 * 428: the write waits for the user's agreement. MCP-only (ENG-6930), like the refusal the response
 * delete tools return, so it carries no `code`: no public v3 route answers it.
 */
export function problemConfirmationRequired(requestId: string, detail: string, instance?: string): Response {
  return problemResponse(428, "Confirmation required", detail, requestId, { instance });
}

/**
 * ENG-6850: a request repeated with an `Idempotency-Key` whose first request is still running (IETF
 * Idempotency-Key draft §2.6). Internal routes only. `Retry-After` says when the first will have finished
 * or given the key back.
 */
export function problemIdempotencyKeyInUse(
  requestId: string,
  instance: string | undefined,
  retryAfterSeconds: number
): Response {
  return problemResponse(
    409,
    "Conflict",
    "A request with this Idempotency-Key is still being processed",
    requestId,
    {
      code: "idempotency_key_in_use",
      instance,
      headers: { "Retry-After": String(retryAfterSeconds) },
    }
  );
}

/**
 * ENG-6850: an `Idempotency-Key` reused for a different request (IETF Idempotency-Key draft §2.6).
 * Internal routes only.
 */
export function problemIdempotencyKeyReused(requestId: string, instance?: string): Response {
  return problemResponse(
    422,
    "Unprocessable Content",
    "This Idempotency-Key was used for a different request",
    requestId,
    { code: "idempotency_key_reused", instance }
  );
}

/** 410 for a resource that existed and is gone for good, e.g. an export archive past its expiry. */
export function problemGone(
  requestId: string,
  detail: string,
  options?: { instance?: string; code?: ProblemCode }
): Response {
  return problemResponse(410, "Gone", detail, requestId, {
    code: options?.code,
    instance: options?.instance,
  });
}

export function problemBadGateway(
  requestId: string,
  detail: string,
  instance?: string,
  code: V3ProblemCode = "bad_gateway"
): Response {
  return problemResponse(502, "Bad Gateway", detail, requestId, {
    code,
    instance,
  });
}

/**
 * 503 for a capability that is not enabled on this deployment (as opposed to a transient outage, which
 * is a 502). `detail` should say what to configure — a bare "unavailable" is not actionable.
 */
export function problemServiceUnavailable(requestId: string, detail: string, instance?: string): Response {
  return problemResponse(503, "Service Unavailable", detail, requestId, {
    code: "service_unavailable",
    instance,
  });
}

/**
 * 503 for a route that is at its concurrency limit on this server (`concurrency` in
 * `withV3ApiWrapper`). Unlike `problemServiceUnavailable`, the capability is enabled and the caller
 * did nothing wrong: the same request succeeds once a slot frees up, and `Retry-After` says when to try.
 *
 * `capacity_reached` is an internal code. A public route that adopts the limit has to publish it in
 * `Problem.yml` first (`problem-codes.test.ts` keeps the two vocabularies apart).
 */
export function problemCapacityReached(
  requestId: string,
  retryAfterSeconds: number,
  instance?: string
): Response {
  return problemResponse(
    503,
    "Service Unavailable",
    `This server is busy with other requests like this one. Try again in ${retryAfterSeconds} seconds.`,
    requestId,
    { code: "capacity_reached", instance, headers: { "Retry-After": String(retryAfterSeconds) } }
  );
}

/**
 * 429 for a caller that already runs as many requests on a route as it may at once (`maxPerKey` in
 * `withV3ApiWrapper`'s `concurrency`). Its own code, not the rate limit's `too_many_requests`: the fix is
 * to wait for the caller's own request to finish, not to slow down, and a client says so.
 *
 * `concurrency_limit_reached` is an internal code, published the same way as `capacity_reached`.
 */
export function problemConcurrencyLimitReached(
  requestId: string,
  retryAfterSeconds: number,
  instance?: string
): Response {
  return problemResponse(
    429,
    "Too Many Requests",
    "You already have as many of these requests running as this route allows. Wait for one to finish.",
    requestId,
    { code: "concurrency_limit_reached", instance, headers: { "Retry-After": String(retryAfterSeconds) } }
  );
}

/**
 * 404 with resource details. Do not use for auth-sensitive or existence-sensitive resources:
 * the body includes resource_type and resource_id, which can leak existence to unauthenticated or unauthorized callers.
 * Prefer problemForbidden with a generic message for those cases.
 */
export function problemNotFound(
  requestId: string,
  resourceType: string,
  resourceId: string | null,
  instance?: string
): Response {
  return problemResponse(404, "Not Found", `${resourceType} not found`, requestId, {
    code: "not_found",
    details: { resource_type: resourceType, resource_id: resourceId },
    instance,
  });
}

export function problemInternalError(
  requestId: string,
  detail: string = "An unexpected error occurred.",
  instance?: string,
  code: ProblemCode = "internal_server_error"
): Response {
  return problemResponse(500, "Internal Server Error", detail, requestId, {
    code,
    instance,
  });
}

export function problemTooManyRequests(
  requestId: string,
  detail: string,
  retryAfter?: number,
  instance?: string
): Response {
  const headers: Record<string, string> = {};
  if (retryAfter !== undefined) {
    headers["Retry-After"] = String(retryAfter);
  }
  return problemResponse(429, "Too Many Requests", detail, requestId, {
    code: "too_many_requests",
    instance,
    headers,
  });
}
