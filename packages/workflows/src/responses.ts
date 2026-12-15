import type { TCursorPaginationMeta } from "./contracts";
import { CACHE_CONTROL_NO_STORE, buildV3Headers } from "./http";

/**
 * Success envelope builders for the workflow handlers. Body shapes and headers mirror
 * `apps/web/app/api/v3/lib/response.ts` (`{ data }`, `{ data, meta }`, 201 + Location). Web-standard
 * `Response` keeps the package framework-agnostic.
 */

const JSON_CONTENT_TYPE = "application/json";

export const dataResponse = (data: unknown, requestId: string, meta?: Record<string, unknown>): Response =>
  Response.json(meta ? { data, meta } : { data }, {
    status: 200,
    headers: buildV3Headers(JSON_CONTENT_TYPE, requestId),
  });

export const listResponse = (
  data: readonly unknown[],
  meta: TCursorPaginationMeta,
  requestId: string
): Response =>
  Response.json({ data, meta }, { status: 200, headers: buildV3Headers(JSON_CONTENT_TYPE, requestId) });

export const createdResponse = (data: unknown, location: string, requestId: string): Response =>
  Response.json(
    { data },
    { status: 201, headers: buildV3Headers(JSON_CONTENT_TYPE, requestId, { Location: location }) }
  );

export const noContentResponse = (requestId: string): Response =>
  new Response(null, {
    status: 204,
    headers: { "Cache-Control": CACHE_CONTROL_NO_STORE, "X-Request-Id": requestId },
  });
