import { CACHE_NO_STORE } from "./response-headers";

export function successListResponse<T, TMeta extends Record<string, unknown>>(
  data: T[],
  meta: TMeta,
  options?: { requestId?: string; cache?: string }
): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Cache-Control": options?.cache ?? CACHE_NO_STORE,
  };
  if (options?.requestId) {
    headers["X-Request-Id"] = options.requestId;
  }
  return Response.json({ data, meta }, { status: 200, headers });
}

/**
 * Top-level members a success body may carry beside `data` — additive, never a replacement for it. The
 * custom CSS writes use it for `warnings` (ENG-3641), which describe the request rather than the
 * resource, so they stay out of `data` and a PATCH that round-trips `data` never sends them back.
 */
type TSuccessExtensions = { warnings?: unknown[]; meta?: Record<string, unknown> };

export function successResponse<T>(
  data: T,
  options?: { requestId?: string; cache?: string; status?: number; extensions?: TSuccessExtensions }
): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Cache-Control": options?.cache ?? CACHE_NO_STORE,
  };

  if (options?.requestId) {
    headers["X-Request-Id"] = options.requestId;
  }

  return Response.json(
    {
      data,
      ...options?.extensions,
    },
    {
      status: options?.status ?? 200,
      headers,
    }
  );
}

export function createdResponse<T>(
  data: T,
  options: { location: string; requestId?: string; cache?: string; extensions?: TSuccessExtensions }
): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Cache-Control": options.cache ?? CACHE_NO_STORE,
    Location: options.location,
  };

  if (options.requestId) {
    headers["X-Request-Id"] = options.requestId;
  }

  return Response.json(
    {
      data,
      ...options.extensions,
    },
    {
      status: 201,
      headers,
    }
  );
}

export function noContentResponse(options?: { requestId?: string; cache?: string }): Response {
  const headers: Record<string, string> = {
    "Cache-Control": options?.cache ?? CACHE_NO_STORE,
  };

  if (options?.requestId) {
    headers["X-Request-Id"] = options.requestId;
  }

  return new Response(null, {
    status: 204,
    headers,
  });
}
